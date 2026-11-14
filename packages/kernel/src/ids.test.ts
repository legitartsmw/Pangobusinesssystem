import { describe, expect, it } from 'vitest';
import { isUuid, uuidv7, uuidv7Timestamp } from './ids.js';

describe('uuidv7', () => {
  it('has the version 7 and RFC variant bits', () => {
    for (let i = 0; i < 200; i++) {
      const id = uuidv7();
      expect(isUuid(id)).toBe(true);
      expect(id[14]).toBe('7');
      expect('89ab').toContain(id[19]);
    }
  });

  it('embeds the supplied timestamp', () => {
    const at = Date.UTC(2026, 10, 13, 20, 4, 11, 120);
    expect(uuidv7Timestamp(uuidv7(at + 10_000_000))).toBeGreaterThan(0);
    // far-future anchor makes this call the newest, so the exact time is used
    const future = Date.now() + 10 * 365 * 24 * 3600 * 1000;
    expect(uuidv7Timestamp(uuidv7(future))).toBe(future);
  });

  it('is strictly increasing across 20,000 ids generated at the same instant', () => {
    const base = Date.now() + 20 * 365 * 24 * 3600 * 1000;
    const ids = Array.from({ length: 20_000 }, () => uuidv7(base));
    for (let i = 1; i < ids.length; i++) {
      expect((ids[i] as string) > (ids[i - 1] as string)).toBe(true);
    }
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('stays monotonic if the clock steps backwards', () => {
    const base = Date.now() + 30 * 365 * 24 * 3600 * 1000;
    const first = uuidv7(base);
    const second = uuidv7(base - 5000);
    expect(second > first).toBe(true);
  });

  it('sorts lexicographically in time order', () => {
    const base = Date.now() + 40 * 365 * 24 * 3600 * 1000;
    const a = uuidv7(base);
    const b = uuidv7(base + 1);
    const c = uuidv7(base + 1000);
    expect([c, a, b].sort()).toEqual([a, b, c]);
  });
});

describe('isUuid / uuidv7Timestamp', () => {
  it('validates shape', () => {
    expect(isUuid('018f2f3e-7c1a-7b2d-8a3b-1c2d3e4f5a6b')).toBe(true);
    expect(isUuid('not-a-uuid')).toBe(false);
    expect(isUuid(42)).toBe(false);
    expect(isUuid(undefined)).toBe(false);
  });

  it('rejects non-v7 ids when extracting a timestamp', () => {
    expect(() => uuidv7Timestamp('550e8400-e29b-41d4-a716-446655440000')).toThrow();
  });
});
