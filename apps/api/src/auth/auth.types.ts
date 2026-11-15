import type { AuthenticatedSession } from '@sme/foundation';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by SessionGuard on authenticated routes. */
    auth?: AuthenticatedSession;
  }
}

export type { AuthenticatedSession };
