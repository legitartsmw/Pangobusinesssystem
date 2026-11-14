import { Module } from '@nestjs/common';
import type { DynamicModule, Type } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import type { Logger } from '@sme/kernel';
import type { Env } from './config/env.js';
import { DATABASE, DatabaseService, ENV } from './database/database.service.js';
import { HealthController } from './health/health.controller.js';
import { AllExceptionsFilter } from './http/all-exceptions.filter.js';
import { LOGGER } from './logging/logger.token.js';

export interface AppModuleOptions {
  logger: Logger;
  /** @internal Test seam: extra controllers mounted next to the real ones. */
  extraControllers?: Type<unknown>[];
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
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
      ],
    };
  }
}
