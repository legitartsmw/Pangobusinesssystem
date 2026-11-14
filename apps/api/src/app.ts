import 'reflect-metadata';
import type { IncomingMessage } from 'node:http';
import type { Http2ServerRequest } from 'node:http2';
import type { Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createLogger, runWithRequestContext } from '@sme/kernel';
import type { Logger } from '@sme/kernel';
import { AppModule } from './app.module.js';
import type { Env } from './config/env.js';
import type { AppModuleOptions } from './app.module.js';
import { resolveRequestId } from './http/request-id.js';
import { NestLoggerAdapter } from './logging/nest-logger.adapter.js';

export interface CreateAppOptions {
  logger?: Logger;
  /** @internal Test seam: extra controllers mounted next to the real ones. */
  extraControllers?: Type<unknown>[];
  /** @internal Test seam, see AppModuleOptions. */
  idempotencyScope?: AppModuleOptions['idempotencyScope'];
  /** @internal Test seam, see AppModuleOptions. */
  idempotencyLockWaitMs?: number;
}

export async function createApp(
  env: Env,
  options: CreateAppOptions = {},
): Promise<NestFastifyApplication> {
  const logger =
    options.logger ?? createLogger({ level: env.NODE_ENV === 'test' ? 'error' : env.LOG_LEVEL });

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.register(env, {
      logger,
      extraControllers: options.extraControllers,
      idempotencyScope: options.idempotencyScope,
      idempotencyLockWaitMs: options.idempotencyLockWaitMs,
    }),
    new FastifyAdapter({
      genReqId: (request: IncomingMessage | Http2ServerRequest) =>
        resolveRequestId(request.headers['x-request-id']),
      requestIdHeader: false,
    }),
    { logger: env.NODE_ENV === 'test' && !options.logger ? false : new NestLoggerAdapter(logger) },
  );

  // Every request gets an id (echoed in the x-request-id header) that is also available
  // ambiently, so any log line written while handling it carries the same id.
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onRequest', (request, reply, done) => {
      void reply.header('x-request-id', request.id);
      runWithRequestContext({ requestId: request.id }, done);
    });

  app.enableShutdownHooks();
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}
