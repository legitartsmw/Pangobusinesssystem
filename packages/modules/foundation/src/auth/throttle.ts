export interface ThrottlePolicy {
  /** Failures older than this no longer count. */
  windowMs: number;
  /** Failed attempts per account (any IP) before it is blocked. */
  accountLimit: number;
  /** Failed attempts per IP address (any account) before it is blocked. */
  ipLimit: number;
}

export const DEFAULT_THROTTLE_POLICY: ThrottlePolicy = {
  windowMs: 15 * 60_000,
  accountLimit: 5,
  ipLimit: 20,
};

export type ThrottleDecision = { blocked: false } | { blocked: true; retryAfterSeconds: number };

/** Seconds until enough old failures expire for `failures` to drop below `limit`; 0 if not blocked. */
function waitSeconds(failures: readonly Date[], limit: number, now: Date, windowMs: number) {
  const recent = failures
    .map((at) => at.getTime())
    .filter((at) => at > now.getTime() - windowMs && at <= now.getTime())
    .sort((a, b) => a - b);
  if (recent.length < limit) return 0;
  const unblocksAt = (recent[recent.length - limit] as number) + windowMs;
  return Math.max(1, Math.ceil((unblocksAt - now.getTime()) / 1000));
}

/** Pure decision: blocked if either the account or the IP has too many recent failures. */
export function evaluateThrottle(
  policy: ThrottlePolicy,
  now: Date,
  accountFailures: readonly Date[],
  ipFailures: readonly Date[],
): ThrottleDecision {
  const wait = Math.max(
    waitSeconds(accountFailures, policy.accountLimit, now, policy.windowMs),
    waitSeconds(ipFailures, policy.ipLimit, now, policy.windowMs),
  );
  return wait > 0 ? { blocked: true, retryAfterSeconds: wait } : { blocked: false };
}
