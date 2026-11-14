import { SetMetadata, UseInterceptors, applyDecorators } from '@nestjs/common';
import { IdempotencyInterceptor } from './idempotency.interceptor.js';
import { IDEMPOTENT_METADATA } from './idempotency.tokens.js';
import type { IdempotentOptions } from './idempotency.tokens.js';

/**
 * Makes a mutating endpoint safe to retry (ADR-0004, guard 1): the same Idempotency-Key with the
 * same request executes once and replays the stored response afterwards.
 */
export const Idempotent = (options: IdempotentOptions = {}): MethodDecorator =>
  applyDecorators(
    SetMetadata(IDEMPOTENT_METADATA, { required: options.required ?? true }),
    UseInterceptors(IdempotencyInterceptor),
  ) as MethodDecorator;
