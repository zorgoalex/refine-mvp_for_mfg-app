// МДФ-учёт, этап 3: the shadow reconstructor job (plan rev 4, R2.6, R3.9). Off unless BACKEND_MDF_LEDGER_SHADOW=true
// and the ledger mode is `shadow`. One instance (a session advisory lock on a dedicated client). A run: one read-only
// REPEATABLE READ snapshot of the ERP and of the legacy board model → facts → proofs → batches of connected components
// written in READ COMMITTED transactions (writer `reconstructor`) → comparison → report. It never writes outside the
// ledger and its report tables, and writes no audit/outbox.
import { Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { DatabaseService } from '../../../database/database.service';
import type { DatabaseClient } from '../../../database/database.types';
import { legacyShadowQuantities } from '../../mdf-board/domain/mdf-shadow-comparison';
import { loadShadowLedger, ledgerEdges, shadowCursor, type ShadowLedgerState } from '../adapters/mdf-ledger-shadow-ledger';
import { loadShadowLegacy, type ShadowLegacyModel } from '../adapters/mdf-ledger-shadow-legacy';
import { loadShadowSnapshot } from '../adapters/mdf-ledger-shadow-snapshot';
import {
  enterShadowWrite, ShadowWriteForbidden, writeShadowBatch, type ShadowComponentOutcome, type ShadowWriteContext,
} from '../adapters/mdf-ledger-shadow-writer';
import { unappliedFacts, type ShadowLedgerCardView } from '../domain/mdf-ledger-shadow-batch';
import { compareShadow, type ShadowMismatch } from '../domain/mdf-ledger-shadow-compare';
import { shadowBatches, shadowComponents } from '../domain/mdf-ledger-shadow-components';
import type { MdfCoverage } from '../domain/mdf-ledger-coverage';
import { computeCoverage } from '../domain/mdf-ledger-coverage';
import { deriveShadowProofs, heldMoves, packetCompositionAt, type HeldAt, type ShadowCardKey } from '../domain/mdf-ledger-shadow-facts';
import { roundAt } from '../domain/mdf-ledger-shadow-reconcile';
import type { ShadowSnapshot, ShadowSourceState } from '../domain/mdf-ledger-shadow-types';
import { buildLegacyOrderReadiness, splitLegacyOrderColumn } from '../legacy/legacy-order-readiness';

const LOCK_KEY = 'mdf_ledger_shadow_reconstructor';
/** Same parsing as `booleanFromEnv` (env.validation.ts). */
const enabled = (value: string | undefined) => ['1', 'true', 'yes', 'on'].includes((value ?? '').trim().toLowerCase());
/** Every read of the read phase, the legacy path included, gets the 30 s budget (codex r1-16). */
const READ_BUDGET_MS = 30_000;
class ShadowLockLost extends Error {}
/** Facts are re-read this far behind the cursor (a transaction that committed after the snapshot with an earlier time). */
export const SHADOW_FACT_OVERLAP_MS = 15 * 60_000;
const REPORT_RETENTION = '14 days';

export interface ShadowRunSummary {
  runId: number;
  status: 'completed' | 'failed' | 'aborted';
  counts: Record<string, number>;
}

export class MdfLedgerShadowService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private readonly logger = new Logger(MdfLedgerShadowService.name);

  constructor(private readonly db: DatabaseService, private readonly env: NodeJS.ProcessEnv = process.env,
    /** Test seam: called before each write batch (an interruption between batches). */
    private readonly hooks: { beforeBatch?: (index: number) => Promise<void> } = {}) {}

  onModuleInit() {
    if (!enabled(this.env.BACKEND_MDF_LEDGER_SHADOW) || !this.db.isConfigured || this.timer) return;
    if (!(Number(this.env.BACKEND_MDF_LEDGER_SHADOW_ACTOR_USER_ID) > 0)) {
      this.logger.warn({ event: 'mdf_ledger_shadow_no_actor' });
      return;
    }
    const interval = Math.max(60_000, Number(this.env.BACKEND_MDF_LEDGER_SHADOW_INTERVAL_MS) || 900_000);
    this.timer = setInterval(() => { void this.runTick(); }, interval);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async runTick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const summary = await this.run();
      if (summary) this.logger.log({ event: 'mdf_ledger_shadow_run', runId: summary.runId, status: summary.status, ...summary.counts });
    } catch (error) {
      this.logger.warn({ event: 'mdf_ledger_shadow_failed', error: String((error as Error)?.message ?? error).slice(0, 200) });
    } finally {
      this.running = false;
    }
  }

  /** One run, or null when the job is off, the mode is not `shadow` or another instance runs. */
  async run(): Promise<ShadowRunSummary | null> {
    if (!enabled(this.env.BACKEND_MDF_LEDGER_SHADOW)) return null;
    const actorUserId = Number(this.env.BACKEND_MDF_LEDGER_SHADOW_ACTOR_USER_ID);
    if (!Number.isSafeInteger(actorUserId) || actorUserId <= 0) {
      this.logger.warn({ event: 'mdf_ledger_shadow_no_actor' });
      return null;
    }
    // R3.9: a session lock on a dedicated client outside any transaction; a failed unlock destroys the client.
    const client: PoolClient = await this.db.connectDedicated('MDF ledger shadow lock');
    let destroy = false;
    let lost = false;
    // A dropped lock session emits `error` even when idle (codex r2-13): handled at once, the run is fenced.
    const onError = () => { lost = true; destroy = true; };
    client.on('error', onError);
    try {
      const locked = (await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked', [LOCK_KEY]))
        .rows[0]?.locked === true;
      if (!locked) return null;
      // Fencing (codex r1-15): before each write batch the lock session must still hold the lock; a lost session (the lock
      // released by the server) stops the run before its next write.
      const assertLock = async () => {
        if (lost) throw new ShadowLockLost('MDF_SHADOW_LOCK_LOST');
        try {
          const held = await client.query<{ held: boolean }>(`SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory'
            AND pid = pg_backend_pid() AND granted) AS held`);
          if (held.rows[0]?.held !== true) throw new ShadowLockLost('MDF_SHADOW_LOCK_LOST');
        } catch (error) {
          destroy = true;
          throw error instanceof ShadowLockLost ? error : new ShadowLockLost('MDF_SHADOW_LOCK_LOST');
        }
      };
      try {
        return await this.runLocked(actorUserId, assertLock);
      } finally {
        try {
          const unlocked = await client.query<{ unlocked: boolean }>('SELECT pg_advisory_unlock(hashtextextended($1, 0)) AS unlocked', [LOCK_KEY]);
          if (unlocked.rows[0]?.unlocked !== true) destroy = true;
        } catch {
          destroy = true;
        }
      }
    } catch (error) {
      destroy = true;
      throw error;
    } finally {
      client.removeListener('error', onError);
      client.release(destroy);
    }
  }

  private async runLocked(actorUserId: number, assertLock: () => Promise<void>): Promise<ShadowRunSummary | null> {
    const mode = (await this.db.query<{ mode: string }>('SELECT mode FROM mdf_ledger_mode WHERE singleton')).rows[0]?.mode;
    if (mode !== 'shadow') return null;
    // Report tables are outside the mode guard (R2.9): housekeeping and the run row need no writer flag.
    await this.db.query(`UPDATE mdf_ledger_shadow_runs SET status = 'aborted', finished_at = now(), error = 'interrupted'
      WHERE status = 'running'`);
    await this.db.query(`DELETE FROM mdf_ledger_shadow_runs WHERE started_at < now() - interval '${REPORT_RETENTION}'`);
    const runId = Number((await this.db.query<{ run_id: string }>('INSERT INTO mdf_ledger_shadow_runs DEFAULT VALUES RETURNING run_id::text'))
      .rows[0]!.run_id);
    try {
      const summary = await this.execute(runId, actorUserId, assertLock);
      // Only the running run is closed: a run fenced by a newer instance stays aborted (agy r5-3).
      await this.db.query(`UPDATE mdf_ledger_shadow_runs SET status = $2, finished_at = now(), snapshot_at = $3::timestamptz,
        counts_json = $4::jsonb, error = $5 WHERE run_id = $1 AND status = 'running'`,
      [runId, summary.status, summary.snapshotAt, JSON.stringify(summary.counts), summary.error?.slice(0, 2000) ?? null]);
      return { runId, status: summary.status, counts: summary.counts };
    } catch (error) {
      await this.db.query(`UPDATE mdf_ledger_shadow_runs SET status = 'failed', finished_at = now(), error = $2
        WHERE run_id = $1 AND status = 'running'`,
        [runId, String((error as Error)?.message ?? error).slice(0, 2000)]);
      return { runId, status: 'failed', counts: {} };
    }
  }

  private async execute(runId: number, actorUserId: number, assertLock: () => Promise<void>): Promise<{
    status: 'completed' | 'aborted'; snapshotAt: string; counts: Record<string, number>; error?: string;
  }> {
    // 1. Read phase: one REPEATABLE READ READ ONLY snapshot for the ledger inputs AND the legacy model (R2.6).
    const read = await this.db.transaction(async (raw) => {
      const tx = { query: ((text: string, params?: readonly unknown[], options?: { timeoutMs?: number }) =>
        raw.query(text, params, { timeoutMs: READ_BUDGET_MS, ...options })) as DatabaseClient['query'] };
      await tx.query('SET TRANSACTION READ ONLY');
      await tx.query("SET LOCAL statement_timeout = '30s'");
      await tx.query("SET LOCAL lock_timeout = '1s'");
      await tx.query('SET LOCAL jit = off');
      await tx.query('SET LOCAL max_parallel_workers_per_gather = 0');
      const modeVersion = Number((await tx.query<{ version: string }>('SELECT version::text FROM mdf_ledger_mode WHERE singleton')).rows[0]?.version);
      const ledger = await loadShadowLedger(tx);
      const cursor = shadowCursor(ledger, modeVersion);
      const keys = (kind: string) => [...new Set(ledger.memberships.filter((m) => m.cardKind === kind).map((m) => m.cardId))];
      const snapshot = await loadShadowSnapshot(tx, {
        cursor: cursor === null ? null : new Date(Date.parse(cursor) - SHADOW_FACT_OVERLAP_MS).toISOString(),
        ledgerPacketIds: keys('packet'), ledgerSetIds: keys('bazisCutSet'), ledgerBathIds: keys('bath'),
        ledgerDetailIds: [...new Set(ledger.memberships.map((m) => m.detailId))],
        knownCards: new Set([...ledger.sourceStates.keys()].filter((k) => /^(packet|bazisCutSet|bath):/.test(k))),
      });
      const orderIds = [...new Set([...snapshot.details.values()].filter((d) => d.orderOpen).map((d) => d.orderId))];
      const legacy = await loadShadowLegacy(tx, orderIds);
      return { ledger, cursor, snapshot, legacy, modeVersion };
    }, { isolation: 'repeatable read' });
    const { ledger, legacy, modeVersion } = read;
    // The legacy readiness of each bath, from the same snapshot (R2.3 stage rule of lamination).
    const snapshot: ShadowSnapshot = { ...read.snapshot,
      baths: read.snapshot.baths.map((b) => ({ ...b, legacyReady: legacy.bathReady.get(b.bathId) ?? false })) };

    // 2. Facts → proofs (facts a previous run already applied to a card are skipped).
    const facts = unappliedFacts(snapshot.facts, ledger.sourceStates);
    const effective: ShadowSnapshot = { ...snapshot, facts };
    // Laminations already recorded keep their pieces when stage laminations compete (codex r2-8).
    const recordedLamination = new Map<string, Map<number, number>>();
    const liveBaths = new Set(read.snapshot.baths.map((b) => b.bathId));
    for (const b of ledger.balances) {
      // A bath no longer selected does not compete for pieces (its lamination is handled by the reset, codex r5-4).
      if (b.cardKind !== 'bath' || b.stage !== 'laminated' || !b.membershipOpen || b.doneQty <= 0 || !liveBaths.has(b.cardId)) continue;
      const perDetail = recordedLamination.get(b.cardId) ?? new Map<number, number>();
      perDetail.set(b.detailId, (perDetail.get(b.detailId) ?? 0) + b.doneQty);
      recordedLamination.set(b.cardId, perDetail);
    }
    const proofs = deriveShadowProofs(effective, ledger.sourceStates as ReadonlyMap<ShadowCardKey, ShadowSourceState>, heldAtOf(snapshot),
      recordedLamination);

    // 3. Write phase: batches of connected components.
    const components = shadowComponents(snapshot, ledgerEdges(ledger));
    const batches = shadowBatches(components);
    const ctx: ShadowWriteContext = { runId, snapshot: effective, proofs, facts, actorUserId,
      keepFactsSince: new Date(Date.parse(snapshot.snapshotAt) - 2 * SHADOW_FACT_OVERLAP_MS).toISOString(),
      held: heldMoves(snapshot, heldAtOf(snapshot)), modeVersion };
    const outcomes: ShadowComponentOutcome[] = [];
    let aborted: string | undefined;
    for (let i = 0; i < batches.length && !aborted; i++) {
      try {
        await assertLock();
        await this.hooks.beforeBatch?.(i);
        outcomes.push(...await this.db.transaction(async (tx) => {
          await enterShadowWrite(tx, runId, i, modeVersion);
          return writeShadowBatch(tx, ctx, batches[i]!);
        }, { isolation: 'read committed' }));
      } catch (error) {
        if (error instanceof ShadowWriteForbidden || error instanceof ShadowLockLost) { aborted = error.message; break; }
        const reason = String((error as Error)?.message ?? error).slice(0, 200);
        for (const component of batches[i]!) outcomes.push({ status: 'error', component, reason });
      }
    }

    // 4. Comparison on the same snapshot — only of a run that wrote every batch (an aborted run would report the
    // untouched cards as missing, codex/agy r1).
    const failed = outcomes.filter((o) => o.status === 'conflict' || o.status === 'error').length;
    let mismatches: ShadowMismatch[] = [];
    // The lock is asserted again before the report is written (agy r5-3).
    if (!aborted) {
      try { await assertLock(); } catch (error) { if (!(error instanceof ShadowLockLost)) throw error; aborted = error.message; }
    }
    if (!aborted) {
      mismatches = this.compare(snapshot, legacy, outcomes, await this.quarantined(), await this.declaredDetails());
      await this.persistMismatches(runId, mismatches);
      // The fact cursor advances only when every component took its facts (otherwise they are read again).
      if (failed === 0) {
        try {
          await assertLock();
          await this.advanceCursor(runId, snapshot.snapshotAt, modeVersion);
        } catch (error) {
          if (!(error instanceof ShadowWriteForbidden) && !(error instanceof ShadowLockLost)) throw error;
          aborted = error.message;
        }
      }
    }

    const counts: Record<string, number> = {
      cards: snapshot.packets.length + snapshot.bazisSets.length + snapshot.baths.length, details: snapshot.details.size,
      facts: facts.length, components: components.length, batches: batches.length,
      reset: outcomes.filter((o) => o.status === 'reset').length,
      conflict: outcomes.filter((o) => o.status === 'conflict').length,
      error: outcomes.filter((o) => o.status === 'error').length,
    };
    for (const cls of ['expected', 'not_checkable', 'unexpected', 'diagnostic'] as const) {
      counts[`mismatch_${cls}`] = mismatches.filter((m) => m.class === cls).length;
    }
    return { status: aborted ? 'aborted' : 'completed', snapshotAt: snapshot.snapshotAt, counts, error: aborted };
  }

  private compare(snapshot: ShadowSnapshot, legacy: ShadowLegacyModel, outcomes: readonly ShadowComponentOutcome[],
    quarantinedDetailIds: ReadonlySet<number>, wholeOrderDetailIds: ReadonlySet<number>): ShadowMismatch[] {
    const cards: ShadowLedgerCardView[] = [];
    const coverage = new Map<number, MdfCoverage>();
    const excluded = new Set<number>();
    const diagnostics: ShadowMismatch[] = [];
    for (const o of outcomes) {
      if ('view' in o) {
        cards.push(...o.view.cards);
        for (const [detailId, c] of o.view.coverage) coverage.set(detailId, c);
        if (o.status === 'reset') diagnostics.push(...componentItems(o.component.cards, 'component_reset', o.resetReason ?? 'reset'));
      } else {
        for (const d of o.component.detailIds) excluded.add(d);
        diagnostics.push(...componentItems(o.component.cards, o.status === 'conflict' ? 'component_conflict' : 'write_error', o.reason));
      }
    }
    const demand = [...snapshot.details.values()].filter((d) => d.orderOpen && d.mdf && !excluded.has(d.detailId))
      .map((d) => ({ orderId: d.orderId, detailId: d.detailId, quantity: d.quantity }));
    const legacyRemaining = new Map(legacyShadowQuantities(demand, legacy.cards, new Set()).map((q) => [q.detailId, q.remaining]));
    const readiness = buildLegacyOrderReadiness(legacy.columns, legacy.manualMoves);
    const split = splitLegacyOrderColumn(legacy.orders.map((o) => o.card), readiness, legacy.manualMoves);
    const legacyOrderColumns = new Map<number, string>();
    for (const [column, entries] of Object.entries(split)) for (const e of entries) legacyOrderColumns.set(e.card.orderId, column);
    // MDF details of open orders on no card at all: their demand is uncovered (codex r1-14).
    for (const d of snapshot.details.values()) {
      if (!d.mdf || !d.orderOpen || coverage.has(d.detailId) || excluded.has(d.detailId)) continue;
      coverage.set(d.detailId, computeCoverage({ detailId: d.detailId, required: d.quantity, balances: [], wholeOrder: [], quarantined: false,
        detailStageReached: snapshot.thresholds.packed !== null && d.stageRank !== null && d.stageRank >= snapshot.thresholds.packed }));
    }
    return [...diagnostics, ...compareShadow({ snapshot, cards, coverage, excludedDetailIds: excluded, legacyCards: legacy.cards,
      legacyRemaining, legacyOrderColumns, orders: legacy.orders.map((o) => ({ orderId: o.card.orderId, statusName: o.card.orderStatusName,
        hasNonMdfDetails: o.hasNonMdfDetails })), wholeOrderDetailIds, quarantinedDetailIds })];
  }

  /** Details with an effective «весь заказ» declaration in the ledger (classification of differences, codex r1-17). */
  private async declaredDetails(): Promise<Set<number>> {
    const rows = await this.db.query<{ detail_id: string }>(`SELECT DISTINCT p.detail_id::text FROM mdf_card_progress p
      JOIN mdf_card_membership m USING (card_kind, card_id, detail_id, scope, membership_generation)
      WHERE m.closed_at IS NULL AND p.stage = 'whole_order' AND p.done_qty > 0`);
    return new Set(rows.rows.map((r) => Number(r.detail_id)));
  }

  private async quarantined(): Promise<Set<number>> {
    const rows = await this.db.query<{ detail_id: string }>('SELECT DISTINCT detail_id::text FROM mdf_quarantine WHERE resolved_at IS NULL');
    return new Set(rows.rows.map((r) => Number(r.detail_id)));
  }

  private async persistMismatches(runId: number, mismatches: readonly ShadowMismatch[]) {
    for (let i = 0; i < mismatches.length; i += 500) {
      const chunk = mismatches.slice(i, i + 500);
      await insertMismatches(this.db, runId, chunk);
    }
  }

  /** The cursor is a source state (guarded by the mode): written by the reconstructor in its own transaction. */
  private async advanceCursor(runId: number, snapshotAt: string, modeVersion: number) {
    await this.db.transaction(async (tx) => {
      await enterShadowWrite(tx, runId, -1, modeVersion);
      await tx.query(`INSERT INTO mdf_ledger_shadow_source_state (source_kind, source_id, state_json, observed_at)
        VALUES ('cursor', 'facts', $1::jsonb, $2::timestamptz)
        ON CONFLICT (source_kind, source_id) DO UPDATE SET state_json = EXCLUDED.state_json, observed_at = EXCLUDED.observed_at`,
      [JSON.stringify({ confirmed: {}, at: snapshotAt, modeVersion }), snapshotAt]);
    }, { isolation: 'read committed' }).catch((error: unknown) => {
      // The mode left `shadow`: the run is aborted, not completed (codex r1-13).
      if (error instanceof Error && /MDF_LEDGER_WRITE_FORBIDDEN/.test(error.message)) throw new ShadowWriteForbidden(error.message);
      throw error;
    });
  }
}

/** A card was held at a moment: one of its positions was in a round open then (R4.3). */
export function heldAtOf(snapshot: ShadowSnapshot): HeldAt {
  return (kind, id, at) => {
    // A packet's composition at that moment (codex r3-5); the current one when its version is unknown.
    const packet = kind === 'packet' ? snapshot.packets.find((p) => p.packetId === id) : undefined;
    const items = packet ? packetCompositionAt(packet, at) ?? packet.items
      : kind === 'bazisCutSet' ? snapshot.bazisSets.find((s) => s.setId === id)?.items : snapshot.baths.find((b) => b.bathId === id)?.items;
    // Held = a position in a round open at that moment, whatever the round's later closure (codex r2-5).
    return (items ?? []).some((i) => roundAt(snapshot.details.get(i.detailId), at) !== null);
  };
}

function componentItems(cards: readonly string[], kind: ShadowMismatch['kind'], reason: string): ShadowMismatch[] {
  return cards.map((key) => {
    const [cardKind, ...rest] = key.split(':');
    return { kind, class: 'diagnostic' as const, reason: reason.slice(0, 200) || kind, cardKind, cardId: rest.join(':') };
  });
}

async function insertMismatches(db: DatabaseClient, runId: number, rows: readonly ShadowMismatch[]) {
  if (!rows.length) return;
  await db.query(`INSERT INTO mdf_ledger_shadow_mismatches
    (run_id, kind, class, reason, card_kind, card_id, order_id, detail_id, legacy_value, ledger_value)
    SELECT $1, r.kind, r.class, r.reason, r.card_kind, r.card_id, r.order_id, r.detail_id, to_jsonb(r.legacy_value), to_jsonb(r.ledger_value)
    FROM jsonb_to_recordset($2::jsonb) AS r(kind text, class text, reason text, card_kind text, card_id text, order_id bigint,
      detail_id bigint, legacy_value text, ledger_value text)`,
  [runId, JSON.stringify(rows.map((m) => ({ kind: m.kind, class: m.class, reason: m.reason, card_kind: m.cardKind ?? null,
    card_id: m.cardId ?? null, order_id: m.orderId ?? null, detail_id: m.detailId ?? null, legacy_value: m.legacyValue ?? null,
    ledger_value: m.ledgerValue ?? null })))]);
}

export type { ShadowLedgerState };
