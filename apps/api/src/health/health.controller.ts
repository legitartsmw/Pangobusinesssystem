import { Controller, Get, Inject, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import type { HealthResponse, ReadyResponse } from '@sme/contracts';
import { DATABASE } from '../database/database.service.js';
import type { DatabaseHealth } from '../database/database.service.js';
import { Public } from '../auth/public.decorator.js';

/**
 * Operational endpoints. Deliberately outside /api/v1 and unauthenticated:
 * they are consumed by load balancers and orchestrators and expose no data.
 */
@Public()
@Controller()
export class HealthController {
  constructor(@Inject(DATABASE) private readonly database: DatabaseHealth) {}

  @Get('health')
  health(): HealthResponse {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready(@Res({ passthrough: true }) reply: FastifyReply): Promise<ReadyResponse> {
    const databaseUp = await this.database.ping();
    if (!databaseUp) void reply.status(503);
    return {
      status: databaseUp ? 'ready' : 'not_ready',
      checks: { database: databaseUp ? 'up' : 'down' },
    };
  }
}
