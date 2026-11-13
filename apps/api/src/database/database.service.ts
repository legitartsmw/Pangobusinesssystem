import { Inject, Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import { Pool } from 'pg';
import type { Env } from '../config/env.js';

export const ENV = Symbol('ENV');
export const DATABASE = Symbol('DATABASE');

/** Minimal readiness view of the database, so controllers do not depend on `pg`. */
export interface DatabaseHealth {
  ping(): Promise<boolean>;
}

@Injectable()
export class DatabaseService implements DatabaseHealth, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  private readonly pool: Pool;

  constructor(@Inject(ENV) env: Env) {
    this.pool = new Pool({
      connectionString: env.DATABASE_URL,
      max: 5,
      connectionTimeoutMillis: 2000,
      query_timeout: 2000,
    });
    // An idle client error must never crash the process.
    this.pool.on('error', (error) =>
      this.logger.warn(`Idle database client error: ${error.message}`),
    );
  }

  async ping(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch (error) {
      this.logger.warn(`Database ping failed: ${(error as Error).message}`);
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
