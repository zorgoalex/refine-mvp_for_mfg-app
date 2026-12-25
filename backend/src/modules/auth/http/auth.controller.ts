import { Body, Controller, Get, HttpCode, Inject, Optional, Post, Req, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCookieAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import type { Request, Response } from 'express';
import { ApiError } from '../../../common/errors/api-error';
import type { RequestWithCurrentUser } from '../../../permissions/current-user';
import { policyScopeSetsForUser, rolePolicyForUser } from '../../../permissions/policies/scope';
import { RateLimitService } from '../../../rate-limit/rate-limit.service';
import { AuthService } from '../auth.service';
import { BrowserLogins } from '../browser-logins';
import type { AuthResponse, LoginCommand } from '../auth.types';
import { createClearRefreshCookie, createRefreshCookie, readCookie, REFRESH_COOKIE_NAME } from '../refresh-cookie';
import { AUTH_SESSION_HTTP_PORT, type AuthSessionHttpPort } from './auth-session-http.port';
import { MessengerService } from '../../messenger/messenger.service';
import { AuthRuntimeConfigService } from './auth-runtime-config.service';
/**
 * Builds the hosted provider logout URL. Deliberately its OWN token: it must
 * stay available for already-issued SSO sessions even while the WorkOS
 * entrypoints are rolled back (flag off / partial 052 schema) — otherwise a
 * rollback silently leaves IdP sessions alive on shared machines.
 */
export const WORKOS_LOGOUT_URL_BUILDER = Symbol('WORKOS_LOGOUT_URL_BUILDER');
export type WorkosLogoutUrlBuilder = (providerSessionId: string) => string;

type AuthRequest = Request & RequestWithCurrentUser;
type RequestWithRequestId = Request & { requestId?: string };

const swaggerSchema = (schema: unknown): SchemaObject => schema as SchemaObject;

export interface LogoutResponse {
  ok: true;
  /** Hosted provider logout URL; present when the session came from SSO. */
  providerLogoutUrl?: string;
  /**
   * Explicit provider-logout outcome (plan §4.4): 'redirect' — follow
   * providerLogoutUrl; 'unavailable' — the session came from SSO but the
   * provider logout could not be prepared (the provider session may still be
   * alive, the UI must warn); 'not_applicable' — plain local session.
   */
  providerLogoutStatus?: 'redirect' | 'unavailable' | 'not_applicable';
}

export interface MeResponse {
  user: AuthResponse['user'];
}

const authUserSwaggerSchema = {
  type: 'object',
  required: ['id', 'username', 'role', 'roleId', 'permissions', 'permissionsVersion', 'policyScopes'],
  properties: {
    id: { type: 'string' },
    username: { type: 'string' },
    role: { type: 'string' },
    roleId: { type: 'integer' },
    permissions: { type: 'array', items: { type: 'string' } },
    permissionsVersion: { type: 'integer', minimum: 0 },
    policyScopes: { type: 'object', additionalProperties: true },
    policyScopeSets: { type: 'object', additionalProperties: true },
    employeeId: { type: 'integer', nullable: true, description: 'Login and refresh only: the employee linked to the account' },
    fullName: { type: 'string', nullable: true, description: 'Login and refresh only: users.full_name, else the linked employee full name' },
  },
} as const;

const loginRequestSwaggerSchema = {
  type: 'object',
  required: ['username', 'password'],
  properties: {
    username: { type: 'string', minLength: 1 },
    password: { type: 'string', minLength: 1, writeOnly: true },
  },
} as const;

const authResponseSwaggerSchema = {
  type: 'object',
  required: ['accessToken', 'accessTokenExpiresAt', 'user'],
  properties: {
    accessToken: { type: 'string' },
    accessTokenExpiresAt: { type: 'string', format: 'date-time' },
    user: authUserSwaggerSchema,
  },
} as const;

const logoutResponseSwaggerSchema = {
  type: 'object',
  required: ['ok'],
  properties: {
    ok: { type: 'boolean', enum: [true] },
    providerLogoutUrl: { type: 'string' },
    providerLogoutStatus: { type: 'string', enum: ['redirect', 'unavailable', 'not_applicable'] },
  },
} as const;

const meResponseSwaggerSchema = {
  type: 'object',
  required: ['user'],
  properties: {
    user: authUserSwaggerSchema,
  },
} as const;

@ApiTags('Auth')
@Controller()
export class AuthController {
  constructor(
    @Inject(AuthService)
    private readonly auth: AuthService,
    @Inject(AUTH_SESSION_HTTP_PORT)
    private readonly sessions: AuthSessionHttpPort,
    @Inject(AuthRuntimeConfigService)
    private readonly runtimeConfig: AuthRuntimeConfigService,
    @Inject(RateLimitService)
    private readonly rateLimits: RateLimitService,
    @Inject(WORKOS_LOGOUT_URL_BUILDER)
    private readonly workosLogoutUrl: WorkosLogoutUrlBuilder,
    @Inject(BrowserLogins) private readonly browserLogins?: BrowserLogins,
    @Optional()
    @Inject(MessengerService)
    private readonly messenger?: Pick<MessengerService, 'endSessions'>,
  ) {}

  @ApiBody({ schema: swaggerSchema(loginRequestSwaggerSchema) })
  @ApiResponse({ status: 200, description: 'Authenticated session', schema: swaggerSchema(authResponseSwaggerSchema) })
  @ApiResponse({ status: 401, description: 'Invalid username or password' })
  @ApiResponse({ status: 422, description: 'Invalid login payload' })
  @ApiResponse({ status: 429, description: 'Too many login attempts' })
  @ApiResponse({ status: 503, description: 'Auth API is disabled' })
  @ApiOperation({ operationId: 'authLogin', summary: 'Login with username and password' })
  @Post('auth/login')
  @HttpCode(200)
  async login(
    @Req() request: RequestWithRequestId,
    @Res({ passthrough: true }) response: Response,
    @Body() body: LoginCommand,
  ): Promise<AuthResponse> {
    this.assertAuthEnabled();
    validateLoginBody(body);
    // Key the ip+identifier limiter on the SAME normalization the auth
    // lookup uses (trim). The per-account fail budget lives in
    // AuthService.login, keyed on the CANONICAL account (user_id), so
    // username/email aliases share one bucket.
    await this.rateLimits.assertAllowed({
      rule: {
        feature: 'auth_login',
        maxRequests: 10,
        windowMs: 60_000,
      },
      subject: {
        route: 'auth/login',
        ipAddress: request.ip,
        username: body.username.trim(),
      },
    });

    const result = await this.auth.login({
      username: body.username,
      password: body.password,
      userAgent: request.get('user-agent') ?? undefined,
      ipAddress: request.ip,
      requestId: request.requestId,
    }, previousLoginCookie(this.browserLogins, request.headers.cookie));
    this.browserLogins?.replaced(result.previousSessionId, result.sessionId, request.requestId);
    this.setRefreshCookie(response, result.refreshToken, result.refreshTokenExpiresAt);

    return result.response;
  }

  @ApiCookieAuth(REFRESH_COOKIE_NAME)
  @ApiResponse({ status: 200, description: 'Refreshed authenticated session', schema: swaggerSchema(authResponseSwaggerSchema) })
  @ApiResponse({ status: 401, description: 'Refresh token is missing or invalid' })
  @ApiResponse({ status: 429, description: 'Too many refresh attempts' })
  @ApiResponse({ status: 503, description: 'Auth API is disabled' })
  @ApiOperation({ operationId: 'authRefresh', summary: 'Refresh the current session' })
  @Post('auth/refresh')
  @HttpCode(200)
  async refresh(
    @Req() request: RequestWithRequestId,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthResponse> {
    this.assertAuthEnabled();

    const refreshToken = readCookie(request.headers.cookie, REFRESH_COOKIE_NAME);

    if (!refreshToken) {
      throw new ApiError(401, 'REFRESH_TOKEN_MISSING', 'Refresh token отсутствует');
    }

    await this.rateLimits.assertAllowed({
      rule: {
        feature: 'auth_refresh',
        maxRequests: 30,
        windowMs: 60_000,
      },
      subject: {
        route: 'auth/refresh',
        ipAddress: request.ip,
      },
    });

    const result = await this.sessions.refresh({
      refreshToken,
      userAgent: request.get('user-agent') ?? undefined,
      ipAddress: request.ip,
      requestId: request.requestId,
    });
    this.setRefreshCookie(response, result.refreshToken, result.refreshTokenExpiresAt);

    return result.response;
  }

  @ApiResponse({ status: 200, description: 'Logged out', schema: swaggerSchema(logoutResponseSwaggerSchema) })
  @ApiResponse({ status: 503, description: 'Auth API is disabled' })
  @ApiResponse({ status: 500, description: 'Internal server error' })
  @ApiOperation({ operationId: 'authLogout', summary: 'Logout from the current session' })
  @Post('auth/logout')
  @HttpCode(200)
  async logout(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<LogoutResponse> {
    this.assertAuthEnabled();

    const result = await this.sessions.logout({
      refreshToken: readCookie(request.headers.cookie, REFRESH_COOKIE_NAME) ?? undefined,
      currentUser: request.user,
      userAgent: request.get('user-agent') ?? undefined,
      ipAddress: request.ip,
      requestId: request.requestId,
    });
    this.clearRefreshCookie(response);
    // Not awaited: a messenger that does not answer must not hold the sign-out (endSessions never rejects).
    if (request.user) void this.messenger?.endSessions(request.user.id);

    // The persisted auth_source is the source of truth (R8/R10): a stray
    // provider_session_id on a backend-issued session must not bounce the
    // client to the provider.
    if (result.authSource !== 'workos') {
      return { ok: true, providerLogoutStatus: 'not_applicable' };
    }

    if (!result.providerSessionId) {
      // An SSO-issued session with no usable provider sid (upstream returned
      // none, or the value was dirty) must still surface the warning — the
      // provider session may be alive even though we cannot end it.
      return { ok: true, providerLogoutStatus: 'unavailable' };
    }

    // SSO-issued session: never collapse a failed provider-logout into the
    // local-session shape — the UI must warn that the provider session may
    // still be alive (plan §4.4). The URL builder works independently of the
    // WorkOS feature flag/schema readiness so rollback keeps ending IdP
    // sessions.
    try {
      return {
        ok: true,
        providerLogoutUrl: this.workosLogoutUrl(result.providerSessionId),
        providerLogoutStatus: 'redirect',
      };
    } catch {
      return { ok: true, providerLogoutStatus: 'unavailable' };
    }
  }

  @ApiBearerAuth()
  @ApiResponse({ status: 200, description: 'Current authenticated user', schema: swaggerSchema(meResponseSwaggerSchema) })
  @ApiResponse({ status: 401, description: 'Authentication required' })
  @ApiResponse({ status: 503, description: 'Auth API is disabled' })
  @ApiOperation({ operationId: 'getCurrentUser', summary: 'Get the current authenticated user' })
  @Get('me')
  me(@Req() request: AuthRequest): MeResponse {
    this.assertAuthEnabled();

    if (!request.user) {
      throw new ApiError(401, 'AUTH_REQUIRED', 'Authentication required');
    }

    return {
      user: {
        id: request.user.id,
        username: request.user.username,
        role: request.user.role,
        roleId: request.user.roleId,
        permissions: request.user.permissions,
        permissionsVersion: request.user.permissionsVersion ?? 0,
        policyScopes: rolePolicyForUser(request.user),
        policyScopeSets: policyScopeSetsForUser(request.user),
      },
    };
  }

  private assertAuthEnabled(): void {
    if (!this.runtimeConfig.getFeatureFlags().authEnabled) {
      throw new ApiError(503, 'SERVICE_UNAVAILABLE', 'Auth API is disabled', {
        feature: 'auth',
      });
    }
  }

  private setRefreshCookie(
    response: Response,
    refreshToken: string,
    refreshTokenExpiresAt: Date,
  ): void {
    const flags = this.runtimeConfig.getFeatureFlags();
    const cookie = createRefreshCookie(refreshToken, {
      apiPrefix: flags.apiPrefix,
      nodeEnv: flags.nodeEnv,
      sameSite: flags.refreshCookieSameSite,
      secure: flags.refreshCookieSecure,
      expiresAt: refreshTokenExpiresAt,
    });

    response.cookie(cookie.name, cookie.value, cookie.options);
  }

  private clearRefreshCookie(response: Response): void {
    const flags = this.runtimeConfig.getFeatureFlags();
    const cookie = createClearRefreshCookie(flags.nodeEnv, flags.apiPrefix, {
      sameSite: flags.refreshCookieSameSite,
      secure: flags.refreshCookieSecure,
    });

    response.cookie(cookie.name, cookie.value, cookie.options);
  }
}

export function validateLoginBody(body: LoginCommand): void {
  const errors: Array<{ field: string; message: string }> = [];

  if (!body || typeof body.username !== 'string' || body.username.trim().length === 0) {
    errors.push({ field: 'username', message: 'username is required' });
  }

  if (!body || typeof body.password !== 'string' || body.password.length === 0) {
    errors.push({ field: 'password', message: 'password is required' });
  }

  if (errors.length > 0) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректные данные запроса', {
      errors,
    });
  }
}

export function previousLoginCookie(logins: Pick<BrowserLogins, 'onReplacement'> | undefined, header?: string) {
  if (!logins?.onReplacement) return;
  // Invalid percent escapes cannot be a server-issued base64url cookie.
  try { return readCookie(header, REFRESH_COOKIE_NAME) ?? undefined; }
  catch { return undefined; }
}

export { readCookie };
