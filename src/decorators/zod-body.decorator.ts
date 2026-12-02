import { Body } from '@nestjs/common';
import { ApiBody } from '@nestjs/swagger';
import { z } from 'zod';

import type { ZodNestRegistry } from '../schema/registry.js';
import type { ZodMethodOrParameterDecorator } from './internal/dual-decorator.js';

import { boundZodValidationPipe } from '../pipes/internal/bound-pipe.js';
import { defaultRegistry } from '../schema/registry.js';
import { methodOrParameterDecorator } from './internal/dual-decorator.js';
import { flattenObjectIntersection } from './internal/flatten-intersection.js';
import { resolveSchemaRef } from './internal/zod-schema-ref.js';

interface BodySchema {
  readonly $ref: string;
}

export interface ZodBodyOptions {
  /** Forces this id, overriding any `.meta({ id })` already on the schema. */
  readonly id?: string;
  /** Registry to register into. Defaults to `defaultRegistry`. */
  readonly registry?: ZodNestRegistry;
  /** OpenAPI `description` for the request body. */
  readonly description?: string;
  /** Whether the body is required. Defaults to `true`. */
  readonly required?: boolean;
  /**
   * Merge an intersection of `z.object` arms into a single flat object body
   * emitted inline (no `$ref`, no `components.schemas` entry). Use when
   * Swagger UI's `multipart/form-data` `try-it-out` form needs to render the
   * body — the UI doesn't follow `$ref` or unwrap `allOf`. Throws
   * `ZodNestError` if the schema isn't an object or an intersection of
   * objects. No-op for a bare `z.object`. Defaults to `false`.
   */
  readonly flatten?: boolean;
}

/**
 * Request body for schemas `createZodDto` can't wrap (unions → TS2509). On a parameter
 * it binds, validates (DI pipe, module options) and documents; on a method it documents only.
 */
export const ZodBody = (
  schema: z.ZodType,
  options?: ZodBodyOptions,
): ZodMethodOrParameterDecorator => {
  const apiBodySchema = resolveBodySchema(schema, options);
  const documentBody = ApiBody({
    schema: apiBodySchema,
    ...(options?.description !== undefined ? { description: options.description } : {}),
    required: options?.required ?? true,
  });
  return methodOrParameterDecorator('@ZodBody', documentBody, Body(boundZodValidationPipe(schema)));
};

// `deferAnonInline: true` always resolves to a `$ref` (named → its id,
// anonymous → a synthetic id inlined later by `applyZodNest`), so the overload
// narrows both branches to a `ref`.
const resolveBodySchema = (schema: z.ZodType, options: ZodBodyOptions | undefined): BodySchema => {
  const registry = options?.registry ?? defaultRegistry;
  if (options?.flatten === true) {
    const merged = flattenObjectIntersection(schema, registry, '@ZodBody');
    return resolveSchemaRef(merged, { registry, deferAnonInline: true }).ref;
  }
  return resolveSchemaRef(schema, {
    id: options?.id,
    registry,
    deferAnonInline: true,
  }).ref;
};
