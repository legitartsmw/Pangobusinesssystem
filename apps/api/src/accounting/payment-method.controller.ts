import { Body, Controller, Get, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { PERMISSIONS } from '@sme/contracts';
import type { PaymentMethodDto } from '@sme/contracts';
import type { AuthenticatedSession } from '@sme/foundation';
import type { PaymentMethodService } from '@sme/finance';
import { CurrentAuth } from '../auth/current-auth.decorator.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { Idempotent } from '../idempotency/idempotent.decorator.js';
import { idParam } from '../identity/identity.mappers.js';
import { RequiresModule } from '../settings/requires-module.decorator.js';
import { RequiresTenant } from '../tenancy/requires-tenant.decorator.js';
import { PAYMENT_METHOD_SERVICE } from './accounting.tokens.js';

@Controller('api/v1/payment-methods')
@RequiresTenant()
@RequiresModule('accounting')
export class PaymentMethodsController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PAYMENT_METHOD_SERVICE) private readonly methods: PaymentMethodService,
  ) {}

  @RequirePermission(PERMISSIONS.ACCOUNTING_VIEW)
  @Get()
  list(
    @Query() query: Record<string, unknown>,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<PaymentMethodDto[]> {
    return this.methods.list(this.db.tenantExecutor(), auth.userId, query);
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_ACCOUNTS_MANAGE)
  @Post()
  @Idempotent({ required: false })
  create(
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<PaymentMethodDto> {
    return this.methods.create(this.db.tenantExecutor(), auth.userId, body);
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_ACCOUNTS_MANAGE)
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<PaymentMethodDto> {
    return this.methods.update(this.db.tenantExecutor(), auth.userId, idParam(id), body);
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_ACCOUNTS_MANAGE)
  @Post(':id/archive')
  archive(
    @Param('id') id: string,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<PaymentMethodDto> {
    return this.methods.archive(this.db.tenantExecutor(), auth.userId, idParam(id));
  }
}
