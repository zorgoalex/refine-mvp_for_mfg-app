import type { MdfDetailTotals, MdfReservation } from './mdf-ledger-types';

export interface MdfPlannerBath {
  bathId: number;
  createdAt: string;
  /** Composition fully loaded (every placement resolved to a live detail). */
  complete: boolean;
  /** Held by a rework round: what it holds is untouchable. */
  frozen: boolean;
  noRefill: boolean;
  laminated: boolean;
  /** `open` = the owner order still needs the pieces; a closed one carries no demand. */
  items: ReadonlyArray<{ detailId: number; quantity: number; open: boolean }>;
}

export interface MdfBathPlan { ready: boolean; cut: number; required: number }

export interface MdfReservationPlan {
  /** The final state, sorted by bath and detail; the writer compares it with the stored rows. */
  reservations: MdfReservation[];
  baths: Map<number, MdfBathPlan>;
  /** Pieces that frozen baths hold above the supply. */
  short: Array<{ detailId: number; missing: number }>;
}

/** Which bath holds which sawn pieces. A bath holds its whole set or nothing, the oldest bath is served first, and one
 * piece never serves two baths. */
export function planMdfReservations(input: {
  totals: ReadonlyMap<number, MdfDetailTotals>;
  reservations: readonly MdfReservation[];
  baths: readonly MdfPlannerBath[];
}): MdfReservationPlan {
  const byBath = new Map<number, Map<number, number>>();
  const byDetail = new Map<number, Set<number>>();
  const held = new Map<number, number>();
  const heldBy = (bathId: number, detailId: number) => byBath.get(bathId)?.get(detailId) ?? 0;
  const hold = (bathId: number, detailId: number, qty: number) => {
    held.set(detailId, (held.get(detailId) ?? 0) - heldBy(bathId, detailId) + qty);
    if (!byBath.has(bathId)) byBath.set(bathId, new Map());
    if (!byDetail.has(detailId)) byDetail.set(detailId, new Set());
    if (qty > 0) {
      byBath.get(bathId)!.set(detailId, qty);
      byDetail.get(detailId)!.add(bathId);
    } else {
      byBath.get(bathId)!.delete(detailId);
      byDetail.get(detailId)!.delete(bathId);
    }
  };
  const release = (bathId: number) => { for (const detailId of [...byBath.get(bathId)!.keys()]) hold(bathId, detailId, 0); };
  const holdsAny = (bathId: number) => (byBath.get(bathId)?.size ?? 0) > 0;
  for (const r of input.reservations) hold(r.bathId, r.detailId, r.qty);

  const supply = (detailId: number) => {
    const total = input.totals.get(detailId);
    return total ? Math.max(0, total.cut - total.laminated) : 0;
  };
  const free = (detailId: number) => supply(detailId) - (held.get(detailId) ?? 0);

  const baths = input.baths.map((bath) => {
    const need = new Map<number, number>();
    for (const i of bath.items) if (i.open) need.set(i.detailId, (need.get(i.detailId) ?? 0) + i.quantity);
    return { ...bath, need };
  }).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.bathId - b.bathId);
  const live = new Map(baths.map((bath, age) => [bath.bathId, { bath, age }]));
  // Without a full composition the need is unknown: such a bath takes nothing and keeps what it holds while the supply
  // allows it.
  const movable = (bath: MdfPlannerBath) => !bath.frozen && bath.complete;

  // 0. Baths that no longer take sawn pieces.
  for (const bathId of byBath.keys()) {
    const bath = live.get(bathId)?.bath;
    if (!bath || bath.laminated || bath.noRefill) release(bathId);
  }

  // 1. A changed need: a smaller one gives pieces back; a set that is no longer whole competes again in step 3.
  for (const bath of baths) {
    if (!movable(bath) || !holdsAny(bath.bathId)) continue;
    for (const [detailId, qty] of [...byBath.get(bath.bathId)!]) hold(bath.bathId, detailId, Math.min(qty, bath.need.get(detailId) ?? 0));
    if ([...bath.need].some(([detailId, qty]) => heldBy(bath.bathId, detailId) < qty)) release(bath.bathId);
  }

  // 2. The supply fell below what is held: the youngest baths give their sets back.
  const short: MdfReservationPlan['short'] = [];
  for (const detailId of [...held.keys()].sort((a, b) => a - b)) {
    if (free(detailId) >= 0) continue;
    const holders = [...byDetail.get(detailId)!].map((bathId) => live.get(bathId)!)
      .filter(({ bath }) => !bath.frozen).sort((a, b) => b.age - a.age);
    for (const { bath } of holders) {
      if (free(detailId) >= 0) break;
      release(bath.bathId);
    }
    if (free(detailId) < 0) short.push({ detailId, missing: -free(detailId) });
  }

  // 3. Free pieces go to the oldest baths whose whole set is there.
  for (const bath of baths) {
    if (!movable(bath) || bath.noRefill || bath.laminated || holdsAny(bath.bathId)) continue;
    if ([...bath.need].every(([detailId, qty]) => qty <= free(detailId))) {
      for (const [detailId, qty] of bath.need) hold(bath.bathId, detailId, qty);
    }
  }

  const plans = new Map<number, MdfBathPlan>();
  for (const { bathId, complete, need } of baths) {
    if (!complete) { plans.set(bathId, { ready: false, cut: 0, required: 0 }); continue; }
    let cut = 0, required = 0, ready = need.size > 0;
    for (const [detailId, qty] of need) {
      const own = heldBy(bathId, detailId);
      required += qty;
      cut += Math.min(qty, own + Math.max(0, free(detailId)));
      if (own < qty) ready = false;
    }
    plans.set(bathId, { ready, cut, required });
  }
  const reservations = [...byBath].flatMap(([bathId, details]) => [...details].map(([detailId, qty]) => ({ bathId, detailId, qty })))
    .sort((a, b) => a.bathId - b.bathId || a.detailId - b.detailId);
  return { reservations, baths: plans, short };
}
