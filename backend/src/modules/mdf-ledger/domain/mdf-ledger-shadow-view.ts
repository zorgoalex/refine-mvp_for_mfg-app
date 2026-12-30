// Shadow reconstructor, step 3: card states, the baths of the planner, and how the ledger reads the cards and the
// details. Pure.
import { resolveCardColumn, type MdfLedgerCardColumn } from './mdf-ledger-columns';
import { computeCoverage } from './mdf-ledger-coverage';
import type { MdfPlannerBath, MdfReservationPlan } from './mdf-ledger-planner';
import { openRounds } from './mdf-ledger-rounds';
import { absentCardState, asMap, cardKey, detailChangedAt, type ShadowCardKey, type ShadowProofs } from './mdf-ledger-shadow-facts';
import type { ShadowCardItem, ShadowDetail, ShadowFact, ShadowSnapshot, ShadowSourceState } from './mdf-ledger-shadow-types';
import type { MdfCardKind, MdfCardState, MdfDetailTotals, MdfProgressRow } from './mdf-ledger-types';

export interface ShadowCard {
  key: ShadowCardKey;
  kind: MdfCardKind;
  id: string;
  items: readonly ShadowCardItem[];
  /** The composition resolved to live details. */
  complete: boolean;
  /** The orders named by its «весь заказ» marker. */
  wholeOrderIds: readonly number[];
}

export function shadowCards(snapshot: ShadowSnapshot): ShadowCard[] {
  const card = (kind: MdfCardKind, id: string, items: readonly ShadowCardItem[], complete: boolean, wholeOrderIds: readonly number[] = []): ShadowCard =>
    ({ key: cardKey(kind, id), kind, id, items, complete, wholeOrderIds });
  return [
    ...snapshot.packets.map((p) => card('packet', p.packetId, p.items, p.unresolvedCount === 0, p.wholeOrderIds)),
    ...snapshot.bazisSets.map((s) => card('bazisCutSet', s.setId, s.items, s.unresolvedCount === 0)),
    ...snapshot.baths.map((b) => card('bath', b.bathId, b.items, b.complete)),
  ];
}

export const movesByCard = (snapshot: ShadowSnapshot) =>
  new Map(snapshot.manualMoves.map((m) => [cardKey(m.cardKind, m.cardId), m] as const));

export function factCardKey(fact: ShadowFact): ShadowCardKey {
  switch (fact.kind) {
    case 'signal_applied': case 'ingest': return cardKey('packet', fact.packetId);
    case 'manual_move': case 'manual_move_deleted': case 'production_return': return cardKey(fact.cardKind, fact.cardId);
    case 'bazis_detail_updated': case 'bazis_composition_changed': return cardKey('bazisCutSet', fact.setId);
  }
}

/** The facts this run applies. Those a previous run applied are skipped (the read overlaps the cursor), and those of a
 * card the run did not find: its whole history is read when it is back. */
export function unappliedFacts(snapshot: ShadowSnapshot, states: ReadonlyMap<string, ShadowSourceState>): ShadowFact[] {
  const cards = new Set(shadowCards(snapshot).map((c) => c.key));
  return snapshot.facts.filter((f) => cards.has(factCardKey(f)) && !states.get(factCardKey(f))?.appliedFacts?.[f.factId]);
}

/** Stable digest of a card composition (detail → quantity). */
export const compositionDigest = (items: readonly ShadowCardItem[]): string => JSON.stringify([...asMap(items)].sort(([a], [b]) => a - b));

/** Rounds that follow one another between two runs are two holds: only a shared round continues the stored one. */
const continuesHold = (stored: MdfCardState | undefined, roundIds: readonly number[]) => !!stored?.heldRoundIds.some((id) => roundIds.includes(id));

/** Hold and `noRefill` of every card that has one. A held card freezes in the column of the last run; when that is not
 * known, `ledgerView` fills it. What was decided at the start of the hold stays to its end. */
export function cardStateTargets({ snapshot, proofs, stored, sourceStates }: {
  snapshot: ShadowSnapshot; proofs: ShadowProofs; stored: ReadonlyMap<string, MdfCardState>; sourceStates: ReadonlyMap<string, ShadowSourceState>;
}): Map<ShadowCardKey, MdfCardState> {
  const states = new Map<ShadowCardKey, MdfCardState>();
  for (const { key, kind, id, items } of shadowCards(snapshot)) {
    const heldRoundIds = [...new Set(items.flatMap((i) => openRounds(snapshot.details.get(i.detailId)).map((r) => r.roundId)))].sort((a, b) => a - b);
    const noRefill = kind === 'bath' && proofs.baths.get(id)?.autoReserveBlocked === true;
    if (heldRoundIds.length) {
      const prior = stored.get(key);
      const continued = continuesHold(prior, heldRoundIds);
      // The column of the last run belongs to the hold that ended, not to the one that began since.
      const lastColumn = prior?.heldRoundIds.length && !continued ? null : sourceStates.get(key)?.column ?? null;
      states.set(key, { cardKind: kind, cardId: id, heldRoundIds, heldColumn: (continued ? prior?.heldColumn : null) ?? lastColumn,
        noRefill: continued ? prior!.noRefill : noRefill });
    } else if (noRefill) states.set(key, { cardKind: kind, cardId: id, heldRoundIds, heldColumn: null, noRefill });
  }
  return states;
}

export function plannerBaths(snapshot: ShadowSnapshot, stored: ReadonlyMap<string, MdfCardState>, states: ReadonlyMap<string, MdfCardState>,
  rows: readonly MdfProgressRow[]): MdfPlannerBath[] {
  const laminated = new Set(rows.filter((r) => r.kind === 'laminated').map((r) => r.cardId));
  return snapshot.baths.map((b) => {
    const key = cardKey('bath', b.bathId);
    return {
      bathId: Number(b.bathId), createdAt: b.createdAt, complete: b.complete, laminated: laminated.has(b.bathId),
      // A hold protects the reservations from the run after it began: in the first one they still follow the facts
      // that came before the hold.
      frozen: continuesHold(stored.get(key), states.get(key)?.heldRoundIds ?? []),
      noRefill: states.get(key)?.noRefill ?? false,
      items: b.items.map((i) => ({ detailId: i.detailId, quantity: i.quantity, open: snapshot.details.get(i.detailId)?.orderOpen === true })),
    };
  });
}

export interface ShadowLedgerCardView {
  card: ShadowCardKey;
  column: MdfLedgerCardColumn | null;
  reason: string;
  /** Why the ledger's own column cannot be compared (unprovable composition or lamination, held column unknown). */
  notCheckable: string | null;
  /** Details whose quantity cannot be compared because of this card. */
  uncertain: number[];
  /** Details the card supplies: its composition and those it has rows for. */
  affected: number[];
  /** The card's live manual move expired because its composition changed since. */
  moveExpired?: true;
  heldColumnUnknown?: true;
}
export interface ShadowLedgerView {
  cards: ShadowLedgerCardView[];
  /** Missing pieces of every open MDF detail. */
  coverage: Map<number, number>;
  /** The states to store: the given ones with every held column known. */
  states: Map<ShadowCardKey, MdfCardState>;
}

/** The ledger's reading of every card and of every open MDF detail after the plan. */
export function ledgerView(input: {
  snapshot: ShadowSnapshot; proofs: ShadowProofs; rows: readonly MdfProgressRow[]; totals: ReadonlyMap<number, MdfDetailTotals>;
  plan: Pick<MdfReservationPlan, 'baths'>; states: ReadonlyMap<ShadowCardKey, MdfCardState>;
  sourceStates: ReadonlyMap<string, ShadowSourceState>; heldMoves: ReadonlySet<string>;
}): ShadowLedgerView {
  const { snapshot, proofs } = input;
  const { packed, issued } = snapshot.thresholds;
  const states = new Map(input.states);
  const moves = movesByCard(snapshot);
  const rowsByCard = new Map<string, MdfProgressRow[]>();
  for (const r of input.rows) {
    const key = cardKey(r.cardKind, r.cardId);
    const own = rowsByCard.get(key);
    if (own) own.push(r); else rowsByCard.set(key, [r]);
  }
  const cards: ShadowLedgerCardView[] = [];
  const detailsOfOrder = new Map<number, ShadowDetail[]>();
  for (const d of snapshot.details.values()) if (d.mdf && d.orderOpen) detailsOfOrder.set(d.orderId, [...(detailsOfOrder.get(d.orderId) ?? []), d]);
  const unprovableDetails = new Set<number>();
  for (const card of shadowCards(snapshot)) {
    const { key, kind, id } = card;
    const composition = asMap(card.items);
    const own = rowsByCard.get(key) ?? [];
    const declared = new Map(own.filter((r) => r.kind === 'cut_whole_order').map((r) => [r.detailId, r.qty]));
    const done = new Map<number, number>();
    for (const r of own) if (r.kind !== 'cut_whole_order') done.set(r.detailId, (done.get(r.detailId) ?? 0) + r.qty);
    const isDone = ([detailId, qty]: [number, number]) => (done.get(detailId) ?? 0) >= qty;
    // The positions of a file with only a «весь заказ» marker are the declared ones.
    const positions = composition.size ? [...composition.keys()] : [...declared.keys()];
    const source = input.sourceStates.get(key);
    const move = moves.get(key);
    const moveExpired = !!move && kind !== 'bath' && source?.manual?.at === move.at && source.manual.composition !== compositionDigest(card.items);
    const plan = kind === 'bath' ? input.plan.baths.get(Number(id)) : undefined;
    const base = {
      kind,
      hasProductionPositions: positions.length > 0 || card.wholeOrderIds.length > 0,
      compositionComplete: card.complete && positions.every((d) => snapshot.details.has(d)),
      memberRanks: positions.map((d) => snapshot.details.get(d)?.stageRank ?? null),
      thresholds: { packed, issued },
      cutConfirmed: composition.size ? [...composition].every(isDone) : declared.size > 0,
      bath: plan && { ready: plan.ready, laminated: own.length > 0
        && [...composition].every((position) => snapshot.details.get(position[0])?.orderOpen !== true || isDone(position)) },
      // The first column of each kind is where a card is without a move.
      manualColumn: move && !moveExpired && !input.heldMoves.has(key) && move.target !== 'parsed' && move.target !== 'baths' ? move.target : null,
    };
    let result = resolveCardColumn({ ...base, held: null });
    const state = states.get(key);
    let heldColumnUnknown = false;
    if (state?.heldRoundIds.length) {
      heldColumnUnknown = state.heldColumn === null || source?.heldColumnUnknown === true;
      const column = state.heldColumn ?? result.column ?? (kind === 'bath' ? 'baths' : 'parsed');
      states.set(key, { ...state, heldColumn: column });
      // Only a move made during this hold is its placement, not one of an earlier round.
      const holdStart = Math.min(...[...composition.keys()].flatMap((d) => openRounds(snapshot.details.get(d)).map((r) => Date.parse(r.addedAt))));
      const placed = move && input.heldMoves.has(key) && Date.parse(move.at) >= holdStart;
      result = resolveCardColumn({ ...base, held: { column, manualColumn: placed ? move.target : null } });
    }
    const proof = proofs.cards.get(key);
    const notCheckable = proof?.unprovable ? 'composition_at_confirmation_unknown'
      // The marker decides the column only of a file without positions of its own.
      : proof?.wholeOrderUnprovable && !composition.size ? 'whole_order_marker_unverified'
        : kind === 'bath' && proofs.baths.get(id)?.unprovable ? 'lamination_source_unverified'
          : heldColumnUnknown ? 'held_column_unknown' : null;
    const affected = [...new Set([...composition.keys(), ...own.map((r) => r.detailId)])];
    const uncertain = new Set(notCheckable ? affected : []);
    // An unverified marker leaves only what the file's own rows do not cover open.
    if (proof?.wholeOrderUnprovable) {
      for (const [detailId, qty] of declared) if (!isDone([detailId, qty])) uncertain.add(detailId);
      for (const d of card.wholeOrderIds.flatMap((orderId) => detailsOfOrder.get(orderId) ?? [])) {
        if (!isDone([d.detailId, d.quantity])) uncertain.add(d.detailId);
      }
    }
    if (kind !== 'bath') for (const d of uncertain) unprovableDetails.add(d);
    cards.push({ card: key, column: result.column, reason: result.reason, notCheckable, affected, uncertain: [...uncertain],
      ...(moveExpired ? { moveExpired } : {}), ...(heldColumnUnknown ? { heldColumnUnknown } : {}) });
  }
  // An unprovable supply makes the baths that hold it not checkable too.
  for (const view of cards) {
    if (view.card.startsWith('bath:') && !view.notCheckable && view.affected.some((d) => unprovableDetails.has(d))) {
      view.notCheckable = 'depends_on_unprovable_supply';
    }
  }
  const coverage = new Map<number, number>();
  for (const d of snapshot.details.values()) {
    if (!d.mdf || !d.orderOpen) continue;
    const { cut, laminated } = input.totals.get(d.detailId) ?? { cut: 0, laminated: 0 };
    coverage.set(d.detailId, computeCoverage({ required: d.quantity, cut, laminated,
      detailStageReached: packed !== null && d.stageRank !== null && d.stageRank >= packed }));
  }
  return { cards, coverage, states };
}

/** What the next run has to remember. `facts` — the facts applied in this run. */
export function sourceStateUpdates({ snapshot, proofs, sourceStates, view, facts }: {
  snapshot: ShadowSnapshot; proofs: ShadowProofs; sourceStates: ReadonlyMap<string, ShadowSourceState>;
  view: ShadowLedgerView; facts: readonly ShadowFact[];
}): Array<{ kind: string; id: string; state: ShadowSourceState }> {
  const updates: Array<{ kind: string; id: string; state: ShadowSourceState }> = [];
  const moves = movesByCard(snapshot);
  const views = new Map(view.cards.map((c) => [c.card, c]));
  const applied = new Map<ShadowCardKey, Record<string, string>>();
  for (const f of facts) {
    const key = factCardKey(f);
    applied.set(key, { ...applied.get(key), [f.factId]: f.at });
  }
  for (const { key, kind, id, items } of shadowCards(snapshot)) {
    const prior = sourceStates.get(key);
    const { column, heldColumnUnknown } = views.get(key)!;
    const common = { appliedFacts: { ...prior?.appliedFacts, ...applied.get(key) }, ...(column ? { column } : {}),
      ...(heldColumnUnknown ? { heldColumnUnknown } : {}) };
    if (kind === 'bath') { updates.push({ kind, id, state: { confirmed: {}, ...common } }); continue; }
    const proof = proofs.cards.get(key)!;
    const move = moves.get(key);
    updates.push({ kind, id, state: {
      ...common, confirmed: Object.fromEntries(proof.confirmed), completed: proof.completed, sourceVersion: proof.sourceVersion, unprovable: proof.unprovable,
      ...(proof.wholeOrder ? { wholeOrder: Object.fromEntries(proof.wholeOrder) } : {}),
      ...(proof.wholeOrderUnprovable ? { wholeOrderUnprovable: true } : {}),
      // The composition is the one of the first run that saw the move.
      ...(move ? { manual: prior?.manual?.at === move.at ? prior.manual : { at: move.at, composition: compositionDigest(items) } } : {}),
    } });
  }
  for (const [key, prior] of sourceStates) {
    if (key.startsWith('detail:') || views.has(key as ShadowCardKey)) continue;
    const state = absentCardState(snapshot, sourceStates, prior);
    const at = key.indexOf(':');
    if (state) updates.push({ kind: key.slice(0, at), id: key.slice(at + 1), state });
  }
  // The fingerprint of a detail at its confirmation: a later difference revokes the work, and a signal registered before
  // the change must not bring it back.
  const proven = [...proofs.cards.values()].flatMap((p) => [...p.confirmed.keys(), ...(p.wholeOrder?.keys() ?? [])]);
  const recorded = [...sourceStates.keys()].filter((key) => key.startsWith('detail:')).map((key) => Number(key.slice('detail:'.length)));
  for (const detailId of new Set([...proven, ...recorded])) {
    const live = snapshot.details.get(detailId);
    if (live && sourceStates.get(`detail:${detailId}`)?.fingerprint !== live.fingerprint) {
      const changedAt = detailChangedAt(snapshot, sourceStates, detailId);
      updates.push({ kind: 'detail', id: String(detailId), state: { confirmed: {}, fingerprint: live.fingerprint, ...(changedAt ? { changedAt } : {}) } });
    }
  }
  return updates;
}
