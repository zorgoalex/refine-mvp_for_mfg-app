import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { ConfigService } from '@nestjs/config';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BackendEnv } from '../../../config/env.validation';
import { DatabaseService } from '../../../database/database.service';
import type { PerformanceQueryTelemetryService } from '../../../performance/performance-query-telemetry.service';
import { MdfLedgerShadowService } from './mdf-ledger-shadow.service';

/**
 * The shadow reconstructor on the live test database. The ledger (migrations 315, 316, 324) lives in a
 * disposable schema first on the search path; every live table is read from `public`. Every statement the run sends is
 * intercepted: writes may only target the ledger and its report tables, and the read phase is READ ONLY.
 */
const enabled = process.env.MDF_ENGINE_INTEGRATION === '1';
const migrations = ['315_mdf_ledger_foundation.sql', '316_mdf_ledger_shadow.sql', '324_mdf_ledger_detail_totals.sql']
  .map((file) => readFileSync(new URL(`../../../../db/migrations/${file}`, import.meta.url), 'utf8'));
const STATE_TABLES = ['mdf_card_progress', 'mdf_bath_reservations', 'mdf_card_states'];
const LEDGER_TABLES = new Set([...STATE_TABLES, 'mdf_ledger_shadow_source_state', 'mdf_ledger_shadow_runs', 'mdf_ledger_shadow_mismatches']);
// Any data-modifying statement anywhere in the text (CTEs included); `DO UPDATE SET` / `FOR UPDATE` are not targets.
const WRITE_ANYWHERE = /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?)\s+([a-z_."]+)/gi;
const NOT_TARGET = new Set(['set', 'nowait', 'of', 'skip']);
const writeTargets = (sql: string) => [...sql.matchAll(WRITE_ANYWHERE)].map((m) => m[1]!.toLowerCase()).filter((t) => !NOT_TARGET.has(t));

describe.skipIf(!enabled)('MDF ledger shadow reconstructor on the live test database', { timeout: 600_000 }, () => {
  const schema = `e2e_mdf_ledger_shadow_${randomUUID().replaceAll('-', '')}`;
  const host = process.env.PG_TAILSCALE_BIND_IP || process.env.PG_BIND_IP || '127.0.0.1';
  const control = new Client({ host, database: process.env.PG_DB, user: process.env.PG_USER, password: process.env.PG_PASSWORD,
    connectionTimeoutMillis: 5000, options: '-c statement_timeout=60000 -c jit=off' });
  let database: DatabaseService;
  let service: MdfLedgerShadowService;
  const statements: string[] = [];
  // The shared database may hold no ledger, or the one of migration 315.
  const publicCounts = async () => {
    const counts: Record<string, number> = {};
    for (const t of STATE_TABLES) {
      if ((await control.query('SELECT to_regclass($1) AS t', [`public.${t}`])).rows[0].t === null) continue;
      counts[t] = Number((await control.query(`SELECT count(*) AS n FROM public.${t}`)).rows[0].n);
    }
    return counts;
  };
  let before: Record<string, number>;

  beforeAll(async () => {
    await control.connect();
    await control.query(`CREATE SCHEMA ${schema}`);
    before = await publicCounts();
    // Without public: DROP … IF EXISTS of 324 would otherwise find the ledger of the shared test database there.
    await control.query(`SET search_path=${schema}`);
    for (const sql of migrations) await control.query(sql);
    await control.query(`UPDATE ${schema}.mdf_ledger_mode SET mode = 'shadow'`);
    const url = new URL('postgresql://localhost');
    url.hostname = host; url.pathname = `/${process.env.PG_DB}`;
    url.username = process.env.PG_USER ?? ''; url.password = process.env.PG_PASSWORD ?? '';
    url.searchParams.set('options', `-c search_path=${schema},public`);
    const values: Partial<BackendEnv> = { DATABASE_URL: url.toString(), DATABASE_QUERY_TIMEOUT_MS: 30000,
      DATABASE_SSL: false, DATABASE_POOL_MIN: 0, DATABASE_POOL_MAX: 2 };
    database = new DatabaseService({ get: (key: keyof BackendEnv) => values[key] } as ConfigService<BackendEnv, true>,
      { measure: <T>(_sql: string, operation: () => Promise<T>) => operation() } as PerformanceQueryTelemetryService);
    service = new MdfLedgerShadowService(database, { BACKEND_MDF_LEDGER_SHADOW: 'true' });
    const original = Client.prototype.query;
    vi.spyOn(Client.prototype, 'query').mockImplementation(function (this: Client, ...args: unknown[]) {
      const first = args[0];
      const text = typeof first === 'string' ? first : (first as { text?: string })?.text;
      if (this !== control && typeof text === 'string') statements.push(text);
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    } as typeof Client.prototype.query);
  }, 120_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    await database?.onModuleDestroy();
    try {
      await control.query(`SET search_path=public; DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      expect((await control.query('SELECT 1 FROM pg_namespace WHERE nspname=$1', [schema])).rows).toHaveLength(0);
    } finally { await control.end(); }
  }, 120_000);

  it('runs twice on live data, writes only the ledger in its own schema, and a second run without facts changes nothing', async () => {
    const first = await service.run();
    const report = async (runId: number) => (await control.query(
      `SELECT kind, class, reason, count(*)::int AS n FROM ${schema}.mdf_ledger_shadow_mismatches WHERE run_id = $1
       GROUP BY 1, 2, 3 ORDER BY 4 DESC LIMIT 40`, [runId])).rows;
    const runError = (await control.query(`SELECT error FROM ${schema}.mdf_ledger_shadow_runs WHERE run_id = $1`, [first!.runId])).rows[0]?.error;
    // Optional: the run report into a file for inspection (vitest hides the output of passed tests).
    const note = (...parts: unknown[]) => process.env.MDF_SHADOW_REPORT_FILE
      && appendFileSync(process.env.MDF_SHADOW_REPORT_FILE, `${parts.map((p) => typeof p === 'string' ? p : JSON.stringify(p)).join(' ')}\n`);
    note('first run', first, runError ?? '', await report(first!.runId));
    if (process.env.MDF_SHADOW_REPORT_BRIEF !== '1') note('unexpected examples', (await control.query(`SELECT kind, reason, card_kind, card_id, order_id, detail_id, legacy_value, ledger_value
      FROM ${schema}.mdf_ledger_shadow_mismatches WHERE run_id = $1 AND class = 'unexpected' ORDER BY kind, reason, mismatch_id LIMIT 40`,
    [first!.runId])).rows);
    note('coverage pairs', (await control.query(`SELECT legacy_value::text AS legacy, ledger_value::text AS ledger, count(*)::int AS n
      FROM ${schema}.mdf_ledger_shadow_mismatches WHERE run_id = $1 AND kind = 'detail_coverage_server' AND class = 'unexpected'
      GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 15`, [first!.runId])).rows);
    note('coverage samples', (await control.query(`SELECT m.detail_id::int, m.order_id::int, m.legacy_value::text AS legacy, m.ledger_value::text AS ledger,
      (SELECT jsonb_agg(jsonb_build_array(p.card_kind, p.card_id, p.kind, p.qty)) FROM ${schema}.mdf_card_progress p WHERE p.detail_id = m.detail_id) AS rows
      FROM ${schema}.mdf_ledger_shadow_mismatches m WHERE m.run_id = $1 AND m.kind = 'detail_coverage_server' AND m.class = 'unexpected'
      ORDER BY m.mismatch_id LIMIT 12`, [first!.runId])).rows);
    note('column pairs', (await control.query(`SELECT card_kind, reason, legacy_value::text AS legacy, ledger_value::text AS ledger, count(*)::int AS n
      FROM ${schema}.mdf_ledger_shadow_mismatches WHERE run_id = $1 AND kind = 'card_column' AND class = 'unexpected'
      GROUP BY 1, 2, 3, 4 ORDER BY 5 DESC LIMIT 20`, [first!.runId])).rows);
    note('unexpected by reason', (await control.query(`SELECT kind, reason, (array_agg(coalesce(card_kind || ':' || card_id, 'detail:' || detail_id::text)
      || ' ' || coalesce(legacy_value::text, '') || '→' || coalesce(ledger_value::text, '') ORDER BY mismatch_id))[1:4] AS samples, count(*)::int AS n
      FROM ${schema}.mdf_ledger_shadow_mismatches WHERE run_id = $1 AND class = 'unexpected' GROUP BY 1, 2 ORDER BY 4 DESC`, [first!.runId])).rows);
    note('diagnostic examples', (await control.query(`SELECT kind, reason, card_kind, card_id FROM ${schema}.mdf_ledger_shadow_mismatches
      WHERE run_id = $1 AND class = 'diagnostic' AND kind <> 'unresolved_composition' LIMIT 20`, [first!.runId])).rows);
    expect(first?.status).toBe('completed');
    // Every row with its times and versions (observation times of the source states excluded).
    const digest = async () => (await control.query(`SELECT ${STATE_TABLES.map((t) =>
      `(SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) FROM ${schema}.${t} t)`).join(' || ')} ||
      (SELECT md5(coalesce(string_agg(source_kind || source_id || state_json::text, '|' ORDER BY source_kind, source_id), ''))
        FROM ${schema}.mdf_ledger_shadow_source_state WHERE source_kind <> 'cursor') AS d`)).rows[0].d as string;
    const afterFirst = await digest();

    const second = await service.run();
    note('second run', second);
    expect(second?.status).toBe('completed');
    expect(second?.counts.facts).toBe(0);
    expect(await digest()).toBe(afterFirst);

    // Writes: only ledger/report tables, unqualified (resolved to the disposable schema by the search path).
    const writes = statements.flatMap(writeTargets);
    expect(writes.length).toBeGreaterThan(0);
    for (const table of writes) expect(LEDGER_TABLES.has(table), table).toBe(true);
    expect(await publicCounts()).toEqual(before);
  });

  it('an interrupted run is closed by the next one; a mode switch before the write aborts the run without a report', async () => {
    const stale = Number((await control.query(`INSERT INTO ${schema}.mdf_ledger_shadow_runs DEFAULT VALUES RETURNING run_id`)).rows[0].run_id);
    let switched = false;
    const interrupted = new MdfLedgerShadowService(database, { BACKEND_MDF_LEDGER_SHADOW: 'true' },
      { beforeWrite: async () => {
        switched = true;
        await control.query(`UPDATE ${schema}.mdf_ledger_mode SET mode = 'legacy'`);
        await control.query(`UPDATE ${schema}.mdf_ledger_mode SET mode = 'shadow'`);
      } });
    const result = await interrupted.run();
    expect(switched).toBe(true);
    expect(result?.status).toBe('aborted');
    const runs = (await control.query(`SELECT run_id::int, status, error FROM ${schema}.mdf_ledger_shadow_runs WHERE run_id IN ($1, $2)
      ORDER BY run_id`, [stale, result!.runId])).rows;
    expect(runs).toMatchObject([{ status: 'aborted', error: 'interrupted' }, { status: 'aborted', error: 'MDF_SHADOW_MODE_CHANGED' }]);
    expect((await control.query(`SELECT count(*)::int AS n FROM ${schema}.mdf_ledger_shadow_mismatches WHERE run_id = $1`, [result!.runId])).rows)
      .toEqual([{ n: 0 }]);
    // The next run under the new mode version completes (its cursor is void: the history is read again, nothing doubles).
    const after = await service.run();
    expect(after?.status).toBe('completed');
  });

  it('a mode switch between the ledger and the report aborts the run without a report', async () => {
    const interrupted = new MdfLedgerShadowService(database, { BACKEND_MDF_LEDGER_SHADOW: 'true' },
      { beforeReport: async () => { await control.query(`UPDATE ${schema}.mdf_ledger_mode SET mode = 'legacy'`); } });
    try {
      const result = await interrupted.run();
      expect(result?.status).toBe('aborted');
      expect((await control.query(`SELECT status, error FROM ${schema}.mdf_ledger_shadow_runs WHERE run_id = $1`, [result!.runId])).rows)
        .toEqual([{ status: 'aborted', error: 'MDF_SHADOW_MODE_CHANGED' }]);
      expect((await control.query(`SELECT count(*)::int AS n FROM ${schema}.mdf_ledger_shadow_mismatches WHERE run_id = $1`, [result!.runId])).rows)
        .toEqual([{ n: 0 }]);
    } finally {
      await control.query(`UPDATE ${schema}.mdf_ledger_mode SET mode = 'shadow' WHERE mode = 'legacy'`);
    }
  });

  it('a report that fails leaves nothing of itself: the last completed report stays the last one', async () => {
    const table = `${schema}.mdf_ledger_shadow_mismatches`;
    const completed = async () => Number((await control.query(`SELECT max(run_id) AS id FROM ${schema}.mdf_ledger_shadow_runs WHERE status = 'completed'`)).rows[0].id);
    const previous = await service.run();
    expect(previous?.status).toBe('completed');
    const total = Number((await control.query(`SELECT count(*) AS n FROM ${table} WHERE run_id = $1`, [previous!.runId])).rows[0].n);
    expect(total).toBeGreaterThan(0);
    const failing = new MdfLedgerShadowService(database, { BACKEND_MDF_LEDGER_SHADOW: 'true' }, { beforeWrite: async () => {
      await control.query(`CREATE FUNCTION ${schema}.fail_report() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        RAISE EXCEPTION 'E2E report failure'; END $$`);
      // Fires at the commit, when every difference has been written.
      await control.query(`CREATE CONSTRAINT TRIGGER fail_report AFTER UPDATE ON ${schema}.mdf_ledger_shadow_runs DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW WHEN (NEW.status = 'completed') EXECUTE FUNCTION ${schema}.fail_report()`);
    } });
    try {
      const result = await failing.run();
      expect(result?.status).toBe('failed');
      expect((await control.query(`SELECT status, error FROM ${schema}.mdf_ledger_shadow_runs WHERE run_id = $1`, [result!.runId])).rows)
        .toEqual([{ status: 'failed', error: 'E2E report failure' }]);
      expect((await control.query(`SELECT count(*)::int AS n FROM ${table} WHERE run_id = $1`, [result!.runId])).rows).toEqual([{ n: 0 }]);
      expect(await completed()).toBe(previous!.runId);
    } finally {
      await control.query(`DROP TRIGGER IF EXISTS fail_report ON ${schema}.mdf_ledger_shadow_runs`);
      await control.query(`DROP FUNCTION IF EXISTS ${schema}.fail_report()`);
    }
  });
});
