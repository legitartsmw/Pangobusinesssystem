import { describe, expect, it } from 'vitest';
import { ManualClock } from './clock.js';
import { REDACTED, createLogger, redact } from './logger.js';
import type { LogLevel } from './logger.js';
import { runWithRequestContext } from './request-context.js';

function capture(level: LogLevel = 'debug') {
  const lines: string[] = [];
  const logger = createLogger({
    level,
    sink: (line) => lines.push(line),
    clock: new ManualClock('2026-11-13T20:00:00.000Z'),
  });
  return {
    logger,
    lines,
    parsed: () => lines.map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

describe('logger output', () => {
  it('writes one JSON line with level, time and message', () => {
    const { logger, parsed } = capture();
    logger.info('hello', { orderId: 'o1' });
    expect(parsed()).toEqual([
      { level: 'info', time: '2026-11-13T20:00:00.000Z', msg: 'hello', orderId: 'o1' },
    ]);
  });

  it('filters below the configured level', () => {
    const { logger, parsed } = capture('warn');
    logger.debug('d');
    logger.info('i');
    logger.warn('w');
    logger.error('e');
    expect(parsed().map((l) => l.msg)).toEqual(['w', 'e']);
  });

  it('child loggers add bindings and cannot be overridden by fields for core keys', () => {
    const { logger, parsed } = capture();
    logger.child({ module: 'pos' }).info('x', { level: 'fatal', msg: 'spoof', time: 'spoof' });
    const [entry] = parsed();
    expect(entry).toMatchObject({ module: 'pos', level: 'info', msg: 'x' });
    expect(entry?.time).toBe('2026-11-13T20:00:00.000Z');
  });

  it('includes the ambient request id', () => {
    const { logger, parsed } = capture();
    runWithRequestContext({ requestId: 'req_42' }, () => logger.info('inside'));
    logger.info('outside');
    expect(parsed()[0]?.requestId).toBe('req_42');
    expect(parsed()[1]).not.toHaveProperty('requestId');
  });
});

describe('redaction', () => {
  it('redacts sensitive keys at any depth, case- and separator-insensitively', () => {
    const out = redact({
      password: 'p',
      user: { Password: 'p', token: 't', profile: { apiKey: 'k', api_key: 'k', name: 'Ann' } },
      headers: { Authorization: 'Bearer abc', 'Set-Cookie': 'sid=1', 'x-request-id': 'r' },
      list: [{ clientSecret: 's' }],
    });
    expect(out).toEqual({
      password: REDACTED,
      user: {
        Password: REDACTED,
        token: REDACTED,
        profile: { apiKey: REDACTED, api_key: REDACTED, name: 'Ann' },
      },
      headers: { Authorization: REDACTED, 'Set-Cookie': REDACTED, 'x-request-id': 'r' },
      list: [{ clientSecret: REDACTED }],
    });
  });

  it('scrubs credentials embedded in URLs inside strings', () => {
    const out = redact({ url: 'postgres://sme:hunter2@db.example.com:5432/prod' }) as {
      url: string;
    };
    expect(out.url).toBe(`postgres://sme:${REDACTED}@db.example.com:5432/prod`);
    expect(out.url).not.toContain('hunter2');
  });

  it('scrubs credentials in messages and error text', () => {
    const { logger, lines } = capture();
    logger.error('failed to connect to postgres://u:topsecret@h/db', {
      err: new Error('boom postgres://u:topsecret@h/db'),
    });
    expect(lines.join('')).not.toContain('topsecret');
  });

  it('serialises errors with name, message, code and stack', () => {
    const error = Object.assign(new Error('bad'), { code: 'E_BAD' });
    const out = redact({ err: error }) as { err: Record<string, unknown> };
    expect(out.err).toMatchObject({ name: 'Error', message: 'bad', code: 'E_BAD' });
    expect(typeof out.err.stack).toBe('string');
  });

  it('survives circular references, bigint, dates and deep nesting', () => {
    const circular: Record<string, unknown> = { name: 'a' };
    circular.self = circular;
    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 20; i++) deep = { next: deep };
    const out = redact({ circular, big: 12345678901234567890n, at: new Date(0), deep }) as Record<
      string,
      unknown
    >;
    expect((out.circular as Record<string, unknown>).self).toBe('[Circular]');
    expect(out.big).toBe('12345678901234567890');
    expect(out.at).toBe('1970-01-01T00:00:00.000Z');
    expect(JSON.stringify(out.deep)).toContain('[Truncated]');
  });

  it('does not mutate its input', () => {
    const input = { password: 'p', nested: { token: 't' } };
    redact(input);
    expect(input).toEqual({ password: 'p', nested: { token: 't' } });
  });
});
