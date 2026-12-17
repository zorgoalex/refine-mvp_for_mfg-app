// «Агенты чтения БД»: keys of external agents (plan v4.1 §§6.1, 16.6, 17.9, 18.1). Issue a key (shown once, only its
// SHA-256 is kept), revoke it, list the agents. Every command: the authorization state is share-locked, the actor's
// `db_reader.manage` is checked again on fresh data inside the transaction, the audit row is written in the same
// transaction; issuing a key is idempotent by Idempotency-Key and a repeat never shows the key again.
import { randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { auditService } from '../../common/audit/audit.service';
import { ApiError } from '../../common/errors/api-error';
import { DatabaseService } from '../../database/database.service';
import type { TransactionClient } from '../../database/database.types';
import { lockAuthorizationState } from '../../permissions/authorization-command-guard';
import {
  claimIdempotency, completeIdempotency, idempotencyActorId, idempotencyRequestHash,
} from '../../permissions/authorization-idempotency';
import type { CurrentUser } from '../../permissions/current-user';
import { loadEvaluationUserWith } from '../../permissions/user-authorization-snapshot';
import { sha256 } from './db-reader-agents';
import type { BackendEnv } from '../../config/env.validation';
import { DbReaderGatewayConfig, DbReaderGatewayService } from './db-reader-gateway';

export const DB_READER_SCREEN_SOURCE = 'db_reader_screen';
export const DB_READER_MANAGE_PERMISSION = 'db_reader.manage';
const AGENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DbReaderAgentDto {
  agentId: string;
  name: string;
  note: string | null;
  createdAt: string;
  createdBy: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  revokedReason: 'manual' | 'restore' | 'system' | null;
  /** Not revoked and of the current key epoch: its key opens the API now. */
  active: boolean;
}

/** The answer of «issue»: the key only on the first, real issue — a repeat of the same command never shows it. */
export interface DbReaderIssueResult {
  agent: DbReaderAgentDto;
  key: string | null;
}

const AGENT_SELECT = `SELECT a.agent_id::text AS "agentId", a.name, a.note, a.created_at AS "createdAt",
    cu.username AS "createdBy", a.last_used_at AS "lastUsedAt", a.revoked_at AS "revokedAt",
    ru.username AS "revokedBy", a.revoked_reason AS "revokedReason", a.key_epoch AS epoch
  FROM db_reader.agents a
  LEFT JOIN public.users cu ON cu.user_id = a.created_by
  LEFT JOIN public.users ru ON ru.user_id = a.revoked_by`;

const iso = (value: unknown): string | null => (value === null || value === undefined ? null : new Date(value as string).toISOString());

function toDto(row: Record<string, unknown>, epoch: string): DbReaderAgentDto {
  return {
    agentId: String(row.agentId),
    name: String(row.name),
    note: (row.note as string | null) ?? null,
    createdAt: iso(row.createdAt)!,
    createdBy: (row.createdBy as string | null) ?? null,
    lastUsedAt: iso(row.lastUsedAt),
    revokedAt: iso(row.revokedAt),
    revokedBy: (row.revokedBy as string | null) ?? null,
    revokedReason: (row.revokedReason as DbReaderAgentDto['revokedReason']) ?? null,
    active: row.revokedAt === null && Boolean(epoch) && row.epoch === epoch,
  };
}

/** 32 random bytes, base64url: 43 characters (the gateway accepts [A-Za-z0-9_-]{32,128}). */
export const newAgentKey = (): string => randomBytes(32).toString('base64url');

export function parseIssueBody(body: unknown): { name: string; note: string | null } {
  const raw = (body ?? {}) as { name?: unknown; note?: unknown };
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (name.length < 1 || name.length > 120) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Название агента — от 1 до 120 символов', { errors: [{ field: 'name', message: 'invalid' }] });
  }
  if (raw.note !== undefined && raw.note !== null && typeof raw.note !== 'string') {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Примечание — строка', { errors: [{ field: 'note', message: 'invalid' }] });
  }
  const note = typeof raw.note === 'string' && raw.note.trim() ? raw.note.trim() : null;
  if (note !== null && note.length > 500) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Примечание — до 500 символов', { errors: [{ field: 'note', message: 'invalid' }] });
  }
  return { name, note };
}

@Injectable()
export class DbReaderAdminService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(DbReaderGatewayConfig) private readonly gateway: DbReaderGatewayConfig,
    @Inject(DbReaderGatewayService) private readonly reads: DbReaderGatewayService,
    @Inject(ConfigService) private readonly config: ConfigService<BackendEnv, true>,
  ) {}

  /**
   * Under the share-locked authorization state: the actor's session is still active (a logout while the command waited
   * for the lock ends it — plan §17.9), the actor still holds the permission on fresh data.
   */
  private async assertStillAllowed(tx: TransactionClient, user: CurrentUser): Promise<void> {
    await assertSessionActive(tx, user, this.config.get('AUTH_SESSION_TTL_SECONDS', { infer: true }));
    const fresh = await loadEvaluationUserWith(tx, user.id);
    if (!fresh || !fresh.permissions.includes(DB_READER_MANAGE_PERMISSION)) {
      throw new ApiError(403, 'PERMISSION_DENIED', 'Нет права «Агенты чтения БД: ключи»', { requiredPermissions: [DB_READER_MANAGE_PERMISSION] });
    }
  }

  /** The inventory only for an active session that still holds the right (a logged-out token sees nothing). */
  async list(user: CurrentUser): Promise<{ agents: DbReaderAgentDto[]; apiEnabled: boolean }> {
    return this.db.transaction(async (tx) => {
      // same lock order as the commands: a role change waits for this read, or this read sees the change
      await lockAuthorizationState(tx, 'share');
      await this.assertStillAllowed(tx, user);
      const { rows } = await tx.query(`${AGENT_SELECT} ORDER BY a.revoked_at IS NOT NULL, a.created_at DESC`);
      return { agents: rows.map((row) => toDto(row, this.gateway.keyEpoch)), apiEnabled: this.gateway.enabled };
    });
  }

  async issue(user: CurrentUser, requestId: string, idempotencyKey: string, body: unknown): Promise<DbReaderIssueResult> {
    const input = parseIssueBody(body);
    const epoch = this.gateway.keyEpoch;
    if (!epoch) {
      throw new ApiError(409, 'DB_READER_NOT_CONFIGURED', 'Доступ агентов к базе не настроен на сервере (нет поколения ключей)');
    }
    return this.db.transaction(async (tx) => {
      await lockAuthorizationState(tx, 'share');
      const claim = {
        key: `db-reader-agent:${idempotencyKey}`, name: 'db_reader.agent.create', entityType: 'db_reader_agent', entityId: 'new',
        hash: idempotencyRequestHash('db_reader.agent.create', 'new', input), actorUserId: idempotencyActorId(user),
      };
      // the right and the session first: a repeat answers only to whoever may still issue keys
      await this.assertStillAllowed(tx, user);
      const replay = await claimIdempotency<DbReaderIssueResult>(tx, claim);
      if (replay !== null) return { agent: replay.agent, key: null };

      const key = newAgentKey();
      const agentId = randomUUID();
      await tx.query(
        `INSERT INTO db_reader.agents (agent_id, name, key_sha256, key_epoch, note, created_by) VALUES ($1, $2, $3, $4, $5, $6)`,
        [agentId, input.name, sha256(key), epoch, input.note, Number(user.id)],
      );
      // the key and its hash never reach the audit (field names avoid the words the log redaction keys on)
      await auditService.record(tx, {
        event: 'db_reader.agent.created', entityType: 'db_reader_agent', entityId: agentId,
        actorUserId: user.id, actorUsername: user.username, actorRole: user.role, requestId, source: DB_READER_SCREEN_SOURCE,
        before: null, after: { name: input.name, note: input.note, epoch, revoked: false },
        metadata: { correlationId: requestId },
      });
      const agent = await this.loadOne(tx, agentId);
      // the stored answer of a repeat carries no key
      await completeIdempotency(tx, claim.key, { agent, key: null } satisfies DbReaderIssueResult);
      return { agent, key };
    });
  }

  /** Idempotent: an agent already revoked answers as it is, without a new audit row. */
  async revoke(user: CurrentUser, requestId: string, agentId: string): Promise<DbReaderAgentDto> {
    if (!AGENT_ID.test(agentId)) throw new ApiError(404, 'NOT_FOUND', 'Агент не найден');
    let canonical: string | null = null;
    try {
      return await this.revokeInTransaction(user, requestId, agentId, (id) => { canonical = id; });
    } finally {
      // Running reads of this agent stop at once (plan §14.8) — after a committed revoke, on a repeat (the first
      // answer may have been lost) and also when the transaction threw: a COMMIT whose acknowledgement was lost may
      // still have revoked the key, and cutting a running read of an agent whose revoke failed costs only a retry.
      if (canonical) this.reads.cancelAgent(canonical);
    }
  }

  private async revokeInTransaction(user: CurrentUser, requestId: string, agentId: string,
    onFound: (canonicalId: string) => void): Promise<DbReaderAgentDto> {
    const result = await this.db.transaction(async (tx) => {
      await lockAuthorizationState(tx, 'share');
      await this.assertStillAllowed(tx, user);
      const { rows } = await tx.query<{ revoked_at: string | null; name: string; agent_id: string }>(
        'SELECT revoked_at, name, agent_id::text AS agent_id FROM db_reader.agents WHERE agent_id = $1 FOR UPDATE', [agentId]);
      if (!rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Агент не найден');
      // the canonical form (the URL may carry the id in upper case): audit, cancel and answer all use it
      const canonicalId = rows[0].agent_id;
      onFound(canonicalId);
      if (rows[0].revoked_at !== null) return { agent: await this.loadOne(tx, canonicalId), changed: false };
      await tx.query(
        `UPDATE db_reader.agents SET revoked_at = now(), revoked_by = $2, revoked_reason = 'manual' WHERE agent_id = $1`,
        [canonicalId, Number(user.id)]);
      await auditService.record(tx, {
        event: 'db_reader.agent.revoked', entityType: 'db_reader_agent', entityId: canonicalId,
        actorUserId: user.id, actorUsername: user.username, actorRole: user.role, requestId, source: DB_READER_SCREEN_SOURCE,
        before: { name: rows[0].name, revoked: false }, after: { name: rows[0].name, revoked: true, reason: 'manual' },
        metadata: { correlationId: requestId },
      });
      return { agent: await this.loadOne(tx, canonicalId), changed: true };
    });
    return result.agent;
  }

  private async loadOne(tx: TransactionClient, agentId: string): Promise<DbReaderAgentDto> {
    const { rows } = await tx.query(`${AGENT_SELECT} WHERE a.agent_id = $1`, [agentId]);
    return toDto(rows[0], this.gateway.keyEpoch);
  }
}

const UUID = AGENT_ID;

/** The session of the request is active: locked first, then judged by the clock after the lock wait (as the handoff). */
export async function assertSessionActive(tx: TransactionClient, user: CurrentUser, sessionTtlSeconds: number): Promise<void> {
  const revoked = () => new ApiError(401, 'AUTH_SESSION_REVOKED', 'Сессия завершена, войдите снова');
  if (!user.sessionId || !UUID.test(user.sessionId)) throw revoked();
  const locked = await tx.query('SELECT session_id FROM auth_sessions WHERE session_id = $1::uuid AND user_id = $2 FOR SHARE',
    [user.sessionId, Number(user.id)]);
  if (locked.rowCount === 0) throw revoked();
  const active = await tx.query(
    `SELECT 1 FROM auth_sessions
      WHERE session_id = $1::uuid AND user_id = $2 AND status = 'active' AND revoked_at IS NULL
        AND least(expires_at, created_at + ($3::int * interval '1 second')) > clock_timestamp()`,
    [user.sessionId, Number(user.id), sessionTtlSeconds]);
  if (active.rowCount === 0) throw revoked();
}
