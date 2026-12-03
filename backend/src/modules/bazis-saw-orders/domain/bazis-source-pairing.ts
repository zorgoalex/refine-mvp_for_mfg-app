/**
 * Which order a folder belongs to when the same order is seen from two computers (plan §4.9).
 *
 * An order made on an intake computer is copied, whole and under the same name, to the new-workshop computer.
 * ERP must show one order with two sources, never two orders. The copy is recognised only by its set of parts
 * (`partFingerprint`) being found in the history of the original — never by the folder name alone: two managers
 * can name folders alike, and one of the originals may arrive late.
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

export const PAIRING_WINDOW_DAYS = 60;

const active = (order: PairingOrder, role: SourceRole, exceptSourceId?: number): PairingSource[] =>
  order.sources.filter((source) => source.role === role && source.sourceId !== exceptSourceId);

/** An order whose only working source is a workshop copy: «копия, оригинал не опознан». */
export const isStandaloneCopy = (order: PairingOrder): boolean =>
  order.sources.length === 1 && order.sources[0]!.role === 'workshop_copy';

/**
 * The one predicate of a «copy — original» pair: the original has a working intake source and no working workshop
 * copy (other than this one), the copy's set of parts is in the original's history, the dates are within the window.
 */
export function validOriginals(
  copy: { fingerprint: string | null; day: number; sourceId?: number; ownOrderId?: number; includeOwnOrder?: boolean },
  orders: readonly PairingOrder[],
): PairingOrder[] {
  if (!copy.fingerprint) return [];
  return orders.filter((order) => {
    const own = order.orderId === copy.ownOrderId;
    if (own && !copy.includeOwnOrder) return false;
    return active(order, 'intake').length > 0
      && active(order, 'workshop_copy', copy.sourceId).length === 0
      && order.history.has(copy.fingerprint!)
      && (own || Math.abs(order.orderDay - copy.day) <= PAIRING_WINDOW_DAYS);
  });
}

/** Standalone copy orders for which `original` is a valid original. */
function validCopiesOf(original: PairingOrder, orders: readonly PairingOrder[]): PairingOrder[] {
  return orders.filter((order) => order.orderId !== original.orderId && isStandaloneCopy(order)
    && validOriginals({ fingerprint: order.sources[0]!.fingerprint, day: order.orderDay,
      sourceId: order.sources[0]!.sourceId, ownOrderId: order.orderId }, orders)
      .some((candidate) => candidate.orderId === original.orderId));
}

/**
 * Where the first revision of a new key goes: the id of the order to attach to, or null — a new order.
 * Attached only when the pair is unique from both sides.
 */
export function resolveNewSource(
  incoming: { role: SourceRole; fingerprint: string | null; day: number },
  orders: readonly PairingOrder[],
): number | null {
  if (!incoming.fingerprint) return null;
  if (incoming.role === 'workshop_copy') {
    const originals = validOriginals({ fingerprint: incoming.fingerprint, day: incoming.day }, orders);
    if (originals.length !== 1) return null;
    // Another copy already waits for the same original: neither is attached, a person decides.
    return validCopiesOf(originals[0]!, orders).length === 0 ? originals[0]!.orderId : null;
  }
  // The original arrives after its copy: the copy must be the only one with this set of parts, and no order
  // already known may also be its original.
  const copies = orders.filter((order) => isStandaloneCopy(order)
    && order.sources[0]!.fingerprint === incoming.fingerprint
    && Math.abs(order.orderDay - incoming.day) <= PAIRING_WINDOW_DAYS);
  if (copies.length !== 1) return null;
  const copy = copies[0]!;
  const others = validOriginals({ fingerprint: copy.sources[0]!.fingerprint, day: copy.orderDay,
    sourceId: copy.sources[0]!.sourceId, ownOrderId: copy.orderId }, orders);
  return others.length === 0 ? copy.orderId : null;
}

export interface PairingPlan {
  /** Standalone copies to move into their original (rule 4). */
  moves: Array<{ sourceId: number; fromOrderId: number; toOrderId: number }>;
  /** Automatic pairings whose uniqueness changed (rule 5). */
  states: Array<{ sourceId: number; orderId: number; state: 'confirmed' | 'ambiguous'; candidateOrderIds: number[] }>;
}

/**
 * Run after every accepted revision of a folder name: brings together a copy and an original that arrived in any
 * order, and re-checks every pairing ERP made itself — a second valid original turns it into «не подтверждено»
 * for a person to decide. Nothing is ever detached or moved away from an order automatically except a standalone
 * copy joining its only original.
 */
export function planPairing(orders: readonly PairingOrder[]): PairingPlan {
  const plan: PairingPlan = { moves: [], states: [] };
  const taken = new Set<number>();
  for (const copy of orders) {
    if (!isStandaloneCopy(copy) || copy.hasManualOnecDecision) continue;
    const source = copy.sources[0]!;
    const originals = validOriginals({ fingerprint: source.fingerprint, day: copy.orderDay, sourceId: source.sourceId,
      ownOrderId: copy.orderId }, orders);
    if (originals.length !== 1) continue;
    const original = originals[0]!;
    if (taken.has(original.orderId) || validCopiesOf(original, orders).length !== 1) continue;
    taken.add(original.orderId);
    plan.moves.push({ sourceId: source.sourceId, fromOrderId: copy.orderId, toOrderId: original.orderId });
  }
  for (const order of orders) {
    if (active(order, 'intake').length === 0) continue;
    for (const source of active(order, 'workshop_copy')) {
      if (source.pairingBasis !== 'auto') continue;
      const candidates = validOriginals({ fingerprint: source.fingerprint, day: order.orderDay,
        sourceId: source.sourceId, ownOrderId: order.orderId, includeOwnOrder: true }, orders);
      const state = candidates.length > 1 ? 'ambiguous' : 'confirmed';
      if (state !== source.pairingState) {
        plan.states.push({ sourceId: source.sourceId, orderId: order.orderId, state,
          candidateOrderIds: candidates.map((candidate) => candidate.orderId) });
      }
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
