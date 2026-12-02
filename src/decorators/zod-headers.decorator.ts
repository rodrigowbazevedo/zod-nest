import { z } from 'zod';

import type { ZodMethodOrParameterDecorator } from './internal/dual-decorator.js';

import { boundZodValidationPipe } from '../pipes/internal/bound-pipe.js';
import { type ZodNestRegistry } from '../schema/registry.js';
import { API_PARAMETERS_KEY } from './internal/constants.js';
import { methodOrParameterDecorator } from './internal/dual-decorator.js';
import { RequestHeaders } from './internal/request-param.js';
import { expandObjectSchema, paramSchemaBody } from './internal/zod-param-expand.js';

export interface ZodHeadersOptions {
  /** Forces this id on the root schema, overriding any `.meta({ id })`. */
  readonly id?: string;
  /** Registry to register into. Defaults to `defaultRegistry`. */
  readonly registry?: ZodNestRegistry;
}

interface HeaderParameter {
  readonly name: string;
  readonly in: 'header';
  readonly required: boolean;
  readonly schema: { readonly $ref: string } | Record<string, unknown>;
}

/**
 * One OpenAPI header parameter per `z.object` property; on a handler parameter it also
 * binds and validates `request.headers`. Bypasses `@ApiHeader`, which forces `type: 'string'`.
 */
export const ZodHeaders = (
  schema: z.ZodType,
  options?: ZodHeadersOptions,
): ZodMethodOrParameterDecorator =>
  methodOrParameterDecorator(
    '@ZodHeaders',
    documentHeaders(schema, options),
    RequestHeaders(boundZodValidationPipe(schema)),
  );

const documentHeaders = (
  schema: z.ZodType,
  options: ZodHeadersOptions | undefined,
): MethodDecorator => {
  const expanded = expandObjectSchema(schema, {
    id: options?.id,
    registry: options?.registry,
    decoratorName: '@ZodHeaders',
  });
  const newEntries: HeaderParameter[] = expanded.map(({ name, required, resolution }) => ({
    name,
    in: 'header',
    required,
    schema: paramSchemaBody(resolution),
  }));
  return (_target, _propertyKey, descriptor) => {
    const handler = descriptor.value;
    if (typeof handler !== 'function') {
      throw new TypeError('[zod-nest] @ZodHeaders can only be applied to methods.');
    }
    const existing: unknown[] = Reflect.getMetadata(API_PARAMETERS_KEY, handler) ?? [];
    Reflect.defineMetadata(API_PARAMETERS_KEY, [...existing, ...newEntries], handler);
  };
};
