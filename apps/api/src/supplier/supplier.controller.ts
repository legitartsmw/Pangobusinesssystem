import { Body, Controller, Get, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { PERMISSIONS } from '@sme/contracts';
import type { CustomerDto, SupplierDto } from '@sme/contracts';
import type { AuthenticatedSession, CustomerService, SupplierService } from '@sme/foundation';
import { CurrentAuth } from '../auth/current-auth.decorator.js';
import { AuthenticatedOnly, RequirePermission } from '../authz/require-permission.decorator.js';
import { CUSTOMER_SERVICE } from '../customer/customer.tokens.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { idParam } from '../identity/identity.mappers.js';
import { RequiresTenant } from '../tenancy/requires-tenant.decorator.js';
import { SUPPLIER_SERVICE } from './supplier.tokens.js';
import { Idempotent } from '../idempotency/idempotent.decorator.js';

@Controller('api/v1/suppliers')
@RequiresTenant()
export class SuppliersController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(SUPPLIER_SERVICE) private readonly suppliers: SupplierService,
  ) {}

  @RequirePermission(PERMISSIONS.SUPPLIERS_VIEW)
  @Get()
  list(
    @Query() query: Record<string, unknown>,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<SupplierDto[]> {
    return this.suppliers.list(this.db.tenantExecutor(), auth.userId, query);
  }

  @RequirePermission(PERMISSIONS.SUPPLIERS_VIEW)
  @Get(':id')
  get(@Param('id') id: string, @CurrentAuth() auth: AuthenticatedSession): Promise<SupplierDto> {
    return this.suppliers.get(this.db.tenantExecutor(), auth.userId, idParam(id));
  }

  @RequirePermission(PERMISSIONS.SUPPLIERS_MANAGE)
  @Post()
  @Idempotent({ required: false })
  create(@Body() body: unknown, @CurrentAuth() auth: AuthenticatedSession): Promise<SupplierDto> {
    return this.suppliers.create(this.db.tenantExecutor(), auth.userId, body);
  }

  @RequirePermission(PERMISSIONS.SUPPLIERS_MANAGE)
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<SupplierDto> {
    return this.suppliers.update(this.db.tenantExecutor(), auth.userId, idParam(id), body);
  }

  @RequirePermission(PERMISSIONS.SUPPLIERS_MANAGE)
  @Post(':id/archive')
  archive(
    @Param('id') id: string,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<SupplierDto> {
    return this.suppliers.archive(this.db.tenantExecutor(), auth.userId, idParam(id));
  }
}

/** One party, several roles: links an existing party as a customer or a supplier. */
@Controller('api/v1/parties')
@RequiresTenant()
export class PartiesController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(SUPPLIER_SERVICE) private readonly suppliers: SupplierService,
    @Inject(CUSTOMER_SERVICE) private readonly customers: CustomerService,
  ) {}

  /** Authorised in the service by the role's own permission (`customers.manage` / `suppliers.manage`) is checked in the service. */
  @AuthenticatedOnly()
  @RequiresTenant()
  @Post(':id/roles')
  async addRole(
    @Param('id') id: string,
    @Body() body: { role?: unknown },
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<{ role: 'customer' | 'supplier'; customer?: CustomerDto; supplier?: SupplierDto }> {
    const tx = this.db.tenantExecutor();
    const partyId = idParam(id);
    if (body?.role === 'supplier') {
      return {
        role: 'supplier',
        supplier: await this.suppliers.linkParty(tx, auth.userId, partyId, body),
      };
    }
    // Anything else goes to the customer service, whose schema rejects unknown roles.
    return {
      role: 'customer',
      customer: await this.customers.linkParty(tx, auth.userId, partyId, body),
    };
  }
}
