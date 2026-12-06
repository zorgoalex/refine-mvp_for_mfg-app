import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../database/database.service';
import type { DatabaseClient, TransactionClient } from '../../../database/database.types';
import { sha256 } from './pg-bazis-agents-repository';

export const REGISTRATION_CODE_TTL_HOURS = 24;

/** Letters and digits that are not confused when read aloud or retyped (no 0/O, 1/I/L). */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** 20 characters of a 31-letter alphabet, in groups of five: about 99 bits. Shown once, stored as a SHA-256. */
export function newRegistrationCode(): string {
  const bytes = randomBytes(40);
  let code = '';
  for (let index = 0; code.length < 20 && index < bytes.length; index += 1) {
    // Rejection sampling: 248 is the largest multiple of 31 below 256, so every letter is equally likely.
    if (bytes[index]! < 248) code += CODE_ALPHABET[bytes[index]! % CODE_ALPHABET.length];
  }
  if (code.length < 20) return newRegistrationCode();
  return code.match(/.{5}/g)!.join('-');
}

export interface AgentAdminRow {
  agentId: string;
  machineName: string;
  /** The name a person gave the workplace; null — the technical name of the computer is shown. */
  displayName: string | null;
  managerUserId: number | null;
  mode: 'normal' | 'pause_delivery' | 'disabled';
  isNewWorkshop: boolean;
  configVersion: number;
  revokedAt: string | null;
}

const ADMIN_COLUMNS = `a.agent_id AS "agentId", a.machine_name AS "machineName", a.display_name AS "displayName",
  a.manager_user_id AS "managerUserId", a.mode, a.is_new_workshop AS "isNewWorkshop", a.config_version AS "configVersion", a.revoked_at AS "revokedAt"`;

const mapAdmin = (row: Record<string, unknown>): AgentAdminRow => ({
  ...(row as unknown as AgentAdminRow),
  managerUserId: row.managerUserId === null ? null : Number(row.managerUserId),
  configVersion: Number(row.configVersion),
});

const stringOrNull = (value: unknown): string | null => (typeof value === 'string' ? value.slice(0, 400) : null);

/** The agent writes `problems` freely; the screen gets plain strings only, whatever was sent. */
export function normalizeProblems(value: unknown): { code: string | null; orderKey: string | null; rootId: string | null; sinceUtc: string | null }[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null && !Array.isArray(item))
    .map((item) => ({ code: stringOrNull(item.code), orderKey: stringOrNull(item.orderKey), rootId: stringOrNull(item.rootId), sinceUtc: stringOrNull(item.sinceUtc) }));
}

export function normalizeQueue(value: unknown): Record<string, number> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1])));
}

/** What an administrator does with the agents: lists them, issues registration codes, switches one off. */
@Injectable()
export class PgBazisAgentsAdminRepository {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  transaction<T>(handler: (tx: TransactionClient) => Promise<T>): Promise<T> {
    return this.db.transaction(handler);
  }

  async list(): Promise<Record<string, unknown>[]> {
    const result = await this.db.query(
      `SELECT ${ADMIN_COLUMNS}, a.agent_version AS "agentVersion", a.registered_at AS "registeredAt",
              a.last_seen_at AS "lastSeenAt", a.revoked_reason AS "revokedReason", a.superseded_by AS "supersededBy",
              COALESCE(a.last_heartbeat->'problems', '[]'::jsonb) AS problems, a.last_heartbeat->'queue' AS queue,
              (SELECT COALESCE(NULLIF(btrim(u.full_name), ''), u.username::text) FROM users u WHERE u.user_id = a.manager_user_id) AS "managerName",
              COALESCE((SELECT jsonb_agg(jsonb_build_object('rootId', r.root_id, 'path', r.display_path, 'boundAt', r.bound_at)
                                         ORDER BY r.root_id)
                          FROM bazis_agent_roots r WHERE r.agent_id = a.agent_id AND r.released_at IS NULL), '[]'::jsonb) AS roots,
              (SELECT count(*) FROM bazis_saw_order_sources s
                WHERE s.agent_id = a.agent_id AND s.replaced_by_source_id IS NULL)::int AS "sourceCount"
         FROM bazis_agents a ORDER BY (a.revoked_at IS NOT NULL), lower(COALESCE(a.display_name, a.machine_name)), a.registered_at DESC`);
    return result.rows.map((row) => ({ ...row, managerUserId: row.managerUserId === null ? null : Number(row.managerUserId),
      problems: normalizeProblems(row.problems), queue: normalizeQueue(row.queue) }));
  }

  /** Codes that can still be used (the code itself is not stored and cannot be shown again). */
  async pendingCodes(): Promise<Record<string, unknown>[]> {
    const result = await this.db.query(
      `SELECT c.code_id AS "codeId", c.note, c.created_at AS "createdAt", c.expires_at AS "expiresAt",
              c.manager_user_id AS "managerUserId", c.is_new_workshop AS "isNewWorkshop"
         FROM bazis_agent_registration_codes c WHERE c.used_at IS NULL AND c.expires_at > now() ORDER BY c.created_at DESC`);
    return result.rows.map((row) => ({ ...row, codeId: Number(row.codeId),
      managerUserId: row.managerUserId === null ? null : Number(row.managerUserId) }));
  }

  async userExists(tx: DatabaseClient, userId: number): Promise<boolean> {
    const result = await tx.query(`SELECT 1 FROM users WHERE user_id = $1`, [userId]);
    return result.rows.length > 0;
  }

  async insertCode(
    tx: DatabaseClient,
    input: { code: string; managerUserId: number | null; isNewWorkshop: boolean; note: string | null; createdBy: number },
  ): Promise<{ codeId: number; expiresAt: string }> {
    const result = await tx.query<{ codeId: string; expiresAt: Date }>(
      `INSERT INTO bazis_agent_registration_codes (code_sha256, manager_user_id, is_new_workshop, note, created_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(hours => $6))
       RETURNING code_id AS "codeId", expires_at AS "expiresAt"`,
      [sha256(input.code), input.managerUserId, input.isNewWorkshop, input.note, input.createdBy, REGISTRATION_CODE_TTL_HOURS]);
    return { codeId: Number(result.rows[0]!.codeId), expiresAt: new Date(result.rows[0]!.expiresAt).toISOString() };
  }

  /** Sources this agent or the agents it replaced have ever created: their role was decided by the mark. */
  async hasSources(tx: DatabaseClient, agentId: string): Promise<boolean> {
    const result = await tx.query(`SELECT 1 FROM bazis_saw_order_sources WHERE agent_id = $1 LIMIT 1`, [agentId]);
    return result.rows.length > 0;
  }

  async lockAgent(tx: DatabaseClient, agentId: string): Promise<AgentAdminRow | null> {
    const result = await tx.query(`SELECT ${ADMIN_COLUMNS} FROM bazis_agents a WHERE a.agent_id = $1 FOR UPDATE`, [agentId]);
    return result.rows[0] ? mapAdmin(result.rows[0]) : null;
  }

  /** The key stops working on the next request; the catalogs are freed for another agent. */
  async revoke(tx: DatabaseClient, agentId: string, userId: number): Promise<void> {
    await tx.query(
      `UPDATE bazis_agents SET revoked_at = now(), revoked_by = $2, revoked_reason = 'manual' WHERE agent_id = $1`,
      [agentId, userId]);
    await tx.query(`UPDATE bazis_agent_roots SET released_at = now() WHERE agent_id = $1 AND released_at IS NULL`, [agentId]);
  }

  /** A changed mode is a new configuration version: the agent picks it up on its next poll. */
  async update(
    tx: DatabaseClient, agentId: string, patch: { mode?: AgentAdminRow['mode']; isNewWorkshop?: boolean; managerUserId?: number | null; displayName?: string | null },
  ): Promise<AgentAdminRow> {
    const result = await tx.query(
      `UPDATE bazis_agents a SET
         mode = COALESCE($2, a.mode),
         config_version = a.config_version + CASE WHEN $2 IS NOT NULL AND $2 <> a.mode THEN 1 ELSE 0 END,
         is_new_workshop = COALESCE($3, a.is_new_workshop),
         manager_user_id = CASE WHEN $4::boolean THEN $5 ELSE a.manager_user_id END,
         display_name = CASE WHEN $6::boolean THEN $7 ELSE a.display_name END
       WHERE a.agent_id = $1 RETURNING ${ADMIN_COLUMNS}`,
      [agentId, patch.mode ?? null, patch.isNewWorkshop ?? null, patch.managerUserId !== undefined, patch.managerUserId ?? null,
        patch.displayName !== undefined, patch.displayName ?? null]);
    return mapAdmin(result.rows[0]!);
  }
}
