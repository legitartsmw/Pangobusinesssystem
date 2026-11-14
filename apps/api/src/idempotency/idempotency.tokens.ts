import type { FastifyRequest } from 'fastify';

/** Nil UUID: the scope used while requests carry no tenant (before P1-LN04 authentication). */
export const PUBLIC_IDEMPOTENCY_SCOPE = '00000000-0000-0000-0000-000000000000';

/**
 * Resolves the tenant a request's idempotency keys belong to, so two organisations can never
 * collide or replay each other's responses. P1-LN04 replaces the default with the authenticated
 * organisation.
 */
export type IdempotencyScopeResolver = (request: FastifyRequest) => string;

export const IDEMPOTENCY_STORE = Symbol('IDEMPOTENCY_STORE');
export const IDEMPOTENCY_SCOPE = Symbol('IDEMPOTENCY_SCOPE');
/** How long a duplicate waits for the in-flight original before answering 409. */
export const IDEMPOTENCY_LOCK_WAIT_MS = Symbol('IDEMPOTENCY_LOCK_WAIT_MS');
export const DEFAULT_LOCK_WAIT_MS = 10_000;

export const IDEMPOTENT_METADATA = 'sme:idempotent';
/** Nest's own metadata key for @HttpCode(). */
export const HTTP_CODE_METADATA = '__httpCode__';

export interface IdempotentOptions {
  /** Reject requests without an Idempotency-Key header (default true). */
  required?: boolean;
}
