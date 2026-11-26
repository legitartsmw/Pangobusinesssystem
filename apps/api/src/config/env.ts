import { FieldCipher } from '@sme/kernel';
import { z } from 'zod';

/** Public development key. Never used in production (the schema refuses to). */
const DEV_FIELD_KEYS = `dev:${Buffer.alloc(32, 7).toString('base64')}`;
const fieldKeysValid = (config: string): boolean => {
  try {
    FieldCipher.fromConfig(config);
    return true;
  } catch {
    return false;
  }
};

const booleanString = z.enum(['true', 'false']).transform((value) => value === 'true');

export const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().min(1).default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
    DATABASE_URL: z
      .string()
      .min(1)
      .refine((value) => /^postgres(ql)?:\/\//.test(value), 'must be a postgres:// URL'),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(50).max(60_000).default(1000),
    OUTBOX_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(50).default(8),
    /** Browser origins allowed to call the API with cookies (comma-separated). */
    APP_ORIGINS: z
      .string()
      .default('http://localhost:5173')
      .transform((value) =>
        value
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),
      ),
    /** A session expires after this much inactivity (sliding) ... */
    SESSION_IDLE_MINUTES: z.coerce.number().int().min(1).max(10_080).default(480),
    /** ... and never lives longer than this, however active. */
    SESSION_ABSOLUTE_MINUTES: z.coerce.number().int().min(1).max(129_600).default(10_080),
    /** Defaults to true in production. Production must not run with insecure cookies. */
    COOKIE_SECURE: booleanString.optional(),
    /**
     * Keys for field-level encryption (bank details): `id:base64key[,id:base64key]`, first key
     * encrypts. Required in production; development and test use a built-in, public key.
     */
    FIELD_ENCRYPTION_KEYS: z.string().min(1).optional(),
    /** Set only behind a trusted reverse proxy so the client IP (login throttling) is real. */
    TRUST_PROXY: booleanString.default(false),
  })
  .transform((env) => ({
    ...env,
    COOKIE_SECURE: env.COOKIE_SECURE ?? env.NODE_ENV === 'production',
    FIELD_ENCRYPTION_KEYS: env.FIELD_ENCRYPTION_KEYS ?? DEV_FIELD_KEYS,
    FIELD_KEYS_ARE_DEV_DEFAULT: env.FIELD_ENCRYPTION_KEYS === undefined,
  }))
  .refine((env) => env.NODE_ENV !== 'production' || !env.FIELD_KEYS_ARE_DEV_DEFAULT, {
    path: ['FIELD_ENCRYPTION_KEYS'],
    message: 'is required in production',
  })
  .refine((env) => fieldKeysValid(env.FIELD_ENCRYPTION_KEYS), {
    path: ['FIELD_ENCRYPTION_KEYS'],
    message: 'must be id:base64(32 bytes), comma-separated',
  })
  .refine((env) => env.NODE_ENV !== 'production' || env.COOKIE_SECURE, {
    path: ['COOKIE_SECURE'],
    message: 'must be true in production',
  })
  .refine((env) => env.SESSION_IDLE_MINUTES <= env.SESSION_ABSOLUTE_MINUTES, {
    path: ['SESSION_IDLE_MINUTES'],
    message: 'must not exceed SESSION_ABSOLUTE_MINUTES',
  });

export type Env = z.infer<typeof EnvSchema>;

export interface EnvIssue {
  name: string;
  message: string;
}

/**
 * Thrown when configuration is invalid. The message names the offending variables
 * and the rule they broke, but never echoes their values (they may be secrets).
 */
export class EnvValidationError extends Error {
  constructor(readonly issues: EnvIssue[]) {
    super(
      `Invalid environment configuration:\n${issues
        .map((issue) => `  - ${issue.name}: ${issue.message}`)
        .join('\n')}`,
    );
    this.name = 'EnvValidationError';
  }
}

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = EnvSchema.safeParse(source);
  if (result.success) return result.data;
  throw new EnvValidationError(
    result.error.issues.map((issue) => ({
      name: issue.path.join('.') || '(root)',
      message: source[String(issue.path[0])] === undefined ? 'is required' : issue.message,
    })),
  );
}
