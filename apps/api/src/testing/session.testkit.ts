import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CSRF_HEADER, SESSION_COOKIE_NAME, SessionInfo } from '@sme/contracts';
import type { AuthService } from '@sme/foundation';
import { AUTH_SERVICE } from '../auth/auth.tokens.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';

export const TEST_PASSWORD = 'vermilion-harbour-tractor-81';

export interface TestSession {
  userId: string;
  token: string;
  csrf: string;
  /** Cookie + CSRF headers for cookie-authenticated requests. */
  headers: Record<string, string>;
}

/** Sign-in and organisation-switch helpers for HTTP integration tests (not shipped). */
export function sessionHelpers(app: NestFastifyApplication) {
  const sessionOf = (userId: string, token: string, csrf: string): TestSession => ({
    userId,
    token,
    csrf,
    headers: { cookie: `${SESSION_COOKIE_NAME}=${token}`, [CSRF_HEADER]: csrf },
  });

  const createUser = async (email: string, password = TEST_PASSWORD): Promise<string> => {
    const db = app.get<Database>(DATABASE);
    const auth = app.get<AuthService>(AUTH_SERVICE);
    return (await db.transaction((tx) => auth.createUser(tx, { email, password }))).id;
  };

  const signIn = async (email: string, password = TEST_PASSWORD): Promise<TestSession> => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password },
    });
    if (login.statusCode !== 200)
      throw new Error(`login failed: ${login.statusCode} ${login.body}`);
    const info = SessionInfo.parse(login.json());
    const token = login.cookies.find((c) => c.name === SESSION_COOKIE_NAME)?.value as string;
    return sessionOf(info.user.id, token, info.csrfToken);
  };

  /** Switches the session into an organisation; returns the rotated session or the response. */
  const switchTo = async (session: TestSession, organizationId: string) => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/switch-organization',
      headers: session.headers,
      payload: { organizationId },
    });
    if (response.statusCode !== 200) return { response, session: undefined };
    const token = response.cookies.find((c) => c.name === SESSION_COOKIE_NAME)?.value as string;
    const next = sessionOf(session.userId, token, SessionInfo.parse(response.json()).csrfToken);
    return { response, session: next };
  };

  /** Registers an organisation through the public endpoint and returns its owner's session. */
  const registerOrganization = async (
    email: string,
    name: string,
  ): Promise<{ session: TestSession; organizationId: string }> => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/public/organizations',
      headers: { 'idempotency-key': crypto.randomUUID() },
      payload: {
        organization: { name, legalName: `${name} Ltd`, countryCode: 'MW' },
        owner: { email, password: TEST_PASSWORD },
        acceptTerms: true,
      },
    });
    if (res.statusCode !== 202)
      throw new Error(`registration failed: ${res.statusCode} ${res.body}`);
    const session = await signIn(email);
    const orgs = (
      await app.inject({
        method: 'GET',
        url: '/api/v1/auth/organizations',
        headers: session.headers,
      })
    ).json() as { organizationId: string }[];
    const organizationId = orgs[0]?.organizationId as string;
    const switched = await switchTo(session, organizationId);
    return { session: switched.session as TestSession, organizationId };
  };

  return { createUser, signIn, switchTo, registerOrganization };
}
