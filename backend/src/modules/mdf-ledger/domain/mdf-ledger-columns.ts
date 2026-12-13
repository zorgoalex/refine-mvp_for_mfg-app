export type MdfLedgerSourceKind = 'packet' | 'bazisCutSet' | 'bath';
export type MdfLedgerCardColumn = 'parsed' | 'completed' | 'completed_laminated'
  | 'baths' | 'baths_ready' | 'baths_laminated' | 'completed_baths';
export type MdfLedgerOrderColumn = 'orders' | 'orders_ready' | 'orders_issued';

const ORDERED: Record<MdfLedgerSourceKind, readonly MdfLedgerCardColumn[]> = {
  packet: ['parsed', 'completed', 'completed_laminated'],
  bazisCutSet: ['parsed', 'completed', 'completed_laminated'],
  bath: ['baths', 'baths_ready', 'baths_laminated', 'completed_baths'],
};

export interface MdfCardColumnInput {
  kind: MdfLedgerSourceKind;
  /** False for a card with no production position (unlinked file, deliberately empty Bazis set). */
  hasProductionPositions: boolean;
  /** Complete material-filtered OWN composition loaded. */
  compositionComplete: boolean;
  /** Live stage ranks of the card's own MDF positions. */
  memberRanks: readonly (number | null)[];
  thresholds: { packed: number | null; issued: number | null };
  /** packet / bazisCutSet: every position's card balance covers its quantity (ledger, not a column). */
  cutConfirmed: boolean;
  /** bath: from the allocation plan and the bath's `laminated` balance. */
  bath?: { ready: boolean; laminated: boolean; cut: number; required: number };
  manualColumn: string | null;
  /** An open hold episode of THIS card, if any. */
  episode: { heldColumn: MdfLedgerCardColumn; heldManualColumn: MdfLedgerCardColumn | null } | null;
  /** Live predicate (§3.5); an episode without it is stale and ignored. */
  cardHeld: boolean;
}

export interface MdfCardColumnResult {
  column: MdfLedgerCardColumn | null;
  reason: 'held' | 'no_production_positions' | 'blocked' | 'all_issued' | 'all_packed' | 'laminated' | 'bath_ready'
    | 'awaiting_set' | 'cut_confirmed' | 'awaiting_cut' | 'manual';
  issues: string[];
  /** Bath not ready: «1 / 2 (ожидает комплекта)». */
  partial?: { cut: number; required: number };
  /** The stored manual column no longer applies (lost set, overtaken): the command clears it. */
  manualExpired?: boolean;
  /** An open episode while `cardHeld` is false: the next command closes it before its own write. */
  staleEpisode?: boolean;
}

const rankOf = (kind: MdfLedgerSourceKind, column: MdfLedgerCardColumn) => ORDERED[kind].indexOf(column);

/** One rule for reading and for previews (target plan §3.4, R4.7). Lamination of a bath comes from its
 * `laminated` balance; a manual column only promotes, and a bath's `baths_ready`/`baths_laminated` needs the
 * full provided set. Terminal facts (all packed / issued) are never undone by a manual column. */
export function resolveCardColumn(input: MdfCardColumnInput): MdfCardColumnResult {
  const staleEpisode = input.episode !== null && !input.cardHeld;
  const extra = staleEpisode ? { staleEpisode } : {};
  const allowed = ORDERED[input.kind];
  if (input.cardHeld && input.episode) {
    const held = input.episode.heldManualColumn ?? input.episode.heldColumn;
    if (!allowed.includes(held)) return { column: null, reason: 'blocked', issues: ['INVALID_HELD_COLUMN'] };
    return { column: held, reason: 'held', issues: [] };
  }
  const manual = input.manualColumn === null ? null : allowed.find((c) => c === input.manualColumn) ?? undefined;
  if (manual === undefined) return { column: null, reason: 'blocked', issues: ['INVALID_MANUAL_COLUMN'], ...extra };
  if (!input.hasProductionPositions) {
    return { column: manual ?? allowed[0]!, reason: 'no_production_positions', issues: [], ...extra };
  }
  if (!input.compositionComplete || !input.memberRanks.length) {
    return { column: null, reason: 'blocked', issues: ['INCOMPLETE_COMPOSITION'], ...extra };
  }
  const { packed, issued } = input.thresholds;
  if (packed === null || (input.kind !== 'bath' && issued === null)) {
    return { column: null, reason: 'blocked', issues: ['STAGE_THRESHOLDS_MISSING'], ...extra };
  }
  const allAt = (rank: number | null) => rank !== null
    && input.memberRanks.every((r) => r !== null && Number.isFinite(r) && r >= rank);

  let result: MdfCardColumnResult;
  if (input.kind === 'bath') {
    const bath = input.bath;
    if (!bath) return { column: null, reason: 'blocked', issues: ['ALLOCATION_BASELINE_UNKNOWN'], ...extra };
    if (allAt(packed)) result = { column: 'completed_baths', reason: 'all_packed', issues: [] };
    else if (bath.laminated) result = { column: 'baths_laminated', reason: 'laminated', issues: [] };
    else if (bath.ready) result = { column: 'baths_ready', reason: 'bath_ready', issues: [] };
    else result = { column: 'baths', reason: 'awaiting_set', issues: [], partial: { cut: bath.cut, required: bath.required } };
    if (manual) {
      const needsSet = manual === 'baths_ready' || manual === 'baths_laminated';
      if (needsSet && !bath.ready && !bath.laminated) return { ...result, manualExpired: true, ...extra };
    }
  } else {
    if (allAt(issued)) result = { column: 'completed_laminated', reason: 'all_issued', issues: [] };
    else if (allAt(packed) && (input.cutConfirmed || input.kind === 'bazisCutSet')) {
      result = { column: 'completed_laminated', reason: 'all_packed', issues: [] };
    } else if (input.cutConfirmed) result = { column: 'completed', reason: 'cut_confirmed', issues: [] };
    else result = { column: 'parsed', reason: 'awaiting_cut', issues: [] };
  }
  if (manual && result.column) {
    if (rankOf(input.kind, manual) > rankOf(input.kind, result.column)) {
      const { partial: _partial, ...rest } = result;
      return { ...rest, column: manual, reason: 'manual', ...extra };
    }
    return { ...result, manualExpired: true, ...extra };
  }
  return { ...result, ...extra };
}

export interface MdfOrderColumnInput {
  /** Order status name as stored (compared case-insensitively). */
  statusName: string;
  /** Any live detail of the order is in an open round. */
  hasOpenRound: boolean;
  /** MDF coverage of the order's positions (§3.1); null = the order is not on the MDF board (no MDF positions). */
  coverage: { required: number; displayRemaining: number } | null;
}

/** Order card column (§3.4, R2.7), the legacy rule with the ledger's coverage:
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
