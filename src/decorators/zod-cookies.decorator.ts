import { z } from 'zod';

import type { ZodMethodOrParameterDecorator } from './internal/dual-decorator.js';

import { boundZodValidationPipe } from '../pipes/internal/bound-pipe.js';
import { type ZodNestRegistry } from '../schema/registry.js';
import { API_PARAMETERS_KEY } from './internal/constants.js';
import { methodOrParameterDecorator } from './internal/dual-decorator.js';
import { RequestCookies } from './internal/request-param.js';
import { expandObjectSchema, paramSchemaBody } from './internal/zod-param-expand.js';

export interface ZodCookiesOptions {
  /** Forces this id on the root schema, overriding any `.meta({ id })`. */
  readonly id?: string;
  /** Registry to register into. Defaults to `defaultRegistry`. */
  readonly registry?: ZodNestRegistry;
}

interface CookieParameter {
  readonly name: string;
  readonly in: 'cookie';
  readonly required: boolean;
  readonly schema: { readonly $ref: string } | Record<string, unknown>;
}

/**
 * One OpenAPI cookie parameter per `z.object` property; on a handler parameter it also
 * binds and validates `request.cookies`. No `@ApiCookie` exists, so it writes swagger metadata directly.
 */
export const ZodCookies = (
  schema: z.ZodType,
  options?: ZodCookiesOptions,
): ZodMethodOrParameterDecorator =>
  methodOrParameterDecorator(
    '@ZodCookies',
    documentCookies(schema, options),
    RequestCookies(boundZodValidationPipe(schema)),
  );

const documentCookies = (
  schema: z.ZodType,
  options: ZodCookiesOptions | undefined,
): MethodDecorator => {
  const expanded = expandObjectSchema(schema, {
    id: options?.id,
    registry: options?.registry,
    decoratorName: '@ZodCookies',
  });
  const newEntries: CookieParameter[] = expanded.map(({ name, required, resolution }) => ({
    name,
    in: 'cookie',
    required,
    schema: paramSchemaBody(resolution),
  }));
  return (_target, _propertyKey, descriptor) => {
    const handler = descriptor.value;
    if (typeof handler !== 'function') {
      throw new TypeError('[zod-nest] @ZodCookies can only be applied to methods.');
    }
    const existing: unknown[] = Reflect.getMetadata(API_PARAMETERS_KEY, handler) ?? [];
    Reflect.defineMetadata(API_PARAMETERS_KEY, [...existing, ...newEntries], handler);
  };
};
