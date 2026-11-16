import { SetMetadata } from '@nestjs/common';

export const REQUIRES_TENANT = 'sme:requires-tenant';

/**
 * Marks a route (or controller) as operating on tenant data. A session without an active
 * organisation is refused with 403 before the handler runs; tenant code that still finds no
 * tenant transaction fails closed with a logged 500.
 */
export const RequiresTenant = (): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRES_TENANT, true);

export const TENANTLESS = 'sme:tenantless';

/**
 * Opts a route out of the per-request tenant transaction. For routes that act on the user, not on
 * an organisation's data (sign-in, organisation switching, accepting an invitation to another
 * organisation) and that open their own transaction when they need one.
 */
export const Tenantless = (): MethodDecorator & ClassDecorator => SetMetadata(TENANTLESS, true);
