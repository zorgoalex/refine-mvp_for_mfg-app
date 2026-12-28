import { assertPieces, type MdfDetailTotals } from './mdf-ledger-types';

/** Pieces the board shows as missing. The laminated pieces are among the sawn ones, so the larger number covers the
 * demand; the detail's own packed stage closes it on display, never in supply. */
export function computeCoverage(input: MdfDetailTotals & {
  required: number;
  /** The detail itself reached the packed stage without card work. */
  detailStageReached: boolean;
}): number {
  const required = assertPieces(input.required);
  return input.detailStageReached ? 0 : Math.max(0, required - Math.max(input.cut, input.laminated));
}
