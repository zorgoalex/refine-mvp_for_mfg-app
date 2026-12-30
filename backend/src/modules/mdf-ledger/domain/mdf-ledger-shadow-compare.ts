// Shadow reconstructor: ledger vs legacy board on one snapshot. Three separate comparisons — card
// columns (legacy server model), detail coverage (legacy server arithmetic), order columns (port of the browser logic) —
// plus diagnostics of the run. Every difference is classified; only `unexpected` ones are findings to explain.
import { resolveOrderColumn, type MdfLedgerOrderColumn } from './mdf-ledger-columns';
import type { MdfReservationPlan } from './mdf-ledger-planner';
import { openRounds } from './mdf-ledger-rounds';
import { asMap, cardKey } from './mdf-ledger-shadow-facts';
import type { ShadowCardItem, ShadowSnapshot } from './mdf-ledger-shadow-types';
import { movesByCard, shadowCards, type ShadowLedgerCardView } from './mdf-ledger-shadow-view';
import type { MdfCardKind, MdfDetailTotals, MdfProgressRow } from './mdf-ledger-types';

export type ShadowMismatchKind = 'card_column' | 'detail_coverage_server' | 'order_column_client_port'
  | 'unresolved_composition' | 'component_conflict';
export type ShadowMismatchClass = 'expected' | 'not_checkable' | 'unexpected' | 'diagnostic';

export interface ShadowMismatch {
  kind: ShadowMismatchKind;
  class: ShadowMismatchClass;
  reason: string;
  cardKind?: string;
  cardId?: string;
  orderId?: number;
  detailId?: number;
  legacyValue?: string;
  ledgerValue?: string;
}

export interface ShadowCompareInput {
  snapshot: ShadowSnapshot;
  cards: readonly ShadowLedgerCardView[];
  /** Missing pieces per open MDF detail. */
  coverage: ReadonlyMap<number, number>;
  rows: readonly MdfProgressRow[];
  totals: ReadonlyMap<number, MdfDetailTotals>;
  short: MdfReservationPlan['short'];
  /** Legacy server card columns; bath ids with the legacy `cut-result:` prefix. */
  legacyCards: ReadonlyArray<{ kind: MdfCardKind; id: string; column: string; superseded?: boolean; mdf?: boolean;
    members?: ReadonlyArray<{ detailId: number | null }> }>;
  /** Legacy server remaining per detail (legacyShadowQuantities). */
  legacyRemaining: ReadonlyMap<number, number>;
  /** Legacy order column per order (port of the browser). */
  legacyOrderColumns: ReadonlyMap<number, string>;
  orders: ReadonlyArray<{ orderId: number; statusName: string; hasNonMdfDetails: boolean }>;
}

const BATH_PREFIX = 'cut-result:';
const legacyKey = (kind: MdfCardKind, id: string) => cardKey(kind, kind === 'bath' ? id.replace(BATH_PREFIX, '') : id);

export function compareShadow(input: ShadowCompareInput): ShadowMismatch[] {
  const out: ShadowMismatch[] = [];
  const { snapshot } = input;
  const legacy = new Map(input.legacyCards.map((c) => [legacyKey(c.kind, c.id), c.column]));
  const cards = new Map(shadowCards(snapshot).map((c) => [c.key, c]));
  const moves = movesByCard(snapshot);
  const inRound = (detailId: number) => openRounds(snapshot.details.get(detailId)).length > 0;
  // The legacy board counts the marker as 1e9 pieces, or ignores it on the server path.
  const wholeOrder = new Set(input.rows.filter((r) => r.kind === 'cut_whole_order').map((r) => r.detailId));
  const laminatedWithoutCut = (detailId: number) => {
    const total = input.totals.get(detailId);
    return !!total && total.laminated > total.cut;
  };
  const notCheckableDetails = new Set<number>();

  // Work the legacy board counts as pieces of the detail and the ledger does not count as supply.
  const notSupplied = new Map<number, string>();
  // The reverse: a position of a moved set lowered after the move. The ledger keeps the pieces the move confirmed.
  const reduced = new Set<number>();
  for (const s of snapshot.bazisSets) {
    // The manual column of a set counts every position of it there, also one the cut never confirmed: switched off
    // («не кроить»), switched on again or added after the move, and the pieces added to a position after it.
    if (!['completed', 'completed_laminated'].includes(moves.get(cardKey('bazisCutSet', s.setId))?.target ?? '')) continue;
    const confirmed = new Map<number, number>();
    for (const r of input.rows) {
      if (r.cardKind === 'bazisCutSet' && r.cardId === s.setId) confirmed.set(r.detailId, (confirmed.get(r.detailId) ?? 0) + r.qty);
    }
    for (const i of s.items) {
      const qty = confirmed.get(i.detailId) ?? 0;
      if (qty < i.quantity) notSupplied.set(i.detailId, 'bazis_position_unconfirmed');
      else if (qty > i.quantity) reduced.add(i.detailId);
    }
    for (const d of s.disabledDetailIds) if (!confirmed.has(d)) notSupplied.set(d, 'bazis_position_unconfirmed');
  }
  for (const r of input.rows) {
    if (r.kind === 'cut_rework') notSupplied.set(r.detailId, 'rework_file');
    else if (r.kind === 'cut' && r.roundId !== null) notSupplied.set(r.detailId, 'rework_round');
  }
  const notSuppliedReason = (details: readonly number[]) => details.map((d) => notSupplied.get(d)).find((reason) => reason !== undefined);

  // A bath that left the board still holds the pieces it laminated.
  const bathsOfDetail = new Map<number, Set<string>>();
  const holds = (detailId: number, bathId: string) => bathsOfDetail.set(detailId, (bathsOfDetail.get(detailId) ?? new Set<string>()).add(bathId));
  for (const b of snapshot.baths) for (const i of b.items) holds(i.detailId, b.bathId);
  for (const r of input.rows) if (r.kind === 'laminated') holds(r.detailId, r.cardId);
  const sharedBathDetail = (items: readonly number[]) => items.some((d) => (bathsOfDetail.get(d)?.size ?? 0) > 1);
  // What other baths laminated leaves too few pieces of a position for this bath: the limit of the stage rule.
  const laminatedElsewhere = (bathId: string, composition: readonly ShadowCardItem[]) => [...asMap(composition)].some(([detailId, qty]) => {
    const others = input.rows.reduce((sum, r) => (r.kind === 'laminated' && r.detailId === detailId && r.cardId !== bathId ? sum + r.qty : sum), 0);
    return others > 0 && others + qty > (snapshot.details.get(detailId)?.quantity ?? Infinity);
  });

  const windowStart = new Date(Date.parse(snapshot.snapshotAt));
  windowStart.setUTCMonth(windowStart.getUTCMonth() - 2);
  const oldSources = new Set<number>();
  for (const c of [...snapshot.packets, ...snapshot.bazisSets]) {
    if (Date.parse(c.createdAt) < windowStart.getTime()) for (const i of c.items) oldSources.add(i.detailId);
  }

  // 1. Card columns.
  for (const view of input.cards) {
    const { kind, id, complete, items: composition } = cards.get(view.card)!;
    const items = composition.map((i) => i.detailId);
    const legacyColumn = legacy.get(view.card);
    for (const d of view.uncertain) notCheckableDetails.add(d);
    if (legacyColumn === view.column) continue;
    const base = { kind: 'card_column' as const, cardKind: kind, cardId: id, legacyValue: legacyColumn ?? '—', ledgerValue: view.column ?? '—' };
    if (legacyColumn === undefined) out.push({ ...base, class: 'expected', reason: 'outside_legacy_scope' });
    else if (view.notCheckable) out.push({ ...base, class: 'not_checkable', reason: view.notCheckable });
    else if (view.reason === 'held') out.push({ ...base, class: 'expected', reason: 'held_by_round' });
    // The legacy board keeps a manual move after the card's composition changed; the ledger expires it.
    else if (view.moveExpired) out.push({ ...base, class: 'expected', reason: 'manual_move_expired_by_composition' });
    // The legacy bath readiness counts only sources inside its 2-month window; the ledger keeps proven supply.
    else if (view.reason === 'bath_ready' && legacyColumn === 'baths' && items.some((d) => oldSources.has(d))) {
      out.push({ ...base, class: 'expected', reason: 'legacy_window_excludes_supply' });
    }
    else if (view.reason === 'bath_ready' && legacyColumn === 'baths' && items.some((d) => reduced.has(d))) {
      out.push({ ...base, class: 'expected', reason: 'bazis_position_reduced' });
    }
    // One piece is supply of one bath; the legacy board counts it in every bath holding it.
    else if (view.reason === 'awaiting_set' && legacyColumn === 'baths_ready' && sharedBathDetail(items)) out.push({ ...base, class: 'expected', reason: 'one_piece_one_bath' });
    // The same for lamination: the legacy board counts a laminated piece in every bath holding it.
    else if ((view.reason === 'bath_ready' || view.reason === 'awaiting_set') && legacyColumn === 'baths_laminated' && laminatedElsewhere(id, composition)) {
      out.push({ ...base, class: 'expected', reason: 'one_piece_one_bath' });
    }
    else if (view.reason === 'awaiting_set' && legacyColumn === 'baths_ready' && notSuppliedReason(items)) {
      out.push({ ...base, class: 'expected', reason: notSuppliedReason(items)! });
    }
    // An unresolved composition blocks the ledger column (a report item of its own); the legacy board shows it.
    else if (view.reason === 'blocked' && !complete) out.push({ ...base, class: 'expected', reason: 'blocked_unresolved_composition' });
    // All packed / issued is terminal, a manual column never holds a card below it; the legacy board keeps the manual
    // column.
    else if ((view.reason === 'all_packed' || view.reason === 'all_issued') && moves.get(view.card)?.target === legacyColumn) {
      out.push({ ...base, class: 'expected', reason: 'terminal_over_manual_column' });
    }
    else if (items.some(inRound)) out.push({ ...base, class: 'expected', reason: 'round_excluded_by_legacy' });
    else out.push({ ...base, class: 'unexpected', reason: `ledger_${view.reason}` });
  }
  const ledgerCards = new Set(input.cards.map((c) => c.card));
  for (const c of input.legacyCards) {
    if (ledgerCards.has(legacyKey(c.kind, c.id))) continue;
    const reason = c.superseded ? 'legacy_shows_superseded_result' : c.mdf === false ? 'not_mdf_card' : null;
    out.push({ kind: 'card_column', class: reason ? 'expected' : 'unexpected', reason: reason ?? 'missing_in_ledger',
      cardKind: c.kind, cardId: c.id.replace(BATH_PREFIX, ''), legacyValue: c.column, ledgerValue: '—' });
  }

  // 2. Detail coverage (server arithmetic of the legacy board). A superseded result still shown by the legacy board
  // also credits its pieces there.
  const supersededDetails = new Set(input.legacyCards.filter((c) => c.superseded && ['baths_laminated', 'completed_baths'].includes(c.column))
    .flatMap((c) => (c.members ?? []).map((m) => m.detailId).filter((d): d is number => d !== null)));
  for (const [detailId, remaining] of input.coverage) {
    // The board shows the remaining with the detail's own stage closing it (display); supply arithmetic differs by design.
    const legacyRemaining = input.legacyRemaining.get(detailId);
    if (legacyRemaining === undefined || legacyRemaining === remaining) continue;
    const d = snapshot.details.get(detailId);
    const base = { kind: 'detail_coverage_server' as const, orderId: d?.orderId, detailId,
      legacyValue: String(legacyRemaining), ledgerValue: String(remaining) };
    if (notCheckableDetails.has(detailId)) out.push({ ...base, class: 'not_checkable', reason: 'unprovable_supply' });
    else if (wholeOrder.has(detailId)) out.push({ ...base, class: 'expected', reason: 'whole_order_quantity' });
    else if (inRound(detailId)) out.push({ ...base, class: 'expected', reason: 'rework_round' });
    else if (legacyRemaining < remaining && notSupplied.has(detailId)) out.push({ ...base, class: 'expected', reason: notSupplied.get(detailId)! });
    else if (legacyRemaining > remaining && reduced.has(detailId)) out.push({ ...base, class: 'expected', reason: 'bazis_position_reduced' });
    else if (laminatedWithoutCut(detailId)) out.push({ ...base, class: 'expected', reason: 'lamination_without_cut' });
    else if (supersededDetails.has(detailId) && legacyRemaining < remaining) {
      out.push({ ...base, class: 'expected', reason: 'legacy_credits_superseded_result' });
    }
    else out.push({ ...base, class: 'unexpected', reason: 'remaining_differs' });
  }

  // 3. Order columns: ledger coverage of the order's MDF details vs the browser logic port.
  const byOrder = new Map<number, number[]>();
  const roundOrders = new Set<number>();
  for (const d of snapshot.details.values()) {
    if (!d.orderOpen) continue;
    // Any live detail in an open round blocks readiness, MDF or not; demand counts MDF only.
    if (inRound(d.detailId)) roundOrders.add(d.orderId);
    if (!d.mdf) continue;
    const own = byOrder.get(d.orderId);
    if (own) own.push(d.detailId); else byOrder.set(d.orderId, [d.detailId]);
  }
  for (const order of input.orders) {
    const legacyColumn = input.legacyOrderColumns.get(order.orderId);
    const details = byOrder.get(order.orderId) ?? [];
    if (legacyColumn === undefined || !details.length) continue;
    let required = 0, displayRemaining = 0;
    for (const detailId of details) {
      const remaining = input.coverage.get(detailId);
      if (remaining === undefined) continue;
      required += snapshot.details.get(detailId)!.quantity;
      displayRemaining += remaining;
    }
    const column: MdfLedgerOrderColumn | null = resolveOrderColumn({ statusName: order.statusName, hasOpenRound: roundOrders.has(order.orderId),
      coverage: required > 0 ? { required, displayRemaining } : null });
    if (column === legacyColumn || column === null) continue;
    const base = { kind: 'order_column_client_port' as const, orderId: order.orderId, legacyValue: legacyColumn, ledgerValue: column };
    if (details.some((d) => notCheckableDetails.has(d))) out.push({ ...base, class: 'not_checkable', reason: 'unprovable_supply' });
    else if (order.hasNonMdfDetails) out.push({ ...base, class: 'expected', reason: 'legacy_counts_non_mdf_details' });
    else if (roundOrders.has(order.orderId)) out.push({ ...base, class: 'expected', reason: 'rework_round' });
    else if (details.some(laminatedWithoutCut)) out.push({ ...base, class: 'expected', reason: 'lamination_without_cut' });
    else if (details.some((d) => wholeOrder.has(d))) out.push({ ...base, class: 'expected', reason: 'whole_order_quantity' });
    else {
      const reason = legacyColumn === 'orders_ready' ? notSuppliedReason(details.filter((d) => input.coverage.get(d)! > 0))
        : column === 'orders_ready' && details.some((d) => reduced.has(d)) ? 'bazis_position_reduced' : undefined;
      out.push({ ...base, class: reason ? 'expected' : 'unexpected', reason: reason ?? 'order_column_differs' });
    }
  }

  // 4. Cards whose composition did not resolve: a report item.
  for (const p of snapshot.packets) if (p.unresolvedCount > 0) {
    out.push({ kind: 'unresolved_composition', class: 'diagnostic', reason: `unresolved_items_${p.unresolvedCount}`, cardKind: 'packet', cardId: p.packetId });
  }
  for (const s of snapshot.bazisSets) if (s.unresolvedCount > 0) {
    out.push({ kind: 'unresolved_composition', class: 'diagnostic', reason: `unresolved_items_${s.unresolvedCount}`, cardKind: 'bazisCutSet', cardId: s.setId });
  }
  for (const b of snapshot.baths) if (!b.complete) {
    out.push({ kind: 'unresolved_composition', class: 'diagnostic', reason: 'bath_composition_incomplete', cardKind: 'bath', cardId: b.bathId });
  }
  // 5. Baths held by a rework round keep pieces that are not there any more.
  for (const { detailId, missing } of input.short) {
    out.push({ kind: 'component_conflict', class: 'diagnostic', reason: 'frozen_bath_short', orderId: snapshot.details.get(detailId)?.orderId,
      detailId, ledgerValue: String(missing) });
  }
  return out;
}
