import { describe, expect, it } from 'vitest';
import { ERROR_CODES, ERROR_STATUS, ErrorEnvelope } from '@sme/contracts';
import {
  AppError,
  BusinessRuleViolation,
  ConflictError,
  ForbiddenError,
  INTERNAL_ERROR_MESSAGE,
  NotFoundError,
  RateLimitedError,
  UnauthenticatedError,
  ValidationError,
  VersionConflictError,
  toErrorResponse,
} from './errors.js';

describe('AppError', () => {
  it('derives the HTTP status from the code for every error code', () => {
    for (const code of ERROR_CODES) {
      const error = new AppError(code, 'm');
      expect(error.httpStatus).toBe(ERROR_STATUS[code]);
      expect(error.code).toBe(code);
    }
  });

  it('produces a valid envelope with the request id for every error code', () => {
    for (const code of ERROR_CODES) {
      const { status, body } = toErrorResponse(new AppError(code, 'm'), 'req_abc');
      expect(status).toBe(ERROR_STATUS[code]);
      expect(ErrorEnvelope.parse(body).error.requestId).toBe('req_abc');
    }
  });
});

describe('error subclasses', () => {
  it.each([
    [new ValidationError(), 'validation_failed', 400],
    [new ValidationError('x', [], 'malformed_request'), 'malformed_request', 400],
    [new UnauthenticatedError(), 'unauthenticated', 401],
    [new UnauthenticatedError('x', 'session_expired'), 'session_expired', 401],
    [new ForbiddenError(), 'forbidden', 403],
    [new ForbiddenError('x', 'module_not_enabled'), 'module_not_enabled', 403],
    [new ForbiddenError('x', 'branch_scope_violation'), 'branch_scope_violation', 403],
    [new NotFoundError(), 'not_found', 404],
    [new ConflictError('x'), 'conflict', 409],
    [new ConflictError('x', 'insufficient_stock'), 'insufficient_stock', 409],
    [new ConflictError('x', 'period_closed'), 'period_closed', 409],
    [new ConflictError('x', 'already_posted'), 'already_posted', 409],
    [new ConflictError('x', 'idempotency_key_reuse'), 'idempotency_key_reuse', 409],
    [new VersionConflictError(), 'version_conflict', 412],
    [new BusinessRuleViolation('x'), 'business_rule_violation', 422],
    [new RateLimitedError(), 'rate_limited', 429],
  ])('%o maps to %s / %i', (error, code, status) => {
    const { body, status: actual } = toErrorResponse(error, 'req_1');
    expect(body.error.code).toBe(code);
    expect(actual).toBe(status);
    expect(error).toBeInstanceOf(AppError);
    expect(error).toBeInstanceOf(Error);
  });

  it('keeps the subclass name and carries field details', () => {
    const error = new BusinessRuleViolation('Cannot archive', [
      { path: 'branchId', code: 'has_active_users', message: 'Reassign users first' },
    ]);
    expect(error.name).toBe('BusinessRuleViolation');
    expect(toErrorResponse(error, 'r').body.error.details).toEqual([
      { path: 'branchId', code: 'has_active_users', message: 'Reassign users first' },
    ]);
  });
});

describe('unknown errors', () => {
  it('become a generic 500 that leaks nothing', () => {
    const secretError = new Error('connect ECONNREFUSED postgres://admin:hunter2@db/prod');
    const { status, body } = toErrorResponse(secretError, 'req_9');
    expect(status).toBe(500);
    expect(body.error.code).toBe('internal_error');
    expect(body.error.message).toBe(INTERNAL_ERROR_MESSAGE);
    expect(JSON.stringify(body)).not.toContain('hunter2');
    expect(JSON.stringify(body)).not.toContain('ECONNREFUSED');
    expect(JSON.stringify(body)).not.toContain('stack');
  });

  it('handles non-Error throwables', () => {
    for (const thrown of ['boom', 42, null, undefined, { a: 1 }]) {
      expect(toErrorResponse(thrown, 'r').status).toBe(500);
    }
  });
});
