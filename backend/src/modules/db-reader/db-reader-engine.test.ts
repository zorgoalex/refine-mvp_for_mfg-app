import { describe, expect, it } from 'vitest';
import {
  DbReaderEngine,
  type PrimaryControl,
  type PrimarySnapshot,
  type QueryField,
  type ReplicaSession,
  type ReplicaSource,
} from './db-reader-engine';
import { createLanes, LaneSemaphore } from './db-reader-lanes';
import {
  DbReaderAgentRevokedError,
  DbReaderAuditUnavailableError,
  DbReaderCanceledError,
  DbReaderTimeoutError,
  DbReaderOverloadedError,
  DbReaderPausedError,
  DbReaderQueryError,
  DbReaderResultTooLargeError,
  DbReaderSourceMismatchError,
  DbReaderStaleError,
  type DbReaderAuditFinish,
  type DbReaderRunOptions,
} from './db-reader.types';

interface FakeState {
  primary: PrimarySnapshot;
  /** Pause/version answers of primary.state(), one per FETCH check (last one repeats). */
  states: Array<{ paused: boolean; grantVersion: string }>;
  identity: { recovery: boolean; system_identifier: string; database_oid: string };
  /** delay of the freshness probe, ms */
  probeDelayMs?: number;
  /** replay reached answers, one per probe (last one repeats). */
  reached: boolean[];
  behindBytes: number;
  /** replay position reported while not reached */
  replayLsn: string;
  gate: { paused: boolean; grant_version: string; lsn?: string };
  /** delay of primary.state() answers, ms */
  stateDelayMs?: number;
  fields: QueryField[];
  rows: unknown[][];
  failOn?: { prefix: string; code: string };
}

function fakes(overrides: Partial<FakeState> = {}) {
  const state: FakeState = {
    primary: { lsn: '0/100', paused: false, grantVersion: '7', systemIdentifier: '42', databaseOid: '16384' },
    states: [{ paused: false, grantVersion: '7' }],
    identity: { recovery: true, system_identifier: '42', database_oid: '16384' },
    reached: [true],
    behindBytes: 0,
    replayLsn: '0/100',
    gate: { paused: false, grant_version: '7', lsn: '0/120' },
    fields: [{ name: 'id', dataTypeID: 20 }, { name: 'name', dataTypeID: 25 }],
    rows: [[1, 'a'], [2, 'b']],
    ...overrides,
  };
  const log: string[] = [];
  let stateCalls = 0;
  let probes = 0;
  let cursor = 0;
  const primary: PrimaryControl = {
    snapshot: async () => { log.push('primary.snapshot'); return state.primary; },
    state: async () => {
      // the delay hits the checks inside the cursor loop, not the one right after the queue
      if (state.stateDelayMs && stateCalls > 0) await new Promise((resolve) => setTimeout(resolve, state.stateDelayMs));
      const answer = state.states[Math.min(stateCalls, state.states.length - 1)];
      stateCalls += 1;
      return answer;
    },
  };
  const session: ReplicaSession = {
    pid: 101,
    query: async (text) => {
      if (state.failOn && text.startsWith(state.failOn.prefix)) {
        throw Object.assign(new Error('pg error'), { code: state.failOn.code });
      }
      if (text.includes('replica_identity')) { log.push('identity'); return { rows: [state.identity], fields: [] }; }
      if (text.includes('pg_last_wal_replay_lsn() >=')) {
        if (state.probeDelayMs) await new Promise((resolve) => setTimeout(resolve, state.probeDelayMs));
        const reached = state.reached[Math.min(probes, state.reached.length - 1)];
        probes += 1;
        return { rows: [{ reached, lsn: reached ? '0/100' : state.replayLsn, behind_bytes: String(reached ? 0 : state.behindBytes) }], fields: [] };
      }
      if (text.startsWith('BEGIN')) { log.push('begin'); return { rows: [], fields: [] }; }
      if (text.startsWith('SET LOCAL')) return { rows: [], fields: [] };
      if (text.includes('db_reader.gate()')) { log.push('gate'); return { rows: [state.gate], fields: [] }; }
      if (text.includes('LIMIT 0')) return { rows: [], fields: state.fields };
      if (text.startsWith('DECLARE')) { log.push('declare'); return { rows: [], fields: [] }; }
      if (text.startsWith('FETCH')) {
        const size = Number(text.split(' ')[1]);
        const batch = state.rows.slice(cursor, cursor + size);
        cursor += size;
        log.push(`fetch ${batch.length}`);
        return { rows: batch, fields: state.fields };
      }
      if (text === 'COMMIT') { log.push('commit'); return { rows: [], fields: [] }; }
      throw new Error(`unexpected query ${text}`);
    },
    release: async (destroy) => { log.push(destroy ? 'release:destroy' : 'release:discard'); },
  };
  const replica: ReplicaSource = {
    acquire: async () => { log.push('acquire'); return session; },
    cancel: async () => { log.push('cancel'); },
  };
  const engine = new DbReaderEngine(primary, replica, createLanes(true), {
    fetchSize: 2, maxRowBytes: 1000, strictWaitMs: 500, strictPollMs: 5, boundedSettleMs: 300, boundedMaxAgeSeconds: 60,
    boundedMaxLagBytes: 1000,
  });
  return { engine, log, state };
}

function options(log: string[], overrides: Partial<DbReaderRunOptions> = {}) {
  const finishes: DbReaderAuditFinish[] = [];
  const opts: DbReaderRunOptions = {
    lane: 'interactive',
    freshness: 'bounded',
    result: 'complete',
    maxRows: 100,
    maxBytes: 100_000,
    deadlineMs: 5000,
    requestId: 'req-1',
    signal: new AbortController().signal,
    audit: {
      onAdmit: async () => { log.push('admit'); },
      onFinish: async (_ctx, finish) => { log.push(`finish ${finish.outcome}`); finishes.push(finish); },
    },
    ...overrides,
  };
  return { opts, finishes };
}

const fixed = { kind: 'fixed' as const, sql: 'SELECT id, name FROM t ORDER BY id' };

describe('DB reader engine', () => {
  it('reads one snapshot: primary snapshot → admit → source → gate first in the transaction → cursor → audit before the result', async () => {
    const { engine, log } = fakes({ rows: [[1, 'a'], [2, 'b'], [3, 'c']] });
    const { opts, finishes } = options(log);
    const result = await engine.execute(fixed, [], opts, 'corel.orders.details');
    expect(result).toMatchObject({
      columns: [{ name: 'id', type: 'int8' }, { name: 'name', type: 'text' }],
      rows: [[1, 'a'], [2, 'b'], [3, 'c']],
      complete: true,
      replicaLagMs: 0,
      appliedLsn: '0/120',
    });
    expect(log).toEqual([
      'primary.snapshot', 'admit', 'acquire', 'identity', 'begin', 'gate', 'declare',
      'fetch 2', 'fetch 1', 'commit', 'finish ok', 'release:discard',
    ]);
    expect(finishes[0]).toMatchObject({ outcome: 'ok', rowCount: 3, truncated: false, errorSqlState: null });
  });

  it('a pause seen on the primary refuses before admission (no audit, no replica)', async () => {
    const { engine, log } = fakes({ primary: { lsn: '0/1', paused: true, grantVersion: '7', systemIdentifier: '42', databaseOid: '16384' } });
    await expect(engine.execute(fixed, [], options(log).opts, 'corel.x.y')).rejects.toBeInstanceOf(DbReaderPausedError);
    expect(log).toEqual(['primary.snapshot']);
  });

  it('a replica of another cluster, another database of the cluster or out of recovery → SourceMismatch, audited, destroyed', async () => {
    for (const identity of [
      { recovery: true, system_identifier: '99', database_oid: '16384' },
      { recovery: true, system_identifier: '42', database_oid: '16999' },
      { recovery: false, system_identifier: '42', database_oid: '16384' },
    ]) {
      const { engine, log } = fakes({ identity });
      await expect(engine.execute(fixed, [], options(log).opts, 'corel.x.y')).rejects.toBeInstanceOf(DbReaderSourceMismatchError);
      expect(log.slice(-2)).toEqual(['finish source_mismatch', 'release:destroy']);
    }
  });

  it('strict waits at most its own limit, also when a slow probe answers "reached" late', async () => {
    const slow = fakes({ reached: [true], probeDelayMs: 3000 }); // strictWaitMs is 500 in the fakes
    const started = Date.now();
    await expect(slow.engine.execute(fixed, [], options(slow.log, { freshness: 'strict' }).opts, 'corel.x.y'))
      .rejects.toBeInstanceOf(DbReaderStaleError);
    expect(Date.now() - started).toBeLessThan(1500); // the hung probe does not hold the request
    expect(slow.log.slice(-1)).toEqual(['release:destroy']);
  });

  it('a hung freshness probe: a cancel or the request deadline that came first wins over Stale (one audit, destroyed)', async () => {
    const canceled = fakes({ reached: [true], probeDelayMs: 3000 });
    const controller = new AbortController();
    const canceledOpts = options(canceled.log, { freshness: 'strict', signal: controller.signal });
    const run = canceled.engine.execute(fixed, [], canceledOpts.opts, 'corel.x.y');
    setTimeout(() => controller.abort(), 50);
    await expect(run).rejects.toBeInstanceOf(DbReaderCanceledError);
    expect(canceledOpts.finishes.map((f) => f.outcome)).toEqual(['canceled']);
    expect(canceled.log.slice(-1)).toEqual(['release:destroy']);
    const late = fakes({ reached: [true], probeDelayMs: 3000 });
    const lateOpts = options(late.log, { freshness: 'strict', deadlineMs: 200 });
    await expect(late.engine.execute(fixed, [], lateOpts.opts, 'corel.x.y')).rejects.toBeInstanceOf(DbReaderTimeoutError);
    expect(lateOpts.finishes.map((f) => f.outcome)).toEqual(['timeout']);
    expect(late.log.slice(-1)).toEqual(['release:destroy']);
  });

  it('a fixed operation runs under the server-side row size guard, keeping its columns and order', async () => {
    const { engine, log } = fakes();
    const queries: string[] = [];
    const replica = (engine as unknown as { replica: { acquire: () => Promise<{ query: (t: string) => unknown }> } }).replica;
    const acquire = replica.acquire.bind(replica);
    replica.acquire = async () => {
      const session = await acquire();
      const query = session.query.bind(session);
      session.query = (text: string, ...rest: unknown[]) => { queries.push(text); return (query as (...a: unknown[]) => unknown)(text, ...rest); };
      return session;
    };
    await engine.execute(fixed, [], options(log).opts, 'corel.x.y');
    expect(queries.find((q) => q.startsWith('DECLARE'))).toBe(
      'DECLARE db_reader_cursor NO SCROLL CURSOR FOR SELECT db_reader_q.* FROM (\nSELECT id, name FROM t ORDER BY id\n) db_reader_q '
        + 'WHERE db_reader.row_guard(row_to_json(db_reader_q.*)::text) IS NOT NULL',
    );
  });

  it('strict waits until the replica applied the position taken before the audit; never reached → Stale', async () => {
    const waited = fakes({ reached: [false, false, true] });
    const ok = await waited.engine.execute(fixed, [], options(waited.log, { freshness: 'strict' }).opts, 'corel.x.y');
    expect(ok.complete).toBe(true);
    const never = fakes({ reached: [false] });
    await expect(never.engine.execute(fixed, [], options(never.log, { freshness: 'strict' }).opts, 'corel.x.y'))
      .rejects.toBeInstanceOf(DbReaderStaleError);
    expect(never.log).toContain('finish stale');
    expect(never.log).not.toContain('declare');
  });

  it('a primary position is timed when it was asked, not when a late answer came', async () => {
    const { engine, log } = fakes();
    const primary = (engine as unknown as { primary: { snapshot: () => Promise<unknown> } }).primary;
    const original = primary.snapshot.bind(primary);
    primary.snapshot = async () => { await new Promise((resolve) => setTimeout(resolve, 300)); return original(); };
    const before = Date.now();
    await engine.execute(fixed, [], options(log).opts, 'corel.x.y');
    // replay exactly at the snapshot position: the bound is measured from the question (≥ 300 ms ago)
    const lag = engine.lag.lagMs('0/100');
    expect(typeof lag).toBe('number');
    expect(lag as number).toBeGreaterThanOrEqual(280); // the snapshot answered 300 ms after it was asked
  });

  it('bounded waits briefly, then bounds the staleness by the latest primary position confirmed at or below replay', async () => {
    // an idle primary re-confirms its position every sample: the bound stays small
    const idle = fakes({ reached: [false], behindBytes: 10, replayLsn: '0/90' });
    idle.engine.lag.record('0/80', Date.now() - 120_000);
    idle.engine.lag.record('0/80', Date.now() - 2_000);
    const ok = await idle.engine.execute(fixed, [], options(idle.log).opts, 'corel.x.y');
    expect(ok.replicaLagMs).toBeGreaterThanOrEqual(2_000);
    expect(ok.replicaLagMs).toBeLessThan(5_000);
    // a gap in the samples: the last confirmation at or below replay is 90 s old → Stale, though few bytes are missing
    const gap = fakes({ reached: [false], behindBytes: 10, replayLsn: '0/90' });
    gap.engine.lag.record('0/80', Date.now() - 90_000);
    await expect(gap.engine.execute(fixed, [], options(gap.log).opts, 'corel.x.y')).rejects.toBeInstanceOf(DbReaderStaleError);
    // the replica behind every known position (cold start, or stuck) → Stale
    const cold = fakes({ reached: [false], behindBytes: 10, replayLsn: '0/90' });
    await expect(cold.engine.execute(fixed, [], options(cold.log).opts, 'corel.x.y')).rejects.toBeInstanceOf(DbReaderStaleError);
    const old = fakes({ reached: [false], behindBytes: 10, replayLsn: '0/40' });
    old.engine.lag.record('0/50', Date.now() - 1_000);
    await expect(old.engine.execute(fixed, [], options(old.log).opts, 'corel.x.y')).rejects.toBeInstanceOf(DbReaderStaleError);
    // too many bytes behind
    const big = fakes({ reached: [false], behindBytes: 5000, replayLsn: '0/90' });
    big.engine.lag.record('0/80', Date.now() - 1_000);
    await expect(big.engine.execute(fixed, [], options(big.log).opts, 'corel.x.y')).rejects.toBeInstanceOf(DbReaderStaleError);
    // the target reached within the settle time → 0
    const caught = fakes({ reached: [false, false, true] });
    expect((await caught.engine.execute(fixed, [], options(caught.log).opts, 'corel.x.y')).replicaLagMs).toBe(0);
  });

  it('the gate in the snapshot: paused → Paused; grant version differs from the primary → Stale', async () => {
    const paused = fakes({ gate: { paused: true, grant_version: '7' } });
    await expect(paused.engine.execute(fixed, [], options(paused.log).opts, 'corel.x.y')).rejects.toBeInstanceOf(DbReaderPausedError);
    const behind = fakes({ gate: { paused: false, grant_version: '6' } });
    await expect(behind.engine.execute(fixed, [], options(behind.log).opts, 'corel.x.y')).rejects.toBeInstanceOf(DbReaderStaleError);
    expect(behind.log).not.toContain('declare');
  });

  it('a pause or a new grant version during the cursor stops before the next FETCH', async () => {
    const ok = { paused: false, grantVersion: '7' };
    const paused = fakes({ rows: [[1, 'a'], [2, 'b'], [3, 'c']], states: [ok, ok, { paused: true, grantVersion: '7' }] });
    await expect(paused.engine.execute(fixed, [], options(paused.log).opts, 'corel.x.y')).rejects.toBeInstanceOf(DbReaderPausedError);
    expect(paused.log.filter((entry) => entry.startsWith('fetch'))).toEqual(['fetch 2']);
    const regranted = fakes({ rows: [[1, 'a'], [2, 'b'], [3, 'c']], states: [ok, ok, { paused: false, grantVersion: '8' }] });
    await expect(regranted.engine.execute(fixed, [], options(regranted.log).opts, 'corel.x.y')).rejects.toBeInstanceOf(DbReaderStaleError);
  });

  it('complete: over the limit → ResultTooLarge without rows; page: cut, complete=false, audited truncated', async () => {
    const rows = [[1, 'a'], [2, 'b'], [3, 'c']];
    const whole = fakes({ rows });
    const wholeOpts = options(whole.log, { maxRows: 2 });
    await expect(whole.engine.execute(fixed, [], wholeOpts.opts, 'corel.x.y')).rejects.toBeInstanceOf(DbReaderResultTooLargeError);
    expect(wholeOpts.finishes[0]).toMatchObject({ outcome: 'result_too_large', rowCount: null, truncated: null });
    const page = fakes({ rows });
    const pageOpts = options(page.log, { maxRows: 2, result: 'page' });
    const result = await page.engine.execute(fixed, [], pageOpts.opts, 'corel.x.y');
    expect(result).toMatchObject({ rows: [[1, 'a'], [2, 'b']], complete: false });
    expect(pageOpts.finishes[0]).toMatchObject({ outcome: 'ok', rowCount: 2, truncated: true });
  });

  it('audit: a failing onAdmit → AuditUnavailable with no replica access and no onFinish; a failing onFinish → no result', async () => {
    const admit = fakes();
    const admitOpts = options(admit.log);
    admitOpts.opts.audit.onAdmit = async () => { throw new Error('db down'); };
    await expect(admit.engine.execute(fixed, [], admitOpts.opts, 'corel.x.y')).rejects.toBeInstanceOf(DbReaderAuditUnavailableError);
    expect(admit.log).toEqual(['primary.snapshot']);
    const finish = fakes();
    const finishOpts = options(finish.log);
    let calls = 0;
    finishOpts.opts.audit.onFinish = async () => { calls += 1; throw new Error('db down'); };
    await expect(finish.engine.execute(fixed, [], finishOpts.opts, 'corel.x.y')).rejects.toBeInstanceOf(DbReaderAuditUnavailableError);
    expect(calls).toBe(1);
    expect(finish.log).toContain('release:destroy');
  });

  it('a PostgreSQL error becomes QueryFailed with only its SQLSTATE, audited', async () => {
    const { engine, log } = fakes({ failOn: { prefix: 'DECLARE', code: '42501' } });
    const { opts, finishes } = options(log);
    const error = await engine.execute(fixed, [], opts, 'corel.x.y').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DbReaderQueryError);
    expect(error).toMatchObject({ sqlState: '42501' });
    expect(finishes[0]).toMatchObject({ outcome: 'error', errorSqlState: '42501' });
  });

  it('ad-hoc: rows stay JSON text; a revoked key stops before the next FETCH; duplicate output names are refused', async () => {
    const json = fakes({ fields: [{ name: 'row', dataTypeID: 25 }], rows: [['{"a":1}'], ['{"a":2}'], ['{"a":3}']] });
    let active = true;
    const adhoc = { kind: 'adhoc' as const, sql: 'SELECT 1 AS a', isAgentActive: async () => active };
    const ok = await json.engine.execute(adhoc, [], options(json.log).opts, 'db_reader.query');
    expect(ok.rowsJson).toEqual(['{"a":1}', '{"a":2}', '{"a":3}']);
    const revoked = fakes({ fields: [{ name: 'row', dataTypeID: 25 }], rows: [['{"a":1}'], ['{"a":2}'], ['{"a":3}']] });
    let checks = 0;
    // admission + after the queue + before FETCH 1 pass; revoked before FETCH 2
    const later = { ...adhoc, isAgentActive: async () => { checks += 1; return checks <= 3; } };
    const revokedOpts = options(revoked.log);
    await expect(revoked.engine.execute(later, [], revokedOpts.opts, 'db_reader.query')).rejects.toBeInstanceOf(DbReaderAgentRevokedError);
    expect(revoked.log.filter((entry) => entry.startsWith('fetch'))).toEqual(['fetch 2']);
    expect(revokedOpts.finishes).toHaveLength(1);
    expect(revokedOpts.finishes[0]).toMatchObject({ outcome: 'error', rowCount: null });
    const dup = fakes({ fields: [{ name: 'x', dataTypeID: 23 }, { name: 'x', dataTypeID: 23 }] });
    const error = await dup.engine.execute(adhoc, [], options(dup.log).opts, 'db_reader.query').catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'QueryFailed', sqlState: '42702' });
    active = false;
    await expect(json.engine.execute(adhoc, [], options(json.log).opts, 'db_reader.query')).rejects.toBeInstanceOf(DbReaderAgentRevokedError);
  });
  it('after the queue: a pause or a new grant version seen on the primary refuses before the audit and the replica', async () => {
    const paused = fakes({ states: [{ paused: true, grantVersion: '7' }] });
    await expect(paused.engine.execute(fixed, [], options(paused.log).opts, 'corel.x.y')).rejects.toBeInstanceOf(DbReaderPausedError);
    expect(paused.log).toEqual(['primary.snapshot']);
    const regranted = fakes({ states: [{ paused: false, grantVersion: '8' }] });
    await expect(regranted.engine.execute(fixed, [], options(regranted.log).opts, 'corel.x.y')).rejects.toBeInstanceOf(DbReaderStaleError);
    expect(regranted.log).toEqual(['primary.snapshot']);
  });

  it('a cancel during the audit is not lost: Canceled, audited once, no replica access', async () => {
    const { engine, log } = fakes();
    const controller = new AbortController();
    const { opts, finishes } = options(log, { signal: controller.signal });
    opts.audit.onAdmit = async () => { log.push('admit'); controller.abort(); };
    await expect(engine.execute(fixed, [], opts, 'corel.x.y')).rejects.toBeInstanceOf(DbReaderCanceledError);
    expect(log).not.toContain('acquire');
    expect(finishes.map((f) => f.outcome)).toEqual(['canceled']);
  });

  it('a deadline that expires during the last check wins over the result; the canceled session is destroyed', async () => {
    const { engine, log } = fakes({ stateDelayMs: 400 });
    const { opts, finishes } = options(log, { deadlineMs: 250 });
    await expect(engine.execute(fixed, [], opts, 'corel.x.y')).rejects.toBeInstanceOf(DbReaderTimeoutError);
    expect(finishes.map((f) => f.outcome)).toEqual(['timeout']);
    expect(log[log.length - 1]).toBe('release:destroy');
  });

  it('a PostgreSQL cancel (57014) keeps its SQLSTATE in the audit', async () => {
    const { engine, log } = fakes({ failOn: { prefix: 'DECLARE', code: '57014' } });
    const { opts, finishes } = options(log);
    await expect(engine.execute(fixed, [], opts, 'corel.x.y')).rejects.toBeInstanceOf(DbReaderTimeoutError);
    expect(finishes[0]).toMatchObject({ outcome: 'timeout', errorSqlState: '57014' });
  });

  it('ad-hoc: the row guard only covers the page; a row past it (sent as NULL) only marks the page incomplete', async () => {
    const { engine, log } = fakes({ fields: [{ name: 'row', dataTypeID: 25 }], rows: [['{"a":1}'], [null]] });
    const queries: string[] = [];
    const replica = (engine as unknown as { replica: { acquire: () => Promise<{ query: (t: string) => unknown }> } }).replica;
    const acquire = replica.acquire.bind(replica);
    replica.acquire = async () => {
      const session = await acquire();
      const query = session.query.bind(session);
      session.query = (text: string, ...rest: unknown[]) => { queries.push(text); return (query as (...a: unknown[]) => unknown)(text, ...rest); };
      return session;
    };
    const result = await engine.execute(
      { kind: 'adhoc', sql: 'SELECT a FROM t ORDER BY a', isAgentActive: async () => true }, [], options(log, { maxRows: 1, result: 'page' }).opts, 'db_reader.query',
    );
    expect(result.rowsJson).toEqual(['{"a":1}']);
    expect(result.complete).toBe(false);
    expect(queries.find((q) => q.startsWith('DECLARE'))).toContain('CASE WHEN row_number() OVER () <= 1 THEN db_reader.row_guard(');
  });

  it('bounded: a lagging snapshot that ages past 60 s while it is read gives no result', async () => {
    const { engine, log } = fakes({ reached: [false], behindBytes: 10, replayLsn: '0/90', rows: [[1, 'a']] });
    engine.lag.record('0/80', Date.now() - 55_000); // judged 55 s old at admission
    const realNow = Date.now;
    const primary = (engine as unknown as { primary: { state: () => Promise<unknown> } }).primary;
    const state = primary.state.bind(primary);
    let stateCalls = 0;
    // the first state() is after the queue (before admission); from the one inside the FETCH loop on, 10 s have passed
    primary.state = async () => { const answer = await state(); stateCalls += 1; if (stateCalls >= 2) Date.now = () => realNow() + 10_000; return answer; };
    try {
      const engineNow = engine as unknown as { now: () => number };
      engineNow.now = () => Date.now();
      await expect(engine.execute(fixed, [], options(log, { deadlineMs: 60_000 }).opts, 'corel.x.y')).rejects.toBeInstanceOf(DbReaderStaleError);
      expect(log).not.toContain('commit');
    } finally {
      Date.now = realNow;
    }
  });

  it('a page fetches no more rows than it still needs plus one', async () => {
    const { engine, log } = fakes({ rows: [[1, 'a'], [2, 'b'], [3, 'c'], [4, 'd']] });
    const result = await engine.execute(fixed, [], options(log, { maxRows: 1, result: 'page' }).opts, 'corel.x.y');
    expect(result.rows).toEqual([[1, 'a']]);
    expect(result.complete).toBe(false);
    expect(log.filter((entry) => entry.startsWith('fetch'))).toEqual(['fetch 2']);
  });

  it('a key revoked during the last FETCH (a short batch): no result, audited once', async () => {
    const { engine, log } = fakes({ fields: [{ name: 'row', dataTypeID: 25 }], rows: [['{"a":1}']] });
    let checks = 0;
    // admission, after the queue, before FETCH 1 pass; the check after the last batch fails
    const adhoc = { kind: 'adhoc' as const, sql: 'SELECT 1 AS a', isAgentActive: async () => { checks += 1; return checks <= 3; } };
    const { opts, finishes } = options(log);
    await expect(engine.execute(adhoc, [], opts, 'db_reader.query')).rejects.toBeInstanceOf(DbReaderAgentRevokedError);
    expect(log.filter((entry) => entry.startsWith('fetch'))).toEqual(['fetch 1']);
    expect(log).not.toContain('commit');
    expect(finishes).toHaveLength(1);
  });

  it('a failing key check (primary down) answers AuditUnavailable, before admission and before a FETCH', async () => {
    const down = async () => { throw Object.assign(new Error('connection lost'), { code: '08006' }); };
    const before = fakes();
    const beforeOpts = options(before.log);
    await expect(before.engine.execute({ kind: 'adhoc', sql: 'SELECT 1 AS a', isAgentActive: down }, [], beforeOpts.opts, 'db_reader.query'))
      .rejects.toBeInstanceOf(DbReaderAuditUnavailableError);
    expect(beforeOpts.finishes).toEqual([]);
    const during = fakes({ fields: [{ name: 'row', dataTypeID: 25 }], rows: [['{}'], ['{}'], ['{}']] });
    let calls = 0;
    const flaky = async () => { calls += 1; if (calls > 3) return down(); return true; };
    const duringOpts = options(during.log);
    await expect(during.engine.execute({ kind: 'adhoc', sql: 'SELECT 1 AS a', isAgentActive: flaky }, [], duringOpts.opts, 'db_reader.query'))
      .rejects.toBeInstanceOf(DbReaderAuditUnavailableError);
    expect(duringOpts.finishes.map((f) => [f.outcome, f.errorSqlState])).toEqual([['audit_unavailable', '08006']]);
  });

  it('a failing primary before admission answers AuditUnavailable (no raw driver error, no audit)', async () => {
    const { engine, log } = fakes();
    const { opts, finishes } = options(log);
    (engine as unknown as { primary: { snapshot: () => Promise<never> } }).primary.snapshot = async () => {
      throw Object.assign(new Error('connection refused'), { code: '08006' });
    };
    const error = await engine.execute(fixed, [], opts, 'corel.x.y').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DbReaderAuditUnavailableError);
    expect(finishes).toEqual([]);
  });

  it('ad-hoc rows are built from the whole row even when a column is named like the alias', async () => {
    const { engine, log } = fakes({ fields: [{ name: 'row', dataTypeID: 25 }], rows: [['{"db_reader_q":1}']] });
    const queries: string[] = [];
    const replica = (engine as unknown as { replica: { acquire: () => Promise<{ query: (t: string) => unknown }> } }).replica;
    const acquire = replica.acquire.bind(replica);
    replica.acquire = async () => {
      const session = await acquire();
      const query = session.query.bind(session);
      session.query = (text: string, ...rest: unknown[]) => { queries.push(text); return (query as (...a: unknown[]) => unknown)(text, ...rest); };
      return session;
    };
    await engine.execute({ kind: 'adhoc', sql: 'SELECT 1 AS db_reader_q', isAgentActive: async () => true }, [], options(log).opts, 'db_reader.query');
    expect(queries.find((q) => q.startsWith('DECLARE'))).toContain('row_to_json(db_reader_q.*)');
  });

});

describe('DB reader lanes', () => {
  it('a full queue answers Overloaded; a release hands the slot to the next waiter', async () => {
    const lane = new LaneSemaphore({ slots: 1, maxQueue: 1, maxWaitMs: 1000 });
    const first = await lane.acquire();
    const second = lane.acquire();
    await expect(lane.acquire()).rejects.toBeInstanceOf(DbReaderOverloadedError);
    first();
    const release = await second;
    expect(lane.stats).toEqual({ active: 1, waiting: 0 });
    release();
    expect(lane.stats).toEqual({ active: 0, waiting: 0 });
  });

  it('a request canceled before or while waiting answers Canceled, not Overloaded', async () => {
    const lane = new LaneSemaphore({ slots: 1, maxQueue: 5, maxWaitMs: 1000 });
    await lane.acquire();
    const before = new AbortController();
    before.abort();
    await expect(lane.acquire(before.signal)).rejects.toBeInstanceOf(DbReaderCanceledError);
    const during = new AbortController();
    const waiting = lane.acquire(during.signal);
    during.abort();
    await expect(waiting).rejects.toBeInstanceOf(DbReaderCanceledError);
    expect(lane.stats).toEqual({ active: 1, waiting: 0 });
  });

  it('the wait is also bounded by the caller', async () => {
    const lane = new LaneSemaphore({ slots: 1, maxQueue: 5, maxWaitMs: 60_000 });
    await lane.acquire();
    const started = Date.now();
    await expect(lane.acquire(undefined, 20)).rejects.toBeInstanceOf(DbReaderOverloadedError);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('a wait past maxWaitMs answers Overloaded', async () => {
    const lane = new LaneSemaphore({ slots: 1, maxQueue: 5, maxWaitMs: 10 });
    await lane.acquire();
    await expect(lane.acquire()).rejects.toBeInstanceOf(DbReaderOverloadedError);
  });

  it('with the interactive lane on, interactive and analytics have their own slots; off — one shared pool of three', () => {
    const on = createLanes(true);
    expect(on.interactive).not.toBe(on.analytics);
    const off = createLanes(false);
    expect(off.interactive).toBe(off.analytics);
  });
});
