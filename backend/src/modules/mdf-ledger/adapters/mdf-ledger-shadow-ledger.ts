// Shadow reconstructor: the stored ledger, read in the same read-only snapshot as the ERP state. Only the reconstructor
// writes the ledger in `shadow` and one instance runs at a time, so what is read here is still there at the write.
import type { DatabaseClient } from '../../../database/database.types';
import type { ShadowSourceState } from '../domain/mdf-ledger-shadow-types';
import type { MdfCardState, MdfProgressRow, MdfReservation } from '../domain/mdf-ledger-types';

export interface ShadowLedger {
  rows: MdfProgressRow[];
  reservations: MdfReservation[];
  /** By `<card kind>:<card id>`. */
  cardStates: Map<string, MdfCardState>;
  /** By `<source kind>:<source id>`; the cursor is not among them. */
  sourceStates: Map<string, ShadowSourceState>;
  /** Server time of the snapshot of the last completed run. */
  cursor: string | null;
}

export async function loadShadowLedger(db: DatabaseClient, modeVersion: number): Promise<ShadowLedger> {
  const q = <T extends Record<string, unknown>>(sql: string) => db.query<T>(sql).then((r) => r.rows);

  const rows = (await q<{ card_kind: MdfProgressRow['cardKind']; card_id: string; detail_id: string; kind: MdfProgressRow['kind'];
    round_id: string | null; qty: number }>(`
    SELECT card_kind, card_id, detail_id::text, kind, round_id::text, qty FROM mdf_card_progress`))
    .map((r) => ({ cardKind: r.card_kind, cardId: r.card_id, detailId: Number(r.detail_id), kind: r.kind,
      roundId: r.round_id === null ? null : Number(r.round_id), qty: r.qty }));
  const reservations = (await q<{ bath_id: string; detail_id: string; qty: number }>(`
    SELECT bath_cut_result_id::text AS bath_id, detail_id::text, qty FROM mdf_bath_reservations`))
    .map((r) => ({ bathId: Number(r.bath_id), detailId: Number(r.detail_id), qty: r.qty }));
  const cardStates = new Map((await q<{ card_kind: MdfCardState['cardKind']; card_id: string; held_column: MdfCardState['heldColumn'];
    held_round_ids: string[]; no_refill: boolean }>(`
    SELECT card_kind, card_id, held_column, held_round_ids::text[], no_refill FROM mdf_card_states`))
    .map((r) => [`${r.card_kind}:${r.card_id}`, { cardKind: r.card_kind, cardId: r.card_id, heldColumn: r.held_column,
      heldRoundIds: r.held_round_ids.map(Number), noRefill: r.no_refill }]));
  const sourceStates = new Map((await q<{ key: string; state_json: ShadowSourceState }>(`
    SELECT source_kind || ':' || source_id AS key, state_json FROM mdf_ledger_shadow_source_state`))
    .map((r) => [r.key, r.state_json]));

  // A cursor written under another version of the mode row (the mode left `shadow` and came back) is void: the facts of
  // the pause are read again from the start.
  const stored = sourceStates.get('cursor:facts') as (ShadowSourceState & { at?: string; modeVersion?: number }) | undefined;
  sourceStates.delete('cursor:facts');
  return { rows, reservations, cardStates, sourceStates, cursor: stored?.at && stored.modeVersion === modeVersion ? stored.at : null };
}
