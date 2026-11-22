import { Controller, Get, Inject, Query } from '@nestjs/common';
import { PERMISSIONS } from '@sme/contracts';
import type { AuditEventDto } from '@sme/contracts';
import type { AuditQueryService, AuthenticatedSession } from '@sme/foundation';
import { CurrentAuth } from '../auth/current-auth.decorator.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { RequiresTenant } from '../tenancy/requires-tenant.decorator.js';
import { AUDIT_QUERY_SERVICE } from './audit.tokens.js';

@Controller('api/v1/audit-events')
@RequiresTenant()
export class AuditController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AUDIT_QUERY_SERVICE) private readonly audit: AuditQueryService,
  ) {}

  /** Newest first; `after` is the id of the last row of the previous page. */
  @RequirePermission(PERMISSIONS.AUDIT_READ)
  @Get()
  async list(
    @Query() query: Record<string, unknown>,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<AuditEventDto[]> {
    return this.audit.list(this.db.tenantExecutor(), auth.userId, query);
  }
}
