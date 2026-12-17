// Shadow reconstructor, step 3: everything a component's write transaction decides besides memberships and card
// balances (stage 3: R2.2, R2.3, R2.4, R3.4, R3.7, R4.3, R4.4). Pure: the executor feeds the ledger it re-read.
import { resolveCardColumn, type MdfLedgerCardColumn } from './mdf-ledger-columns';
import { computeCoverage, type MdfCoverage, type MdfWholeOrderDeclaration } from './mdf-ledger-coverage';
import type { MdfObligationInput, MdfObligationPlan } from './mdf-ledger-obligations';
import type { ShadowComponent } from './mdf-ledger-shadow-components';
import { cardKey, type ShadowCardKey, type ShadowProofs } from './mdf-ledger-shadow-facts';
import { cardHeldNow, type ShadowDesiredCard, type ShadowMembership } from './mdf-ledger-shadow-reconcile';
import type { ShadowFact, ShadowSnapshot, ShadowSourceState } from './mdf-ledger-shadow-types';
import type { MdfBathSnapshot, MdfLedgerAllocation, MdfLedgerBalance } from './mdf-ledger-types';

/** What the batch needs from the stored ledger (a slice of `ShadowLedgerState`). */
export interface ShadowLedgerSlice {
  memberships: readonly ShadowMembership[];
  balances: readonly MdfLedgerBalance[];
  allocations: readonly MdfLedgerAllocation[];
  cardStates: ReadonlyMap<string, { manualColumn: string | null; autoReserveBlocked: boolean }>;
  episodes: ReadonlyMap<string, { episodeId: number; heldColumn: string; heldManualColumn: string | null; columnUnknown?: boolean }>;
  quarantine: ReadonlyArray<{ detailId: number; reason: string }>;
  sourceStates: ReadonlyMap<string, ShadowSourceState>;
}

type Kind = 'packet' | 'bazisCutSet' | 'bath';
const split = (key: ShadowCardKey): [Kind, string] => {
  const at = key.indexOf(':');
  return [key.slice(0, at) as Kind, key.slice(at + 1)];
};

/** Facts of one card a previous run already applied are skipped (the read overlaps the cursor). */
export function factCardKey(fact: ShadowFact): ShadowCardKey | null {
  switch (fact.kind) {
    case 'signal_applied': case 'ingest': return cardKey('packet', fact.packetId);
    case 'manual_move': case 'manual_move_deleted': case 'production_return': return cardKey(fact.cardKind, fact.cardId);
    case 'bazis_detail_updated': case 'bazis_composition_changed': return cardKey('bazisCutSet', fact.setId);
    default: return null;
  }
}
export function unappliedFacts(facts: readonly ShadowFact[], states: ReadonlyMap<string, ShadowSourceState>): ShadowFact[] {
  return facts.filter((f) => {
    const key = factCardKey(f);
    return key === null || !states.get(key)?.appliedFacts?.[f.factId];
  });
}

/** The live cards of the component as they should be in the ledger. */
export function desiredCards(snapshot: ShadowSnapshot, proofs: ShadowProofs, component: ShadowComponent): ShadowDesiredCard[] {
  const wanted = new Set(component.cards);
  const cards: ShadowDesiredCard[] = [];
  for (const p of snapshot.packets) {
    const key = cardKey('packet', p.packetId);
    if (!wanted.has(key)) continue;
    const proof = proofs.cards.get(key);
    // R2.2 / R3.4: a rework packet declares nothing; the declaration is the one fixed at its confirmation.
    // A declared detail that left the declaring order is no longer declared (codex r2-1).
    const wholeOrder = new Map<number, number>();
    if (!p.rework && proof?.completed && proof.wholeOrder) {
      for (const [detailId, v] of proof.wholeOrder) if (snapshot.details.get(detailId)?.orderId === v.orderId) wholeOrder.set(detailId, v.qty);
    }
    cards.push({ cardKind: 'packet', cardId: p.packetId, isRework: p.rework, proof,
      composition: new Map(p.items.map((i) => [i.detailId, i.quantity])), wholeOrder });
  }
  for (const s of snapshot.bazisSets) {
    const key = cardKey('bazisCutSet', s.setId);
    if (!wanted.has(key)) continue;
    cards.push({ cardKind: 'bazisCutSet', cardId: s.setId, isRework: false, proof: proofs.cards.get(key),
      composition: new Map(s.items.map((i) => [i.detailId, i.quantity])), kept: s.disabledDetailIds ?? [] });
  }
  for (const b of snapshot.baths) {
    if (!wanted.has(cardKey('bath', b.bathId))) continue;
    const composition = new Map<number, number>();
    for (const i of b.items) composition.set(i.detailId, (composition.get(i.detailId) ?? 0) + i.quantity);
    cards.push({ cardKind: 'bath', cardId: b.bathId, isRework: false, composition });
  }
  return cards;
}

export interface ShadowLaminationWrite {
  m: ShadowMembership; progressId: number | null; doneQty: number; previous: number;
  evidence: { kind: 'lamination_confirm' | 'revoke'; originKey: string };
}

/** Bath `laminated` balances (R2.3, R4.4): a provable lamination asserts the open-order composition; a recorded
 * lamination stays while it is not explicitly withdrawn (packing, issuing or closing the order keep it, agy r1-1); a
 * withdrawal returns it to zero (to `reserved`, or `released` when the bath went back to `baths`); an unprovable one
 * (cascade / unknown) changes nothing. Baths with a recorded lamination are attributed too (agy r1-8). */
export function bathLaminationWrites(snapshot: ShadowSnapshot, proofs: ShadowProofs, component: ShadowComponent,
  ledger: ShadowLedgerSlice, runId: number, carried: ReadonlyMap<string, ReadonlyMap<number, number>> = new Map()): { writes: ShadowLaminationWrite[]; returns: Array<{ bathId: string; to: 'reserved' | 'released' }>;
    laminatedBathIds: string[] } {
  const writes: ShadowLaminationWrite[] = [];
  const returns: Array<{ bathId: string; to: 'reserved' | 'released' }> = [];
  const laminatedBathIds: string[] = [];
  for (const b of snapshot.baths) {
    if (!component.cards.includes(cardKey('bath', b.bathId))) continue;
    const proof = proofs.baths.get(b.bathId);
    const recorded = carried.has(b.bathId) || ledger.balances.some((x) => x.cardKind === 'bath' && x.cardId === b.bathId
      && x.stage === 'laminated' && x.membershipOpen && x.doneQty > 0);
    if (!proof) { if (recorded) laminatedBathIds.push(b.bathId); continue; }
    // An unprovable assertion creates nothing, but a recorded (or carried) lamination stays (codex r3-7).
    const asserted = proof.laminated && !proof.unprovable;
    if (asserted || (recorded && !proof.withdrawn)) laminatedBathIds.push(b.bathId);
    let lowered = false;
    const perDetail = new Map<number, number>();
    for (const i of b.items) perDetail.set(i.detailId, (perDetail.get(i.detailId) ?? 0) + i.quantity);
    for (const [detailId, qty] of perDetail) {
      const open = snapshot.details.get(detailId)?.orderOpen === true;
      const m = ledger.memberships.find((x) => x.cardKind === 'bath' && x.cardId === b.bathId && x.detailId === detailId && x.scope === 'position');
      if (!m) continue;
      const row = ledger.balances.find((x) => x.cardKind === 'bath' && x.cardId === b.bathId && x.detailId === detailId
        && x.stage === 'laminated' && x.membershipGeneration === m.generation && x.membershipOpen);
      const previous = row?.doneQty ?? 0;
      // After a reset the recorded quantity comes from the generation before it (carried).
      const kept = previous || (carried.get(b.bathId)?.get(detailId) ?? 0);
      const target = asserted && open ? qty : proof.withdrawn ? 0 : kept;
      if (target === previous) continue;
      if (target < previous) lowered = true;
      const kind = target > previous ? 'lamination_confirm' : 'revoke';
      writes.push({ m, progressId: row?.progressId ?? null, doneQty: target, previous,
        evidence: { kind, originKey: `shadow:bath:${b.bathId}:${m.generation}:${m.balanceGeneration}:${kind}:run${runId}` } });
    }
    if (lowered && proof.withdrawn) returns.push({ bathId: b.bathId, to: proof.autoReserveBlocked || proof.displaced ? 'released' : 'reserved' });
  }
  return { writes, returns, laminatedBathIds };
}

/** «Весь заказ» declarations by order, from the stored `whole_order` balances. */
export function wholeOrderDeclarations(balances: readonly MdfLedgerBalance[]): Map<number, MdfWholeOrderDeclaration[]> {
  const result = new Map<number, MdfWholeOrderDeclaration[]>();
  for (const b of balances) {
    if (b.stage !== 'whole_order' || b.doneQty <= 0) continue;
    const list = result.get(b.orderId) ?? [];
    list.push({ cardId: b.cardId, detailId: b.detailId, declaredQty: b.doneQty, open: b.membershipOpen });
    result.set(b.orderId, list);
  }
  return result;
}

export function obligationInput(args: {
  snapshot: ShadowSnapshot; proofs: ShadowProofs; component: ShadowComponent; ledger: ShadowLedgerSlice;
  /** Ledger before this run's writes (removed baths are judged by their state before). */
  before: ShadowLedgerSlice;
  laminationReturns: Array<{ bathId: string; to: 'reserved' | 'released' }>;
  laminatedBathIds: string[];
  balanceChanges: MdfObligationInput['balanceChanges'];
}): MdfObligationInput {
  const { snapshot, proofs, component, ledger, before } = args;
  const live = new Set(snapshot.baths.map((b) => b.bathId));
  const baths: MdfBathSnapshot[] = snapshot.baths.filter((b) => component.cards.includes(cardKey('bath', b.bathId))).map((b) => {
    const key = cardKey('bath', b.bathId);
    const episode = before.episodes.get(key);
    const composition = new Map(b.items.map((i) => [i.detailId, i.quantity]));
    // R3.7: an episode protects obligations from the run after it was opened.
    const frozen = !!episode && cardHeldNow(composition, snapshot.details);
    return { bathId: b.bathId, createdAt: b.createdAt, complete: b.complete, frozen,
      autoReserveBlocked: proofs.baths.get(b.bathId)?.autoReserveBlocked ?? false, episodeId: episode?.episodeId ?? null,
      items: b.items.map((i) => ({ orderId: i.orderId, detailId: i.detailId, quantity: i.quantity,
        orderOpen: snapshot.details.get(i.detailId)?.orderOpen === true })) };
  });
  const removedBaths = [...new Set(before.memberships.filter((m) => m.cardKind === 'bath' && !live.has(m.cardId)
    && component.cards.includes(cardKey('bath', m.cardId))).map((m) => m.cardId))].map((bathId) => ({
    bathId,
    // Frozen only while a previous position is still in an open round; a stale episode does not block (codex r4-7).
    frozen: before.episodes.has(cardKey('bath', bathId)) && before.memberships.some((m) => m.cardKind === 'bath' && m.cardId === bathId
      && !!snapshot.details.get(m.detailId)?.rounds.some((r) => r.closedAt === null)),
    laminated: before.balances.some((b) => b.cardKind === 'bath' && b.cardId === bathId && b.stage === 'laminated' && b.doneQty > 0)
      || before.allocations.some((a) => a.bathId === bathId && a.state === 'consumed'),
    ownerOrderIds: [...new Set(before.memberships.filter((m) => m.cardKind === 'bath' && m.cardId === bathId).map((m) => m.orderId))],
  }));
  const closedOrderIds = new Set<number>();
  for (const d of snapshot.details.values()) if (!d.orderOpen) closedOrderIds.add(d.orderId);
  return {
    allocations: ledger.allocations, balances: ledger.balances, baths, balanceChanges: args.balanceChanges, removedBaths,
    wholeOrder: wholeOrderDeclarations(ledger.balances),
    quarantinedDetailIds: new Set(ledger.quarantine.map((q) => q.detailId)), closedOrderIds,
    laminationReturns: args.laminationReturns, laminationAttributionBathIds: args.laminatedBathIds,
    previouslyReadyBathIds: snapshot.baths.filter((b) => before.sourceStates.get(cardKey('bath', b.bathId))?.ready).map((b) => b.bathId),
  };
}

export interface ShadowLedgerCardView {
  card: ShadowCardKey;
  column: MdfLedgerCardColumn | null;
  reason: string;
  /** The ledger's own data cannot be compared (unprovable composition / lamination, held column unknown). */
  notCheckable: string | null;
  /** Details the card supplies (explicit and declared); defaults to its composition. */
  affected?: number[];
  /** The card's live manual move expired because its composition changed since (target plan §3.4). */
  moveExpired?: boolean;
}
export interface ShadowLedgerView {
  cards: ShadowLedgerCardView[];
  coverage: Map<number, MdfCoverage>;
}

/** The ledger's reading of the component after the plan (resolveCardColumn + computeCoverage). */
export function ledgerView(snapshot: ShadowSnapshot, proofs: ShadowProofs, component: ShadowComponent, ledger: ShadowLedgerSlice,
  plan: Pick<MdfObligationPlan, 'readyBathIds' | 'bathProgress'>): ShadowLedgerView {
  const thresholds = { packed: snapshot.thresholds.packed, issued: snapshot.thresholds.issued };
  const cards: ShadowLedgerCardView[] = [];
  const rank = (detailId: number) => snapshot.details.get(detailId)?.stageRank ?? null;
  const unprovableDetails = new Set<number>();
  for (const key of component.cards) {
    const [kind, id] = split(key);
    const packet = kind === 'packet' ? snapshot.packets.find((p) => p.packetId === id) : undefined;
    const set = kind === 'bazisCutSet' ? snapshot.bazisSets.find((s) => s.setId === id) : undefined;
    const bath = kind === 'bath' ? snapshot.baths.find((b) => b.bathId === id) : undefined;
    if (!packet && !set && !bath) continue; // left the board: its memberships closed in this run
    const items = packet?.items ?? set?.items ?? bath!.items;
    const composition = new Map<number, number>();
    for (const i of items) composition.set(i.detailId, (composition.get(i.detailId) ?? 0) + i.quantity);
    const unresolved = packet?.unresolvedCount ?? set?.unresolvedCount ?? 0;
    const state = ledger.cardStates.get(key);
    const episode = ledger.episodes.get(key);
    const held = cardHeldNow(composition, snapshot.details);
    const own = ledger.balances.filter((b) => b.cardKind === kind && b.cardId === id && b.membershipOpen);
    const cutConfirmed = [...composition].every(([detailId, qty]) => own.filter((b) => b.detailId === detailId && b.stage === 'cut')
      .reduce((sum, b) => sum + b.doneQty, 0) >= qty);
    const progress = bath ? plan.bathProgress.find((p) => p.bathId === id) : undefined;
    const laminated = bath ? [...composition].every(([detailId, qty]) => snapshot.details.get(detailId)?.orderOpen !== true
      || own.filter((b) => b.detailId === detailId && b.stage === 'laminated').reduce((sum, b) => sum + b.doneQty, 0) >= qty)
      && own.some((b) => b.stage === 'laminated' && b.doneQty > 0) : false;
    // A packet with only a «весь заказ» marker: its positions are the declared ones (agy r1-3).
    const declared = kind === 'packet' ? [...(proofs.cards.get(key)?.wholeOrder ?? [])]
      .filter(([d, v]) => snapshot.details.get(d)?.orderId === v.orderId).map(([d]) => d) : [];
    const positions = composition.size ? [...composition.keys()] : declared;
    const confirmedCut = composition.size ? cutConfirmed
      : declared.length > 0 && declared.every((d) => own.some((b) => b.detailId === d && b.stage === 'whole_order' && b.doneQty > 0));
    const result = resolveCardColumn({
      kind, hasProductionPositions: positions.length > 0 || (packet?.wholeOrderIds.length ?? 0) > 0,
      compositionComplete: unresolved === 0 && (bath ? bath.complete : true) && positions.every((d) => snapshot.details.has(d)),
      memberRanks: positions.map(rank), thresholds, cutConfirmed: confirmedCut,
      bath: bath ? { ready: plan.readyBathIds.includes(id), laminated, cut: progress?.cut ?? 0, required: progress?.required ?? 0 } : undefined,
      manualColumn: state?.manualColumn ?? null,
      episode: episode ? { heldColumn: episode.heldColumn as MdfLedgerCardColumn, heldManualColumn: episode.heldManualColumn as MdfLedgerCardColumn | null } : null,
      cardHeld: held,
    });
    const proof = kind === 'bath' ? undefined : proofs.cards.get(key);
    const bathProof = kind === 'bath' ? proofs.baths.get(id) : undefined;
    let notCheckable: string | null = null;
    if (proof?.unprovable) notCheckable = 'composition_at_confirmation_unknown';
    else if (proof?.wholeOrderUnprovable) notCheckable = 'whole_order_marker_unverified';
    else if (bathProof?.unprovable) notCheckable = 'lamination_source_unverified';
    else if (held && episode && (episode.columnUnknown || ledger.sourceStates.get(key)?.column === undefined)) notCheckable = 'held_column_unknown';
    // Every position the card supplies, explicit and declared (codex r3-10).
    const affected = [...new Set([...composition.keys(), ...declared])];
    if (notCheckable && kind !== 'bath') for (const d of affected) unprovableDetails.add(d);
    const move = snapshot.manualMoves.find((mv) => mv.cardKind === kind && mv.cardId === id);
    const seenMove = ledger.sourceStates.get(key)?.manual;
    const moveExpired = !!move && kind !== 'bath' && seenMove?.at === move.at && seenMove.composition !== compositionDigest(items);
    cards.push({ card: key, column: result.column, reason: result.reason, notCheckable, affected, ...(moveExpired ? { moveExpired } : {}) });
  }
  // R3.1: an unprovable supply makes the baths that hold it and its orders not checkable too.
  for (const view of cards) {
    const [kind, id] = split(view.card);
    if (kind !== 'bath' || view.notCheckable) continue;
    const bath = snapshot.baths.find((b) => b.bathId === id);
    if (bath?.items.some((i) => unprovableDetails.has(i.detailId))) view.notCheckable = 'depends_on_unprovable_supply';
  }
  const declarations = wholeOrderDeclarations(ledger.balances);
  const quarantined = new Set(ledger.quarantine.map((q) => q.detailId));
  const coverage = new Map<number, MdfCoverage>();
  for (const detailId of component.detailIds) {
    const d = snapshot.details.get(detailId);
    if (!d || !d.mdf) continue;
    coverage.set(detailId, computeCoverage({ detailId, required: d.quantity, balances: ledger.balances.filter((b) => b.detailId === detailId),
      wholeOrder: declarations.get(d.orderId) ?? [], quarantined: quarantined.has(detailId),
      detailStageReached: snapshot.thresholds.packed !== null && d.stageRank !== null && d.stageRank >= snapshot.thresholds.packed }));
  }
  return { cards, coverage };
}

export interface ShadowEpisodeDecision {
  card: ShadowCardKey;
  op: 'open' | 'close' | 'held_manual';
  episodeId?: number;
  heldColumn?: string;
  heldManualColumn?: string | null;
  /** The column before the hold was not known: the episode's column stays not checkable to its end (codex r4-10). */
  columnUnknown?: boolean;
  reasons?: Array<{ orderId: number; roundId: number; detailId: number }>;
}

/** Hold episodes (R2.2, R3.7, R4.3): opened when a card becomes held, with the column of the last run (or of this
 * run's result on the first sight), closed when no position stays in an open round. */
export function episodeDecisions(snapshot: ShadowSnapshot, proofs: ShadowProofs, component: ShadowComponent, ledger: ShadowLedgerSlice,
  view: ShadowLedgerView, heldCards: ReadonlySet<string> = new Set()): ShadowEpisodeDecision[] {
  const decisions: ShadowEpisodeDecision[] = [];
  for (const key of component.cards) {
    const [kind, id] = split(key);
    const items = kind === 'packet' ? snapshot.packets.find((p) => p.packetId === id)?.items
      : kind === 'bazisCutSet' ? snapshot.bazisSets.find((s) => s.setId === id)?.items
        : snapshot.baths.find((b) => b.bathId === id)?.items;
    const episode = ledger.episodes.get(key);
    const composition = new Map((items ?? []).map((i) => [i.detailId, i.quantity]));
    const held = items ? cardHeldNow(composition, snapshot.details) : false;
    if (!held) {
      if (episode) decisions.push({ card: key, op: 'close', episodeId: episode.episodeId });
      continue;
    }
    // A move made while held is the episode's placement only (R4.3), for every card kind.
    const move = snapshot.manualMoves.find((m) => m.cardKind === kind && m.cardId === id);
    // Only a move made during the CURRENT hold is its placement (an old move of an earlier round is not, codex r3-13).
    const holdStart = Math.min(...[...composition.keys()].flatMap((d) => (snapshot.details.get(d)?.rounds ?? [])
      .filter((r) => r.closedAt === null).map((r) => Date.parse(r.addedAt))));
    const currentMove = !!move && heldCards.has(key) && Date.parse(move.at) >= holdStart;
    const heldManual = currentMove ? move!.target : kind === 'bath' ? null : proofs.cards.get(key)?.heldManualColumn ?? null;
    if (episode) {
      // The held placement was removed (no move any more): cleared (codex r2-12).
      if (!move && episode.heldManualColumn !== null) {
        decisions.push({ card: key, op: 'held_manual', episodeId: episode.episodeId, heldManualColumn: null });
      } else if (heldManual !== null && heldManual !== episode.heldManualColumn) {
        decisions.push({ card: key, op: 'held_manual', episodeId: episode.episodeId, heldManualColumn: heldManual });
      }
      continue;
    }
    const known = ledger.sourceStates.get(key)?.column;
    const heldColumn = known ?? view.cards.find((c) => c.card === key)?.column ?? (kind === 'bath' ? 'baths' : 'parsed');
    const reasons: Array<{ orderId: number; roundId: number; detailId: number }> = [];
    for (const detailId of composition.keys()) {
      const d = snapshot.details.get(detailId);
      for (const r of d?.rounds ?? []) if (r.closedAt === null) reasons.push({ orderId: d!.orderId, roundId: r.roundId, detailId });
    }
    decisions.push({ card: key, op: 'open', heldColumn, heldManualColumn: heldManual, reasons, ...(known === undefined ? { columnUnknown: true } : {}) });
  }
  return decisions;
}

/** Stable digest of a card composition (detail → quantity). */
export function compositionDigest(items: ReadonlyArray<{ detailId: number; quantity: number }>): string {
  const map = new Map<number, number>();
  for (const i of items) map.set(i.detailId, (map.get(i.detailId) ?? 0) + i.quantity);
  return JSON.stringify([...map].sort(([a], [b]) => a - b));
}
const itemsOf = (snapshot: ShadowSnapshot, kind: Kind, id: string) => kind === 'packet' ? snapshot.packets.find((p) => p.packetId === id)?.items
  : kind === 'bazisCutSet' ? snapshot.bazisSets.find((s) => s.setId === id)?.items : snapshot.baths.find((b) => b.bathId === id)?.items;

/** Ledger manual state of a card (R2.4, A.13): live manual moves of the board; a held card keeps its stored state
 * (a move during a hold is only the episode's placement, R4.3). A move whose card composition changed since it was made
 * has expired (target plan §3.4, codex r5-2) until the operator moves the card again. */
export function cardStateTargets(snapshot: ShadowSnapshot, component: ShadowComponent, ledger: ShadowLedgerSlice,
  held: ReadonlySet<string> = new Set()): Array<{ card: ShadowCardKey; manualColumn: string | null; autoReserveBlocked: boolean }> {
  const result: Array<{ card: ShadowCardKey; manualColumn: string | null; autoReserveBlocked: boolean }> = [];
  for (const key of component.cards) {
    const [kind, id] = split(key);
    // A held card, or a move made while held, never becomes the permanent manual state (R4.3, codex/agy r1).
    if (ledger.episodes.has(key) || held.has(key)) continue;
    const move = snapshot.manualMoves.find((m) => m.cardKind === kind && m.cardId === id);
    let manualColumn: string | null = null;
    let autoReserveBlocked = false;
    const seen = ledger.sourceStates.get(key)?.manual;
    const expired = !!move && kind !== 'bath' && seen?.at === move.at && seen.composition !== compositionDigest(itemsOf(snapshot, kind, id) ?? []);
    if (move && !expired) {
      if (kind === 'bath') {
        if (move.target === 'baths') autoReserveBlocked = true;
        else if (['baths_ready', 'baths_laminated', 'completed_baths'].includes(move.target)) manualColumn = move.target;
      } else if (move.target === 'completed' || move.target === 'completed_laminated') manualColumn = move.target;
    }
    const current = ledger.cardStates.get(key);
    if ((current?.manualColumn ?? null) === manualColumn && (current?.autoReserveBlocked ?? false) === autoReserveBlocked) continue;
    if (!current && manualColumn === null && !autoReserveBlocked) continue;
    result.push({ card: key, manualColumn, autoReserveBlocked });
  }
  return result;
}

/** Source states written with the batch (R4.1): proofs, applied facts (pruned to the overlap window), last column. */
export function sourceStateUpdates(snapshot: ShadowSnapshot, proofs: ShadowProofs, component: ShadowComponent, ledger: ShadowLedgerSlice,
  view: ShadowLedgerView, appliedFacts: readonly ShadowFact[], keepSince: string, readyBathIds: readonly string[],
  lastConflict?: string): Array<{ kind: string; id: string; state: ShadowSourceState }> {
  const updates: Array<{ kind: string; id: string; state: ShadowSourceState }> = [];
  // Applied fact ids are kept for good: a replay of the journal (cursor voided by a mode change, a stalled cursor) must
  // never apply a fact twice (codex r1-8). `keepSince` is unused since then.
  void keepSince;
  // The composition is remembered at the first run that sees a move (kept while the same move stays).
  const manualOf = (key: ShadowCardKey, kind: Kind, id: string) => {
    const move = snapshot.manualMoves.find((m) => m.cardKind === kind && m.cardId === id);
    if (!move) return {};
    const prior = ledger.sourceStates.get(key)?.manual;
    return { manual: prior?.at === move.at ? prior : { at: move.at, composition: compositionDigest(itemsOf(snapshot, kind, id) ?? []) } };
  };
  for (const key of component.cards) {
    const [kind, id] = split(key);
    const prior = ledger.sourceStates.get(key);
    const applied: Record<string, string> = {};
    for (const [factId, at] of Object.entries(prior?.appliedFacts ?? {})) applied[factId] = at;
    for (const f of appliedFacts) if (factCardKey(f) === key) applied[f.factId] = f.at;
    const column = view.cards.find((c) => c.card === key)?.column ?? undefined;
    if (kind === 'bath') {
      updates.push({ kind, id, state: { confirmed: {}, laminated: proofs.baths.get(id)?.laminated ?? false,
        ready: readyBathIds.includes(id), appliedFacts: applied, ...(column ? { column } : {}), ...(lastConflict ? { lastConflict } : {}) } });
      continue;
    }
    const proof = proofs.cards.get(key);
    const confirmed: ShadowSourceState['confirmed'] = {};
    for (const [detailId, v] of proof?.confirmed ?? []) confirmed[String(detailId)] = v;
    updates.push({ kind, id, state: { confirmed, completed: proof?.completed, sourceVersion: proof?.sourceVersion,
      ...(proof?.wholeOrder ? { wholeOrder: Object.fromEntries([...proof.wholeOrder].map(([d, v]) => [String(d), v])) } : {}),
      ...(proof?.wholeOrderUnprovable ? { wholeOrderUnprovable: true } : {}),
      unprovable: proof?.unprovable ?? false, appliedFacts: applied, ...(column ? { column } : {}), ...(lastConflict ? { lastConflict } : {}),
      ...manualOf(key, kind, id) } });
  }
  // R4.2: the fingerprint of a detail at its confirmation; a revoked detail takes the live one for the next proof.
  for (const detailId of component.detailIds) {
    const live = snapshot.details.get(detailId);
    if (!live) continue;
    const prior = ledger.sourceStates.get(`detail:${detailId}`);
    if (prior?.fingerprint === live.fingerprint) continue;
    const touched = [...proofs.cards.values()].some((p) => p.confirmed.has(detailId) || p.revoked.has(detailId) || p.wholeOrder?.has(detailId));
    if (!touched) continue;
    updates.push({ kind: 'detail', id: String(detailId), state: { confirmed: {}, fingerprint: live.fingerprint } });
  }
  return updates;
}
