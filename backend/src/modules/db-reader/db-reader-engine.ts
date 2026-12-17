// The engine behind both consumers of the DB reader (plan v4.1 §§14.1–14.8, 17.2, 17.6, 18.3, 19.1; agreement with
// CorelDRAW). It never talks to PostgreSQL directly: the primary control queries and replica sessions come through the
// small interfaces below (pg implementations in db-reader-pg.ts, fakes in the tests).
import {
  DbReaderAgentRevokedError,
  DbReaderAuditUnavailableError,
  DbReaderCanceledError,
  DbReaderError,
  DbReaderPausedError,
  DbReaderQueryError,
  DbReaderResultTooLargeError,
  DbReaderSourceMismatchError,
  DbReaderStaleError,
  DbReaderTimeoutError,
  type DbReaderAuditContext,
  type DbReaderAuditFinish,
  type DbReaderColumn,
  type DbReaderLane,
  type DbReaderOutcome,
  type DbReaderRunOptions,
} from './db-reader.types';
import type { LaneSemaphore } from './db-reader-lanes';

/** One round trip to the primary taken BEFORE any audit write of the request (§19.1). */
export interface PrimarySnapshot {
  /** pg_current_wal_insert_lsn() — covers commits confirmed with synchronous_commit=off (agreement). */
  lsn: string;
  paused: boolean;
  grantVersion: string;
  systemIdentifier: string;
  /** OID of the database the control plane reads (the same on a physical replica) — not just the same cluster. */
  databaseOid: string;
}

export interface PrimaryControl {
  snapshot(): Promise<PrimarySnapshot>;
  /** Fresh pause and grant version (no cache may authorize, §15). */
  state(): Promise<{ paused: boolean; grantVersion: string }>;
}

export interface QueryField {
  name: string;
  dataTypeID: number;
}

export interface ReplicaSession {
  readonly pid: number;
  query(text: string, values?: unknown[], rowMode?: 'array'): Promise<{ rows: any[]; fields: QueryField[] }>;
  /** destroy=true — the connection is not returned to the pool (error, cancel, timeout). */
  release(destroy: boolean): Promise<void>;
}

export interface ReplicaSource {
  acquire(): Promise<ReplicaSession>;
  /** pg_cancel_backend through the reserved connection (outside the working pool). */
  cancel(pid: number): Promise<void>;
}

export interface EngineSettings {
  fetchSize: number;
  maxRowBytes: number;
  strictWaitMs: number;
  strictPollMs: number;
  /** bounded: how long to wait for the target position before judging the lag. */
  boundedSettleMs: number;
  boundedMaxAgeSeconds: number;
  boundedMaxLagBytes: number;
}

export const DEFAULT_ENGINE_SETTINGS: EngineSettings = {
  fetchSize: 50,
  maxRowBytes: 256 * 1024,
  strictWaitMs: 3000,
  strictPollMs: 100,
  boundedSettleMs: 1000,
  boundedMaxAgeSeconds: 60,
  boundedMaxLagBytes: 64 * 1024 * 1024,
};

/** What the engine runs: a fixed operation (rows as arrays) or an agent's validated SELECT (rows as JSON text). */
export type EngineStatement =
  | { kind: 'fixed'; sql: string }
  | { kind: 'adhoc'; sql: string; isAgentActive: () => Promise<boolean> };

export interface EngineResult {
  columns: DbReaderColumn[];
  rows: unknown[][];
  rowsJson: string[];
  complete: boolean;
  replicaLagMs: number;
  appliedLsn: string;
}

class Abort extends Error {
  constructor(readonly reason: 'canceled' | 'timeout') { super(reason); }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** PostgreSQL type names of the common OIDs (others are reported as `oid:<n>`). */
const TYPE_NAMES: Record<number, string> = {
  16: 'bool', 17: 'bytea', 20: 'int8', 21: 'int2', 23: 'int4', 25: 'text', 114: 'json', 700: 'float4',
  701: 'float8', 1042: 'bpchar', 1043: 'varchar', 1082: 'date', 1083: 'time', 1114: 'timestamp',
  1184: 'timestamptz', 1700: 'numeric', 2950: 'uuid', 3802: 'jsonb', 1009: '_text', 1016: '_int8', 1007: '_int4',
};
const typeName = (oid: number) => TYPE_NAMES[oid] ?? `oid:${oid}`;

/** 'X/Y' → a comparable number of bytes. */
export function lsnToBigInt(lsn: string): bigint {
  const [high, low] = lsn.split('/');
  return (BigInt(`0x${high}`) << BigInt(32)) + BigInt(`0x${low}`);
}

const sqlStateOf = (error: unknown): string | null => {
  const code = (error as { code?: unknown })?.code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : null;
};

/**
 * An upper bound of the replica's staleness (§19.1) from primary write positions observed over time (the snapshot of
 * every request and a sample every 5 s, with their times; an unchanged position refreshes its time). If the primary
 * was at a position P ≤ replay at time t, everything written before t is already applied, so the replica is at most
 * now − t stale; the latest such t gives the tightest bound. Nothing known at or below the replay position (a cold
 * start, the replica behind even the oldest kept sample) or only old confirmations (a gap in the samples) gives no
 * or a large bound — a bounded read refuses then.
 */
export class LagTracker {
  private readonly seen: Array<{ lsn: bigint; at: number }> = [];

  constructor(private readonly keepMs: number, private readonly now: () => number = Date.now) {}

  record(lsn: string, at = this.now()): void {
    const value = lsnToBigInt(lsn);
    // keep positions ascending; a position seen again (idle primary) refreshes its time
    let index = this.seen.length - 1;
    while (index >= 0 && this.seen[index].lsn > value) index -= 1;
    if (index >= 0 && this.seen[index].lsn === value) {
      this.seen[index].at = Math.max(this.seen[index].at, at);
    } else {
      this.seen.splice(index + 1, 0, { lsn: value, at });
    }
    const horizon = this.now() - this.keepMs;
    for (let i = this.seen.length - 1; i >= 0; i -= 1) if (this.seen[i].at < horizon) this.seen.splice(i, 1);
  }

  /** The staleness bound in ms, or 'unknown' when no observed primary position is at or below `replayed`. */
  lagMs(replayed: string): number | 'unknown' {
    const value = lsnToBigInt(replayed);
    let best: number | null = null;
    for (const entry of this.seen) if (entry.lsn <= value && (best === null || entry.at > best)) best = entry.at;
    return best === null ? 'unknown' : Math.max(0, this.now() - best);
  }
}

export class DbReaderEngine {
  readonly lag: LagTracker;

  constructor(
    private readonly primary: PrimaryControl,
    private readonly replica: ReplicaSource,
    private readonly lanes: Record<DbReaderLane, LaneSemaphore>,
    private readonly settings: EngineSettings = DEFAULT_ENGINE_SETTINGS,
    private readonly now: () => number = Date.now,
  ) {
    this.lag = new LagTracker(2 * settings.boundedMaxAgeSeconds * 1000, now);
  }

  async execute(statement: EngineStatement, params: unknown[], opts: DbReaderRunOptions, operationId: string): Promise<EngineResult> {
    const started = this.now();
    const deadline = started + opts.deadlineMs;
    const ctx: DbReaderAuditContext = { operationId, requestId: opts.requestId, lane: opts.lane, freshness: opts.freshness };

    // Cancellation and the deadline are tracked from the very start: an abort during any await is not lost; once a
    // replica session exists the running statement is canceled, and a session a cancel was sent to is never reused.
    let aborted: 'canceled' | 'timeout' | undefined = opts.signal.aborted ? 'canceled' : undefined;
    let session: ReplicaSession | undefined;
    let cancelSent = false;
    const fire = (reason: 'canceled' | 'timeout') => {
      aborted = aborted ?? reason;
      if (session && !cancelSent) {
        cancelSent = true;
        void this.replica.cancel(session.pid).catch(() => undefined);
      }
    };
    const onAbort = () => fire('canceled');
    opts.signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => fire('timeout'), Math.max(1, opts.deadlineMs));
    const disarm = () => {
      clearTimeout(timer);
      opts.signal.removeEventListener('abort', onAbort);
    };
    const live = () => {
      if (aborted) throw new Abort(aborted);
      if (this.now() >= deadline) throw new Abort('timeout');
    };

    let releaseLane: (() => void) | undefined;
    let admitted = false;
    let destroy = false;
    try {
      live();
      // Before any audit write: the WAL position the replica must reach, the pause and the grant version (§15, §19.1).
      // the time the question was asked: the primary computed the position at or after it (a late answer must not
      // make the position look newer than it is)
      const askedAt = this.now();
      const primary = await this.control(() => this.primary.snapshot());
      this.lag.record(primary.lsn, askedAt);
      if (primary.paused) throw new DbReaderPausedError();
      if (statement.kind === 'adhoc' && !(await this.control(() => statement.isAgentActive()))) throw new DbReaderAgentRevokedError();
      live();

      releaseLane = await this.lanes[opts.lane].acquire(opts.signal, deadline - this.now());
      live();
      // the queue may have taken a while: the pause, the grant version and the key are checked again (§14.8, §15)
      const fresh = await this.control(() => this.primary.state());
      if (fresh.paused) throw new DbReaderPausedError();
      if (fresh.grantVersion !== primary.grantVersion) throw new DbReaderStaleError();
      if (statement.kind === 'adhoc' && !(await this.control(() => statement.isAgentActive()))) throw new DbReaderAgentRevokedError();
      live();

      try {
        await opts.audit.onAdmit(ctx);
      } catch {
        throw new DbReaderAuditUnavailableError();
      }
      admitted = true;
      live();

      session = await this.replica.acquire();
      live();
      const result = await this.read(session, statement, params, opts, primary, deadline, live);
      disarm();
      live(); // a deadline or a cancel that came during the last step still wins over the result
      if (cancelSent) destroy = true;

      const finish: DbReaderAuditFinish = {
        outcome: 'ok',
        rowCount: statement.kind === 'adhoc' ? result.rowsJson.length : result.rows.length,
        truncated: !result.complete,
        errorSqlState: null,
        durationMs: this.now() - started,
      };
      admitted = false; // onFinish is called exactly once (contract)
      try {
        await opts.audit.onFinish(ctx, finish);
      } catch {
        throw new DbReaderAuditUnavailableError();
      }
      return result;
    } catch (error) {
      disarm();
      destroy = true;
      const mapped = this.map(error, aborted);
      if (admitted) {
        admitted = false;
        try {
          await opts.audit.onFinish(ctx, {
            outcome: outcomeOf(mapped),
            rowCount: null,
            truncated: null,
            errorSqlState: mapped instanceof DbReaderQueryError
              ? mapped.sqlState
              : sqlStateOf(error) ?? (mapped as { sourceSqlState?: string | null }).sourceSqlState ?? null,
            durationMs: this.now() - started,
          });
        } catch {
          throw new DbReaderAuditUnavailableError();
        }
      }
      throw mapped;
    } finally {
      disarm();
      if (session) await session.release(destroy || cancelSent).catch(() => undefined);
      releaseLane?.();
    }
  }

  private async read(
    session: ReplicaSession,
    statement: EngineStatement,
    params: unknown[],
    opts: DbReaderRunOptions,
    primary: PrimarySnapshot,
    deadline: number,
    check: () => void,
  ): Promise<EngineResult> {
    // 1. The source: a replica in recovery of this very cluster (§16.5, agreement).
    const identity = (await session.query(
      'SELECT pg_is_in_recovery() AS recovery, i.system_identifier::text AS system_identifier, '
        + '(SELECT d.oid::text FROM pg_database d WHERE d.datname = current_database()) AS database_oid '
        + 'FROM db_reader.replica_identity() i',
    )).rows[0];
    if (!identity || identity.recovery !== true || identity.system_identifier !== primary.systemIdentifier
        || identity.database_oid !== primary.databaseOid) {
      throw new DbReaderSourceMismatchError();
    }
    check();

    // 2. Freshness: strict waits until the replica has applied the WAL position taken before the audit; bounded
    //    waits briefly for it, else accepts a replica that lags ≤ 60 s and ≤ 64 MB (§18.3, §19.1).
    const freshness = await this.waitFresh(session, opts.freshness, primary.lsn, deadline, check);
    const freshAt = this.now();

    // 3. One snapshot; its first command is the gate, which also reports the replay position of that snapshot (§17.2).
    await session.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await session.query(`SET LOCAL statement_timeout = ${Math.max(1, Math.floor(deadline - this.now()))}`);
    const gate = (await session.query(
      'SELECT g.paused, g.grant_version::text AS grant_version, pg_last_wal_replay_lsn()::text AS lsn FROM db_reader.gate() g',
    )).rows[0];
    if (!gate || gate.paused === true) throw new DbReaderPausedError();
    if (gate.grant_version !== primary.grantVersion) throw new DbReaderStaleError();
    const admittedVersion = gate.grant_version as string;
    const appliedLsn = typeof gate.lsn === 'string' ? gate.lsn : freshness.lsn;
    check();

    let columns: DbReaderColumn[];
    let cursorSql: string;
    if (statement.kind === 'adhoc') {
      const described = await session.query(`SELECT * FROM (\n${statement.sql}\n) db_reader_q LIMIT 0`, params, 'array');
      columns = described.fields.map((field) => ({ name: field.name, type: typeName(field.dataTypeID) }));
      if (new Set(columns.map((column) => column.name)).size !== columns.length) throw new DbReaderQueryError('42702');
      // `alias.*` is the whole row even when the query has a column named like the alias
      // rows past the page are only counted (to say "there is more"), never turned into JSON: a huge row after the
      // requested page cannot fail the page
      const pageEnd = Math.max(1, Math.floor(opts.maxRows));
      cursorSql = `SELECT CASE WHEN row_number() OVER () <= ${pageEnd} `
        + `THEN db_reader.row_guard(row_to_json(db_reader_q.*)::text) END AS row FROM (\n${statement.sql}\n) db_reader_q`;
    } else {
      // the row size is bounded on the server for fixed operations too: no FETCH can bring a huge row into the
      // backend's memory (row_guard raises 54000 above 256 KB); `alias.*` keeps the columns, their order and types,
      // and the rows keep the subquery's ORDER BY (PostgreSQL never pulls up a subquery with ORDER BY/LIMIT, and a
      // filter over a subquery scan does not reorder)
      cursorSql = `SELECT db_reader_q.* FROM (\n${statement.sql}\n) db_reader_q `
        + 'WHERE db_reader.row_guard(row_to_json(db_reader_q.*)::text) IS NOT NULL';
      columns = [];
    }
    check();
    await session.query(`DECLARE db_reader_cursor NO SCROLL CURSOR FOR ${cursorSql}`, params);

    const rows: unknown[][] = [];
    const rowsJson: string[] = [];
    let bytes = 0;
    let truncated = false;
    for (;;) {
      check();
      const state = await this.control(() => this.primary.state());
      if (state.paused) throw new DbReaderPausedError();
      if (state.grantVersion !== admittedVersion) throw new DbReaderStaleError();
      if (statement.kind === 'adhoc' && !(await this.control(() => statement.isAgentActive()))) throw new DbReaderAgentRevokedError();
      check();

      // never more rows than the page still needs plus the one that proves "there is more"
      const have = statement.kind === 'adhoc' ? rowsJson.length : rows.length;
      const fetchSize = Math.max(1, Math.min(this.settings.fetchSize, Math.floor(opts.maxRows) - have + 1));
      const batch = await session.query(`FETCH ${fetchSize} FROM db_reader_cursor`, undefined, 'array');
      check();
      if (statement.kind === 'fixed' && columns.length === 0) {
        columns = batch.fields.map((field) => ({ name: field.name, type: typeName(field.dataTypeID) }));
        if (new Set(columns.map((column) => column.name)).size !== columns.length) {
          throw new Error('DB reader fixed operation has duplicate output column names');
        }
      }
      for (const row of batch.rows as unknown[][]) {
        const count = statement.kind === 'adhoc' ? rowsJson.length : rows.length;
        // the page is full: this row only proves there is more (for ad-hoc it carries no JSON at all)
        if (count >= opts.maxRows) {
          if (opts.result === 'complete') throw new DbReaderResultTooLargeError();
          truncated = true;
          break;
        }
        const size = statement.kind === 'adhoc' ? Buffer.byteLength(String(row[0])) : Buffer.byteLength(JSON.stringify(row));
        if (size > this.settings.maxRowBytes) throw new DbReaderQueryError('54000');
        if (bytes + size > opts.maxBytes) {
          if (opts.result === 'complete') throw new DbReaderResultTooLargeError();
          truncated = true;
          break;
        }
        bytes += size;
        if (statement.kind === 'adhoc') rowsJson.push(String(row[0]));
        else rows.push(row);
      }
      if (truncated || batch.rows.length < fetchSize) break;
    }
    // a key revoked during the last FETCH: no result goes out (the agent's next request is refused anyway)
    if (statement.kind === 'adhoc' && !(await this.control(() => statement.isAgentActive()))) throw new DbReaderAgentRevokedError();
    check();
    // A lagging snapshot ages while it is read: its bound grows by the time since it was judged; past the bounded
    // limit nothing goes out (the request position reached → the data is as new as the request, bound stays 0).
    const replicaLagMs = freshness.lagMs > 0 ? freshness.lagMs + (this.now() - freshAt) : 0;
    if (opts.freshness === 'bounded' && replicaLagMs > this.settings.boundedMaxAgeSeconds * 1000) throw new DbReaderStaleError();
    await session.query('COMMIT');

    return { columns, rows, rowsJson, complete: !truncated, replicaLagMs, appliedLsn };
  }

  private async waitFresh(
    session: ReplicaSession,
    freshness: DbReaderRunOptions['freshness'],
    targetLsn: string,
    deadline: number,
    check: () => void,
  ): Promise<{ lsn: string; lagMs: number }> {
    const probe = async () => (await session.query(
      'SELECT pg_last_wal_replay_lsn() >= $1::pg_lsn AS reached, pg_last_wal_replay_lsn()::text AS lsn, '
        + 'pg_wal_lsn_diff($1::pg_lsn, pg_last_wal_replay_lsn())::text AS behind_bytes',
      [targetLsn],
    )).rows[0] as { reached: boolean; lsn: string | null; behind_bytes: string | null } | undefined;
    const waitUntil = Math.min(
      deadline,
      this.now() + (freshness === 'strict' ? this.settings.strictWaitMs : this.settings.boundedSettleMs),
    );
    for (;;) {
      check();
      // the probe itself is bounded by the remaining wait: a hung answer does not hold the slot past the limit
      // (the session is then destroyed by the caller, its late answer ignored)
      const pending = probe();
      pending.catch(() => undefined);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const state = await Promise.race([
        pending,
        new Promise<never>((_, reject) => {
          // whichever ended first wins: a cancel or the request deadline (check) over the freshness limit
          timer = setTimeout(() => {
            try {
              check();
              reject(new DbReaderStaleError());
            } catch (error) {
              reject(error);
            }
          }, Math.max(1, waitUntil - this.now()));
        }),
      ]).finally(() => clearTimeout(timer));
      check();
      // strict may wait at most strictWaitMs, also when a slow probe answers late
      if (freshness === 'strict' && this.now() > waitUntil) throw new DbReaderStaleError();
      if (state?.reached === true && state.lsn) return { lsn: state.lsn, lagMs: 0 };
      if (this.now() + this.settings.strictPollMs > waitUntil) {
        if (freshness === 'strict' || !state?.lsn) throw new DbReaderStaleError();
        const lag = this.lag.lagMs(state.lsn);
        if (lag === 'unknown' || Number(state.behind_bytes) > this.settings.boundedMaxLagBytes
            || lag > this.settings.boundedMaxAgeSeconds * 1000) {
          throw new DbReaderStaleError();
        }
        return { lsn: state.lsn, lagMs: lag };
      }
      await sleep(this.settings.strictPollMs);
    }
  }

  /**
   * The primary is the control plane and the audit store at once: when it does not answer, nothing may be read
   * (no pause check, no audit) — 503 AuditUnavailable, never a raw driver error.
   */
  private async control<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof DbReaderError) throw error;
      // the public error stays generic; the audit still gets the PostgreSQL SQLSTATE of the failure
      throw Object.defineProperty(new DbReaderAuditUnavailableError(), 'sourceSqlState', { value: sqlStateOf(error) });
    }
  }

  private map(error: unknown, aborted: 'canceled' | 'timeout' | undefined): DbReaderError {
    if (error instanceof DbReaderError) return error;
    if (error instanceof Abort) return error.reason === 'canceled' ? new DbReaderCanceledError() : new DbReaderTimeoutError();
    const code = sqlStateOf(error);
    if (code === '57014') return aborted === 'canceled' ? new DbReaderCanceledError() : new DbReaderTimeoutError();
    if (aborted === 'canceled') return new DbReaderCanceledError();
    if (aborted === 'timeout') return new DbReaderTimeoutError();
    return new DbReaderQueryError(code);
  }
}

function outcomeOf(error: DbReaderError): DbReaderOutcome {
  switch (error.code) {
    case 'Paused': return 'paused';
    case 'Stale': return 'stale';
    case 'SourceMismatch': return 'source_mismatch';
    case 'Overloaded': return 'overloaded';
    case 'ResultTooLarge': return 'result_too_large';
    case 'AuditUnavailable': return 'audit_unavailable';
    case 'Timeout': return 'timeout';
    case 'Canceled': return 'canceled';
    case 'Disabled': return 'disabled';
    default: return 'error';
  }
}
