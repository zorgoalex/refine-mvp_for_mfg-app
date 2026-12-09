import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../database/database.service';
import type { DatabaseClient, TransactionClient } from '../../../database/database.types';
import { isStationOffline, type LabelPrintEventType, type StationConfig } from '../domain/label-print-event';
import { sha256 } from './pg-label-print-agents-repository';

export const LABEL_PRINT_REGISTRATION_CODE_TTL_HOURS = 24;

/** Letters and digits that are not confused when read aloud or retyped (no 0/O, 1/I/L). */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** 20 characters of a 31-letter alphabet, in groups of five: about 99 bits. Shown once, stored as a SHA-256. */
export function newLabelPrintRegistrationCode(): string {
  const bytes = randomBytes(40);
  let code = '';
  for (let index = 0; code.length < 20 && index < bytes.length; index += 1) {
    // Rejection sampling: 248 is the largest multiple of 31 below 256, so every letter is equally likely.
    if (bytes[index]! < 248) code += CODE_ALPHABET[bytes[index]! % CODE_ALPHABET.length];
  }
  if (code.length < 20) return newLabelPrintRegistrationCode();
  return code.match(/.{5}/g)!.join('-');
}

export interface LabelPrintEventsQuery {
  page: number;
  pageSize: number;
  dateFrom: string | null;
  dateTo: string | null;
  /** Minutes ahead of UTC of the reader: a day on the screen is the reader's day. */
  tzOffset: number;
  types: LabelPrintEventType[];
  stationId: number | null;
  /** Part of the order folder name. */
  q: string | null;
}

export interface StationRow {
  stationId: number;
  code: string;
  title: string;
  config: StationConfig;
  configVersion: number;
}

const escapeLike = (value: string): string => value.replace(/[\\%_]/g, (char) => `\\${char}`);

/**
 * A «job without a label» the utility has later found the label of: a `label_printed` of the same station names it
 * in `supersedesEventId` (labels recovered after the fact, utility 0.3.5+). The field is read from the event as it
 * was sent, so events stored before ERP knew the field count too. Only a value in the form of a UUID counts: the
 * field is not checked at the intake, and the condition must repeat the predicate of the index
 * idx_label_print_events_supersedes word for word (a longer value would not fit a B-tree entry).
 */
const SUPERSEDED_JOB = `(e.event_type = 'job_without_label' AND EXISTS (
    SELECT 1 FROM label_print_events r
     WHERE r.station_id = e.station_id AND r.event_type = 'label_printed'
       AND r.payload->>'supersedesEventId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       AND lower(r.payload->>'supersedesEventId') = e.event_id::text))`;

/** The utility marks a label it recovered after the fact with the way it was recovered (`recovered`, a string). */
const RECOVERED_LABEL = `(e.event_type = 'label_printed' AND COALESCE(jsonb_typeof(e.payload->'recovered') = 'string', false))`;

/**
 * Conditions shared by the journal and the daily totals. A replaced «job without a label» is in neither: the label
 * that replaced it is. `occurred_at` is compared as the reader's local day:
 * the UTC wall time plus the reader's offset. `AT TIME ZONE 'UTC'` matters — without it the cast to date would add
 * the time zone of the database session (Asia/Almaty on the servers) on top of the reader's offset.
 */
function eventFilters(query: Pick<LabelPrintEventsQuery, 'dateFrom' | 'dateTo' | 'tzOffset' | 'types' | 'stationId' | 'q'>): { where: string; params: unknown[] } {
  // The offset is always parameter $1 and always typed, whether or not a date bound uses it.
  const params: unknown[] = [query.tzOffset];
  const conditions: string[] = ['$1::int IS NOT NULL', `NOT ${SUPERSEDED_JOB}`];
  const local = `((e.occurred_at AT TIME ZONE 'UTC') + make_interval(mins => $1::int))::date`;
  if (query.dateFrom) conditions.push(`${local} >= $${params.push(query.dateFrom)}::date`);
  if (query.dateTo) conditions.push(`${local} <= $${params.push(query.dateTo)}::date`);
  if (query.types.length > 0) conditions.push(`e.event_type = ANY($${params.push(query.types)}::text[])`);
  if (query.stationId !== null) conditions.push(`e.station_id = $${params.push(query.stationId)}`);
  if (query.q) conditions.push(`e.order_folder ILIKE $${params.push(`%${escapeLike(query.q)}%`)} ESCAPE '\\'`);
  return { where: `WHERE ${conditions.join(' AND ')}`, params };
}

const stationOf = (row: Record<string, unknown>): StationRow => ({
  stationId: Number(row.stationId), code: row.code as string, title: row.title as string,
  config: (row.config ?? {}) as StationConfig, configVersion: Number(row.configVersion),
});

const STATION_COLUMNS = `s.station_id AS "stationId", s.code, s.title, s.config, s.config_version AS "configVersion"`;

/** What the screen reads and what an administrator does with the stations and their agents. */
@Injectable()
export class PgLabelPrintReadRepository {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  transaction<T>(handler: (tx: TransactionClient) => Promise<T>): Promise<T> {
    return this.db.transaction(handler);
  }

  /** The journal, newest first. The part fields come from the event as the agent sent it. */
  async events(query: LabelPrintEventsQuery): Promise<{ total: number; items: Record<string, unknown>[] }> {
    const { where, params } = eventFilters(query);
    const total = await this.db.query<{ total: string }>(`SELECT count(*) AS total FROM label_print_events e ${where}`, params);
    const limit = params.push(query.pageSize);
    const offset = params.push((query.page - 1) * query.pageSize);
    const result = await this.db.query(
      `SELECT e.event_id AS "eventId", e.station_id AS "stationId", s.code AS "stationCode", s.title AS "stationTitle",
              e.event_type AS "type", e.occurred_at AS "occurredAt", e.received_at AS "receivedAt",
              e.print_job_id AS "printJobId", e.printer, e.order_folder AS "orderFolder", e.map_folder AS "mapFolder",
              e.label_no AS "labelNo", e.part_guid AS "partGuid", e.reprint_no AS "reprintNo",
              e.xbir_file_name AS "xbirFileName", (e.xbir_sha256 IS NOT NULL) AS "hasXbirHash",
              e.payload->'part'->>'partName' AS "partName", e.payload->'part'->>'position' AS "position",
              e.payload->'part'->>'material' AS "material", e.payload->'part'->>'product' AS "product",
              e.payload->'part'->'length' AS "length", e.payload->'part'->'width' AS "width",
              e.payload->'part'->'thickness' AS "thickness",
              e.payload->'labelsInJob' AS "labelsInJob", e.payload->'indexInJob' AS "indexInJob",
              e.payload->>'level' AS "level",
              ${RECOVERED_LABEL} AS "recovered",
              CASE WHEN e.event_type = 'shift_closed' THEN e.payload ELSE NULL END AS "shift"
         FROM label_print_events e JOIN label_print_stations s USING (station_id)
         ${where}
        ORDER BY e.occurred_at DESC, e.event_id
        LIMIT $${limit} OFFSET $${offset}`, params);
    return {
      total: Number(total.rows[0]?.total ?? 0),
      items: result.rows.map((row) => ({ ...row, stationId: Number(row.stationId),
        printJobId: row.printJobId === null ? null : Number(row.printJobId) })),
    };
  }

  /** Totals by the reader's day, counted from the events themselves (the agent's `shift_closed` is only a summary). */
  async daily(query: Pick<LabelPrintEventsQuery, 'dateFrom' | 'dateTo' | 'tzOffset' | 'stationId'>): Promise<Record<string, unknown>[]> {
    const { where, params } = eventFilters({ ...query, types: [], q: null });
    const result = await this.db.query(
      `SELECT to_char(((e.occurred_at AT TIME ZONE 'UTC') + make_interval(mins => $1::int))::date, 'YYYY-MM-DD') AS day,
              e.station_id AS "stationId",
              count(*) FILTER (WHERE e.event_type = 'label_printed')::int AS "labelsPrinted",
              count(*) FILTER (WHERE e.event_type = 'label_printed' AND COALESCE(e.reprint_no, 0) > 0)::int AS "reprints",
              count(*) FILTER (WHERE e.event_type = 'label_printed' AND e.xbir_sha256 IS NULL)::int AS "labelsWithoutXbirHash",
              count(*) FILTER (WHERE ${RECOVERED_LABEL})::int AS "labelsRecovered",
              count(DISTINCT e.order_folder) FILTER (WHERE e.event_type = 'label_printed')::int AS "orderFolders",
              count(*) FILTER (WHERE e.event_type = 'job_without_label')::int AS "jobsWithoutLabel",
              count(*) FILTER (WHERE e.event_type = 'label_opened_not_printed')::int AS "labelsOpenedNotPrinted",
              count(*) FILTER (WHERE e.event_type = 'print_error')::int AS "printErrors",
              min(e.occurred_at) FILTER (WHERE e.event_type = 'label_printed') AS "firstPrintAt",
              max(e.occurred_at) FILTER (WHERE e.event_type = 'label_printed') AS "lastPrintAt"
         FROM label_print_events e ${where}
        GROUP BY 1, 2 ORDER BY 1 DESC, 2`, params);
    return result.rows.map((row) => ({ ...row, stationId: Number(row.stationId) }));
  }

  /** Stations with their working agent and whether it is on line. The heartbeat is the agent's own free report. */
  async stations(now: Date): Promise<Record<string, unknown>[]> {
    const result = await this.db.query(
      `SELECT ${STATION_COLUMNS}, a.agent_id AS "agentId", a.machine_name AS "machineName", a.mode,
              a.agent_version AS "agentVersion", a.last_heartbeat_at AS "lastHeartbeatAt", a.registered_at AS "registeredAt",
              a.last_heartbeat->>'state' AS "state", a.last_heartbeat->>'stateReason' AS "stateReason",
              a.last_heartbeat->'queueLength' AS "queueLength", a.last_heartbeat->'quarantined' AS "quarantined",
              a.last_heartbeat->>'agentTime' AS "agentTime", a.last_heartbeat->'clockSkewSeconds' AS "clockSkewSeconds",
              (SELECT max(e.occurred_at) FROM label_print_events e WHERE e.station_id = s.station_id) AS "lastEventAt"
         FROM label_print_stations s
         LEFT JOIN label_print_agents a ON a.station_id = s.station_id AND a.revoked_at IS NULL
        ORDER BY lower(s.code)`);
    return result.rows.map((row) => ({
      ...row, stationId: Number(row.stationId), configVersion: Number(row.configVersion),
      queueLength: typeof row.queueLength === 'number' ? row.queueLength : null,
      quarantined: typeof row.quarantined === 'number' ? row.quarantined : null,
      // The utility's own measurement against the `Date` of ERP answers (0.3.3+); above zero — its clock is behind.
      clockSkewSeconds: typeof row.clockSkewSeconds === 'number' && Number.isFinite(row.clockSkewSeconds) ? row.clockSkewSeconds : null,
      state: typeof row.state === 'string' ? row.state.slice(0, 50) : null,
      stateReason: typeof row.stateReason === 'string' ? row.stateReason.slice(0, 1000) : null,
      offline: row.agentId === null ? null : isStationOffline(row.lastHeartbeatAt as Date | null, now),
    }));
  }

  /** Every agent a station ever had, the working one first. */
  async agents(): Promise<Record<string, unknown>[]> {
    const result = await this.db.query(
      `SELECT a.agent_id AS "agentId", a.station_id AS "stationId", a.machine_name AS "machineName", a.mode,
              a.agent_version AS "agentVersion", a.registered_at AS "registeredAt", a.last_seen_at AS "lastSeenAt",
              a.last_heartbeat_at AS "lastHeartbeatAt", a.revoked_at AS "revokedAt", a.revoked_reason AS "revokedReason",
              a.superseded_by AS "supersededBy"
         FROM label_print_agents a ORDER BY (a.revoked_at IS NOT NULL), a.registered_at DESC`);
    return result.rows.map((row) => ({ ...row, stationId: Number(row.stationId) }));
  }

  /** Codes that can still be used (the code itself is not stored and cannot be shown again). */
  async pendingCodes(): Promise<Record<string, unknown>[]> {
    const result = await this.db.query(
      `SELECT c.code_id AS "codeId", c.station_id AS "stationId", c.note, c.created_at AS "createdAt", c.expires_at AS "expiresAt"
         FROM label_print_registration_codes c WHERE c.used_at IS NULL AND c.expires_at > now() ORDER BY c.created_at DESC`);
    return result.rows.map((row) => ({ ...row, codeId: Number(row.codeId), stationId: Number(row.stationId) }));
  }

  /** Null when the code is taken (compared without case). */
  async insertStation(tx: DatabaseClient, input: { code: string; title: string; createdBy: number }): Promise<StationRow | null> {
    const result = await tx.query(
      `INSERT INTO label_print_stations AS s (code, title, created_by) VALUES ($1, $2, $3)
       ON CONFLICT (lower(code)) DO NOTHING RETURNING ${STATION_COLUMNS}`, [input.code, input.title, input.createdBy]);
    return result.rows[0] ? stationOf(result.rows[0]) : null;
  }

  async lockStation(tx: DatabaseClient, stationId: number): Promise<StationRow | null> {
    const result = await tx.query(`SELECT ${STATION_COLUMNS} FROM label_print_stations s WHERE s.station_id = $1 FOR UPDATE`, [stationId]);
    return result.rows[0] ? stationOf(result.rows[0]) : null;
  }

  /**
   * Any change — the title or the settings — is a new version: the agent picks the settings up on its next poll,
   * and a form opened before the change is refused by the version it carries.
   */
  async updateStation(tx: DatabaseClient, stationId: number, patch: { title?: string; config?: StationConfig }): Promise<StationRow> {
    const result = await tx.query(
      `UPDATE label_print_stations s SET
         title = COALESCE($2, s.title),
         config = COALESCE($3::jsonb, s.config),
         config_version = s.config_version + CASE WHEN ($3::jsonb IS NOT NULL AND $3::jsonb <> s.config)
                                                    OR ($2::text IS NOT NULL AND $2::text <> s.title) THEN 1 ELSE 0 END
       WHERE s.station_id = $1 RETURNING ${STATION_COLUMNS}`,
      [stationId, patch.title ?? null, patch.config ? JSON.stringify(patch.config) : null]);
    return stationOf(result.rows[0]!);
  }

  async insertCode(
    tx: DatabaseClient, input: { code: string; stationId: number; note: string | null; createdBy: number },
  ): Promise<{ codeId: number; expiresAt: string }> {
    const result = await tx.query<{ codeId: string; expiresAt: Date }>(
      `INSERT INTO label_print_registration_codes (code_sha256, station_id, note, created_by, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(hours => $5))
       RETURNING code_id AS "codeId", expires_at AS "expiresAt"`,
      [sha256(input.code), input.stationId, input.note, input.createdBy, LABEL_PRINT_REGISTRATION_CODE_TTL_HOURS]);
    return { codeId: Number(result.rows[0]!.codeId), expiresAt: new Date(result.rows[0]!.expiresAt).toISOString() };
  }

  /** Locks the station of the agent and the agent, and returns the agent as it is under the locks. */
  async lockAgent(tx: DatabaseClient, agentId: string): Promise<{ agentId: string; stationId: number; machineName: string;
    mode: 'enabled' | 'disabled'; revokedAt: string | null } | null> {
    // The station first, then the agent — the order of a registration (which locks the station and then supersedes
    // its agent). The other order could deadlock a pause against a reinstall. An agent never changes its station.
    await tx.query(
      `SELECT 1 FROM label_print_stations WHERE station_id = (SELECT station_id FROM label_print_agents WHERE agent_id = $1) FOR UPDATE`,
      [agentId]);
    const result = await tx.query(
      `SELECT a.agent_id AS "agentId", a.station_id AS "stationId", a.machine_name AS "machineName", a.mode, a.revoked_at AS "revokedAt"
         FROM label_print_agents a WHERE a.agent_id = $1 FOR UPDATE`, [agentId]);
    const row = result.rows[0];
    return row ? { ...(row as { agentId: string; machineName: string; mode: 'enabled' | 'disabled'; revokedAt: string | null }),
      stationId: Number(row.stationId) } : null;
  }

  /** The key stops working on the next request. */
  async revokeAgent(tx: DatabaseClient, agentId: string, userId: number): Promise<void> {
    await tx.query(
      `UPDATE label_print_agents SET revoked_at = now(), revoked_by = $2, revoked_reason = 'manual' WHERE agent_id = $1`,
      [agentId, userId]);
  }

  /** The mode is part of the configuration the agent polls, so a change bumps the station's version. */
  async setAgentMode(tx: DatabaseClient, agentId: string, stationId: number, mode: 'enabled' | 'disabled'): Promise<void> {
    await tx.query(`UPDATE label_print_agents SET mode = $2 WHERE agent_id = $1`, [agentId, mode]);
    await tx.query(`UPDATE label_print_stations SET config_version = config_version + 1 WHERE station_id = $1`, [stationId]);
  }
}
