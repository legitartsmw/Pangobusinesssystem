import { AsyncLocalStorage } from 'node:async_hooks';

/** Per-request ambient data. The tenant context joins this in P1-LN04. */
export interface RequestContext {
  readonly requestId: string;
  /** Origin of the request, recorded in audit rows. */
  readonly ip?: string;
  readonly userAgent?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithRequestContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

export function getRequestContext(): RequestContext | undefined {
  return storage.getStore();
}
