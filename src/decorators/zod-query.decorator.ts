import { applyDecorators, Query } from '@nestjs/common';
import { ApiQuery } from '@nestjs/swagger';
import { z } from 'zod';

import type { ZodNestRegistry } from '../schema/registry.js';
import type { ZodMethodOrParameterDecorator } from './internal/dual-decorator.js';

import { boundZodValidationPipe } from '../pipes/internal/bound-pipe.js';
import { ZodNestError } from '../schema/errors.js';
import { defaultRegistry, registerSchema } from '../schema/registry.js';
import { methodOrParameterDecorator } from './internal/dual-decorator.js';
import { appendQueryMarker } from './internal/query-marker.js';
import { expandObjectSchema, isZodObject, paramSchemaBody } from './internal/zod-param-expand.js';

export interface ZodQueryOptions {
  /** Forces this id on the root schema, overriding any `.meta({ id })`. */
  readonly id?: string;
  /** Registry to register into. Defaults to `defaultRegistry`. */
  readonly registry?: ZodNestRegistry;
  /**
   * Override how this query DTO is represented, taking precedence over
   * `applyZodNest`'s `queryParamStyle` and the target version:
   *
   * - `true` — collapse to one parameter carrying the whole schema
   *   (`in: 'querystring'` under 3.2, `style: 'form'` under 3.1).
   * - `false` — one parameter per top-level property.
   * - unset — follow `queryParamStyle`, then the version (3.2 collapses).
   *
   * Collapsing needs a named schema to reference: `ref: true` on an anonymous
   * schema (no `.meta({ id })` and no `id` option) throws `ZodNestError`.
   *
   * @deprecated Removed in the next major, where 3.1 always expands and 3.2
   * always collapses. Under 3.2 an explicit value warns.
   */
  readonly ref?: boolean;
}

/**
 * `z.object` query schema as OpenAPI params; named schemas defer expand-vs-`$ref` to
 * `applyZodNest`. On a handler parameter it also binds and validates `@Query()`.
 */
export const ZodQuery = (
  schema: z.ZodType,
  options?: ZodQueryOptions,
): ZodMethodOrParameterDecorator =>
  methodOrParameterDecorator(
    '@ZodQuery',
    documentQuery(schema, options),
    Query(boundZodValidationPipe(schema)),
  );

const documentQuery = (
  schema: z.ZodType,
  options: ZodQueryOptions | undefined,
): MethodDecorator => {
  if (!isZodObject(schema)) {
    throw new ZodNestError(
      `@ZodQuery requires a \`z.object({...})\` schema (got \`${schema._zod.def.type}\`). ` +
        `Each property of the object becomes one OpenAPI parameter. ` +
        `For non-object body shapes (intersections, unions, primitives), use \`@ZodBody\` instead.`,
    );
  }
  const registry = options?.registry ?? defaultRegistry;
  const id = registerSchema(schema, registry, { id: options?.id });
  if (id !== undefined) {
    return appendQueryMarker(id, options?.ref);
  }
  if (options?.ref === true) {
    throw new ZodNestError(
      `@ZodQuery({ ref: true }) requires a named schema — there is no component to \`$ref\`. ` +
        `Name the schema via \`.meta({ id: 'Foo' })\` or pass the \`id\` option, or drop \`ref\` to expand per property.`,
    );
  }
  const expanded = expandObjectSchema(schema, {
    id: options?.id,
    registry,
    decoratorName: '@ZodQuery',
  });
  return applyDecorators(
    ...expanded.map(({ name, required, resolution }) =>
      ApiQuery({ name, schema: paramSchemaBody(resolution), required }),
    ),
  );
};
