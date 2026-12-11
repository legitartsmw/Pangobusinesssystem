import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { DiscoveryService, ModulesContainer, Reflector } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { REQUIRE_PERMISSION } from '../authz/require-permission.decorator.js';
import { IS_PUBLIC } from '../auth/public.decorator.js';

export interface RouteInfo {
  method: string;
  path: string;
  label: string;
  kind: 'public' | 'authenticated' | 'permission';
  permission?: string;
}

const METHODS: Record<number, string> = {
  [RequestMethod.GET]: 'GET',
  [RequestMethod.POST]: 'POST',
  [RequestMethod.PUT]: 'PUT',
  [RequestMethod.PATCH]: 'PATCH',
  [RequestMethod.DELETE]: 'DELETE',
};
const join = (...parts: string[]) =>
  '/' +
  parts
    .map((p) => p.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');

/** Every HTTP route the application serves, with its declared access rule. Test support only. */
export function discoverRoutes(app: NestFastifyApplication): RouteInfo[] {
  const reflector = app.get(Reflector);
  const found: RouteInfo[] = [];
  for (const wrapper of new DiscoveryService(
    app.get(ModulesContainer, { strict: false }),
  ).getControllers()) {
    const type = wrapper.metatype;
    if (!type || !wrapper.instance) continue;
    const base = (Reflect.getMetadata(PATH_METADATA, type) as string | undefined) ?? '';
    for (const name of Object.getOwnPropertyNames(type.prototype)) {
      const handler = type.prototype[name] as (...args: never[]) => unknown;
      const verb = Reflect.getMetadata(METHOD_METADATA, handler) as number | undefined;
      if (verb === undefined) continue;
      const sub = (Reflect.getMetadata(PATH_METADATA, handler) as string | undefined) ?? '';
      const flag = (key: string) => reflector.getAllAndOverride<unknown>(key, [handler, type]);
      const permission = flag(REQUIRE_PERMISSION) as string | undefined;
      const method = METHODS[verb] ?? String(verb);
      const path = join(base, sub);
      found.push({
        method,
        path,
        label: `${method} ${path}`,
        kind: flag(IS_PUBLIC) === true ? 'public' : permission ? 'permission' : 'authenticated',
        permission,
      });
    }
  }
  return found;
}
