import { assertPieces, type MdfLedgerBalance } from './mdf-ledger-types';

/** Status of the production round the evidence was registered in. */
export type MdfRoundStatus = 'open' | 'closed_276' | 'false_positive' | 'cancelled';

export interface MdfRegisteredRound {
  roundId: number;
  status: MdfRoundStatus;
}

/** Row of a card × position × stage inside one membership generation. */
export interface MdfRowKey {
  roundId: number | null;
  isRework: boolean;
}

export interface MdfConfirmationInput {
  /** Every row of this card × detail × stage in the membership generation the evidence targets. */
  rows: readonly MdfLedgerBalance[];
  membership: { open: boolean; generation: number; balanceGeneration: number };
  /** Absolute cumulative quantity the evidence asserts for the card × position × stage. */
  asserted: number;
  /** Round the evidence was registered in (delayed 👍 keeps its round, R2.6). */
  registeredRound: MdfRegisteredRound | null;
  /** The card (file version) is flagged «переделка». */
  cardIsRework: boolean;
  /** Balance generation captured with the evidence; older evidence adds nothing. */
  evidenceBalanceGeneration?: number;
  /** Membership generation captured with the evidence: evidence of a generation the position has left adds nothing. */
  evidenceMembershipGeneration?: number;
}

export type MdfConfirmationResult =
  | { kind: 'refused'; reason: 'MEMBERSHIP_CLOSED' }
  | { kind: 'noop'; reason: 'ALREADY_COVERED' | 'STALE_GENERATION'; target: MdfRowKey }
  | { kind: 'increment'; target: MdfRowKey; delta: number; previousDone: number; newDone: number };

const sum = (rows: readonly MdfLedgerBalance[]) => rows.reduce((total, row) => total + assertPieces(row.doneQty), 0);
const sameKey = (row: MdfLedgerBalance, key: MdfRowKey) => row.roundId === key.roundId && row.isRework === key.isRework;

/** Where an increment goes (target plan §2 / R2.6):
 * rework card → its rework row; evidence registered in an open or normally closed (276) round → that round's row;
 * no round or a false positive → the ordinary row. */
export function confirmationTarget(registeredRound: MdfRegisteredRound | null, cardIsRework: boolean): MdfRowKey {
  const inRound = registeredRound && (registeredRound.status === 'open' || registeredRound.status === 'closed_276')
    ? registeredRound.roundId : null;
  return cardIsRework ? { roundId: inRound, isRework: true } : { roundId: inRound, isRework: false };
}

/** Δ = max(0, asserted − Σ every row of the card × position × stage in the open generation). Idempotent:
 * a second proof of the same quantity (manual move and 👍, any order) adds nothing. */
export function applyConfirmation(input: MdfConfirmationInput): MdfConfirmationResult {
  if (!input.membership.open) return { kind: 'refused', reason: 'MEMBERSHIP_CLOSED' };
  const asserted = assertPieces(input.asserted);
  if (input.rows.some((row) => !row.membershipOpen || row.membershipGeneration !== input.membership.generation)) {
    throw new Error('MDF_ROWS_OUTSIDE_GENERATION');
  }
  const [first] = input.rows;
  if (first && input.rows.some((row) => row.cardKind !== first.cardKind || row.cardId !== first.cardId
    || row.detailId !== first.detailId || row.scope !== first.scope || row.stage !== first.stage)) {
    throw new Error('MDF_ROWS_NOT_ONE_POSITION_STAGE');
  }
  const target = confirmationTarget(input.registeredRound, input.cardIsRework);
  if ((input.evidenceMembershipGeneration !== undefined && input.evidenceMembershipGeneration !== input.membership.generation)
    || (input.evidenceBalanceGeneration !== undefined && input.evidenceBalanceGeneration < input.membership.balanceGeneration)) {
    return { kind: 'noop', reason: 'STALE_GENERATION', target };
  }
  const delta = Math.max(0, asserted - sum(input.rows));
  if (delta === 0) return { kind: 'noop', reason: 'ALREADY_COVERED', target };
  const previousDone = input.rows.filter((row) => sameKey(row, target)).reduce((total, row) => total + row.doneQty, 0);
  return { kind: 'increment', target, delta, previousDone, newDone: previousDone + delta };
}

export interface MdfRowChange {
  progressId: number;
  previousDone: number;
  newDone: number;
}

/** Return (возврат) of a card position: the ordinary row and the rows of OPEN rounds go to zero; rows of
 * normally closed rounds stay (re-confirming 12 with closed round 2 restores exactly 10 ordinary). The caller
 * raises the membership balance generation. */
export function applyRevocation(rows: readonly MdfLedgerBalance[], openRoundIds: ReadonlySet<number>): MdfRowChange[] {
  // A closed membership generation is history (excess): a return never touches it.
  return rows.filter((row) => row.membershipOpen && row.doneQty > 0 && (row.roundId === null || openRoundIds.has(row.roundId)))
    .map((row) => ({ progressId: row.progressId, previousDone: row.doneQty, newDone: 0 }));
}

export interface MdfRoundMerge {
  /** The round row(s) emptied, each with a `transfer_out` evidence. */
  from: MdfRowChange[];
  /** The ordinary row of the same card × position × stage × generation, with a `transfer_in` evidence. */
  into: { progressId: number | null; previousDone: number; newDone: number };
}

/** «Это не переделка» (false_positive) of a round: its non-rework rows merge into the ordinary row of the same
 * card × position × stage × generation. Rework rows (rework file) never merge. Rows are kept, never deleted. */
export function applyFalsePositive(rows: readonly MdfLedgerBalance[], roundId: number): MdfRoundMerge[] {
  const groups = new Map<string, MdfLedgerBalance[]>();
  for (const row of rows.filter((r) => r.membershipOpen)) {
    const key = JSON.stringify([row.cardKind, row.cardId, row.detailId, row.scope, row.membershipGeneration, row.stage]);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const merges: MdfRoundMerge[] = [];
  for (const key of [...groups.keys()].sort()) {
    const group = groups.get(key)!;
    const from = group.filter((row) => row.roundId === roundId && !row.isRework && row.doneQty > 0);
    if (!from.length) continue;
    const ordinary = group.find((row) => row.roundId === null && !row.isRework);
    const moved = from.reduce((total, row) => total + row.doneQty, 0);
    merges.push({
      from: from.map((row) => ({ progressId: row.progressId, previousDone: row.doneQty, newDone: 0 })),
      into: { progressId: ordinary?.progressId ?? null, previousDone: ordinary?.doneQty ?? 0,
        newDone: (ordinary?.doneQty ?? 0) + moved },
    });
  }
  return merges;
}
