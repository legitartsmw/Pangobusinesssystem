import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CSRF_HEADER, ErrorEnvelope, SESSION_COOKIE_NAME, SessionInfo } from '@sme/contracts';
import type { AuthService } from '@sme/foundation';
import { ManualClock, createLogger } from '@sme/kernel';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { createFreshDatabase, testDatabaseUrl } from '../testing/database.testkit.js';
import type { TestDatabase } from '../testing/database.testkit.js';
const PROD_KEYS = `p1:${Buffer.alloc(32, 9).toString('base64')}`;
import { AUTH_SERVICE } from './auth.tokens.js';

const ORIGIN = 'http://app.test';
const PASSWORD = 'vermilion-harbour-tractor-81';
const NEW_PASSWORD = 'lantern-orchard-granite-47';
const HOUR = 60 * 60_000;
const MINUTE = 60_000;
const API = '/api/v1/auth';

describe.skipIf(!testDatabaseUrl)('authentication over HTTP', () => {
  let database: TestDatabase;
  let app: NestFastifyApplication;
  let db: Database;
  let auth: AuthService;
  let clock: ManualClock;
  const logLines: string[] = [];
  const routes: Array<{ method: string | string[]; url: string }> = [];

  const query = async <R extends object>(sql: string, values: unknown[] = []) =>
    (await db.executor().query<R>(sql, values)).rows;
  const createUser = (email = 'amina@example.com', password = PASSWORD) =>
    db.transaction((tx) => auth.createUser(tx, { email, password }));

  const login = (
    email: string,
    password: string,
    extra: { remoteAddress?: string; origin?: string } = {},
  ) =>
    app.inject({
      method: 'POST',
      url: `${API}/login`,
      payload: { email, password },
      remoteAddress: extra.remoteAddress,
      headers: extra.origin ? { origin: extra.origin } : {},
    });
  const tokenOf = (response: { cookies: Array<{ name: string; value: string }> }) =>
    response.cookies.find((cookie) => cookie.name === SESSION_COOKIE_NAME)?.value;

  interface Session {
    token: string;
    csrf: string;
    headers: Record<string, string>;
  }
  const signIn = async (email = 'amina@example.com', password = PASSWORD): Promise<Session> => {
    const response = await login(email, password);
    expect(response.statusCode, response.body).toBe(200);
    const token = tokenOf(response) as string;
    const csrf = SessionInfo.parse(response.json()).csrfToken;
    return {
      token,
      csrf,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${token}`, [CSRF_HEADER]: csrf },
    };
  };
  const me = (session: { headers: Record<string, string> } | { cookie: string }) =>
    app.inject({
      method: 'GET',
      url: `${API}/me`,
      headers: 'headers' in session ? { cookie: session.headers.cookie as string } : session,
    });
  const post = (url: string, session: Session, payload?: unknown) =>
    app.inject({ method: 'POST', url, headers: session.headers, payload: payload as object });

  beforeAll(async () => {
    database = await createFreshDatabase({ migrated: true });
    clock = new ManualClock(new Date());
    app = await createApp(
      loadEnv({ NODE_ENV: 'test', DATABASE_URL: database.url, APP_ORIGINS: ORIGIN }),
      {
        logger: createLogger({ level: 'debug', sink: (line) => logLines.push(line) }),
        authOptions: { clock },
        onRoute: (route) => routes.push(route),
      },
    );
    db = app.get<Database>(DATABASE);
    auth = app.get<AuthService>(AUTH_SERVICE);
  });
  afterAll(async () => {
    await app.close();
    await database.drop();
  });
  beforeEach(async () => {
    clock.set(new Date());
    logLines.length = 0;
    await query('TRUNCATE login_attempts, sessions, users CASCADE');
  });

  describe('login and session cookie', () => {
    it('signs in, sets a hardened session cookie and stores only a digest of the token', async () => {
      await createUser();
      const response = await login('Amina@Example.com', PASSWORD); // e-mail is case-insensitive
      expect(response.statusCode).toBe(200);

      const cookie = response.cookies.find((c) => c.name === SESSION_COOKIE_NAME);
      expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
      expect(cookie?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(cookie?.expires).toBeInstanceOf(Date);

      const info = SessionInfo.parse(response.json());
      expect(info.user.email).toBe('amina@example.com');
      expect(info.activeOrganizationId).toBeNull();
      expect(response.body).not.toContain(cookie?.value as string); // token only in the cookie

      const stored = await query<{ token_hash: Buffer; csrf_token: string }>(
        'SELECT token_hash, csrf_token FROM sessions',
      );
      expect(stored).toHaveLength(1);
      expect(stored[0]?.token_hash).toHaveLength(32);
      expect(stored[0]?.token_hash.toString('base64url')).not.toBe(cookie?.value);
      const users = await query<{ password_hash: string }>('SELECT password_hash FROM users');
      expect(users[0]?.password_hash).toMatch(/^\$argon2id\$/);
      expect(JSON.stringify(response.json())).not.toContain('argon2');
    });

    it('marks the cookie Secure when configured (always in production)', async () => {
      expect(
        loadEnv({
          NODE_ENV: 'production',
          DATABASE_URL: 'postgres://x/y',
          FIELD_ENCRYPTION_KEYS: PROD_KEYS,
        }).COOKIE_SECURE,
      ).toBe(true);
      expect(() =>
        loadEnv({
          NODE_ENV: 'production',
          DATABASE_URL: 'postgres://x/y',
          COOKIE_SECURE: 'false',
          FIELD_ENCRYPTION_KEYS: PROD_KEYS,
        }),
      ).toThrow(/COOKIE_SECURE/);
    });

    it('answers every kind of failed login identically (no account enumeration)', async () => {
      await createUser();
      await createUser('disabled@example.com');
      await query(`UPDATE users SET status = 'disabled' WHERE email = 'disabled@example.com'`);

      const attempts = [
        await login('amina@example.com', 'wrong-password-123'),
        await login('nobody@example.com', PASSWORD),
        await login('disabled@example.com', PASSWORD),
      ];
      for (const attempt of attempts) {
        expect(attempt.statusCode).toBe(401);
        expect(attempt.cookies).toHaveLength(0);
        const body = ErrorEnvelope.parse(attempt.json());
        expect(body.error.code).toBe('unauthenticated');
        expect(body.error.message).toBe('Invalid email or password.');
      }
    });

    it('rejects malformed login bodies with field errors, before touching accounts', async () => {
      const bad = await app.inject({
        method: 'POST',
        url: `${API}/login`,
        payload: { email: 'nope', password: '' },
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error.code).toBe('validation_failed');
      const extra = await app.inject({
        method: 'POST',
        url: `${API}/login`,
        payload: { email: 'a@b.co', password: 'x', admin: true },
      });
      expect(extra.statusCode).toBe(400);
    });

    it('rejects a login from a disallowed browser origin (login CSRF), allows the app origin', async () => {
      await createUser();
      expect(
        (await login('amina@example.com', PASSWORD, { origin: 'http://evil.test' })).statusCode,
      ).toBe(403);
      expect((await login('amina@example.com', PASSWORD, { origin: 'null' })).statusCode).toBe(403);
      expect((await login('amina@example.com', PASSWORD, { origin: ORIGIN })).statusCode).toBe(200);
      expect(await query('SELECT 1 FROM sessions')).toHaveLength(1); // only the allowed one
    });
  });

  describe('session lifecycle', () => {
    it('GET /auth/me needs a valid session and returns the CSRF token', async () => {
      expect((await app.inject({ method: 'GET', url: `${API}/me` })).statusCode).toBe(401);
      expect((await me({ cookie: `${SESSION_COOKIE_NAME}=forged-token` })).statusCode).toBe(401);

      await createUser();
      const session = await signIn();
      const response = await me(session);
      expect(response.statusCode).toBe(200);
      expect(SessionInfo.parse(response.json())).toMatchObject({
        user: { email: 'amina@example.com' },
        csrfToken: session.csrf,
      });
    });

    it('logout revokes the session server-side, so the old cookie stops working', async () => {
      await createUser();
      const session = await signIn();
      const response = await post(`${API}/logout`, session);
      expect(response.statusCode).toBe(204);
      expect(response.cookies.find((c) => c.name === SESSION_COOKIE_NAME)?.value).toBe('');
      expect((await me(session)).statusCode).toBe(401);
      const [row] = await query<{ revoked_at: Date | null; revoked_reason: string }>(
        'SELECT revoked_at, revoked_reason FROM sessions',
      );
      expect(row?.revoked_at).toBeInstanceOf(Date);
      expect(row?.revoked_reason).toBe('logout');
    });

    it('logout-everywhere revokes every session of the user and no one else’s', async () => {
      await createUser();
      await createUser('bola@example.com');
      const laptop = await signIn();
      const phone = await signIn();
      const other = await signIn('bola@example.com');

      expect((await post(`${API}/logout-all`, laptop)).statusCode).toBe(204);
      expect((await me(laptop)).statusCode).toBe(401);
      expect((await me(phone)).statusCode).toBe(401);
      expect((await me(other)).statusCode).toBe(200);
    });

    it('expires an idle session (401 session_expired) but slides while it is used', async () => {
      await createUser();
      const session = await signIn();
      clock.advance(7 * HOUR);
      expect((await me(session)).statusCode).toBe(200); // used just before the 8 h idle limit
      clock.advance(7 * HOUR); // 14 h after login: dead without sliding
      expect((await me(session)).statusCode).toBe(200);

      clock.advance(9 * HOUR); // unused for longer than the idle limit
      const expired = await me(session);
      expect(expired.statusCode).toBe(401);
      expect(expired.json().error.code).toBe('session_expired');
      expect(expired.cookies.find((c) => c.name === SESSION_COOKIE_NAME)?.value).toBe(''); // cleared
    });

    it('never lets a session outlive its absolute lifetime, however active', async () => {
      await createUser();
      const session = await signIn();
      for (let hours = 7; hours < 168; hours += 7) {
        clock.advance(7 * HOUR);
        expect((await me(session)).statusCode, `at ${hours} h`).toBe(200);
      }
      clock.advance(7 * HOUR); // 168 h = 7 days
      const expired = await me(session);
      expect(expired.statusCode).toBe(401);
      expect(expired.json().error.code).toBe('session_expired');
    });

    it('stops honouring a session when its user is disabled', async () => {
      await createUser();
      const session = await signIn();
      await query(`UPDATE users SET status = 'disabled'`);
      expect((await me(session)).statusCode).toBe(401);
    });
  });

  describe('CSRF protection', () => {
    it('rejects every mutating request without the CSRF token (403), and a wrong one', async () => {
      await createUser();
      const session = await signIn();
      const cookieOnly = { cookie: session.headers.cookie as string };

      for (const url of [`${API}/logout`, `${API}/logout-all`, `${API}/password/change`]) {
        const missing = await app.inject({ method: 'POST', url, headers: cookieOnly, payload: {} });
        expect(missing.statusCode, url).toBe(403);
        expect(missing.json().error.code).toBe('forbidden');
        const wrong = await app.inject({
          method: 'POST',
          url,
          headers: { ...cookieOnly, [CSRF_HEADER]: 'guess' },
          payload: {},
        });
        expect(wrong.statusCode, url).toBe(403);
      }
      expect((await me(session)).statusCode).toBe(200); // nothing was executed
    });

    it("does not accept another session's CSRF token", async () => {
      await createUser();
      const a = await signIn();
      const b = await signIn();
      const response = await app.inject({
        method: 'POST',
        url: `${API}/logout`,
        headers: { cookie: a.headers.cookie as string, [CSRF_HEADER]: b.csrf },
      });
      expect(response.statusCode).toBe(403);
    });

    it('rejects an authenticated mutation from a foreign origin even with valid credentials', async () => {
      await createUser();
      const session = await signIn();
      const response = await app.inject({
        method: 'POST',
        url: `${API}/logout`,
        headers: { ...session.headers, origin: 'http://evil.test' },
      });
      expect(response.statusCode).toBe(403);
      expect((await me(session)).statusCode).toBe(200);
    });
  });

  describe('login throttling', () => {
    it('blocks an account after 5 failures — even for the correct password — with Retry-After', async () => {
      await createUser();
      for (let i = 0; i < 5; i++) {
        expect((await login('amina@example.com', 'wrong-password-123')).statusCode).toBe(401);
      }
      const blocked = await login('amina@example.com', PASSWORD);
      expect(blocked.statusCode).toBe(429);
      expect(blocked.json().error.code).toBe('rate_limited');
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      expect(Number(blocked.headers['retry-after'])).toBeLessThanOrEqual(15 * 60);
      expect(blocked.cookies).toHaveLength(0);
    });

    it('throttles unknown accounts exactly like real ones (no enumeration)', async () => {
      for (let i = 0; i < 5; i++) await login('ghost@example.com', 'wrong-password-123');
      const blocked = await login('ghost@example.com', 'wrong-password-123');
      expect(blocked.statusCode).toBe(429);
    });

    it('lifts the block when the window has passed, and blocked attempts do not extend it', async () => {
      await createUser();
      for (let i = 0; i < 5; i++) await login('amina@example.com', 'wrong-password-123');
      const first = await login('amina@example.com', PASSWORD);
      clock.advance(10 * MINUTE);
      for (let i = 0; i < 20; i++) await login('amina@example.com', PASSWORD); // hammering while blocked
      const stillBlocked = await login('amina@example.com', PASSWORD);
      expect(stillBlocked.statusCode).toBe(429);
      expect(Number(stillBlocked.headers['retry-after'])).toBeLessThan(
        Number(first.headers['retry-after']),
      );

      clock.advance(6 * MINUTE); // 16 minutes after the failures
      expect((await login('amina@example.com', PASSWORD)).statusCode).toBe(200);
      expect(await query('SELECT 1 FROM login_attempts WHERE NOT succeeded')).toHaveLength(5);
    });

    it('blocks an IP after 20 failures across different accounts, and only that IP', async () => {
      await createUser();
      for (let i = 0; i < 20; i++) {
        await login(`user${i}@example.com`, 'wrong-password-123', { remoteAddress: '203.0.113.7' });
      }
      expect(
        (await login('amina@example.com', PASSWORD, { remoteAddress: '203.0.113.7' })).statusCode,
      ).toBe(429);
      expect(
        (await login('amina@example.com', PASSWORD, { remoteAddress: '203.0.113.8' })).statusCode,
      ).toBe(200);
    });

    it('keeps the account counters separate: one account being attacked does not lock another', async () => {
      await createUser();
      await createUser('bola@example.com');
      for (let i = 0; i < 5; i++) await login('amina@example.com', 'wrong-password-123');
      expect((await login('bola@example.com', PASSWORD)).statusCode).toBe(200);
    });
  });

  describe('changing the password', () => {
    it('revokes every session, rotates the cookie, and switches to the new password', async () => {
      await createUser();
      const laptop = await signIn();
      const phone = await signIn();

      const response = await post(`${API}/password/change`, laptop, {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
      });
      expect(response.statusCode).toBe(200);
      const fresh = tokenOf(response) as string;
      const freshCsrf = SessionInfo.parse(response.json()).csrfToken;
      expect(fresh).not.toBe(laptop.token);
      expect(freshCsrf).not.toBe(laptop.csrf);

      expect((await me(laptop)).statusCode).toBe(401); // old cookie dead
      expect((await me(phone)).statusCode).toBe(401); // other devices signed out
      expect((await me({ cookie: `${SESSION_COOKIE_NAME}=${fresh}` })).statusCode).toBe(200); // rotated session works

      expect((await login('amina@example.com', PASSWORD)).statusCode).toBe(401);
      expect((await login('amina@example.com', NEW_PASSWORD)).statusCode).toBe(200);
    });

    it('rejects a wrong current password (counted against throttling) and changes nothing', async () => {
      await createUser();
      const session = await signIn();
      const wrong = await post(`${API}/password/change`, session, {
        currentPassword: 'not-my-password-1',
        newPassword: NEW_PASSWORD,
      });
      expect(wrong.statusCode).toBe(400);
      expect(wrong.json().error.details[0]).toMatchObject({
        path: 'currentPassword',
        code: 'incorrect_password',
      });
      expect((await me(session)).statusCode).toBe(200); // session untouched
      expect((await login('amina@example.com', PASSWORD)).statusCode).toBe(200); // password unchanged

      // A stolen session cannot brute-force the current password.
      for (let i = 0; i < 4; i++) {
        await post(`${API}/password/change`, session, {
          currentPassword: `guess-number-${i}-xx`,
          newPassword: NEW_PASSWORD,
        });
      }
      const blocked = await post(`${API}/password/change`, session, {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
      });
      expect(blocked.statusCode).toBe(429);
    });

    it('enforces the password policy on the new password, with field details and no echo', async () => {
      await createUser();
      const session = await signIn();
      const cases: Array<[string, string]> = [
        ['abc123', 'password_too_short'],
        ['Password123456', 'password_breached'],
        ['amina-and-friends-2026', 'password_contains_email'],
        [PASSWORD, 'password_unchanged'],
      ];
      for (const [newPassword, code] of cases) {
        const response = await post(`${API}/password/change`, session, {
          currentPassword: PASSWORD,
          newPassword,
        });
        expect(response.statusCode, newPassword).toBe(400);
        const details = response.json().error.details as Array<{ path: string; code: string }>;
        expect(
          details.some((d) => d.path === 'newPassword' && d.code === code),
          `${newPassword}: ${JSON.stringify(details)}`,
        ).toBe(true);
        expect(response.body).not.toContain(newPassword);
      }
      expect((await me(session)).statusCode).toBe(200);
    });
  });

  describe('user creation', () => {
    it('applies the policy, normalises e-mail and refuses duplicates', async () => {
      await expect(createUser('weak@example.com', 'short')).rejects.toMatchObject({
        code: 'validation_failed',
      });
      await expect(createUser('not-an-email')).rejects.toMatchObject({ code: 'validation_failed' });
      await createUser('  Mixed.Case@Example.com ');
      expect((await query<{ email: string }>('SELECT email FROM users'))[0]?.email).toBe(
        'mixed.case@example.com',
      );
      await expect(createUser('MIXED.case@example.com')).rejects.toMatchObject({
        code: 'conflict',
      });
    });

    it('upgrades a hash with outdated parameters at the next successful login', async () => {
      await createUser();
      const weak = '$argon2id$v=19$m=4096,t=1,p=1$c29tZXNhbHRzb21lc2FsdA$aGFzaGhhc2hoYXNo';
      const before = (await query<{ password_hash: string }>('SELECT password_hash FROM users'))[0]
        ?.password_hash;
      // Re-hash the password with weaker parameters by hand, as an older release would have.
      const { hash } = await import('@node-rs/argon2');
      const weakReal = await hash(PASSWORD, { memoryCost: 4096, timeCost: 1, parallelism: 1 });
      await query('UPDATE users SET password_hash = $1', [weakReal]);
      expect(weak).not.toBe(before);

      expect((await login('amina@example.com', PASSWORD)).statusCode).toBe(200);
      const after = (await query<{ password_hash: string }>('SELECT password_hash FROM users'))[0]
        ?.password_hash;
      expect(after).toContain('m=19456,t=2,p=1');
    });
  });

  describe('audit trail and secrets', () => {
    it('logs auth events without passwords, tokens, hashes or unknown e-mail addresses', async () => {
      await createUser();
      const session = await signIn();
      await login('amina@example.com', 'wrong-password-123');
      await login('ghost@example.com', 'ghost-password-123');
      await post(`${API}/password/change`, session, {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
      });

      const output = logLines.join('\n');
      const events = logLines
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.audit === true);
      const types = events.map((event) => event.msg);
      expect(types).toEqual(
        expect.arrayContaining([
          'auth: UserLoggedIn',
          'auth: UserLoginFailed',
          'auth: PasswordChanged',
        ]),
      );
      for (const secret of [
        PASSWORD,
        NEW_PASSWORD,
        'wrong-password-123',
        'ghost-password-123',
        'ghost@example.com',
        session.token,
        session.csrf,
        '$argon2id',
      ]) {
        expect(output, secret).not.toContain(secret);
      }
      expect(events.find((e) => e.reason === 'unknown_account')).toBeDefined();
    });
  });

  describe('default-deny route inventory', () => {
    // Every route registered by the real application. A new public route must be added here on
    // purpose: this is the review gate for "reachable without signing in".
    const EXPECTED_PUBLIC = [
      'GET /health',
      'GET /ready',
      'POST /api/v1/auth/login',
      'POST /api/v1/invitations/accept-new',
      'POST /api/v1/public/organizations',
    ];

    it('lists the registered routes (sanity)', () => {
      const all = routes
        .flatMap((r) =>
          (Array.isArray(r.method) ? r.method : [r.method]).map((m) => `${m} ${r.url}`),
        )
        .filter((r) => !r.startsWith('HEAD ') && !r.startsWith('OPTIONS '));
      expect(all.length).toBeGreaterThanOrEqual(7);
      expect(all).toEqual(
        expect.arrayContaining(['GET /api/v1/auth/me', 'POST /api/v1/auth/logout']),
      );
    });

    it('answers 401 to every route without a session, except the reviewed public ones', async () => {
      const seen = new Set<string>();
      const publicReachable: string[] = [];
      for (const route of routes) {
        for (const method of Array.isArray(route.method) ? route.method : [route.method]) {
          if (method === 'HEAD' || method === 'OPTIONS') continue;
          const key = `${method} ${route.url}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const url = route.url.replace(/:[A-Za-z]+/g, '0198a2c4-7d30-7000-8000-000000000001');
          const response = await app.inject({
            method: method as 'GET',
            url,
            payload: method === 'GET' ? undefined : {},
          });
          if (response.statusCode !== 401) publicReachable.push(key);
        }
      }
      expect(publicReachable.sort()).toEqual([...EXPECTED_PUBLIC].sort());
    });
  });
});
