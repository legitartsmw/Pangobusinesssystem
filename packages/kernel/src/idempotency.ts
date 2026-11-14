import { createHash } from 'node:crypto';
import type { SqlExecutor } from './sql.js';

/** JSON with object keys sorted recursively, so logically equal bodies hash identically. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, inner]) => inner !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, inner]) => `${JSON.stringify(key)}:${canonicalJson(inner)}`);
  return `{${entries.join(',')}}`;
}

/** SHA-256 over method, full URL (path + query) and canonical body. */
export function requestFingerprint(parts: { method: string; url: string; body: unknown }): string {
  return createHash('sha256')
    .update(`${parts.method.toUpperCase()}\n${parts.url}\n${canonicalJson(parts.body)}`)
    .digest('hex');
}

export interface IdempotencyScope {
  organizationId: string;
  key: string;
  /** "METHOD /route/:template": the same key may be used on different endpoints. */
  endpoint: string;
}

export interface StoredResponse {
  requestHash: string;
  responseStatus: number;
  responseBody: unknown;
}

export const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Command-level idempotency storage (ADR-0004, guard 1). All methods run in the CALLER'S
 * transaction. `begin` inserts the key row; a concurrent duplicate blocks on the unique index
 * until the first transaction commits (then it reads the stored response) or rolls back (then
 * it proceeds and executes). A committed row is therefore always complete, and the stored
 * response commits atomically with the business effect it describes.
 */
export class IdempotencyStore {
  /** Returns true if this transaction now owns the key; false if a committed record exists. */
  async begin(
    tx: SqlExecutor,
    scope: IdempotencyScope,
    requestHash: string,
    ttlMs: number = DEFAULT_IDEMPOTENCY_TTL_MS,
  ): Promise<boolean> {
    const values = [scope.organizationId, scope.key, scope.endpoint];
    // An expired record no longer protects anything; clear it so the key can be reused.
    await tx.query(
      `DELETE FROM idempotency_keys
        WHERE organization_id = $1 AND key = $2 AND endpoint = $3 AND expires_at <= now()`,
      values,
    );
    const result = await tx.query(
      `INSERT INTO idempotency_keys (organization_id, key, endpoint, request_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + ($5::bigint * interval '1 millisecond'))
       ON CONFLICT (organization_id, key, endpoint) DO NOTHING`,
      [...values, requestHash, ttlMs],
    );
    return result.rowCount === 1;
  }

  async find(tx: SqlExecutor, scope: IdempotencyScope): Promise<StoredResponse | null> {
    const { rows } = await tx.query<{
      request_hash: string;
      response_status: number | null;
      response_body: unknown;
    }>(
      `SELECT request_hash, response_status, response_body
         FROM idempotency_keys
        WHERE organization_id = $1 AND key = $2 AND endpoint = $3`,
      [scope.organizationId, scope.key, scope.endpoint],
    );
    const row = rows[0];
    if (!row || row.response_status === null) return null;
    return {
      requestHash: row.request_hash,
      responseStatus: row.response_status,
      responseBody: row.response_body,
    };
  }

  async complete(
    tx: SqlExecutor,
    scope: IdempotencyScope,
    responseStatus: number,
    responseBody: unknown,
  ): Promise<void> {
    await tx.query(
      `UPDATE idempotency_keys
          SET response_status = $4, response_body = $5::jsonb, completed_at = now()
        WHERE organization_id = $1 AND key = $2 AND endpoint = $3`,
      [
        scope.organizationId,
        scope.key,
        scope.endpoint,
        responseStatus,
        JSON.stringify(responseBody === undefined ? null : responseBody),
      ],
    );
  }

  /** Housekeeping: removes expired records. Returns how many were deleted. */
  async purgeExpired(tx: SqlExecutor): Promise<number> {
    const result = await tx.query('DELETE FROM idempotency_keys WHERE expires_at <= now()');
    return result.rowCount ?? 0;
  }
}
