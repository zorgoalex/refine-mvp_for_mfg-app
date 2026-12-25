import type { CurrentUser } from '../../permissions/current-user';
import type { PermissionName, UserRole } from '../../permissions/permissions';
import type { RolePolicy } from '../../permissions/policies/role-policies';
import type { RolePolicyScopeSets } from '../../permissions/policies/scope-sets';

export interface LoginCommand {
  username: string;
  password: string;
  userAgent?: string;
  ipAddress?: string;
  requestId?: string;
}

export type LoginPolicy = 'local' | 'external' | 'both';

export type AuthSource = 'backend' | 'workos';

export interface AuthUserRecord {
  id: string;
  username: string;
  roleId: number;
  passwordHash: string;
  isActive: boolean;
  loginPolicy: LoginPolicy;
  /** Present when the loader selects it (used for SSO email-drift auditing). */
  email?: string | null;
  /** The employee linked to the account (users.employee_id); answered by login (the task board asks «who is it»). */
  employeeId?: number | null;
  /** users.full_name, or the linked employee's full name when the account has none. */
  fullName?: string | null;
}

/** Who the account is: answered by login and refresh, never put into the access token. */
export interface AuthUserIdentity {
  employeeId: number | null;
  fullName: string | null;
}

export interface AuthSessionRecord {
  previousSessionId?: string;
  sessionId: string;
  userId: string;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
}

export interface AuthUserRepositoryPort {
  findByUsername(username: string): Promise<AuthUserRecord | null>;
}

export interface PasswordVerifierPort {
  verify(password: string, passwordHash: string): Promise<boolean>;
}

export interface LoginSessionContext extends Pick<LoginCommand, 'userAgent' | 'ipAddress' | 'requestId'> {
  /** From the incoming auth cookie only. Never copy into audit metadata. */
  previousRefreshToken?: string;
  /** Written to the first-class audit_log.source column ('backend' when absent). */
  authSource?: AuthSource;
  /** External provider session id, persisted for provider-side logout. */
  providerSessionId?: string;
  /** Extra queryable fields merged into the auth.login.success audit metadata. */
  auditMetadata?: Record<string, unknown>;
  /**
   * SSO login: the identity link is re-proven INSIDE the session transaction
   * (provider+sub still owned by this user) — a concurrent unlink/relink
   * between the exchange and the session insert must deny.
   */
  requireLinkedIdentity?: { provider: string; providerUserId: string };
}

export interface SessionManagerPort {
  createLoginSession(user: AuthUserRecord, context: LoginSessionContext): Promise<AuthSessionRecord>;
}

export type LoginFailedReason =
  | 'unknown_user'
  | 'invalid_password'
  | 'inactive_user'
  | 'login_method_not_allowed'
  | 'email_not_verified'
  | 'identity_not_linked'
  | 'provider_error'
  | 'state_mismatch';

export interface AuthAuditPort {
  writeLoginFailed(input: {
    username: string;
    user?: Pick<AuthUserRecord, 'id' | 'username' | 'roleId' | 'isActive'>;
    /** Resolved account id when known WITHOUT a loadable user row (stale link). */
    relatedUserId?: string;
    reason: LoginFailedReason;
    requestId?: string;
    userAgent?: string;
    ipAddress?: string;
    authSource?: AuthSource;
    metadata?: Record<string, unknown>;
  }): Promise<void>;
}

export interface AccessTokenIssuerPort {
  issueAccessToken(
    user: CurrentUser,
    options?: { notAfter?: Date },
  ): Promise<IssuedAccessToken>;
}

export interface IssuedAccessToken {
  accessToken: string;
  expiresAt: Date;
}

export interface AuthResponseUser {
  id: string;
  username: string;
  role: UserRole;
  roleId: number;
  permissions: readonly PermissionName[];
  permissionsVersion: number;
  policyScopes: RolePolicy;
  /** Scopes as sets (access groups); clients prefer it over the scalar policyScopes. */
  policyScopeSets: RolePolicyScopeSets;
  /** Login and refresh only (GET /me leaves them out): the linked employee, null without one. */
  employeeId?: number | null;
  /** Login and refresh only: users.full_name, else the linked employee's full name; null when neither. */
  fullName?: string | null;
}

export interface AuthResponse {
  accessToken: string;
  accessTokenExpiresAt: string;
  user: AuthResponseUser;
}

export interface LoginResult {
  /** Issued session, internal to login (not refresh). */
  sessionId?: string;
  /** Internal only. HTTP responses serialize response, never this field. */
  previousSessionId?: string;
  response: AuthResponse;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
}
