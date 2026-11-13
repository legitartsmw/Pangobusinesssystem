import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HealthResponse, ReadyResponse } from '@sme/contracts';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';

// Local: `pnpm db:up`, then TEST_DATABASE_URL=postgres://sme:sme@localhost:5432/sme_dev
// CI provides a PostgreSQL service and sets TEST_DATABASE_URL.
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl && process.env.CI) {
  throw new Error('TEST_DATABASE_URL must be set in CI so integration tests cannot be skipped');
}

// Nothing listens on port 1, so connections are refused immediately.
const unreachableUrl = 'postgres://sme:sme@127.0.0.1:1/none';

async function get(app: NestFastifyApplication, url: string) {
  const response = await app.getHttpAdapter().getInstance().inject({ method: 'GET', url });
  return { status: response.statusCode, body: JSON.parse(response.body) as unknown };
}

describe.skipIf(!testDatabaseUrl)('API with a reachable database', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    app = await createApp(loadEnv({ NODE_ENV: 'test', DATABASE_URL: testDatabaseUrl }));
  });
  afterAll(async () => {
    await app.close();
  });

  it('GET /health returns ok', async () => {
    const { status, body } = await get(app, '/health');
    expect(status).toBe(200);
    expect(HealthResponse.parse(body)).toEqual({ status: 'ok' });
  });

  it('GET /ready returns 200 ready', async () => {
    const { status, body } = await get(app, '/ready');
    expect(status).toBe(200);
    expect(ReadyResponse.parse(body)).toEqual({ status: 'ready', checks: { database: 'up' } });
  });
});

describe('API with an unreachable database', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    app = await createApp(loadEnv({ NODE_ENV: 'test', DATABASE_URL: unreachableUrl }));
  });
  afterAll(async () => {
    await app.close();
  });

  it('GET /health still returns ok (liveness does not depend on the database)', async () => {
    const { status } = await get(app, '/health');
    expect(status).toBe(200);
  });

  it('GET /ready returns 503 not_ready', async () => {
    const { status, body } = await get(app, '/ready');
    expect(status).toBe(503);
    expect(ReadyResponse.parse(body)).toEqual({
      status: 'not_ready',
      checks: { database: 'down' },
    });
  });
});
