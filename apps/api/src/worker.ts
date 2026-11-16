import { SubscriberRegistry, createLogger } from '@sme/kernel';
import { EnvValidationError, loadEnv } from './config/env.js';
import type { Env } from './config/env.js';
import { DatabaseService } from './database/database.service.js';
import { checkDatabaseRoles } from './database/role-check.js';
import { OutboxRelay } from './outbox/outbox-relay.js';
import { registerSubscribers } from './outbox/subscribers.js';

// Worker process (`pnpm worker`): same codebase and database as the API, no HTTP server.
// Run one or more instances; SKIP LOCKED lets them share the outbox safely.
async function main(): Promise<void> {
  let env: Env;
  try {
    env = loadEnv();
  } catch (error) {
    if (error instanceof EnvValidationError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }

  const logger = createLogger({ level: env.LOG_LEVEL, bindings: { process: 'worker' } });
  const db = new DatabaseService(env);
  const roles = await checkDatabaseRoles(db.executor(), {
    strict: env.NODE_ENV === 'production',
    mustBeMemberOf: ['app_user', 'outbox_relay'],
  });
  for (const warning of roles.warnings) logger.warn(warning);
  if (roles.problems.length > 0) {
    for (const problem of roles.problems) logger.error(problem);
    await db.onModuleDestroy();
    process.exit(1);
  }

  const registry = new SubscriberRegistry();
  registerSubscribers(registry);

  const relay = new OutboxRelay(db, registry, logger, {
    maxAttempts: env.OUTBOX_MAX_ATTEMPTS,
    pollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS,
  });
  relay.start();
  logger.info('Outbox relay started', {
    consumers: registry.size,
    pollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS,
    maxAttempts: env.OUTBOX_MAX_ATTEMPTS,
  });

  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    logger.info('Shutting down worker', { signal });
    await relay.stop();
    await db.onModuleDestroy();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void main();
