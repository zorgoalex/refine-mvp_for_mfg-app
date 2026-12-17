// Shadow reconstructor: ledger vs legacy board on one snapshot (stage 3, plan R2.7). Three separate comparisons — card
// columns (legacy server model), detail coverage (legacy server arithmetic), order columns (port of the browser logic) —
// plus diagnostics of the run. Every difference is classified; only `unexpected` ones are findings to explain.
import { resolveOrderColumn, type MdfLedgerOrderColumn } from './mdf-ledger-columns';
import type { MdfCoverage } from './mdf-ledger-coverage';
import type { ShadowLedgerCardView } from './mdf-ledger-shadow-batch';
import type { ShadowSnapshot } from './mdf-ledger-shadow-types';

export type ShadowMismatchKind = 'card_column' | 'detail_coverage_server' | 'order_column_client_port'
  | 'unresolved_composition' | 'component_reset' | 'component_conflict' | 'write_error';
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
  /** Ledger views of the components written without error (ok / reset). */
  cards: readonly ShadowLedgerCardView[];
  coverage: ReadonlyMap<number, MdfCoverage>;
  /** Details of components that failed (conflict / error): excluded from every comparison. */
  excludedDetailIds: ReadonlySet<number>;
  /** Legacy server card columns; bath ids with the legacy `cut-result:` prefix. */
  legacyCards: ReadonlyArray<{ kind: string; id: string; column: string; superseded?: boolean; mdf?: boolean;
    members?: ReadonlyArray<{ detailId: number | null }> }>;
  /** Legacy server remaining per detail (legacyShadowQuantities). */
  legacyRemaining: ReadonlyMap<number, number>;
  /** Legacy order column per order (port of the browser). */
  legacyOrderColumns: ReadonlyMap<number, string>;
  orders: ReadonlyArray<{ orderId: number; statusName: string; hasNonMdfDetails: boolean }>;
  /** Details with «весь заказ» supply in the ledger (legacy counts 1e9 / ignores it on the server path). */
  wholeOrderDetailIds: ReadonlySet<number>;
  quarantinedDetailIds: ReadonlySet<number>;
}

const BATH_PREFIX = 'cut-result:';
const legacyKey = (kind: string, id: string) => `${kind}:${kind === 'bath' ? id.replace(BATH_PREFIX, '') : id}`;

export function compareShadow(input: ShadowCompareInput): ShadowMismatch[] {
  const out: ShadowMismatch[] = [];
  const { snapshot } = input;
  const legacy = new Map(input.legacyCards.map((c) => [legacyKey(c.kind, c.id), c.column]));
  const inRound = (detailId: number) => !!snapshot.details.get(detailId)?.rounds.some((r) => r.closedAt === null);
  const notCheckableDetails = new Set<number>();
  const cardItems = (key: string): number[] => {
    const [kind, ...rest] = key.split(':');
    const id = rest.join(':');
    const items = kind === 'packet' ? snapshot.packets.find((p) => p.packetId === id)?.items
      : kind === 'bazisCutSet' ? snapshot.bazisSets.find((s) => s.setId === id)?.items : snapshot.baths.find((b) => b.bathId === id)?.items;
    return (items ?? []).map((i) => i.detailId);
  };

  const unresolved = (key: string) => {
    const [kind, ...rest] = key.split(':');
    const id = rest.join(':');
    return kind === 'packet' ? (snapshot.packets.find((p) => p.packetId === id)?.unresolvedCount ?? 0) > 0
      : kind === 'bazisCutSet' ? (snapshot.bazisSets.find((s) => s.setId === id)?.unresolvedCount ?? 0) > 0
        : snapshot.baths.find((b) => b.bathId === id)?.complete === false;
  };

  const bathsOfDetail = new Map<number, number>();
  for (const b of snapshot.baths) for (const d of new Set(b.items.map((i) => i.detailId))) bathsOfDetail.set(d, (bathsOfDetail.get(d) ?? 0) + 1);
  const sharedBathDetail = (key: string) => key.startsWith('bath:') && cardItems(key).some((d) => (bathsOfDetail.get(d) ?? 0) > 1);

  const windowStart = new Date(Date.parse(snapshot.snapshotAt));
  windowStart.setUTCMonth(windowStart.getUTCMonth() - 2);
  const oldSources = new Set<number>();
  for (const c of [...snapshot.packets, ...snapshot.bazisSets]) {
    if (Date.parse(c.createdAt) < windowStart.getTime()) for (const i of c.items) oldSources.add(i.detailId);
  }
  const suppliedOutsideWindow = (key: string) => cardItems(key).some((d) => oldSources.has(d));

  // 1. Card columns.
  const ledgerCards = new Set<string>();
  for (const view of input.cards) {
    ledgerCards.add(view.card);
    const [kind, ...rest] = view.card.split(':');
    const cardId = rest.join(':');
    const legacyColumn = legacy.get(view.card);
    if (view.notCheckable) for (const d of view.affected ?? cardItems(view.card)) notCheckableDetails.add(d);
    if (legacyColumn === view.column) continue;
    const base = { kind: 'card_column' as const, cardKind: kind, cardId, legacyValue: legacyColumn ?? '—', ledgerValue: view.column ?? '—' };
    if (legacyColumn === undefined) out.push({ ...base, class: 'expected', reason: 'outside_legacy_scope' });
    else if (view.notCheckable) out.push({ ...base, class: 'not_checkable', reason: view.notCheckable });
    else if (view.reason === 'held') out.push({ ...base, class: 'expected', reason: 'held_by_round' });
    // The legacy board keeps a manual move after the card's composition changed; the ledger expires it (§3.4).
    else if (view.moveExpired) out.push({ ...base, class: 'expected', reason: 'manual_move_expired_by_composition' });
    // R2.4: an unresolved composition blocks the ledger column (a report item of its own); the legacy board shows it.
    // One piece is supply of one bath (target plan §3.2); the legacy board counts it in every bath holding it.
    // The legacy bath readiness counts only sources inside its 2-month window; the ledger keeps proven supply.
    else if (view.reason === 'bath_ready' && legacyColumn === 'baths' && suppliedOutsideWindow(view.card)) {
      out.push({ ...base, class: 'expected', reason: 'legacy_window_excludes_supply' });
    }
    else if (view.reason === 'awaiting_set' && legacyColumn === 'baths_ready' && sharedBathDetail(view.card)) out.push({ ...base, class: 'expected', reason: 'one_piece_one_bath' });
    else if (view.reason === 'blocked' && unresolved(view.card)) out.push({ ...base, class: 'expected', reason: 'blocked_unresolved_composition' });
    // Target plan §3.4: all packed / issued is terminal, a manual column never holds a card below it; the legacy board
    // keeps the manual column.
    else if ((view.reason === 'all_packed' || view.reason === 'all_issued')
      && snapshot.manualMoves.some((m) => `${m.cardKind}:${m.cardId}` === view.card && m.target === legacyColumn)) {
      out.push({ ...base, class: 'expected', reason: 'terminal_over_manual_column' });
    }
    else if (cardItems(view.card).some(inRound)) out.push({ ...base, class: 'expected', reason: 'round_excluded_by_legacy' });
    else out.push({ ...base, class: 'unexpected', reason: `ledger_${view.reason}` });
  }
  for (const c of input.legacyCards) {
    const key = legacyKey(c.kind, c.id);
    if (ledgerCards.has(key)) continue;
    const [kind, ...rest] = key.split(':');
    const items = cardItems(key);
    if (items.some((d) => input.excludedDetailIds.has(d))) continue;
    const reason = c.superseded ? 'legacy_shows_superseded_result' : c.mdf === false ? 'not_mdf_card' : null;
    out.push({ kind: 'card_column', class: reason ? 'expected' : 'unexpected', reason: reason ?? 'missing_in_ledger',
      cardKind: kind, cardId: rest.join(':'), legacyValue: c.column, ledgerValue: '—' });
  }

  // 2. Detail coverage (server arithmetic of the legacy board). A superseded result still shown by the legacy board
  // also credits its pieces there.
  const supersededDetails = new Set(input.legacyCards.filter((c) => c.superseded && ['baths_laminated', 'completed_baths'].includes(c.column))
    .flatMap((c) => (c.members ?? []).map((m) => m.detailId).filter((d): d is number => d !== null)));
  for (const [detailId, coverage] of input.coverage) {
    if (input.excludedDetailIds.has(detailId)) continue;
    // The board shows the remaining with the detail's own stage closing it (display); supply arithmetic differs by design.
    const legacyRemaining = input.legacyRemaining.get(detailId);
    if (legacyRemaining === undefined || legacyRemaining === coverage.displayRemaining) continue;
    const d = snapshot.details.get(detailId);
    const base = { kind: 'detail_coverage_server' as const, orderId: d?.orderId, detailId,
      legacyValue: String(legacyRemaining), ledgerValue: String(coverage.displayRemaining) };
    if (notCheckableDetails.has(detailId)) out.push({ ...base, class: 'not_checkable', reason: 'unprovable_supply' });
    else if (input.wholeOrderDetailIds.has(detailId)) out.push({ ...base, class: 'expected', reason: 'whole_order_quantity' });
    else if (inRound(detailId)) out.push({ ...base, class: 'expected', reason: 'rework_round' });
    else if (input.quarantinedDetailIds.has(detailId)) out.push({ ...base, class: 'expected', reason: 'quarantine' });
    else if (supersededDetails.has(detailId) && legacyRemaining < coverage.displayRemaining) {
      out.push({ ...base, class: 'expected', reason: 'legacy_credits_superseded_result' });
    }
    else out.push({ ...base, class: 'unexpected', reason: 'remaining_differs' });
  }

  // 3. Order columns: ledger coverage of the order's MDF details vs the browser logic port.
  const byOrder = new Map<number, number[]>();
  const roundOrders = new Set<number>();
  for (const d of snapshot.details.values()) {
    if (!d.orderOpen) continue;
    // Any live detail in an open round blocks readiness (core), MDF or not (codex r2-15); demand counts MDF only.
    if (d.rounds.some((r) => r.closedAt === null)) roundOrders.add(d.orderId);
    if (d.mdf) byOrder.set(d.orderId, [...(byOrder.get(d.orderId) ?? []), d.detailId]);
  }
  for (const order of input.orders) {
    const legacyColumn = input.legacyOrderColumns.get(order.orderId);
    const details = byOrder.get(order.orderId) ?? [];
    if (legacyColumn === undefined || !details.length || details.some((d) => input.excludedDetailIds.has(d))) continue;
    let required = 0, displayRemaining = 0;
    for (const detailId of details) {
      const c = input.coverage.get(detailId);
      if (!c) continue;
      required += snapshot.details.get(detailId)!.quantity;
      displayRemaining += c.displayRemaining;
    }
    const column: MdfLedgerOrderColumn | null = resolveOrderColumn({ statusName: order.statusName, hasOpenRound: roundOrders.has(order.orderId),
      coverage: required > 0 ? { required, displayRemaining } : null });
    if (column === legacyColumn || column === null) continue;
    const base = { kind: 'order_column_client_port' as const, orderId: order.orderId, legacyValue: legacyColumn, ledgerValue: column };
    if (details.some((d) => notCheckableDetails.has(d))) out.push({ ...base, class: 'not_checkable', reason: 'unprovable_supply' });
    else if (order.hasNonMdfDetails) out.push({ ...base, class: 'expected', reason: 'legacy_counts_non_mdf_details' });
    else if (roundOrders.has(order.orderId)) out.push({ ...base, class: 'expected', reason: 'rework_round' });
    else if (details.some((d) => input.quarantinedDetailIds.has(d))) out.push({ ...base, class: 'expected', reason: 'quarantine' });
    else if (details.some((d) => input.wholeOrderDetailIds.has(d))) out.push({ ...base, class: 'expected', reason: 'whole_order_quantity' });
    else out.push({ ...base, class: 'unexpected', reason: 'order_column_differs' });
  }

  // 4. Cards whose composition did not resolve (R2.4): not quarantine, a report item.
  for (const p of snapshot.packets) if (p.unresolvedCount > 0) {
    out.push({ kind: 'unresolved_composition', class: 'diagnostic', reason: `unresolved_items_${p.unresolvedCount}`, cardKind: 'packet', cardId: p.packetId });
  }
  for (const s of snapshot.bazisSets) if (s.unresolvedCount > 0) {
    out.push({ kind: 'unresolved_composition', class: 'diagnostic', reason: `unresolved_items_${s.unresolvedCount}`, cardKind: 'bazisCutSet', cardId: s.setId });
  }
  for (const b of snapshot.baths) if (!b.complete) {
    out.push({ kind: 'unresolved_composition', class: 'diagnostic', reason: 'bath_composition_incomplete', cardKind: 'bath', cardId: b.bathId });
  }
  return out;
}
