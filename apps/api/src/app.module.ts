import { Module } from '@nestjs/common';
import type { DynamicModule, Type } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { IdempotencyStore, OutboxWriter } from '@sme/kernel';
import type { Logger } from '@sme/kernel';
import type { Env } from './config/env.js';
import { DATABASE, DatabaseService, ENV } from './database/database.service.js';
import { IdempotencyInterceptor } from './idempotency/idempotency.interceptor.js';
import {
  DEFAULT_LOCK_WAIT_MS,
  IDEMPOTENCY_LOCK_WAIT_MS,
  IDEMPOTENCY_SCOPE,
  IDEMPOTENCY_STORE,
  PUBLIC_IDEMPOTENCY_SCOPE,
} from './idempotency/idempotency.tokens.js';
import type { IdempotencyScopeResolver } from './idempotency/idempotency.tokens.js';
import { OUTBOX_WRITER } from './outbox/outbox.tokens.js';
import { HealthController } from './health/health.controller.js';
import { AllExceptionsFilter } from './http/all-exceptions.filter.js';
import { LOGGER } from './logging/logger.token.js';

export interface AppModuleOptions {
  logger: Logger;
  /** @internal Test seam: extra controllers mounted next to the real ones. */
  extraControllers?: Type<unknown>[];
  /** @internal Test seam / P1-LN04 hook: tenant that owns a request's idempotency keys. */
  idempotencyScope?: IdempotencyScopeResolver;
  /** @internal Test seam: how long a duplicate waits for the in-flight original. */
  idempotencyLockWaitMs?: number;
}

@Module({})
export class AppModule {
  static register(env: Env, options: AppModuleOptions): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, ...(options.extraControllers ?? [])],
      providers: [
        { provide: ENV, useValue: env },
        { provide: LOGGER, useValue: options.logger },
        { provide: DATABASE, useClass: DatabaseService },
        { provide: OUTBOX_WRITER, useValue: new OutboxWriter() },
        { provide: IDEMPOTENCY_STORE, useValue: new IdempotencyStore() },
        {
          provide: IDEMPOTENCY_SCOPE,
          useValue: options.idempotencyScope ?? (() => PUBLIC_IDEMPOTENCY_SCOPE),
        },
        {
          provide: IDEMPOTENCY_LOCK_WAIT_MS,
          useValue: options.idempotencyLockWaitMs ?? DEFAULT_LOCK_WAIT_MS,
        },
        IdempotencyInterceptor,
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
      ],
    };
  }
}
