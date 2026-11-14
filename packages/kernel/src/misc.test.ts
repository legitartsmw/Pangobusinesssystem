import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ManualClock, systemClock } from './clock.js';
import { ValidationError } from './errors.js';
import { getRequestContext, runWithRequestContext } from './request-context.js';
import { err, ok, unwrap } from './result.js';
import { formatPath, parseOrThrow, zodIssuesToDetails } from './validation.js';

describe('clock', () => {
  it('ManualClock is controllable', () => {
    const clock = new ManualClock('2026-01-01T00:00:00.000Z');
    expect(clock.now().toISOString()).toBe('2026-01-01T00:00:00.000Z');
    clock.advance(1500);
    expect(clock.now().toISOString()).toBe('2026-01-01T00:00:01.500Z');
    clock.set('2027-06-01T00:00:00.000Z');
    expect(clock.now().getUTCFullYear()).toBe(2027);
  });

  it('returns a fresh Date each call so callers cannot mutate shared state', () => {
    const clock = new ManualClock(0);
    clock.now().setFullYear(2000);
    expect(clock.now().getTime()).toBe(0);
  });

  it('systemClock tracks real time', () => {
    expect(Math.abs(systemClock.now().getTime() - Date.now())).toBeLessThan(1000);
  });
});

describe('result', () => {
  it('wraps values and errors', () => {
    expect(ok(1)).toEqual({ ok: true, value: 1 });
    expect(unwrap(ok('x'))).toBe('x');
    const failure = err(new Error('nope'));
    expect(failure.ok).toBe(false);
    expect(() => unwrap(failure)).toThrow('nope');
  });
});

describe('request context', () => {
  it('is visible across awaits and isolated between concurrent runs', async () => {
    const seen: string[] = [];
    await Promise.all(
      ['a', 'b', 'c'].map((requestId, i) =>
        runWithRequestContext({ requestId }, async () => {
          await new Promise((r) => setTimeout(r, 10 - i * 3));
          seen.push(`${requestId}:${getRequestContext()?.requestId}`);
        }),
      ),
    );
    expect(seen.sort()).toEqual(['a:a', 'b:b', 'c:c']);
    expect(getRequestContext()).toBeUndefined();
  });
});

describe('validation helpers', () => {
  it('formats paths', () => {
    expect(formatPath(['lines', 0, 'quantity'])).toBe('lines[0].quantity');
    expect(formatPath([0, 'a'])).toBe('[0].a');
    expect(formatPath([])).toBe('');
  });

  const Schema = z.object({
    name: z.string().min(2),
    lines: z.array(z.object({ quantity: z.number().positive() })),
  });

  it('returns parsed data on success', () => {
    expect(parseOrThrow(Schema, { name: 'Ann', lines: [{ quantity: 1 }] })).toEqual({
      name: 'Ann',
      lines: [{ quantity: 1 }],
    });
  });

  it('throws ValidationError with a path and code per issue', () => {
    try {
      parseOrThrow(Schema, { name: 'A', lines: [{ quantity: 0 }] });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      const details = (error as ValidationError).details;
      expect(details.map((d) => d.path)).toEqual(['name', 'lines[0].quantity']);
      expect(details.every((d) => d.code.length > 0 && d.message.length > 0)).toBe(true);
    }
  });

  it('handles root-level issues without a path', () => {
    const result = z.string().safeParse(5);
    expect(result.success).toBe(false);
    if (!result.success) {
      const [detail] = zodIssuesToDetails(result.error.issues);
      expect(detail).not.toHaveProperty('path');
      expect(detail?.code).toBe('invalid_type');
    }
  });
});
