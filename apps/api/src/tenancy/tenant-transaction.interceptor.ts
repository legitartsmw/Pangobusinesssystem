import { Inject, Injectable, Logger } from '@nestjs/common';
import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuditService, IdentityService, SettingsService } from '@sme/foundation';
import type { FastifyRequest } from 'fastify';
import { Observable, from, lastValueFrom } from 'rxjs';
import { ForbiddenError, getRequestContext } from '@sme/kernel';
import type { TenantContext } from '@sme/kernel';
import '../auth/auth.types.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { REQUIRE_PERMISSION } from '../authz/require-permission.decorator.js';
import { AUDIT_SERVICE } from '../audit/audit.tokens.js';
import { REQUIRES_MODULE } from '../settings/requires-module.decorator.js';
import { SETTINGS_SERVICE } from '../settings/settings.tokens.js';
import { IDENTITY_SERVICE } from '../identity/identity.tokens.js';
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
  private readonly logger = new Logger(TenantTransactionInterceptor.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(IDENTITY_SERVICE) private readonly identity: IdentityService,
    @Inject(AUDIT_SERVICE) private readonly audit: AuditService,
    @Inject(SETTINGS_SERVICE) private readonly settings: SettingsService,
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
    const permission = this.reflector.getAllAndOverride<string | undefined>(REQUIRE_PERMISSION, [
      context.getHandler(),
      context.getClass(),
    ]);
    const requiredModule = this.reflector.getAllAndOverride<string | undefined>(REQUIRES_MODULE, [
      context.getHandler(),
      context.getClass(),
    ]);
    const handler = `${context.getClass().name}.${context.getHandler().name}`;
    let denied = false;
    return from(
      this.db
        .tenantTransaction(tenant, async (tx) => {
          if (permission) {
            const held = await this.identity.permissionsOf(tx, auth.userId);
            if (!held.has(permission)) {
              denied = true;
              this.logger.warn(
                `permission denied: ${permission} user=${auth.userId} org=${tenant.organizationId} ${handler}`,
              );
              throw new ForbiddenError();
            }
          }
          if (requiredModule) await this.settings.assertModuleEnabled(tx, requiredModule);
          return lastValueFrom(next.handle(), { defaultValue: undefined });
        })
        .catch(async (error: unknown) => {
          // The denied request's own transaction rolled back, so the denial is written in a new one.
          if (denied && permission) await this.recordDenial(tenant, permission, handler);
          throw error;
        }),
    );
  }

  private async recordDenial(
    tenant: TenantContext,
    permission: string,
    handler: string,
  ): Promise<void> {
    try {
      await this.db.tenantTransaction(tenant, (tx) =>
        this.audit.record(tx, {
          entityType: 'access',
          entityId: null,
          action: 'permission_denied',
          after: { permission, handler },
        }),
      );
    } catch (error) {
      this.logger.error(`could not record permission denial: ${String(error)}`);
    }
  }
}
