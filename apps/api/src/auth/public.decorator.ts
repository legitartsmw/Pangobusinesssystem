import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = 'sme:public';

/**
 * Opts a route (or controller) out of authentication. Everything else is protected by default,
 * so forgetting to protect a new endpoint is impossible; the route-inventory test lists every
 * public route and fails when one is added without being reviewed.
 */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC, true);
