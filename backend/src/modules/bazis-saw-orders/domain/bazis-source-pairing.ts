/**
 * Which order a folder belongs to. An order is its content, not the computer it came from: a folder of the same name
 * whose set of parts (`partFingerprint`) is found in the history of an order is that order, whichever computer sent
 * it, whether it is an original or a copy of the new workshop, however many computers hold it and however often
 * they are replaced. Never by the folder name alone: two managers can name folders alike with different parts.
 *
 * Everything here is pure: the caller loads every non-merged order of one folder name under the name lock, asks
 * these functions what to do and writes the answer in the same transaction.
 */
export type SourceRole = 'intake' | 'workshop_copy';

export interface PairingSource {
  sourceId: number;
  role: SourceRole;
  /** Set of parts of the source's current revision. */
  fingerprint: string | null;
  pairingBasis: 'auto' | 'manual' | null;
  pairingState: 'confirmed' | 'ambiguous' | null;
}

export interface PairingOrder {
  orderId: number;
  /** Day number (days since the epoch) of the order date. */
  orderDay: number;
  /** Working sources only: a source replaced by its successor is history. */
  sources: PairingSource[];
  /** Fingerprints of every revision of every source of the order. */
  history: ReadonlySet<string>;
  /** A manual 1C link or the mark «не заказ 1С»: such an order is never merged away automatically. */
  hasManualOnecDecision: boolean;
}

/** Two folders of one name and one set of parts further apart than this are two orders (a name used again). */
export const PAIRING_WINDOW_DAYS = 60;

const hasIntake = (order: PairingOrder): boolean => order.sources.some((source) => source.role === 'intake');

const currentPrints = (order: PairingOrder): string[] =>
  order.sources.flatMap((source) => (source.fingerprint ? [source.fingerprint] : []));

const withinWindow = (a: number, b: number): boolean => Math.abs(a - b) <= PAIRING_WINDOW_DAYS;

/**
 * An order that may be brought together with another by its parts: every working source has a set of parts now.
 * A source whose current revision has a part without a GUID (no set of parts) keeps its order apart, whatever its
 * earlier revisions were.
 */
const reliable = (order: PairingOrder): boolean =>
  order.sources.length > 0 && order.sources.every((source) => source.fingerprint !== null);

/** The same order: a current set of parts of one is in the history of the other, the dates within the window. */
export function sameOrder(a: PairingOrder, b: PairingOrder): boolean {
  if (!reliable(a) || !reliable(b) || !withinWindow(a.orderDay, b.orderDay)) return false;
  return currentPrints(a).some((print) => b.history.has(print)) || currentPrints(b).some((print) => a.history.has(print));
}

/**
 * The order that stays when several are one: the one with a person's 1C decision, else one with an original, else
 * the oldest. Null when two of them carry a person's 1C decision — they are never merged automatically.
 */
export function chooseKeeper(orders: readonly PairingOrder[]): PairingOrder | null {
  const manual = orders.filter((order) => order.hasManualOnecDecision);
  if (manual.length > 1) return null;
  if (manual.length === 1) return manual[0]!;
  return [...orders].sort((a, b) => Number(hasIntake(b)) - Number(hasIntake(a)) || a.orderId - b.orderId)[0] ?? null;
}

/** Where the first revision of a new key goes: the id of the order with the same content, or null — a new order. */
export function resolveNewSource(incoming: { fingerprint: string | null; day: number }, orders: readonly PairingOrder[]): number | null {
  if (!incoming.fingerprint) return null;
  const matches = orders.filter((order) => reliable(order) && withinWindow(order.orderDay, incoming.day)
    && order.history.has(incoming.fingerprint!));
  // Several matches are one order too: the source goes to the one that stays, the rest join it right after. Two
  // orders with a person's 1C decision each: neither is guessed, the folder makes its own order.
  return matches.length === 0 ? null : chooseKeeper(matches)?.orderId ?? null;
}

export interface PairingPlan {
  /** Orders to merge into the one that stays: all their sources go there. */
  merges: Array<{ fromOrderId: number; toOrderId: number }>;
  /** Automatic pairings left «не подтверждено» by the earlier rules: confirmed now. */
  states: Array<{ sourceId: number; orderId: number }>;
}

/**
 * Run after every accepted revision of a folder name and by the periodic pass: every group of orders of the same
 * content becomes one order. Orders are grouped transitively (A is B, B is C — one order). A group with two manual
 * 1C decisions is left as it is for a person.
 */
export function planPairing(orders: readonly PairingOrder[]): PairingPlan {
  const plan: PairingPlan = { merges: [], states: [] };
  const sorted = [...orders].sort((a, b) => a.orderId - b.orderId);
  const group = new Map<number, number>(sorted.map((order) => [order.orderId, order.orderId]));
  const root = (id: number): number => {
    let current = id;
    while (group.get(current) !== current) current = group.get(current)!;
    return current;
  };
  for (let i = 0; i < sorted.length; i += 1) {
    for (let j = i + 1; j < sorted.length; j += 1) {
      if (!sameOrder(sorted[i]!, sorted[j]!)) continue;
      const [a, b] = [root(sorted[i]!.orderId), root(sorted[j]!.orderId)];
      if (a !== b) group.set(Math.max(a, b), Math.min(a, b));
    }
  }
  const groups = new Map<number, PairingOrder[]>();
  for (const order of sorted) groups.set(root(order.orderId), [...(groups.get(root(order.orderId)) ?? []), order]);
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const keeper = chooseKeeper(members);
    if (!keeper) continue;
    for (const member of members) {
      if (member.orderId !== keeper.orderId) plan.merges.push({ fromOrderId: member.orderId, toOrderId: keeper.orderId });
    }
  }
  // The sources of a merged order are confirmed by the move itself; those already on the one that stays are not.
  const mergedAway = new Set(plan.merges.map((merge) => merge.fromOrderId));
  for (const order of sorted) {
    if (mergedAway.has(order.orderId)) continue;
    for (const source of order.sources) {
      if (source.pairingBasis === 'auto' && source.pairingState === 'ambiguous') plan.states.push({ sourceId: source.sourceId, orderId: order.orderId });
    }
  }
  return plan;
}

/** Which working source the order fields are read from: the intake one, else the oldest. */
export function choosePrimary(sources: ReadonlyArray<{ sourceId: number; role: SourceRole }>): number | null {
  if (sources.length === 0) return null;
  const sorted = [...sources].sort((a, b) => (a.role === b.role ? a.sourceId - b.sourceId : a.role === 'intake' ? -1 : 1));
  return sorted[0]!.sourceId;
}
