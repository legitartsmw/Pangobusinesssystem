import { createApp } from './app.js';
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
  await app.listen({ port: env.PORT, host: env.HOST });
}

void bootstrap();
