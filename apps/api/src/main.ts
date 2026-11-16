import { createApp } from './app.js';
import { DATABASE } from './database/database.service.js';
import type { Database } from './database/database.service.js';
import { checkDatabaseRoles } from './database/role-check.js';
import { EnvValidationError, loadEnv } from './config/env.js';
import type { Env } from './config/env.js';

async function bootstrap(): Promise<void> {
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

  const app = await createApp(env);
  const roles = await checkDatabaseRoles(app.get<Database>(DATABASE).executor(), {
    strict: env.NODE_ENV === 'production',
    mustBeMemberOf: ['app_user'],
  });
  for (const warning of roles.warnings) console.warn(warning);
  if (roles.problems.length > 0) {
    console.error(roles.problems.join('\n'));
    await app.close();
    process.exit(1);
  }
  await app.listen({ port: env.PORT, host: env.HOST });
}

void bootstrap();
