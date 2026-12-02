import { Inject, Injectable, Optional } from '@nestjs/common';

import type { ArgumentMetadata, PipeTransform, Type } from '@nestjs/common';
import type { z } from 'zod';
import type { NormalizedZodNestOptions } from '../../module/options.js';

import { ZOD_NEST_OPTIONS } from '../../module/options.js';
import { ZodValidationPipe } from '../validation.pipe.js';

const boundPipeCache = new WeakMap<z.ZodType, Type<PipeTransform>>();

/**
 * A pipe class with `schema` baked in, handed to Nest as a class so DI injects
 * `ZOD_NEST_OPTIONS` — matching the global pipe's exception factory, logger
 * and parse mode. Property injection keeps it free of constructor metadata.
 */
export const boundZodValidationPipe = (schema: z.ZodType): Type<PipeTransform> => {
  const cached = boundPipeCache.get(schema);
  if (cached !== undefined) {
    return cached;
  }

  @Injectable()
  class BoundZodValidationPipe implements PipeTransform {
    @Optional()
    @Inject(ZOD_NEST_OPTIONS)
    private readonly moduleOptions?: NormalizedZodNestOptions;

    private delegate: ZodValidationPipe | undefined;

    transform(value: unknown, metadata: ArgumentMetadata): Promise<unknown> {
      this.delegate ??= new ZodValidationPipe(schema, this.moduleOptions);
      return this.delegate.transform(value, metadata);
    }
  }

  boundPipeCache.set(schema, BoundZodValidationPipe);
  return BoundZodValidationPipe;
};
