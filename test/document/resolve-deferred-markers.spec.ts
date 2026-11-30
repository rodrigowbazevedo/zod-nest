import type { OpenAPIObject } from '@nestjs/swagger';

import { makeZodDtoMarker } from '../../src';
import { resolveDeferredMarkers } from '../../src/document/resolve-deferred-markers.js';
import { ZOD_NEST_DTO_EXTENSION } from '../../src/schema/constants.js';
import { singleton } from '../../src/schema/singleton.js';

const warnState = singleton('deferred-marker-warn-state', () => ({ warned: false }));

// Markers are swagger placeholders, not real `SchemaObject`s.
const docWithComponent = (className: string, marker: unknown): OpenAPIObject =>
  ({
    openapi: '3.1.0',
    info: { title: 't', version: '0' },
    paths: {},
    components: {
      schemas: {
        [className]: { type: 'object', properties: { [ZOD_NEST_DTO_EXTENSION]: marker } },
      },
    },
  }) as unknown as OpenAPIObject;

const markerOf = (doc: OpenAPIObject, className: string): unknown => {
  const schema = doc.components?.schemas?.[className];
  return schema !== undefined && 'properties' in schema
    ? schema.properties?.[ZOD_NEST_DTO_EXTENSION]
    : undefined;
};

describe('resolveDeferredMarkers', () => {
  beforeEach(() => {
    warnState.warned = false;
  });

  it('resolves a component marker by its component key and drops the resolver', () => {
    const resolver = vi.fn((className?: string) => `${className ?? 'none'}Id`);
    const doc = docWithComponent('FooDto', makeZodDtoMarker('', 'input', resolver));

    resolveDeferredMarkers(doc);

    expect(resolver).toHaveBeenCalledWith('FooDto');
    expect(markerOf(doc, 'FooDto')).toMatchObject({ dtoId: 'FooDtoId', io: 'input' });
    expect(markerOf(doc, 'FooDto')).not.toHaveProperty('resolveDtoId');
  });

  it('resolves a parameter marker without a class name', () => {
    const resolver = vi.fn(() => '_AnonParamDto_1');
    const doc: OpenAPIObject = {
      openapi: '3.1.0',
      info: { title: 't', version: '0' },
      paths: {
        '/x': {
          get: {
            responses: {},
            parameters: [{ in: 'query', name: 'x', ...makeZodDtoMarker('', 'input', resolver) }],
          },
        },
      },
    };

    resolveDeferredMarkers(doc);

    expect(resolver).toHaveBeenCalledWith(undefined);
    expect(doc.paths['/x']?.get?.parameters?.[0]).toMatchObject({ dtoId: '_AnonParamDto_1' });
  });

  it('skips malformed components and path items', () => {
    const doc = {
      openapi: '3.1.0',
      info: { title: 't', version: '0' },
      paths: { '/null-pathitem': null, '/no-params': { get: { responses: {} } } },
      components: { schemas: { Plain: { type: 'string' }, Nullish: null } },
    } as unknown as OpenAPIObject;

    const bare = {
      openapi: '3.1.0',
      info: { title: 't', version: '0' },
    } as unknown as OpenAPIObject;

    expect(() => resolveDeferredMarkers(doc)).not.toThrow();
    expect(() => resolveDeferredMarkers(bare)).not.toThrow();
  });

  it('leaves eager markers untouched', () => {
    const marker = makeZodDtoMarker('FooDto', 'input');
    const doc = docWithComponent('FooDto', marker);

    resolveDeferredMarkers(doc);

    expect(markerOf(doc, 'FooDto')).toBe(marker);
  });

  it('warns once when a DTO resolves to the internal base class name', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    resolveDeferredMarkers(
      docWithComponent(
        'ZodDtoBase',
        makeZodDtoMarker('', 'input', () => 'ZodDtoBase'),
      ),
    );
    resolveDeferredMarkers(
      docWithComponent(
        'ZodDtoBase',
        makeZodDtoMarker('', 'input', () => 'ZodDtoBase'),
      ),
    );

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain('ZodDtoBase');
    warn.mockRestore();
  });
});
