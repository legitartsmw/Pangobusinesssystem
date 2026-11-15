import { UnauthenticatedError } from '@sme/kernel';
import { createParamDecorator } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { AuthenticatedSession } from './auth.types.js';

/** The authenticated session of the current request (set by SessionGuard). */
export const CurrentAuth = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedSession => {
    const auth = context.switchToHttp().getRequest<FastifyRequest>().auth;
    if (!auth) throw new UnauthenticatedError(); // a protected route reached without the guard
    return auth;
  },
);
