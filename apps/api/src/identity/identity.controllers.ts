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
} from '@nestjs/common';
import type {
  CreatedInvitationDto,
  InvitationDto,
  MemberDto,
  PermissionDto,
  RoleDto,
} from '@sme/contracts';
import { AcceptInvitationExistingUser, AcceptInvitationNewUser, PERMISSIONS } from '@sme/contracts';
import type { EffectivePermission } from '@sme/contracts';
import { NotFoundError } from '@sme/kernel';
import { hashToken, invitationOrganization } from '@sme/foundation';
import type { AuthenticatedSession, IdentityService } from '@sme/foundation';
import { AuthenticatedOnly, RequirePermission } from '../authz/require-permission.decorator.js';
import { CurrentAuth } from '../auth/current-auth.decorator.js';
import { Public } from '../auth/public.decorator.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { ZodValidationPipe } from '../http/zod-validation.pipe.js';
import { Idempotent } from '../idempotency/idempotent.decorator.js';
import { RequiresTenant, Tenantless } from '../tenancy/requires-tenant.decorator.js';
import { IDENTITY_SERVICE } from './identity.tokens.js';
import { idParam, toInvitationDto, toMemberDto, toRoleDto } from './identity.mappers.js';

abstract class IdentityControllerBase {
  constructor(
    @Inject(DATABASE) protected readonly db: Database,
    @Inject(IDENTITY_SERVICE) protected readonly identity: IdentityService,
  ) {}
}

/** Users are memberships of the current organisation; `id` is the membership id. */
@Controller('api/v1/users')
@RequiresTenant()
export class UsersController extends IdentityControllerBase {
  @RequirePermission(PERMISSIONS.USERS_VIEW)
  @Get()
  async list(@CurrentAuth() auth: AuthenticatedSession): Promise<MemberDto[]> {
    const tx = this.db.tenantExecutor();
    return (await this.identity.listMembers(tx, auth.userId)).map(toMemberDto);
  }

  /** Returns the one-time token: e-mail delivery is a later node, so the inviter shares it. */
  @RequirePermission(PERMISSIONS.USERS_INVITE)
  @Post()
  @Idempotent({ required: false })
  async invite(
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<CreatedInvitationDto> {
    const tx = this.db.tenantExecutor();
    const { invitation, token } = await this.identity.invite(tx, auth.userId, body);
    return { ...toInvitationDto(invitation), token };
  }

  @RequirePermission(PERMISSIONS.USERS_UPDATE)
  @Patch(':id')
  async setStatus(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<MemberDto> {
    const tx = this.db.tenantExecutor();
    return toMemberDto(await this.identity.setMemberStatus(tx, auth.userId, idParam(id), body));
  }

  @RequirePermission(PERMISSIONS.USERS_ASSIGN_ROLES)
  @Put(':id/roles')
  async setRoles(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<MemberDto> {
    const tx = this.db.tenantExecutor();
    return toMemberDto(await this.identity.setMemberRoles(tx, auth.userId, idParam(id), body));
  }
}

@Controller('api/v1/roles')
@RequiresTenant()
export class RolesController extends IdentityControllerBase {
  @RequirePermission(PERMISSIONS.ROLES_VIEW)
  @Get()
  async list(@CurrentAuth() auth: AuthenticatedSession): Promise<RoleDto[]> {
    const tx = this.db.tenantExecutor();
    return (await this.identity.listRoles(tx, auth.userId)).map(toRoleDto);
  }

  @RequirePermission(PERMISSIONS.ROLES_MANAGE)
  @Post()
  @Idempotent({ required: false })
  async create(@Body() body: unknown, @CurrentAuth() auth: AuthenticatedSession): Promise<RoleDto> {
    const tx = this.db.tenantExecutor();
    return toRoleDto(await this.identity.createRole(tx, auth.userId, body));
  }

  @RequirePermission(PERMISSIONS.ROLES_MANAGE)
  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<RoleDto> {
    const tx = this.db.tenantExecutor();
    return toRoleDto(await this.identity.updateRole(tx, auth.userId, idParam(id), body));
  }

  @RequirePermission(PERMISSIONS.ROLES_MANAGE)
  @Put(':id/permissions')
  async setPermissions(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<RoleDto> {
    const tx = this.db.tenantExecutor();
    return toRoleDto(await this.identity.setRolePermissions(tx, auth.userId, idParam(id), body));
  }
}

@Controller('api/v1/permissions')
@RequiresTenant()
export class PermissionsController extends IdentityControllerBase {
  /** The signed-in user's own permission codes here, so the UI can show only what they can use. */
  @Get('mine')
  @AuthenticatedOnly()
  async mine(@CurrentAuth() auth: AuthenticatedSession): Promise<EffectivePermission[]> {
    const tx = this.db.tenantExecutor();
    return this.identity.effectivePermissions(tx, auth.userId);
  }

  @RequirePermission(PERMISSIONS.ROLES_VIEW)
  @Get()
  async catalogue(@CurrentAuth() auth: AuthenticatedSession): Promise<PermissionDto[]> {
    const tx = this.db.tenantExecutor();
    await this.identity.requirePermission(tx, auth.userId, 'roles.view');
    return this.identity.catalogue(tx);
  }
}

@Controller('api/v1/invitations')
export class InvitationsController extends IdentityControllerBase {
  @Get()
  @RequirePermission(PERMISSIONS.USERS_VIEW)
  async list(@CurrentAuth() auth: AuthenticatedSession): Promise<InvitationDto[]> {
    const tx = this.db.tenantExecutor();
    return (await this.identity.listInvitations(tx, auth.userId)).map((i) =>
      toInvitationDto(i, i.status),
    );
  }

  @Delete(':id')
  @RequirePermission(PERMISSIONS.USERS_INVITE)
  @HttpCode(204)
  async revoke(@Param('id') id: string, @CurrentAuth() auth: AuthenticatedSession): Promise<void> {
    const tx = this.db.tenantExecutor();
    await this.identity.revokeInvitation(tx, auth.userId, idParam(id));
  }

  /** The organisation comes from the invitation's secret token, never from the request. */
  private async organizationOf(token: string): Promise<string> {
    const organizationId = await this.db.transaction((tx) =>
      invitationOrganization(tx, hashToken(token)),
    );
    if (!organizationId) throw new NotFoundError('The invitation is invalid or has expired.');
    return organizationId;
  }

  /** Accept without an account: creates the user from the invited address and a new password. */
  @Public()
  @Post('accept-new')
  async acceptNew(
    @Body(new ZodValidationPipe(AcceptInvitationNewUser)) body: AcceptInvitationNewUser,
  ): Promise<{ userId: string; organizationId: string }> {
    const organizationId = await this.organizationOf(body.token);
    const { userId } = await this.db.tenantTransaction(
      { organizationId, userId: null, requestId: null },
      (tx) => this.identity.acceptAsNewUser(tx, body),
    );
    return { userId, organizationId };
  }

  /** Accept as the signed-in user (the invitation must be for their own address). */
  @Post('accept')
  @AuthenticatedOnly()
  @Tenantless()
  @HttpCode(200)
  async acceptExisting(
    @Body(new ZodValidationPipe(AcceptInvitationExistingUser)) body: AcceptInvitationExistingUser,
    @CurrentAuth() auth: AuthenticatedSession,
  ): Promise<{ organizationId: string }> {
    const organizationId = await this.organizationOf(body.token);
    await this.db.tenantTransaction(
      { organizationId, userId: auth.userId, requestId: null },
      (tx) =>
        this.identity.acceptAsExistingUser(tx, { id: auth.userId, email: auth.email }, body.token),
    );
    return { organizationId };
  }
}
