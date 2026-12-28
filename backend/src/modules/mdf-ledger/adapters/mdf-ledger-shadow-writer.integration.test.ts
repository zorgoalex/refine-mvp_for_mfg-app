import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { TransactionClient } from '../../../database/database.types';
import type { MdfCardState, MdfProgressRow } from '../domain/mdf-ledger-types';
import { loadShadowLedger } from './mdf-ledger-shadow-ledger';
import { enterShadowWrite, ShadowWriteForbidden, writeShadowState, type ShadowTarget } from './mdf-ledger-shadow-writer';

/**
 * The write phase and the ledger reader on real PostgreSQL (migrations 315, 316, 324 in a disposable schema): what is
 * written is read back, only the difference is written, and a refused or failed write leaves everything as it was. How
 * the target is computed is covered by the domain tests.
 */
const enabled = process.env.MDF_ENGINE_INTEGRATION === '1';
const migrations = ['315_mdf_ledger_foundation.sql', '316_mdf_ledger_shadow.sql', '324_mdf_ledger_detail_totals.sql']
  .map((file) => readFileSync(new URL(`../../../../db/migrations/${file}`, import.meta.url), 'utf8'));

const row = (fields: Partial<MdfProgressRow> = {}): MdfProgressRow =>
  ({ cardKind: 'packet', cardId: '100', detailId: 1, kind: 'cut', roundId: null, qty: 2, ...fields });
const state = (fields: Partial<MdfCardState> = {}): MdfCardState =>
  ({ cardKind: 'packet', cardId: '100', heldColumn: null, heldRoundIds: [], noRefill: false, ...fields });
const target = (fields: Partial<ShadowTarget> = {}): ShadowTarget => ({
  rows: [row(), row({ kind: 'cut_rework', roundId: 5, qty: 1 }), row({ cardKind: 'bath', cardId: '7', kind: 'laminated', qty: 1 })],
  reservations: [{ bathId: 7, detailId: 1, qty: 1 }, { bathId: 8, detailId: 1, qty: 1 }],
  cardStates: [state({ heldColumn: 'completed', heldRoundIds: [5, 6] }), state({ cardKind: 'bath', cardId: '7', noRefill: true })],
  sourceStates: [{ kind: 'packet', id: '100', state: { confirmed: {}, completed: true } }],
  snapshotAt: '2026-12-16T00:00:00.000Z', ...fields,
});

describe.skipIf(!enabled)('MDF ledger shadow write phase on real PostgreSQL', { timeout: 120_000 }, () => {
  const schema = `e2e_mdf_ledger_writer_${randomUUID().replaceAll('-', '')}`;
  // Without public: DROP … IF EXISTS of 324 would otherwise find the ledger of the shared test database there.
  const connection = {
    host: process.env.PG_TAILSCALE_BIND_IP || process.env.PG_BIND_IP || '127.0.0.1',
    database: process.env.PG_DB, user: process.env.PG_USER, password: process.env.PG_PASSWORD, connectionTimeoutMillis: 5000,
    options: `-c search_path=${schema} -c statement_timeout=20000 -c jit=off`,
  };
  const admin = new Client(connection);
  const client = new Client(connection);
  const tx = { query: (text: string, params?: readonly unknown[]) => client.query(text, params as unknown[]) } as unknown as TransactionClient;

  const modeVersion = async () => Number((await admin.query('SELECT version FROM mdf_ledger_mode')).rows[0].version);
  const startRun = async () => Number((await admin.query('INSERT INTO mdf_ledger_shadow_runs DEFAULT VALUES RETURNING run_id')).rows[0].run_id);
  async function write(t: ShadowTarget, options: { version?: number; runId?: number } = {}) {
    const version = options.version ?? await modeVersion();
    const runId = options.runId ?? await startRun();
    await client.query('BEGIN');
    try {
      await enterShadowWrite(tx, runId, version);
      await writeShadowState(tx, version, t);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
  }
  /** Every ledger row with its version, times and physical place: a rewritten row is seen even when it looks the same. */
  const stored = async () => (await admin.query(`SELECT
    (SELECT jsonb_agg(to_jsonb(t) || jsonb_build_object('at', t.ctid::text) ORDER BY t.ctid) FROM mdf_card_progress t) AS progress,
    (SELECT jsonb_agg(to_jsonb(t) || jsonb_build_object('at', t.ctid::text) ORDER BY t.ctid) FROM mdf_bath_reservations t) AS reservations,
    (SELECT jsonb_agg(to_jsonb(t) || jsonb_build_object('at', t.ctid::text) ORDER BY t.ctid) FROM mdf_card_states t) AS states,
    (SELECT jsonb_agg(to_jsonb(t) || jsonb_build_object('at', t.ctid::text) ORDER BY t.ctid) FROM mdf_ledger_shadow_source_state t) AS sources`)).rows[0];
  /** A row that was only locked keeps its place and version; its `xmax` shows the lock. */
  const locks = async () => (await admin.query(`SELECT 'progress' AS t, ctid::text, xmax::text FROM mdf_card_progress
    UNION ALL SELECT 'reservations', ctid::text, xmax::text FROM mdf_bath_reservations UNION ALL SELECT 'states', ctid::text, xmax::text FROM mdf_card_states
    UNION ALL SELECT 'sources', ctid::text, xmax::text FROM mdf_ledger_shadow_source_state ORDER BY 1, 2`)).rows;

  beforeAll(async () => {
    await admin.connect(); await client.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    for (const sql of migrations) await admin.query(sql);
  }, 120_000);
  beforeEach(async () => {
    await admin.query("UPDATE mdf_ledger_mode SET mode = 'shadow' WHERE mode <> 'shadow'");
    await write(target({ rows: [], reservations: [], cardStates: [], sourceStates: [] }));
  });
  afterAll(async () => {
    await client.end();
    try {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      expect((await admin.query('SELECT 1 FROM pg_namespace WHERE nspname=$1', [schema])).rows).toHaveLength(0);
    } finally { await admin.end(); }
  }, 120_000);

  it('the reader returns what was written; the same target again touches no row', async () => {
    await write(target());
    const ledger = await loadShadowLedger(tx, await modeVersion());
    expect(ledger.rows).toHaveLength(3);
    expect(ledger.rows).toEqual(expect.arrayContaining([...target().rows]));
    expect(ledger.reservations).toEqual(expect.arrayContaining([...target().reservations]));
    expect([...ledger.cardStates.values()]).toEqual(expect.arrayContaining([...target().cardStates]));
    expect([...ledger.sourceStates.entries()]).toEqual([['packet:100', { confirmed: {}, completed: true }]]);
    expect(ledger.cursor).toBe('2026-12-16T00:00:00.000Z');

    const before = [await stored(), await locks()];
    await write(target());
    expect([await stored(), await locks()]).toEqual(before);
  });

  it('writes the difference: changed rows change, absent rows go, the rest and the source states stay', async () => {
    await write(target());
    const before = await stored();
    await write(target({ rows: [row({ qty: 1 }), row({ cardKind: 'bath', cardId: '7', kind: 'laminated', qty: 1 })],
      reservations: [{ bathId: 7, detailId: 1, qty: 2 }], cardStates: [state({ heldColumn: 'completed', heldRoundIds: [5] })],
      sourceStates: [] }));
    const ledger = await loadShadowLedger(tx, await modeVersion());
    expect(ledger.rows).toHaveLength(2);
    expect(ledger.rows).toEqual(expect.arrayContaining([row({ qty: 1 }), row({ cardKind: 'bath', cardId: '7', kind: 'laminated', qty: 1 })]));
    expect(ledger.reservations).toEqual([{ bathId: 7, detailId: 1, qty: 2 }]);
    expect([...ledger.cardStates.values()]).toEqual([state({ heldColumn: 'completed', heldRoundIds: [5] })]);
    expect([...ledger.sourceStates.keys()]).toEqual(['packet:100']);

    const after = await stored();
    const lamination = (s: typeof before) => s.progress.find((p: { kind: string }) => p.kind === 'laminated');
    expect(lamination(after)).toEqual(lamination(before));
    // The version of a card state counts its changes.
    expect(after.states.map((s: { card_id: string; version: number }) => [s.card_id, s.version])).toEqual([['100', 2]]);
  });

  it('a write that fails half-way leaves the rows, the source states and the cursor as they were', async () => {
    await write(target());
    const before = await stored();
    // The reservation breaks the check of its table after the progress rows are already written.
    await expect(write(target({ rows: [row({ qty: 9 })], reservations: [{ bathId: 7, detailId: 1, qty: 0 }],
      snapshotAt: '2026-12-17T00:00:00.000Z' }))).rejects.toMatchObject({ code: '23514' });
    expect(await stored()).toEqual(before);
  });

  it('a run marked aborted by a newer one and a mode that changed since the read write nothing', async () => {
    const before = await stored();
    const fenced = await startRun();
    await admin.query("UPDATE mdf_ledger_shadow_runs SET status = 'aborted', finished_at = now() WHERE run_id = $1", [fenced]);
    await expect(write(target(), { runId: fenced })).rejects.toThrow(new ShadowWriteForbidden('MDF_SHADOW_RUN_FENCED'));

    const version = await modeVersion();
    await admin.query("UPDATE mdf_ledger_mode SET mode = 'legacy'");
    await expect(write(target())).rejects.toBeInstanceOf(ShadowWriteForbidden);
    await admin.query("UPDATE mdf_ledger_mode SET mode = 'shadow'");
    await expect(write(target(), { version })).rejects.toThrow(new ShadowWriteForbidden('MDF_SHADOW_MODE_CHANGED'));
    expect(await stored()).toEqual(before);
  });

  it('a cursor of another mode version is void: the history is read again', async () => {
    await write(target());
    expect((await loadShadowLedger(tx, await modeVersion() + 1)).cursor).toBeNull();
  });
});
