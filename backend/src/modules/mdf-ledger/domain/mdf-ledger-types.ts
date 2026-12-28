// Types of the MDF ledger core: the rows of `mdf_card_progress`, `mdf_bath_reservations` and `mdf_card_states`.
// The core never reads the database. Quantities are pieces; no row means nothing.
import type { MdfLedgerCardColumn } from './mdf-ledger-columns';

export type MdfLedgerMode = 'legacy' | 'shadow' | 'active' | 'read_only';
export type MdfCardKind = 'packet' | 'bazisCutSet' | 'bath';
export type MdfProgressKind = 'cut' | 'cut_whole_order' | 'cut_rework' | 'laminated';

/** What one card did for one detail. The row belongs to the detail, whatever order the detail is in. */
export interface MdfProgressRow {
  cardKind: MdfCardKind;
  cardId: string;
  detailId: number;
  kind: MdfProgressKind;
  /** Rework round of the work; null = ordinary work. */
  roundId: number | null;
  qty: number;
}

export interface MdfReservation { bathId: number; detailId: number; qty: number }

export interface MdfCardState {
  cardKind: MdfCardKind;
  cardId: string;
  /** Column and open rounds of a card held by a rework round; both empty when it is not held. */
  heldColumn: MdfLedgerCardColumn | null;
  heldRoundIds: number[];
  /** A bath returned to `baths`: takes no pieces until it is moved again. */
  noRefill: boolean;
}

export interface MdfDetailTotals { cut: number; laminated: number }

/** Ordinary work per detail. Files add up; «весь заказ» marks of several files describe the same pieces, so only the
 * largest counts, and only above the files. Round and rework work is never supply. */
export function detailTotals(rows: Iterable<MdfProgressRow>): Map<number, MdfDetailTotals> {
  const totals = new Map<number, MdfDetailTotals>();
  const declared = new Map<number, number>();
  for (const row of rows) {
    if (row.roundId !== null || row.kind === 'cut_rework') continue;
    const qty = assertPieces(row.qty);
    const total = totals.get(row.detailId) ?? { cut: 0, laminated: 0 };
    totals.set(row.detailId, total);
    if (row.kind === 'cut') total.cut += qty;
    else if (row.kind === 'laminated') total.laminated += qty;
    else declared.set(row.detailId, Math.max(declared.get(row.detailId) ?? 0, qty));
  }
  for (const [detailId, qty] of declared) {
    const total = totals.get(detailId)!;
    total.cut = Math.max(total.cut, qty);
  }
  return totals;
}

export function assertPieces(value: number, code = 'INVALID_MDF_QUANTITY'): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(code);
  return value;
}
