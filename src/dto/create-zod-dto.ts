import type { z } from 'zod';
import type { ZodNestRegistry } from '../schema/registry.js';
import type { CreateZodDtoOptions, Io, ZodDto } from './dto.types.js';

import { ANON_PARAM_DTO_PREFIX, resolveAnonId } from '../schema/anon-id.js';
import { ZOD_NEST_DTO_EXTENSION } from '../schema/constants.js';
import { defaultRegistry, registerSchema } from '../schema/registry.js';
import { singleton } from '../schema/singleton.js';
import { makeZodDtoMarker } from './marker.js';
import { resolveOutput } from './output-dto.js';
import { ZOD_DTO_SYMBOL } from './symbols.js';

// Shared, not module-local: two copies of the package would each start at 0
// and mint the same `_AnonZodDto_<n>` id for different DTOs.
const anonState = singleton('anon-dto-state', () => ({ counter: 0, warned: false }));

const resolveFallbackId = (className: string): string => {
  if (className !== '' && className.length > 1) {
    return className;
  }
  anonState.counter += 1;
  const fallback = `_AnonZodDto_${anonState.counter}`;
  if (!anonState.warned) {
    anonState.warned = true;
    // eslint-disable-next-line no-console
    console.warn(
      `[zod-nest] Could not resolve a DTO id from class name (got "${className}"). ` +
        `Using "${fallback}". Set an explicit id via \`schema.meta({ id: 'Foo' })\` ` +
        `(preferred) or \`createZodDto(schema, { id: 'Foo' })\` — important under ` +
        `minification, where class names become single mangled characters.`,
    );
  }
  return fallback;
};

export const createZodDto = <TSchema extends z.ZodType>(
  schema: TSchema,
  options?: CreateZodDtoOptions,
): ZodDto<TSchema> => {
  const registry: ZodNestRegistry = options?.registry ?? defaultRegistry;
  const io: Io = 'input';
  let cachedId: string | undefined;

  const resolveNamedId = (): string | undefined => {
    if (cachedId !== undefined) {
      return cachedId;
    }
    cachedId = registerSchema(schema, registry, { id: options?.id, expose: options?.expose });
    return cachedId;
  };

  const ensureRegistered = (className: string): string => {
    const named = resolveNamedId();
    if (named !== undefined) {
      return named;
    }
    cachedId = resolveFallbackId(className);
    registry.register(schema, cachedId, { expose: options?.expose });
    return cachedId;
  };

  const registerAnonymous = (): string => {
    const named = resolveNamedId();
    if (named !== undefined) {
      return named;
    }
    cachedId = resolveAnonId(schema, ANON_PARAM_DTO_PREFIX);
    registry.register(schema, cachedId, { anonymous: true, expose: options?.expose });
    return cachedId;
  };

  const resolveDeferredId = (className?: string): string =>
    className === undefined ? registerAnonymous() : ensureRegistered(className);

  const ZodDtoBase = class {
    static readonly schema = schema;
    static readonly io: Io = io;
    static readonly [ZOD_DTO_SYMBOL] = true as const;

    static get id(): string {
      return ensureRegistered(this.name);
    }

    static get Output(): ZodDto<TSchema> {
      return resolveOutput(this as unknown as ZodDto<TSchema>, schema);
    }

    static parse(input: unknown): z.infer<TSchema> {
      return schema.parse(input) as z.infer<TSchema>;
    }

    static safeParse(input: unknown): z.ZodSafeParseResult<z.infer<TSchema>> {
      return schema.safeParse(input) as z.ZodSafeParseResult<z.infer<TSchema>>;
    }

    static _OPENAPI_METADATA_FACTORY(): Record<string, unknown> {
      // @nestjs/swagger >=12.1.3 only calls an owned factory, so `this` is the
      // base, not the subclass; defer the class-name fallback to `applyZodNest`.
      if (this === ZodDtoBase && resolveNamedId() === undefined) {
        return { [ZOD_NEST_DTO_EXTENSION]: makeZodDtoMarker('', io, resolveDeferredId) };
      }
      return { [ZOD_NEST_DTO_EXTENSION]: makeZodDtoMarker(ensureRegistered(this.name), io) };
    }
  };

  return ZodDtoBase as unknown as ZodDto<TSchema>;
};
