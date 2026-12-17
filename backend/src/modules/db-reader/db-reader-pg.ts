import { Pool, type PoolClient } from 'pg';
import type { PrimaryControl, PrimarySnapshot, QueryField, ReplicaSession, ReplicaSource } from './db-reader-engine';

/** The connector's own small pool to the primary (not the ERP pool, §16.3): pause, grant version, WAL position. */
export class PgPrimaryControl implements PrimaryControl {
  constructor(private readonly pool: Pool) {}

  async snapshot(): Promise<PrimarySnapshot> {
    const { rows } = await this.pool.query(
      `SELECT pg_current_wal_insert_lsn()::text AS lsn,
              (s.operator_paused OR s.migration_paused) AS paused,
              s.grant_version::text AS grant_version,
              (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier,
              (SELECT d.oid::text FROM pg_database d WHERE d.datname = current_database()) AS database_oid
         FROM db_reader.state s WHERE s.singleton`,
    );
    const row = rows[0];
    if (!row) throw new Error('db_reader.state is empty');
    return {
      lsn: row.lsn,
      paused: row.paused === true,
      grantVersion: row.grant_version,
      systemIdentifier: row.system_identifier,
      databaseOid: row.database_oid,
    };
  }

  /** Only the primary's write position (the periodic sample of the lag tracker). */
  async writePosition(): Promise<string> {
    const { rows } = await this.pool.query('SELECT pg_current_wal_insert_lsn()::text AS lsn');
    return rows[0].lsn as string;
  }

  async state(): Promise<{ paused: boolean; grantVersion: string }> {
    const { rows } = await this.pool.query(
      `SELECT (operator_paused OR migration_paused) AS paused, grant_version::text AS grant_version
         FROM db_reader.state WHERE singleton`,
    );
    if (!rows[0]) throw new Error('db_reader.state is empty');
    return { paused: rows[0].paused === true, grantVersion: rows[0].grant_version };
  }
}

class PgReplicaSession implements ReplicaSession {
  private broken: Error | null = null;
  private readonly onError = (error: Error) => {
    // A connection lost between queries (replica restart, server timeout) is reported here, not by a query: without
    // this listener pg re-emits it as an unhandled 'error' and the whole backend exits.
    this.broken = error;
  };

  constructor(private readonly client: PoolClient, readonly pid: number) {
    client.on('error', this.onError);
  }

  async query(text: string, values?: unknown[], rowMode?: 'array'): Promise<{ rows: any[]; fields: QueryField[] }> {
    if (this.broken) throw this.broken;
    const result = await this.client.query({ text, values: values as unknown[] | undefined, ...(rowMode ? { rowMode } : {}) });
    return { rows: result.rows, fields: result.fields.map((field) => ({ name: field.name, dataTypeID: field.dataTypeID })) };
  }

  async release(destroy: boolean): Promise<void> {
    if (destroy || this.broken) {
      this.detach();
      this.client.release(true);
      return;
    }
    try {
      // a session may not keep anything of the request: advisory locks, GUCs, prepared statements (§5.4)
      await this.client.query('DISCARD ALL');
      this.detach();
      this.client.release();
    } catch {
      this.detach();
      this.client.release(true);
    }
  }

  private detach(): void {
    // the pool's own idle listener takes over; ours must not pile up on a reused client
    this.client.removeListener('error', this.onError);
  }
}

/** Replica connections of the role erp_db_reader: the working pool and one reserved connection for cancels. */
export class PgReplicaSource implements ReplicaSource {
  constructor(private readonly pool: Pool, private readonly cancelPool: Pool) {}

  async acquire(): Promise<ReplicaSession> {
    const client = await this.pool.connect();
    const guard = () => undefined;
    client.on('error', guard);
    try {
      const { rows } = await client.query('SELECT pg_backend_pid() AS pid');
      const session = new PgReplicaSession(client, Number(rows[0].pid));
      client.removeListener('error', guard);
      return session;
    } catch (error) {
      client.removeListener('error', guard);
      client.release(true);
      throw error;
    }
  }

  async cancel(pid: number): Promise<void> {
    await this.cancelPool.query('SELECT pg_cancel_backend($1)', [pid]);
  }
}

/**
 * Startup check of the replica connection (§8): the configured URL must be the connector role on a standby — not a
 * superuser, no write privilege, in recovery, with the connector schema in place. Any doubt — the executor stays off.
 */
export async function verifyReplicaConnection(pool: Pool): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const { rows } = await pool.query(
      `SELECT current_user AS who,
              (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser,
              pg_is_in_recovery() AS recovery,
              to_regnamespace('db_reader') IS NOT NULL AS has_schema,
              EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                       WHERE n.nspname IN ('public', 'db_reader') AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
                         AND (has_table_privilege(c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                              OR has_any_column_privilege(c.oid, 'INSERT, UPDATE, REFERENCES'))) AS can_write`,
    );
    const row = rows[0];
    if (row.who !== 'erp_db_reader') return { ok: false, reason: `connected as ${row.who}, expected erp_db_reader` };
    if (row.superuser !== false) return { ok: false, reason: 'the reader role is a superuser' };
    if (row.recovery !== true) return { ok: false, reason: 'not a standby (pg_is_in_recovery = false)' };
    if (row.has_schema !== true) return { ok: false, reason: 'schema db_reader is missing (migration 303)' };
    if (row.can_write !== false) return { ok: false, reason: 'the reader role has a write privilege' };
    // the functions every request calls must work for this very role (grants are refreshed after bootstrap-roles)
    await pool.query(
      `SELECT (SELECT count(*) FROM db_reader.gate()) + (SELECT count(*) FROM db_reader.replica_identity())
              + length(db_reader.row_guard('{}'))`,
    );
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: `replica check failed (${(error as { code?: string }).code ?? 'error'})` };
  }
}
