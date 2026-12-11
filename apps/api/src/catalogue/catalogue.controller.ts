import { Body, Controller, Get, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { PERMISSIONS } from '@sme/contracts';
import type { CategoryNode, ProductDto, UnitConversionDto, UnitDto } from '@sme/contracts';
import type { AuthenticatedSession, CatalogueService, UnitService } from '@sme/foundation';
import { CurrentAuth } from '../auth/current-auth.decorator.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { idParam } from '../identity/identity.mappers.js';
import { RequiresTenant } from '../tenancy/requires-tenant.decorator.js';
import { CATALOGUE_SERVICE, UNIT_SERVICE } from './catalogue.tokens.js';
import { Idempotent } from '../idempotency/idempotent.decorator.js';

@Controller('api/v1/products')
@RequiresTenant()
export class ProductsController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CATALOGUE_SERVICE) private readonly catalogue: CatalogueService,
  ) {}

  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @Get()
  list(
    @Query() query: Record<string, unknown>,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<ProductDto[]> {
    return this.catalogue.list(this.db.tenantExecutor(), auth.userId, query);
  }

  /** Declared before `:id` so "lookup" is never read as an id. */
  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @Get('lookup')
  lookup(
    @Query() query: Record<string, unknown>,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<ProductDto> {
    return this.catalogue.lookup(this.db.tenantExecutor(), auth.userId, query);
  }

  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @Get(':id')
  get(@Param('id') id: string, @CurrentAuth() auth: AuthenticatedSession): Promise<ProductDto> {
    return this.catalogue.get(this.db.tenantExecutor(), auth.userId, idParam(id));
  }

  @RequirePermission(PERMISSIONS.PRODUCTS_MANAGE)
  @Post()
  @Idempotent({ required: false })
  create(@Body() body: unknown, @CurrentAuth() auth: AuthenticatedSession): Promise<ProductDto> {
    return this.catalogue.create(this.db.tenantExecutor(), auth.userId, body);
  }

  @RequirePermission(PERMISSIONS.PRODUCTS_MANAGE)
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<ProductDto> {
    return this.catalogue.update(this.db.tenantExecutor(), auth.userId, idParam(id), body);
  }

  @RequirePermission(PERMISSIONS.PRODUCTS_MANAGE)
  @Post(':id/archive')
  archive(@Param('id') id: string, @CurrentAuth() auth: AuthenticatedSession): Promise<ProductDto> {
    return this.catalogue.archive(this.db.tenantExecutor(), auth.userId, idParam(id));
  }
}

@Controller('api/v1/categories')
@RequiresTenant()
export class CategoriesController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CATALOGUE_SERVICE) private readonly catalogue: CatalogueService,
  ) {}

  /** The whole tree, nested. */
  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @Get()
  tree(@CurrentAuth() auth: AuthenticatedSession): Promise<CategoryNode[]> {
    return this.catalogue.categoryTree(this.db.tenantExecutor(), auth.userId);
  }

  @RequirePermission(PERMISSIONS.PRODUCTS_MANAGE)
  @Post()
  @Idempotent({ required: false })
  create(@Body() body: unknown, @CurrentAuth() auth: AuthenticatedSession): Promise<CategoryNode> {
    return this.catalogue.createCategory(this.db.tenantExecutor(), auth.userId, body);
  }

  @RequirePermission(PERMISSIONS.PRODUCTS_MANAGE)
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<CategoryNode> {
    return this.catalogue.updateCategory(this.db.tenantExecutor(), auth.userId, idParam(id), body);
  }
}

@Controller('api/v1/units')
@RequiresTenant()
export class UnitsController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(UNIT_SERVICE) private readonly units: UnitService,
  ) {}

  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @Get()
  list(@CurrentAuth() auth: AuthenticatedSession): Promise<UnitDto[]> {
    return this.units.list(this.db.tenantExecutor(), auth.userId);
  }

  @RequirePermission(PERMISSIONS.PRODUCTS_MANAGE)
  @Post()
  @Idempotent({ required: false })
  create(@Body() body: unknown, @CurrentAuth() auth: AuthenticatedSession): Promise<UnitDto> {
    return this.units.create(this.db.tenantExecutor(), auth.userId, body);
  }

  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @Get('conversions')
  conversions(@CurrentAuth() auth: AuthenticatedSession): Promise<UnitConversionDto[]> {
    return this.units.conversions(this.db.tenantExecutor(), auth.userId);
  }

  @RequirePermission(PERMISSIONS.PRODUCTS_MANAGE)
  @Post('conversions')
  addConversion(
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<UnitConversionDto> {
    return this.units.addConversion(this.db.tenantExecutor(), auth.userId, body);
  }

  /** `?from=<unitId>&to=<unitId>&quantity=2.5` with exact decimal arithmetic. */
  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @Get('convert')
  convert(
    @Query() query: Record<string, unknown>,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<{ quantity: string }> {
    return this.units.convert(this.db.tenantExecutor(), auth.userId, query);
  }
}
