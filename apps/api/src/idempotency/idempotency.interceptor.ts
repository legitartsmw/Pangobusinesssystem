import { Inject, Injectable } from '@nestjs/common';
import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Observable, from, lastValueFrom } from 'rxjs';
import { IDEMPOTENCY_KEY_HEADER } from '@sme/contracts';
import { ConflictError, ValidationError, getRequestContext, requestFingerprint } from '@sme/kernel';
import type { IdempotencyScope, IdempotencyStore } from '@sme/kernel';
import '../auth/auth.types.js';
import { DATABASE } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import {
  HTTP_CODE_METADATA,
  IDEMPOTENCY_LOCK_WAIT_MS,
  IDEMPOTENCY_SCOPE,
  IDEMPOTENCY_STORE,
  IDEMPOTENT_METADATA,
} from './idempotency.tokens.js';
import type { IdempotencyScopeResolver, IdempotentOptions } from './idempotency.tokens.js';

export const REPLAY_HEADER = 'idempotent-replayed';
const KEY_FORMAT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCK_NOT_AVAILABLE = '55P03';

interface Outcome {
  replayed: boolean;
  status: number;
  body: unknown;
}

function parseKey(header: string | string[] | undefined, required: boolean): string | undefined {
  if (header === undefined || header === '') {
    if (!required) return undefined;
    throw new ValidationError('The Idempotency-Key header is required for this request.', [
      {
        path: IDEMPOTENCY_KEY_HEADER,
        code: 'idempotency_key_required',
        message: 'Send a unique UUID in the Idempotency-Key header.',
      },
    ]);
  }
  if (typeof header !== 'string' || !KEY_FORMAT.test(header)) {
    throw new ValidationError('The Idempotency-Key header must be a single UUID.', [
      {
        path: IDEMPOTENCY_KEY_HEADER,
        code: 'idempotency_key_invalid',
        message: 'Use a UUID such as the one produced by crypto.randomUUID().',
      },
    ]);
  }
  return header.toLowerCase();
}

/**
 * Command-level idempotency. The key row is written in the SAME transaction as the business
 * effect: if the handler fails everything (including the key) rolls back so the client can retry;
 * if it succeeds the stored response commits atomically with the effect. A concurrent duplicate
 * waits on the key's unique index and then replays (or, if the original rolled back, executes).
 * Only successful (2xx) responses are stored.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(IDEMPOTENCY_STORE) private readonly store: IdempotencyStore,
    @Inject(IDEMPOTENCY_SCOPE) private readonly resolveScope: IdempotencyScopeResolver,
    @Inject(IDEMPOTENCY_LOCK_WAIT_MS) private readonly lockWaitMs: number,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const handler = context.getHandler();
    const options = this.reflector.get<IdempotentOptions | undefined>(IDEMPOTENT_METADATA, handler);
    const http = context.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();

    const key = parseKey(request.headers[IDEMPOTENCY_KEY_HEADER], options?.required ?? true);
    if (key === undefined) return next.handle();

    const scope: IdempotencyScope = {
      organizationId: this.resolveScope(request),
      key,
      endpoint: `${request.method} ${request.routeOptions.url ?? request.url.split('?')[0]}`,
    };
    const hash = requestFingerprint({
      method: request.method,
      url: request.url,
      body: request.body,
    });
    const successStatus =
      this.reflector.get<number | undefined>(HTTP_CODE_METADATA, handler) ??
      (request.method === 'POST' ? 201 : 200);

    return from(
      this.execute(scope, hash, successStatus, next, request.auth?.userId ?? null).then(
        (outcome) => {
          if (outcome.replayed) {
            void reply.status(outcome.status);
            void reply.header(REPLAY_HEADER, 'true');
          }
          return outcome.body;
        },
      ),
    );
  }

  private async execute(
    scope: IdempotencyScope,
    hash: string,
    successStatus: number,
    next: CallHandler,
    userId: string | null,
  ): Promise<Outcome> {
    // Keys are tenant data (row-level security): the transaction acts for the key's organisation,
    // which is the session's active organisation, or the public scope for unauthenticated routes.
    // For authenticated requests the per-request tenant transaction is already open and joined.
    const tenant = {
      organizationId: scope.organizationId,
      userId,
      requestId: getRequestContext()?.requestId ?? null,
    };
    try {
      return await this.db.tenantTransaction(tenant, async (tx) => {
        // Bound how long a duplicate waits for the original; reset before business code runs.
        await tx.query(`SET LOCAL lock_timeout = '${Math.trunc(this.lockWaitMs)}ms'`);
        const owned = await this.store.begin(tx, scope, hash);
        await tx.query('SET LOCAL lock_timeout = DEFAULT');

        if (!owned) {
          const stored = await this.store.find(tx, scope);
          if (!stored) {
            // Unreachable by design (a committed key row is always complete); fail loudly.
            throw new Error('Idempotency record exists without a stored response.');
          }
          if (stored.requestHash !== hash) {
            throw new ConflictError(
              'This Idempotency-Key was already used with a different request.',
              'idempotency_key_reuse',
            );
          }
          return { replayed: true, status: stored.responseStatus, body: stored.responseBody };
        }

        const body = await lastValueFrom(next.handle(), { defaultValue: undefined });
        await this.store.complete(tx, scope, successStatus, body);
        return { replayed: false, status: successStatus, body };
      });
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === LOCK_NOT_AVAILABLE) {
        throw new ConflictError(
          'A request with this Idempotency-Key is still being processed. Retry shortly.',
        );
      }
      throw error;
    }
  }
}
