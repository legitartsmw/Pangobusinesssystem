import { z } from 'zod';

/**
 * Stable machine-readable error codes (docs/API_SPECIFICATION.md §5).
 * Clients branch on `code`, never on `message`.
 */
export const ERROR_STATUS = {
  validation_failed: 400,
  malformed_request: 400,
  unauthenticated: 401,
  session_expired: 401,
  forbidden: 403,
  module_not_enabled: 403,
  branch_scope_violation: 403,
  not_found: 404,
  conflict: 409,
  idempotency_key_reuse: 409,
  insufficient_stock: 409,
  period_closed: 409,
  already_posted: 409,
  version_conflict: 412,
  business_rule_violation: 422,
  rate_limited: 429,
  internal_error: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export const ERROR_CODES = Object.keys(ERROR_STATUS) as ErrorCode[];

export const ErrorDetail = z.object({
  path: z.string().optional(),
  code: z.string().min(1),
  message: z.string(),
});
export type ErrorDetail = z.infer<typeof ErrorDetail>;

export const ErrorEnvelope = z.object({
  error: z.object({
    code: z.enum(ERROR_CODES as [ErrorCode, ...ErrorCode[]]),
    message: z.string(),
    details: z.array(ErrorDetail),
    requestId: z.string().min(1),
  }),
});
export type ErrorEnvelope = z.infer<typeof ErrorEnvelope>;
