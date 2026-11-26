import { describe, expect, it } from 'vitest';
import { EnvValidationError, loadEnv } from './env.js';

const valid = { DATABASE_URL: 'postgres://user:s3cret@localhost:5432/db' };

describe('loadEnv', () => {
  it('applies defaults when only required variables are present', () => {
    const env = loadEnv(valid);
    expect(env).toMatchObject({
      NODE_ENV: 'development',
      HOST: '0.0.0.0',
      PORT: 3000,
      LOG_LEVEL: 'info',
      DATABASE_URL: valid.DATABASE_URL,
    });
  });

  it('applies defaults for pool and outbox settings and validates their ranges', () => {
    const env = loadEnv(valid);
    expect(env).toMatchObject({
      DATABASE_POOL_MAX: 10,
      OUTBOX_POLL_INTERVAL_MS: 1000,
      OUTBOX_MAX_ATTEMPTS: 8,
    });
    expect(() => loadEnv({ ...valid, DATABASE_POOL_MAX: '0' })).toThrowError(/DATABASE_POOL_MAX/);
    expect(() => loadEnv({ ...valid, OUTBOX_MAX_ATTEMPTS: '0' })).toThrowError(
      /OUTBOX_MAX_ATTEMPTS/,
    );
  });

  it('coerces PORT from a string', () => {
    expect(loadEnv({ ...valid, PORT: '8080' }).PORT).toBe(8080);
  });

  it('fails when DATABASE_URL is missing and names the variable', () => {
    expect(() => loadEnv({})).toThrowError(EnvValidationError);
    expect(() => loadEnv({})).toThrowError(/DATABASE_URL: is required/);
  });

  it('rejects an out-of-range PORT', () => {
    expect(() => loadEnv({ ...valid, PORT: '70000' })).toThrowError(/PORT/);
  });

  it('rejects an unknown NODE_ENV', () => {
    expect(() => loadEnv({ ...valid, NODE_ENV: 'staging' })).toThrowError(/NODE_ENV/);
  });

  it('rejects a non-postgres DATABASE_URL without echoing its value', () => {
    const secret = 'mysql://admin:topsecret@host/db';
    try {
      loadEnv({ DATABASE_URL: secret });
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      expect((error as Error).message).toMatch(/DATABASE_URL/);
      expect((error as Error).message).not.toContain('topsecret');
    }
  });

  describe('field encryption keys', () => {
    const base = { DATABASE_URL: 'postgres://x/y' };
    const key = `k1:${Buffer.alloc(32, 3).toString('base64')}`;
    it('uses the public development key outside production', () => {
      expect(loadEnv(base).FIELD_ENCRYPTION_KEYS).toMatch(/^dev:/);
    });
    it('are required in production and must be valid', () => {
      expect(() => loadEnv({ ...base, NODE_ENV: 'production' })).toThrow(/FIELD_ENCRYPTION_KEYS/);
      expect(() => loadEnv({ ...base, FIELD_ENCRYPTION_KEYS: 'k1:c2hvcnQ=' })).toThrow(
        /FIELD_ENCRYPTION_KEYS/,
      );
      expect(
        loadEnv({ ...base, NODE_ENV: 'production', FIELD_ENCRYPTION_KEYS: key })
          .FIELD_ENCRYPTION_KEYS,
      ).toBe(key);
    });
    it('never echo key material in the error', () => {
      try {
        loadEnv({ ...base, FIELD_ENCRYPTION_KEYS: 'k1:bm90LWEta2V5' });
        expect.unreachable();
      } catch (error) {
        expect((error as Error).message).not.toContain('bm90LWEta2V5');
      }
    });
  });
});
