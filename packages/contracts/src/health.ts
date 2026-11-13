import { z } from 'zod';

/** GET /health — liveness. Does not touch dependencies. */
export const HealthResponse = z.object({ status: z.literal('ok') });
export type HealthResponse = z.infer<typeof HealthResponse>;

/** GET /ready — readiness. 200 when all dependencies are up, 503 otherwise. */
export const ReadyResponse = z.object({
  status: z.enum(['ready', 'not_ready']),
  checks: z.object({ database: z.enum(['up', 'down']) }),
});
export type ReadyResponse = z.infer<typeof ReadyResponse>;
