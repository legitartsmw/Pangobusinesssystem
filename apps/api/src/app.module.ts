import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import type { Env } from './config/env.js';
import { DATABASE, DatabaseService, ENV } from './database/database.service.js';
import { HealthController } from './health/health.controller.js';

@Module({})
export class AppModule {
  static register(env: Env): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController],
      providers: [
        { provide: ENV, useValue: env },
        { provide: DATABASE, useClass: DatabaseService },
      ],
    };
  }
}
