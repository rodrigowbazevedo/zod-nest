import type { OpenAPIObject } from '@nestjs/swagger';

import { isZodDtoMarker } from '../dto/marker.js';
import { ZOD_NEST_DTO_EXTENSION } from '../schema/constants.js';
import { singleton } from '../schema/singleton.js';
import { operationsOfPathItem } from './http-methods.js';

const BASE_CLASS_NAME = 'ZodDtoBase';

const warnState = singleton('deferred-marker-warn-state', () => ({ warned: false }));

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const warnBaseClassId = (dtoId: string): void => {
  if (warnState.warned) {
    return;
  }
  warnState.warned = true;
  // eslint-disable-next-line no-console
  console.warn(
    `[zod-nest] A DTO resolved to the id "${dtoId}" — the name of createZodDto's internal base ` +
      `class. Extend it (\`class FooDto extends createZodDto(schema) {}\`) or give the schema ` +
      `an explicit id via \`schema.meta({ id: 'Foo' })\`.`,
  );
};

const resolveMarker = (value: unknown, className?: string): unknown => {
  if (!isZodDtoMarker(value) || value.resolveDtoId === undefined) {
    return value;
  }
  const { resolveDtoId, ...rest } = value;
  const dtoId = resolveDtoId(className);
  if (dtoId === BASE_CLASS_NAME) {
    warnBaseClassId(dtoId);
  }
  return { ...rest, dtoId };
};

/**
 * Fills in markers whose id `createZodDto` could not know at factory time.
 * Components resolve first so a DTO's class name wins over the anonymous
 * id a query-only binding falls back to.
 */
export const resolveDeferredMarkers = (doc: OpenAPIObject): void => {
  const schemas = doc.components?.schemas ?? {};
  for (const [className, schema] of Object.entries(schemas)) {
    if (!isPlainRecord(schema) || !isPlainRecord(schema.properties)) {
      continue;
    }
    const marker = schema.properties[ZOD_NEST_DTO_EXTENSION];
    const resolved = resolveMarker(marker, className);
    if (resolved !== marker) {
      schema.properties[ZOD_NEST_DTO_EXTENSION] = resolved;
    }
  }
  for (const pathItem of Object.values(doc.paths ?? {})) {
    if (!isPlainRecord(pathItem)) {
      continue;
    }
    for (const operation of operationsOfPathItem(pathItem)) {
      if (Array.isArray(operation.parameters)) {
        operation.parameters = operation.parameters.map((param) => resolveMarker(param));
      }
    }
  }
};
