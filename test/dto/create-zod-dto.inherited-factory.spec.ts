import 'reflect-metadata';

import { Body, Controller, Get, Module, Post, Query } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { z } from 'zod';

import {
  applyZodNest,
  createZodDto,
  isZodDtoMarker,
  ZOD_NEST_DTO_EXTENSION,
  ZodResponse,
} from '../../src';

const buildDocument = async (module: new () => unknown) => {
  const app = await NestFactory.create(module, { logger: false });
  const config = new DocumentBuilder()
    .setTitle('t')
    .setVersion('0')
    .setOpenAPIVersion('3.1.0')
    .build();
  const doc = applyZodNest(SwaggerModule.createDocument(app, config));
  await app.close();
  return doc;
};

// https://github.com/rodrigowbazevedo/zod-nest/issues/207
describe('createZodDto — factory invoked on the shared base class', () => {
  it('does not poison the subclass id when the factory runs on the base first', () => {
    const Base = createZodDto(z.object({ a: z.string() }));
    class InheritedFactory_PoisonDto extends Base {}

    const marker = Base._OPENAPI_METADATA_FACTORY()[ZOD_NEST_DTO_EXTENSION];

    expect(isZodDtoMarker(marker)).toBe(true);
    expect(InheritedFactory_PoisonDto.id).toBe('InheritedFactory_PoisonDto');
  });

  it('falls back to an anonymous param id when no class name is available', () => {
    const Base = createZodDto(z.object({ a: z.string() }));
    class InheritedFactory_AnonParamDto extends Base {}

    const marker = Base._OPENAPI_METADATA_FACTORY()[ZOD_NEST_DTO_EXTENSION];
    if (!isZodDtoMarker(marker) || marker.resolveDtoId === undefined) {
      throw new Error('expected a deferred marker');
    }
    const dtoId = marker.resolveDtoId();

    expect(dtoId).toMatch(/^_AnonParamDto_\d+$/);
    expect(InheritedFactory_AnonParamDto.id).toBe(dtoId);
  });

  it('emits an eager marker once a meta id is known', () => {
    const Base = createZodDto(z.object({ a: z.string() }).meta({ id: 'InheritedFactory_MetaId' }));

    const marker = Base._OPENAPI_METADATA_FACTORY()[ZOD_NEST_DTO_EXTENSION];

    expect(marker).toMatchObject({ dtoId: 'InheritedFactory_MetaId' });
    expect(marker).not.toHaveProperty('resolveDtoId');
  });

  it('names meta-less DTO components after their subclasses', async () => {
    class InheritedFactory_ADto extends createZodDto(z.object({ a: z.string() })) {}
    class InheritedFactory_BDto extends createZodDto(z.object({ b: z.number() })) {}

    @Controller('inherited-factory')
    class InheritedFactoryController {
      @Post()
      @ZodResponse({ status: 201, type: InheritedFactory_BDto })
      create(@Body() body: InheritedFactory_ADto): InheritedFactory_BDto {
        return { b: body.a.length };
      }
    }

    @Module({ controllers: [InheritedFactoryController] })
    class InheritedFactoryModule {}

    const doc = await buildDocument(InheritedFactoryModule);

    const schemas = doc.components?.schemas ?? {};
    const serialized = JSON.stringify(doc);
    expect(Object.keys(schemas)).toEqual(
      expect.arrayContaining(['InheritedFactory_ADto', 'InheritedFactory_BDto']),
    );
    expect(serialized).not.toContain('ZodDtoBase');
    expect(serialized).not.toContain('ERROR:');
  });

  it('expands a meta-less @Query() DTO into per-field parameters', async () => {
    class InheritedFactory_QueryDto extends createZodDto(
      z.object({ q: z.string(), page: z.string() }),
    ) {}

    @Controller('inherited-factory-query')
    class InheritedFactoryQueryController {
      @Get()
      list(@Query() query: InheritedFactory_QueryDto): string {
        return query.q;
      }
    }

    @Module({ controllers: [InheritedFactoryQueryController] })
    class InheritedFactoryQueryModule {}

    const doc = await buildDocument(InheritedFactoryQueryModule);

    const parameters = doc.paths['/inherited-factory-query']?.get?.parameters ?? [];
    expect(parameters.map((param) => ('name' in param ? param.name : undefined))).toEqual([
      'q',
      'page',
    ]);
  });

  it('keeps the class name when a DTO is used as both @Body() and @Query()', async () => {
    class InheritedFactory_SharedDto extends createZodDto(z.object({ s: z.string() })) {}

    @Controller('inherited-factory-shared')
    class InheritedFactorySharedController {
      @Get()
      list(@Query() query: InheritedFactory_SharedDto): string {
        return query.s;
      }

      @Post()
      create(@Body() body: InheritedFactory_SharedDto): string {
        return body.s;
      }
    }

    @Module({ controllers: [InheritedFactorySharedController] })
    class InheritedFactorySharedModule {}

    const doc = await buildDocument(InheritedFactorySharedModule);

    expect(Object.keys(doc.components?.schemas ?? {})).toContain('InheritedFactory_SharedDto');
    expect(InheritedFactory_SharedDto.id).toBe('InheritedFactory_SharedDto');
  });
});
