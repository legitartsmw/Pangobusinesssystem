import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { PERMISSIONS } from '@sme/contracts';
import type { AccountDto, AccountRoleDto, ChartTemplateDto, RoleMappingDto } from '@sme/contracts';
import type { AuthenticatedSession } from '@sme/foundation';
import type { AccountService } from '@sme/finance';
import { CurrentAuth } from '../auth/current-auth.decorator.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { Idempotent } from '../idempotency/idempotent.decorator.js';
import { idParam } from '../identity/identity.mappers.js';
import { RequiresModule } from '../settings/requires-module.decorator.js';
import { RequiresTenant } from '../tenancy/requires-tenant.decorator.js';
import { ACCOUNT_SERVICE } from './accounting.tokens.js';

@Controller('api/v1/accounts')
@RequiresTenant()
@RequiresModule('accounting')
export class AccountsController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ACCOUNT_SERVICE) private readonly accounts: AccountService,
  ) {}

  @RequirePermission(PERMISSIONS.ACCOUNTING_VIEW)
  @Get()
  list(
    @Query() query: Record<string, unknown>,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<AccountDto[]> {
    return this.accounts.list(this.db.tenantExecutor(), auth.userId, query);
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_VIEW)
  @Get(':id')
  get(@Param('id') id: string, @CurrentAuth() auth: AuthenticatedSession): Promise<AccountDto> {
    return this.accounts.get(this.db.tenantExecutor(), auth.userId, idParam(id));
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_ACCOUNTS_MANAGE)
  @Post()
  @Idempotent({ required: false })
  create(@Body() body: unknown, @CurrentAuth() auth: AuthenticatedSession): Promise<AccountDto> {
    return this.accounts.create(this.db.tenantExecutor(), auth.userId, body);
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_ACCOUNTS_MANAGE)
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<AccountDto> {
    return this.accounts.update(this.db.tenantExecutor(), auth.userId, idParam(id), body);
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_ACCOUNTS_MANAGE)
  @Post(':id/archive')
  archive(@Param('id') id: string, @CurrentAuth() auth: AuthenticatedSession): Promise<AccountDto> {
    return this.accounts.archive(this.db.tenantExecutor(), auth.userId, idParam(id));
  }
}

@Controller('api/v1/account-roles')
@RequiresTenant()
@RequiresModule('accounting')
export class AccountRolesController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ACCOUNT_SERVICE) private readonly accounts: AccountService,
  ) {}

  @RequirePermission(PERMISSIONS.ACCOUNTING_VIEW)
  @Get()
  list(@CurrentAuth() auth: AuthenticatedSession): Promise<AccountRoleDto[]> {
    return this.accounts.roles(this.db.tenantExecutor(), auth.userId);
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_ACCOUNTS_MANAGE)
  @Put(':role')
  map(
    @Param('role') role: string,
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<RoleMappingDto> {
    return this.accounts.mapRole(this.db.tenantExecutor(), auth.userId, role, body);
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_ACCOUNTS_MANAGE)
  @Delete(':role')
  @HttpCode(204)
  async unmap(
    @Param('role') role: string,
    @Query() query: Record<string, unknown>,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<void> {
    await this.accounts.unmapRole(this.db.tenantExecutor(), auth.userId, role, query);
  }
}

@Controller('api/v1/chart-templates')
@RequiresTenant()
@RequiresModule('accounting')
export class ChartTemplatesController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ACCOUNT_SERVICE) private readonly accounts: AccountService,
  ) {}

  @RequirePermission(PERMISSIONS.ACCOUNTING_VIEW)
  @Get()
  list(@CurrentAuth() auth: AuthenticatedSession): Promise<ChartTemplateDto[]> {
    return this.accounts.templates(this.db.tenantExecutor(), auth.userId);
  }

  @RequirePermission(PERMISSIONS.ACCOUNTING_ACCOUNTS_MANAGE)
  @Post(':template/apply')
  apply(
    @Param('template') template: string,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<AccountDto[]> {
    return this.accounts.applyTemplate(this.db.tenantExecutor(), auth.userId, template);
  }
}
