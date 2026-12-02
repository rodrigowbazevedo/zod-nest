import { createParamDecorator } from '@nestjs/common';

import type { ExecutionContext } from '@nestjs/common';

const requestField = (field: 'headers' | 'cookies', context: ExecutionContext): unknown => {
  const request = context.switchToHttp().getRequest<Record<string, unknown>>();
  return request[field] ?? {};
};

/** Whole `request.headers`; a custom decorator because Nest's `@Headers()` takes no pipes. */
export const RequestHeaders = createParamDecorator((_data: unknown, context: ExecutionContext) =>
  requestField('headers', context),
);

/** Whole `request.cookies` (cookie-parser / @fastify/cookie); `{}` when unparsed. */
export const RequestCookies = createParamDecorator((_data: unknown, context: ExecutionContext) =>
  requestField('cookies', context),
);
