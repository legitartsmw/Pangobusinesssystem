import { SetMetadata } from '@nestjs/common';

export const REQUIRES_TENANT = 'sme:requires-tenant';

/**
 * Marks a route (or controller) as operating on tenant data. A session without an active
 * organisation is refused with 403 before the handler runs; tenant code that still finds no
 * tenant transaction fails closed with a logged 500.
 */
export const RequiresTenant = (): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRES_TENANT, true);
