import 'reflect-metadata';

import { Body, Controller, Get, HttpException, HttpStatus, Module, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { expectTypeOf } from 'expect-type';
import request from 'supertest';
import { z } from 'zod';

import type { INestApplication, Type } from '@nestjs/common';
import type { OpenAPIObject } from '@nestjs/swagger';
import type { NextFunction, Request, Response } from 'express';

import {
  applyZodNest,
  createRegistry,
  createZodDto,
  ZodBody,
  ZodCookies,
  ZodHeaders,
  ZodNestModule,
  ZodQuery,
} from '../../src';

const registry = createRegistry();

const FieldBase = z.object({ name: z.string() });
const CreateFieldSchema = z
  .discriminatedUnion('governance_type', [
    FieldBase.extend({
      governance_type: z.literal('date'),
      date: z.object({ format: z.string() }),
    }).meta({ id: 'Param_CreateDateField' }),
    FieldBase.extend({
      governance_type: z.literal('list'),
      list_governance: z.object({ listId: z.number() }),
    }).meta({ id: 'Param_CreateListField' }),
  ])
  .meta({ id: 'Param_CreateField' });
type CreateField = z.infer<typeof CreateFieldSchema>;

const ObjectBodySchema = z.object({ name: z.string() });
class ObjectBodyDto extends createZodDto(ObjectBodySchema, { id: 'Param_ObjectBody', registry }) {}

const ListQuerySchema = z.object({ q: z.string(), page: z.coerce.number().int().min(1) });
const TraceHeadersSchema = z.object({ 'x-trace-id': z.string().min(3) });
const SessionCookiesSchema = z.object({ session: z.string() });

@Controller('fields')
class FieldsController {
  @Post()
  create(@ZodBody(CreateFieldSchema, { registry }) body: CreateField): CreateField {
    return body;
  }

  @Post('object')
  createObject(@Body() body: ObjectBodyDto): ObjectBodyDto {
    return body;
  }

  @Get()
  list(
    @ZodQuery(ListQuerySchema, { registry }) query: z.infer<typeof ListQuerySchema>,
  ): z.infer<typeof ListQuerySchema> {
    return query;
  }

  @Get('trace')
  trace(
    @ZodHeaders(TraceHeadersSchema, { registry }) headers: z.infer<typeof TraceHeadersSchema>,
  ): { traceId: string } {
    return { traceId: headers['x-trace-id'] };
  }

  @Get('session')
  session(
    @ZodCookies(SessionCookiesSchema, { registry }) cookies: z.infer<typeof SessionCookiesSchema>,
  ): z.infer<typeof SessionCookiesSchema> {
    return cookies;
  }
}

class TeapotException extends HttpException {
  constructor() {
    super('teapot', HttpStatus.I_AM_A_TEAPOT);
  }
}

@Module({ imports: [ZodNestModule.forRoot()], controllers: [FieldsController] })
class DefaultModule {}

@Module({
  imports: [ZodNestModule.forRoot({ createValidationException: () => new TeapotException() })],
  controllers: [FieldsController],
})
class CustomFactoryModule {}

@Module({ controllers: [FieldsController] })
class NoZodNestModule {}

const fakeCookieParser = (req: Request, _res: Response, next: NextFunction): void => {
  const raw = req.headers['x-test-session'];
  if (typeof raw === 'string') {
    Reflect.set(req, 'cookies', { session: raw });
  }
  next();
};

const start = async (module: Type<unknown>): Promise<INestApplication> => {
  const app = await NestFactory.create(module, { logger: false, abortOnError: false });
  app.use(fakeCookieParser);
  await app.init();
  return app;
};

const validField: CreateField = {
  name: 'Launch date',
  governance_type: 'date',
  date: { format: 'YYYY-MM-DD' },
};

describe('Zod param decorators — validate through DI with module options', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await start(DefaultModule);
  });

  afterAll(async () => {
    await app.close();
  });

  it('accepts a valid discriminated-union body and returns the parsed value', async () => {
    const response = await request(app.getHttpServer()).post('/fields').send(validField);

    expect(response.status).toBe(HttpStatus.CREATED);
    expect(response.body).toEqual(validField);
  });

  it('rejects a body that mismatches its variant with the standard 400', async () => {
    const response = await request(app.getHttpServer())
      .post('/fields')
      .send({ name: 'Launch date', governance_type: 'date', list_governance: { listId: 1 } });

    expect(response.status).toBe(HttpStatus.BAD_REQUEST);
    expect(response.body.message).toBe('Validation failed');
    expect(response.body.errors.properties.date).toBeDefined();
  });

  it('produces the same 400 envelope as an object DTO body', async () => {
    const unionResponse = await request(app.getHttpServer()).post('/fields').send({ name: 1 });
    const objectResponse = await request(app.getHttpServer())
      .post('/fields/object')
      .send({ name: 1 });

    expect(unionResponse.status).toBe(objectResponse.status);
    expect(Object.keys(unionResponse.body).sort()).toEqual(Object.keys(objectResponse.body).sort());
    expect(unionResponse.body.errorCode).toBe(objectResponse.body.errorCode);
  });

  it('validates and coerces query params', async () => {
    const ok = await request(app.getHttpServer()).get('/fields').query({ q: 'a', page: '2' });
    const bad = await request(app.getHttpServer()).get('/fields').query({ q: 'a', page: '0' });

    expect(ok.status).toBe(HttpStatus.OK);
    expect(ok.body).toEqual({ q: 'a', page: 2 });
    expect(bad.status).toBe(HttpStatus.BAD_REQUEST);
  });

  it('validates headers', async () => {
    const ok = await request(app.getHttpServer()).get('/fields/trace').set('x-trace-id', 'abc123');
    const bad = await request(app.getHttpServer()).get('/fields/trace').set('x-trace-id', 'a');

    expect(ok.status).toBe(HttpStatus.OK);
    expect(ok.body).toEqual({ traceId: 'abc123' });
    expect(bad.status).toBe(HttpStatus.BAD_REQUEST);
  });

  it('validates cookies, treating unparsed cookies as an empty object', async () => {
    const ok = await request(app.getHttpServer())
      .get('/fields/session')
      .set('x-test-session', 's1');
    const missing = await request(app.getHttpServer()).get('/fields/session');

    expect(ok.status).toBe(HttpStatus.OK);
    expect(ok.body).toEqual({ session: 's1' });
    expect(missing.status).toBe(HttpStatus.BAD_REQUEST);
  });
});

describe('Zod param decorators — module createValidationException', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await start(CustomFactoryModule);
  });

  afterAll(async () => {
    await app.close();
  });

  it('uses the module-level exception factory', async () => {
    const response = await request(app.getHttpServer()).post('/fields').send({ name: 1 });

    expect(response.status).toBe(HttpStatus.I_AM_A_TEAPOT);
  });
});

describe('Zod param decorators — without ZodNestModule', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await start(NoZodNestModule);
  });

  afterAll(async () => {
    await app.close();
  });

  it('still validates with the default exception', async () => {
    const valid = await request(app.getHttpServer()).post('/fields').send(validField);
    const invalid = await request(app.getHttpServer()).post('/fields').send({ name: 1 });

    expect(valid.status).toBe(HttpStatus.CREATED);
    expect(invalid.status).toBe(HttpStatus.BAD_REQUEST);
  });
});

describe('Zod param decorators — OpenAPI', () => {
  let doc: OpenAPIObject;

  beforeAll(async () => {
    const app = await start(DefaultModule);
    const config = new DocumentBuilder()
      .setTitle('param')
      .setVersion('v')
      .setOpenAPIVersion('3.1.0')
      .build();
    doc = applyZodNest(SwaggerModule.createDocument(app, config), { registry });
    await app.close();
  });

  it('references the union component from the request body', () => {
    const operation = doc.paths['/fields']?.post;
    expect(operation?.requestBody).toMatchObject({
      required: true,
      content: {
        'application/json': { schema: { $ref: '#/components/schemas/Param_CreateField' } },
      },
    });
  });

  it('emits oneOf for the union component', () => {
    const component = doc.components?.schemas?.Param_CreateField;
    expect(component).toMatchObject({
      oneOf: [
        { $ref: '#/components/schemas/Param_CreateDateField' },
        { $ref: '#/components/schemas/Param_CreateListField' },
      ],
    });
  });

  it('documents query, header and cookie params', () => {
    const queryNames = (doc.paths['/fields']?.get?.parameters ?? []).map((parameter) =>
      'name' in parameter ? parameter.name : undefined,
    );
    const traceParameters = doc.paths['/fields/trace']?.get?.parameters ?? [];
    const sessionParameters = doc.paths['/fields/session']?.get?.parameters ?? [];

    expect(queryNames).toEqual(['q', 'page']);
    expect(traceParameters).toContainEqual(
      expect.objectContaining({ name: 'x-trace-id', in: 'header' }),
    );
    expect(sessionParameters).toContainEqual(
      expect.objectContaining({ name: 'session', in: 'cookie' }),
    );
  });
});

describe('Zod param decorators — types', () => {
  it('are usable on both methods and parameters', () => {
    expectTypeOf(ZodBody(CreateFieldSchema)).toMatchTypeOf<MethodDecorator>();
    expectTypeOf(ZodBody(CreateFieldSchema)).toMatchTypeOf<ParameterDecorator>();
    expectTypeOf(ZodQuery(ListQuerySchema)).toMatchTypeOf<ParameterDecorator>();
    expectTypeOf(ZodHeaders(TraceHeadersSchema)).toMatchTypeOf<ParameterDecorator>();
    expectTypeOf(ZodCookies(SessionCookiesSchema)).toMatchTypeOf<ParameterDecorator>();
  });

  it('keeps the precise union type on the handler argument', () => {
    expectTypeOf<Parameters<FieldsController['create']>[0]>().toEqualTypeOf<CreateField>();
  });
});
