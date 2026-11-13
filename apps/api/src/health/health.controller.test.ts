import { describe, expect, it, vi } from 'vitest';
import type { FastifyReply } from 'fastify';
import { HealthController } from './health.controller.js';

const reply = () => {
  const status = vi.fn();
  return { reply: { status } as unknown as FastifyReply, status };
};

describe('HealthController', () => {
  it('reports liveness without touching the database', () => {
    const ping = vi.fn();
    const controller = new HealthController({ ping });
    expect(controller.health()).toEqual({ status: 'ok' });
    expect(ping).not.toHaveBeenCalled();
  });

  it('reports ready when the database answers', async () => {
    const { reply: r, status } = reply();
    const controller = new HealthController({ ping: async () => true });
    await expect(controller.ready(r)).resolves.toEqual({
      status: 'ready',
      checks: { database: 'up' },
    });
    expect(status).not.toHaveBeenCalled();
  });

  it('reports not_ready with 503 when the database is down', async () => {
    const { reply: r, status } = reply();
    const controller = new HealthController({ ping: async () => false });
    await expect(controller.ready(r)).resolves.toEqual({
      status: 'not_ready',
      checks: { database: 'down' },
    });
    expect(status).toHaveBeenCalledWith(503);
  });
});
