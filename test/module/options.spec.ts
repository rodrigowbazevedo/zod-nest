import { z } from 'zod';

import type { LoggerService } from '@nestjs/common';
import type { Mocked } from 'vitest';
import type { ParseMode } from '../../src';

import { noopLogValidationFailure } from '../../src/logging/validation-logger.js';
import {
  DEFAULT_MAX_LOGGED_VALUE_BYTES,
  DEFAULT_REDACT_KEYS,
  normalizeZodNestOptions,
  ZOD_NEST_OPTIONS,
} from '../../src/module/options.js';
import { matchesStream } from '../../src/response/stream.js';

const failingError = (): z.ZodError => {
  const schema = z.object({ name: z.string() });
  const result = schema.safeParse({ name: 42 });
  if (result.success) {
    throw new Error('fixture parsed unexpectedly');
  }
  return result.error;
};

const makeFakeLogger = (): Mocked<LoggerService> => ({
  log: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
  verbose: vi.fn(),
});

describe('normalizeZodNestOptions', () => {
  it('returns no-op loggers when validationLogs is undefined', () => {
    const opts = normalizeZodNestOptions();

    expect(opts.logInputFailure).toBe(noopLogValidationFailure);
    expect(opts.logOutputFailure).toBe(noopLogValidationFailure);
    expect(opts.createValidationException).toBeUndefined();
    expect(opts.createSerializationException).toBeUndefined();
  });

  it('enables both sides when validationLogs is `true`', () => {
    const logger = makeFakeLogger();
    const opts = normalizeZodNestOptions({ validationLogs: true, logger });

    opts.logInputFailure(failingError(), {}, { side: 'input', severity: 'warn', dto: 'D' });
    opts.logOutputFailure(failingError(), {}, { side: 'output', severity: 'error', dto: 'D' });

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('honors granular `{ input: true, output: false }`', () => {
    const logger = makeFakeLogger();
    const opts = normalizeZodNestOptions({
      validationLogs: { input: true, output: false },
      logger,
    });

    expect(opts.logOutputFailure).toBe(noopLogValidationFailure);
    opts.logInputFailure(failingError(), {}, { side: 'input', severity: 'warn', dto: 'D' });

    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('honors granular `{ output: true }` with input omitted (defaults off)', () => {
    const logger = makeFakeLogger();
    const opts = normalizeZodNestOptions({
      validationLogs: { output: true },
      logger,
    });

    expect(opts.logInputFailure).toBe(noopLogValidationFailure);
    opts.logOutputFailure(failingError(), {}, { side: 'output', severity: 'error', dto: 'D' });

    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('passes-through the exception factories untouched', () => {
    const inputFactory = vi.fn();
    const outputFactory = vi.fn();
    const opts = normalizeZodNestOptions({
      createValidationException: inputFactory,
      createSerializationException: outputFactory,
    });

    expect(opts.createValidationException).toBe(inputFactory);
    expect(opts.createSerializationException).toBe(outputFactory);
  });

  it('applies user-supplied redactKeys (replaces the default list)', () => {
    const logger = makeFakeLogger();
    const opts = normalizeZodNestOptions({
      validationLogs: { output: true },
      logger,
      redactKeys: ['onlyThisOne'],
    });

    opts.logOutputFailure(
      failingError(),
      { onlyThisOne: 'redacted', password: 'leaked' },
      { side: 'output', severity: 'error', dto: 'D' },
    );

    const [payload] = logger.error.mock.calls[0] ?? [];
    expect((payload as { value: unknown }).value).toEqual({
      onlyThisOne: '[REDACTED]',
      password: 'leaked',
    });
  });

  it('applies the default redact list when option omitted', () => {
    const logger = makeFakeLogger();
    const opts = normalizeZodNestOptions({ validationLogs: { output: true }, logger });

    opts.logOutputFailure(
      failingError(),
      { password: 'leaked', other: 'shown' },
      { side: 'output', severity: 'error', dto: 'D' },
    );

    const [payload] = logger.error.mock.calls[0] ?? [];
    expect((payload as { value: unknown }).value).toEqual({
      password: '[REDACTED]',
      other: 'shown',
    });
  });

  it('exposes DEFAULT_REDACT_KEYS and DEFAULT_MAX_LOGGED_VALUE_BYTES', () => {
    expect(DEFAULT_REDACT_KEYS).toContain('password');
    expect(DEFAULT_REDACT_KEYS).toContain('apiKey');
    expect(DEFAULT_MAX_LOGGED_VALUE_BYTES).toBe(4096);
  });

  it('redacts auth + session token patterns by default (security-sensitive keys)', () => {
    const logger = makeFakeLogger();
    const opts = normalizeZodNestOptions({ validationLogs: { output: true }, logger });

    opts.logOutputFailure(
      failingError(),
      {
        accessToken: 'a',
        refreshToken: 'r',
        Bearer: 'b',
        jwt: 'j',
        Cookie: 'c',
        'set-cookie': 's',
        keep: 'shown',
      },
      { side: 'output', severity: 'error', dto: 'D' },
    );

    const [payload] = logger.error.mock.calls[0] ?? [];
    expect((payload as { value: unknown }).value).toEqual({
      accessToken: '[REDACTED]',
      refreshToken: '[REDACTED]',
      Bearer: '[REDACTED]',
      jwt: '[REDACTED]',
      Cookie: '[REDACTED]',
      'set-cookie': '[REDACTED]',
      keep: 'shown',
    });
  });

  it('instantiates a default NestJS Logger when none is supplied (no throw)', () => {
    const opts = normalizeZodNestOptions({ validationLogs: true });
    expect(() =>
      opts.logOutputFailure(
        failingError(),
        { x: 1 },
        { side: 'output', severity: 'error', dto: 'D' },
      ),
    ).not.toThrow();
  });

  it('ZOD_NEST_OPTIONS is a Symbol DI token', () => {
    expect(typeof ZOD_NEST_OPTIONS).toBe('symbol');
  });

  it('builds a streamMatcher from the built-in defaults when none configured', () => {
    const opts = normalizeZodNestOptions();
    expect(matchesStream('text/event-stream', opts.streamMatcher)).toBe(true);
    expect(matchesStream('image/png', opts.streamMatcher)).toBe(true);
    expect(matchesStream('application/json', opts.streamMatcher)).toBe(false);
  });

  it('merges streamContentTypes additively with the defaults', () => {
    const opts = normalizeZodNestOptions({ streamContentTypes: ['text/csv', 'font/*'] });
    // User extras are recognised...
    expect(matchesStream('text/csv', opts.streamMatcher)).toBe(true);
    expect(matchesStream('font/woff2', opts.streamMatcher)).toBe(true);
    // ...and the built-in defaults are never dropped.
    expect(matchesStream('text/event-stream', opts.streamMatcher)).toBe(true);
    expect(matchesStream('application/x-ndjson', opts.streamMatcher)).toBe(true);
  });

  it("defaults parseMode to 'auto'", () => {
    expect(normalizeZodNestOptions().parseMode).toBe('auto');
  });

  it('defaults passthroughOnError to false', () => {
    expect(normalizeZodNestOptions().passthroughOnError).toBe(false);
  });

  it('passes an explicit passthroughOnError through', () => {
    expect(normalizeZodNestOptions({ passthroughOnError: true }).passthroughOnError).toBe(true);
  });

  it('passes each explicit parseMode through', () => {
    const modes = ['auto', 'sync-first', 'async'] as const satisfies readonly ParseMode[];
    for (const parseMode of modes) {
      expect(normalizeZodNestOptions({ parseMode }).parseMode).toBe(parseMode);
    }
  });
});
