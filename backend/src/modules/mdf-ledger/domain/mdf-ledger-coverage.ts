import { assertPieces, type MdfLedgerBalance } from './mdf-ledger-types';

export interface MdfWholeOrderDeclaration {
  /** The file (card) that declared «весь заказ». */
  cardId: string;
  detailId: number;
  /** Composition quantity of the position when the file was confirmed. */
  declaredQty: number;
  open: boolean;
}

export interface MdfCoverageInput {
  detailId: number;
  required: number;
  /** Every ledger balance of the detail (any card, generation, stage). */
  balances: readonly MdfLedgerBalance[];
  wholeOrder: readonly MdfWholeOrderDeclaration[];
  quarantined: boolean;
  /** The detail itself reached the packed stage without card work: display credit only (user decision §10.5). */
  detailStageReached?: boolean;
}

export interface MdfCoverage {
  totalCut: number;
  totalRolled: number;
  creditedRolled: number;
  creditedCut: number;
  remaining: number;
  excessCut: number;
  excessRolled: number;
  /** Round work of the position: statistics only, never coverage or supply. */
  roundCut: number;
  /** Work of closed membership generations (position left the card): historical excess, display only (R2.4). */
  closedGenerationCut: number;
  /** What the board shows as missing: the detail's own stage closes it on display, never in supply. */
  displayRemaining: number;
}

/** Ordinary cut work of the position from its own cards: open membership, not a round, not rework. */
export function positionalCut(balances: readonly MdfLedgerBalance[], detailId: number): number {
  return balances.filter((b) => b.detailId === detailId && b.stage === 'cut' && b.cardKind !== 'order'
    && b.membershipOpen && b.roundId === null && !b.isRework).reduce((sum, b) => sum + assertPieces(b.doneQty), 0);
}

/** «Весь заказ»: one declaration per order, the largest open one, never a sum (R2.5). */
export function activeWholeOrderQty(declarations: readonly MdfWholeOrderDeclaration[], detailId: number): number {
  return declarations.filter((d) => d.detailId === detailId && d.open)
    .reduce((max, d) => Math.max(max, assertPieces(d.declaredQty)), 0);
}

/** Supply row `card_kind='order'`: the part of «весь заказ» that positional files do not cover. */
export function wholeOrderSupplyQty(balances: readonly MdfLedgerBalance[],
  declarations: readonly MdfWholeOrderDeclaration[], detailId: number): number {
  return Math.max(0, activeWholeOrderQty(declarations, detailId) - positionalCut(balances, detailId));
}

/** T7 «сумма» (target plan §3.1). Lamination has a single source: bath `laminated` balances. */
export function computeCoverage(input: MdfCoverageInput): MdfCoverage {
  const required = assertPieces(input.required);
  const own = input.balances.filter((b) => b.detailId === input.detailId && b.membershipOpen);
  const roundCut = own.filter((b) => b.stage === 'cut' && b.cardKind !== 'order' && (b.roundId !== null || b.isRework))
    .reduce((sum, b) => sum + assertPieces(b.doneQty), 0);
  const cut = input.quarantined ? 0
    : Math.max(positionalCut(input.balances, input.detailId), activeWholeOrderQty(input.wholeOrder, input.detailId));
  const rolled = input.quarantined ? 0 : own.filter((b) => b.stage === 'laminated' && b.cardKind === 'bath' && !b.isRework
    && b.roundId === null)
    .reduce((sum, b) => sum + assertPieces(b.doneQty), 0);
  const creditedRolled = Math.min(required, rolled);
  const creditedCut = Math.min(required - creditedRolled, Math.max(cut - rolled, 0));
  return {
    totalCut: cut,
    totalRolled: rolled,
    creditedRolled,
    creditedCut,
    remaining: required - creditedRolled - creditedCut,
    excessCut: Math.max(cut - Math.max(required, rolled), 0),
    excessRolled: Math.max(rolled - required, 0),
    roundCut,
    closedGenerationCut: input.balances.filter((b) => b.detailId === input.detailId && !b.membershipOpen && b.stage === 'cut')
      .reduce((sum, b) => sum + assertPieces(b.doneQty), 0),
    displayRemaining: input.detailStageReached ? 0 : required - creditedRolled - creditedCut,
  };
}
