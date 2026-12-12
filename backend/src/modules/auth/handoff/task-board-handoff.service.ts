import type { QueryResultRow } from 'pg';
import { auditService } from '../../../common/audit/audit.service';
import { ApiError } from '../../../common/errors/api-error';
import type { DatabaseService } from '../../../database/database.service';
import type { TransactionClient } from '../../../database/database.types';
import type { CurrentUser } from '../../../permissions/current-user';
import { mapRoleIdToRole } from '../../../permissions/permissions';
import type { RateLimitService } from '../../../rate-limit/rate-limit.service';
import { AUTH_USER_FULL_NAME_SQL, authUserIdentityFromRow } from '../adapters/pg-auth-user-repository';
import {
  boardCallbackUrl,
  generateHandoffCode,
  HANDOFF_TARGET_TASK_BOARD,
  isUuid,
  isValidCode,
  isValidExpect,
  isValidState,
  secretMatches,
  sha256,
} from './handoff-codes';

export interface TaskBoardHandoffSettings {
  enabled: boolean;
  boardUrl: string;
  secret: string | undefined;
  ttlSeconds: number;
  /** AUTH_SESSION_TTL_SECONDS: a session lives until the earlier of its expires_at and created_at + this (as refresh). */
  sessionTtlSeconds: number;
}

export interface HandoffRequestContext {
  requestId: string;
  userAgent?: string;
  ipAddress?: string;
}

export interface IssueHandoffInput {
  currentUser: CurrentUser | undefined;
  body: unknown;
}

export interface IssueHandoffResult {
  url: string;
  expiresAt: string;
}

export interface ExchangeHandoffResult {
  user: {
    id: string;
    username: string;
    employeeId: number | null;
    fullName: string | null;
    role: string;
  };
}

type IssueDenialReason =
  'invalid_parameters' | 'identity_mismatch' | 'session_revoked' | 'inactive_user' | 'service_account' | 'rate_limited';
type ExchangeDenialReason = 'unauthorized' | 'invalid_code' | 'inactive_user' | 'rate_limited';

/** A refusal raised inside a transaction: the transaction rolls back, the denial is audited afterwards. */
class HandoffDenial extends Error {
  constructor(
    readonly reason: IssueDenialReason | ExchangeDenialReason,
    readonly apiError: ApiError,
    readonly details: { userId?: number; handoffCodeId?: number } = {},
  ) {
    super(reason);
  }
}

const ENTITY = 'auth_handoff';
const ISSUE_SOURCE = 'task-board-handoff';
const EXCHANGE_SOURCE = 'task-board';   // plan R4.3: the board server is the source of exchanges

const notFound = () => new ApiError(404, 'NOT_FOUND', 'Not found');
const invalidCode = () => new ApiError(400, 'HANDOFF_CODE_INVALID', 'Код перехода недействителен');

/**
 * «Доска задач» handoff (plan spec_erp/plans/task-board-login/2026-12-10-task-board-handoff-plan.md, revisions 1–7):
 * the signed-in ERP user gets a one-time code bound to the board's `state`; the board server exchanges it, with the
 * server-pair secret, for «who is it». No ERP tokens or ERP sessions are issued. Lock order everywhere: user → session
 * → code. Success audits are written in the same transaction; refusals after the rollback in their own one.
 */
export class TaskBoardHandoffService {
  private cleanupRunning = false;
  private suppressedUnauthorized = 0;

  constructor(
    private readonly database: DatabaseService,
    private readonly rateLimits: Pick<RateLimitService, 'assertAllowed'>,
    private readonly settings: TaskBoardHandoffSettings,
  ) {}

  isEnabled(): boolean {
    return this.settings.enabled && Boolean(this.settings.secret);
  }

  async issue(input: IssueHandoffInput, context: HandoffRequestContext): Promise<IssueHandoffResult> {
    if (!this.isEnabled()) throw notFound();
    const user = input.currentUser;
    if (!user) throw new ApiError(401, 'AUTH_REQUIRED', 'Authentication required');
    const body = (input.body ?? {}) as Record<string, unknown>;
    const userId = Number(user.id);

    try {
      // the per-user limit first: a mismatching `expect` is an attempt too (no unlimited audit rows)
      try {
        await this.rateLimits.assertAllowed({
          rule: { feature: 'auth_handoff_issue', maxRequests: 10, windowMs: 60_000 },
          subject: { route: 'auth/handoff-codes', userId: user.id },
        });
      } catch (error) {
        if (error instanceof ApiError && error.statusCode === 429) {
          throw new HandoffDenial('rate_limited', error, { userId });
        }
        throw error;
      }
      // a refused request is an attempt too: audited (reason only, never the parameters) within the same limit
      if (body.target !== HANDOFF_TARGET_TASK_BOARD || !isValidState(body.state) || !isValidExpect(body.expect)) {
        throw new HandoffDenial('invalid_parameters',
          new ApiError(422, 'VALIDATION_ERROR', 'Неверные параметры перехода на доску задач'), { userId });
      }
      const state = body.state;
      if (body.expect !== user.id) {
        throw new HandoffDenial('identity_mismatch',
          new ApiError(409, 'HANDOFF_IDENTITY_MISMATCH', 'В этом браузере вошёл другой пользователь ERP'), { userId });
      }
      if (!isUuid(user.sessionId)) {
        throw new HandoffDenial('session_revoked', sessionRevoked(), { userId });
      }
      const sessionId = user.sessionId;

      const result = await this.database.transaction(async (tx) => {
        await this.lockActiveUser(tx, userId, 'issue');
        // Lock the session row first, then judge it by the clock AFTER the lock wait: a predicate inside the locking
        // SELECT may be evaluated before the wait and is not rechecked when the holder only rolls back.
        const locked = await tx.query<QueryResultRow>(
          `SELECT session_id FROM auth_sessions WHERE session_id = $1::uuid AND user_id = $2 FOR SHARE`,
          [sessionId, userId],
        );
        const session = locked.rowCount === 0 ? locked : await tx.query<QueryResultRow>(
          `SELECT 1 FROM auth_sessions
            WHERE session_id = $1::uuid AND user_id = $2 AND status = 'active' AND revoked_at IS NULL
              AND least(expires_at, created_at + ($3::int * interval '1 second')) > clock_timestamp()`,
          [sessionId, userId, this.settings.sessionTtlSeconds],
        );
        if (session.rowCount === 0) {
          throw new HandoffDenial('session_revoked', sessionRevoked(), { userId });
        }
        const code = generateHandoffCode();
        const inserted = await tx.query<{ handoff_code_id: string; expires_at: Date } & QueryResultRow>(
          `INSERT INTO auth_handoff_codes (code_hash, state_hash, user_id, session_id, target, created_at, expires_at, request_id)
           VALUES ($1, $2, $3, $4::uuid, $5, clock_timestamp(), clock_timestamp() + ($6::int * interval '1 second'), $7)
           RETURNING handoff_code_id, expires_at`,
          [sha256(code), sha256(state), userId, sessionId, HANDOFF_TARGET_TASK_BOARD, this.settings.ttlSeconds, context.requestId],
        );
        const row = inserted.rows[0]!;
        const handoffCodeId = Number(row.handoff_code_id);
        const expiresAt = new Date(row.expires_at).toISOString();
        await auditService.record(tx, {
          event: 'auth.handoff.issued',
          entityType: ENTITY,
          entityId: handoffCodeId,
          actorUserId: userId,
          actorUsername: user.username,
          actorRole: user.role,
          requestId: context.requestId,
          source: ISSUE_SOURCE,
          relatedUserId: userId,
          before: { issued: false },
          after: { issued: true, expiresAt },
          metadata: { target: HANDOFF_TARGET_TASK_BOARD, expiresAt, userAgent: context.userAgent ?? null, ipAddress: context.ipAddress ?? null },
        });
        return { url: boardCallbackUrl(this.settings.boardUrl, code, state), expiresAt };
      });
      this.scheduleCleanup();
      return result;
    } catch (error) {
      if (error instanceof HandoffDenial) {
        await this.auditIssueDenied(user, error, context);
        throw error.apiError;
      }
      throw error;
    }
  }

  async exchange(authorization: string | undefined, body: unknown, context: HandoffRequestContext): Promise<ExchangeHandoffResult> {
    if (!this.isEnabled()) throw notFound();
    if (!secretMatches(authorization, this.settings.secret!)) {
      await this.auditUnauthorized(context);
      throw new ApiError(401, 'HANDOFF_UNAUTHORIZED', 'Unauthorized');
    }
    try {
      await this.rateLimits.assertAllowed({
        rule: { feature: 'auth_handoff_exchange', maxRequests: 120, windowMs: 60_000 },
        subject: { route: 'auth/handoff-codes/exchange' },
      });
    } catch (error) {
      // the authenticated board hit its limit: a denial row (at most one a minute), the code stays unconsumed
      if (error instanceof ApiError && error.statusCode === 429
        && await this.allowThrottledAudit('auth_handoff_exchange_limited_audit', 'any')) {
        await this.auditExchangeDenied(new HandoffDenial('rate_limited', error), context);
      }
      throw error;
    }
    const payload = (body ?? {}) as Record<string, unknown>;
    if (!isValidCode(payload.code) || !isValidState(payload.state)) {
      await this.auditExchangeDenied(new HandoffDenial('invalid_code', invalidCode()), context);
      throw invalidCode();
    }
    const codeHash = sha256(payload.code);
    const stateHash = sha256(payload.state);

    try {
      return await this.database.transaction(async (tx) => {
        const found = await tx.query<{ handoff_code_id: string; user_id: string } & QueryResultRow>(
          'SELECT handoff_code_id, user_id FROM auth_handoff_codes WHERE code_hash = $1',
          [codeHash],
        );
        const candidate = found.rows[0];
        if (!candidate) throw new HandoffDenial('invalid_code', invalidCode());
        const userId = Number(candidate.user_id);
        const handoffCodeId = Number(candidate.handoff_code_id);
        const userRow = await this.lockActiveUser(tx, userId, 'exchange', handoffCodeId);
        await tx.query('SELECT 1 FROM auth_handoff_codes WHERE handoff_code_id = $1 FOR UPDATE', [handoffCodeId]);
        const consumed = await tx.query<{ consumed_at: Date } & QueryResultRow>(
          `UPDATE auth_handoff_codes SET consumed_at = clock_timestamp()
            WHERE handoff_code_id = $1 AND user_id = $2 AND code_hash = $3 AND state_hash = $4
              AND consumed_at IS NULL AND expires_at > clock_timestamp() AND target = $5
            RETURNING consumed_at`,
          [handoffCodeId, userId, codeHash, stateHash, HANDOFF_TARGET_TASK_BOARD],
        );
        if (consumed.rowCount === 0) {
          throw new HandoffDenial('invalid_code', invalidCode(), { userId, handoffCodeId });
        }
        const role = mapRoleIdToRole(Number(userRow.role_id)) ?? String(userRow.role_id);
        const identity = authUserIdentityFromRow(userRow);
        await auditService.record(tx, {
          event: 'auth.handoff.exchanged',
          entityType: ENTITY,
          entityId: handoffCodeId,
          actorUserId: null,
          actorUsername: 'task-board',
          requestId: context.requestId,
          source: EXCHANGE_SOURCE,
          relatedUserId: userId,
          before: { consumed: false },
          after: { consumed: true, consumedAt: new Date(consumed.rows[0]!.consumed_at).toISOString() },
          metadata: { target: HANDOFF_TARGET_TASK_BOARD, userAgent: context.userAgent ?? null, ipAddress: context.ipAddress ?? null },
        });
        return {
          user: {
            id: String(userId),
            username: userRow.username,
            employeeId: identity.employeeId,
            fullName: identity.fullName,
            role,
          },
        };
      });
    } catch (error) {
      if (error instanceof HandoffDenial) {
        await this.auditExchangeDenied(error, context);
        throw error.apiError;
      }
      throw error;
    }
  }

  /** users FOR SHARE (the first lock): active, not a service account; the identity columns for the exchange answer. */
  private async lockActiveUser(
    tx: TransactionClient,
    userId: number,
    step: 'issue' | 'exchange',
    handoffCodeId?: number,
  ): Promise<{ username: string; role_id: string | number; employee_id: string | number | null; full_name: string | null }> {
    const result = await tx.query<{
      username: string; role_id: string | number; is_active: boolean; is_service_account: boolean;
      employee_id: string | number | null; full_name: string | null;
    } & QueryResultRow>(
      `SELECT u.username, u.role_id, u.is_active, u.is_service_account, u.employee_id, ${AUTH_USER_FULL_NAME_SQL} AS full_name
         FROM users u LEFT JOIN employees e ON e.employee_id = u.employee_id
        WHERE u.user_id = $1
        FOR SHARE OF u`,
      [userId],
    );
    const row = result.rows[0];
    if (!row || !row.is_active || row.is_service_account) {
      if (step === 'exchange') {
        throw new HandoffDenial('inactive_user', invalidCode(), { userId, handoffCodeId });
      }
      throw new HandoffDenial(row?.is_service_account ? 'service_account' : 'inactive_user',
        new ApiError(403, 'USER_INACTIVE', 'Пользователь отключён'), { userId });
    }
    return row;
  }

  /** Cleanup never delays the answer (the code's lifetime is short) and runs one at a time per process. */
  private scheduleCleanup(): void {
    if (this.cleanupRunning) return;
    this.cleanupRunning = true;
    void this.cleanupExpired().finally(() => { this.cleanupRunning = false; });
  }

  /** Best-effort, after the issuance commit: old rows in small batches, skipping rows another cleanup holds. */
  private async cleanupExpired(): Promise<void> {
    try {
      await this.database.query(
        `DELETE FROM auth_handoff_codes WHERE handoff_code_id IN (
           SELECT handoff_code_id FROM auth_handoff_codes
            WHERE expires_at < clock_timestamp() - interval '1 day'
            ORDER BY handoff_code_id LIMIT 500 FOR UPDATE SKIP LOCKED)`,
      );
    } catch {
      // cleanup never fails an issuance
    }
  }

  private async auditIssueDenied(user: CurrentUser, denial: HandoffDenial, context: HandoffRequestContext): Promise<void> {
    if (denial.reason === 'rate_limited' && !(await this.allowThrottledAudit('auth_handoff_issue_denied_audit', user.id))) {
      return;
    }
    await auditService.recordDenied(this.database, {
      event: 'auth.handoff.issue_denied',
      entityType: ENTITY,
      entityId: 'none',
      actorUserId: Number(user.id),
      actorUsername: user.username,
      actorRole: user.role,
      requestId: context.requestId,
      source: ISSUE_SOURCE,
      reason: denial.reason,
      relatedUserId: denial.details.userId ?? Number(user.id),
      metadata: { target: HANDOFF_TARGET_TASK_BOARD },
    });
  }

  private async auditExchangeDenied(denial: HandoffDenial, context: HandoffRequestContext): Promise<void> {
    await auditService.recordDenied(this.database, {
      event: 'auth.handoff.denied',
      entityType: ENTITY,
      entityId: denial.details.handoffCodeId ?? 'none',
      actorUserId: null,
      actorUsername: 'task-board',
      requestId: context.requestId,
      source: EXCHANGE_SOURCE,
      reason: denial.reason,
      relatedUserId: denial.details.userId ?? null,
      metadata: { target: HANDOFF_TARGET_TASK_BOARD, ipAddress: context.ipAddress ?? null },
    });
  }

  /** Refused secret: the caller is not authenticated (actor unknown); at most one row a minute. */
  private async auditUnauthorized(context: HandoffRequestContext): Promise<void> {
    if (!(await this.allowThrottledAudit('auth_handoff_unauthorized_audit', 'any'))) {
      this.suppressedUnauthorized += 1;
      return;
    }
    // refusals skipped by the throttle since the previous row (per process): a stream is told from a single mistake
    const suppressed = this.suppressedUnauthorized;
    this.suppressedUnauthorized = 0;
    await auditService.recordDenied(this.database, {
      event: 'auth.handoff.denied',
      entityType: ENTITY,
      entityId: 'none',
      actorUserId: null,
      actorUsername: 'unknown',
      requestId: context.requestId,
      source: EXCHANGE_SOURCE,
      reason: 'unauthorized',
      metadata: { target: HANDOFF_TARGET_TASK_BOARD, ipAddress: context.ipAddress ?? null, suppressedSinceLast: suppressed },
    });
  }

  private async allowThrottledAudit(feature: string, key: string): Promise<boolean> {
    try {
      await this.rateLimits.assertAllowed({
        rule: { feature, maxRequests: 1, windowMs: 60_000 },
        subject: { route: feature, resourceId: key },
      });
      return true;
    } catch {
      return false;
    }
  }
}

function sessionRevoked(): ApiError {
  return new ApiError(401, 'HANDOFF_SESSION_REVOKED', 'Сессия ERP завершена — войдите заново');
}
