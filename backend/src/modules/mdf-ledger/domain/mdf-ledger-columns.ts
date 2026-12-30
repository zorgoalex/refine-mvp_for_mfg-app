import type { MdfCardKind } from './mdf-ledger-types';

export type MdfLedgerCardColumn = 'parsed' | 'completed' | 'completed_laminated'
  | 'baths' | 'baths_ready' | 'baths_laminated' | 'completed_baths';
export type MdfLedgerOrderColumn = 'orders' | 'orders_ready' | 'orders_issued';

const ORDERED: Record<MdfCardKind, readonly MdfLedgerCardColumn[]> = {
  packet: ['parsed', 'completed', 'completed_laminated'],
  bazisCutSet: ['parsed', 'completed', 'completed_laminated'],
  bath: ['baths', 'baths_ready', 'baths_laminated', 'completed_baths'],
};

export interface MdfCardColumnInput {
  kind: MdfCardKind;
  /** False for a card with no production position (unlinked file, deliberately empty Bazis set). */
  hasProductionPositions: boolean;
  /** Complete material-filtered OWN composition loaded. */
  compositionComplete: boolean;
  /** Live stage ranks of the card's own MDF positions. */
  memberRanks: readonly (number | null)[];
  thresholds: { packed: number | null; issued: number | null };
  /** packet / bazisCutSet: every position's card balance covers its quantity (ledger, not a column). */
  cutConfirmed: boolean;
  /** bath: from the reservation plan and the bath's `laminated` rows. */
  bath?: { ready: boolean; laminated: boolean };
  manualColumn: string | null;
  /** The card is held by a rework round now: the column it froze in and a move made during the hold. */
  held: { column: MdfLedgerCardColumn; manualColumn: MdfLedgerCardColumn | null } | null;
}

export interface MdfCardColumnResult {
  column: MdfLedgerCardColumn | null;
  reason: 'held' | 'no_production_positions' | 'blocked' | 'all_issued' | 'all_packed' | 'laminated' | 'bath_ready'
    | 'awaiting_set' | 'cut_confirmed' | 'awaiting_cut' | 'manual';
}

const rankOf = (kind: MdfCardKind, column: MdfLedgerCardColumn) => ORDERED[kind].indexOf(column);

/** One rule for reading and for previews. Lamination of a bath comes from its
 * `laminated` rows; a manual column only promotes, and a bath's `baths_ready`/`baths_laminated` needs the
 * full provided set. Terminal facts (all packed / issued) are never undone by a manual column. */
export function resolveCardColumn(input: MdfCardColumnInput): MdfCardColumnResult {
  const allowed = ORDERED[input.kind];
  if (input.held) {
    const held = input.held.manualColumn ?? input.held.column;
    if (!allowed.includes(held)) return { column: null, reason: 'blocked' };
    return { column: held, reason: 'held' };
  }
  const manual = input.manualColumn === null ? null : allowed.find((c) => c === input.manualColumn) ?? undefined;
  if (manual === undefined) return { column: null, reason: 'blocked' };
  if (!input.hasProductionPositions) {
    return { column: manual ?? allowed[0]!, reason: 'no_production_positions' };
  }
  if (!input.compositionComplete || !input.memberRanks.length) {
    return { column: null, reason: 'blocked' };
  }
  const { packed, issued } = input.thresholds;
  if (packed === null || (input.kind !== 'bath' && issued === null)) {
    return { column: null, reason: 'blocked' };
  }
  const allAt = (rank: number | null) => rank !== null
    && input.memberRanks.every((r) => r !== null && Number.isFinite(r) && r >= rank);

  let result: MdfCardColumnResult;
  if (input.kind === 'bath') {
    const bath = input.bath;
    if (!bath) return { column: null, reason: 'blocked' };
    if (allAt(packed)) result = { column: 'completed_baths', reason: 'all_packed' };
    else if (bath.laminated) result = { column: 'baths_laminated', reason: 'laminated' };
    else if (bath.ready) result = { column: 'baths_ready', reason: 'bath_ready' };
    else result = { column: 'baths', reason: 'awaiting_set' };
    const needsSet = manual === 'baths_ready' || manual === 'baths_laminated';
    if (needsSet && !bath.ready && !bath.laminated) return result;
  } else {
    if (allAt(issued)) result = { column: 'completed_laminated', reason: 'all_issued' };
    else if (allAt(packed) && (input.cutConfirmed || input.kind === 'bazisCutSet')) {
      result = { column: 'completed_laminated', reason: 'all_packed' };
    } else if (input.cutConfirmed) result = { column: 'completed', reason: 'cut_confirmed' };
    else result = { column: 'parsed', reason: 'awaiting_cut' };
  }
  if (manual && result.column && rankOf(input.kind, manual) > rankOf(input.kind, result.column)) return { column: manual, reason: 'manual' };
  return result;
}

export interface MdfOrderColumnInput {
  /** Order status name as stored (compared case-insensitively). */
  statusName: string;
  /** Any live detail of the order is in an open round. */
  hasOpenRound: boolean;
  /** MDF coverage of the order's positions; null = the order is not on the MDF board (no MDF positions). */
  coverage: { required: number; displayRemaining: number } | null;
}

/** Order card column, the legacy rule with the ledger's coverage:
 * issued/finished → `orders_issued`; «готов» → `orders_ready` unless a round is open; «в производстве»/«переделка» →
 * `orders`; any other status → by coverage (all covered → `orders_ready`, else `orders`), an open round never reaches
 * `orders_ready`. The detail's own stage counts only on display (`displayRemaining`). */
export function resolveOrderColumn(input: MdfOrderColumnInput): MdfLedgerOrderColumn | null {
  if (!input.coverage) return null;
  const status = input.statusName.trim().toLowerCase();
  if (status === 'выдан' || status === 'завершён' || status === 'завершен') return 'orders_issued';
  if (status === 'готов к выдаче' || status === 'готов') return input.hasOpenRound ? 'orders' : 'orders_ready';
  if (status === 'в производстве' || status === 'переделка') return 'orders';
  return input.coverage.required > 0 && input.coverage.displayRemaining === 0 && !input.hasOpenRound ? 'orders_ready' : 'orders';
}
