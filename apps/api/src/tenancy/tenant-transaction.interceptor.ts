import { Inject, Injectable } from '@nestjs/common';
import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { Observable, from, lastValueFrom } from 'rxjs';
import { ForbiddenError, getRequestContext } from '@sme/kernel';
import type { TenantContext } from '@sme/kernel';
import '../auth/auth.types.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { REQUIRES_TENANT, TENANTLESS } from './requires-tenant.decorator.js';

/**
 * Wraps every authenticated request that has an active organisation in ONE tenant transaction
 * (ADR-0003, ADR-0004): the organisation and user come from the server-side session, never from
 * the request. Everything the handler does, including idempotency keys and outbox events,
 * commits or rolls back together, under row-level security for that organisation.
 *
 * Runs after the session guard (guards precede interceptors) and before the route's own
 * interceptors, which therefore join this transaction.
 */
@Injectable()
export class TenantTransactionInterceptor implements NestInterceptor {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const auth = context.switchToHttp().getRequest<FastifyRequest>().auth;
    const required = this.reflector.getAllAndOverride<boolean | undefined>(REQUIRES_TENANT, [
      context.getHandler(),
      context.getClass(),
    ]);

    const tenantless = this.reflector.getAllAndOverride<boolean | undefined>(TENANTLESS, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (tenantless) return next.handle();

    // Public routes have no session; tenant-less routes (login, logout, /me ...) need no tenant.
    if (!auth?.activeOrganizationId) {
      if (required && auth) {
        throw new ForbiddenError('Select an organization before using this endpoint.');
      }
      return next.handle();
    }

    const tenant: TenantContext = {
      organizationId: auth.activeOrganizationId,
      userId: auth.userId,
      requestId: getRequestContext()?.requestId ?? null,
    };
    return from(
      this.db.tenantTransaction(tenant, () =>
        lastValueFrom(next.handle(), { defaultValue: undefined }),
      ),
    );
  }
}
