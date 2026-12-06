import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../database/database.service';
import type { DatabaseClient, TransactionClient } from '../../../database/database.types';

export interface AgentRow {
  agentId: string;
  machineName: string;
  managerUserId: number | null;
  managerName: string | null;
  mode: 'normal' | 'pause_delivery' | 'disabled';
  configVersion: number;
  isNewWorkshop: boolean;
  revokedAt: string | null;
}

export interface RootInput {
  rootId: string;
  displayPath: string;
  machineName: string;
}

export const sha256 = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();

/** 32 random bytes; ERP keeps only the SHA-256, the value is returned once. */
export const newSecret = (): string => randomBytes(32).toString('base64url');

export function sameHash(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The key a physical catalog is bound to one agent by: a network path is the same folder for every computer, a
 * local path is the folder of one computer.
 */
export function rootBindingKey(root: RootInput): string {
  const path = root.displayPath.trim().replace(/[\\/]+$/, '').toLowerCase();
  return /^(\\\\|\/\/)/.test(path) ? `unc:${path.replace(/\//g, '\\')}` : `local:${root.machineName.trim().toLowerCase()}:${path}`;
}

const AGENT_COLUMNS = `a.agent_id AS "agentId", a.machine_name AS "machineName", a.manager_user_id AS "managerUserId",
  a.mode, a.config_version AS "configVersion", a.is_new_workshop AS "isNewWorkshop", a.revoked_at AS "revokedAt",
  (SELECT u.username FROM users u WHERE u.user_id = a.manager_user_id) AS "managerName"`;

const mapAgent = (row: Record<string, unknown>): AgentRow => ({
  ...(row as unknown as AgentRow),
  managerUserId: row.managerUserId === null ? null : Number(row.managerUserId),
  configVersion: Number(row.configVersion),
});

/** Agents on the managers' computers: registration, the catalogs they read, their state and events. */
@Injectable()
export class PgBazisAgentsRepository {
  constructor(@Inject(DatabaseService) readonly db: DatabaseService) {}

  transaction<T>(handler: (tx: TransactionClient) => Promise<T>): Promise<T> {
    return this.db.transaction(handler);
  }

  /** No cache: a revoked key stops working on the next request in every process. */
  async findBySecret(secret: string): Promise<AgentRow | null> {
    const hash = sha256(secret);
    const result = await this.db.query(`SELECT ${AGENT_COLUMNS}, a.secret_sha256 AS hash FROM bazis_agents a WHERE a.secret_sha256 = $1`, [hash]);
    const row = result.rows[0];
    return row && sameHash(row.hash as Buffer, hash) ? mapAgent(row) : null;
  }

  /**
   * Spends a one-time code and creates the agent. The same computer registering again (a reinstall) supersedes its
   * previous agent: that one is switched off and its catalogs are freed, otherwise the new agent would be refused
   * its own folders. The «новый цех» mark of the computer is inherited.
   */
  async register(
    tx: DatabaseClient, input: { code: string; machineName: string; agentVersion: string },
  ): Promise<{ agent: AgentRow; secret: string; supersededAgentIds: string[] } | null> {
    const code = await tx.query<{ codeId: string; managerUserId: string | null; isNewWorkshop: boolean }>(
      `SELECT code_id AS "codeId", manager_user_id AS "managerUserId", is_new_workshop AS "isNewWorkshop"
         FROM bazis_agent_registration_codes
        WHERE code_sha256 = $1 AND used_at IS NULL AND expires_at > now() FOR UPDATE`, [sha256(input.code)]);
    if (!code.rows[0]) return null;
    const previous = await tx.query<{ agentId: string; isNewWorkshop: boolean; managerUserId: string | null }>(
      `UPDATE bazis_agents SET revoked_at = now(), revoked_reason = 'superseded'
        WHERE lower(machine_name) = lower($1) AND revoked_at IS NULL
        RETURNING agent_id AS "agentId", is_new_workshop AS "isNewWorkshop", manager_user_id AS "managerUserId"`,
      [input.machineName]);
    const agentId = randomUUID();
    const secret = newSecret();
    const managerUserId = code.rows[0].managerUserId ?? previous.rows[0]?.managerUserId ?? null;
    await tx.query(
      // The name of this computer survives a new registration (a reinstalled utility, a revoked key): the new agent
      // takes what its latest predecessor has, a name taken back included.
      `INSERT INTO bazis_agents (agent_id, machine_name, manager_user_id, secret_sha256, is_new_workshop, agent_version, display_name)
       VALUES ($1, $2, $3, $4, $5, $6, (SELECT p.display_name FROM bazis_agents p
          WHERE lower(p.machine_name) = lower($2) ORDER BY p.registered_at DESC, p.agent_id DESC LIMIT 1))`,
      [agentId, input.machineName, managerUserId, sha256(secret), code.rows[0].isNewWorkshop || previous.rows.some((row) => row.isNewWorkshop), input.agentVersion]);
    const supersededAgentIds = previous.rows.map((row) => row.agentId);
    if (supersededAgentIds.length > 0) {
      await tx.query(`UPDATE bazis_agents SET superseded_by = $1 WHERE agent_id = ANY($2::uuid[])`, [agentId, supersededAgentIds]);
      await tx.query(`UPDATE bazis_agent_roots SET released_at = now() WHERE agent_id = ANY($1::uuid[]) AND released_at IS NULL`,
        [supersededAgentIds]);
    }
    await tx.query(`UPDATE bazis_agent_registration_codes SET used_at = now(), used_by_agent_id = $2 WHERE code_id = $1`,
      [code.rows[0].codeId, agentId]);
    const agent = await tx.query(`SELECT ${AGENT_COLUMNS} FROM bazis_agents a WHERE a.agent_id = $1`, [agentId]);
    return { agent: mapAgent(agent.rows[0]!), secret, supersededAgentIds };
  }

  /** Binds the catalogs to the agent; a catalog another working agent already reads is returned as rejected. */
  async bindRoots(tx: DatabaseClient, agentId: string, roots: readonly RootInput[]): Promise<string[]> {
    const rejected: string[] = [];
    for (const root of roots) {
      const key = rootBindingKey(root);
      const taken = await tx.query(
        `SELECT 1 FROM bazis_agent_roots WHERE binding_key = $1 AND released_at IS NULL AND agent_id <> $2`, [key, agentId]);
      if (taken.rows.length > 0) {
        rejected.push(root.rootId);
        continue;
      }
      await tx.query(
        `INSERT INTO bazis_agent_roots (agent_id, root_id, display_path, binding_key) VALUES ($1, $2, $3, $4)
         ON CONFLICT (agent_id, root_id) DO UPDATE SET display_path = EXCLUDED.display_path,
                                                       binding_key = EXCLUDED.binding_key, released_at = NULL`,
        [agentId, root.rootId, root.displayPath, key]);
    }
    return rejected;
  }

  async hasRoot(client: DatabaseClient, agentId: string, rootId: string): Promise<boolean> {
    const result = await client.query(
      `SELECT 1 FROM bazis_agent_roots WHERE agent_id = $1 AND root_id = $2 AND released_at IS NULL`, [agentId, rootId]);
    return result.rows.length > 0;
  }

  async touch(agentId: string, agentVersion: string | null, heartbeat?: Record<string, unknown>): Promise<void> {
    await this.db.query(
      `UPDATE bazis_agents SET last_seen_at = now(), agent_version = COALESCE($2, agent_version),
                               last_heartbeat = COALESCE($3::jsonb, last_heartbeat) WHERE agent_id = $1`,
      [agentId, agentVersion, heartbeat ? JSON.stringify(heartbeat) : null]);
  }

  /**
   * Records an agent event once. Dedup is by the Idempotency-Key header — X-Request-Id is new on every attempt.
   * Returns the stored response of a repeat, `conflict` when the same key carries another content.
   */
  async recordEvent(
    tx: DatabaseClient,
    input: { agentId: string; rootId: string; orderKey: string; idempotencyKey: string; eventId: string;
      type: 'source_removed' | 'source_restored' | 'parse_failed'; occurredAt: Date; errorCode: string | null;
      payloadSha256: string; requestId: string },
  ): Promise<{ outcome: 'repeat' | 'conflict' } | { outcome: 'recorded'; applied: boolean; sourceOrderId: number | null; sourceId: number | null }> {
    const existing = await tx.query<{ payloadSha256: string }>(
      `SELECT payload_sha256 AS "payloadSha256" FROM bazis_saw_order_events
        WHERE agent_id = $1 AND idempotency_key = $2 FOR UPDATE`, [input.agentId, input.idempotencyKey]);
    if (existing.rows[0]) {
      return { outcome: existing.rows[0].payloadSha256 === input.payloadSha256 ? 'repeat' : 'conflict' };
    }
    let applied = false;
    if (input.type !== 'parse_failed') {
      // The folder state lives by the contract key and exists before the order does. Only an event newer than the
      // stored one changes it: a late older event is kept in the journal and rolls nothing back.
      const state = input.type === 'source_removed' ? 'removed' : 'present';
      const result = await tx.query(
        `INSERT INTO bazis_saw_source_states AS st (agent_id, root_id, order_key, state, state_occurred_at, state_event_id)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (agent_id, root_id, order_key) DO UPDATE
            SET state = EXCLUDED.state, state_occurred_at = EXCLUDED.state_occurred_at,
                state_event_id = EXCLUDED.state_event_id, updated_at = now()
          WHERE (st.state_occurred_at, st.state_event_id) < (EXCLUDED.state_occurred_at, EXCLUDED.state_event_id)
         RETURNING 1`,
        [input.agentId, input.rootId, input.orderKey, state, input.occurredAt, input.eventId]);
      applied = result.rows.length > 0;
    }
    await tx.query(
      `INSERT INTO bazis_saw_order_events (agent_id, root_id, order_key, idempotency_key, event_id, event_type,
                                           occurred_at, error_code, payload_sha256, response, applied, request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, '{}'::jsonb, $10, $11)`,
      [input.agentId, input.rootId, input.orderKey, input.idempotencyKey, input.eventId, input.type, input.occurredAt,
        input.errorCode, input.payloadSha256, applied, input.requestId]);
    const source = await tx.query<{ sourceId: string; orderId: string }>(
      `SELECT bazis_saw_order_source_id AS "sourceId", bazis_saw_order_id AS "orderId" FROM bazis_saw_order_sources
        WHERE agent_id = $1 AND root_id = $2 AND order_key = $3`, [input.agentId, input.rootId, input.orderKey]);
    return { outcome: 'recorded', applied,
      sourceOrderId: source.rows[0] ? Number(source.rows[0].orderId) : null,
      sourceId: source.rows[0] ? Number(source.rows[0].sourceId) : null };
  }
}
