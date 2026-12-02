import stringify from 'fast-json-stable-stringify';

import type { OpenAPIObject } from '@nestjs/swagger';
import type { CollectedUsage } from './collect-usage.js';

import { isZodDtoMarker } from '../dto/marker.js';
import {
  COMPONENTS_SCHEMAS_PREFIX,
  ZOD_NEST_DTO_EXTENSION,
  ZOD_NEST_ERROR_DUPLICATE_ID,
  ZOD_NEST_ERROR_EXTENSION,
} from '../schema/constants.js';
import { OUTPUT_SUFFIX } from './constants.js';
import { ZodNestDocumentError } from './errors.js';
import { walkRefs } from './walk-refs.js';

export interface MergeSchemasParams {
  /** OpenAPI doc whose `components.schemas` will be mutated in place. */
  doc: OpenAPIObject;
  inputSchemas: ReadonlyMap<string, unknown>;
  outputSchemas: ReadonlyMap<string, unknown>;
  collected: CollectedUsage;
  /** Result of `registry.getCollisions()` — ids registered with two or more Zod schemas. */
  collisions: ReadonlyMap<string, ReadonlySet<unknown>>;
  strictOutputObjects?: boolean;
}

export interface MergeSchemasResult {
  /** dtoIds whose input and output schemas diverged — output landed at `<id>Output`. */
  divergentOutputIds: ReadonlySet<string>;
  /** `className → dtoId` map for renames where they differ. */
  renames: ReadonlyMap<string, string>;
}

/**
 * Applies the I/O suffix truth table and class-name → dtoId rename pass to
 * the doc's `components.schemas`. Mutates the doc in place.
 *
 * Truth table per id (in `inputExposedIds ∪ outputExposedIds`):
 * - input-only           → `components.schemas[id] = inputSchemas[id]`
 * - output-only          → `components.schemas[id] = outputSchemas[id]`
 * - both & byte-equal    → write either as `components.schemas[id]`
 * - both & differ only by output-side `additionalProperties: false` → input as `id`
 * - both & differ        → input as `id`, output as `<id>Output`
 * - both & equal, but the output body reaches a divergent id → split as above
 *
 * Every body written from the output side has its refs to divergent ids
 * pointed at their `<id>Output` sibling.
 *
 * Rename pass: for every `className → dtoId` mapping from the markers, if
 * `className !== dtoId` and the `className` key still exists in
 * `components.schemas`, delete it. The rename targets (`dtoId`) have already
 * been written by the truth-table step.
 *
 * Collision pass (parity with `engine.ts:62`): for every id in `collisions`,
 * replace its body in `components.schemas` with the duplicate-id error marker
 * so the broken contract is visible in Swagger UI.
 */
export const mergeSchemas = (params: MergeSchemasParams): MergeSchemasResult => {
  const { doc, inputSchemas, outputSchemas, collected, collisions, strictOutputObjects } = params;
  const schemas = ensureComponentsSchemas(doc);
  const renames = new Map<string, string>();

  const exposedIds = new Set([...collected.inputExposedIds, ...collected.outputExposedIds]);
  const divergentOutputIds = computeDivergentOutputIds({
    collected,
    inputSchemas,
    outputSchemas,
    strictOutputObjects: strictOutputObjects ?? false,
  });
  // Snapshot before any write, so a conflict can tell a body that was already
  // in the doc (Nest's native Standard Schema converter, a hand-authored
  // component, a pre-pass) from one zod-nest emitted earlier in this loop.
  const foreignKeys = collectForeignKeys(schemas);

  for (const id of exposedIds) {
    applyTruthTable({
      schemas,
      id,
      inputExposed: collected.inputExposedIds.has(id),
      outputExposed: collected.outputExposedIds.has(id),
      inputBody: inputSchemas.get(id),
      outputBody: outputSchemas.get(id),
      divergentOutputIds,
      foreignKeys,
    });
  }

  for (const [className, dtoId] of collected.classToDtoId) {
    if (className === dtoId) {
      continue;
    }
    renames.set(className, dtoId);
    delete schemas[className];
  }

  applyCollisionDecoration(schemas, collisions, divergentOutputIds);

  return { divergentOutputIds, renames };
};

const ensureComponentsSchemas = (doc: OpenAPIObject): Record<string, unknown> => {
  const components = (doc.components ?? {}) as Record<string, unknown>;
  doc.components = components as OpenAPIObject['components'];
  const schemas = (components.schemas ?? {}) as Record<string, unknown>;
  components.schemas = schemas;
  return schemas;
};

interface ApplyTruthTableParams {
  schemas: Record<string, unknown>;
  id: string;
  inputExposed: boolean;
  outputExposed: boolean;
  inputBody: unknown;
  outputBody: unknown;
  divergentOutputIds: ReadonlySet<string>;
  foreignKeys: ReadonlySet<string>;
}

interface ComputeDivergentOutputIdsParams {
  collected: CollectedUsage;
  inputSchemas: ReadonlyMap<string, unknown>;
  outputSchemas: ReadonlyMap<string, unknown>;
  strictOutputObjects: boolean;
}

/**
 * Both-exposed ids whose output lands at `<id>Output`. Seeded by differing
 * bodies, then closed over output-side refs: an equal-bodied id that reaches
 * a divergent one must split too, or its single copy would ref the input side.
 */
const computeDivergentOutputIds = (params: ComputeDivergentOutputIdsParams): Set<string> => {
  const { collected, inputSchemas, outputSchemas, strictOutputObjects } = params;
  const bothExposedIds = [...collected.inputExposedIds].filter((id) =>
    collected.outputExposedIds.has(id),
  );
  const bodiesMatch = strictOutputObjects ? canonicalEqual : equalIgnoringClosedObjects;
  const divergent = new Set(
    bothExposedIds.filter((id) => !bodiesMatch(inputSchemas.get(id), outputSchemas.get(id))),
  );
  closeOverOutputRefs(divergent, bothExposedIds, outputSchemas);
  return divergent;
};

const closeOverOutputRefs = (
  divergent: Set<string>,
  bothExposedIds: readonly string[],
  outputSchemas: ReadonlyMap<string, unknown>,
): void => {
  const newlyDivergent = bothExposedIds.filter(
    (id) => !divergent.has(id) && refsAnyOf(outputSchemas.get(id), divergent),
  );
  if (newlyDivergent.length === 0) {
    return;
  }
  for (const id of newlyDivergent) {
    divergent.add(id);
  }
  closeOverOutputRefs(divergent, bothExposedIds, outputSchemas);
};

const refTargetId = (ref: string): string | undefined => {
  if (!ref.startsWith(COMPONENTS_SCHEMAS_PREFIX)) {
    return undefined;
  }
  return ref.slice(COMPONENTS_SCHEMAS_PREFIX.length);
};

const refTargetIds = (body: unknown): string[] => {
  const targets: string[] = [];
  walkRefs(body, (ref) => {
    const target = refTargetId(ref);
    if (target !== undefined) {
      targets.push(target);
    }
    return undefined;
  });
  return targets;
};

const refsAnyOf = (body: unknown, ids: ReadonlySet<string>): boolean =>
  refTargetIds(body).some((target) => ids.has(target));

const withOutputRefs = (body: unknown, divergentOutputIds: ReadonlySet<string>): unknown => {
  if (body === undefined || !refsAnyOf(body, divergentOutputIds)) {
    return body;
  }
  const rewritten = structuredClone(body);
  walkRefs(rewritten, (ref) => {
    const target = refTargetId(ref);
    if (target === undefined || !divergentOutputIds.has(target)) {
      return undefined;
    }
    return `${COMPONENTS_SCHEMAS_PREFIX}${target}${OUTPUT_SUFFIX}`;
  });
  return rewritten;
};

const applyTruthTable = (params: ApplyTruthTableParams): void => {
  const { schemas, id, inputExposed, outputExposed, inputBody, outputBody } = params;
  const { divergentOutputIds, foreignKeys } = params;
  if (inputExposed && !outputExposed) {
    writeOrThrowAmbiguous(schemas, id, inputBody, foreignKeys);
    return;
  }
  if (!inputExposed && outputExposed) {
    writeOrThrowAmbiguous(schemas, id, withOutputRefs(outputBody, divergentOutputIds), foreignKeys);
    return;
  }
  writeOrThrowAmbiguous(schemas, id, inputBody, foreignKeys);
  if (!divergentOutputIds.has(id)) {
    return;
  }
  writeOrThrowAmbiguous(
    schemas,
    `${id}${OUTPUT_SUFFIX}`,
    withOutputRefs(outputBody, divergentOutputIds),
    foreignKeys,
  );
};

const collectForeignKeys = (schemas: Record<string, unknown>): ReadonlySet<string> => {
  const foreign = new Set<string>();
  for (const [key, body] of Object.entries(schemas)) {
    if (!isMarkerPlaceholder(body)) {
      foreign.add(key);
    }
  }
  return foreign;
};

const writeOrThrowAmbiguous = (
  schemas: Record<string, unknown>,
  key: string,
  body: unknown,
  foreignKeys: ReadonlySet<string>,
): void => {
  if (body === undefined) {
    return;
  }
  const existing = schemas[key];
  if (existing === undefined || isMarkerPlaceholder(existing) || canonicalEqual(existing, body)) {
    schemas[key] = body;
    return;
  }
  const preexisting = foreignKeys.has(key);
  throw new ZodNestDocumentError(
    'AMBIGUOUS_RENAME',
    `Two distinct schemas target \`components.schemas[${key}]\` with differing bodies — ` +
      ambiguousRenameHint(key, preexisting),
    { key, preexisting },
  );
};

const ambiguousRenameHint = (key: string, preexisting: boolean): string => {
  if (preexisting) {
    return (
      `\`${key}\` was already populated before zod-nest emitted anything. On NestJS 12+ the ` +
      'usual cause is the native Standard Schema path — `@Body({ schema })`, `@Query({ schema })` ' +
      'or `@ApiResponse({ standardSchema })` — which makes @nestjs/swagger emit the component ' +
      'itself, in its OpenAPI 3.0 shape. Route the schema through `createZodDto` / `@ZodBody` / ' +
      '`@ZodResponse` instead, or drop `applyZodNest` and let Nest own the whole document. ' +
      'A hand-authored component or a doc pre-pass under the same name does this too.'
    );
  }
  return (
    'Two registered ids resolved to the same key — most often an `<Id>Output` sibling from a ' +
    'diverging input/output schema colliding with a DTO explicitly registered as `<Id>Output`. ' +
    'Rename one of them, or set a distinct `options.id`.'
  );
};

const isMarkerPlaceholder = (value: unknown): boolean => {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const properties = (value as { properties?: unknown }).properties;
  if (properties === null || typeof properties !== 'object') {
    return false;
  }
  const marker = (properties as Record<string, unknown>)[ZOD_NEST_DTO_EXTENSION];
  return isZodDtoMarker(marker);
};

const canonicalEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) {
    return true;
  }
  if (a === undefined || b === undefined) {
    return false;
  }
  return stringify(a) === stringify(b);
};

// Zod's output mode closes every non-strict `z.object` with
// `additionalProperties: false`; stripping makes both sides describe one payload.
const equalIgnoringClosedObjects = (a: unknown, b: unknown): boolean =>
  canonicalEqual(a, b) || canonicalEqual(withoutClosedObjects(a), withoutClosedObjects(b));

const SCHEMA_MAP_KEYWORDS = new Set([
  'properties',
  'patternProperties',
  'dependentSchemas',
  '$defs',
  'definitions',
]);

const DATA_KEYWORDS = new Set(['const', 'enum', 'default', 'examples', 'example']);

const withoutClosedObjects = (schema: unknown): unknown => {
  if (Array.isArray(schema)) {
    return schema.map(withoutClosedObjects);
  }
  if (!isPlainObject(schema)) {
    return schema;
  }
  const result: Record<string, unknown> = {};
  for (const [keyword, value] of Object.entries(schema)) {
    if (keyword === 'additionalProperties' && value === false) {
      continue;
    }
    result[keyword] = transformKeywordValue(keyword, value);
  }
  return result;
};

const transformKeywordValue = (keyword: string, value: unknown): unknown => {
  if (DATA_KEYWORDS.has(keyword)) {
    return value;
  }
  if (SCHEMA_MAP_KEYWORDS.has(keyword) && isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([name, subschema]) => [name, withoutClosedObjects(subschema)]),
    );
  }
  return withoutClosedObjects(value);
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const applyCollisionDecoration = (
  schemas: Record<string, unknown>,
  collisions: ReadonlyMap<string, ReadonlySet<unknown>>,
  divergentOutputIds: ReadonlySet<string>,
): void => {
  for (const [id] of collisions) {
    decorateIfPresent(schemas, id);
    if (divergentOutputIds.has(id)) {
      decorateIfPresent(schemas, `${id}${OUTPUT_SUFFIX}`);
    }
  }
};

const decorateIfPresent = (schemas: Record<string, unknown>, key: string): void => {
  if (!(key in schemas)) {
    return;
  }
  schemas[key] = {
    description: `ERROR: duplicate zod-nest id <${key.replace(/Output$/, '')}>`,
    [ZOD_NEST_ERROR_EXTENSION]: ZOD_NEST_ERROR_DUPLICATE_ID,
  };
};
