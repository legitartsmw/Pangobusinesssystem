import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post } from '@nestjs/common';
import { PERMISSIONS } from '@sme/contracts';
import type { TaxCalcResult, TaxRateDto, TaxRuleDto } from '@sme/contracts';
import type { AuthenticatedSession } from '@sme/foundation';
import type { TaxService } from '@sme/finance';
import { CurrentAuth } from '../auth/current-auth.decorator.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { Idempotent } from '../idempotency/idempotent.decorator.js';
import { idParam } from '../identity/identity.mappers.js';
import { RequiresModule } from '../settings/requires-module.decorator.js';
import { RequiresTenant } from '../tenancy/requires-tenant.decorator.js';
import { TAX_SERVICE } from './accounting.tokens.js';

@Controller('api/v1/tax-rates')
@RequiresTenant()
@RequiresModule('accounting')
export class TaxRatesController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(TAX_SERVICE) private readonly tax: TaxService,
  ) {}

  @RequirePermission(PERMISSIONS.ACCOUNTING_VIEW)
  @Get()
  list(@CurrentAuth() auth: AuthenticatedSession): Promise<TaxRateDto[]> {
    return this.tax.rates(this.db.tenantExecutor(), auth.userId);
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_TAX_MANAGE)
  @Post()
  @Idempotent({ required: false })
  create(@Body() body: unknown, @CurrentAuth() auth: AuthenticatedSession): Promise<TaxRateDto> {
    return this.tax.createRate(this.db.tenantExecutor(), auth.userId, body);
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_TAX_MANAGE)
  @Patch(':id')
  rename(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<TaxRateDto> {
    return this.tax.renameRate(this.db.tenantExecutor(), auth.userId, idParam(id), body);
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_TAX_MANAGE)
  @Post(':id/archive')
  archive(@Param('id') id: string, @CurrentAuth() auth: AuthenticatedSession): Promise<TaxRateDto> {
    return this.tax.archiveRate(this.db.tenantExecutor(), auth.userId, idParam(id));
  }
}

@Controller('api/v1/tax-rules')
@RequiresTenant()
@RequiresModule('accounting')
export class TaxRulesController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(TAX_SERVICE) private readonly tax: TaxService,
  ) {}

  @RequirePermission(PERMISSIONS.ACCOUNTING_VIEW)
  @Get()
  list(@CurrentAuth() auth: AuthenticatedSession): Promise<TaxRuleDto[]> {
    return this.tax.rules(this.db.tenantExecutor(), auth.userId);
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_TAX_MANAGE)
  @Post()
  @Idempotent({ required: false })
  create(@Body() body: unknown, @CurrentAuth() auth: AuthenticatedSession): Promise<TaxRuleDto> {
    return this.tax.createRule(this.db.tenantExecutor(), auth.userId, body);
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_TAX_MANAGE)
  @Post(':id/end')
  end(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<TaxRuleDto> {
    return this.tax.endRule(this.db.tenantExecutor(), auth.userId, idParam(id), body);
  }
}

@Controller('api/v1/tax')
@RequiresTenant()
@RequiresModule('accounting')
export class TaxCalculationController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(TAX_SERVICE) private readonly tax: TaxService,
  ) {}

  /** A preview: reads rules and does arithmetic, writes nothing. */
  @RequirePermission(PERMISSIONS.ACCOUNTING_VIEW)
  @Post('calculate')
  @HttpCode(200)
  calculate(
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<TaxCalcResult> {
    return this.tax.calculate(this.db.tenantExecutor(), auth.userId, body);
  }
}
