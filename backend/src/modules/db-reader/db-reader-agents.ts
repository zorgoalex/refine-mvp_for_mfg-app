// Agents' keys and the query journal of the DB reader gateway (plan v4.1 §§6.1, 7, 16.2, 16.3, 17.8, 18.5).
// Both live on the primary in schema db_reader and are written only by the backend (the reader role has no rights).
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';

export interface DbReaderAgent {
  agentId: string;
  name: string;
}

export const sha256 = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();

/**
 * Keys: a request is admitted only by a key whose row is not revoked and carries the current key epoch (env, not in
 * the database: a restored dump cannot bring back keys of an older epoch). No cache — a revocation works on the next
 * check in every process.
 */
@Injectable()
export class DbReaderAgentsRepository {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  async findActiveByKey(key: string, epoch: string): Promise<DbReaderAgent | null> {
    const hash = sha256(key);
    const { rows } = await this.db.query<{ agent_id: string; name: string; key_sha256: Buffer }>(
      `SELECT agent_id::text, name, key_sha256 FROM db_reader.agents
        WHERE key_sha256 = $1 AND revoked_at IS NULL AND key_epoch = $2`,
      [hash, epoch],
    );
    const row = rows[0];
    if (!row || row.key_sha256.length !== hash.length || !timingSafeEqual(row.key_sha256, hash)) return null;
    return { agentId: row.agent_id, name: row.name };
  }

  async isActive(agentId: string, epoch: string): Promise<boolean> {
    const { rows } = await this.db.query(
      `SELECT 1 FROM db_reader.agents WHERE agent_id = $1 AND revoked_at IS NULL AND key_epoch = $2`,
      [agentId, epoch],
    );
    return rows.length === 1;
  }

  /** At most once a minute per agent (a hint for the keys screen, not an audit). */
  async touch(agentId: string): Promise<void> {
    await this.db.query(
      `UPDATE db_reader.agents SET last_used_at = now()
        WHERE agent_id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')`,
      [agentId],
    );
  }
}

/** At most this many open suppression windows (≈ 100 KB). */
export const DENIAL_WINDOWS_MAX = 2000;

export type QueryLogEndpoint = 'schema' | 'rows' | 'query' | 'me' | 'ingress' | 'auth';
export type QueryLogOutcome = 'started' | 'ok' | 'rejected' | 'timeout' | 'canceled' | 'error' | 'denied' | 'interrupted' | 'stale';

export interface QueryLogEntry {
  agentId: string | null;
  requestId: string | null;
  endpoint: QueryLogEndpoint;
  tableName?: string | null;
  fingerprint?: string | null;
  normalized?: string | null;
  clientIp?: string | null;
}

export interface QueryLogFinish {
  outcome: Exclude<QueryLogOutcome, 'started'>;
  rowCount?: number | null;
  truncated?: boolean;
  durationMs?: number | null;
  errorSqlState?: string | null;
  errorCategory?: string | null;
}

export interface QueryLogHandle {
  loggedAt: Date;
  queryId: string;
}

/** Only a real address goes into the INET column (anything else would fail the insert and the request). */
const ipOrNull = (value: string | null | undefined): string | null => (value && isIP(value) !== 0 ? value : null);

/**
 * The journal is part of the audit: a read starts only after its `started` row is written, and its result is given
 * only after the row is finished (plan §17.8). Values of parameters and literals are never written — only the
 * normalized SQL (literals → $n) and its fingerprint.
 */
@Injectable()
export class DbReaderQueryLog {
  private readonly logger = new Logger(DbReaderQueryLog.name);
  /** Suppression windows of refusal rows: key → time it was last written. Bounded; entries expire one by one. */
  private readonly deniedAt = new Map<string, number>();

  /**
   * true — write a row now (and open the window); false — a row for this key was written within `windowMs`.
   * Expired entries are dropped first; under capacity pressure the oldest window goes, never all of them.
   */
  private admitRow(key: string, windowMs: number): boolean {
    const now = Date.now();
    const last = this.deniedAt.get(key);
    if (last !== undefined && now - last < windowMs) return false;
    this.deniedAt.delete(key);
    if (this.deniedAt.size >= DENIAL_WINDOWS_MAX) {
      for (const [entry, at] of this.deniedAt) if (now - at >= 3_600_000) this.deniedAt.delete(entry);
      while (this.deniedAt.size >= DENIAL_WINDOWS_MAX) {
        const oldest = this.deniedAt.keys().next().value as string;
        this.deniedAt.delete(oldest);
      }
    }
    this.deniedAt.set(key, now);
    return true;
  }

  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  async start(entry: QueryLogEntry): Promise<QueryLogHandle> {
    const handle = { loggedAt: new Date(), queryId: randomUUID() };
    await this.db.query(
      `INSERT INTO db_reader.query_log
         (logged_at, query_id, agent_id, request_id, endpoint, table_name, sql_fingerprint, sql_normalized, outcome, client_ip)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'started', $9)`,
      [handle.loggedAt, handle.queryId, entry.agentId, entry.requestId?.slice(0, 128) ?? null, entry.endpoint,
        entry.tableName ?? null, entry.fingerprint ?? null, entry.normalized ?? null, ipOrNull(entry.clientIp)],
    );
    return handle;
  }

  /** Throws when the row is not updated: the caller must not give out a result then. */
  async finish(handle: QueryLogHandle, finish: QueryLogFinish, timeoutMs?: number): Promise<void> {
    const { rowCount } = await this.db.query(
      `UPDATE db_reader.query_log
          SET outcome = $3, row_count = $4, truncated = $5, duration_ms = $6, error_sqlstate = $7, error_category = $8,
              finished_at = now()
        WHERE logged_at = $1 AND query_id = $2 AND outcome = 'started'`,
      [handle.loggedAt, handle.queryId, finish.outcome, finish.rowCount ?? null, finish.truncated ?? false,
        finish.durationMs ?? null, finish.errorSqlState ?? null, finish.errorCategory?.slice(0, 64) ?? null],
      timeoutMs === undefined ? {} : { timeoutMs },
    );
    if (rowCount !== 1) throw new Error('db_reader.query_log: the started row was not found');
  }

  /** A request refused before any read (parse, limits, quota): one final row. */
  async record(entry: QueryLogEntry, finish: QueryLogFinish): Promise<void> {
    const handle = { loggedAt: new Date(), queryId: randomUUID() };
    await this.db.query(
      `INSERT INTO db_reader.query_log
         (logged_at, query_id, agent_id, request_id, endpoint, table_name, sql_fingerprint, sql_normalized, outcome,
          row_count, truncated, duration_ms, error_sqlstate, error_category, client_ip, finished_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NULL, false, $10, $11, $12, $13, now())`,
      [handle.loggedAt, handle.queryId, entry.agentId, entry.requestId?.slice(0, 128) ?? null, entry.endpoint,
        entry.tableName ?? null, entry.fingerprint ?? null, entry.normalized ?? null, finish.outcome,
        finish.durationMs ?? null, finish.errorSqlState ?? null, finish.errorCategory?.slice(0, 64) ?? null,
        ipOrNull(entry.clientIp)],
    );
  }

  /**
   * Denied before authentication (ingress stamp, key): at most one row per (reason, address) an hour — forged
   * requests cannot grow the journal. Never throws: bookkeeping does not change the 401/403.
   */
  async denied(endpoint: 'ingress' | 'auth', reason: string, clientIp: string | null, requestId: string | null): Promise<void> {
    try {
      const key = `denied:${reason}:${clientIp ?? '-'}`;
      if (!this.admitRow(key, 3_600_000)) return;
      try {
        await this.record({ agentId: null, requestId, endpoint, clientIp }, { outcome: 'denied', errorCategory: reason });
      } catch (error) {
        this.deniedAt.delete(key); // not written: the next refusal tries again
        throw error;
      }
    } catch (error) {
      this.logger.warn(`DB reader denial bookkeeping failed (${(error as { code?: string }).code ?? 'error'})`);
    }
  }

  /**
   * A refusal by a limit or by the executor before admission (minute/day quota, concurrency, pause, queue): at most
   * one row per (agent, reason) in 10 minutes and never the SQL text (plan §§17.8, 18.5). Never throws.
   */
  async refused(agentId: string, reason: string, clientIp: string | null, requestId: string | null,
    endpoint: QueryLogEndpoint = 'query'): Promise<void> {
    try {
      // one row per (agent, reason) in the window, whichever endpoint (plan §18.5)
      const key = `refused:${agentId}:${reason}`;
      if (!this.admitRow(key, 600_000)) return;
      try {
        await this.record({ agentId, requestId, endpoint, clientIp }, { outcome: 'rejected', errorCategory: reason });
      } catch (error) {
        this.deniedAt.delete(key); // not written: the next refusal tries again
        throw error;
      }
    } catch (error) {
      this.logger.warn(`DB reader refusal bookkeeping failed (${(error as { code?: string }).code ?? 'error'})`);
    }
  }

  /**
   * Partitions ahead, old partitions dropped, `started` rows older than 5 minutes closed as interrupted; a journal
   * above `maxBytes` (all partitions with indexes) pauses the connector (operator pause with a reason, fail-closed)
   * until an operator frees space and clears the pause.
   */
  async housekeeping(maxBytes: number): Promise<void> {
    await this.db.query('SELECT db_reader.ensure_query_log_partitions(7)');
    await this.db.query('SELECT db_reader.drop_old_query_log_partitions(30)');
    await this.db.query(
      `UPDATE db_reader.query_log SET outcome = 'interrupted', finished_at = now()
        WHERE outcome = 'started' AND logged_at < now() - interval '5 minutes'`,
    );
    const { rows } = await this.db.query<{ bytes: string }>(
      `SELECT coalesce(sum(pg_total_relation_size(relid)), 0)::bigint::text AS bytes
         FROM pg_partition_tree('db_reader.query_log')`,
    );
    const bytes = Number(rows[0]?.bytes ?? 0);
    if (bytes > maxBytes) {
      await this.db.query(
        `UPDATE db_reader.state SET operator_paused = true,
                operator_paused_reason = format('журнал запросов %s МБ больше предела', $1::bigint / 1048576)
          WHERE singleton AND NOT operator_paused`,
        [bytes],
      );
      this.logger.error(`DB reader journal is ${Math.round(bytes / 1048576)} MB — the connector is paused`);
    }
  }
}
