import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { TransactionClient } from '../../../database/database.types';
import { shadowComponents } from '../domain/mdf-ledger-shadow-components';
import type { ShadowProofs } from '../domain/mdf-ledger-shadow-facts';
import type { ShadowDetail, ShadowSnapshot } from '../domain/mdf-ledger-shadow-types';
import { enterShadowWrite, ShadowWriteForbidden, writeShadowBatch, type ShadowComponentOutcome } from './mdf-ledger-shadow-writer';

/**
 * The write phase on real PostgreSQL (migrations 315 + 316 in a disposable schema): seeding, idempotency, lamination
 * attribution and quarantine, a detail transfer with a live reservation (reset), a revocation under lamination (reset),
 * a rework change and the mode guard. Snapshots are synthetic: the live read phase is covered by the service test.
 */
const enabled = process.env.MDF_ENGINE_INTEGRATION === '1';
const migrations = ['315_mdf_ledger_foundation.sql', '316_mdf_ledger_shadow.sql']
  .map((file) => readFileSync(new URL(`../../../../db/migrations/${file}`, import.meta.url), 'utf8'));

const detail = (detailId: number, fields: Partial<ShadowDetail> = {}): ShadowDetail => ({
  detailId, orderId: 1, orderOpen: true, quantity: 2, stageRank: 10, laminatedBy: null, fingerprint: 'f', mdf: true, rounds: [], ...fields,
});
const snapshot = (fields: Partial<ShadowSnapshot> = {}): ShadowSnapshot => ({
  snapshotAt: '2026-12-16T00:00:00Z', details: new Map([[1, detail(1)]]),
  packets: [{ packetId: '100', sourceVersion: 1, createdAt: '2026-12-01T00:00:00Z', rework: false, items: [{ detailId: 1, quantity: 2 }],
    unresolvedCount: 0, wholeOrderIds: [], completed: true, returned: false, versions: [] }],
  bazisSets: [], baths: [{ bathId: '7', createdAt: '2026-12-02T00:00:00Z', complete: true, items: [{ detailId: 1, orderId: 1, quantity: 2 }] }],
  manualMoves: [], facts: [], thresholds: { packed: 50, laminated: 30, issued: 90 }, ...fields,
});
const proofs = (cut: Record<string, Record<number, number>>, baths: Record<string, boolean> = {}, revoked: Record<string, number[]> = {}): ShadowProofs => ({
  cards: new Map(Object.entries(cut).map(([key, qty]) => [key as `packet:${string}`, {
    confirmed: new Map(Object.entries(qty).map(([d, q]) => [Number(d), { qty: q, factId: `f-${key}-${q}`, at: '2026-12-03T00:00:00Z',
      steps: [{ qty: q, factId: `f-${key}-${q}`, at: '2026-12-03T00:00:00Z', source: 'auto' as const }] }])),
    revoked: new Map((revoked[key] ?? []).map((d) => [d, `r-${key}`])), unprovable: false, completed: true,
  }])),
  baths: new Map(Object.entries(baths).map(([id, laminated]) => [id, { laminated, unprovable: false, withdrawn: !laminated, autoReserveBlocked: false }])),
});

describe.skipIf(!enabled)('MDF ledger shadow write phase on real PostgreSQL', { timeout: 120_000 }, () => {
  const schema = `e2e_mdf_ledger_writer_${randomUUID().replaceAll('-', '')}`;
  const connection = {
    host: process.env.PG_TAILSCALE_BIND_IP || process.env.PG_BIND_IP || '127.0.0.1',
    database: process.env.PG_DB, user: process.env.PG_USER, password: process.env.PG_PASSWORD, connectionTimeoutMillis: 5000,
    options: `-c search_path=${schema},public -c statement_timeout=20000 -c jit=off`,
  };
  const admin = new Client({ ...connection, options: '-c statement_timeout=20000 -c jit=off' });
  const client = new Client(connection);
  const tx = { query: (text: string, params?: readonly unknown[]) => client.query(text, params as unknown[]), raw: client } as unknown as TransactionClient;
  let run = 0;

  const modeVersion = async () => Number((await admin.query(`SELECT version FROM ${schema}.mdf_ledger_mode`)).rows[0].version);
  async function write(s: ShadowSnapshot, p: ShadowProofs, version?: number): Promise<ShadowComponentOutcome[]> {
    run = Number((await admin.query(`INSERT INTO ${schema}.mdf_ledger_shadow_runs DEFAULT VALUES RETURNING run_id`)).rows[0].run_id);
    const v = version ?? await modeVersion();
    await client.query('BEGIN');
    try {
      await enterShadowWrite(tx, run, 0, v);
      const outcomes = await writeShadowBatch(tx, { runId: run, snapshot: s, proofs: p, facts: [], keepFactsSince: '2026-12-01T00:00:00Z',
        actorUserId: 1, held: new Set(), modeVersion: v }, shadowComponents(s, (await ledgerEdges())));
      await client.query('COMMIT');
      return outcomes;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }
  const ledgerEdges = async () => (await admin.query(`SELECT card_kind, card_id, detail_id::int FROM ${schema}.mdf_card_membership
    WHERE closed_at IS NULL AND card_kind <> 'order'`)).rows.map((r) => ({ card: `${r.card_kind}:${r.card_id}` as `packet:${string}`, detailId: r.detail_id }));
  const rows = async (sql: string) => (await admin.query(sql.replaceAll('$S', schema))).rows;
  const allocations = () => rows(`SELECT order_id::int, bath_cut_result_id::text AS bath, qty, state FROM $S.mdf_supply_allocations
    WHERE state <> 'released' ORDER BY allocation_id`);

  beforeAll(async () => {
    await admin.connect(); await client.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.query(`SET search_path=${schema},public`);
    for (const sql of migrations) await admin.query(sql);
  }, 120_000);
  beforeEach(async () => {
    await admin.query(`UPDATE ${schema}.mdf_ledger_mode SET mode = 'shadow' WHERE mode <> 'shadow'`);
    await admin.query('BEGIN');
    await admin.query("SELECT set_config('mdf_ledger.writer', 'seed', true)");
    await admin.query(`TRUNCATE ${schema}.mdf_ledger_detail_owners, ${schema}.mdf_card_membership, ${schema}.mdf_card_progress,
      ${schema}.mdf_card_evidence, ${schema}.mdf_supply_allocations, ${schema}.mdf_reattribution_ops, ${schema}.mdf_card_states,
      ${schema}.mdf_card_hold_episodes, ${schema}.mdf_card_hold_reasons, ${schema}.mdf_quarantine, ${schema}.mdf_ledger_shadow_source_state CASCADE`);
    await admin.query('COMMIT');
  });
  afterAll(async () => {
    await client.end();
    try {
      await admin.query(`SET search_path=public; DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      expect((await admin.query('SELECT 1 FROM pg_namespace WHERE nspname=$1', [schema])).rows).toHaveLength(0);
    } finally { await admin.end(); }
  }, 120_000);

  it('seeds a confirmed packet and reserves its supply for the bath; a second run with the same proofs writes nothing', async () => {
    const outcomes = await write(snapshot(), proofs({ 'packet:100': { 1: 2 } }));
    expect(outcomes.map((o) => o.status)).toEqual(['ok']);
    expect(outcomes[0]!.status === 'ok' && outcomes[0]!.view.cards.map((c) => [c.card, c.column])).toEqual([
      ['bath:7', 'baths_ready'], ['packet:100', 'completed']]);
    expect(await allocations()).toEqual([{ order_id: 1, bath: '7', qty: 2, state: 'reserved' }]);
    const evidence = await rows('SELECT origin_key, kind, system_reason FROM $S.mdf_card_evidence');
    expect(evidence).toEqual([{ origin_key: 'shadow:packet:100:1:1:seed:f-packet:100-2', kind: 'seed', system_reason: 'shadow_reconstructor' }]);
    await write(snapshot(), proofs({ 'packet:100': { 1: 2 } }));
    expect(await rows('SELECT count(*)::int AS n FROM $S.mdf_card_evidence')).toEqual([{ n: 1 }]);
    expect(await allocations()).toEqual([{ order_id: 1, bath: '7', qty: 2, state: 'reserved' }]);
  });

  it('R2.3: lamination consumes the proven supply; lamination without cut is quarantined and resolved by a later cut', async () => {
    const s = snapshot({ details: new Map([[1, detail(1)], [2, detail(2)]]),
      baths: [snapshot().baths[0]!, { bathId: '8', createdAt: '2026-12-02T00:00:00Z', complete: true, items: [{ detailId: 2, orderId: 1, quantity: 2 }] }] });
    await write(s, proofs({ 'packet:100': { 1: 2 } }, { 7: true, 8: true }));
    expect(await allocations()).toEqual([{ order_id: 1, bath: '7', qty: 2, state: 'consumed' }]);
    expect(await rows("SELECT detail_id::int, reason, card_id FROM $S.mdf_quarantine WHERE resolved_at IS NULL"))
      .toEqual([{ detail_id: 2, reason: 'unattributed_lamination', card_id: '8' }]);
    const withCut = { ...s, packets: [...s.packets, { ...s.packets[0]!, packetId: '101', items: [{ detailId: 2, quantity: 2 }] }] };
    await write(withCut, proofs({ 'packet:100': { 1: 2 }, 'packet:101': { 2: 2 } }, { 7: true, 8: true }));
    expect(await rows('SELECT count(*)::int AS n FROM $S.mdf_quarantine WHERE resolved_at IS NULL')).toEqual([{ n: 0 }]);
    expect((await allocations()).map((a) => [a.bath, a.state])).toEqual([['7', 'consumed'], ['8', 'consumed']]);
  });

  it('R3.6: a detail moved to another order with a live reservation is reset, transferred and seeded again', async () => {
    await write(snapshot(), proofs({ 'packet:100': { 1: 2 } }));
    const moved = snapshot({ details: new Map([[1, detail(1, { orderId: 2 })]]),
      baths: [{ ...snapshot().baths[0]!, items: [{ detailId: 1, orderId: 2, quantity: 2 }] }] });
    const outcomes = await write(moved, proofs({ 'packet:100': { 1: 2 } }));
    // codex r1-12: the reset on the normal path is reported.
    expect(outcomes.map((o) => [o.status, 'resetReason' in o ? o.resetReason : null])).toEqual([['reset', 'MDF_SHADOW_OWNER_CHANGED']]);
    expect(await rows('SELECT order_id::int FROM $S.mdf_ledger_detail_owners')).toEqual([{ order_id: 2 }]);
    expect(await allocations()).toEqual([{ order_id: 2, bath: '7', qty: 2, state: 'reserved' }]);
    expect(await rows(`SELECT membership_generation, close_reason FROM $S.mdf_card_membership WHERE card_kind = 'packet' ORDER BY 1`))
      .toEqual([{ membership_generation: 1, close_reason: 'shadow_reset' }, { membership_generation: 2, close_reason: null }]);
  });

  it('R2.5: a revocation under a laminated bath resets the component; the lamination stays quarantined without cut', async () => {
    await write(snapshot(), proofs({ 'packet:100': { 1: 2 } }, { 7: true }));
    const outcomes = await write(snapshot(), proofs({ 'packet:100': {} }, { 7: true }, { 'packet:100': [1] }));
    expect(outcomes.map((o) => o.status)).toEqual(['reset']);
    expect(await allocations()).toEqual([]);
    expect(await rows("SELECT detail_id::int, reason FROM $S.mdf_quarantine WHERE resolved_at IS NULL"))
      .toEqual([{ detail_id: 1, reason: 'unattributed_lamination' }]);
  });

  it('agy r1-1: a laminated bath packed later keeps its lamination and consumed supply (no withdrawal)', async () => {
    await write(snapshot(), proofs({ 'packet:100': { 1: 2 } }, { 7: true }));
    const packed = proofs({ 'packet:100': { 1: 2 } });
    packed.baths.set('7', { laminated: false, unprovable: false, withdrawn: false, autoReserveBlocked: false });
    expect((await write(snapshot({ details: new Map([[1, detail(1, { stageRank: 50 })]]) }), packed)).map((o) => o.status)).toEqual(['ok']);
    expect(await allocations()).toEqual([{ order_id: 1, bath: '7', qty: 2, state: 'consumed' }]);
    expect(await rows(`SELECT done_qty FROM $S.mdf_card_progress WHERE card_kind = 'bath' AND stage = 'laminated'`)).toEqual([{ done_qty: 2 }]);
  });

  it('codex r2-2: a recorded lamination survives a reset of its component (owner change elsewhere)', async () => {
    const s0 = snapshot({ details: new Map([[1, detail(1)], [2, detail(2)]]),
      packets: [{ ...snapshot().packets[0]!, items: [{ detailId: 1, quantity: 2 }, { detailId: 2, quantity: 1 }] }] });
    await write(s0, proofs({ 'packet:100': { 1: 2, 2: 1 } }, { 7: true }));
    const packed = proofs({ 'packet:100': { 1: 2, 2: 1 } });
    packed.baths.set('7', { laminated: false, unprovable: false, withdrawn: false, autoReserveBlocked: false });
    // Detail 2 (same component through the packet) moves to order 2: reset; detail 1 is packed, its bath stays laminated.
    const s1 = snapshot({ ...s0, details: new Map([[1, detail(1, { stageRank: 50 })], [2, detail(2, { orderId: 2 })]]) });
    expect((await write(s1, packed)).map((o) => o.status)).toEqual(['reset']);
    expect(await allocations()).toEqual([{ order_id: 1, bath: '7', qty: 2, state: 'consumed' }]);
  });

  it('codex r2-13/14: a fenced run (marked aborted) or a changed mode version writes nothing', async () => {
    const v = await modeVersion();
    await admin.query(`UPDATE ${schema}.mdf_ledger_mode SET mode = 'legacy'`);
    await admin.query(`UPDATE ${schema}.mdf_ledger_mode SET mode = 'shadow'`);
    await expect(write(snapshot(), proofs({ 'packet:100': { 1: 2 } }), v)).rejects.toBeInstanceOf(ShadowWriteForbidden);
    run = Number((await admin.query(`INSERT INTO ${schema}.mdf_ledger_shadow_runs DEFAULT VALUES RETURNING run_id`)).rows[0].run_id);
    await admin.query(`UPDATE ${schema}.mdf_ledger_shadow_runs SET status = 'aborted', finished_at = now() WHERE run_id = $1`, [run]);
    await client.query('BEGIN');
    await expect(enterShadowWrite(tx, run, 0, await modeVersion())).rejects.toBeInstanceOf(ShadowWriteForbidden);
    await client.query('ROLLBACK');
    expect(await rows('SELECT count(*)::int AS n FROM $S.mdf_card_membership')).toEqual([{ n: 0 }]);
  });

  it('codex r4-1: a direct move takes the piece from a bath with a recorded stage lamination; no quarantine', async () => {
    const one = snapshot({ details: new Map([[1, detail(1, { quantity: 1 })]]),
      packets: [{ ...snapshot().packets[0]!, items: [{ detailId: 1, quantity: 1 }] }],
      baths: [{ ...snapshot().baths[0]!, items: [{ detailId: 1, orderId: 1, quantity: 1 }] },
        { bathId: '8', createdAt: '2026-12-03T00:00:00Z', complete: true, items: [{ detailId: 1, orderId: 1, quantity: 1 }] }] });
    await write(one, proofs({ 'packet:100': { 1: 1 } }, { 7: true }));
    expect((await allocations()).map((a) => [a.bath, a.state])).toEqual([['7', 'consumed']]);
    const moved = proofs({ 'packet:100': { 1: 1 } }, { 8: true });
    moved.baths.set('7', { laminated: false, unprovable: false, withdrawn: true, displaced: true, autoReserveBlocked: false });
    await write(one, moved);
    expect((await allocations()).map((a) => [a.bath, a.state])).toEqual([['8', 'consumed']]);
    expect(await rows('SELECT count(*)::int AS n FROM $S.mdf_quarantine WHERE resolved_at IS NULL')).toEqual([{ n: 0 }]);
  });

  it('codex/agy r5-1: an older bath that only reserved the piece gives it to a bath laminated later; stable on rerun', async () => {
    const one = snapshot({ details: new Map([[1, detail(1, { quantity: 2 })]]),
      packets: [{ ...snapshot().packets[0]!, items: [{ detailId: 1, quantity: 1 }] }],
      baths: [{ ...snapshot().baths[0]!, items: [{ detailId: 1, orderId: 1, quantity: 1 }] },
        { bathId: '8', createdAt: '2026-12-03T00:00:00Z', complete: true, items: [{ detailId: 1, orderId: 1, quantity: 1 }] }] });
    await write(one, proofs({ 'packet:100': { 1: 1 } }));
    expect((await allocations()).map((a) => [a.bath, a.state])).toEqual([['7', 'reserved']]);
    for (let i = 0; i < 2; i++) {
      await write(one, proofs({ 'packet:100': { 1: 1 } }, { 8: true }));
      expect((await allocations()).map((a) => [a.bath, a.state])).toEqual([['8', 'consumed']]);
      expect(await rows('SELECT count(*)::int AS n FROM $S.mdf_quarantine WHERE resolved_at IS NULL')).toEqual([{ n: 0 }]);
    }
  });

  it('codex r5-3: a lamination return raises the bath balance generation', async () => {
    await write(snapshot(), proofs({ 'packet:100': { 1: 2 } }, { 7: true }));
    await write(snapshot(), proofs({ 'packet:100': { 1: 2 } }, { 7: false }));
    expect(await rows(`SELECT balance_generation FROM $S.mdf_card_membership WHERE card_kind = 'bath' AND closed_at IS NULL`))
      .toEqual([{ balance_generation: 2 }]);
    expect(await rows(`SELECT e.kind, e.balance_generation FROM $S.mdf_card_evidence e JOIN $S.mdf_card_progress p USING (progress_id)
      WHERE p.card_kind = 'bath' ORDER BY e.evidence_id`)).toEqual([{ kind: 'lamination_confirm', balance_generation: 1 },
      { kind: 'revoke', balance_generation: 2 }]);
  });

  it('codex r3-9: an incomplete bath held by a round is reported as a conflict, never reset in a loop', async () => {
    const round = [{ roundId: 5, addedAt: '2026-12-01T00:00:00Z', closedAt: null, closeReason: null }];
    const held = snapshot({ details: new Map([[1, detail(1, { rounds: round })]]),
      baths: [{ ...snapshot().baths[0]!, complete: false }] });
    const outcomes: string[] = [];
    const episodes = () => rows(`SELECT count(*)::int AS n FROM $S.mdf_card_hold_episodes`);
    outcomes.push(...(await write(held, proofs({ 'packet:100': { 1: 2 } }))).map((o) => o.status));
    const afterFirst = await episodes(); // the packet and the bath, both held by the detail in the round
    for (let i = 0; i < 2; i++) outcomes.push(...(await write(held, proofs({ 'packet:100': { 1: 2 } }))).map((o) => o.status));
    expect(outcomes[0]).toBe('ok');
    expect(outcomes.slice(1)).not.toContain('reset');
    expect(await rows(`SELECT max(membership_generation)::int AS g FROM $S.mdf_card_membership`)).toEqual([{ g: 1 }]);
    expect(await episodes()).toEqual(afterFirst);
  });

  it('R2.2: a rework designation change closes the membership generation and opens the next one', async () => {
    await write(snapshot(), proofs({ 'packet:100': { 1: 2 } }));
    const rework = snapshot({ packets: [{ ...snapshot().packets[0]!, rework: true }] });
    expect((await write(rework, proofs({ 'packet:100': { 1: 2 } }))).map((o) => o.status)).toEqual(['ok']);
    expect(await rows(`SELECT membership_generation, is_rework, close_reason FROM $S.mdf_card_membership WHERE card_kind = 'packet' ORDER BY 1`))
      .toEqual([{ membership_generation: 1, is_rework: false, close_reason: 'rework_changed' },
        { membership_generation: 2, is_rework: true, close_reason: null }]);
    // Rework work is not supply: the bath lost its reservation.
    expect(await allocations()).toEqual([]);
  });

  it('the mode guard: after `legacy` the batch stops with ShadowWriteForbidden and writes nothing', async () => {
    await admin.query(`UPDATE ${schema}.mdf_ledger_mode SET mode = 'legacy'`);
    await expect(write(snapshot(), proofs({ 'packet:100': { 1: 2 } }))).rejects.toBeInstanceOf(ShadowWriteForbidden);
    expect(await rows('SELECT count(*)::int AS n FROM $S.mdf_card_membership')).toEqual([{ n: 0 }]);
  });
});
