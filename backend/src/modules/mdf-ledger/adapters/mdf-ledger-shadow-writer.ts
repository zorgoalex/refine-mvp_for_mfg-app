// Shadow reconstructor: the write phase of one batch (stage 3, plan R2.5, R2.6, R3.6, R4.1, R4.6). One READ COMMITTED
// transaction per batch, writer `reconstructor`, the protocol of migration 315; every component in its own savepoint
// (deferred checks are made immediate before the savepoint is released). A ledger conflict resets the component and
// seeds it again from the proven quantities; a second conflict is reported, the component stays as it was.
import type { TransactionClient } from '../../../database/database.types';
import { planMdfObligations, type MdfObligationPlan } from '../domain/mdf-ledger-obligations';
import {
  bathLaminationWrites, cardStateTargets, desiredCards, episodeDecisions, factCardKey, ledgerView, obligationInput, sourceStateUpdates,
  type ShadowLedgerView,
} from '../domain/mdf-ledger-shadow-batch';
import type { ShadowComponent } from '../domain/mdf-ledger-shadow-components';
import type { ShadowProofs } from '../domain/mdf-ledger-shadow-facts';
import { reconcileShadowComponent, type ShadowMembership, type ShadowWrite } from '../domain/mdf-ledger-shadow-reconcile';
import type { ShadowFact, ShadowSnapshot } from '../domain/mdf-ledger-shadow-types';
import { loadShadowLedger, type ShadowLedgerState } from './mdf-ledger-shadow-ledger';

export const SHADOW_SYSTEM_REASON = 'shadow_reconstructor';

export interface ShadowWriteContext {
  runId: number;
  snapshot: ShadowSnapshot;
  proofs: ShadowProofs;
  /** Facts applied by this run (their ids are remembered per card). */
  facts: readonly ShadowFact[];
  /** Applied fact ids older than this are pruned from the source state. */
  keepFactsSince: string;
  /** System user of the reconstructor (`resolved_by` of quarantine). */
  actorUserId: number;
  /** Cards whose live manual move was made while held (R4.3): never a manual state or a held-free placement. */
  held: ReadonlySet<string>;
  /** Version of the mode row the run read in its snapshot: a write under another version is refused (codex r2-14). */
  modeVersion: number;
}

export type ShadowComponentOutcome =
  | { status: 'ok' | 'reset'; component: ShadowComponent; view: ShadowLedgerView; resetReason?: string }
  | { status: 'conflict' | 'error'; component: ShadowComponent; reason: string };

/** A conflict of the plan or of a migration 315 guard: the component is reset and seeded again (R2.5). */
export class ShadowLedgerConflict extends Error {
  constructor(readonly code: string) { super(code); }
}
/** The ledger refuses the writer itself (mode left `shadow`): the run stops, nothing more is written. */
export class ShadowWriteForbidden extends Error {}

const LEDGER_ERROR = /^MDF_LEDGER_[A-Z_]+/;
function classify(error: unknown): 'conflict' | 'forbidden' | 'error' {
  if (error instanceof ShadowLedgerConflict) return 'conflict';
  const e = error as { code?: string; message?: string };
  const code = LEDGER_ERROR.exec(e?.message ?? '')?.[0];
  if (!code) return 'error';
  if (code === 'MDF_LEDGER_WRITE_FORBIDDEN' || code === 'MDF_LEDGER_ISOLATION_FORBIDDEN') return 'forbidden';
  return e.code === '23514' || e.code === '55000' ? 'conflict' : 'error';
}
const errorText = (error: unknown) => String((error as Error)?.message ?? error).slice(0, 200);
const conflictCode = (error: unknown) => error instanceof ShadowLedgerConflict ? error.code
  : LEDGER_ERROR.exec((error as Error)?.message ?? '')?.[0] ?? 'MDF_SHADOW_CONFLICT';

/** Prepares the batch transaction: writer flag, timeouts and the fences (codex r2-13/14): the run is still the running
 * one (a new instance marks it aborted first, under this row lock) and the mode is still `shadow` at the version the run
 * read. Both rows stay share-locked to the commit. Called once, right after BEGIN. */
export async function enterShadowWrite(tx: TransactionClient, runId: number, batch: number, modeVersion: number): Promise<void> {
  await tx.query("SET LOCAL statement_timeout = '30s'");
  await tx.query("SET LOCAL lock_timeout = '1s'");
  await tx.query("SELECT set_config('mdf_ledger.writer', 'reconstructor', true)");
  await tx.query("SELECT set_config('mdf_ledger.op', '', true), set_config('mdf_ledger.op_key', $1, true)", [`shadow:${runId}:${batch}`]);
  const run = (await tx.query<{ status: string }>('SELECT status FROM mdf_ledger_shadow_runs WHERE run_id = $1 FOR SHARE', [runId])).rows[0];
  if (run?.status !== 'running') throw new ShadowWriteForbidden('MDF_SHADOW_RUN_FENCED');
  const mode = (await tx.query<{ mode: string; version: string }>('SELECT mode, version::text FROM mdf_ledger_mode WHERE singleton FOR SHARE')).rows[0];
  if (mode?.mode !== 'shadow' || Number(mode.version) !== modeVersion) throw new ShadowWriteForbidden('MDF_SHADOW_MODE_CHANGED');
}

export async function writeShadowBatch(tx: TransactionClient, ctx: ShadowWriteContext, components: readonly ShadowComponent[])
  : Promise<ShadowComponentOutcome[]> {
  const outcomes: ShadowComponentOutcome[] = [];
  for (const component of components) {
    await tx.query('SAVEPOINT shadow_component');
    try {
      const { view, resetReason } = await writeComponent(tx, ctx, component, false);
      await settle(tx);
      // A reset made on the normal path (a detail changed its owner) is reported like any other (codex r1-12).
      outcomes.push(resetReason ? { status: 'reset', component, view, resetReason } : { status: 'ok', component, view });
      continue;
    } catch (error) {
      await tx.query('ROLLBACK TO SAVEPOINT shadow_component');
      const kind = classify(error);
      if (kind === 'forbidden') throw new ShadowWriteForbidden(errorText(error));
      if (kind === 'error') { outcomes.push({ status: 'error', component, reason: errorText(error) }); continue; }
      // No reset (R2.5, codex r3-9): obligations of a held bath are untouchable until the hold ends, and the same conflict
      // as the one that reset this component last time, without a new fact, is reported again rather than looped.
      const code = conflictCode(error);
      if (code === 'MDF_SHADOW_FROZEN_BATH_OBLIGATION' || await repeatedConflict(tx, ctx, component, code)) {
        outcomes.push({ status: 'conflict', component, reason: errorText(error) });
        continue;
      }
      try {
        const { view } = await writeComponent(tx, ctx, component, true, code);
        await settle(tx);
        outcomes.push({ status: 'reset', component, view, resetReason: errorText(error) });
      } catch (second) {
        await tx.query('ROLLBACK TO SAVEPOINT shadow_component');
        if (classify(second) === 'forbidden') throw new ShadowWriteForbidden(errorText(second));
        outcomes.push({ status: classify(second) === 'conflict' ? 'conflict' : 'error', component,
          reason: `${errorText(error)} / ${errorText(second)}`.slice(0, 200) });
      }
    }
  }
  return outcomes;
}

/** Deferred checks of the component now, so a failure is caught by its own savepoint. */
async function settle(tx: TransactionClient) {
  await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
  await tx.query('SET CONSTRAINTS ALL DEFERRED');
  await tx.query('RELEASE SAVEPOINT shadow_component');
}

async function setOp(tx: TransactionClient, op: string) {
  await tx.query("SELECT set_config('mdf_ledger.op', $1, true)", [op]);
}

async function repeatedConflict(tx: TransactionClient, ctx: ShadowWriteContext, c: ShadowComponent, code: string): Promise<boolean> {
  const cards = new Set<string>(c.cards);
  if (ctx.facts.some((f) => { const key = factCardKey(f); return key !== null && cards.has(key); })) return false;
  const states = (await loadShadowLedger(tx, { detailIds: c.detailIds, cardKeys: c.cards })).sourceStates;
  return c.cards.some((key) => states.get(key)?.lastConflict === code);
}

async function writeComponent(tx: TransactionClient, ctx: ShadowWriteContext, c: ShadowComponent, reset: boolean, conflict?: string)
  : Promise<{ view: ShadowLedgerView; resetReason?: string }> {
  const { snapshot, proofs } = ctx;
  const filter = { detailIds: c.detailIds, cardKeys: c.cards };
  let before = await loadShadowLedger(tx, filter);
  const ownerChanged = c.detailIds.some((d) => {
    const owner = before.owners.get(d);
    const live = snapshot.details.get(d);
    return owner !== undefined && live !== undefined && owner !== live.orderId;
  });
  // Recorded lamination survives a reset unless withdrawn (codex r2-2): carried into the new generation.
  const carried = new Map<string, Map<number, number>>();
  if (reset || ownerChanged) {
    for (const b of before.balances) {
      if (b.cardKind !== 'bath' || b.stage !== 'laminated' || !b.membershipOpen || b.doneQty <= 0) continue;
      const perDetail = carried.get(b.cardId) ?? new Map<number, number>();
      perDetail.set(b.detailId, (perDetail.get(b.detailId) ?? 0) + b.doneQty);
      carried.set(b.cardId, perDetail);
    }
    await resetComponent(tx, ctx, c, before);
    before = await loadShadowLedger(tx, filter);
  }
  const resetReason = !reset && ownerChanged ? 'MDF_SHADOW_OWNER_CHANGED' : undefined;

  // a. owners, memberships, card balances.
  const memberships = before.memberships.filter((m) => m.cardKind !== 'order');
  const reconcile = reconcileShadowComponent({ cards: desiredCards(snapshot, proofs, c), details: snapshot.details, memberships,
    balances: before.balances.filter((b) => b.membershipOpen), owners: before.owners, lastGeneration: before.lastGeneration });
  const balanceChanges = await applyReconcile(tx, reconcile.writes);
  // Re-read only after a write (the ledger is written by this run alone).
  let ledger = reconcile.writes.length ? await loadShadowLedger(tx, filter) : before;

  // a2. bath lamination; a3. manual card states.
  const lamination = bathLaminationWrites(snapshot, proofs, c, ledger, ctx.runId, carried);
  const bumped = new Set<string>();
  for (const w of lamination.writes) {
    let m = w.m;
    // A withdrawal of lamination is a revocation: the bath membership's balance generation grows (stage-2 R4.4, codex r5-3).
    if (w.evidence.kind === 'revoke') {
      const key = `${m.cardId}|${m.detailId}`;
      if (!bumped.has(key)) {
        bumped.add(key);
        await tx.query(`UPDATE mdf_card_membership SET balance_generation = balance_generation + 1
          WHERE (card_kind, card_id, detail_id, scope, membership_generation) = ('bath', $1, $2, 'position', $3) AND closed_at IS NULL`,
        [m.cardId, m.detailId, m.generation]);
      }
      m = { ...m, balanceGeneration: m.balanceGeneration + 1 };
    }
    const progressId = await writeProgress(tx, m, 'laminated', null, false, w.progressId, w.doneQty);
    const origin = w.evidence.kind === 'revoke' ? `shadow:bath:${m.cardId}:${m.generation}:${m.balanceGeneration}:revoke:run${ctx.runId}` : w.evidence.originKey;
    await writeEvidence(tx, progressId, origin, w.evidence.kind, w.doneQty, m.balanceGeneration, null, m.orderId);
    balanceChanges.push({ progressId, orderId: w.m.orderId, previousDone: w.previous });
  }
  const stateTargets = cardStateTargets(snapshot, c, ledger, ctx.held);
  for (const s of stateTargets) {
    const [kind, ...rest] = s.card.split(':');
    await tx.query(`INSERT INTO mdf_card_states (card_kind, card_id, manual_column, auto_reserve_blocked) VALUES ($1, $2, $3, $4)
      ON CONFLICT (card_kind, card_id) DO UPDATE SET manual_column = EXCLUDED.manual_column,
        auto_reserve_blocked = EXCLUDED.auto_reserve_blocked, version = mdf_card_states.version + 1, updated_at = now()`,
    [kind, rest.join(':'), s.manualColumn, s.autoReserveBlocked]);
  }
  if (lamination.writes.length || stateTargets.length) ledger = await loadShadowLedger(tx, filter);

  // b. obligations: attribution of lamination, reservations, releases. Lamination is attributed afresh every run
  // (earlier `unattributed_lamination` quarantine does not count); what stays unproven is quarantined (R2.3) and the
  // plan is made again without that position's supply.
  const otherQuarantine = ledger.quarantine.filter((q) => q.reason !== 'unattributed_lamination');
  const attributing = new Set(lamination.laminatedBathIds);
  const unattributed = new Set<number>();
  let plan: MdfObligationPlan | undefined;
  for (let attempt = 0; attempt < 5; attempt++) {
    const quarantine = [...otherQuarantine, ...[...unattributed].map((detailId) => ({ detailId, reason: 'unattributed_lamination' }))];
    plan = planMdfObligations(obligationInput({ snapshot, proofs, component: c, ledger: { ...ledger, quarantine }, before,
      laminationReturns: lamination.returns, laminatedBathIds: lamination.laminatedBathIds, balanceChanges }));
    const unproven = plan.conflicts.filter((x) => x.code === 'LAMINATION_INCONSISTENT' && attributing.has(x.bathId)
      && x.consumed < x.laminated && !unattributed.has(x.detailId));
    if (!unproven.length) break;
    for (const x of unproven) if (x.code === 'LAMINATION_INCONSISTENT') unattributed.add(x.detailId);
  }
  if (!plan || plan.conflicts.length) throw new ShadowLedgerConflict(`MDF_SHADOW_${plan?.conflicts[0]?.code ?? 'PLAN'}`);
  await applyObligations(tx, ctx, plan, ledger);

  // c. quarantine of lamination without proven cut (R2.3), resolved when the cut appears.
  const quarantineChanged = await applyQuarantine(tx, ctx, c, unattributed);
  const planWrites = plan.balanceCreates.length + plan.balanceUpdates.length + plan.transitions.length + plan.inserts.length;
  if (planWrites || quarantineChanged) ledger = await loadShadowLedger(tx, filter);
  let view = ledgerView(snapshot, proofs, c, ledger, plan);

  // d. hold episodes; e. source states (same transaction, R4.1).
  const decisions = episodeDecisions(snapshot, proofs, c, ledger, view, ctx.held);
  for (const d of decisions) {
    const [kind, ...rest] = d.card.split(':');
    if (d.op === 'close') {
      await tx.query(`UPDATE mdf_card_hold_episodes SET ended_at = now(), end_reason = 'round_closed'
        WHERE episode_id = $1 AND ended_at IS NULL`, [d.episodeId]);
    } else if (d.op === 'held_manual') {
      await tx.query('UPDATE mdf_card_hold_episodes SET held_manual_column = $2 WHERE episode_id = $1 AND ended_at IS NULL',
        [d.episodeId, d.heldManualColumn]);
    } else {
      const episode = await tx.query<{ episode_id: string }>(`INSERT INTO mdf_card_hold_episodes
        (card_kind, card_id, held_column, held_manual_column, basis_json, start_request_id)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6) RETURNING episode_id::text`,
      [kind, rest.join(':'), d.heldColumn, d.heldManualColumn, JSON.stringify({ source: SHADOW_SYSTEM_REASON, run: ctx.runId,
        ...(d.columnUnknown ? { columnUnknown: true } : {}) }),
        `shadow:${ctx.runId}`]);
      for (const r of d.reasons ?? []) {
        await tx.query(`INSERT INTO mdf_card_hold_reasons (episode_id, order_id, round_id, detail_id) VALUES ($1, $2, $3, $4)
          ON CONFLICT DO NOTHING`, [episode.rows[0]!.episode_id, r.orderId, r.roundId, r.detailId]);
      }
    }
  }
  // The comparison and the stored column see the episodes as committed in this run (codex r2-12).
  if (decisions.length) {
    ledger = { ...ledger, episodes: (await loadShadowLedger(tx, filter)).episodes };
    view = ledgerView(snapshot, proofs, c, ledger, plan);
  }
  for (const u of sourceStateUpdates(snapshot, proofs, c, ledger, view, ctx.facts, ctx.keepFactsSince, plan.readyBathIds, conflict)) {
    await tx.query(`INSERT INTO mdf_ledger_shadow_source_state (source_kind, source_id, state_json, observed_at)
      VALUES ($1, $2, $3::jsonb, $4::timestamptz)
      ON CONFLICT (source_kind, source_id) DO UPDATE SET state_json = EXCLUDED.state_json, observed_at = EXCLUDED.observed_at`,
    [u.kind, u.id, JSON.stringify(u.state), snapshot.snapshotAt]);
  }
  return { view, resetReason };
}

/** R3.6 steps 2–5 (the proven quantities of step 1 are the run's proofs, R4.6; step 6 is the normal path after it). */
async function resetComponent(tx: TransactionClient, ctx: ShadowWriteContext, c: ShadowComponent, ledger: ShadowLedgerState) {
  const cards = c.cards.map(String);
  await setOp(tx, 'return');
  await tx.query(`UPDATE mdf_supply_allocations SET state = 'released'
    WHERE state <> 'released' AND (detail_id = ANY($1::bigint[]) OR ('bath:' || bath_cut_result_id::text) = ANY($2::text[]))`,
  [c.detailIds, cards]);
  await setOp(tx, '');
  for (const b of ledger.balances.filter((x) => x.membershipOpen && x.doneQty > 0)) {
    await tx.query('UPDATE mdf_card_progress SET done_qty = 0 WHERE progress_id = $1', [b.progressId]);
    await writeEvidence(tx, b.progressId, `shadow:reset:${ctx.runId}:${b.progressId}`, 'revoke', 0,
      ledger.memberships.find((m) => m.cardKind === b.cardKind && m.cardId === b.cardId && m.detailId === b.detailId
        && m.scope === b.scope && m.generation === b.membershipGeneration)?.balanceGeneration ?? 1, b.roundId, b.orderId);
  }
  await tx.query(`UPDATE mdf_card_membership SET closed_at = now(), close_reason = 'shadow_reset'
    WHERE closed_at IS NULL AND (detail_id = ANY($1::bigint[]) OR (card_kind || ':' || card_id) = ANY($2::text[]))`, [c.detailIds, cards]);
  await tx.query(`UPDATE mdf_card_hold_episodes SET ended_at = now(), end_reason = 'shadow_reset'
    WHERE ended_at IS NULL AND (card_kind || ':' || card_id) = ANY($1::text[])`, [cards]);
  await tx.query(`UPDATE mdf_quarantine SET resolved_at = now(), resolved_by = $2, note = 'shadow_reset'
    WHERE resolved_at IS NULL AND detail_id = ANY($1::bigint[])`, [c.detailIds, ctx.actorUserId]);
  // Owner transfer after nothing stays open at the previous owner (migration 315 protocol, op `transfer`).
  await setOp(tx, 'transfer');
  for (const detailId of c.detailIds) {
    const live = ctx.snapshot.details.get(detailId);
    const owner = ledger.owners.get(detailId);
    if (live && owner !== undefined && owner !== live.orderId) {
      await tx.query('UPDATE mdf_ledger_detail_owners SET order_id = $2 WHERE detail_id = $1', [detailId, live.orderId]);
    }
  }
  await setOp(tx, '');
}

type BalanceChange = { progressId: number; orderId: number; previousDone: number };

async function applyReconcile(tx: TransactionClient, writes: readonly ShadowWrite[]): Promise<BalanceChange[]> {
  const changes: BalanceChange[] = [];
  const progressIds = new Map<string, number>();
  for (const w of writes) {
    switch (w.op) {
      case 'owner':
        if (w.transfer) throw new ShadowLedgerConflict('MDF_SHADOW_OWNER_TRANSFER_OUTSIDE_RESET');
        await tx.query('INSERT INTO mdf_ledger_detail_owners (detail_id, order_id) VALUES ($1, $2) ON CONFLICT (detail_id) DO NOTHING',
          [w.detailId, w.orderId]);
        break;
      case 'open_membership':
        await tx.query(`INSERT INTO mdf_card_membership (card_kind, card_id, detail_id, scope, membership_generation, order_id, is_rework)
          VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [w.m.cardKind, w.m.cardId, w.m.detailId, w.m.scope, w.m.generation, w.m.orderId, w.m.isRework]);
        break;
      case 'close_membership':
        await tx.query(`UPDATE mdf_card_membership SET closed_at = now(), close_reason = $6
          WHERE (card_kind, card_id, detail_id, scope, membership_generation) = ($1, $2, $3, $4, $5) AND closed_at IS NULL`,
        [w.m.cardKind, w.m.cardId, w.m.detailId, w.m.scope, w.m.generation, w.reason]);
        break;
      case 'bump_balance_generation':
        await tx.query(`UPDATE mdf_card_membership SET balance_generation = $6
          WHERE (card_kind, card_id, detail_id, scope, membership_generation) = ($1, $2, $3, $4, $5) AND closed_at IS NULL`,
        [w.m.cardKind, w.m.cardId, w.m.detailId, w.m.scope, w.m.generation, w.to]);
        break;
      case 'progress': {
        const rowKey = `${w.m.cardKind}|${w.m.cardId}|${w.m.detailId}|${w.m.scope}|${w.m.generation}|${w.stage}|${w.roundId}|${w.isRework}`;
        const known = w.progressId ?? progressIds.get(rowKey) ?? null;
        const previous = known === null ? 0 : await currentDone(tx, known);
        const progressId = await writeProgress(tx, w.m, w.stage, w.roundId, w.isRework, known, w.doneQty);
        progressIds.set(rowKey, progressId);
        await writeEvidence(tx, progressId, w.evidence.originKey, w.evidence.kind, w.evidence.asserted, w.m.balanceGeneration, w.evidence.roundId,
          w.m.orderId);
        changes.push({ progressId, orderId: w.m.orderId, previousDone: previous });
        break;
      }
      default: {
        const never: never = w;
        throw new Error(`MDF_SHADOW_UNKNOWN_WRITE ${(never as ShadowWrite).op}`);
      }
    }
  }
  return changes;
}

async function currentDone(tx: TransactionClient, progressId: number): Promise<number> {
  return (await tx.query<{ done_qty: number }>('SELECT done_qty FROM mdf_card_progress WHERE progress_id = $1', [progressId])).rows[0]?.done_qty ?? 0;
}

async function writeProgress(tx: TransactionClient, m: ShadowMembership, stage: string, roundId: number | null, isRework: boolean,
  progressId: number | null, doneQty: number): Promise<number> {
  if (progressId !== null) {
    await tx.query('UPDATE mdf_card_progress SET done_qty = $2 WHERE progress_id = $1', [progressId, doneQty]);
    return progressId;
  }
  const row = await tx.query<{ progress_id: string }>(`INSERT INTO mdf_card_progress
    (card_kind, card_id, detail_id, scope, membership_generation, order_id, stage, round_id, is_rework, done_qty)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING progress_id::text`,
  [m.cardKind, m.cardId, m.detailId, m.scope, m.generation, m.orderId, stage, roundId, isRework, doneQty]);
  return Number(row.rows[0]!.progress_id);
}

async function writeEvidence(tx: TransactionClient, progressId: number, originKey: string, kind: string, asserted: number,
  balanceGeneration: number, roundId: number | null, orderId: number) {
  await tx.query(`INSERT INTO mdf_card_evidence
    (progress_id, origin_key, kind, asserted_qty, balance_generation, round_id, recorded_order_id, system_reason)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (origin_key, progress_id) DO NOTHING`,
  [progressId, originKey.slice(0, 300), kind, asserted, balanceGeneration, roundId, orderId, SHADOW_SYSTEM_REASON]);
}

/** Migration 315 executor order (see `MdfObligationPlan`). */
async function applyObligations(tx: TransactionClient, ctx: ShadowWriteContext, plan: MdfObligationPlan, ledger: ShadowLedgerState) {
  const tempProgress = new Map<number, number>();
  const raising: Array<{ progressId: number; doneQty: number }> = [];
  const lowering: Array<{ progressId: number; doneQty: number }> = [];
  const doneOf = new Map(ledger.balances.map((b) => [b.progressId, b.doneQty]));
  for (const u of plan.balanceUpdates) ((doneOf.get(u.progressId) ?? 0) <= u.doneQty ? raising : lowering).push(u);
  // (1) «весь заказ» supply rows: a membership of the order card, then the row.
  for (const create of plan.balanceCreates) {
    const key = `order|${create.orderId}|${create.detailId}|position`;
    let m = ledger.memberships.find((x) => x.cardKind === 'order' && x.cardId === String(create.orderId) && x.detailId === create.detailId);
    if (!m) {
      m = { cardKind: 'order', cardId: String(create.orderId), detailId: create.detailId, scope: 'position',
        generation: (ledger.lastGeneration.get(key) ?? 0) + 1, orderId: create.orderId, isRework: false, balanceGeneration: 1 };
      await tx.query(`INSERT INTO mdf_card_membership (card_kind, card_id, detail_id, scope, membership_generation, order_id, is_rework)
        VALUES ('order', $1, $2, 'position', $3, $4, false)`, [m.cardId, m.detailId, m.generation, m.orderId]);
    }
    const progressId = await writeProgress(tx, m, 'cut', null, false, null, create.doneQty);
    tempProgress.set(create.tempProgressId, progressId);
    await writeEvidence(tx, progressId, `shadow:order:${create.orderId}:${m.generation}:${m.balanceGeneration}:whole_order_confirm:run${ctx.runId}`,
      'whole_order_confirm', create.doneQty, m.balanceGeneration, null, create.orderId);
  }
  const balanceUpdate = async (u: { progressId: number; doneQty: number }) => {
    const b = ledger.balances.find((x) => x.progressId === u.progressId);
    const m = b && ledger.memberships.find((x) => x.cardKind === b.cardKind && x.cardId === b.cardId && x.detailId === b.detailId
      && x.scope === b.scope && x.generation === b.membershipGeneration);
    if (!b || !m) throw new ShadowLedgerConflict('MDF_SHADOW_BALANCE_UPDATE_UNKNOWN_ROW');
    await tx.query('UPDATE mdf_card_progress SET done_qty = $2 WHERE progress_id = $1', [u.progressId, u.doneQty]);
    await writeEvidence(tx, u.progressId, `shadow:order:${b.cardId}:${b.membershipGeneration}:${m.balanceGeneration}:recalc:${u.doneQty}:run${ctx.runId}`,
      (doneOf.get(u.progressId) ?? 0) <= u.doneQty ? 'whole_order_confirm' : 'revoke', u.doneQty, m.balanceGeneration, null, b.orderId);
  };
  for (const u of raising) await balanceUpdate(u);
  // (2) reattribution pairs.
  for (const pair of plan.reattributionPairs) {
    await tx.query(`INSERT INTO mdf_reattribution_ops (op_key, bath_cut_result_id, detail_id, consumed_before)
      VALUES (current_setting('mdf_ledger.op_key'), $1, $2, $3)`, [pair.bathId, pair.detailId, pair.consumedBefore]);
  }
  const transition = async (allocationId: number, from: string, to: string, op: string) => {
    await setOp(tx, op === 'none' ? '' : op);
    const r = await tx.query('UPDATE mdf_supply_allocations SET state = $3 WHERE allocation_id = $1 AND state = $2', [allocationId, from, to]);
    if (r.rowCount !== 1) throw new ShadowLedgerConflict('MDF_SHADOW_ALLOCATION_MOVED');
  };
  // (3) transitions of existing rows.
  for (const t of plan.transitions.filter((x) => x.allocationId > 0).sort((a, b) => a.allocationId - b.allocationId)) {
    await transition(t.allocationId, t.from, t.to, t.op);
  }
  // (4) inserts; (5) transitions of inserted rows.
  const tempAllocation = new Map<number, number>();
  for (const i of plan.inserts) {
    await setOp(tx, i.op === 'none' ? '' : i.op);
    const progressId = i.progressId < 0 ? tempProgress.get(i.progressId) : i.progressId;
    if (progressId === undefined) throw new Error('MDF_SHADOW_TEMP_PROGRESS_UNKNOWN');
    const r = await tx.query<{ allocation_id: string }>(`INSERT INTO mdf_supply_allocations
      (progress_id, detail_id, order_id, bath_cut_result_id, qty, state, cause_key) VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING allocation_id::text`,
    [progressId, i.detailId, i.orderId, i.bathId, i.qty, i.state, `shadow:${ctx.runId}:${i.reason}`.slice(0, 300)]);
    tempAllocation.set(i.tempAllocationId, Number(r.rows[0]!.allocation_id));
  }
  for (const t of plan.transitions.filter((x) => x.allocationId < 0)) {
    const id = tempAllocation.get(t.allocationId);
    if (id === undefined) throw new Error('MDF_SHADOW_TEMP_ALLOCATION_UNKNOWN');
    await transition(id, t.from, t.to, t.op);
  }
  await setOp(tx, '');
  // (6) lowered balances.
  for (const u of lowering) await balanceUpdate(u);
}

/** Returns whether a quarantine row was opened or resolved. */
async function applyQuarantine(tx: TransactionClient, ctx: ShadowWriteContext, c: ShadowComponent, unattributed: ReadonlySet<number>)
  : Promise<boolean> {
  let changed = false;
  const rows = await tx.query<{ bath: string; detail_id: string; order_id: string; generation: number; laminated: number; consumed: string }>(`
    SELECT p.card_id AS bath, p.detail_id::text, p.order_id::text, p.membership_generation AS generation, p.done_qty AS laminated,
      COALESCE((SELECT SUM(a.qty) FROM mdf_supply_allocations a WHERE a.bath_cut_result_id = p.card_id::bigint
        AND a.detail_id = p.detail_id AND a.state = 'consumed'), 0)::text AS consumed
    FROM mdf_card_progress p JOIN mdf_card_membership m USING (card_kind, card_id, detail_id, scope, membership_generation)
    WHERE m.closed_at IS NULL AND p.card_kind = 'bath' AND p.stage = 'laminated' AND p.detail_id = ANY($1::bigint[])`, [c.detailIds]);
  for (const r of rows.rows) {
    if (unattributed.has(Number(r.detail_id)) && r.laminated > Number(r.consumed)) {
      const opened = await tx.query(`INSERT INTO mdf_quarantine (order_id, detail_id, reason, card_kind, card_id, membership_generation, note)
        VALUES ($1, $2, 'unattributed_lamination', 'bath', $3, $4, $5)
        ON CONFLICT DO NOTHING`, [r.order_id, r.detail_id, r.bath, r.generation, SHADOW_SYSTEM_REASON]);
      changed ||= (opened.rowCount ?? 0) > 0;
    } else {
      const resolved = await tx.query(`UPDATE mdf_quarantine SET resolved_at = now(), resolved_by = $4
        WHERE resolved_at IS NULL AND reason = 'unattributed_lamination' AND detail_id = $1 AND card_kind = 'bath' AND card_id = $2
          AND membership_generation = $3`, [r.detail_id, r.bath, r.generation, ctx.actorUserId]);
      changed ||= (resolved.rowCount ?? 0) > 0;
    }
  }
  // Quarantine of baths/positions that left the ledger in this run is resolved too.
  const left = await tx.query(`UPDATE mdf_quarantine q SET resolved_at = now(), resolved_by = $2
    WHERE q.resolved_at IS NULL AND q.reason = 'unattributed_lamination' AND q.detail_id = ANY($1::bigint[])
      AND NOT EXISTS (SELECT 1 FROM mdf_card_membership m WHERE m.card_kind = q.card_kind AND m.card_id = q.card_id
        AND m.detail_id = q.detail_id AND m.membership_generation = q.membership_generation AND m.closed_at IS NULL)`,
  [c.detailIds, ctx.actorUserId]);
  return changed || (left.rowCount ?? 0) > 0;
}
