import { ZodNestError } from '../../schema/errors.js';

/** Usable on a handler method (docs only) or on a handler parameter (docs + bind + validate). */
export type ZodMethodOrParameterDecorator = MethodDecorator & ParameterDecorator;

/**
 * Combine a method-level OpenAPI decorator with a parameter binder. On a
 * method it applies `methodDecorator` alone; on a parameter it binds the arg
 * via `parameterDecorator` and applies `methodDecorator` to the owning method.
 */
export const methodOrParameterDecorator = (
  decoratorName: string,
  methodDecorator: MethodDecorator,
  parameterDecorator: ParameterDecorator,
): ZodMethodOrParameterDecorator => {
  const decorator = (
    target: object,
    propertyKey: string | symbol | undefined,
    descriptorOrIndex: PropertyDescriptor | number,
  ): void => {
    if (propertyKey === undefined) {
      throw new ZodNestError(
        `${decoratorName} can only decorate a route handler or one of its parameters.`,
      );
    }
    if (typeof descriptorOrIndex !== 'number') {
      methodDecorator(target, propertyKey, descriptorOrIndex);
      return;
    }
    const descriptor = Object.getOwnPropertyDescriptor(target, propertyKey);
    if (descriptor === undefined) {
      throw new ZodNestError(
        `${decoratorName} couldn't resolve the handler method \`${String(propertyKey)}\`.`,
      );
    }
    parameterDecorator(target, propertyKey, descriptorOrIndex);
    methodDecorator(target, propertyKey, descriptor);
  };
  return decorator;
};
