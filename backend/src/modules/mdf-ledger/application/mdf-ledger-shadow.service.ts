// The shadow reconstructor job of the MDF ledger. Off unless BACKEND_MDF_LEDGER_SHADOW=true and the ledger mode is
// `shadow`. One instance (a session advisory lock on a dedicated client). A run: one read-only REPEATABLE READ snapshot of
// the ERP and of the legacy board model → facts → proofs → the whole ledger state computed in memory → one READ COMMITTED
// transaction that writes the difference (writer `reconstructor`) → comparison report. It never writes outside the ledger
// and its report tables, and writes no audit/outbox.
import { Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { DatabaseService } from '../../../database/database.service';
import type { DatabaseClient } from '../../../database/database.types';
import { yieldToEventLoop } from '../../../shared/yield-to-event-loop';
import { loadShadowLedger } from '../adapters/mdf-ledger-shadow-ledger';
import { loadShadowLegacy, type ShadowLegacyModel } from '../adapters/mdf-ledger-shadow-legacy';
import { loadShadowSnapshot } from '../adapters/mdf-ledger-shadow-snapshot';
import { enterShadowWrite, ShadowWriteForbidden, writeShadowState } from '../adapters/mdf-ledger-shadow-writer';
import { legacyShadowQuantities } from '../domain/mdf-ledger-legacy-quantities';
import { planMdfReservations } from '../domain/mdf-ledger-planner';
import { compareShadow, type ShadowMismatch } from '../domain/mdf-ledger-shadow-compare';
import { deriveShadowProofs, heldAtOf, heldMoves } from '../domain/mdf-ledger-shadow-facts';
import { shadowProgressRows } from '../domain/mdf-ledger-shadow-rows';
import type { ShadowSnapshot } from '../domain/mdf-ledger-shadow-types';
import { cardStateTargets, ledgerView, plannerBaths, sourceStateUpdates, unappliedFacts } from '../domain/mdf-ledger-shadow-view';
import { detailTotals } from '../domain/mdf-ledger-types';
import { buildLegacyOrderReadiness, splitLegacyOrderColumn } from '../legacy/legacy-order-readiness';

const LOCK_KEY = 'mdf_ledger_shadow_reconstructor';
/** Same parsing as `booleanFromEnv` (env.validation.ts). */
const enabled = (value: string | undefined) => ['1', 'true', 'yes', 'on'].includes((value ?? '').trim().toLowerCase());
/** Every read of the read phase, the legacy path included, gets the 30 s budget. */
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
    /** Test seam: called before the write transaction. */
    private readonly hooks: { beforeWrite?: () => Promise<void>; beforeReport?: () => Promise<void> } = {}) {}

  onModuleInit() {
    if (!enabled(this.env.BACKEND_MDF_LEDGER_SHADOW) || !this.db.isConfigured || this.timer) return;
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
    // A session lock on a dedicated client outside any transaction; a failed unlock destroys the client.
    const client: PoolClient = await this.db.connectDedicated('MDF ledger shadow lock');
    let destroy = false;
    let lost = false;
    // A dropped lock session emits `error` even when idle: handled at once, the run is fenced.
    const onError = () => { lost = true; destroy = true; };
    client.on('error', onError);
    try {
      const locked = (await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked', [LOCK_KEY]))
        .rows[0]?.locked === true;
      if (!locked) return null;
      // Fencing: before each write the lock session must still hold the lock; a lost session (the lock released by the
      // server) stops the run before its next write.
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
        return await this.runLocked(assertLock);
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

  private async runLocked(assertLock: () => Promise<void>): Promise<ShadowRunSummary | null> {
    const mode = (await this.db.query<{ mode: string }>('SELECT mode FROM mdf_ledger_mode WHERE singleton')).rows[0]?.mode;
    if (mode !== 'shadow') return null;
    // Report tables are outside the mode guard: housekeeping and the run row need no writer flag.
    await this.db.query(`UPDATE mdf_ledger_shadow_runs SET status = 'aborted', finished_at = now(), error = 'interrupted'
      WHERE status = 'running'`);
    await this.db.query(`DELETE FROM mdf_ledger_shadow_runs WHERE started_at < now() - interval '${REPORT_RETENTION}'`);
    const runId = Number((await this.db.query<{ run_id: string }>('INSERT INTO mdf_ledger_shadow_runs DEFAULT VALUES RETURNING run_id::text'))
      .rows[0]!.run_id);
    try {
      return { runId, ...await this.execute(runId, assertLock) };
    } catch (error) {
      // Only the running run is closed: a run fenced by a newer instance stays aborted.
      await this.db.query(`UPDATE mdf_ledger_shadow_runs SET status = 'failed', finished_at = now(), error = $2
        WHERE run_id = $1 AND status = 'running'`,
        [runId, String((error as Error)?.message ?? error).slice(0, 2000)]);
      return { runId, status: 'failed', counts: {} };
    }
  }

  private async execute(runId: number, assertLock: () => Promise<void>): Promise<Omit<ShadowRunSummary, 'runId'>> {
    // 1. One snapshot for the ledger inputs and the legacy model.
    const { ledger, legacy, snapshot, modeVersion } = await this.db.transaction(async (raw) => {
      const tx = { query: ((text: string, params?: readonly unknown[]) =>
        raw.query(text, params, { timeoutMs: READ_BUDGET_MS })) as DatabaseClient['query'] };
      await tx.query('SET TRANSACTION READ ONLY');
      await tx.query("SET LOCAL statement_timeout = '30s'");
      await tx.query("SET LOCAL lock_timeout = '1s'");
      await tx.query('SET LOCAL jit = off');
      await tx.query('SET LOCAL max_parallel_workers_per_gather = 0');
      const modeVersion = Number((await tx.query<{ version: string }>('SELECT version::text FROM mdf_ledger_mode WHERE singleton')).rows[0]?.version);
      const ledger = await loadShadowLedger(tx, modeVersion);
      const erp = await loadShadowSnapshot(tx, {
        cursor: ledger.cursor === null ? null : new Date(Date.parse(ledger.cursor) - SHADOW_FACT_OVERLAP_MS).toISOString(),
        knownCards: new Set([...ledger.sourceStates.keys()].filter((k) => !k.startsWith('detail:'))),
        absentCards: new Set([...ledger.sourceStates].filter(([, state]) => state.absent).map(([k]) => k)),
        ledgerDetailIds: [...ledger.rows, ...ledger.reservations].map((r) => r.detailId),
      });
      const legacy = await loadShadowLegacy(tx, [...erp.details.values()].filter((d) => d.orderOpen).map((d) => d.orderId));
      const snapshot: ShadowSnapshot = { ...erp, baths: erp.baths.map((b) => ({ ...b, legacyReady: legacy.bathReady.get(b.bathId) ?? false })) };
      return { ledger, legacy, snapshot, modeVersion };
    }, { isolation: 'repeatable read' });

    // 2. The whole target state, in memory. Other requests are served between the steps.
    const { sourceStates, cardStates: storedStates } = ledger;
    await yieldToEventLoop();
    const heldAt = heldAtOf(snapshot);
    const facts = unappliedFacts(snapshot, sourceStates);
    const proofs = deriveShadowProofs({ ...snapshot, facts }, sourceStates, heldAt, ledger.rows, snapshot.facts);
    await yieldToEventLoop();
    const rows = shadowProgressRows({ snapshot, proofs, stored: ledger.rows });
    const totals = detailTotals(rows);
    const states = cardStateTargets({ snapshot, proofs, stored: storedStates, sourceStates });
    await yieldToEventLoop();
    const plan = planMdfReservations({ totals, reservations: ledger.reservations, baths: plannerBaths(snapshot, storedStates, states, rows) });
    await yieldToEventLoop();
    const view = ledgerView({ snapshot, proofs, rows, totals, plan, states, sourceStates, heldMoves: heldMoves(snapshot, heldAt) });
    const updates = sourceStateUpdates({ snapshot, proofs, sourceStates, view, facts });
    await yieldToEventLoop();
    const mismatches = await this.compare(snapshot, legacy, { ...view, rows, totals, short: plan.short });
    await yieldToEventLoop();

    // 3. The ledger, then the report. A run that lost its lock or its mode writes no report: the ledger is not its own.
    const counts: Record<string, number> = {
      cards: snapshot.packets.length + snapshot.bazisSets.length + snapshot.baths.length, details: snapshot.details.size, facts: facts.length,
    };
    const report = { snapshotAt: snapshot.snapshotAt, counts };
    try {
      await assertLock();
      await this.hooks.beforeWrite?.();
      await this.db.transaction(async (tx) => {
        await enterShadowWrite(tx, runId, modeVersion);
        await writeShadowState(tx, modeVersion, { rows, reservations: plan.reservations, cardStates: view.states.values(),
          sourceStates: updates, snapshotAt: snapshot.snapshotAt });
      }, { isolation: 'read committed' });
      await this.hooks.beforeReport?.();
      await assertLock();
      for (const cls of ['expected', 'not_checkable', 'unexpected', 'diagnostic'] as const) {
        counts[`mismatch_${cls}`] = mismatches.filter((m) => m.class === cls).length;
      }
      await this.publishReport(runId, modeVersion, report, mismatches);
      return { status: 'completed', counts };
    } catch (error) {
      if (!(error instanceof ShadowWriteForbidden) && !(error instanceof ShadowLockLost)) throw error;
      await closeRun(this.db, runId, 'aborted', report, error.message);
      return { status: 'aborted', counts };
    }
  }

  private async compare(snapshot: ShadowSnapshot, legacy: ShadowLegacyModel,
    ledger: Pick<Parameters<typeof compareShadow>[0], 'cards' | 'coverage' | 'rows' | 'totals' | 'short'>): Promise<ShadowMismatch[]> {
    const demand = [...snapshot.details.values()].filter((d) => d.orderOpen && d.mdf)
      .map((d) => ({ orderId: d.orderId, detailId: d.detailId, quantity: d.quantity }));
    const legacyRemaining = new Map(legacyShadowQuantities(demand, legacy.cards).map((q) => [q.detailId, q.remaining]));
    await yieldToEventLoop();
    const readiness = buildLegacyOrderReadiness(legacy.columns, legacy.manualMoves);
    const split = splitLegacyOrderColumn(legacy.orders.map((o) => o.card), readiness, legacy.manualMoves);
    const legacyOrderColumns = new Map<number, string>();
    for (const [column, entries] of Object.entries(split)) for (const e of entries) legacyOrderColumns.set(e.card.orderId, column);
    await yieldToEventLoop();
    return compareShadow({ snapshot, ...ledger, legacyCards: legacy.cards, legacyRemaining, legacyOrderColumns,
      orders: legacy.orders.map((o) => ({ orderId: o.card.orderId, statusName: o.card.orderStatusName, hasNonMdfDetails: o.hasNonMdfDetails })) });
  }

  /** The differences and the status `completed` appear together: a completed run always has its whole report. */
  private async publishReport(runId: number, modeVersion: number, report: ShadowRunReport, mismatches: readonly ShadowMismatch[]) {
    await this.db.transaction(async (tx) => {
      await enterShadowWrite(tx, runId, modeVersion);
      await closeRun(tx, runId, 'completed', report);
      for (let i = 0; i < mismatches.length; i += 500) {
        await yieldToEventLoop();
        await tx.query(`INSERT INTO mdf_ledger_shadow_mismatches
          (run_id, kind, class, reason, card_kind, card_id, order_id, detail_id, legacy_value, ledger_value)
          SELECT $1, r.kind, r.class, r.reason, r.card_kind, r.card_id, r.order_id, r.detail_id, to_jsonb(r.legacy_value), to_jsonb(r.ledger_value)
          FROM jsonb_to_recordset($2::jsonb) AS r(kind text, class text, reason text, card_kind text, card_id text, order_id bigint,
            detail_id bigint, legacy_value text, ledger_value text)`,
        [runId, JSON.stringify(mismatches.slice(i, i + 500).map((m) => ({ kind: m.kind, class: m.class, reason: m.reason, card_kind: m.cardKind,
          card_id: m.cardId, order_id: m.orderId, detail_id: m.detailId, legacy_value: m.legacyValue, ledger_value: m.ledgerValue })))]);
      }
    }, { isolation: 'read committed' });
  }
}

interface ShadowRunReport { snapshotAt: string; counts: Record<string, number> }

/** Closes the run unless a newer instance has closed it. */
async function closeRun(db: DatabaseClient, runId: number, status: 'completed' | 'aborted', report: ShadowRunReport, error?: string) {
  await db.query(`UPDATE mdf_ledger_shadow_runs SET status = $2, finished_at = now(), snapshot_at = $3::timestamptz,
    counts_json = $4::jsonb, error = $5 WHERE run_id = $1 AND status = 'running'`,
  [runId, status, report.snapshotAt, JSON.stringify(report.counts), error?.slice(0, 2000) ?? null]);
}
