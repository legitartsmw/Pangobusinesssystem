import { Body, Controller, Get, Post } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ErrorEnvelope } from '@sme/contracts';
import {
  BusinessRuleViolation,
  ConflictError,
  NotFoundError,
  createLogger,
  getRequestContext,
} from '@sme/kernel';
import { createApp } from '../app.js';
import { Public } from '../auth/public.decorator.js';
import { loadEnv } from '../config/env.js';
import { ZodValidationPipe } from './zod-validation.pipe.js';

const CreateThing = z.object({
  name: z.string().min(2),
  lines: z.array(z.object({ quantity: z.number().positive() })),
});

// Test-only routes, mounted through the createApp seam.
@Public()
@Controller('_t')
class TestController {
  @Get('not-found')
  notFound(): never {
    throw new NotFoundError();
  }

  @Get('conflict')
  conflict(): never {
    throw new ConflictError('Not enough stock', 'insufficient_stock', [
      { path: 'lines[0]', code: 'insufficient_stock', message: 'Only 2 left' },
    ]);
  }

  @Get('rule')
  rule(): never {
    throw new BusinessRuleViolation('Cannot do that');
  }

  @Get('boom')
  boom(): never {
    throw new Error('connect failed for postgres://admin:hunter2@db.internal/prod');
  }

  @Get('context')
  context(): { requestId: string | undefined } {
    return { requestId: getRequestContext()?.requestId };
  }

  @Post('validate')
  validate(@Body(new ZodValidationPipe(CreateThing)) body: z.output<typeof CreateThing>) {
    return { ok: true, name: body.name };
  }
}

const lines: string[] = [];
const logger = createLogger({ level: 'debug', sink: (line) => lines.push(line) });
let app: NestFastifyApplication;

beforeAll(async () => {
  // Nothing listens on port 1: the database is never touched by these tests.
  app = await createApp(
    loadEnv({ NODE_ENV: 'test', DATABASE_URL: 'postgres://sme:sme@127.0.0.1:1/none' }),
    { logger, extraControllers: [TestController] },
  );
});
afterAll(async () => {
  await app.close();
});

async function call(
  method: 'GET' | 'POST',
  url: string,
  options: { payload?: string; headers?: Record<string, string> } = {},
) {
  const res = await app
    .getHttpAdapter()
    .getInstance()
    .inject({ method, url, ...options });
  return {
    status: res.statusCode,
    headers: res.headers,
    raw: res.body,
    json: () => JSON.parse(res.body) as unknown,
  };
}

const jsonHeaders = { 'content-type': 'application/json' };

describe('standard error envelope', () => {
  it('maps domain errors to their status, code and details, with the request id', async () => {
    const res = await call('GET', '/_t/conflict');
    expect(res.status).toBe(409);
    const body = ErrorEnvelope.parse(res.json());
    expect(body.error.code).toBe('insufficient_stock');
    expect(body.error.details).toEqual([
      { path: 'lines[0]', code: 'insufficient_stock', message: 'Only 2 left' },
    ]);
    expect(body.error.requestId).toBe(res.headers['x-request-id']);

    const rule = await call('GET', '/_t/rule');
    expect(rule.status).toBe(422);
    expect(ErrorEnvelope.parse(rule.json()).error.code).toBe('business_rule_violation');

    const missing = await call('GET', '/_t/not-found');
    expect(missing.status).toBe(404);
    expect(ErrorEnvelope.parse(missing.json()).error.code).toBe('not_found');
  });

  it('returns the envelope for an unknown route', async () => {
    const res = await call('GET', '/definitely/not/here');
    expect(res.status).toBe(404);
    const body = ErrorEnvelope.parse(res.json());
    expect(body.error.code).toBe('not_found');
    expect(body.error.requestId).toBe(res.headers['x-request-id']);
  });

  it('returns 400 validation_failed with per-field details', async () => {
    const res = await call('POST', '/_t/validate', {
      headers: jsonHeaders,
      payload: JSON.stringify({ name: 'A', lines: [{ quantity: 0 }] }),
    });
    expect(res.status).toBe(400);
    const body = ErrorEnvelope.parse(res.json());
    expect(body.error.code).toBe('validation_failed');
    expect(body.error.details.map((d) => d.path)).toEqual(['name', 'lines[0].quantity']);
  });

  it('accepts a valid body', async () => {
    const res = await call('POST', '/_t/validate', {
      headers: jsonHeaders,
      payload: JSON.stringify({ name: 'Ann', lines: [{ quantity: 2 }] }),
    });
    expect(res.status).toBe(201);
    expect(res.json()).toEqual({ ok: true, name: 'Ann' });
  });

  it('returns 400 malformed_request for invalid JSON, without echoing parser details', async () => {
    const res = await call('POST', '/_t/validate', { headers: jsonHeaders, payload: '{bad json' });
    expect(res.status).toBe(400);
    const body = ErrorEnvelope.parse(res.json());
    expect(body.error.code).toBe('malformed_request');
    expect(res.raw).not.toMatch(/Unexpected token|JSON\.parse|position/i);
  });

  it('returns 400 malformed_request for an unsupported media type', async () => {
    const res = await call('POST', '/_t/validate', {
      headers: { 'content-type': 'application/xml' },
      payload: '<a/>',
    });
    expect(res.status).toBe(400);
    expect(ErrorEnvelope.parse(res.json()).error.code).toBe('malformed_request');
  });

  it('returns 400 malformed_request for an oversized body', async () => {
    const res = await call('POST', '/_t/validate', {
      headers: jsonHeaders,
      payload: JSON.stringify({ name: 'x'.repeat(2 * 1024 * 1024) }),
    });
    expect(res.status).toBe(400);
    expect(ErrorEnvelope.parse(res.json()).error.code).toBe('malformed_request');
  });
});

describe('unexpected errors', () => {
  it('returns a generic 500 that leaks no message, stack or secret', async () => {
    const res = await call('GET', '/_t/boom');
    expect(res.status).toBe(500);
    const body = ErrorEnvelope.parse(res.json());
    expect(body.error.code).toBe('internal_error');
    expect(res.raw).not.toMatch(/hunter2|admin|db\.internal|connect failed|stack|at .*\(/);
  });

  it('logs the failure with the request id and a scrubbed message', async () => {
    lines.length = 0;
    const res = await call('GET', '/_t/boom');
    const requestId = res.headers['x-request-id'] as string;
    const entry = lines
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .find((l) => l.level === 'error' && l.requestId === requestId);
    expect(entry).toBeDefined();
    expect(entry).toMatchObject({ path: '/_t/boom', status: 500 });
    expect(JSON.stringify(entry)).not.toContain('hunter2');
    expect(JSON.stringify(entry)).toContain('stack');
  });
});

describe('request ids', () => {
  it('generates an id when none is supplied and echoes it in the header', async () => {
    const res = await call('GET', '/health');
    expect(res.headers['x-request-id']).toMatch(/^req_[0-9a-f]{32}$/);
  });

  it('honours a safe caller-supplied id', async () => {
    const res = await call('GET', '/_t/not-found', {
      headers: { 'x-request-id': 'client-abc-123' },
    });
    expect(res.headers['x-request-id']).toBe('client-abc-123');
    expect(ErrorEnvelope.parse(res.json()).error.requestId).toBe('client-abc-123');
  });

  it.each(['short', 'has space in it', 'x'.repeat(65), 'bad\u0001chars-here'])(
    'replaces an unsafe caller-supplied id (%j)',
    async (value) => {
      const res = await call('GET', '/health', { headers: { 'x-request-id': value } });
      expect(res.headers['x-request-id']).toMatch(/^req_[0-9a-f]{32}$/);
    },
  );

  it('makes the id ambiently available to handlers and keeps concurrent requests apart', async () => {
    const results = await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        call('GET', '/_t/context', { headers: { 'x-request-id': `concurrent-${i}-abcdef` } }),
      ),
    );
    results.forEach((res, i) => {
      expect(res.json()).toEqual({ requestId: `concurrent-${i}-abcdef` });
    });
  });
});
