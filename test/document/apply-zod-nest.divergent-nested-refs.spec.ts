import 'reflect-metadata';

import { Body, Controller, Get, Post } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { z } from 'zod';

import type { INestApplication } from '@nestjs/common';
import type { OpenAPIObject } from '@nestjs/swagger';

import { applyZodNest, createZodDto, ZodResponse } from '../../src';
import { walkRefs } from '../../src/document/walk-refs.js';
import { validateOpenApi } from './openapi-validator.js';

const AccountSchema = z.object({ id: z.number().default(0) }).meta({ id: 'Nested_Account' });
const AssignmentSchema = z
  .strictObject({ id: z.number(), account: AccountSchema.optional() })
  .meta({ id: 'Nested_Assignment' });
class AssignmentDto extends createZodDto(AssignmentSchema) {}

@Controller('nested')
class NestedController {
  @Get('account')
  @ZodResponse({ type: AccountSchema })
  account(): void {}

  @Post('assignment')
  @ZodResponse({ type: AssignmentDto })
  createAssignment(@Body() _body: AssignmentDto): void {}

  @Get('assignment')
  @ZodResponse({ type: AssignmentSchema })
  assignment(): void {}
}

type OperationObject = NonNullable<OpenAPIObject['paths'][string]['get']>;

const ref = (id: string): string => `#/components/schemas/${id}`;

const refsWithin = (node: unknown): string[] => {
  const refs: string[] = [];
  walkRefs(node, (value) => {
    refs.push(value);
    return undefined;
  });
  return refs;
};

describe('applyZodNest — nested refs to a divergent schema (#214)', () => {
  let app: INestApplication;
  let doc: OpenAPIObject;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [DiscoveryModule],
      controllers: [NestedController],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    const config = new DocumentBuilder().setTitle('t').setVersion('v').setOpenAPIVersion('3.1.0');
    doc = applyZodNest(SwaggerModule.createDocument(app, config.build()));
  });

  afterAll(() => app.close());

  const schemas = (): Record<string, unknown> => doc.components?.schemas ?? {};
  const operation = (method: 'get' | 'post'): OperationObject | undefined =>
    doc.paths['/nested/assignment']?.[method];

  it('splits the equal-bodied parent into input and output copies', () => {
    expect(refsWithin(schemas()['Nested_Assignment'])).toEqual([ref('Nested_Account')]);
    expect(refsWithin(schemas()['Nested_AssignmentOutput'])).toEqual([ref('Nested_AccountOutput')]);
  });

  it('routes responses through the output copy', () => {
    expect(refsWithin(operation('get')?.responses)).toEqual([ref('Nested_AssignmentOutput')]);
  });

  it('keeps the request body on the input copy', () => {
    expect(refsWithin(operation('post')?.requestBody)).toEqual([ref('Nested_Assignment')]);
  });

  it('emits a valid OpenAPI document', () => {
    expect(() => validateOpenApi(doc)).not.toThrow();
  });
});

const PlainUserSchema = z.object({ id: z.string() }).meta({ id: 'Plain_User' });
const PlainTeamSchema = z
  .object({ name: z.string(), members: z.array(PlainUserSchema) })
  .meta({ id: 'Plain_Team' });
class PlainTeamDto extends createZodDto(PlainTeamSchema) {}

@Controller('plain')
class PlainController {
  @Post('team')
  @ZodResponse({ type: PlainTeamDto })
  createTeam(@Body() _body: PlainTeamDto): void {}

  @Get('team')
  @ZodResponse({ type: PlainTeamSchema })
  team(): void {}
}

describe('applyZodNest — plain z.object trees (#216)', () => {
  let app: INestApplication;
  let swaggerDoc: () => OpenAPIObject;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [DiscoveryModule],
      controllers: [PlainController],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    const config = new DocumentBuilder().setTitle('t').setVersion('v').setOpenAPIVersion('3.1.0');
    swaggerDoc = () => SwaggerModule.createDocument(app, config.build());
  });

  afterAll(() => app.close());

  const outputKeys = (doc: OpenAPIObject): string[] =>
    Object.keys(doc.components?.schemas ?? {}).filter((key) => key.endsWith('Output'));

  it('emits no Output copies when the only divergence is additionalProperties', () => {
    const doc = applyZodNest(swaggerDoc());

    expect(outputKeys(doc)).toEqual([]);
    expect(refsWithin(doc.paths['/plain/team']?.get?.responses)).toEqual([ref('Plain_Team')]);
    expect(() => validateOpenApi(doc)).not.toThrow();
  });

  it('keeps the split with strictOutputObjects: true', () => {
    const doc = applyZodNest(swaggerDoc(), { strictOutputObjects: true });

    expect(outputKeys(doc).sort()).toEqual(['Plain_TeamOutput', 'Plain_UserOutput']);
    expect(refsWithin(doc.paths['/plain/team']?.get?.responses)).toEqual([ref('Plain_TeamOutput')]);
  });
});
