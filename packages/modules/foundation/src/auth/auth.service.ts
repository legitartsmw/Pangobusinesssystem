import type { AuthUser } from '@sme/contracts';
import { ConflictError, ValidationError, systemClock, uuidv7 } from '@sme/kernel';
import type { Clock, SqlExecutor } from '@sme/kernel';
import type { AuthRepository, SessionRecord } from './auth.repository.js';
import { DENY_ALL_MEMBERSHIPS } from './ports.js';
import type { AuthAuditSink, MembershipChecker, PasswordHasher } from './ports.js';
import { checkPasswordPolicy } from './password-policy.js';
import type { PasswordBreachChecker } from './password-policy.js';
import { DEFAULT_THROTTLE_POLICY, evaluateThrottle } from './throttle.js';
import type { ThrottlePolicy } from './throttle.js';
import { accountKey, generateToken, hashToken, normalizeEmail } from './tokens.js';

export interface SessionPolicy {
  /** Sliding window: a session unused for this long expires. */
  idleMs: number;
  /** Hard ceiling from creation, however active the session is. */
  absoluteMs: number;
  /** Activity is persisted at most this often (avoids a write per request). */
  touchIntervalMs: number;
}

export const DEFAULT_SESSION_POLICY: SessionPolicy = {
  idleMs: 8 * 60 * 60_000,
  absoluteMs: 7 * 24 * 60 * 60_000,
  touchIntervalMs: 60_000,
};

export interface IssuedSession {
  sessionId: string;
  /** The opaque cookie value. Shown once; only its digest is stored. */
  token: string;
  csrfToken: string;
  expiresAt: Date;
  absoluteExpiresAt: Date;
}

export interface ClientInfo {
  ip: string | null;
  userAgent: string | null;
}

export type LoginResult =
  | { ok: true; user: AuthUser; session: IssuedSession }
  | { ok: false; reason: 'invalid_credentials' }
  | { ok: false; reason: 'throttled'; retryAfterSeconds: number };

export interface AuthenticatedSession {
  userId: string;
  email: string;
  sessionId: string;
  csrfToken: string;
  activeOrganizationId: string | null;
  expiresAt: Date;
}

export type SessionCheck =
  | { ok: true; auth: AuthenticatedSession }
  | { ok: false; reason: 'unauthenticated' | 'session_expired' };

export type ChangePasswordResult =
  | { ok: true; session: IssuedSession }
  | { ok: false; reason: 'invalid_credentials' }
  | { ok: false; reason: 'throttled'; retryAfterSeconds: number };

export interface AuthServiceOptions {
  clock?: Clock;
  throttle?: ThrottlePolicy;
  sessions?: SessionPolicy;
  newId?: () => string;
  newToken?: () => string;
  /** Who may select which organisation. Defaults to nobody (memberships arrive in P1-LN05). */
  memberships?: MembershipChecker;
}

/** Passwords longer than this are not even hashed: they cannot be valid and cost CPU. */
const MAX_VERIFIABLE_PASSWORD = 1024;

/**
 * First-party authentication (ADR-0008): Argon2id passwords, server-side sessions, login
 * throttling, uniform failure. Every method runs in the caller's transaction. Failures that must
 * be remembered (login attempts) are returned as results, never thrown, so the caller can commit
 * them before answering with an error.
 */
export class AuthService {
  private readonly clock: Clock;
  private readonly throttle: ThrottlePolicy;
  private readonly sessions: SessionPolicy;
  private readonly newId: () => string;
  private readonly newToken: () => string;
  private readonly memberships: MembershipChecker;
  private dummyHash: Promise<string> | undefined;

  constructor(
    private readonly repository: AuthRepository,
    private readonly hasher: PasswordHasher,
    private readonly breachChecker: PasswordBreachChecker,
    private readonly audit: AuthAuditSink,
    options: AuthServiceOptions = {},
  ) {
    this.clock = options.clock ?? systemClock;
    this.throttle = options.throttle ?? DEFAULT_THROTTLE_POLICY;
    this.sessions = options.sessions ?? DEFAULT_SESSION_POLICY;
    this.newId = options.newId ?? uuidv7;
    this.newToken = options.newToken ?? (() => generateToken());
    this.memberships = options.memberships ?? DENY_ALL_MEMBERSHIPS;
  }

  /** Creates a user. Registration (P1-LN02) and tests call this; there is no public endpoint. */
  async createUser(tx: SqlExecutor, input: { email: string; password: string }): Promise<AuthUser> {
    const email = normalizeEmail(input.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      throw new ValidationError('The e-mail address is invalid.', [
        { path: 'email', code: 'invalid_email', message: 'Enter a valid e-mail address.' },
      ]);
    }
    const problems = await checkPasswordPolicy(input.password, { email }, this.breachChecker);
    if (problems.length > 0) throw new ValidationError('The password is not acceptable.', problems);

    if (await this.repository.findUserByEmail(tx, email)) {
      throw new ConflictError('A user with this e-mail address already exists.');
    }
    const user = await this.repository.insertUser(tx, {
      id: this.newId(),
      email,
      passwordHash: await this.hasher.hash(input.password),
    });
    return { id: user.id, email: user.email };
  }

  async login(
    tx: SqlExecutor,
    input: { email: string; password: string } & ClientInfo,
  ): Promise<LoginResult> {
    const now = this.clock.now();
    const email = normalizeEmail(input.email);
    const key = accountKey(email);
    const client = { ip: input.ip, userAgent: input.userAgent };

    const failures = await this.repository.recentFailures(tx, {
      accountKey: key,
      ip: input.ip,
      since: new Date(now.getTime() - this.throttle.windowMs),
    });
    const decision = evaluateThrottle(this.throttle, now, failures.account, failures.ip);
    if (decision.blocked) {
      // Blocked attempts are not recorded, so hammering cannot extend the block forever.
      this.audit.record({
        type: 'UserLoginFailed',
        accountKey: key,
        ...client,
        reason: 'throttled',
      });
      return { ok: false, reason: 'throttled', retryAfterSeconds: decision.retryAfterSeconds };
    }

    const user = await this.repository.findUserByEmail(tx, email);
    const verifiable = input.password.length <= MAX_VERIFIABLE_PASSWORD;
    // Unknown, disabled and wrong-password cases all cost one hash verification, so timing and
    // response do not reveal which accounts exist.
    const hashToCheck =
      user && user.status === 'active' ? user.passwordHash : await this.getDummyHash();
    const passwordOk = verifiable && (await this.hasher.verify(hashToCheck, input.password));

    if (!user || user.status !== 'active' || !passwordOk) {
      await this.repository.recordLoginAttempt(tx, {
        accountKey: key,
        ip: input.ip,
        succeeded: false,
        userId: user?.id ?? null,
        at: now,
      });
      this.audit.record({
        type: 'UserLoginFailed',
        accountKey: key,
        userId: user?.id,
        ...client,
        reason: !user ? 'unknown_account' : user.status !== 'active' ? 'disabled' : 'bad_password',
      });
      return { ok: false, reason: 'invalid_credentials' };
    }

    await this.repository.recordLoginAttempt(tx, {
      accountKey: key,
      ip: input.ip,
      succeeded: true,
      userId: user.id,
      at: now,
    });
    if (this.hasher.needsRehash(user.passwordHash)) {
      await this.repository.updatePasswordHash(
        tx,
        user.id,
        await this.hasher.hash(input.password),
        now,
        false,
      );
    }
    const session = await this.issueSession(tx, user.id, client, now);
    this.audit.record({
      type: 'UserLoggedIn',
      userId: user.id,
      sessionId: session.sessionId,
      accountKey: key,
      ...client,
    });
    return { ok: true, user: { id: user.id, email: user.email }, session };
  }

  /** Resolves a cookie token to a live session, extending its idle window when due. */
  async authenticate(tx: SqlExecutor, token: string): Promise<SessionCheck> {
    const found = await this.repository.findSessionByTokenHash(tx, hashToken(token));
    if (!found || found.session.revokedAt || found.user.status !== 'active') {
      return { ok: false, reason: 'unauthenticated' };
    }
    const { session, user } = found;
    const now = this.clock.now();
    if (now >= session.expiresAt || now >= session.absoluteExpiresAt) {
      return { ok: false, reason: 'session_expired' };
    }

    let expiresAt = session.expiresAt;
    if (now.getTime() - session.lastSeenAt.getTime() >= this.sessions.touchIntervalMs) {
      expiresAt = new Date(
        Math.min(now.getTime() + this.sessions.idleMs, session.absoluteExpiresAt.getTime()),
      );
      await this.repository.touchSession(tx, session.id, now, expiresAt);
    }
    return {
      ok: true,
      auth: {
        userId: user.id,
        email: user.email,
        sessionId: session.id,
        csrfToken: session.csrfToken,
        activeOrganizationId: session.activeOrganizationId,
        expiresAt,
      },
    };
  }

  async logout(
    tx: SqlExecutor,
    auth: Pick<AuthenticatedSession, 'sessionId' | 'userId'>,
  ): Promise<void> {
    await this.repository.revokeSession(tx, auth.sessionId, this.clock.now(), 'logout');
    this.audit.record({
      type: 'SessionRevoked',
      userId: auth.userId,
      sessionId: auth.sessionId,
      reason: 'logout',
    });
  }

  /** "Log out everywhere": revokes every session of the user, including the current one. */
  async logoutAll(tx: SqlExecutor, auth: Pick<AuthenticatedSession, 'userId'>): Promise<number> {
    const count = await this.repository.revokeAllForUser(
      tx,
      auth.userId,
      this.clock.now(),
      'logout_all',
    );
    this.audit.record({
      type: 'AllSessionsRevoked',
      userId: auth.userId,
      reason: `logout_all:${count}`,
    });
    return count;
  }

  /**
   * Changes the password, revokes EVERY existing session (including the caller's) and issues a
   * fresh one, so a stolen session or a leaked token does not survive a password change. Wrong
   * current passwords are throttled like failed logins.
   */
  async changePassword(
    tx: SqlExecutor,
    input: {
      userId: string;
      currentPassword: string;
      newPassword: string;
      /** Carried over to the fresh session so the user stays in the same organisation. */
      activeOrganizationId?: string | null;
    } & ClientInfo,
  ): Promise<ChangePasswordResult> {
    const now = this.clock.now();
    const user = await this.repository.lockUser(tx, input.userId);
    if (!user || user.status !== 'active') return { ok: false, reason: 'invalid_credentials' };

    const key = accountKey(user.email);
    const client = { ip: input.ip, userAgent: input.userAgent };
    const failures = await this.repository.recentFailures(tx, {
      accountKey: key,
      ip: input.ip,
      since: new Date(now.getTime() - this.throttle.windowMs),
    });
    const decision = evaluateThrottle(this.throttle, now, failures.account, failures.ip);
    if (decision.blocked) {
      return { ok: false, reason: 'throttled', retryAfterSeconds: decision.retryAfterSeconds };
    }

    const currentOk =
      input.currentPassword.length <= MAX_VERIFIABLE_PASSWORD &&
      (await this.hasher.verify(user.passwordHash, input.currentPassword));
    if (!currentOk) {
      await this.repository.recordLoginAttempt(tx, {
        accountKey: key,
        ip: input.ip,
        succeeded: false,
        userId: user.id,
        at: now,
      });
      this.audit.record({
        type: 'PasswordChangeFailed',
        userId: user.id,
        accountKey: key,
        ...client,
        reason: 'bad_current_password',
      });
      return { ok: false, reason: 'invalid_credentials' };
    }

    const problems = await checkPasswordPolicy(
      input.newPassword,
      { email: user.email },
      this.breachChecker,
    );
    if (input.newPassword === input.currentPassword) {
      problems.push({
        path: 'newPassword',
        code: 'password_unchanged',
        message: 'Choose a password different from the current one.',
      });
    }
    if (problems.length > 0) {
      throw new ValidationError(
        'The password is not acceptable.',
        problems.map((p) => (p.path === 'password' ? { ...p, path: 'newPassword' } : p)),
      );
    }

    await this.repository.updatePasswordHash(
      tx,
      user.id,
      await this.hasher.hash(input.newPassword),
      now,
      true,
    );
    await this.repository.revokeAllForUser(tx, user.id, now, 'password_changed');
    const session = await this.issueSession(tx, user.id, client, now);
    this.audit.record({
      type: 'PasswordChanged',
      userId: user.id,
      sessionId: session.sessionId,
      ...client,
    });
    return { ok: true, session };
  }

  /**
   * Selects the organisation the session acts in. The user must be a member (the id alone is
   * never enough); the session token and CSRF token are rotated, so the old cookie dies.
   */
  async switchOrganization(
    tx: SqlExecutor,
    input: { userId: string; sessionId: string; organizationId: string } & ClientInfo,
  ): Promise<{ ok: true; session: IssuedSession } | { ok: false; reason: 'not_a_member' }> {
    if (!(await this.memberships.isMember(tx, input.userId, input.organizationId))) {
      this.audit.record({
        type: 'OrganizationSwitched',
        userId: input.userId,
        sessionId: input.sessionId,
        ip: input.ip,
        userAgent: input.userAgent,
        reason: 'denied',
      });
      return { ok: false, reason: 'not_a_member' };
    }
    const now = this.clock.now();
    const token = this.newToken();
    const csrfToken = this.newToken();
    const rotated = await this.repository.rotateSessionOrganization(tx, {
      sessionId: input.sessionId,
      organizationId: input.organizationId,
      tokenHash: hashToken(token),
      csrfToken,
      now,
      idleMs: this.sessions.idleMs,
    });
    if (!rotated) return { ok: false, reason: 'not_a_member' };
    this.audit.record({
      type: 'OrganizationSwitched',
      userId: input.userId,
      sessionId: input.sessionId,
      ip: input.ip,
      userAgent: input.userAgent,
      reason: 'switched',
    });
    return {
      ok: true,
      session: {
        sessionId: input.sessionId,
        token,
        csrfToken,
        expiresAt: rotated.expiresAt,
        absoluteExpiresAt: rotated.absoluteExpiresAt,
      },
    };
  }

  /** Housekeeping for a scheduled job (not scheduled yet). */
  async purge(tx: SqlExecutor, attemptRetentionMs = 24 * 60 * 60_000) {
    const now = this.clock.now();
    return this.repository.purge(tx, now, new Date(now.getTime() - attemptRetentionMs));
  }

  private async issueSession(
    tx: SqlExecutor,
    userId: string,
    client: ClientInfo,
    now: Date,
    activeOrganizationId: string | null = null,
  ): Promise<IssuedSession> {
    const token = this.newToken();
    const csrfToken = this.newToken();
    const absoluteExpiresAt = new Date(now.getTime() + this.sessions.absoluteMs);
    const expiresAt = new Date(
      Math.min(now.getTime() + this.sessions.idleMs, absoluteExpiresAt.getTime()),
    );
    const sessionId = this.newId();
    await this.repository.insertSession(tx, {
      id: sessionId,
      userId,
      tokenHash: hashToken(token),
      csrfToken,
      now,
      expiresAt,
      absoluteExpiresAt,
      ip: client.ip,
      userAgent: client.userAgent?.slice(0, 512) ?? null,
      activeOrganizationId,
    });
    return { sessionId, token, csrfToken, expiresAt, absoluteExpiresAt };
  }

  private getDummyHash(): Promise<string> {
    this.dummyHash ??= this.hasher.hash(generateToken());
    return this.dummyHash;
  }
}

export type { SessionRecord };
