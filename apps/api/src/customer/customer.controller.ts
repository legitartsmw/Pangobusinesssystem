import { Body, Controller, Get, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { PERMISSIONS } from '@sme/contracts';
import type { CustomerDto } from '@sme/contracts';
import type { AuthenticatedSession, CustomerService } from '@sme/foundation';
import { CurrentAuth } from '../auth/current-auth.decorator.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { idParam } from '../identity/identity.mappers.js';
import { RequiresTenant } from '../tenancy/requires-tenant.decorator.js';
import { CUSTOMER_SERVICE } from './customer.tokens.js';
import { Idempotent } from '../idempotency/idempotent.decorator.js';

@Controller('api/v1/customers')
@RequiresTenant()
export class CustomersController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CUSTOMER_SERVICE) private readonly customers: CustomerService,
  ) {}

  /** `?q=` searches name, email, tax id and phone digits; `status`, `tag`, `limit`, `after` filter and page. */
  @RequirePermission(PERMISSIONS.CUSTOMERS_VIEW)
  @Get()
  list(
    @Query() query: Record<string, unknown>,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<CustomerDto[]> {
    return this.customers.list(this.db.tenantExecutor(), auth.userId, query);
  }

  @RequirePermission(PERMISSIONS.CUSTOMERS_VIEW)
  @Get(':id')
  get(@Param('id') id: string, @CurrentAuth() auth: AuthenticatedSession): Promise<CustomerDto> {
    return this.customers.get(this.db.tenantExecutor(), auth.userId, idParam(id));
  }

  @RequirePermission(PERMISSIONS.CUSTOMERS_MANAGE)
  @Post()
  @Idempotent({ required: false })
  create(@Body() body: unknown, @CurrentAuth() auth: AuthenticatedSession): Promise<CustomerDto> {
    return this.customers.create(this.db.tenantExecutor(), auth.userId, body);
  }

  @RequirePermission(PERMISSIONS.CUSTOMERS_MANAGE)
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<CustomerDto> {
    return this.customers.update(this.db.tenantExecutor(), auth.userId, idParam(id), body);
  }

  @RequirePermission(PERMISSIONS.CUSTOMERS_MANAGE)
  @Post(':id/archive')
  archive(
    @Param('id') id: string,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<CustomerDto> {
    return this.customers.archive(this.db.tenantExecutor(), auth.userId, idParam(id));
  }
}
