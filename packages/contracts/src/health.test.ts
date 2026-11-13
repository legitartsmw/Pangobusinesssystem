import { describe, expect, it } from 'vitest';
import { HealthResponse, ReadyResponse } from './health.js';

describe('health contracts', () => {
  it('accepts the liveness shape', () => {
    expect(HealthResponse.parse({ status: 'ok' })).toEqual({ status: 'ok' });
  });

  it('rejects an unknown liveness status', () => {
    expect(HealthResponse.safeParse({ status: 'fine' }).success).toBe(false);
  });

  it('accepts ready and not_ready shapes', () => {
    expect(ReadyResponse.safeParse({ status: 'ready', checks: { database: 'up' } }).success).toBe(
      true,
    );
    expect(
      ReadyResponse.safeParse({ status: 'not_ready', checks: { database: 'down' } }).success,
    ).toBe(true);
  });
});
