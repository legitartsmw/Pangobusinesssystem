import { Catch, HttpException, Inject } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  AppError,
  ForbiddenError,
  NotFoundError,
  RateLimitedError,
  UnauthenticatedError,
  ValidationError,
  toErrorResponse,
} from '@sme/kernel';
import type { Logger } from '@sme/kernel';
import { LOGGER } from '../logging/logger.token.js';

function clientStatusOf(exception: unknown): number | undefined {
  if (exception instanceof HttpException) return exception.getStatus();
  if (typeof exception === 'object' && exception !== null && 'statusCode' in exception) {
    const status = (exception as { statusCode: unknown }).statusCode;
    if (typeof status === 'number') return status;
  }
  return undefined;
}

/**
 * Framework and transport errors (unknown route, invalid JSON, oversized or unsupported
 * body...) are translated to the standard codes with fixed messages: the original message is
 * never echoed. Client statuses without a dedicated code (405, 413, 415...) are reported as
 * `malformed_request` (400).
 */
function normalize(exception: unknown): unknown {
  if (exception instanceof AppError) return exception;
  const status = clientStatusOf(exception);
  if (status === undefined || status < 400 || status >= 500) return exception;
  switch (status) {
    case 401:
      return new UnauthenticatedError();
    case 403:
      return new ForbiddenError();
    case 404:
      return new NotFoundError();
    case 429:
      return new RateLimitedError();
    default:
      return new ValidationError('The request is malformed.', [], 'malformed_request');
  }
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(@Inject(LOGGER) private readonly logger: Logger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();

    const error = normalize(exception);
    const { status, body } = toErrorResponse(error, request.id);

    const route = { method: request.method, path: request.url.split('?')[0], status };
    if (status >= 500) {
      // Full detail goes to the log (redacted), never to the client.
      this.logger.error('Unhandled error while processing request', { ...route, err: exception });
    } else {
      this.logger.info('Request rejected', { ...route, code: body.error.code });
    }

    if (error instanceof RateLimitedError && error.retryAfterSeconds !== undefined) {
      void reply.header('retry-after', String(error.retryAfterSeconds));
    }
    void reply.status(status).send(body);
  }
}
