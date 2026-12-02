import 'reflect-metadata';

import { Controller, Get, HttpStatus, Module } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import request from 'supertest';
import { z } from 'zod';

import type { INestApplication } from '@nestjs/common';
import type { ResponseVariant } from '../../src/response/metadata.js';

import { createZodDto, ZodNestModule, ZodResponse, ZodSerializationException } from '../../src';
import { ZodSerializerInterceptor } from '../../src/interceptors/serializer.interceptor.js';
import { normalizeZodNestOptions } from '../../src/module/options.js';
import { ZOD_RESPONSES_METADATA_KEY } from '../../src/response/metadata.js';
import { collect, makeContext, makeFakeLogger, makeNext } from './helpers.js';

class UserDto extends createZodDto(z.object({ id: z.string() }), {
  id: 'GlobalPassthrough_User',
}) {}

const inheritingVariant: ResponseVariant = {
  status: 200,
  kind: 'single',
  dto: UserDto,
  validationSchema: UserDto.schema,
};

const interceptorWith = (passthroughOnError?: boolean): ZodSerializerInterceptor =>
  new ZodSerializerInterceptor(new Reflector(), normalizeZodNestOptions({ passthroughOnError }));

const runInvalid = (
  interceptor: ZodSerializerInterceptor,
  variant: ResponseVariant,
  value: unknown,
): Promise<unknown> => {
  const handler = function handler(): void {};
  Reflect.defineMetadata(ZOD_RESPONSES_METADATA_KEY, [variant], handler);
  return collect(interceptor.intercept(makeContext({ statusCode: 200, handler }), makeNext(value)));
};

describe('ZodSerializerInterceptor — module-level passthroughOnError default', () => {
  it('stays strict when neither module nor variant sets it', async () => {
    await expect(
      runInvalid(interceptorWith(), inheritingVariant, { id: 42 }),
    ).rejects.toBeInstanceOf(ZodSerializationException);
  });

  it('stays strict when the interceptor runs without module options', async () => {
    const interceptor = new ZodSerializerInterceptor(new Reflector());
    await expect(runInvalid(interceptor, inheritingVariant, { id: 42 })).rejects.toBeInstanceOf(
      ZodSerializationException,
    );
  });

  it('passes through when the module default is true and the variant inherits', async () => {
    const original = { id: 42 };
    const result = await runInvalid(interceptorWith(true), inheritingVariant, original);
    expect(result).toBe(original);
  });

  it('lets an explicit variant `false` override a module default of true', async () => {
    await expect(
      runInvalid(
        interceptorWith(true),
        { ...inheritingVariant, passthroughOnError: false },
        { id: 42 },
      ),
    ).rejects.toBeInstanceOf(ZodSerializationException);
  });

  it('lets an explicit variant `true` override a module default of false', async () => {
    const original = { id: 42 };
    const result = await runInvalid(
      interceptorWith(false),
      { ...inheritingVariant, passthroughOnError: true },
      original,
    );
    expect(result).toBe(original);
  });

  it('logs inherited soft failures at warn severity', async () => {
    const logger = makeFakeLogger();
    const interceptor = new ZodSerializerInterceptor(
      new Reflector(),
      normalizeZodNestOptions({ passthroughOnError: true, validationLogs: true, logger }),
    );
    await runInvalid(interceptor, inheritingVariant, { id: 42 });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
  });
});

@Controller('global-passthrough')
class GlobalPassthroughController {
  @Get('inherit')
  @ZodResponse({ type: UserDto })
  inherit(): unknown {
    return { id: 42 };
  }

  @Get('strict')
  @ZodResponse({ type: UserDto, passthroughOnError: false })
  strict(): unknown {
    return { id: 42 };
  }
}

@Module({
  imports: [ZodNestModule.forRoot({ passthroughOnError: true })],
  controllers: [GlobalPassthroughController],
})
class GlobalPassthroughAppModule {}

describe('ZodNestModule.forRoot({ passthroughOnError: true }) — end-to-end', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await NestFactory.create(GlobalPassthroughAppModule, { logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('emits the original body for a variant that inherits the default', async () => {
    const res = await request(app.getHttpServer()).get('/global-passthrough/inherit');
    expect(res.status).toBe(HttpStatus.OK);
    expect(res.body).toEqual({ id: 42 });
  });

  it('returns 500 for a variant that explicitly opts back into strict mode', async () => {
    const res = await request(app.getHttpServer()).get('/global-passthrough/strict');
    expect(res.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
  });
});
