import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { auditService } from '../../../common/audit/audit.service';
import { DatabaseService } from '../../../database/database.service';
import type { DatabaseClient, TransactionClient } from '../../../database/database.types';
import type { ParsedLabelPrintEvent } from '../domain/label-print-event';
import type { ParsedXbirRead } from '../domain/label-print-xbir-read';

export const LABEL_PRINT_AGENT_AUDIT_SOURCE = 'label_print_agent';
export const LABEL_PRINT_SCREEN_SOURCE = 'label_print_screen';

export interface LabelPrintAgentRow {
  agentId: string;
  stationId: number;
  stationCode: string;
  stationTitle: string;
  machineName: string;
  mode: 'enabled' | 'disabled';
  revokedAt: string | null;
}

/** Who the request acts as inside the agent API. Always taken from the key, never from the request. */
export interface LabelPrintAgentContext extends LabelPrintAgentRow {
  requestId: string;
}

export type LabelPrintActor =
  | { kind: 'agent'; agent: LabelPrintAgentContext }
  | { kind: 'user'; userId: number; username: string; role: string; requestId: string }
  | { kind: 'system'; requestId: string };

export interface LabelPrintAuditInput {
  event: string;
  entityType: 'label_print_agent' | 'label_print_station' | 'label_print_registration_code';
  entityId: string | number;
  actor: LabelPrintActor;
  source: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  metadata?: Record<string, unknown>;
  dims?: { agentId?: string | null; stationId?: number | null; codeId?: number | null; eventId?: string | null };
}

export const sha256 = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();

/** 32 random bytes; ERP keeps only the SHA-256, the value is returned once. */
export const newSecret = (): string => randomBytes(32).toString('base64url');

const sameHash = (a: Buffer, b: Buffer): boolean => a.length === b.length && timingSafeEqual(a, b);

const AGENT_COLUMNS = `a.agent_id AS "agentId", a.station_id AS "stationId", s.code AS "stationCode", s.title AS "stationTitle",
  a.machine_name AS "machineName", a.mode, a.revoked_at AS "revokedAt"`;

const mapAgent = (row: Record<string, unknown>): LabelPrintAgentRow => ({
  ...(row as unknown as LabelPrintAgentRow), stationId: Number(row.stationId),
});

export type StoreOutcome = 'stored' | 'repeat' | 'conflict';

/** The agent side: the key, the registration, the heartbeat, the configuration and the event journal. */
@Injectable()
export class PgLabelPrintAgentsRepository {
  constructor(@Inject(DatabaseService) readonly db: DatabaseService) {}

  transaction<T>(handler: (tx: TransactionClient) => Promise<T>): Promise<T> {
    // What a batch reads after it waited for the station must be what the others have committed meanwhile.
    return this.db.transaction(handler, { isolation: 'read committed' });
  }

  /** No cache: a revoked key stops working on the next request in every process. */
  async findBySecret(secret: string): Promise<LabelPrintAgentRow | null> {
    const hash = sha256(secret);
    const result = await this.db.query(
      `SELECT ${AGENT_COLUMNS}, a.secret_sha256 AS hash
         FROM label_print_agents a JOIN label_print_stations s USING (station_id) WHERE a.secret_sha256 = $1`, [hash]);
    const row = result.rows[0];
    return row && sameHash(row.hash as Buffer, hash) ? mapAgent(row) : null;
  }

  /**
   * Spends a one-time code and creates the agent of the station the code was issued for. A station has one working
   * agent: registering again (a reinstall) supersedes the previous one. Events stay with the station, so what the
   * new agent sends again is recognised as a repeat.
   */
  async register(
    tx: DatabaseClient, input: { code: string; machineName: string; agentVersion: string },
  ): Promise<{ agent: LabelPrintAgentRow; secret: string; supersededAgentIds: string[]; codeId: number } | null> {
    const code = await tx.query<{ codeId: string; stationId: string }>(
      `SELECT code_id AS "codeId", station_id AS "stationId" FROM label_print_registration_codes
        WHERE code_sha256 = $1 AND used_at IS NULL AND expires_at > now() FOR UPDATE`, [sha256(input.code)]);
    if (!code.rows[0]) return null;
    const stationId = Number(code.rows[0].stationId);
    // The station row is the lock two registrations of one station queue on.
    await tx.query(`SELECT 1 FROM label_print_stations WHERE station_id = $1 FOR UPDATE`, [stationId]);
    const previous = await tx.query<{ agentId: string }>(
      `UPDATE label_print_agents SET revoked_at = now(), revoked_reason = 'superseded'
        WHERE station_id = $1 AND revoked_at IS NULL RETURNING agent_id AS "agentId"`, [stationId]);
    const agentId = randomUUID();
    const secret = newSecret();
    await tx.query(
      `INSERT INTO label_print_agents (agent_id, station_id, machine_name, secret_sha256, agent_version)
       VALUES ($1, $2, $3, $4, $5)`, [agentId, stationId, input.machineName, sha256(secret), input.agentVersion]);
    const supersededAgentIds = previous.rows.map((row) => row.agentId);
    if (supersededAgentIds.length > 0) {
      await tx.query(`UPDATE label_print_agents SET superseded_by = $1 WHERE agent_id = ANY($2::uuid[])`, [agentId, supersededAgentIds]);
    }
    await tx.query(`UPDATE label_print_registration_codes SET used_at = now(), used_by_agent_id = $2 WHERE code_id = $1`,
      [code.rows[0].codeId, agentId]);
    const agent = await tx.query(
      `SELECT ${AGENT_COLUMNS} FROM label_print_agents a JOIN label_print_stations s USING (station_id) WHERE a.agent_id = $1`, [agentId]);
    return { agent: mapAgent(agent.rows[0]!), secret, supersededAgentIds, codeId: Number(code.rows[0].codeId) };
  }

  async heartbeat(agentId: string, agentVersion: string | null, heartbeat: Record<string, unknown>): Promise<void> {
    await this.db.query(
      `UPDATE label_print_agents SET last_seen_at = now(), last_heartbeat_at = now(),
                                     agent_version = COALESCE($2, agent_version), last_heartbeat = $3::jsonb
        WHERE agent_id = $1`, [agentId, agentVersion, JSON.stringify(heartbeat)]);
  }

  async touch(agentId: string, agentVersion: string | null): Promise<void> {
    await this.db.query(
      `UPDATE label_print_agents SET last_seen_at = now(), agent_version = COALESCE($2, agent_version) WHERE agent_id = $1`,
      [agentId, agentVersion]);
  }

  async configuration(agentId: string): Promise<{ version: number; mode: 'enabled' | 'disabled'; settings: Record<string, unknown> }> {
    const result = await this.db.query<{ version: number; mode: 'enabled' | 'disabled'; settings: Record<string, unknown> }>(
      `SELECT s.config_version AS version, a.mode, s.config AS settings
         FROM label_print_agents a JOIN label_print_stations s USING (station_id) WHERE a.agent_id = $1`, [agentId]);
    const row = result.rows[0]!;
    return { version: Number(row.version), mode: row.mode, settings: row.settings };
  }

  /**
   * The first statement of the transaction of a batch: batches of one station go one after another (an event id is
   * unique across two tables, which no constraint can hold), other stations are not held up. The lock order — the
   * station, then the agent — is that of a registration and of a pause. The agent is read again under the lock: it may
   * have been paused or superseded after the guard let the request in.
   */
  async lockForIntake(tx: DatabaseClient, agent: LabelPrintAgentContext): Promise<'open' | 'paused' | 'revoked'> {
    await tx.query(`SELECT 1 FROM label_print_stations WHERE station_id = $1 FOR NO KEY UPDATE`, [agent.stationId]);
    const result = await tx.query<{ mode: string; revoked: boolean }>(
      `SELECT mode, revoked_at IS NOT NULL AS revoked FROM label_print_agents WHERE agent_id = $1`, [agent.agentId]);
    const row = result.rows[0];
    return !row || row.revoked ? 'revoked' : row.mode === 'disabled' ? 'paused' : 'open';
  }

  /** The hash an event id of the station is already stored with, in either table. Only under `lockForIntake`. */
  private async storedHash(tx: DatabaseClient, stationId: number, eventId: string, table: 'label_print_events' | 'label_print_xbir_reads'): Promise<string | null> {
    const result = await tx.query<{ hash: string }>(
      `SELECT payload_sha256 AS hash FROM ${table} WHERE station_id = $1 AND event_id = $2`, [stationId, eventId]);
    return result.rows[0]?.hash ?? null;
  }

  /** Stores one snapshot of an order folder; the outcomes are those of `storeEvent`. Only under `lockForIntake`. */
  async storeXbirRead(tx: DatabaseClient, agent: LabelPrintAgentContext, read: ParsedXbirRead): Promise<StoreOutcome> {
    if (await this.storedHash(tx, agent.stationId, read.eventId, 'label_print_events') !== null) return 'conflict';
    const inserted = await tx.query(
      `INSERT INTO label_print_xbir_reads (station_id, event_id, agent_id, payload_sha256, occurred_at, request_id, order_folder, maps, ambiguous)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
       ON CONFLICT (station_id, event_id) DO NOTHING RETURNING 1`,
      [agent.stationId, read.eventId, agent.agentId, read.payloadSha256, read.occurredAt, agent.requestId, read.orderFolder,
        JSON.stringify(read.maps), read.ambiguous]);
    if (inserted.rows.length > 0) return 'stored';
    return await this.storedHash(tx, agent.stationId, read.eventId, 'label_print_xbir_reads') === read.payloadSha256 ? 'repeat' : 'conflict';
  }

  /**
   * Stores one event of the station. Only under `lockForIntake`. `stored`: a new row; `repeat`: the station already has this id with the same
   * content; `conflict`: the same id with another content or as a snapshot of a folder — nothing is
   * changed. Two concurrent batches with the same event queue on the station: the second one sees the row of the first
   * and reports a repeat.
   */
  async storeEvent(tx: DatabaseClient, agent: LabelPrintAgentContext, event: ParsedLabelPrintEvent): Promise<StoreOutcome> {
    if (await this.storedHash(tx, agent.stationId, event.eventId, 'label_print_xbir_reads') !== null) return 'conflict';
    const inserted = await tx.query(
      `INSERT INTO label_print_events (station_id, event_id, agent_id, payload_sha256, event_type, occurred_at, request_id,
                                       payload, print_job_id, printer, order_folder, map_folder, label_no, part_guid,
                                       reprint_no, xbir_file_name, xbir_sha256)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13, $14, $15, $16, $17)
       ON CONFLICT (station_id, event_id) DO NOTHING RETURNING 1`,
      [agent.stationId, event.eventId, agent.agentId, event.payloadSha256, event.type, event.occurredAt, agent.requestId,
        JSON.stringify(event.payload), event.printJobId, event.printer, event.orderFolder, event.mapFolder, event.labelNo,
        event.partGuid, event.reprintNo, event.xbirFileName, event.xbirSha256]);
    if (inserted.rows.length > 0) return 'stored';
    return await this.storedHash(tx, agent.stationId, event.eventId, 'label_print_events') === event.payloadSha256 ? 'repeat' : 'conflict';
  }

  /** The audit row and its normalized dimensions, in the transaction of the change. Keys and codes never get here. */
  async audit(tx: DatabaseClient, input: LabelPrintAuditInput): Promise<string> {
    const actor = input.actor;
    const requestId = actor.kind === 'agent' ? actor.agent.requestId : actor.requestId;
    const auditId = await auditService.record(tx, {
      event: input.event,
      entityType: input.entityType,
      entityId: input.entityId,
      actorUserId: actor.kind === 'user' ? actor.userId : null,
      actorUsername: actor.kind === 'agent' ? `label-print-agent:${actor.agent.stationCode}` : actor.kind === 'user' ? actor.username : null,
      actorRole: actor.kind === 'user' ? actor.role : null,
      requestId,
      source: input.source,
      before: input.before ?? null,
      after: input.after ?? null,
      diff: null,
      metadata: { ...(input.metadata ?? {}), correlationId: requestId },
    });
    await tx.query(
      `INSERT INTO label_print_audit_links (audit_id, actor_kind, agent_id, station_id, code_id, event_id, request_id, correlation_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7)`,
      [auditId, actor.kind, input.dims?.agentId ?? (actor.kind === 'agent' ? actor.agent.agentId : null),
        input.dims?.stationId ?? (actor.kind === 'agent' ? actor.agent.stationId : null),
        input.dims?.codeId ?? null, input.dims?.eventId ?? null, requestId]);
    return auditId;
  }
}
