import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ChangePasswordRequest, LoginRequest, SESSION_COOKIE_NAME } from '@sme/contracts';
import type { SessionInfo } from '@sme/contracts';
import { RateLimitedError, UnauthenticatedError, ValidationError } from '@sme/kernel';
import type { AuthService, AuthenticatedSession, IssuedSession } from '@sme/foundation';
import type { Env } from '../config/env.js';
import { DATABASE, ENV } from '../database/database.service.js';
import type { Database } from '../database/database.service.js';
import { ZodValidationPipe } from '../http/zod-validation.pipe.js';
import { AUTH_SERVICE } from './auth.tokens.js';
import { CurrentAuth } from './current-auth.decorator.js';
import { Public } from './public.decorator.js';

const clientInfo = (request: FastifyRequest) => ({
  ip: request.ip ?? null,
  userAgent:
    typeof request.headers['user-agent'] === 'string' ? request.headers['user-agent'] : null,
});

@Controller('api/v1/auth')
export class AuthController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AUTH_SERVICE) private readonly auth: AuthService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body(new ZodValidationPipe(LoginRequest)) body: LoginRequest,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<SessionInfo> {
    // The transaction commits the attempt record even when login fails: failures are returned
    // as results and only turned into errors after the commit.
    const result = await this.db.transaction((tx) =>
      this.auth.login(tx, { ...body, ...clientInfo(request) }),
    );
    if (!result.ok) {
      if (result.reason === 'throttled') {
        throw new RateLimitedError(
          'Too many failed attempts. Try again later.',
          result.retryAfterSeconds,
        );
      }
      // One message for unknown account, wrong password and disabled account.
      throw new UnauthenticatedError('Invalid email or password.');
    }
    this.setSessionCookie(reply, result.session);
    return {
      user: result.user,
      activeOrganizationId: null,
      csrfToken: result.session.csrfToken,
      expiresAt: result.session.expiresAt.toISOString(),
    };
  }

  @Post('logout')
  @HttpCode(204)
  async logout(
    @CurrentAuth() auth: AuthenticatedSession,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    await this.db.transaction((tx) => this.auth.logout(tx, auth));
    this.clearSessionCookie(reply);
  }

  @Post('logout-all')
  @HttpCode(204)
  async logoutAll(
    @CurrentAuth() auth: AuthenticatedSession,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    await this.db.transaction((tx) => this.auth.logoutAll(tx, auth));
    this.clearSessionCookie(reply);
  }

  @Post('password/change')
  @HttpCode(200)
  async changePassword(
    @Body(new ZodValidationPipe(ChangePasswordRequest)) body: ChangePasswordRequest,
    @CurrentAuth() auth: AuthenticatedSession,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<SessionInfo> {
    const result = await this.db.transaction((tx) =>
      this.auth.changePassword(tx, {
        userId: auth.userId,
        currentPassword: body.currentPassword,
        newPassword: body.newPassword,
        ...clientInfo(request),
      }),
    );
    if (!result.ok) {
      if (result.reason === 'throttled') {
        throw new RateLimitedError(
          'Too many failed attempts. Try again later.',
          result.retryAfterSeconds,
        );
      }
      throw new ValidationError('The current password is incorrect.', [
        { path: 'currentPassword', code: 'incorrect_password', message: 'Incorrect password.' },
      ]);
    }
    this.setSessionCookie(reply, result.session);
    return {
      user: { id: auth.userId, email: auth.email },
      activeOrganizationId: null,
      csrfToken: result.session.csrfToken,
      expiresAt: result.session.expiresAt.toISOString(),
    };
  }

  @Get('me')
  me(@CurrentAuth() auth: AuthenticatedSession): SessionInfo {
    return {
      user: { id: auth.userId, email: auth.email },
      activeOrganizationId: auth.activeOrganizationId,
      csrfToken: auth.csrfToken,
      expiresAt: auth.expiresAt.toISOString(),
    };
  }

  private setSessionCookie(reply: FastifyReply, session: IssuedSession): void {
    void reply.setCookie(SESSION_COOKIE_NAME, session.token, {
      httpOnly: true,
      secure: this.env.COOKIE_SECURE,
      sameSite: 'lax',
      path: '/',
      expires: session.absoluteExpiresAt,
    });
  }

  private clearSessionCookie(reply: FastifyReply): void {
    void reply.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      secure: this.env.COOKIE_SECURE,
      sameSite: 'lax',
      path: '/',
    });
  }
}
