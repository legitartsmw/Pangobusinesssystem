import { Body, Controller, Get, Inject, Param, Post, Query } from '@nestjs/common';
import { PERMISSIONS } from '@sme/contracts';
import type { FiscalPeriodDto, FiscalYearDto } from '@sme/contracts';
import type { AuthenticatedSession } from '@sme/foundation';
import type { PeriodService } from '@sme/finance';
import { CurrentAuth } from '../auth/current-auth.decorator.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { Idempotent } from '../idempotency/idempotent.decorator.js';
import { idParam } from '../identity/identity.mappers.js';
import { RequiresModule } from '../settings/requires-module.decorator.js';
import { RequiresTenant } from '../tenancy/requires-tenant.decorator.js';
import { PERIOD_SERVICE } from './accounting.tokens.js';

@Controller('api/v1/fiscal-years')
@RequiresTenant()
@RequiresModule('accounting')
export class FiscalYearsController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PERIOD_SERVICE) private readonly periods: PeriodService,
  ) {}

  @RequirePermission(PERMISSIONS.ACCOUNTING_VIEW)
  @Get()
  list(@CurrentAuth() auth: AuthenticatedSession): Promise<FiscalYearDto[]> {
    return this.periods.years(this.db.tenantExecutor(), auth.userId);
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_PERIODS_MANAGE)
  @Post()
  @Idempotent({ required: false })
  create(@Body() body: unknown, @CurrentAuth() auth: AuthenticatedSession): Promise<FiscalYearDto> {
    return this.periods.createYear(this.db.tenantExecutor(), auth.userId, body);
  }
}

@Controller('api/v1/fiscal-periods')
@RequiresTenant()
@RequiresModule('accounting')
export class FiscalPeriodsController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PERIOD_SERVICE) private readonly periods: PeriodService,
  ) {}

  @RequirePermission(PERMISSIONS.ACCOUNTING_VIEW)
  @Get()
  list(
    @Query() query: Record<string, unknown>,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<FiscalPeriodDto[]> {
    return this.periods.periods(this.db.tenantExecutor(), auth.userId, query);
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_PERIODS_MANAGE)
  @Post(':id/close')
  close(
    @Param('id') id: string,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<FiscalPeriodDto> {
    return this.periods.close(this.db.tenantExecutor(), auth.userId, idParam(id));
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_PERIODS_MANAGE)
  @Post(':id/lock')
  lock(
    @Param('id') id: string,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<FiscalPeriodDto> {
    return this.periods.lock(this.db.tenantExecutor(), auth.userId, idParam(id));
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_PERIODS_REOPEN)
  @Post(':id/reopen')
  reopen(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<FiscalPeriodDto> {
    return this.periods.reopen(this.db.tenantExecutor(), auth.userId, idParam(id), body);
  }
}
