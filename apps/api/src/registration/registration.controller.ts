import { Body, Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { RegistrationReceived } from '@sme/contracts';
import { RateLimitedError } from '@sme/kernel';
import type { RegistrationService } from '@sme/foundation';
import { Public } from '../auth/public.decorator.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { Idempotent } from '../idempotency/idempotent.decorator.js';

export const REGISTRATION_SERVICE = Symbol('REGISTRATION_SERVICE');
export const REGISTRATION_LIMIT = Symbol('REGISTRATION_LIMIT');

export interface RegistrationLimit {
  perWindow: number;
  windowMs: number;
}

/**
 * Public onboarding. Rate limited per client address with an in-process window: adequate for a
 * single instance; a shared limiter (and bot protection) comes with the multi-instance deployment.
 */
@Controller('api/v1/public/organizations')
export class RegistrationController {
  private readonly attempts = new Map<string, number[]>();

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(REGISTRATION_SERVICE) private readonly registration: RegistrationService,
    @Inject(REGISTRATION_LIMIT) private readonly limit: RegistrationLimit,
  ) {}

  private throttle(ip: string): void {
    const now = Date.now();
    const recent = (this.attempts.get(ip) ?? []).filter((at) => now - at < this.limit.windowMs);
    if (recent.length >= this.limit.perWindow) {
      const retry = Math.ceil((recent[0]! + this.limit.windowMs - now) / 1000);
      throw new RateLimitedError('Too many registrations. Try again later.', retry);
    }
    recent.push(now);
    this.attempts.set(ip, recent);
  }

  @Public()
  @Post()
  @Idempotent()
  @HttpCode(202)
  async register(
    @Body() body: unknown,
    @Req() request: FastifyRequest,
  ): Promise<RegistrationReceived> {
    this.throttle(request.ip ?? 'unknown');
    const tx = this.db.tenantExecutor();
    await this.registration.register(tx, body, (id, fn) => this.db.withOrganization(id, fn));
    return { status: 'registration_received' };
  }
}
