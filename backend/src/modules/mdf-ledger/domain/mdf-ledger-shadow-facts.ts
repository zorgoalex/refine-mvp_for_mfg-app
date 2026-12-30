// Shadow reconstructor, step 1: facts → what each card has PROVEN (manual moves, 👍, returns, edits).
// Pure. Proven work changes only by a fact (a new confirmation, a return, an incompatible edit, a removed manual move);
// the current composition alone never raises it (growth without confirmation changes demand only).
import { roundAt } from './mdf-ledger-rounds';
import type {
  ShadowBath, ShadowBazisSet, ShadowCardItem, ShadowConfirmation, ShadowDetail, ShadowFact, ShadowManualMove, ShadowPacket, ShadowSnapshot,
  ShadowSourceState, ShadowStep,
} from './mdf-ledger-shadow-types';
import type { MdfCardKind, MdfProgressRow } from './mdf-ledger-types';

export type ShadowCardKey = `${MdfCardKind}:${string}`;
export const cardKey = (kind: MdfCardKind, id: string): ShadowCardKey => `${kind}:${id}`;

export interface ShadowCardProof {
  /** Proven confirmed quantity per detail (absolute) with its steps. Missing detail = 0. */
  confirmed: Map<number, ShadowConfirmation>;
  /** The proven quantity could not be bound to a composition: not comparable supply. */
  unprovable: boolean;
  /** Packet: completion and version last seen. */
  completed?: boolean;
  sourceVersion?: number;
  /** Packet: «весь заказ» declaration fixed at its confirmation, detail → quantity then. Later edits of the order do not
   * grow it; an empty map means it was declared and nothing is left of it. */
  wholeOrder?: Map<number, number>;
  /** The marker's presence at the confirmation could not be verified (first sight, a later version): not checkable. */
  wholeOrderUnprovable?: boolean;
  /** A fact of this run reached the card (even one proving nothing): no first-sight fallback. */
  touched?: boolean;
}

export interface ShadowBathProof {
  /** A provable lamination is asserted now (direct move, or the stage rule credited to this bath). */
  laminated: boolean;
  /** Lamination is asserted by a source the shadow cannot verify (cascade / unknown provenance). */
  unprovable: boolean;
  /** The lamination was withdrawn (moved back to `baths`/`baths_ready`, a position went below «Закатан», or a direct
   * assertion of another bath took its pieces): only this removes recorded `laminated` rows; packing or closing the
   * order never does. */
  withdrawn: boolean;
  autoReserveBlocked: boolean;
}

/** A signal applied later than this after its registration was held for a decision (one interval of the reconstructor). */
const PROMPT_SIGNAL_MS = 15 * 60_000;
/** The journal dates an edit by the start of its transaction: one that waited for a move to commit looks older than it. */
const EDIT_WAIT_MS = 60_000;

/** Was the card held (a live position in an open round) at a moment. */
export type HeldAt = (cardKind: MdfCardKind, cardId: string, at: string) => boolean;

export const asMap = (items: readonly ShadowCardItem[]) => {
  const map = new Map<number, number>();
  for (const i of items) map.set(i.detailId, (map.get(i.detailId) ?? 0) + i.quantity);
  return map;
};
const before = (a: string, b: string) => Date.parse(a) <= Date.parse(b);

/** The packet version in force at a server moment: the latest ingested version at or before it. */
export function packetVersionAt(packet: ShadowPacket, at: string): ShadowPacket['versions'][number] | null {
  const candidates = packet.versions.filter((v) => before(v.at, at)).sort((a, b) => b.sourceVersion - a.sourceVersion);
  return candidates[0] ?? null;
}
export function packetCompositionAt(packet: ShadowPacket, at: string): readonly ShadowCardItem[] | null {
  return packetVersionAt(packet, at)?.items ?? null;
}

/** A card was held at a moment: one of its positions was in a round open then, whatever the round's later closure. */
export function heldAtOf(snapshot: ShadowSnapshot): HeldAt {
  const packets = new Map(snapshot.packets.map((p) => [p.packetId, p]));
  const sets = new Map(snapshot.bazisSets.map((s) => [s.setId, s]));
  const baths = new Map(snapshot.baths.map((b) => [b.bathId, b]));
  return (kind, id, at) => {
    // A packet's composition at that moment; the current one when its version is unknown. A move confirms a Bazis set
    // only when its current composition is the one of that moment.
    const packet = kind === 'packet' ? packets.get(id) : undefined;
    const items = packet ? packetCompositionAt(packet, at) ?? packet.items : (kind === 'bazisCutSet' ? sets : baths).get(id)?.items;
    return (items ?? []).some((i) => roundAt(snapshot.details.get(i.detailId), at) !== null);
  };
}

function fromState(state: ShadowSourceState | undefined): ShadowCardProof {
  const confirmed = new Map<number, ShadowConfirmation>();
  for (const [detail, value] of Object.entries(state?.confirmed ?? {})) {
    confirmed.set(Number(detail), { ...value, steps: [...value.steps] });
  }
  return { confirmed, unprovable: state?.unprovable ?? false, completed: state?.completed,
    sourceVersion: state?.sourceVersion,
    wholeOrder: state?.wholeOrder ? new Map(Object.entries(state.wholeOrder).map(([d, qty]) => [Number(d), qty])) : undefined,
    wholeOrderUnprovable: state?.wholeOrderUnprovable };
}

const largest = (steps: readonly ShadowStep[]) => steps.reduce<ShadowStep | null>((m, s) => (!m || s.qty > m.qty ? s : m), null);

/** A confirmation asserts the given composition as the absolute confirmed quantity (never below what is proven: a second
 * proof of the same work adds nothing). `at` decides the round of the increment (a 👍: its registration). */
function confirm(proof: ShadowCardProof, items: readonly ShadowCardItem[] | null, factId: string, fallback: readonly ShadowCardItem[],
  at: string, source: ShadowStep['source']) {
  proof.touched = true;
  if (!items) {
    // Composition at the confirmation moment unknown: nothing grows above the proven quantity; first-ever proof of the
    // card uses the current composition but is marked unprovable.
    if (proof.confirmed.size === 0) {
      for (const [detailId, qty] of asMap(fallback)) proof.confirmed.set(detailId, { qty, factId, at, steps: [{ qty, factId, at, source }] });
      proof.unprovable = true;
    }
    return;
  }
  for (const [detailId, qty] of asMap(items)) {
    const prior = proof.confirmed.get(detailId);
    if (prior && qty <= prior.qty) {
      // Every confirmation fact is kept as a step, even when it adds nothing now: another source may be withdrawn, and a
      // departure drops only the steps before it, so a confirmation after a re-entry survives.
      if (!prior.steps.some((s) => s.factId === factId)) prior.steps.push({ qty, factId, at, source });
      continue;
    }
    proof.confirmed.set(detailId, { qty, factId, at, steps: [...(prior?.steps ?? []), { qty, factId, at, source }] });
  }
}

/** The increments of a confirmation that went to a round closed normally: that work was done and accepted, so it
 * survives a revocation. As steps that seed exactly those rows. */
function closedRoundSteps(c: ShadowConfirmation, detail: ShadowDetail | undefined): ShadowStep[] {
  const kept: ShadowStep[] = [];
  let seen = 0, pinned = 0;
  for (const step of c.steps) {
    const delta = Math.max(0, step.qty - seen);
    seen = Math.max(seen, step.qty);
    const round = roundAt(detail, step.at);
    if (delta > 0 && round && round.closedAt !== null && round.closeReason !== 'false_positive') {
      pinned += delta;
      kept.push({ qty: pinned, factId: step.factId, at: step.at, source: step.source });
    }
  }
  return kept;
}

/** Revokes the work of one position; only the increments of normally closed rounds survive. */
function revokeDetail(proof: ShadowCardProof, detailId: number, details: ReadonlyMap<number, ShadowDetail>) {
  const c = proof.confirmed.get(detailId);
  proof.touched = true;
  // A revoked position is no longer declared either.
  proof.wholeOrder?.delete(detailId);
  const kept = c ? closedRoundSteps(c, details.get(detailId)) : [];
  if (kept.length) proof.confirmed.set(detailId, { qty: kept[kept.length - 1]!.qty, factId: kept[kept.length - 1]!.factId,
    at: kept[kept.length - 1]!.at, steps: kept });
  else proof.confirmed.delete(detailId);
}

function revokeAll(proof: ShadowCardProof, details: ReadonlyMap<number, ShadowDetail>) {
  for (const detailId of [...proof.confirmed.keys()]) revokeDetail(proof, detailId, details);
  proof.unprovable = false;
  proof.wholeOrder = undefined;
  proof.wholeOrderUnprovable = undefined;
}

/** Withdraws one source (a removed manual move): what only it proved is revoked; the rest re-seeds from its steps. */
function withdrawSource(proof: ShadowCardProof, source: ShadowStep['source']) {
  for (const [detailId, c] of [...proof.confirmed]) {
    const steps = c.steps.filter((s) => s.source !== source);
    const top = largest(steps);
    // Still covered by another source: the steps (and so the round split of the increments) stay as they are; the
    // withdrawn source's steps are now corroborated by the remaining one.
    if (top && top.qty >= c.qty) { c.steps = c.steps.map((st) => (st.source === source ? { ...st, source: top.source } : st)); continue; }
    proof.touched = true;
    if (!top) proof.confirmed.delete(detailId);
    else proof.confirmed.set(detailId, { qty: top.qty, factId: top.factId, at: top.at, steps });
  }
}

export interface ShadowProofs {
  cards: Map<ShadowCardKey, ShadowCardProof>;
  baths: Map<string, ShadowBathProof>;
}

/** Live manual moves that were made while their card was held: only a placement for the time of the hold,
 * never a proof, a manual column, an auto-reserve block or a lamination — also after the round closes. */
export function heldMoves(snapshot: ShadowSnapshot, heldAt: HeldAt): Set<string> {
  return new Set(snapshot.manualMoves.filter((m) => heldAt(m.cardKind, m.cardId, m.at)).map((m) => cardKey(m.cardKind, m.cardId)));
}

/** «Весь заказ» declaration at a confirmation: the named orders' live MDF positions that were in no round at its
 * `moment` (a round closed as a false positive never was one), at their quantity now; bound only when the confirmed
 * version is the current one (the marker is known for it). */
function declare(snapshot: ShadowSnapshot, packet: ShadowPacket, proof: ShadowCardProof, confirmedVersion: number | null,
  compositionKnown: boolean, moment: string, changed: (detailId: number) => boolean = () => false) {
  // Fixed at the first confirmation; only a return or a removed move clears it.
  if (packet.rework || !packet.wholeOrderIds.length || proof.wholeOrder) return;
  if (confirmedVersion === null || confirmedVersion !== packet.sourceVersion) { proof.wholeOrderUnprovable = true; return; }
  // A packet the reconstructor had not observed before, or a signal that was held: the order's composition at the
  // confirmation is unknown — declared from the present, not checkable.
  if (!compositionKnown) proof.wholeOrderUnprovable = true;
  const wholeOrderIds = new Set(packet.wholeOrderIds);
  proof.wholeOrder = new Map();
  for (const d of snapshot.details.values()) {
    if (!wholeOrderIds.has(d.orderId) || !d.mdf || !d.orderOpen || changed(d.detailId)) continue;
    const round = roundAt(d, moment);
    if (!round || round.closeReason === 'false_positive') proof.wholeOrder.set(d.detailId, d.quantity);
  }
}

/** The run that last saw an incompatible edit of a confirmed detail: this one or an earlier one. */
export function detailChangedAt(snapshot: ShadowSnapshot, states: ReadonlyMap<string, ShadowSourceState>, detailId: number): string | undefined {
  const state = states.get(`detail:${detailId}`);
  const live = snapshot.details.get(detailId);
  return live && state?.fingerprint !== undefined && state.fingerprint !== live.fingerprint ? snapshot.snapshotAt : state?.changedAt;
}

/** Declared positions too: an incompatible edit ends the declaration. Returns whether the run saw such an edit. */
function revokeChangedDetails(proof: ShadowCardProof, snapshot: ShadowSnapshot, states: ReadonlyMap<string, ShadowSourceState>): boolean {
  const changed = [...new Set([...proof.confirmed.keys(), ...(proof.wholeOrder?.keys() ?? [])])]
    .filter((detailId) => detailChangedAt(snapshot, states, detailId) === snapshot.snapshotAt);
  for (const detailId of changed) revokeDetail(proof, detailId, snapshot.details);
  return changed.length > 0;
}

/** The state of a card the run did not find, null when nothing is to be stored. An edit revokes its work now: when the
 * card is back, the edit is no longer news. */
export function absentCardState(snapshot: ShadowSnapshot, states: ReadonlyMap<string, ShadowSourceState>, state: ShadowSourceState): ShadowSourceState | null {
  const proof = fromState(state);
  if (!revokeChangedDetails(proof, snapshot, states) && state.absent) return null;
  return { ...state, absent: true, confirmed: Object.fromEntries(proof.confirmed),
    ...(proof.wholeOrder ? { wholeOrder: Object.fromEntries(proof.wholeOrder) } : {}) };
}

/** Applies the facts of the snapshot to the remembered proofs. `states` — the previous run's source state per card; `stored` — the
 * rows of the ledger (recorded lamination); `readFacts` — every fact the run read, those an earlier run applied among them. */
export function deriveShadowProofs(snapshot: ShadowSnapshot, states: ReadonlyMap<ShadowCardKey | string, ShadowSourceState>,
  heldAt: HeldAt, stored: readonly MdfProgressRow[] = [], readFacts: readonly ShadowFact[] = snapshot.facts): ShadowProofs {
  const cards = new Map<ShadowCardKey, ShadowCardProof>();
  const packets = new Map(snapshot.packets.map((p) => [p.packetId, p]));
  const sets = new Map(snapshot.bazisSets.map((s) => [s.setId, s]));
  const proofOf = (key: ShadowCardKey) => {
    let proof = cards.get(key);
    if (!proof) { proof = fromState(states.get(key)); cards.set(key, proof); }
    return proof;
  };
  for (const p of snapshot.packets) proofOf(cardKey('packet', p.packetId));
  for (const s of snapshot.bazisSets) {
    const proof = proofOf(cardKey('bazisCutSet', s.setId));
    // Nothing is left of the work of a deleted set with the same number.
    for (const detailId of [...proof.confirmed.keys()]) markDeparted(proof, detailId, s.createdAt);
  }
  const held = heldMoves(snapshot, heldAt);
  /** The history of a Bazis set is not replayed: a move confirms the set only when its composition now is known to be the
   * one of the move. Not so: edited since, a position whose order detail is deleted (it may have been in a round), a set
   * that got the number of a deleted one (younger than the move of that one). An edit counts when it changed what the set
   * holds (rows, a count, the piece itself), and also when an earlier run applied it: that run may not have seen the move. */
  const compositionUnknownAt = (set: ShadowBazisSet, at: string) => set.unresolvedCount > 0 || Date.parse(set.createdAt) > Date.parse(at)
    || readFacts.some((f) => (f.kind === 'bazis_composition_changed' || (f.kind === 'bazis_detail_updated' && (f.incompatible || f.quantityChanged)))
      && f.setId === set.setId && Date.parse(f.at) > Date.parse(at) - EDIT_WAIT_MS);

  // A detail whose compatibility fingerprint changed since its confirmation loses that work on every card.
  // Applied BEFORE this run's facts: stored work of a changed detail is revoked, a fresh confirmation in
  // this run's facts is of the detail as it is now and proves it again.
  for (const proof of cards.values()) revokeChangedDetails(proof, snapshot, states);

  const facts = [...snapshot.facts].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.factId < b.factId ? -1 : 1));
  // Ingests of one packet are taken in source_version order: their audit time is the transaction
  // start, which may disagree with the order the versions were accepted in.
  const ingestSlots = new Map<string, number[]>();
  facts.forEach((f, i) => { if (f.kind === 'ingest') ingestSlots.set(f.packetId, [...(ingestSlots.get(f.packetId) ?? []), i]); });
  for (const slots of ingestSlots.values()) {
    const ordered = slots.map((i) => facts[i]!).sort((a, b) => (a.kind === 'ingest' && b.kind === 'ingest' ? a.sourceVersion - b.sourceVersion : 0));
    slots.forEach((slot, k) => { facts[slot] = ordered[k]!; });
  }
  for (const fact of facts) {
    switch (fact.kind) {
      case 'signal_applied': {
        const packet = packets.get(fact.packetId);
        if (!packet) break;
        const proof = proofOf(cardKey('packet', packet.packetId));
        const version = packetVersionAt(packet, fact.registeredAt);
        // A signal that was held says nothing about a detail edited incompatibly after its registration.
        const late = Date.parse(fact.at) - Date.parse(fact.registeredAt) > PROMPT_SIGNAL_MS;
        const changed = (detailId: number) => {
          const at = late ? detailChangedAt(snapshot, states, detailId) : undefined;
          return at !== undefined && before(fact.registeredAt, at);
        };
        const unchanged = (items: readonly ShadowCardItem[]) => items.filter((i) => !changed(i.detailId));
        // The round of the increment is the round at the signal's registration.
        confirm(proof, version ? unchanged(version.items) : null, fact.factId, unchanged(packet.items), fact.registeredAt, 'auto');
        proof.completed = true;
        declare(snapshot, packet, proof, version?.sourceVersion ?? null, !late && states.has(cardKey('packet', packet.packetId)), fact.registeredAt,
          changed);
        break;
      }
      case 'ingest': {
        const packet = packets.get(fact.packetId);
        if (!packet) break;
        const proof = proofOf(cardKey('packet', packet.packetId));
        // Only a transition not-completed → completed is a confirmation; a retained completion is not.
        if (fact.completed && proof.completed !== true) {
          const version = packet.versions.find((v) => v.sourceVersion === fact.sourceVersion);
          confirm(proof, version?.items ?? null, fact.factId, packet.items, fact.at, 'auto');
          declare(snapshot, packet, proof, version ? fact.sourceVersion : null, states.has(cardKey('packet', packet.packetId)), fact.at);
        }
        proof.completed = fact.completed;
        proof.sourceVersion = fact.sourceVersion;
        break;
      }
      case 'manual_move': {
        if (fact.cardKind === 'bath') break; // bath lamination is read from the current state (deriveBathProofs)
        const proof = proofOf(cardKey(fact.cardKind, fact.cardId));
        if (fact.target !== 'completed' && fact.target !== 'completed_laminated') break;
        const packet = fact.cardKind === 'packet' ? packets.get(fact.cardId) : undefined;
        const set = fact.cardKind === 'bazisCutSet' ? sets.get(fact.cardId) : undefined;
        // What the set held then is unknown, and so is whether a rework round held it.
        if (set) proof.unprovable = compositionUnknownAt(set, fact.at);
        if (set && proof.unprovable) break;
        if (heldAt(fact.cardKind, fact.cardId, fact.at)) break;
        const current = (packet ?? set)?.items;
        if (!current) break;
        // A packet without the version in force at the move (a manual SVG has no evidence): the composition at the move
        // is unknown — never above what is proven, not checkable.
        const version = packet && packetVersionAt(packet, fact.at);
        const composition = packet ? version?.items ?? null : current;
        const firstProof = proof.confirmed.size === 0 && proof.completed !== true;
        confirm(proof, composition, fact.factId, current, fact.at, 'manual');
        // The first confirmation of the file by hand confirms its «весь заказ» marker too.
        if (packet && firstProof) {
          declare(snapshot, packet, proof, version?.sourceVersion ?? null, states.has(cardKey('packet', packet.packetId)), fact.at);
        }
        break;
      }
      case 'manual_move_deleted': {
        if (fact.cardKind === 'bath') break;
        const proof = proofOf(cardKey(fact.cardKind, fact.cardId));
        withdrawSource(proof, 'manual');
        // Nothing confirms the file any more: its «весь заказ» declaration and the doubts about it go too, the next
        // confirmation makes new ones.
        if (!proof.confirmed.size && proof.completed !== true) {
          proof.unprovable = false;
          proof.wholeOrder = proof.wholeOrderUnprovable = undefined;
        }
        break;
      }
      case 'production_return': {
        if (fact.cardKind === 'bath') break;
        // Only a return to «parsed» revokes the cut; completed_laminated → completed keeps it.
        if (fact.target === 'parsed') {
          const proof = proofOf(cardKey(fact.cardKind, fact.cardId));
          revokeAll(proof, snapshot.details);
          proof.completed = false;
        } else if (fact.cardKind === 'bazisCutSet') {
          // A set placed by a return alone: no move ever confirmed its cut.
          const proof = proofOf(cardKey(fact.cardKind, fact.cardId));
          if (!proof.confirmed.size) proof.unprovable = true;
        }
        break;
      }
      case 'bazis_detail_updated': {
        if (!fact.incompatible) break;
        const proof = proofOf(cardKey('bazisCutSet', fact.setId));
        if (proof.confirmed.has(fact.detailId)) revokeDetail(proof, fact.detailId, snapshot.details);
        break;
      }
      case 'bazis_composition_changed':
        break; // read by the moves (compositionUnknownAt) and by the departures below
      default: {
        const never: never = fact;
        throw new Error(`MDF_SHADOW_UNKNOWN_FACT ${(never as ShadowFact).kind}`);
      }
    }
  }

  // A packet first seen already confirmed, with no journal fact proving it (no audit of the version, a manual
  // move older than the journal), takes its current composition and is not checkable.
  const live = new Map(snapshot.manualMoves.map((m) => [cardKey(m.cardKind, m.cardId), m] as const));
  const forward = (key: ShadowCardKey) => {
    const move: ShadowManualMove | undefined = live.get(key);
    return !!move && !held.has(key) && (move.target === 'completed' || move.target === 'completed_laminated');
  };
  const firstSight = (key: ShadowCardKey, items: readonly ShadowCardItem[], source: ShadowStep['source']) => {
    const proof = cards.get(key)!;
    if (states.has(key) || proof.touched || proof.confirmed.size > 0) return null;
    for (const [detailId, qty] of asMap(items)) {
      const step: ShadowStep = { qty, factId: `first-sight:${key}`, at: snapshot.snapshotAt, source };
      proof.confirmed.set(detailId, { qty, factId: step.factId, at: step.at, steps: [step] });
    }
    proof.unprovable = true;
    return proof;
  };
  for (const p of snapshot.packets) {
    const key = cardKey('packet', p.packetId);
    const completed = p.completed && !p.returned;
    if (completed || forward(key)) {
      const proof = firstSight(key, p.items, completed ? 'auto' : 'manual');
      if (proof) {
        if (completed) proof.completed = true;
        declare(snapshot, p, proof, null, false, snapshot.snapshotAt);
      }
    }
  }
  for (const s of snapshot.bazisSets) {
    const key = cardKey('bazisCutSet', s.setId);
    const proof = cards.get(key)!;
    // Every move of a set is in the journal: one that is not there confirms nothing.
    if (forward(key) && !states.has(key) && !proof.confirmed.size) proof.unprovable = true;
    // A manual confirmation lasts while its move exists: a move removed without a `deleted` audit (seen on live data)
    // is a removal too. A Bazis set is confirmed only by a move.
    // A move updated during a hold is not a removal: the proof made before the hold stays.
    if (!forward(key) && !held.has(key) && (proof.confirmed.size || proof.unprovable)) revokeAll(proof, snapshot.details);
  }
  for (const p of snapshot.packets) {
    const key = cardKey('packet', p.packetId);
    const proof = cards.get(key)!;
    if (!forward(key) && !held.has(key) && (proof.confirmed.size || proof.wholeOrder || proof.unprovable || proof.wholeOrderUnprovable)) {
      if (p.completed && !p.returned) withdrawSource(proof, 'manual');
      else revokeAll(proof, snapshot.details);
    }
  }

  // The proof of a position that left its card is forgotten, so a later return of the position needs a new confirmation.
  // A departure in between (a packet version without it since the last run, a Bazis row removed after the confirmation)
  // counts even when the position is back now. Only the evidence before the departure is dropped; a confirmation after
  // the re-entry stays. On first sight the whole version history counts.
  for (const p of snapshot.packets) {
    const proof = cards.get(cardKey('packet', p.packetId))!;
    const since = states.get(cardKey('packet', p.packetId))?.sourceVersion ?? Number.NEGATIVE_INFINITY;
    for (const v of [...p.versions].sort((a, b) => a.sourceVersion - b.sourceVersion)) {
      if (v.sourceVersion <= since || v.sourceVersion >= p.sourceVersion) continue;
      for (const detailId of [...proof.confirmed.keys()]) if (!v.items.some((i) => i.detailId === detailId)) markDeparted(proof, detailId, v.at);
    }
  }
  for (const f of snapshot.facts) {
    if (f.kind !== 'bazis_composition_changed') continue;
    const proof = cards.get(cardKey('bazisCutSet', f.setId));
    if (!proof) continue;
    for (const detailId of f.removedDetailIds ?? []) {
      const c = proof.confirmed.get(detailId);
      if (c && c.steps.some((step) => Date.parse(step.at) <= Date.parse(f.at))) markDeparted(proof, detailId, f.at);
    }
  }
  // A card whose composition does not fully resolve (an owner order soft-deleted, an item unmatched) keeps its proofs:
  // an unavailable position has not left the card.
  for (const p of snapshot.packets) if (p.unresolvedCount === 0) forgetDeparted(cards.get(cardKey('packet', p.packetId))!, p.items);
  for (const s of snapshot.bazisSets) if (s.unresolvedCount === 0) forgetDeparted(cards.get(cardKey('bazisCutSet', s.setId))!, s.items);

  return { cards, baths: deriveBathProofs(snapshot, held, stored) };
}

function markDeparted(proof: ShadowCardProof, detailId: number, moment: string) {
  const c = proof.confirmed.get(detailId);
  const later = (c?.steps ?? []).filter((s) => Date.parse(s.at) > Date.parse(moment));
  const top = largest(later);
  if (!top) proof.confirmed.delete(detailId);
  else proof.confirmed.set(detailId, { qty: top.qty, factId: top.factId, at: top.at, steps: later });
}

function forgetDeparted(proof: ShadowCardProof, items: readonly ShadowCardItem[]) {
  const present = new Set(items.map((i) => i.detailId));
  for (const detailId of [...proof.confirmed.keys()]) if (!present.has(detailId)) proof.confirmed.delete(detailId);
}

/** Bath lamination.
 * - A direct assertion: a manual move to `baths_laminated` / `completed_baths` made while the bath was not held.
 * - The legacy stage rule: a bath ready on the legacy board, every open-order position at «Закатан» or later (at least
 *   one), not all packed, and no transition into «Закатан» was an order-status cascade. One piece of lamination is
 *   credited to one bath only: direct baths first, then those already recorded, then the oldest; a bath qualifies when
 *   every position's pieces are covered by the detail quantity left after the baths before it.
 * - Withdrawal (only this zeroes a recorded lamination): a move back to `baths` / `baths_ready`, or an open position
 *   below «Закатан». A move to `baths` also blocks automatic reservation. */
export function deriveBathProofs(snapshot: ShadowSnapshot, held: ReadonlySet<string> = new Set(),
  stored: readonly MdfProgressRow[] = []): Map<string, ShadowBathProof> {
  // By the stored rows, not by the board: a bath that left it (job archived, result superseded, card hidden) used its
  // pieces all the same.
  const recorded = new Map<string, Map<number, number>>();
  for (const r of stored) {
    if (r.kind === 'laminated') recorded.set(r.cardId, (recorded.get(r.cardId) ?? new Map<number, number>()).set(r.detailId, r.qty));
  }
  const onBoard = new Map(snapshot.baths.map((b) => [b.bathId, b]));
  const moves = new Map(snapshot.manualMoves.filter((m) => m.cardKind === 'bath' && !held.has(cardKey('bath', m.cardId)))
    .map((m) => [m.cardId, m.target]));
  const { laminated: lam, packed } = snapshot.thresholds;
  const isDirect = (bathId: string) => onBoard.has(bathId) && ['baths_laminated', 'completed_baths'].includes(moves.get(bathId) ?? '');
  const isMovedBack = (bathId: string) => ['baths', 'baths_ready'].includes(moves.get(bathId) ?? '');
  const openItems = (bath: ShadowBath) => bath.items.filter((i) => snapshot.details.get(i.detailId)?.orderOpen === true);
  const stagesOf = (bath: ShadowBath) => openItems(bath).map((i) => snapshot.details.get(i.detailId)!.stageRank);

  // A direct assertion takes precedence over a recorded stage credit of another bath: that credit is displaced
  // (withdrawn), never counted twice.
  const directPieces = new Map<number, number>();
  for (const b of snapshot.baths) {
    if (!isDirect(b.bathId)) continue;
    for (const i of b.items) directPieces.set(i.detailId, (directPieces.get(i.detailId) ?? 0) + i.quantity);
  }
  // Only a direct assertion competing for the piece displaces; a lower order quantity alone never withdraws recorded
  // work (historical excess stays).
  const isDisplaced = (bathId: string) => [...recorded.get(bathId) ?? []].some(([detailId, qty]) => {
    const direct = directPieces.get(detailId) ?? 0;
    return direct > 0 && direct + qty > (snapshot.details.get(detailId)?.quantity ?? 0);
  });
  // Off the board only a move back or a direct assertion of another bath withdraws: the stage rule needs a live
  // composition.
  const isWithdrawn = (bathId: string) => {
    if (isDirect(bathId)) return false;
    const bath = onBoard.get(bathId);
    const belowLaminated = lam !== null && !!bath && stagesOf(bath).some((rank) => rank === null || rank < lam);
    return isMovedBack(bathId) || belowLaminated || isDisplaced(bathId);
  };
  const withdrawn = new Set([...onBoard.keys(), ...recorded.keys()].filter(isWithdrawn));

  // Pieces of each detail credited to a bath, always equal to the rows this run leaves: a withdrawn lamination gives its
  // pieces back before the others are looked at, a recorded one keeps them, then direct baths, then the oldest.
  const credited = new Map<number, number>();
  const credit = (pieces: Iterable<[number, number]>, sign: 1 | -1) => {
    for (const [detailId, qty] of pieces) credited.set(detailId, (credited.get(detailId) ?? 0) + sign * qty);
  };
  const kept = (bathId: string) => (withdrawn.has(bathId) ? undefined : recorded.get(bathId)) ?? new Map<number, number>();
  for (const bathId of recorded.keys()) credit(kept(bathId), 1);
  const result = new Map<string, ShadowBathProof>();
  const order = [...snapshot.baths].sort((a, b) => Number(isDirect(b.bathId)) - Number(isDirect(a.bathId))
    || Number(kept(b.bathId).size > 0) - Number(kept(a.bathId).size > 0)
    || Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.bathId < b.bathId ? -1 : 1));
  for (const bath of order) {
    const { bathId } = bath;
    const items = openItems(bath);
    const stages = stagesOf(bath);
    const atLeast = (rank: number | null) => rank !== null && stages.length > 0 && stages.every((stage) => stage !== null && stage >= rank);
    const own = kept(bathId);
    // Every position gets a row, so the pieces of an issued co-owner have to be left too. An unknown detail gets none.
    const fits = [...asMap(bath.items)].every(([detailId, qty]) => (credited.get(detailId) ?? 0) - (own.get(detailId) ?? 0) + qty
      <= (snapshot.details.get(detailId)?.quantity ?? Infinity));
    const direct = isDirect(bathId);
    const byStage = !direct && !isMovedBack(bathId) && fits && bath.legacyReady !== false && atLeast(lam) && !atLeast(packed);
    const cascade = byStage && items.some((i) => snapshot.details.get(i.detailId)!.laminatedBy !== 'manual');
    if (direct || (byStage && !cascade)) {
      credit(own, -1);
      credit(asMap(bath.items), 1);
    }
    result.set(bathId, { laminated: direct || byStage, unprovable: cascade, withdrawn: withdrawn.has(bathId),
      autoReserveBlocked: moves.get(bathId) === 'baths' });
  }
  for (const bathId of recorded.keys()) {
    if (onBoard.has(bathId)) continue;
    result.set(bathId, { laminated: false, unprovable: false, withdrawn: withdrawn.has(bathId), autoReserveBlocked: false });
  }
  return result;
}
