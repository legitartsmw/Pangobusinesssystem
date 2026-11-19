import { Body, Controller, Get, Inject, Param, Patch, Post, Put } from '@nestjs/common';
import { PERMISSIONS } from '@sme/contracts';
import type { BranchDto } from '@sme/contracts';
import type { AuthenticatedSession, BranchRecord, BranchService } from '@sme/foundation';
import { CurrentAuth } from '../auth/current-auth.decorator.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { idParam } from '../identity/identity.mappers.js';
import { Idempotent } from '../idempotency/idempotent.decorator.js';
import { RequiresTenant } from '../tenancy/requires-tenant.decorator.js';
import { BRANCH_SERVICE } from './branch.tokens.js';

const toDto = (b: BranchRecord): BranchDto => ({
  id: b.id,
  code: b.code,
  name: b.name,
  address: b.address,
  isHeadOffice: b.isHeadOffice,
  status: b.status,
});

@Controller('api/v1/branches')
@RequiresTenant()
export class BranchesController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(BRANCH_SERVICE) private readonly branches: BranchService,
  ) {}

  @RequirePermission(PERMISSIONS.BRANCHES_VIEW)
  @Get()
  async list(@CurrentAuth() auth: AuthenticatedSession): Promise<BranchDto[]> {
    return (await this.branches.list(this.db.tenantExecutor(), auth.userId)).map(toDto);
  }

  @RequirePermission(PERMISSIONS.BRANCHES_VIEW)
  @Get(':id')
  async get(
    @Param('id') id: string,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<BranchDto> {
    return toDto(await this.branches.get(this.db.tenantExecutor(), auth.userId, idParam(id)));
  }

  @RequirePermission(PERMISSIONS.BRANCHES_MANAGE)
  @Post()
  @Idempotent({ required: false })
  async create(
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<BranchDto> {
    return toDto(await this.branches.create(this.db.tenantExecutor(), auth.userId, body));
  }

  @RequirePermission(PERMISSIONS.BRANCHES_MANAGE)
  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<BranchDto> {
    return toDto(
      await this.branches.update(this.db.tenantExecutor(), auth.userId, idParam(id), body),
    );
  }

  @RequirePermission(PERMISSIONS.BRANCHES_MANAGE)
  @Post(':id/archive')
  async archive(
    @Param('id') id: string,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<BranchDto> {
    return toDto(await this.branches.archive(this.db.tenantExecutor(), auth.userId, idParam(id)));
  }
}

/** Which branches a user (membership) works in. */
@Controller('api/v1/users')
@RequiresTenant()
export class MemberBranchesController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(BRANCH_SERVICE) private readonly branches: BranchService,
  ) {}

  @RequirePermission(PERMISSIONS.USERS_VIEW)
  @Get(':id/branches')
  async get(@Param('id') id: string): Promise<{ branchIds: string[] }> {
    const branchIds = await this.branches.branchesOfMembership(
      this.db.tenantExecutor(),
      idParam(id),
    );
    return { branchIds };
  }

  @RequirePermission(PERMISSIONS.USERS_ASSIGN_ROLES)
  @Put(':id/branches')
  async set(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<{ branchIds: string[] }> {
    const branchIds = await this.branches.setMemberBranches(
      this.db.tenantExecutor(),
      auth.userId,
      idParam(id),
      body,
    );
    return { branchIds };
  }
}
