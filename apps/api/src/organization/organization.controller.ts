import { Controller, Get, Headers, HttpCode, Inject, Patch, Body, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { PERMISSIONS } from '@sme/contracts';
import type { OrganizationDto } from '@sme/contracts';
import { ValidationError } from '@sme/kernel';
import { toOrganizationDto } from '@sme/foundation';
import type { AuthenticatedSession, IdentityService, OrganizationService } from '@sme/foundation';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { CurrentAuth } from '../auth/current-auth.decorator.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { RequiresTenant } from '../tenancy/requires-tenant.decorator.js';
import { IDENTITY_SERVICE } from '../identity/identity.tokens.js';
import { ORGANIZATION_SERVICE } from './organization.tokens.js';

/** `If-Match: "3"` (also `3` and `W/"3"`) → 3. */
function parseIfMatch(header: string | undefined): number {
  if (header === undefined || header.trim() === '') {
    throw new ValidationError('The If-Match header is required to change the organization.', [
      {
        path: 'if-match',
        code: 'if_match_required',
        message:
          'Send the version you last read, e.g. If-Match: "3" (the ETag of GET /organization).',
      },
    ]);
  }
  const match = /^(?:W\/)?"?(\d{1,9})"?$/.exec(header.trim());
  if (!match) {
    throw new ValidationError('The If-Match header is not a version.', [
      {
        path: 'if-match',
        code: 'if_match_invalid',
        message: 'Use the ETag value from GET /organization.',
      },
    ]);
  }
  return Number(match[1]);
}

/**
 * The current organisation: there is deliberately no id in the URL. The organisation is the
 * session's active one, so another tenant's organisation cannot even be addressed.
 */
@Controller('api/v1/organization')
@RequiresTenant()
export class OrganizationController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ORGANIZATION_SERVICE) private readonly organizations: OrganizationService,
    @Inject(IDENTITY_SERVICE) private readonly identity: IdentityService,
  ) {}

  @Get()
  @RequirePermission(PERMISSIONS.ORG_VIEW)
  async get(
    @CurrentAuth() auth: AuthenticatedSession,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<OrganizationDto> {
    const tx = this.db.tenantExecutor();
    await this.identity.requirePermission(tx, auth.userId, 'org.view');
    const organization = await this.organizations.get(tx, tx.tenant.organizationId);
    void reply.header('etag', `"${organization.version}"`);
    return toOrganizationDto(organization);
  }

  @Patch()
  @RequirePermission(PERMISSIONS.ORG_UPDATE)
  @HttpCode(200)
  async update(
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentAuth() auth: AuthenticatedSession,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<OrganizationDto> {
    const expectedVersion = parseIfMatch(ifMatch);
    const tx = this.db.tenantExecutor();
    await this.identity.requirePermission(tx, auth.userId, 'org.update');
    const organization = await this.organizations.updateSettings(tx, {
      organizationId: tx.tenant.organizationId,
      expectedVersion,
      patch: body,
      actor: { type: 'user', id: auth.userId },
    });
    void reply.header('etag', `"${organization.version}"`);
    return toOrganizationDto(organization);
  }
}
