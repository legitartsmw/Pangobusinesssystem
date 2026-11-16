import type { SqlExecutor } from '@sme/kernel';

export interface UserRecord {
  id: string;
  email: string;
  passwordHash: string;
  status: 'active' | 'disabled';
  passwordChangedAt: Date;
}

export interface SessionRecord {
  id: string;
  userId: string;
  csrfToken: string;
  activeOrganizationId: string | null;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  absoluteExpiresAt: Date;
  revokedAt: Date | null;
}

export interface NewSession {
  id: string;
  userId: string;
  tokenHash: Buffer;
  csrfToken: string;
  now: Date;
  expiresAt: Date;
  absoluteExpiresAt: Date;
  ip: string | null;
  userAgent: string | null;
  activeOrganizationId?: string | null;
}

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  status: 'active' | 'disabled';
  password_changed_at: Date;
}

interface SessionRow {
  id: string;
  user_id: string;
  csrf_token: string;
  active_org_id: string | null;
  created_at: Date;
  last_seen_at: Date;
  expires_at: Date;
  absolute_expires_at: Date;
  revoked_at: Date | null;
}

const toUser = (row: UserRow): UserRecord => ({
  id: row.id,
  email: row.email,
  passwordHash: row.password_hash,
  status: row.status,
  passwordChangedAt: row.password_changed_at,
});

const toSession = (row: SessionRow): SessionRecord => ({
  id: row.id,
  userId: row.user_id,
  csrfToken: row.csrf_token,
  activeOrganizationId: row.active_org_id,
  createdAt: row.created_at,
  lastSeenAt: row.last_seen_at,
  expiresAt: row.expires_at,
  absoluteExpiresAt: row.absolute_expires_at,
  revokedAt: row.revoked_at,
});

const USER_COLUMNS = 'id, email, password_hash, status, password_changed_at';

/** SQL for users, sessions and login attempts. Stateless; runs in the caller's transaction. */
export class AuthRepository {
  async insertUser(
    tx: SqlExecutor,
    user: { id: string; email: string; passwordHash: string },
  ): Promise<UserRecord> {
    const { rows } = await tx.query<UserRow>(
      `INSERT INTO users (id, email, password_hash) VALUES ($1, $2, $3) RETURNING ${USER_COLUMNS}`,
      [user.id, user.email, user.passwordHash],
    );
    return toUser(rows[0] as UserRow);
  }

  async findUserByEmail(tx: SqlExecutor, email: string): Promise<UserRecord | null> {
    const { rows } = await tx.query<UserRow>(`SELECT ${USER_COLUMNS} FROM users WHERE email = $1`, [
      email,
    ]);
    return rows[0] ? toUser(rows[0]) : null;
  }

  async findUserById(tx: SqlExecutor, id: string): Promise<UserRecord | null> {
    const { rows } = await tx.query<UserRow>(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [
      id,
    ]);
    return rows[0] ? toUser(rows[0]) : null;
  }

  /** Locks the user row so concurrent password changes serialise. */
  async lockUser(tx: SqlExecutor, id: string): Promise<UserRecord | null> {
    const { rows } = await tx.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM users WHERE id = $1 FOR UPDATE`,
      [id],
    );
    return rows[0] ? toUser(rows[0]) : null;
  }

  async updatePasswordHash(
    tx: SqlExecutor,
    userId: string,
    passwordHash: string,
    now: Date,
    markChanged: boolean,
  ): Promise<void> {
    await tx.query(
      `UPDATE users
          SET password_hash = $2, updated_at = $3,
              password_changed_at = CASE WHEN $4 THEN $3 ELSE password_changed_at END
        WHERE id = $1`,
      [userId, passwordHash, now, markChanged],
    );
  }

  async insertSession(tx: SqlExecutor, session: NewSession): Promise<void> {
    await tx.query(
      `INSERT INTO sessions
         (id, user_id, token_hash, csrf_token, created_at, last_seen_at, expires_at,
          absolute_expires_at, ip, user_agent, active_org_id)
       VALUES ($1, $2, $3, $4, $5, $5, $6, $7, $8, $9, $10)`,
      [
        session.id,
        session.userId,
        session.tokenHash,
        session.csrfToken,
        session.now,
        session.expiresAt,
        session.absoluteExpiresAt,
        session.ip,
        session.userAgent,
        session.activeOrganizationId ?? null,
      ],
    );
  }

  /** Session and its user's status by token digest, regardless of expiry (the caller decides). */
  async findSessionByTokenHash(
    tx: SqlExecutor,
    tokenHash: Buffer,
  ): Promise<{ session: SessionRecord; user: Pick<UserRecord, 'id' | 'email' | 'status'> } | null> {
    const { rows } = await tx.query<
      SessionRow & { email: string; user_status: 'active' | 'disabled' }
    >(
      `SELECT s.id, s.user_id, s.csrf_token, s.active_org_id, s.created_at, s.last_seen_at,
              s.expires_at, s.absolute_expires_at, s.revoked_at,
              u.email, u.status AS user_status
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1`,
      [tokenHash],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      session: toSession(row),
      user: { id: row.user_id, email: row.email, status: row.user_status },
    };
  }

  /**
   * Selects the organisation of a session and rotates its token and CSRF token in one statement
   * (privilege change: the old cookie stops working immediately). Returns the new expiry, or null
   * if the session is no longer live.
   */
  async rotateSessionOrganization(
    tx: SqlExecutor,
    change: {
      sessionId: string;
      organizationId: string;
      tokenHash: Buffer;
      csrfToken: string;
      now: Date;
      idleMs: number;
    },
  ): Promise<{ expiresAt: Date; absoluteExpiresAt: Date } | null> {
    const { rows } = await tx.query<{ expires_at: Date; absolute_expires_at: Date }>(
      `UPDATE sessions
          SET token_hash = $2, csrf_token = $3, active_org_id = $4, last_seen_at = $5,
              expires_at = LEAST($5::timestamptz + ($6::bigint * interval '1 millisecond'),
                                 absolute_expires_at)
        WHERE id = $1 AND revoked_at IS NULL
        RETURNING expires_at, absolute_expires_at`,
      [
        change.sessionId,
        change.tokenHash,
        change.csrfToken,
        change.organizationId,
        change.now,
        change.idleMs,
      ],
    );
    const row = rows[0];
    return row ? { expiresAt: row.expires_at, absoluteExpiresAt: row.absolute_expires_at } : null;
  }

  async touchSession(tx: SqlExecutor, id: string, now: Date, expiresAt: Date): Promise<void> {
    await tx.query(
      `UPDATE sessions SET last_seen_at = $2, expires_at = $3 WHERE id = $1 AND revoked_at IS NULL`,
      [id, now, expiresAt],
    );
  }

  async revokeSession(tx: SqlExecutor, id: string, now: Date, reason: string): Promise<boolean> {
    const result = await tx.query(
      `UPDATE sessions SET revoked_at = $2, revoked_reason = $3
        WHERE id = $1 AND revoked_at IS NULL`,
      [id, now, reason],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async revokeAllForUser(
    tx: SqlExecutor,
    userId: string,
    now: Date,
    reason: string,
    exceptSessionId?: string,
  ): Promise<number> {
    const result = await tx.query(
      `UPDATE sessions SET revoked_at = $2, revoked_reason = $3
        WHERE user_id = $1 AND revoked_at IS NULL AND ($4::uuid IS NULL OR id <> $4::uuid)`,
      [userId, now, reason, exceptSessionId ?? null],
    );
    return result.rowCount ?? 0;
  }

  async recordLoginAttempt(
    tx: SqlExecutor,
    attempt: {
      accountKey: string;
      ip: string | null;
      succeeded: boolean;
      userId: string | null;
      at: Date;
    },
  ): Promise<void> {
    await tx.query(
      `INSERT INTO login_attempts (account_key, ip, succeeded, user_id, attempted_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [attempt.accountKey, attempt.ip, attempt.succeeded, attempt.userId, attempt.at],
    );
  }

  /** Failed attempts since `since` for this account and for this IP (two independent lists). */
  async recentFailures(
    tx: SqlExecutor,
    query: { accountKey: string; ip: string | null; since: Date },
  ): Promise<{ account: Date[]; ip: Date[] }> {
    const account = await tx.query<{ attempted_at: Date }>(
      `SELECT attempted_at FROM login_attempts
        WHERE account_key = $1 AND NOT succeeded AND attempted_at > $2`,
      [query.accountKey, query.since],
    );
    const ip =
      query.ip === null
        ? { rows: [] as Array<{ attempted_at: Date }> }
        : await tx.query<{ attempted_at: Date }>(
            `SELECT attempted_at FROM login_attempts
              WHERE ip = $1 AND NOT succeeded AND attempted_at > $2`,
            [query.ip, query.since],
          );
    return {
      account: account.rows.map((row) => row.attempted_at),
      ip: ip.rows.map((row) => row.attempted_at),
    };
  }

  /** Housekeeping: drops expired/revoked sessions and old attempts. Returns rows removed. */
  async purge(
    tx: SqlExecutor,
    now: Date,
    attemptsOlderThan: Date,
  ): Promise<{ sessions: number; attempts: number }> {
    const sessions = await tx.query(
      `DELETE FROM sessions WHERE expires_at <= $1 OR revoked_at IS NOT NULL AND revoked_at <= $2`,
      [now, attemptsOlderThan],
    );
    const attempts = await tx.query('DELETE FROM login_attempts WHERE attempted_at < $1', [
      attemptsOlderThan,
    ]);
    return { sessions: sessions.rowCount ?? 0, attempts: attempts.rowCount ?? 0 };
  }
}
