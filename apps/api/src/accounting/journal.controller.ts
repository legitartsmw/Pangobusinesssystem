import { Body, Controller, Get, Inject, Param, Post, Query } from '@nestjs/common';
import { PERMISSIONS } from '@sme/contracts';
import type { JournalEntryDto, TrialBalanceDto } from '@sme/contracts';
import type { AuthenticatedSession } from '@sme/foundation';
import type { JournalService } from '@sme/finance';
import { CurrentAuth } from '../auth/current-auth.decorator.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { Idempotent } from '../idempotency/idempotent.decorator.js';
import { idParam } from '../identity/identity.mappers.js';
import { RequiresModule } from '../settings/requires-module.decorator.js';
import { RequiresTenant } from '../tenancy/requires-tenant.decorator.js';
import { JOURNAL_SERVICE } from './accounting.tokens.js';

@Controller('api/v1/journal-entries')
@RequiresTenant()
@RequiresModule('accounting')
export class JournalEntriesController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(JOURNAL_SERVICE) private readonly journal: JournalService,
  ) {}

  @RequirePermission(PERMISSIONS.ACCOUNTING_VIEW)
  @Get()
  list(
    @Query() query: Record<string, unknown>,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<JournalEntryDto[]> {
    return this.journal.list(this.db.tenantExecutor(), auth.userId, query);
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_VIEW)
  @Get(':id')
  get(
    @Param('id') id: string,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<JournalEntryDto> {
    return this.journal.get(this.db.tenantExecutor(), auth.userId, idParam(id));
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_POST)
  @Post()
  @Idempotent({ required: false })
  post(@Body() body: unknown, @CurrentAuth() auth: AuthenticatedSession): Promise<JournalEntryDto> {
    return this.journal.postManual(this.db.tenantExecutor(), auth.userId, body);
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_POST)
  @Post(':id/reverse')
  reverse(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<JournalEntryDto> {
    return this.journal.reverse(this.db.tenantExecutor(), auth.userId, idParam(id), body);
  }
}

@Controller('api/v1/trial-balance')
@RequiresTenant()
@RequiresModule('accounting')
export class TrialBalanceController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(JOURNAL_SERVICE) private readonly journal: JournalService,
  ) {}

  @RequirePermission(PERMISSIONS.ACCOUNTING_VIEW)
  @Get()
  get(
    @Query() query: Record<string, unknown>,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<TrialBalanceDto> {
    return this.journal.trialBalance(this.db.tenantExecutor(), auth.userId, query);
  }
}
