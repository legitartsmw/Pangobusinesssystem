export interface BackoffOptions {
  baseMs?: number;
  maxMs?: number;
}

/**
 * Exponential retry delay: attempt 1 -> base, 2 -> 2x base, ... capped at maxMs.
 * Defaults: 5 s doubling to a 15 min ceiling.
 */
export function backoffDelayMs(attempt: number, options: BackoffOptions = {}): number {
  const { baseMs = 5_000, maxMs = 900_000 } = options;
  if (!Number.isInteger(attempt) || attempt < 1)
    throw new RangeError('attempt must be an integer >= 1');
  return Math.min(maxMs, baseMs * 2 ** Math.min(attempt - 1, 30));
}
