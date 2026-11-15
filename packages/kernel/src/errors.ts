import { ERROR_STATUS } from '@sme/contracts';
import type { ErrorCode, ErrorDetail, ErrorEnvelope } from '@sme/contracts';

/**
 * Base class for expected, client-facing failures. The HTTP status is derived from the
 * code (single source of truth: ERROR_STATUS in @sme/contracts), so framework code never
 * decides statuses ad hoc.
 */
export class AppError extends Error {
  readonly httpStatus: number;
  readonly details: readonly ErrorDetail[];

  constructor(
    readonly code: ErrorCode,
    message: string,
    details: readonly ErrorDetail[] = [],
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = new.target.name;
    this.httpStatus = ERROR_STATUS[code];
    this.details = details;
  }
}

export class ValidationError extends AppError {
  constructor(
    message = 'One or more fields are invalid.',
    details: readonly ErrorDetail[] = [],
    code: 'validation_failed' | 'malformed_request' = 'validation_failed',
  ) {
    super(code, message, details);
  }
}

export class UnauthenticatedError extends AppError {
  constructor(
    message = 'Authentication is required.',
    code: 'unauthenticated' | 'session_expired' = 'unauthenticated',
  ) {
    super(code, message);
  }
}

export class ForbiddenError extends AppError {
  constructor(
    message = 'You do not have permission to perform this action.',
    code: 'forbidden' | 'module_not_enabled' | 'branch_scope_violation' = 'forbidden',
    details: readonly ErrorDetail[] = [],
  ) {
    super(code, message, details);
  }
}

/** Also used for other tenants' ids, so existence is never leaked. */
export class NotFoundError extends AppError {
  constructor(message = 'The requested resource was not found.') {
    super('not_found', message);
  }
}

export class ConflictError extends AppError {
  constructor(
    message: string,
    code:
      | 'conflict'
      | 'idempotency_key_reuse'
      | 'insufficient_stock'
      | 'period_closed'
      | 'already_posted' = 'conflict',
    details: readonly ErrorDetail[] = [],
  ) {
    super(code, message, details);
  }
}

export class VersionConflictError extends AppError {
  constructor(message = 'The resource was modified by someone else. Reload and retry.') {
    super('version_conflict', message);
  }
}

export class BusinessRuleViolation extends AppError {
  constructor(message: string, details: readonly ErrorDetail[] = []) {
    super('business_rule_violation', message, details);
  }
}

export class RateLimitedError extends AppError {
  constructor(
    message = 'Too many requests. Try again later.',
    /** Sent as the Retry-After header. */
    readonly retryAfterSeconds?: number,
  ) {
    super('rate_limited', message);
  }
}

export const INTERNAL_ERROR_MESSAGE = 'An unexpected error occurred.';

/**
 * Converts anything thrown into the standard envelope. Unknown errors become a generic
 * 500: their message, stack and cause are never sent to the client.
 */
export function toErrorResponse(
  error: unknown,
  requestId: string,
): { status: number; body: ErrorEnvelope } {
  if (error instanceof AppError) {
    return {
      status: error.httpStatus,
      body: {
        error: {
          code: error.code,
          message: error.message,
          details: [...error.details],
          requestId,
        },
      },
    };
  }
  return {
    status: ERROR_STATUS.internal_error,
    body: {
      error: { code: 'internal_error', message: INTERNAL_ERROR_MESSAGE, details: [], requestId },
    },
  };
}
