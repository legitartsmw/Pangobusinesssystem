/** Keys whose values must never reach the audit trail (SECURITY_MODEL §5). */
const SENSITIVE = /pass(word)?|token|secret|hash|api[-_]?key|authorization|cookie/i;

export type AuditRecord = Record<string, unknown>;

/** Drops sensitive keys at any depth. */
export function redact<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => redact(v)) as T;
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value as AuditRecord)
        .filter(([key]) => !SENSITIVE.test(key))
        .map(([key, v]) => [key, redact(v)]),
    ) as T;
  }
  return value;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Before/after of only the fields that changed (redacted). Either side may be absent for
 * creations and deletions, in which case the other side is kept whole.
 */
export function diffRecords(
  before: AuditRecord | null | undefined,
  after: AuditRecord | null | undefined,
): { before: AuditRecord | null; after: AuditRecord | null } {
  if (!before || !after) {
    return { before: before ? redact(before) : null, after: after ? redact(after) : null };
  }
  const b: AuditRecord = {};
  const a: AuditRecord = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!same(before[key], after[key])) {
      if (key in before) b[key] = before[key];
      if (key in after) a[key] = after[key];
    }
  }
  return { before: redact(b), after: redact(a) };
}

/**
 * For personal or secret fields: unchanged ones become `[redacted]` on both sides (so the diff drops
 * them), changed ones become a marker that says something changed but never what it was.
 */
export function maskChanged(
  before: AuditRecord | null,
  after: AuditRecord,
  keys: readonly string[],
): { before: AuditRecord | null; after: AuditRecord } {
  const b = before ? { ...before } : null;
  const a = { ...after };
  for (const key of keys) {
    if (JSON.stringify(b?.[key]) === JSON.stringify(a[key])) {
      if (b) b[key] = '[redacted]';
      a[key] = '[redacted]';
    } else {
      if (b) b[key] = '[redacted: previous value]';
      a[key] = b ? '[redacted: changed]' : '[redacted: set]';
    }
  }
  return { before: b, after: a };
}
