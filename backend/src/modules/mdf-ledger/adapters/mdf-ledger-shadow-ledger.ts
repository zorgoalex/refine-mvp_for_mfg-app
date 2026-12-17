// Shadow reconstructor: the stored ledger as the reconstructor sees it (stage 3). Read in the read-phase snapshot for
// scope and components, and re-read inside each write transaction for the batch (only the reconstructor writes the
// ledger in `shadow`, and one instance runs at a time, so the re-read equals the read phase plus this run's writes).
import type { DatabaseClient } from '../../../database/database.types';
import { cardKey, type ShadowCardKey } from '../domain/mdf-ledger-shadow-facts';
import { membershipKey, type ShadowMembership } from '../domain/mdf-ledger-shadow-reconcile';
import type { ShadowSourceState } from '../domain/mdf-ledger-shadow-types';
import type { MdfLedgerAllocation, MdfLedgerBalance } from '../domain/mdf-ledger-types';

export interface ShadowLedgerEpisode { episodeId: number; heldColumn: string; heldManualColumn: string | null; columnUnknown?: boolean }
export interface ShadowLedgerQuarantine {
  quarantineId: number; orderId: number; detailId: number; reason: string;
  cardKind: string | null; cardId: string | null; membershipGeneration: number | null;
}

export interface ShadowLedgerState {
  /** Open memberships (all card kinds, including the order card rows). */
  memberships: ShadowMembership[];
  lastGeneration: Map<string, number>;
  /** Balances of open memberships (+ closed ones with live allocations, `membershipOpen = false`). */
  balances: MdfLedgerBalance[];
  /** Live (non-released) allocations. */
  allocations: MdfLedgerAllocation[];
  owners: Map<number, number>;
  cardStates: Map<string, { manualColumn: string | null; autoReserveBlocked: boolean }>;
  episodes: Map<string, ShadowLedgerEpisode>;
  quarantine: ShadowLedgerQuarantine[];
  sourceStates: Map<string, ShadowSourceState>;
}

export interface ShadowLedgerFilter { detailIds: readonly number[]; cardKeys: readonly string[] }

const QUERY = { timeoutMs: 30_000 };

/** Without a filter: the whole open ledger (scope of the run). With a filter: one batch. */
export async function loadShadowLedger(db: DatabaseClient, filter?: ShadowLedgerFilter): Promise<ShadowLedgerState> {
  const where = (detail: string, card: string) => filter
    ? `(${detail} = ANY($1::bigint[]) OR (${card}) = ANY($2::text[]))` : 'true';
  const params = filter ? [filter.detailIds, filter.cardKeys] : [];
  const q = <T extends Record<string, unknown>>(sql: string) => db.query<T>(sql, params, QUERY).then((r) => r.rows);

  const memberRows = await q<{ card_kind: string; card_id: string; detail_id: string; scope: string; membership_generation: number;
    order_id: string; balance_generation: number; is_rework: boolean; closed: boolean }>(`
    SELECT card_kind, card_id, detail_id::text, scope, membership_generation, order_id::text, balance_generation, is_rework,
      closed_at IS NOT NULL AS closed
    FROM mdf_card_membership WHERE ${where('detail_id', "card_kind || ':' || card_id")}`);
  const memberships: ShadowMembership[] = [];
  const lastGeneration = new Map<string, number>();
  for (const r of memberRows) {
    const m: ShadowMembership = { cardKind: r.card_kind as ShadowMembership['cardKind'], cardId: r.card_id, detailId: Number(r.detail_id),
      scope: r.scope as ShadowMembership['scope'], generation: r.membership_generation, orderId: Number(r.order_id),
      isRework: r.is_rework, balanceGeneration: r.balance_generation };
    const key = membershipKey(m);
    lastGeneration.set(key, Math.max(lastGeneration.get(key) ?? 0, m.generation));
    if (!r.closed) memberships.push(m);
  }

  // Balances of open memberships, and of closed ones that still carry live allocations (closed in this run: the
  // obligation plan must see them as non-supply to release their allocations).
  const balanceRows = await q<{ progress_id: string; card_kind: string; card_id: string; detail_id: string; order_id: string; scope: string;
    membership_generation: number; stage: string; round_id: string | null; is_rework: boolean; done_qty: number; open: boolean }>(`
    SELECT p.progress_id::text, p.card_kind, p.card_id, p.detail_id::text, p.order_id::text, p.scope, p.membership_generation, p.stage,
      p.round_id::text, p.is_rework, p.done_qty, m.closed_at IS NULL AS open
    FROM mdf_card_progress p JOIN mdf_card_membership m USING (card_kind, card_id, detail_id, scope, membership_generation)
    WHERE (m.closed_at IS NULL OR EXISTS (SELECT 1 FROM mdf_supply_allocations a WHERE a.progress_id = p.progress_id AND a.state <> 'released'))
      AND ${where('p.detail_id', "p.card_kind || ':' || p.card_id")}`);
  const balances: MdfLedgerBalance[] = balanceRows.map((r) => ({
    progressId: Number(r.progress_id), cardKind: r.card_kind as MdfLedgerBalance['cardKind'], cardId: r.card_id,
    detailId: Number(r.detail_id), orderId: Number(r.order_id), scope: r.scope as MdfLedgerBalance['scope'],
    membershipGeneration: r.membership_generation, membershipOpen: r.open, stage: r.stage as MdfLedgerBalance['stage'],
    roundId: r.round_id === null ? null : Number(r.round_id), isRework: r.is_rework, doneQty: r.done_qty,
  }));

  const allocationRows = await q<{ allocation_id: string; progress_id: string; detail_id: string; order_id: string; bath: string;
    qty: number; state: string; version: string }>(`
    SELECT allocation_id::text, progress_id::text, detail_id::text, order_id::text, bath_cut_result_id::text AS bath, qty, state,
      version::text
    FROM mdf_supply_allocations WHERE state <> 'released' AND ${where('detail_id', "'bath:' || bath_cut_result_id::text")}`);
  const allocations: MdfLedgerAllocation[] = allocationRows.map((r) => ({
    allocationId: Number(r.allocation_id), progressId: Number(r.progress_id), detailId: Number(r.detail_id),
    orderId: Number(r.order_id), bathId: r.bath, qty: r.qty, state: r.state as MdfLedgerAllocation['state'], version: Number(r.version),
  }));

  const owners = new Map((await q<{ detail_id: string; order_id: string }>(`
    SELECT detail_id::text, order_id::text FROM mdf_ledger_detail_owners
    WHERE ${filter ? 'detail_id = ANY($1::bigint[]) AND $2::text[] IS NOT NULL' : 'true'}`))
    .map((r) => [Number(r.detail_id), Number(r.order_id)]));

  const cardWhere = filter ? "(card_kind || ':' || card_id) = ANY($2::text[]) AND $1::bigint[] IS NOT NULL" : 'true';
  const cardStates = new Map((await q<{ k: string; manual_column: string | null; auto_reserve_blocked: boolean }>(`
    SELECT card_kind || ':' || card_id AS k, manual_column, auto_reserve_blocked FROM mdf_card_states WHERE ${cardWhere}`))
    .map((r) => [r.k, { manualColumn: r.manual_column, autoReserveBlocked: r.auto_reserve_blocked }]));
  const episodes = new Map((await q<{ k: string; episode_id: string; held_column: string; held_manual_column: string | null; unknown: boolean }>(`
    SELECT card_kind || ':' || card_id AS k, episode_id::text, held_column, held_manual_column,
      COALESCE((basis_json->>'columnUnknown')::boolean, false) AS unknown
    FROM mdf_card_hold_episodes WHERE ended_at IS NULL AND ${cardWhere}`))
    .map((r) => [r.k, { episodeId: Number(r.episode_id), heldColumn: r.held_column, heldManualColumn: r.held_manual_column,
      ...(r.unknown ? { columnUnknown: true } : {}) }]));
  const quarantine = (await q<{ quarantine_id: string; order_id: string; detail_id: string; reason: string; card_kind: string | null;
    card_id: string | null; membership_generation: number | null }>(`
    SELECT quarantine_id::text, order_id::text, detail_id::text, reason, card_kind, card_id, membership_generation
    FROM mdf_quarantine WHERE resolved_at IS NULL AND ${filter ? 'detail_id = ANY($1::bigint[]) AND $2::text[] IS NOT NULL' : 'true'}`))
    .map((r) => ({ quarantineId: Number(r.quarantine_id), orderId: Number(r.order_id), detailId: Number(r.detail_id), reason: r.reason,
      cardKind: r.card_kind, cardId: r.card_id, membershipGeneration: r.membership_generation }));

  const sourceStates = new Map((await q<{ k: string; state_json: ShadowSourceState }>(`
    SELECT source_kind || ':' || source_id AS k, state_json FROM mdf_ledger_shadow_source_state
    WHERE ${filter ? "((source_kind || ':' || source_id) = ANY($2::text[]) OR (source_kind = 'detail' AND source_id = ANY($1::bigint[]::text[])))" : 'true'}`))
    .map((r) => [r.k, r.state_json]));

  return { memberships, lastGeneration, balances, allocations, owners, cardStates, episodes, quarantine, sourceStates };
}

/** Ledger edges of the stored memberships (non-order cards), for the components. */
export function ledgerEdges(state: ShadowLedgerState): Array<{ card: ShadowCardKey; detailId: number }> {
  return state.memberships.filter((m) => m.cardKind !== 'order')
    .map((m) => ({ card: cardKey(m.cardKind as 'packet' | 'bazisCutSet' | 'bath', m.cardId), detailId: m.detailId }));
}

/** The fact cursor (server time of the last fully completed run's snapshot). A cursor written under another version of
 * the mode row (the mode left `shadow` and came back) is void: facts of the pause are read again from the start. */
export function shadowCursor(state: ShadowLedgerState, modeVersion: number): string | null {
  const cursor = state.sourceStates.get('cursor:facts') as (ShadowSourceState & { at?: string; modeVersion?: number }) | undefined;
  return cursor?.at && cursor.modeVersion === modeVersion ? cursor.at : null;
}
