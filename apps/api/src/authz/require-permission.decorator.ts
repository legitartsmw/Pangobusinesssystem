import { SetMetadata, applyDecorators } from '@nestjs/common';
import type { KnownPermissionCode } from '@sme/contracts';
import { REQUIRES_TENANT } from '../tenancy/requires-tenant.decorator.js';

export const REQUIRE_PERMISSION = 'sme:require-permission';
export const AUTHENTICATED_ONLY = 'sme:authenticated-only';

/**
 * Declares the permission a route needs. The check runs inside the request's tenant transaction
 * before the handler, so it reads the organisation's current roles (no stale cache) and a denial
 * reveals nothing beyond 403. Services check again: the HTTP layer is not the only caller.
 */
export const RequirePermission = (code: KnownPermissionCode): MethodDecorator =>
  applyDecorators(SetMetadata(REQUIRE_PERMISSION, code), SetMetadata(REQUIRES_TENANT, true));

/**
 * Marks a route that any signed-in user may call because it concerns the user, not organisation
 * data (own session, own organisations, accepting an invitation). Every route must be public, carry
 * this marker, or declare a permission; the route inventory test fails the build otherwise.
 */
export const AuthenticatedOnly = (): MethodDecorator & ClassDecorator =>
  SetMetadata(AUTHENTICATED_ONLY, true);
