// Shadow reconstructor: the write phase. One READ COMMITTED transaction takes the ledger from the stored state to the
// computed one; a failure leaves everything, the fact cursor included, as it was. Rows that do not change are not
// touched, so a run without news writes nothing but the cursor.
import type { TransactionClient } from '../../../database/database.types';
import type { ShadowSourceState } from '../domain/mdf-ledger-shadow-types';
import type { MdfCardState, MdfProgressRow, MdfReservation } from '../domain/mdf-ledger-types';

export interface ShadowTarget {
  rows: readonly MdfProgressRow[];
  reservations: readonly MdfReservation[];
  cardStates: Iterable<MdfCardState>;
  sourceStates: ReadonlyArray<{ kind: string; id: string; state: ShadowSourceState }>;
  /** Server time of the run's snapshot: the new fact cursor. */
  snapshotAt: string;
}

/** The ledger refuses the writer (the mode left `shadow`, or a newer run took over): the run stops, nothing is written. */
export class ShadowWriteForbidden extends Error {}

/** Called right after BEGIN. Both rows stay share-locked to the commit: a new instance marks this run aborted and a mode
 * switch changes the mode only after it. The mode row comes first, as in migration 324. */
export async function enterShadowWrite(tx: TransactionClient, runId: number, modeVersion: number): Promise<void> {
  await tx.query("SET LOCAL statement_timeout = '30s'");
  await tx.query("SET LOCAL lock_timeout = '1s'");
  await tx.query("SELECT set_config('mdf_ledger.writer', 'reconstructor', true)");
  const mode = (await tx.query<{ mode: string; version: string }>('SELECT mode, version::text FROM mdf_ledger_mode WHERE singleton FOR SHARE')).rows[0];
  if (mode?.mode !== 'shadow' || Number(mode.version) !== modeVersion) throw new ShadowWriteForbidden('MDF_SHADOW_MODE_CHANGED');
  const run = (await tx.query<{ status: string }>('SELECT status FROM mdf_ledger_shadow_runs WHERE run_id = $1 FOR SHARE', [runId])).rows[0];
  if (run?.status !== 'running') throw new ShadowWriteForbidden('MDF_SHADOW_RUN_FENCED');
}

/** The target is complete for the three ledger tables: a row absent from it is deleted. Source states are only added
 * and changed — what is known about a card outlives its time on the board. Equal rows are left out before the conflict:
 * `DO UPDATE … WHERE` would still lock and log each of them. */
export async function writeShadowState(tx: TransactionClient, modeVersion: number, target: ShadowTarget): Promise<void> {
  const write = (sql: string, rows: readonly object[]) => tx.query(sql, [JSON.stringify(rows)], { timeoutMs: 30_000 });

  const progress = target.rows.map((r) => ({ card_kind: r.cardKind, card_id: r.cardId, detail_id: r.detailId, kind: r.kind,
    round_id: r.roundId, qty: r.qty }));
  const progressSet = 'jsonb_to_recordset($1::jsonb) AS t(card_kind text, card_id text, detail_id bigint, kind text, round_id bigint, qty integer)';
  await write(`DELETE FROM mdf_card_progress p WHERE NOT EXISTS (SELECT 1 FROM ${progressSet}
    WHERE t.card_kind = p.card_kind AND t.card_id = p.card_id AND t.detail_id = p.detail_id AND t.kind = p.kind
      AND t.round_id IS NOT DISTINCT FROM p.round_id)`, progress);
  await write(`INSERT INTO mdf_card_progress (card_kind, card_id, detail_id, kind, round_id, qty)
    SELECT card_kind, card_id, detail_id, kind, round_id, qty FROM ${progressSet}
    WHERE NOT EXISTS (SELECT 1 FROM mdf_card_progress x WHERE x.card_kind = t.card_kind AND x.card_id = t.card_id AND x.detail_id = t.detail_id
      AND x.kind = t.kind AND x.round_id IS NOT DISTINCT FROM t.round_id AND x.qty = t.qty)
    ON CONFLICT ON CONSTRAINT uq_mdf_card_progress DO UPDATE SET qty = EXCLUDED.qty, updated_at = now()`, progress);

  const reservations = target.reservations.map((r) => ({ bath_id: r.bathId, detail_id: r.detailId, qty: r.qty }));
  const reservationSet = 'jsonb_to_recordset($1::jsonb) AS t(bath_id bigint, detail_id bigint, qty integer)';
  await write(`DELETE FROM mdf_bath_reservations r WHERE NOT EXISTS (SELECT 1 FROM ${reservationSet}
    WHERE t.bath_id = r.bath_cut_result_id AND t.detail_id = r.detail_id)`, reservations);
  await write(`INSERT INTO mdf_bath_reservations (bath_cut_result_id, detail_id, qty)
    SELECT bath_id, detail_id, qty FROM ${reservationSet}
    WHERE NOT EXISTS (SELECT 1 FROM mdf_bath_reservations x WHERE x.bath_cut_result_id = t.bath_id AND x.detail_id = t.detail_id AND x.qty = t.qty)
    ON CONFLICT (bath_cut_result_id, detail_id) DO UPDATE SET qty = EXCLUDED.qty, updated_at = now()`, reservations);

  const states = [...target.cardStates].map((s) => ({ card_kind: s.cardKind, card_id: s.cardId, held_column: s.heldColumn,
    held_round_ids: s.heldRoundIds, no_refill: s.noRefill }));
  const stateSet = 'jsonb_to_recordset($1::jsonb) AS t(card_kind text, card_id text, held_column text, held_round_ids bigint[], no_refill boolean)';
  await write(`DELETE FROM mdf_card_states s WHERE NOT EXISTS (SELECT 1 FROM ${stateSet}
    WHERE t.card_kind = s.card_kind AND t.card_id = s.card_id)`, states);
  await write(`INSERT INTO mdf_card_states AS s (card_kind, card_id, held_column, held_round_ids, no_refill)
    SELECT card_kind, card_id, held_column, held_round_ids, no_refill FROM ${stateSet}
    WHERE NOT EXISTS (SELECT 1 FROM mdf_card_states x WHERE x.card_kind = t.card_kind AND x.card_id = t.card_id
      AND (x.held_column, x.held_round_ids, x.no_refill) IS NOT DISTINCT FROM (t.held_column, t.held_round_ids, t.no_refill))
    ON CONFLICT (card_kind, card_id) DO UPDATE SET held_column = EXCLUDED.held_column, held_round_ids = EXCLUDED.held_round_ids,
      no_refill = EXCLUDED.no_refill, version = s.version + 1, updated_at = now()`, states);

  const cursor = { kind: 'cursor', id: 'facts', state: { confirmed: {}, at: target.snapshotAt, modeVersion } };
  await write(`INSERT INTO mdf_ledger_shadow_source_state (source_kind, source_id, state_json, observed_at)
    SELECT kind, id, state, now() FROM jsonb_to_recordset($1::jsonb) AS t(kind text, id text, state jsonb)
    WHERE NOT EXISTS (SELECT 1 FROM mdf_ledger_shadow_source_state x WHERE x.source_kind = t.kind AND x.source_id = t.id AND x.state_json = t.state)
    ON CONFLICT (source_kind, source_id) DO UPDATE SET state_json = EXCLUDED.state_json, observed_at = EXCLUDED.observed_at`, [...target.sourceStates, cursor]);
}
