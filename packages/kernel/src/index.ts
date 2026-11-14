// Platform kernel: framework-free primitives shared by every module (ADR-0001, ADR-0006).
// Outbox primitives arrive in P1-LN12; tenant context in P1-LN04.
export * from './clock.js';
export * from './errors.js';
export * from './ids.js';
export * from './logger.js';
export * from './money.js';
export * from './request-context.js';
export * from './result.js';
export * from './validation.js';
