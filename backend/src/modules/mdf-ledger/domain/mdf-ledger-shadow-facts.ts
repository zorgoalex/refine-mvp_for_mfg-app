// Shadow reconstructor, step 1: facts → what each card has PROVEN (stage 3, plan rev 4: R3.1, R3.2, R3.4, R4.1–R4.4).
// Pure. A balance changes only by a fact (a new confirmation, a return, an incompatible edit, a removed manual move);
// the current composition alone never raises it (growth without confirmation changes demand only).
import type {
  ShadowCardItem, ShadowConfirmation, ShadowDetail, ShadowFact, ShadowManualMove, ShadowPacket, ShadowSnapshot, ShadowSourceState, ShadowStep,
} from './mdf-ledger-shadow-types';

export type ShadowCardKey = `${'packet' | 'bazisCutSet' | 'bath'}:${string}`;
export const cardKey = (kind: 'packet' | 'bazisCutSet' | 'bath', id: string): ShadowCardKey => `${kind}:${id}`;

export interface ShadowCardProof {
  /** Proven confirmed quantity per detail (absolute) with its steps. Missing detail = 0. */
  confirmed: Map<number, ShadowConfirmation>;
  /** Details whose earlier work was revoked by a fact in this run (balance generation +1, then the remaining steps). */
  revoked: Map<number, string>;
  /** The proven quantity could not be bound to a composition (R3.1): not comparable supply. */
  unprovable: boolean;
  /** Packet: completion and version last seen. */
  completed?: boolean;
  sourceVersion?: number;
  /** Packet: «весь заказ» declaration fixed at its confirmation, detail → declaring order and quantity (R3.4); not grown
   * by later edits, dropped for a detail that left the declaring order (codex r2-1). */
  wholeOrder?: Map<number, { orderId: number; qty: number }>;
  /** The marker's presence at the confirmation could not be verified (first sight, a later version): not checkable. */
  wholeOrderUnprovable?: boolean;
  /** Manual placement made while the card was held (R4.3): only the episode's temporary column. */
  heldManualColumn?: string;
  /** Positions that left the card and came back since the last run (codex r2-6): a new membership generation. */
  departed?: Set<number>;
  /** A confirmation fact of this run reached the card (even one proving nothing): no first-sight fallback. */
  touched?: boolean;
}

export interface ShadowBathProof {
  /** A provable lamination is asserted now (direct move, or the stage rule credited to this bath). */
  laminated: boolean;
  /** Lamination is asserted by a source the shadow cannot verify (cascade / unknown provenance, R4.5). */
  unprovable: boolean;
  /** A direct assertion of another bath took this bath's recorded stage credit (codex r3-6): its consumption is released,
   * not returned to a reservation (codex r4-1). */
  displaced?: boolean;
  /** The lamination was explicitly withdrawn (moved back to `baths`/`baths_ready`, a position went below «Закатан»):
   * only this zeroes a recorded laminated balance; packing or closing the order never does (agy r1-1). */
  withdrawn: boolean;
  autoReserveBlocked: boolean;
}

/** Was the card held (a live position in an open round) at a moment (R4.3). */
export type HeldAt = (cardKind: 'packet' | 'bazisCutSet' | 'bath', cardId: string, at: string) => boolean;

const asMap = (items: readonly ShadowCardItem[]) => {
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

function fromState(state: ShadowSourceState | undefined): ShadowCardProof {
  const confirmed = new Map<number, ShadowConfirmation>();
  for (const [detail, value] of Object.entries(state?.confirmed ?? {})) {
    confirmed.set(Number(detail), { ...value, steps: value.steps?.length ? [...value.steps]
      : [{ qty: value.qty, factId: value.factId, at: value.at, source: 'auto' }] });
  }
  return { confirmed, revoked: new Map(), unprovable: state?.unprovable ?? false, completed: state?.completed,
    sourceVersion: state?.sourceVersion,
    wholeOrder: state?.wholeOrder ? new Map(Object.entries(state.wholeOrder).map(([d, v]) => [Number(d), v])) : undefined,
    wholeOrderUnprovable: state?.wholeOrderUnprovable };
}

const largest = (steps: readonly ShadowStep[]) => steps.reduce<ShadowStep | null>((m, s) => (!m || s.qty > m.qty ? s : m), null);

/** A confirmation asserts the given composition as the absolute confirmed quantity (never below what is proven: a second
 * proof of the same work adds nothing, matrix §6.5). `at` decides the round of the increment (a 👍: its registration). */
function confirm(proof: ShadowCardProof, items: readonly ShadowCardItem[] | null, factId: string, fallback: readonly ShadowCardItem[],
  at: string, source: ShadowStep['source']) {
  proof.touched = true;
  if (!items) {
    // Composition at the confirmation moment unknown: nothing grows above the proven quantity; first-ever proof of the
    // card uses the current composition but is marked unprovable (R3.1).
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
      // departure drops only the steps before it, so a confirmation after a re-entry survives (codex r1-11, r4-4).
      if (!prior.steps.some((s) => s.factId === factId)) prior.steps.push({ qty, factId, at, source });
      continue;
    }
    proof.confirmed.set(detailId, { qty, factId, at, steps: [...(prior?.steps ?? []), { qty, factId, at, source }] });
  }
}

/** The increments of a confirmation that went to a round closed normally (they survive a revocation, core
 * `applyRevocation`), as steps that re-seed exactly those rows (codex r2-3). */
function closedRoundSteps(c: ShadowConfirmation, detail: ShadowDetail | undefined): ShadowStep[] {
  const kept: ShadowStep[] = [];
  let seen = 0, pinned = 0;
  for (const step of c.steps) {
    const delta = Math.max(0, step.qty - seen);
    seen = Math.max(seen, step.qty);
    const round = roundOf(detail, step.at);
    if (delta > 0 && round && round.closedAt !== null && round.closeReason !== 'false_positive') {
      pinned += delta;
      kept.push({ qty: pinned, factId: step.factId, at: step.at, source: step.source });
    }
  }
  return kept;
}
function roundOf(detail: ShadowDetail | undefined, at: string) {
  const moment = Date.parse(at);
  return detail?.rounds.find((r) => Date.parse(r.addedAt) <= moment && (r.closedAt === null || Date.parse(r.closedAt) > moment)) ?? null;
}

/** Revokes the work of one position; only the increments of normally closed rounds survive (core rule). */
function revokeDetail(proof: ShadowCardProof, detailId: number, factId: string, details?: ReadonlyMap<number, ShadowDetail>) {
  const c = proof.confirmed.get(detailId);
  proof.revoked.set(detailId, factId);
  // A revoked position is no longer declared either (codex r3-3).
  proof.wholeOrder?.delete(detailId);
  const kept = c && details ? closedRoundSteps(c, details.get(detailId)) : [];
  if (kept.length) proof.confirmed.set(detailId, { qty: kept[kept.length - 1]!.qty, factId: kept[kept.length - 1]!.factId,
    at: kept[kept.length - 1]!.at, steps: kept });
  else proof.confirmed.delete(detailId);
}

function revokeAll(proof: ShadowCardProof, factId: string, details?: ReadonlyMap<number, ShadowDetail>) {
  for (const detailId of [...proof.confirmed.keys()]) revokeDetail(proof, detailId, factId, details);
  proof.unprovable = false;
  proof.wholeOrder = undefined;
  proof.wholeOrderUnprovable = undefined;
}

/** Withdraws one source (a removed manual move): what only it proved is revoked; the rest re-seeds from its steps. */
function withdrawSource(proof: ShadowCardProof, source: ShadowStep['source'], factId: string) {
  for (const [detailId, c] of [...proof.confirmed]) {
    const steps = c.steps.filter((s) => s.source !== source);
    const top = largest(steps);
    // Still covered by another source: the steps (and so the round split of the increments) stay as they are; the
    // withdrawn source's steps are now corroborated by the remaining one (codex r3-8).
    if (top && top.qty >= c.qty) { c.steps = c.steps.map((st) => (st.source === source ? { ...st, source: top.source } : st)); continue; }
    proof.revoked.set(detailId, factId);
    if (!top) proof.confirmed.delete(detailId);
    else proof.confirmed.set(detailId, { qty: top.qty, factId: top.factId, at: top.at, steps });
  }
}

export interface ShadowProofs {
  cards: Map<ShadowCardKey, ShadowCardProof>;
  baths: Map<string, ShadowBathProof>;
}

/** Live manual moves that were made while their card was held (R4.3): only the episode's placement, never a proof,
 * a manual column, an auto-reserve block or a lamination — also after the round closes. */
export function heldMoves(snapshot: ShadowSnapshot, heldAt: HeldAt): Set<string> {
  return new Set(snapshot.manualMoves.filter((m) => heldAt(m.cardKind, m.cardId, m.at)).map((m) => cardKey(m.cardKind, m.cardId)));
}

/** «Весь заказ» declaration at a confirmation (R3.4): the named orders' live MDF positions outside an open round, at
 * their quantity now; bound only when the confirmed version is the current one (the marker is known for it). */
function declare(snapshot: ShadowSnapshot, packet: ShadowPacket, proof: ShadowCardProof, confirmedVersion: number | null,
  observedBefore: boolean) {
  if (packet.rework || !packet.wholeOrderIds.length) return;
  if (confirmedVersion === null || confirmedVersion !== packet.sourceVersion) { proof.wholeOrderUnprovable = true; return; }
  if (proof.wholeOrder) return; // fixed at the first confirmation of the generation
  // A packet the reconstructor had not observed before: the order's composition at the confirmation is unknown (R3.4,
  // codex r2-10) — declared from the present, not checkable.
  if (!observedBefore) proof.wholeOrderUnprovable = true;
  const declared = new Map<number, { orderId: number; qty: number }>();
  for (const d of snapshot.details.values()) {
    if (packet.wholeOrderIds.includes(d.orderId) && d.mdf && d.orderOpen && !d.rounds.some((r) => r.closedAt === null)) {
      declared.set(d.detailId, { orderId: d.orderId, qty: d.quantity });
    }
  }
  proof.wholeOrder = declared;
}

/** Applies the facts of the snapshot to the remembered proofs. `states` — the previous run's source state per card. */
export function deriveShadowProofs(snapshot: ShadowSnapshot, states: ReadonlyMap<ShadowCardKey | string, ShadowSourceState>,
  heldAt: HeldAt, recordedLamination: ReadonlyMap<string, ReadonlyMap<number, number>> = new Map()): ShadowProofs {
  const cards = new Map<ShadowCardKey, ShadowCardProof>();
  const packets = new Map(snapshot.packets.map((p) => [p.packetId, p]));
  const sets = new Map(snapshot.bazisSets.map((s) => [s.setId, s]));
  const proofOf = (key: ShadowCardKey) => {
    let proof = cards.get(key);
    if (!proof) { proof = fromState(states.get(key)); cards.set(key, proof); }
    return proof;
  };
  for (const p of snapshot.packets) proofOf(cardKey('packet', p.packetId));
  for (const s of snapshot.bazisSets) proofOf(cardKey('bazisCutSet', s.setId));
  const held = heldMoves(snapshot, heldAt);

  // R4.2: a detail whose compatibility fingerprint changed since its confirmation loses that work on every card.
  const fingerprintAtConfirmation = new Map<number, string>();
  for (const [key, state] of states) if (key.startsWith('detail:') && state.fingerprint) fingerprintAtConfirmation.set(Number(key.slice(7)), state.fingerprint);
  // Applied BEFORE this run's facts (codex r2-7): stored work of a changed detail is revoked, a fresh confirmation in
  // this run's facts is of the detail as it is now and proves it again.
  for (const proof of cards.values()) {
    // Declared positions too: an incompatible edit ends the declaration (codex r3-3).
    for (const detailId of new Set([...proof.confirmed.keys(), ...(proof.wholeOrder?.keys() ?? [])])) {
      const liveDetail = snapshot.details.get(detailId);
      const recorded = fingerprintAtConfirmation.get(detailId);
      if (liveDetail && recorded !== undefined && recorded !== liveDetail.fingerprint) {
        revokeDetail(proof, detailId, `fingerprint:${detailId}:${liveDetail.fingerprint}`, snapshot.details);
      }
    }
  }

  const facts = [...snapshot.facts].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.factId < b.factId ? -1 : 1));
  // Ingests of one packet are taken in source_version order (R4.1, codex r3-12): their audit time is the transaction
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
        // The round of the increment is the round at the signal's registration (codex r1-9).
        confirm(proof, version?.items ?? null, fact.factId, packet.items, fact.registeredAt, 'auto');
        proof.completed = true;
        declare(snapshot, packet, proof, version?.sourceVersion ?? null, states.has(cardKey('packet', packet.packetId)));
        break;
      }
      case 'ingest': {
        const packet = packets.get(fact.packetId);
        if (!packet) break;
        const proof = proofOf(cardKey('packet', packet.packetId));
        // Only a transition not-completed → completed is a confirmation; a retained completion is not (R4.1).
        if (fact.completed && proof.completed !== true) {
          const version = packet.versions.find((v) => v.sourceVersion === fact.sourceVersion);
          confirm(proof, version?.items ?? null, fact.factId, packet.items, fact.at, 'auto');
          declare(snapshot, packet, proof, version ? fact.sourceVersion : null, states.has(cardKey('packet', packet.packetId)));
        }
        proof.completed = fact.completed;
        proof.sourceVersion = fact.sourceVersion;
        break;
      }
      case 'manual_move': {
        if (fact.cardKind === 'bath') break; // bath lamination is read from the current state (deriveBathProofs)
        const proof = proofOf(cardKey(fact.cardKind, fact.cardId));
        if (fact.target !== 'completed' && fact.target !== 'completed_laminated') break;
        if (heldAt(fact.cardKind, fact.cardId, fact.at)) { proof.heldManualColumn = fact.target; break; }
        const current = fact.cardKind === 'packet' ? packets.get(fact.cardId)?.items : sets.get(fact.cardId)?.items;
        if (!current) break;
        // A packet without the version in force at the move (a manual SVG has no evidence): the composition at the move
        // is unknown — never above what is proven, not checkable (codex r3-11).
        const composition = fact.cardKind === 'packet' ? packetCompositionAt(packets.get(fact.cardId)!, fact.at) : current;
        // A Bazis set edited after the move in this window: the composition at the move is not provable (R3.1).
        const editedLater = fact.cardKind === 'bazisCutSet' && snapshot.facts.some((f) =>
          (f.kind === 'bazis_detail_updated' || f.kind === 'bazis_composition_changed') && f.setId === fact.cardId
          && Date.parse(f.at) > Date.parse(fact.at));
        confirm(proof, editedLater ? null : composition, fact.factId, current, fact.at, 'manual');
        if (editedLater) proof.unprovable = true;
        break;
      }
      case 'manual_move_deleted': {
        if (fact.cardKind === 'bath') break;
        withdrawSource(proofOf(cardKey(fact.cardKind, fact.cardId)), 'manual', fact.factId);
        break;
      }
      case 'production_return': {
        if (fact.cardKind === 'bath') break;
        // R4.4: only a return to «parsed» revokes the cut; completed_laminated → completed keeps it.
        if (fact.target === 'parsed') {
          const proof = proofOf(cardKey(fact.cardKind, fact.cardId));
          revokeAll(proof, fact.factId, snapshot.details);
          proof.completed = false;
        }
        break;
      }
      case 'bazis_detail_updated': {
        if (!fact.incompatible) break;
        const proof = proofOf(cardKey('bazisCutSet', fact.setId));
        if (proof.confirmed.has(fact.detailId)) revokeDetail(proof, fact.detailId, fact.factId, snapshot.details);
        break;
      }
      case 'bazis_composition_changed':
        break; // only marks a manual move before it as unprovable (above)
      default: {
        const never: never = fact;
        throw new Error(`MDF_SHADOW_UNKNOWN_FACT ${(never as ShadowFact).kind}`);
      }
    }
  }

  // R3.1 / R4.1: a card first seen already confirmed, with no journal fact proving it (no audit of the version, a manual
  // move older than the journal), takes its current composition and is not checkable.
  const live = new Map(snapshot.manualMoves.map((m) => [cardKey(m.cardKind, m.cardId), m] as const));
  const forward = (key: ShadowCardKey) => {
    const move: ShadowManualMove | undefined = live.get(key);
    return !!move && !held.has(key) && (move.target === 'completed' || move.target === 'completed_laminated');
  };
  const firstSight = (key: ShadowCardKey, items: readonly ShadowCardItem[], source: ShadowStep['source']) => {
    const proof = cards.get(key)!;
    if (states.has(key) || proof.touched || proof.confirmed.size > 0 || proof.revoked.size > 0) return null;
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
      if (proof && completed) { proof.completed = true; declare(snapshot, p, proof, null, false); }
    }
  }
  for (const s of snapshot.bazisSets) {
    const key = cardKey('bazisCutSet', s.setId);
    if (forward(key)) firstSight(key, s.items, 'manual');
  }

  for (const s of snapshot.bazisSets) {
    const key = cardKey('bazisCutSet', s.setId);
    const proof = cards.get(key)!;
    // A manual confirmation lasts while its move exists: a move removed without a `deleted` audit (seen on live data)
    // is a removal too. A Bazis set is confirmed only by a move.
    // A move updated during a hold is not a removal: the proof made before the hold stays (codex r2-11).
    if (!forward(key) && !held.has(key) && proof.confirmed.size) revokeAll(proof, `move-gone:${key}`, snapshot.details);
    // R3.2: a row switched off («не кроить») keeps its position, its work is revoked.
    for (const detailId of s.disabledDetailIds ?? []) {
      if (proof.confirmed.has(detailId)) revokeDetail(proof, detailId, `cut-disabled:${s.setId}:${detailId}`, snapshot.details);
    }
  }
  for (const p of snapshot.packets) {
    const key = cardKey('packet', p.packetId);
    const proof = cards.get(key)!;
    if (!forward(key) && !held.has(key) && proof.confirmed.size) {
      if (p.completed && !p.returned) withdrawSource(proof, 'manual', `move-gone:${key}`);
      else revokeAll(proof, `move-gone:${key}`, snapshot.details);
    }
  }

  // A position that left its card closes its membership generation; its proof is forgotten, so a later return of the
  // position needs a new confirmation (codex r1-4). A departure in between (a packet version without it since the last
  // run, a Bazis row removed after the confirmation) counts even when the position is back now (codex r2-6).
  // Only the evidence before the departure is dropped; a confirmation after the re-entry stays (codex r3-1). On first
  // sight the whole version history counts (codex r3-2).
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
  // A packet whose composition does not fully resolve (an owner order soft-deleted, an item unmatched) keeps its proofs:
  // an unavailable position has not left the card (writers matrix §7.1, codex r5-5).
  for (const p of snapshot.packets) if (p.unresolvedCount === 0) forgetDeparted(cards.get(cardKey('packet', p.packetId))!, p.items);
  // A declared detail that left the declaring order (or the order) leaves the declaration for good: a transfer back
  // never restores it without a new confirmation (codex r3-4).
  for (const p of snapshot.packets) {
    const proof = cards.get(cardKey('packet', p.packetId))!;
    for (const [detailId, v] of [...(proof.wholeOrder ?? [])]) {
      const live = snapshot.details.get(detailId);
      if (live && live.orderId !== v.orderId) proof.wholeOrder!.delete(detailId); // a closed order's details are not read
    }
  }
  for (const s of snapshot.bazisSets) forgetDeparted(cards.get(cardKey('bazisCutSet', s.setId))!, [...s.items,
    ...(s.disabledDetailIds ?? []).map((detailId) => ({ detailId, quantity: 0 }))]);

  return { cards, baths: deriveBathProofs(snapshot, held, recordedLamination) };
}

function markDeparted(proof: ShadowCardProof, detailId: number, moment: string) {
  const c = proof.confirmed.get(detailId);
  (proof.departed ??= new Set()).add(detailId);
  const later = (c?.steps ?? []).filter((s) => Date.parse(s.at) > Date.parse(moment));
  const top = largest(later);
  if (!top) proof.confirmed.delete(detailId);
  else proof.confirmed.set(detailId, { qty: top.qty, factId: top.factId, at: top.at, steps: later });
}

function forgetDeparted(proof: ShadowCardProof, items: readonly ShadowCardItem[]) {
  const present = new Set(items.map((i) => i.detailId));
  for (const detailId of [...proof.confirmed.keys()]) if (!present.has(detailId)) proof.confirmed.delete(detailId);
}

/** Bath lamination (R2.3, R4.4, R4.5).
 * - A direct assertion: a manual move to `baths_laminated` / `completed_baths` made while the bath was not held.
 * - The legacy stage rule: a bath ready on the legacy board, every open-order position at «Закатан» or later (at least
 *   one), not all packed, and no transition into «Закатан» was an order-status cascade. One piece of lamination is
 *   credited to one bath only (codex r1-6): direct baths first, then the oldest; a bath qualifies when every position's
 *   pieces are covered by the detail quantity left after the baths before it.
 * - Withdrawal (only this zeroes a recorded lamination): a move back to `baths` / `baths_ready`, or an open position
 *   below «Закатан». A move to `baths` also blocks automatic reservation (A.13). */
export function deriveBathProofs(snapshot: ShadowSnapshot, held: ReadonlySet<string> = new Set(),
  recorded: ReadonlyMap<string, ReadonlyMap<number, number>> = new Map()): Map<string, ShadowBathProof> {
  const result = new Map<string, ShadowBathProof>();
  const moves = new Map(snapshot.manualMoves.filter((m) => m.cardKind === 'bath' && !held.has(cardKey('bath', m.cardId)))
    .map((m) => [m.cardId, m.target]));
  const { laminated: lam, packed } = snapshot.thresholds;
  const isDirect = (bathId: string) => ['baths_laminated', 'completed_baths'].includes(moves.get(bathId) ?? '');
  // Pieces of each detail already credited to a bath: a lamination already recorded keeps its pieces across runs (codex
  // r2-8), then direct baths, then the oldest.
  const credited = new Map<number, number>();
  // A direct assertion takes precedence over a recorded stage credit of another bath: that credit is displaced
  // (withdrawn, its consumption returns), never counted twice (codex r3-6).
  const directPieces = new Map<number, number>();
  for (const b of snapshot.baths) {
    if (!isDirect(b.bathId)) continue;
    for (const i of b.items) directPieces.set(i.detailId, (directPieces.get(i.detailId) ?? 0) + i.quantity);
  }
  const displaced = new Set<string>();
  for (const [bathId, perDetail] of recorded) {
    if (isDirect(bathId)) continue;
    for (const [detailId, qty] of perDetail) {
      // Only a direct assertion competing for the piece displaces; a lower order quantity alone never withdraws recorded
      // work (historical excess stays, writers matrix §6.3, codex r4-3).
      const direct = directPieces.get(detailId) ?? 0;
      if (direct > 0 && direct + qty > (snapshot.details.get(detailId)?.quantity ?? 0)) displaced.add(bathId);
    }
  }
  for (const [bathId, perDetail] of recorded) {
    if (displaced.has(bathId)) continue;
    for (const [detailId, qty] of perDetail) credited.set(detailId, (credited.get(detailId) ?? 0) + qty);
  }
  const order = [...snapshot.baths].sort((a, b) => Number(isDirect(b.bathId)) - Number(isDirect(a.bathId))
    || Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.bathId < b.bathId ? -1 : 1));
  for (const bath of order) {
    const move = moves.get(bath.bathId);
    const items = bath.items.filter((i) => snapshot.details.get(i.detailId)?.orderOpen === true);
    const details = items.map((i) => snapshot.details.get(i.detailId)!);
    const atLeast = (rank: number | null) => rank !== null && details.length > 0 && details.every((d) => d.stageRank !== null && d.stageRank >= rank);
    const direct = isDirect(bath.bathId);
    const own = displaced.has(bath.bathId) ? undefined : recorded.get(bath.bathId);
    const fits = items.every((i) => (credited.get(i.detailId) ?? 0) - (own?.get(i.detailId) ?? 0) + i.quantity
      <= (snapshot.details.get(i.detailId)?.quantity ?? 0));
    const movedBack = move === 'baths' || move === 'baths_ready';
    const byStage = !direct && !movedBack && fits && bath.legacyReady !== false && atLeast(lam) && !atLeast(packed);
    const cascade = byStage && details.some((d) => d.laminatedBy !== 'manual');
    if ((direct || (byStage && !cascade)) && !own) for (const i of items) credited.set(i.detailId, (credited.get(i.detailId) ?? 0) + i.quantity);
    const belowLaminated = lam !== null && details.some((d) => d.stageRank === null || d.stageRank < lam);
    result.set(bath.bathId, {
      laminated: direct || byStage,
      unprovable: !direct && cascade,
      withdrawn: movedBack || (!direct && belowLaminated) || displaced.has(bath.bathId),
      ...(displaced.has(bath.bathId) ? { displaced: true } : {}),
      autoReserveBlocked: move === 'baths',
    });
  }
  return result;
}
