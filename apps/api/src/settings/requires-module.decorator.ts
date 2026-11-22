import { SetMetadata } from '@nestjs/common';
import type { ModuleName } from '@sme/contracts';

export const REQUIRES_MODULE = 'sme:requires-module';

/** The route is available only while the organisation has this module switched on. */
export const RequiresModule = (module: ModuleName): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRES_MODULE, module);
