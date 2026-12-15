// Snapshot types of the MDF ledger core. Adapters (stages 3–4) load them under
// the command's locks; the core never reads the database. Quantities are pieces.

export type MdfLedgerMode = 'legacy' | 'shadow' | 'active' | 'read_only';
export type MdfCardKind = 'packet' | 'bazisCutSet' | 'bath' | 'order';
export type MdfLedgerStage = 'cut' | 'laminated' | 'whole_order';
export type MdfAllocationState = 'reserved' | 'consumed' | 'released';

/** One `mdf_card_progress` row with the state of its membership generation. */
export interface MdfLedgerBalance {
  progressId: number;
  cardKind: MdfCardKind;
  cardId: string;
  detailId: number;
  /** Current owner; a transfer changes it, the identity is the detail. */
  orderId: number;
  scope: 'position' | 'whole_order';
  membershipGeneration: number;
  membershipOpen: boolean;
  stage: MdfLedgerStage;
  roundId: number | null;
  isRework: boolean;
  doneQty: number;
}

export interface MdfLedgerAllocation {
  allocationId: number;
  progressId: number;
  detailId: number;
  orderId: number;
  bathId: string;
  qty: number;
  state: MdfAllocationState;
  /** Row version, bound into the preview digest. */
  version?: number;
}

export interface MdfBathItem {
  orderId: number;
  detailId: number;
  quantity: number;
  /** Owner order is open (not issued/finished/deleted). Closed items carry no demand (R4.5). */
  orderOpen: boolean;
}

/** The selected vacuum cut result of a bath card (R3.4). */
export interface MdfBathSnapshot {
  bathId: string;
  createdAt: string;
  /** Composition fully loaded (every placement resolved to a live detail). */
  complete: boolean;
  items: readonly MdfBathItem[];
  /** Open hold episode with `cardHeld`: obligations are untouchable. */
  frozen: boolean;
  /** Returned from `baths_ready` to `baths`: no automatic reservation until a forward action. */
  autoReserveBlocked: boolean;
  /** Open hold episode of the bath card, bound into the preview digest. */
  episodeId?: number | null;
}

export function assertPieces(value: number, code = 'INVALID_MDF_QUANTITY'): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(code);
  return value;
}

export const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
