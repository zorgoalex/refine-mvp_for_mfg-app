/**
 * Which order a folder belongs to. An order is its content, not the computer it came from: a folder of the same name
 * whose set of parts (`partFingerprint`) is found in the history of an order is that order, whichever computer sent
 * it, whether it is an original or a copy of the new workshop, however many computers hold it and however often
 * they are replaced.
 *
 * A folder name that starts with the order number (`21423-Ясень-темный`, `188-МДФ`, `1742`) is the order itself:
 * folders of that name within the date window are one order even when their parts differ — an order changed and
 * saved again as a new folder, on another computer or in another catalog (user, 17.12.2026). The order shows the
 * freshest version of the original (see `choosePrimary`). A name without a number (`Новый-раскрой`) is used for
 * different orders, so such folders are one order only by their set of parts.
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

/** A folder name that starts with an order number: folders of this name are one order by the name itself. */
export const isNumberedFolderName = (folderName: string): boolean => /^\s*\d/.test(folderName);

/** How the orders of one folder name are brought together: by the name itself, or only by their set of parts. */
export interface PairingRules { byName: boolean }

export const pairingRulesFor = (folderName: string): PairingRules => ({ byName: isNumberedFolderName(folderName) });

const CONTENT_ONLY: PairingRules = { byName: false };

/**
 * An order that may be brought together with another by its parts: every working source has a set of parts now.
 * A source whose current revision has a part without a GUID (no set of parts) keeps its order apart, whatever its
 * earlier revisions were.
 */
const reliable = (order: PairingOrder): boolean =>
  order.sources.length > 0 && order.sources.every((source) => source.fingerprint !== null);

/**
 * The same order: the dates within the window and — for a numbered folder name — nothing more; otherwise a current
 * set of parts of one is in the history of the other.
 */
export function sameOrder(a: PairingOrder, b: PairingOrder, rules: PairingRules = CONTENT_ONLY): boolean {
  if (!withinWindow(a.orderDay, b.orderDay) || a.sources.length === 0 || b.sources.length === 0) return false;
  if (rules.byName) return true;
  if (!reliable(a) || !reliable(b)) return false;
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
export function resolveNewSource(
  incoming: { fingerprint: string | null; day: number }, orders: readonly PairingOrder[], rules: PairingRules = CONTENT_ONLY,
): number | null {
  const byContent = (): PairingOrder[] => (incoming.fingerprint
    ? orders.filter((order) => reliable(order) && withinWindow(order.orderDay, incoming.day) && order.history.has(incoming.fingerprint!))
    : []);
  // Several matches are one order too: the source goes to the one that stays, the rest join it right after. Two
  // orders with a person's 1C decision each: neither is guessed by the name — the folder goes to the one its set of
  // parts points to, else makes its own order.
  if (rules.byName) {
    const matches = orders.filter((order) => order.sources.length > 0 && withinWindow(order.orderDay, incoming.day));
    const keeper = matches.length === 0 ? null : chooseKeeper(matches);
    if (keeper || matches.length === 0) return keeper?.orderId ?? null;
  }
  const matches = byContent();
  return matches.length === 0 ? null : chooseKeeper(matches)?.orderId ?? null;
}

/** Groups of orders that are one order by `rules`, transitively (A is B, B is C — one group), each sorted by id. */
function components(orders: readonly PairingOrder[], rules: PairingRules): PairingOrder[][] {
  const sorted = [...orders].sort((a, b) => a.orderId - b.orderId);
  const group = new Map<number, number>(sorted.map((order) => [order.orderId, order.orderId]));
  const root = (id: number): number => {
    let current = id;
    while (group.get(current) !== current) current = group.get(current)!;
    return current;
  };
  for (let i = 0; i < sorted.length; i += 1) {
    for (let j = i + 1; j < sorted.length; j += 1) {
      if (!sameOrder(sorted[i]!, sorted[j]!, rules)) continue;
      const [a, b] = [root(sorted[i]!.orderId), root(sorted[j]!.orderId)];
      if (a !== b) group.set(Math.max(a, b), Math.min(a, b));
    }
  }
  const groups = new Map<number, PairingOrder[]>();
  for (const order of sorted) groups.set(root(order.orderId), [...(groups.get(root(order.orderId)) ?? []), order]);
  return [...groups.values()];
}

export interface PairingPlan {
  /**
   * Orders to merge into the one that stays: all their sources go there. `basis` — `fingerprint` when the order is
   * the one that stays by its set of parts, `name` when only by the numbered folder name.
   */
  merges: Array<{ fromOrderId: number; toOrderId: number; basis: 'fingerprint' | 'name' }>;
  /** Automatic pairings left «не подтверждено» by the earlier rules: confirmed now. */
  states: Array<{ sourceId: number; orderId: number }>;
}

/**
 * Run after every accepted revision of a folder name and by the periodic pass: every group of orders that are one
 * order (by the name or by the content, see `sameOrder`) becomes one order. Orders are grouped transitively (A is B,
 * B is C — one order). A group with two manual 1C decisions is left as it is for a person.
 */
export function planPairing(orders: readonly PairingOrder[], rules: PairingRules = CONTENT_ONLY): PairingPlan {
  const plan: PairingPlan = { merges: [], states: [] };
  const sorted = [...orders].sort((a, b) => a.orderId - b.orderId);
  // Which orders are one by their parts alone: a merge inside such a group is reported as by the set of parts.
  const byContent = new Map<number, number>();
  for (const members of components(sorted, CONTENT_ONLY)) for (const member of members) byContent.set(member.orderId, members[0]!.orderId);
  const mergeGroup = (members: PairingOrder[], keeper: PairingOrder): void => {
    for (const member of members) {
      if (member.orderId === keeper.orderId) continue;
      plan.merges.push({ fromOrderId: member.orderId, toOrderId: keeper.orderId,
        basis: byContent.get(member.orderId) === byContent.get(keeper.orderId) ? 'fingerprint' : 'name' });
    }
  };
  for (const members of components(sorted, rules)) {
    if (members.length < 2) continue;
    const keeper = chooseKeeper(members);
    if (keeper) {
      mergeGroup(members, keeper);
    } else if (rules.byName) {
      // Two manual 1C decisions under one numbered name: the name decides nothing, the sets of parts still do.
      for (const part of components(members, CONTENT_ONLY)) {
        const partKeeper = part.length > 1 ? chooseKeeper(part) : null;
        if (partKeeper) mergeGroup(part, partKeeper);
      }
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

export interface PrimaryCandidate {
  sourceId: number;
  role: SourceRole;
  fingerprint: string | null;
  /** When the files of its current revision were last changed, ms; null — the agent did not say. */
  freshness: number | null;
  /** When its current revision arrived, ms: the freshness of a revision without file times. Null — no revision. */
  arrived?: number | null;
}

/**
 * Which working source the order fields are read from: of the originals (of the copies when there is none) the
 * freshest version — by the time its files were last changed, so a change of drilling or materials with the same
 * parts counts too. The current one stays while it is as fresh, and — when a time is unknown — while it holds the
 * same set of parts: a computer sending the same folder again never takes the order over.
 */
export function choosePrimary(sources: readonly PrimaryCandidate[], currentId: number | null = null): number | null {
  const intake = sources.filter((source) => source.role === 'intake');
  const pool = intake.length > 0 ? intake : sources;
  if (pool.length === 0) return null;
  const own = (source: PrimaryCandidate): number => source.freshness ?? source.arrived ?? Number.NEGATIVE_INFINITY;
  const current = pool.find((source) => source.sourceId === currentId);
  // Folders of one set of parts are settled among themselves first, whoever is the main source now (so the same
  // candidates always give the same answer): one without a file time may be the same folder sent again — it counts
  // only when none of them has a file time, and then one of them stands for all (the current one, else the oldest)
  // with the latest arrival of the group, which does not depend on who stands for it.
  const contenders: PrimaryCandidate[] = [];
  const freshness = new Map<number, number>();
  const groups = new Map<string, PrimaryCandidate[]>();
  for (const source of pool) {
    if (source.fingerprint === null) contenders.push(source);
    else groups.set(source.fingerprint, [...(groups.get(source.fingerprint) ?? []), source]);
  }
  for (const members of groups.values()) {
    const timed = members.filter((source) => source.freshness !== null);
    if (timed.length > 0) {
      contenders.push(...timed);
    } else {
      const stand = members.find((source) => source === current) ?? [...members].sort((a, b) => a.sourceId - b.sourceId)[0]!;
      contenders.push(stand);
      freshness.set(stand.sourceId, Math.max(...members.map(own)));
    }
  }
  const fresh = (source: PrimaryCandidate): number => freshness.get(source.sourceId) ?? own(source);
  const best = [...contenders].sort((a, b) => fresh(b) - fresh(a) || a.sourceId - b.sourceId)[0]!;
  if (current && contenders.includes(current) && fresh(current) === fresh(best)) return current.sourceId;
  return best.sourceId;
}
