import { Inject, Injectable } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { CSRF_HEADER, SESSION_COOKIE_NAME } from '@sme/contracts';
import { ForbiddenError, UnauthenticatedError } from '@sme/kernel';
import { constantTimeEqual } from '@sme/foundation';
import type { AuthService } from '@sme/foundation';
import type { Env } from '../config/env.js';
import { DATABASE, ENV } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { AUTH_SERVICE } from './auth.tokens.js';
import './auth.types.js';
import { IS_PUBLIC } from './public.decorator.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Global, default-deny guard:
 *  1. For state-changing methods, a browser `Origin` header must be an allowed origin (also on
 *     public routes, which stops login CSRF). Non-browser clients send no Origin and pass.
 *  2. Unless the route is @Public, a live server-side session is required (401 otherwise).
 *  3. State-changing requests must also carry the session's CSRF token in `x-csrf-token` (403).
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AUTH_SERVICE) private readonly auth: AuthService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();
    const mutating = !SAFE_METHODS.has(request.method);

    if (mutating) this.checkOrigin(request);

    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const token = request.cookies?.[SESSION_COOKIE_NAME];
    if (!token) throw new UnauthenticatedError();

    const check = await this.auth.authenticate(this.db.executor(), token);
    if (!check.ok) {
      void reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
      throw check.reason === 'session_expired'
        ? new UnauthenticatedError('Your session has expired. Sign in again.', 'session_expired')
        : new UnauthenticatedError();
    }
    request.auth = check.auth;

    if (mutating) {
      const sent = request.headers[CSRF_HEADER];
      if (typeof sent !== 'string' || !constantTimeEqual(sent, check.auth.csrfToken)) {
        throw new ForbiddenError('The CSRF token is missing or invalid.');
      }
    }
    return true;
  }

  private checkOrigin(request: FastifyRequest): void {
    const origin = request.headers.origin;
    if (origin !== undefined && !this.env.APP_ORIGINS.includes(origin)) {
      throw new ForbiddenError('This origin is not allowed.');
    }
  }
}
