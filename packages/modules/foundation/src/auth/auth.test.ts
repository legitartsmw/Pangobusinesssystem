import { describe, expect, it } from 'vitest';
import { CommonPasswordChecker, checkPasswordPolicy } from './password-policy.js';
import { DEFAULT_THROTTLE_POLICY, evaluateThrottle } from './throttle.js';
import {
  accountKey,
  constantTimeEqual,
  generateToken,
  hashToken,
  normalizeEmail,
} from './tokens.js';

const checker = new CommonPasswordChecker();
const policy = (password: string, email = 'amina@example.com') =>
  checkPasswordPolicy(password, { email }, checker);
const codes = async (password: string, email?: string) =>
  (await policy(password, email)).map((problem) => problem.code);

describe('tokens', () => {
  it('generates 256-bit URL-safe tokens that never repeat', () => {
    const tokens = new Set(Array.from({ length: 1000 }, () => generateToken()));
    expect(tokens.size).toBe(1000);
    for (const token of tokens) {
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 bytes, base64url, no padding
    }
  });

  it('stores only a SHA-256 digest of a token', () => {
    const digest = hashToken('abc');
    expect(digest).toHaveLength(32);
    expect(digest.toString('hex')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(hashToken('abc').equals(hashToken('abd'))).toBe(false);
  });

  it('normalises e-mail and derives a stable throttle key without storing the address', () => {
    expect(normalizeEmail('  Amina@Example.COM ')).toBe('amina@example.com');
    expect(accountKey('Amina@Example.com')).toBe(accountKey(' amina@example.com'));
    expect(accountKey('amina@example.com')).toMatch(/^[0-9a-f]{64}$/);
    expect(accountKey('amina@example.com')).not.toContain('amina');
  });

  it('compares secrets without length leaks', () => {
    expect(constantTimeEqual('same', 'same')).toBe(true);
    expect(constantTimeEqual('same', 'sam')).toBe(false);
    expect(constantTimeEqual('', 'x')).toBe(false);
  });
});

describe('password policy', () => {
  it('accepts a long, unique password and a passphrase with spaces and non-Latin text', async () => {
    expect(await codes('vermilion-harbour-tractor-81')).toEqual([]);
    expect(await codes('correct horse battery staple')).toEqual([]);
    expect(await codes('チチェワ・ムワンザ・パスワード')).toEqual([]);
  });

  it('requires at least 12 characters (counted as characters, not bytes)', async () => {
    expect(await codes('Short1!')).toContain('password_too_short');
    expect(await codes('a1b2c3d4e5f')).toContain('password_too_short'); // 11
    expect(await codes('a1b2c3d4e5f6')).not.toContain('password_too_short'); // 12
    expect(await codes('😀'.repeat(11) + 'x')).not.toContain('password_too_short'); // 12 chars
  });

  it('caps the length so the hasher cannot be used to burn CPU', async () => {
    expect(await codes('x1'.repeat(65))).toContain('password_too_long'); // 130
    expect(await codes('x1'.repeat(64))).not.toContain('password_too_long'); // 128
  });

  it('rejects a single repeated character and anything built from the e-mail address', async () => {
    expect(await codes('aaaaaaaaaaaaaaaa')).toContain('password_too_simple');
    expect(await codes('Amina-is-here-2026')).toContain('password_contains_email');
    expect(await codes('amina@example.com')).toContain('password_contains_email');
    expect(await codes('xx-AMINA-xx-123')).toContain('password_contains_email');
    // Short local parts would match too much to be meaningful.
    expect(await codes('moremoremoremore1', 'mo@example.com')).not.toContain(
      'password_contains_email',
    );
  });

  it('rejects common and breached passwords, case-insensitively, via the pluggable hook', async () => {
    expect(await codes('Password123456')).toContain('password_breached');
    expect(await codes('QWERTYUIOP123')).toContain('password_breached');
    const hook = { isBreached: async (p: string) => p === 'vermilion-harbour-tractor-81' };
    expect(
      (await checkPasswordPolicy('vermilion-harbour-tractor-81', { email: 'a@b.co' }, hook)).map(
        (p) => p.code,
      ),
    ).toEqual(['password_breached']);
    expect(
      await new CommonPasswordChecker(['my-company-name-1']).isBreached('MY-COMPANY-NAME-1'),
    ).toBe(true);
  });

  it('never echoes the password in a message', async () => {
    const secret = 'Password123456';
    expect(JSON.stringify(await policy(secret))).not.toContain(secret);
  });
});

describe('login throttle policy', () => {
  const now = new Date('2026-11-14T12:00:00Z');
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
  const failures = (count: number, minutesAgo = 1) =>
    Array.from({ length: count }, () => ago(minutesAgo));
  const { accountLimit, ipLimit, windowMs } = DEFAULT_THROTTLE_POLICY;

  it('allows attempts below both limits', () => {
    expect(
      evaluateThrottle(
        DEFAULT_THROTTLE_POLICY,
        now,
        failures(accountLimit - 1),
        failures(ipLimit - 1),
      ),
    ).toEqual({ blocked: false });
    expect(evaluateThrottle(DEFAULT_THROTTLE_POLICY, now, [], [])).toEqual({ blocked: false });
  });

  it('blocks an account at its limit and an IP at its limit independently', () => {
    expect(
      evaluateThrottle(DEFAULT_THROTTLE_POLICY, now, failures(accountLimit), []),
    ).toMatchObject({ blocked: true });
    expect(evaluateThrottle(DEFAULT_THROTTLE_POLICY, now, [], failures(ipLimit))).toMatchObject({
      blocked: true,
    });
  });

  it('ignores failures outside the window', () => {
    const old = failures(accountLimit, windowMs / 60_000 + 1);
    expect(evaluateThrottle(DEFAULT_THROTTLE_POLICY, now, old, old)).toEqual({ blocked: false });
  });

  it('tells the caller exactly when enough failures expire', () => {
    // 5 failures: at 14, 12, 10, 5 and 1 minutes ago. Window is 15 minutes.
    const spread = [14, 12, 10, 5, 1].map(ago);
    expect(evaluateThrottle(DEFAULT_THROTTLE_POLICY, now, spread, [])).toEqual({
      blocked: true,
      retryAfterSeconds: 60, // the oldest (14 min ago) leaves the window in 1 minute
    });
    // 7 failures: two must expire before the count drops below 5.
    const seven = [14, 13, 12, 10, 5, 2, 1].map(ago);
    expect(evaluateThrottle(DEFAULT_THROTTLE_POLICY, now, seven, [])).toEqual({
      blocked: true,
      retryAfterSeconds: 180, // the 3rd oldest (12 min ago) leaves in 3 minutes
    });
  });

  it('reports the longer of two blocks and never less than one second', () => {
    const decision = evaluateThrottle(
      DEFAULT_THROTTLE_POLICY,
      now,
      failures(accountLimit, 14),
      failures(ipLimit, 1),
    );
    expect(decision).toEqual({ blocked: true, retryAfterSeconds: 14 * 60 });
    expect(
      evaluateThrottle(
        DEFAULT_THROTTLE_POLICY,
        now,
        [new Date(now.getTime() - windowMs + 10)].concat(failures(4)),
        [],
      ),
    ).toEqual({ blocked: true, retryAfterSeconds: 1 });
  });

  it('ignores timestamps in the future', () => {
    const future = [new Date(now.getTime() + 60_000)];
    expect(
      evaluateThrottle({ ...DEFAULT_THROTTLE_POLICY, accountLimit: 1 }, now, future, []),
    ).toEqual({ blocked: false });
  });
});
