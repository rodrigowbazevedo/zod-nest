import type { OpenAPIObject } from '@nestjs/swagger';
import type { CollectedUsage } from '../../src/document/collect-usage.js';

import { ZodNestDocumentError } from '../../src/document/errors.js';
import { mergeSchemas } from '../../src/document/merge-schemas.js';

const emptyDoc = (): OpenAPIObject =>
  ({
    openapi: '3.1.0',
    info: { title: 't', version: 'v' },
    paths: {},
    components: { schemas: {} },
  }) as OpenAPIObject;

const usage = (override: Partial<CollectedUsage> = {}): CollectedUsage => ({
  inputExposedIds: new Set(),
  outputExposedIds: new Set(),
  classToDtoId: new Map(),
  ...override,
});

const NO_COLLISIONS = new Map<string, ReadonlySet<unknown>>();

const schemasOf = (doc: OpenAPIObject): Record<string, unknown> =>
  doc.components?.schemas as Record<string, unknown>;

describe('mergeSchemas — suffix truth table', () => {
  it('input-only → writes inputSchemas[id] to components.schemas[id]', () => {
    const doc = emptyDoc();
    const result = mergeSchemas({
      doc,
      inputSchemas: new Map([['User', { type: 'object', properties: { id: { type: 'string' } } }]]),
      outputSchemas: new Map(),
      collected: usage({ inputExposedIds: new Set(['User']) }),
      collisions: NO_COLLISIONS,
    });

    expect(schemasOf(doc).User).toEqual({
      type: 'object',
      properties: { id: { type: 'string' } },
    });
    expect(result.divergentOutputIds.size).toBe(0);
    expect(result.renames.size).toBe(0);
  });

  it('output-only → writes outputSchemas[id] to components.schemas[id]', () => {
    const doc = emptyDoc();
    mergeSchemas({
      doc,
      inputSchemas: new Map(),
      outputSchemas: new Map([
        ['User', { type: 'object', properties: { id: { type: 'string' } } }],
      ]),
      collected: usage({ outputExposedIds: new Set(['User']) }),
      collisions: NO_COLLISIONS,
    });

    expect(schemasOf(doc).User).toEqual({
      type: 'object',
      properties: { id: { type: 'string' } },
    });
  });

  it('both & byte-equal → writes one entry as components.schemas[id]', () => {
    const doc = emptyDoc();
    const body = { type: 'object', properties: { a: { type: 'string' }, b: { type: 'number' } } };
    const result = mergeSchemas({
      doc,
      inputSchemas: new Map([['Foo', body]]),
      outputSchemas: new Map([['Foo', { ...body }]]), // different reference, same content
      collected: usage({
        inputExposedIds: new Set(['Foo']),
        outputExposedIds: new Set(['Foo']),
      }),
      collisions: NO_COLLISIONS,
    });

    expect(schemasOf(doc).Foo).toEqual(body);
    expect(schemasOf(doc).FooOutput).toBeUndefined();
    expect(result.divergentOutputIds.size).toBe(0);
  });

  it('both & differ → input as id, output as <id>Output; divergentOutputIds tracks the id', () => {
    const doc = emptyDoc();
    const result = mergeSchemas({
      doc,
      inputSchemas: new Map([['Person', { type: 'object', required: [] }]]),
      outputSchemas: new Map([['Person', { type: 'object', required: ['name'] }]]),
      collected: usage({
        inputExposedIds: new Set(['Person']),
        outputExposedIds: new Set(['Person']),
      }),
      collisions: NO_COLLISIONS,
    });

    expect(schemasOf(doc).Person).toEqual({ type: 'object', required: [] });
    expect(schemasOf(doc).PersonOutput).toEqual({ type: 'object', required: ['name'] });
    expect([...result.divergentOutputIds]).toEqual(['Person']);
  });

  it('both-exposed but one side has no emitted body → not byte-equal, writes the present side', () => {
    const doc = emptyDoc();
    const result = mergeSchemas({
      doc,
      // `Half` is exposed on both sides, but only the output body was emitted —
      // the input body is `undefined`, so canonical equality short-circuits to
      // "not equal" and only the defined side is written.
      inputSchemas: new Map(),
      outputSchemas: new Map([['Half', { type: 'object', required: ['name'] }]]),
      collected: usage({
        inputExposedIds: new Set(['Half']),
        outputExposedIds: new Set(['Half']),
      }),
      collisions: NO_COLLISIONS,
    });

    expect(schemasOf(doc).Half).toBeUndefined();
    expect(schemasOf(doc).HalfOutput).toEqual({ type: 'object', required: ['name'] });
    expect([...result.divergentOutputIds]).toEqual(['Half']);
  });

  it('canonical equality treats key-reordered objects as equal', () => {
    const doc = emptyDoc();
    mergeSchemas({
      doc,
      inputSchemas: new Map([['Sorted', { a: 1, b: 2 }]]),
      outputSchemas: new Map([['Sorted', { b: 2, a: 1 }]]),
      collected: usage({
        inputExposedIds: new Set(['Sorted']),
        outputExposedIds: new Set(['Sorted']),
      }),
      collisions: NO_COLLISIONS,
    });

    expect(schemasOf(doc).Sorted).toEqual({ a: 1, b: 2 });
    expect(schemasOf(doc).SortedOutput).toBeUndefined();
  });
});

describe('mergeSchemas — className → dtoId rename', () => {
  it('drops the className entry when dtoId differs and reports the rename', () => {
    const doc = emptyDoc();
    doc.components = {
      schemas: {
        FooDto: {
          type: 'object',
          properties: { 'x-zod-nest-dto': { __zodNestDto: true, dtoId: 'Bar', io: 'input' } },
        } as never,
      },
    };

    const result = mergeSchemas({
      doc,
      inputSchemas: new Map([['Bar', { type: 'object', properties: { id: { type: 'string' } } }]]),
      outputSchemas: new Map(),
      collected: usage({
        inputExposedIds: new Set(['Bar']),
        classToDtoId: new Map([['FooDto', 'Bar']]),
      }),
      collisions: NO_COLLISIONS,
    });

    expect(schemasOf(doc).Bar).toEqual({
      type: 'object',
      properties: { id: { type: 'string' } },
    });
    expect(schemasOf(doc).FooDto).toBeUndefined();
    expect([...result.renames]).toEqual([['FooDto', 'Bar']]);
  });

  it('keeps the marker entry untouched when dtoId matches className (in-place replace)', () => {
    const doc = emptyDoc();
    doc.components = {
      schemas: {
        User: {
          type: 'object',
          properties: { 'x-zod-nest-dto': { __zodNestDto: true, dtoId: 'User', io: 'input' } },
        } as never,
      },
    };

    const result = mergeSchemas({
      doc,
      inputSchemas: new Map([['User', { type: 'object', properties: { id: { type: 'string' } } }]]),
      outputSchemas: new Map(),
      collected: usage({
        inputExposedIds: new Set(['User']),
        classToDtoId: new Map([['User', 'User']]),
      }),
      collisions: NO_COLLISIONS,
    });

    expect(schemasOf(doc).User).toEqual({
      type: 'object',
      properties: { id: { type: 'string' } },
    });
    expect(result.renames.size).toBe(0);
  });

  it('throws AMBIGUOUS_RENAME when two distinct bodies target the same dtoId', () => {
    const doc = emptyDoc();
    doc.components = {
      schemas: {
        // Existing key (non-marker, non-equal body) at the rename target
        Bar: { type: 'object', properties: { existing: { type: 'string' } } } as never,
      },
    };

    expect(() =>
      mergeSchemas({
        doc,
        inputSchemas: new Map([
          ['Bar', { type: 'object', properties: { fresh: { type: 'number' } } }],
        ]),
        outputSchemas: new Map(),
        collected: usage({
          inputExposedIds: new Set(['Bar']),
          classToDtoId: new Map([['FooDto', 'Bar']]),
        }),
        collisions: NO_COLLISIONS,
      }),
    ).toThrow(ZodNestDocumentError);
  });

  it('AMBIGUOUS_RENAME error carries the conflicting key in details', () => {
    const doc = emptyDoc();
    doc.components = {
      schemas: { Bar: { type: 'string' } as never },
    };

    let caught: unknown;
    try {
      mergeSchemas({
        doc,
        inputSchemas: new Map([['Bar', { type: 'number' }]]),
        outputSchemas: new Map(),
        collected: usage({ inputExposedIds: new Set(['Bar']) }),
        collisions: NO_COLLISIONS,
      });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(ZodNestDocumentError);
    expect((caught as ZodNestDocumentError).code).toBe('AMBIGUOUS_RENAME');
    expect((caught as ZodNestDocumentError).details.key).toBe('Bar');
  });

  it('flags a body that predates zod-nest and points at the native Standard Schema path', () => {
    const doc = emptyDoc();
    // What `@Body({ schema })` leaves behind on NestJS 12: a real, already
    // converted component under the same id zod-nest is about to emit.
    doc.components = {
      schemas: { Bar: { type: 'object', properties: { role: { enum: ['admin'] } } } as never },
    };

    let caught: unknown;
    try {
      mergeSchemas({
        doc,
        inputSchemas: new Map([
          ['Bar', { type: 'object', properties: { role: { const: 'admin' } } }],
        ]),
        outputSchemas: new Map(),
        collected: usage({ inputExposedIds: new Set(['Bar']) }),
        collisions: NO_COLLISIONS,
      });
    } catch (e) {
      caught = e;
    }

    const error = caught as ZodNestDocumentError;
    expect(error.details.preexisting).toBe(true);
    expect(error.message).toContain('@Body({ schema })');
    expect(error.message).toContain('createZodDto');
  });

  it('does not blame the native path when two emitted ids collide on one key', () => {
    const doc = emptyDoc();

    let caught: unknown;
    try {
      mergeSchemas({
        doc,
        // `Foo` diverges, so it writes `FooOutput` — colliding with the
        // separately registered `FooOutput` id.
        inputSchemas: new Map([
          ['Foo', { type: 'object', properties: { a: { type: 'string' } } }],
          ['FooOutput', { type: 'object', properties: { b: { type: 'string' } } }],
        ]),
        outputSchemas: new Map([
          ['Foo', { type: 'object', properties: { a: { type: 'number' } } }],
        ]),
        collected: usage({
          inputExposedIds: new Set(['Foo', 'FooOutput']),
          outputExposedIds: new Set(['Foo']),
        }),
        collisions: NO_COLLISIONS,
      });
    } catch (e) {
      caught = e;
    }

    const error = caught as ZodNestDocumentError;
    expect(error.code).toBe('AMBIGUOUS_RENAME');
    expect(error.details.preexisting).toBe(false);
    expect(error.message).toContain('<Id>Output');
    expect(error.message).not.toContain('@Body({ schema })');
  });
});

describe('mergeSchemas — collision decoration', () => {
  it('replaces the body with the duplicate-id error marker', () => {
    const doc = emptyDoc();
    mergeSchemas({
      doc,
      inputSchemas: new Map([['Dup', { type: 'object' }]]),
      outputSchemas: new Map(),
      collected: usage({ inputExposedIds: new Set(['Dup']) }),
      collisions: new Map([['Dup', new Set([{}, {}])]]),
    });

    expect(schemasOf(doc).Dup).toEqual({
      description: 'ERROR: duplicate zod-nest id <Dup>',
      'x-zod-nest-error': 'duplicate-id',
    });
  });

  it('decorates both id and idOutput when the divergent output exists', () => {
    const doc = emptyDoc();
    mergeSchemas({
      doc,
      inputSchemas: new Map([['Dup', { type: 'object', required: [] }]]),
      outputSchemas: new Map([['Dup', { type: 'object', required: ['x'] }]]),
      collected: usage({
        inputExposedIds: new Set(['Dup']),
        outputExposedIds: new Set(['Dup']),
      }),
      collisions: new Map([['Dup', new Set([{}, {}])]]),
    });

    expect(schemasOf(doc).Dup).toMatchObject({ 'x-zod-nest-error': 'duplicate-id' });
    expect(schemasOf(doc).DupOutput).toMatchObject({ 'x-zod-nest-error': 'duplicate-id' });
  });

  it('skips collisions for ids not present in components.schemas', () => {
    const doc = emptyDoc();
    expect(() =>
      mergeSchemas({
        doc,
        inputSchemas: new Map(),
        outputSchemas: new Map(),
        collected: usage(),
        collisions: new Map([['Ghost', new Set([{}, {}])]]),
      }),
    ).not.toThrow();
    expect(schemasOf(doc).Ghost).toBeUndefined();
  });
});

describe('mergeSchemas — edge cases', () => {
  it('skips ids whose emitted body is undefined (registry/exposed-id mismatch)', () => {
    const doc = emptyDoc();
    mergeSchemas({
      doc,
      inputSchemas: new Map(), // No emission for 'Phantom'
      outputSchemas: new Map(),
      collected: usage({ inputExposedIds: new Set(['Phantom']) }),
      collisions: NO_COLLISIONS,
    });

    expect(schemasOf(doc).Phantom).toBeUndefined();
  });

  it('initializes components.schemas if the doc has no components block', () => {
    const doc = {
      openapi: '3.1.0',
      info: { title: 't', version: 'v' },
      paths: {},
    } as OpenAPIObject;
    mergeSchemas({
      doc,
      inputSchemas: new Map([['Foo', { type: 'object' }]]),
      outputSchemas: new Map(),
      collected: usage({ inputExposedIds: new Set(['Foo']) }),
      collisions: NO_COLLISIONS,
    });

    expect(doc.components?.schemas).toBeDefined();
    expect((doc.components?.schemas as Record<string, unknown>).Foo).toEqual({ type: 'object' });
  });

  it('AMBIGUOUS_RENAME fires even when the existing body is a non-object (string)', () => {
    // Covers the `isMarkerPlaceholder(value) → value === null || typeof !== 'object'`
    // branch — existing schema is a string, fails the placeholder check, and
    // also differs canonically from the incoming body.
    const doc = emptyDoc();
    doc.components = {
      schemas: { Foo: 'pre-existing-string' as unknown as Record<string, unknown> },
    };

    expect(() =>
      mergeSchemas({
        doc,
        inputSchemas: new Map([['Foo', { type: 'object' }]]),
        outputSchemas: new Map(),
        collected: usage({ inputExposedIds: new Set(['Foo']) }),
        collisions: NO_COLLISIONS,
      }),
    ).toThrow(ZodNestDocumentError);
  });

  it('canonicalEqual hits the reference-equality fast path when input ref === output ref', () => {
    // Pass the SAME body reference for both input and output to hit `a === b`
    // → no Output suffix, no extra entry.
    const doc = emptyDoc();
    const sharedBody = { type: 'object', properties: { x: { type: 'string' } } };

    const result = mergeSchemas({
      doc,
      inputSchemas: new Map([['Refeq', sharedBody]]),
      outputSchemas: new Map([['Refeq', sharedBody]]),
      collected: usage({
        inputExposedIds: new Set(['Refeq']),
        outputExposedIds: new Set(['Refeq']),
      }),
      collisions: NO_COLLISIONS,
    });

    expect(schemasOf(doc).Refeq).toBe(sharedBody);
    expect(schemasOf(doc).RefeqOutput).toBeUndefined();
    expect(result.divergentOutputIds.size).toBe(0);
  });
});

describe('mergeSchemas — nested refs to divergent ids', () => {
  const refTo = (id: string): { $ref: string } => ({ $ref: `#/components/schemas/${id}` });
  const accountInput = { type: 'object', properties: { id: { type: 'number' } } };
  const accountOutput = { ...accountInput, required: ['id'] };
  const wrapperOf = (dep: string): Record<string, unknown> => ({
    type: 'object',
    properties: { account: refTo(dep) },
    additionalProperties: false,
  });

  it('splits an equal-bodied parent that refs a divergent id and points its output copy at <dep>Output', () => {
    const doc = emptyDoc();
    const both = new Set(['Account', 'Assignment']);
    const result = mergeSchemas({
      doc,
      inputSchemas: new Map([
        ['Account', accountInput],
        ['Assignment', wrapperOf('Account')],
      ]),
      outputSchemas: new Map([
        ['Account', accountOutput],
        ['Assignment', wrapperOf('Account')],
      ]),
      collected: usage({ inputExposedIds: both, outputExposedIds: both }),
      collisions: NO_COLLISIONS,
    });

    expect(schemasOf(doc).Assignment).toEqual(wrapperOf('Account'));
    expect(schemasOf(doc).AssignmentOutput).toEqual(wrapperOf('AccountOutput'));
    expect([...result.divergentOutputIds].sort()).toEqual(['Account', 'Assignment']);
  });

  it('propagates divergence through a multi-level chain', () => {
    const doc = emptyDoc();
    const both = new Set(['Account', 'Middle', 'Top']);
    const middle = { type: 'object', properties: { inner: refTo('Account') } };
    const top = { type: 'object', properties: { middle: refTo('Middle') } };
    const result = mergeSchemas({
      doc,
      inputSchemas: new Map<string, unknown>([
        ['Account', accountInput],
        ['Middle', middle],
        ['Top', top],
      ]),
      outputSchemas: new Map<string, unknown>([
        ['Account', accountOutput],
        ['Middle', middle],
        ['Top', top],
      ]),
      collected: usage({ inputExposedIds: both, outputExposedIds: both }),
      collisions: NO_COLLISIONS,
    });

    expect([...result.divergentOutputIds].sort()).toEqual(['Account', 'Middle', 'Top']);
    expect(schemasOf(doc).TopOutput).toEqual({
      type: 'object',
      properties: { middle: refTo('MiddleOutput') },
    });
    expect(schemasOf(doc).MiddleOutput).toEqual({
      type: 'object',
      properties: { inner: refTo('AccountOutput') },
    });
  });

  it('rewrites a self-recursive parent so its output copy refs itself as <id>Output', () => {
    const doc = emptyDoc();
    const both = new Set(['Account', 'Node']);
    const node = {
      type: 'object',
      properties: { account: refTo('Account'), children: { type: 'array', items: refTo('Node') } },
    };
    mergeSchemas({
      doc,
      inputSchemas: new Map<string, unknown>([
        ['Account', accountInput],
        ['Node', node],
      ]),
      outputSchemas: new Map<string, unknown>([
        ['Account', accountOutput],
        ['Node', node],
      ]),
      collected: usage({ inputExposedIds: both, outputExposedIds: both }),
      collisions: NO_COLLISIONS,
    });

    expect(schemasOf(doc).Node).toEqual(node);
    expect(schemasOf(doc).NodeOutput).toEqual({
      type: 'object',
      properties: {
        account: refTo('AccountOutput'),
        children: { type: 'array', items: refTo('NodeOutput') },
      },
    });
  });

  it('keeps an equal-bodied recursive parent collapsed when nothing it reaches diverges', () => {
    const doc = emptyDoc();
    const node = {
      type: 'object',
      properties: { children: { type: 'array', items: refTo('Node') } },
    };
    const result = mergeSchemas({
      doc,
      inputSchemas: new Map([['Node', node]]),
      outputSchemas: new Map([['Node', node]]),
      collected: usage({
        inputExposedIds: new Set(['Node']),
        outputExposedIds: new Set(['Node']),
      }),
      collisions: NO_COLLISIONS,
    });

    expect(schemasOf(doc).NodeOutput).toBeUndefined();
    expect(result.divergentOutputIds.size).toBe(0);
  });

  it('points an output-only component at <dep>Output', () => {
    const doc = emptyDoc();
    mergeSchemas({
      doc,
      inputSchemas: new Map([['Account', accountInput]]),
      outputSchemas: new Map([
        ['Account', accountOutput],
        ['Envelope', wrapperOf('Account')],
      ]),
      collected: usage({
        inputExposedIds: new Set(['Account']),
        outputExposedIds: new Set(['Account', 'Envelope']),
      }),
      collisions: NO_COLLISIONS,
    });

    expect(schemasOf(doc).Envelope).toEqual(wrapperOf('AccountOutput'));
  });

  it('points a divergent <id>Output body at its divergent deps', () => {
    const doc = emptyDoc();
    const both = new Set(['Account', 'Profile']);
    const profileInput = { type: 'object', properties: { account: refTo('Account') } };
    const profileOutput = { ...profileInput, additionalProperties: false };
    mergeSchemas({
      doc,
      inputSchemas: new Map<string, unknown>([
        ['Account', accountInput],
        ['Profile', profileInput],
      ]),
      outputSchemas: new Map<string, unknown>([
        ['Account', accountOutput],
        ['Profile', profileOutput],
      ]),
      collected: usage({ inputExposedIds: both, outputExposedIds: both }),
      collisions: NO_COLLISIONS,
    });

    expect(schemasOf(doc).Profile).toEqual(profileInput);
    expect(schemasOf(doc).ProfileOutput).toEqual({
      type: 'object',
      properties: { account: refTo('AccountOutput') },
      additionalProperties: false,
    });
  });

  it('leaves non-divergent and non-schema refs untouched in a rewritten output body', () => {
    const doc = emptyDoc();
    const external = { $ref: 'https://example.com/schemas/External.json' };
    const envelope = {
      type: 'object',
      properties: { account: refTo('Account'), tag: refTo('Tag'), external },
    };
    mergeSchemas({
      doc,
      inputSchemas: new Map([['Account', accountInput]]),
      outputSchemas: new Map<string, unknown>([
        ['Account', accountOutput],
        ['Tag', { type: 'string' }],
        ['Envelope', envelope],
      ]),
      collected: usage({
        inputExposedIds: new Set(['Account']),
        outputExposedIds: new Set(['Account', 'Tag', 'Envelope']),
      }),
      collisions: NO_COLLISIONS,
    });

    expect(schemasOf(doc).Envelope).toEqual({
      type: 'object',
      properties: { account: refTo('AccountOutput'), tag: refTo('Tag'), external },
    });
  });

  it('does not mutate the emitted output bodies it rewrites', () => {
    const doc = emptyDoc();
    const both = new Set(['Account', 'Assignment']);
    const assignmentOutput = wrapperOf('Account');
    mergeSchemas({
      doc,
      inputSchemas: new Map([
        ['Account', accountInput],
        ['Assignment', wrapperOf('Account')],
      ]),
      outputSchemas: new Map([
        ['Account', accountOutput],
        ['Assignment', assignmentOutput],
      ]),
      collected: usage({ inputExposedIds: both, outputExposedIds: both }),
      collisions: NO_COLLISIONS,
    });

    expect(assignmentOutput).toEqual(wrapperOf('Account'));
  });
});

describe('mergeSchemas — additionalProperties-only divergence (#216)', () => {
  const refTo = (id: string): { $ref: string } => ({ $ref: `#/components/schemas/${id}` });
  const userInput = { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] };
  const userOutput = { ...userInput, additionalProperties: false };
  const parentInput = { type: 'object', properties: { user: refTo('User') } };
  const parentOutput = { ...parentInput, additionalProperties: false };
  const both = new Set(['User', 'Parent']);

  const merge = (strictOutputObjects?: boolean) => {
    const doc = emptyDoc();
    const result = mergeSchemas({
      doc,
      inputSchemas: new Map<string, unknown>([
        ['User', userInput],
        ['Parent', parentInput],
      ]),
      outputSchemas: new Map<string, unknown>([
        ['User', userOutput],
        ['Parent', parentOutput],
      ]),
      collected: usage({ inputExposedIds: both, outputExposedIds: both }),
      collisions: NO_COLLISIONS,
      strictOutputObjects,
    });
    return { schemas: schemasOf(doc), result };
  };

  it('collapses to the input body when the only difference is additionalProperties: false', () => {
    const { schemas, result } = merge();

    expect(schemas.User).toEqual(userInput);
    expect(schemas.UserOutput).toBeUndefined();
    expect(result.divergentOutputIds.size).toBe(0);
  });

  it('does not cascade an Output copy up to the parents of such a leaf', () => {
    const { schemas } = merge();

    expect(schemas.Parent).toEqual(parentInput);
    expect(schemas.ParentOutput).toBeUndefined();
  });

  it('ignores additionalProperties: false on nested inline objects', () => {
    const doc = emptyDoc();
    const inline = (closed: boolean): Record<string, unknown> => ({
      type: 'object',
      properties: {
        meta: {
          type: 'object',
          properties: { tag: { type: 'string' } },
          ...(closed ? { additionalProperties: false } : {}),
        },
        list: {
          type: 'array',
          items: { type: 'object', ...(closed ? { additionalProperties: false } : {}) },
        },
      },
    });
    const result = mergeSchemas({
      doc,
      inputSchemas: new Map([['Inline', inline(false)]]),
      outputSchemas: new Map([['Inline', inline(true)]]),
      collected: usage({
        inputExposedIds: new Set(['Inline']),
        outputExposedIds: new Set(['Inline']),
      }),
      collisions: NO_COLLISIONS,
    });

    expect(result.divergentOutputIds.size).toBe(0);
    expect(schemasOf(doc).Inline).toEqual(inline(false));
  });

  it('still splits a real divergence and cascades it to parents', () => {
    const doc = emptyDoc();
    const result = mergeSchemas({
      doc,
      inputSchemas: new Map<string, unknown>([
        ['User', { ...userInput, required: [] }],
        ['Parent', parentInput],
      ]),
      outputSchemas: new Map<string, unknown>([
        ['User', userOutput],
        ['Parent', parentOutput],
      ]),
      collected: usage({ inputExposedIds: both, outputExposedIds: both }),
      collisions: NO_COLLISIONS,
    });

    expect([...result.divergentOutputIds].sort()).toEqual(['Parent', 'User']);
    expect(schemasOf(doc).UserOutput).toEqual(userOutput);
    expect(schemasOf(doc).ParentOutput).toEqual({
      ...parentOutput,
      properties: { user: refTo('UserOutput') },
    });
  });

  it('keeps a property literally named additionalProperties', () => {
    const doc = emptyDoc();
    const body = (closed: boolean): Record<string, unknown> => ({
      type: 'object',
      properties: { additionalProperties: { type: 'boolean' } },
      ...(closed ? { additionalProperties: false } : {}),
    });
    const outputWithFalseProperty = {
      type: 'object',
      properties: { additionalProperties: false },
      additionalProperties: false,
    };
    const result = mergeSchemas({
      doc,
      inputSchemas: new Map<string, unknown>([
        ['Flags', body(false)],
        ['Odd', { type: 'object', properties: { additionalProperties: true } }],
      ]),
      outputSchemas: new Map<string, unknown>([
        ['Flags', body(true)],
        ['Odd', outputWithFalseProperty],
      ]),
      collected: usage({
        inputExposedIds: new Set(['Flags', 'Odd']),
        outputExposedIds: new Set(['Flags', 'Odd']),
      }),
      collisions: NO_COLLISIONS,
    });

    expect(schemasOf(doc).Flags).toEqual(body(false));
    expect([...result.divergentOutputIds]).toEqual(['Odd']);
  });

  it('restores the split with strictOutputObjects: true', () => {
    const { schemas, result } = merge(true);

    expect([...result.divergentOutputIds].sort()).toEqual(['Parent', 'User']);
    expect(schemas.UserOutput).toEqual(userOutput);
    expect(schemas.ParentOutput).toEqual({
      ...parentOutput,
      properties: { user: refTo('UserOutput') },
    });
  });
});
