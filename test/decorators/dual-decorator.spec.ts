import 'reflect-metadata';

import { methodOrParameterDecorator } from '../../src/decorators/internal/dual-decorator.js';
import { ZodNestError } from '../../src/schema/errors.js';

const makeDecorator = () => {
  const methodCalls: unknown[][] = [];
  const parameterCalls: unknown[][] = [];
  const methodDecorator: MethodDecorator = (...args) => {
    methodCalls.push(args);
  };
  const parameterDecorator: ParameterDecorator = (...args) => {
    parameterCalls.push(args);
  };
  const decorator = methodOrParameterDecorator('@Test', methodDecorator, parameterDecorator);
  return { decorator, methodCalls, parameterCalls };
};

class Target {
  handler(_value: unknown): void {}
}

describe('methodOrParameterDecorator', () => {
  it('applies only the method decorator on a method', () => {
    const { decorator, methodCalls, parameterCalls } = makeDecorator();
    const descriptor = Object.getOwnPropertyDescriptor(Target.prototype, 'handler');
    if (descriptor === undefined) {
      throw new Error('missing descriptor');
    }

    decorator(Target.prototype, 'handler', descriptor);

    expect(methodCalls).toEqual([[Target.prototype, 'handler', descriptor]]);
    expect(parameterCalls).toEqual([]);
  });

  it('binds the parameter and documents the owning method on a parameter', () => {
    const { decorator, methodCalls, parameterCalls } = makeDecorator();

    decorator(Target.prototype, 'handler', 0);

    expect(parameterCalls).toEqual([[Target.prototype, 'handler', 0]]);
    expect(methodCalls).toEqual([
      [Target.prototype, 'handler', expect.objectContaining({ value: Target.prototype.handler })],
    ]);
  });

  it('rejects a constructor parameter', () => {
    const { decorator } = makeDecorator();

    expect(() => decorator(Target, undefined, 0)).toThrow(ZodNestError);
  });

  it('rejects a parameter whose method cannot be resolved', () => {
    const { decorator } = makeDecorator();

    expect(() => decorator(Target.prototype, 'missing', 0)).toThrow(/couldn't resolve/);
  });
});
