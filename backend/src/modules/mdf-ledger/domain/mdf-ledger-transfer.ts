import type { MdfLedgerAllocation, MdfLedgerBalance } from './mdf-ledger-types';

export interface MdfTransferInput {
  detailId: number;
  fromOrderId: number;
  toOrderId: number;
  balances: readonly MdfLedgerBalance[];
  /** Open memberships of the detail, including those without any balance row yet (unconfirmed cards). */
  memberships: ReadonlyArray<MdfMembershipRef & { detailId: number; orderId: number; scope: 'position' | 'whole_order'; open: boolean }>;
  allocations: readonly MdfLedgerAllocation[];
  /** An open hold episode of any card holding the detail (R4.8). */
  openHoldEpisode: boolean;
  /** An open quarantine row of the detail: it is resolved before the detail changes owner. */
  quarantined: boolean;
}

export interface MdfMembershipRef { cardKind: MdfLedgerBalance['cardKind']; cardId: string; membershipGeneration: number }

export type MdfTransferRefusal = 'LIVE_ALLOCATIONS' | 'LAMINATED_WORK' | 'OPEN_HOLD' | 'QUARANTINED';

export type MdfTransferPlan =
  | { ok: false; reasons: MdfTransferRefusal[] }
  | {
    ok: true;
    /** Open position memberships of the detail (with or without balance rows): their owner becomes `toOrderId`. */
    moveMemberships: MdfMembershipRef[];
    /** Balance rows of those memberships of the detail whose owner becomes `toOrderId`; each gets ONE `owner_transferred`
     * evidence per balance (R4.3). progress_id, quantities and generations stay. */
    moveProgressIds: number[];
    /** «Весь заказ» declarations of the old owner for this detail: closed; the old owner's supply row is then
     * recomputed by planMdfObligations (to 0 for this detail). */
    closeWholeOrderCards: MdfMembershipRef[];
  };

/** Detail transfer between orders (K11, R3.2/R4.8): refused (409) while any balance of the detail has a live
 * (reserved/consumed) allocation, laminated work, an open hold or quarantine; otherwise the open generations move with
 * their balances. Closed generations stay with the historical owner. Executor order (migration 315, op `transfer`):
 * `mdf_ledger_detail_owners` first, then `moveMemberships`, then `moveProgressIds`, then close `closeWholeOrderCards`. */
export function planMdfDetailTransfer(input: MdfTransferInput): MdfTransferPlan {
  if (input.fromOrderId === input.toOrderId) throw new Error('MDF_TRANSFER_SAME_ORDER');
  const own = input.balances.filter((b) => b.detailId === input.detailId && b.orderId === input.fromOrderId);
  const ids = new Set(own.map((b) => b.progressId));
  const reasons: MdfTransferRefusal[] = [];
  if (input.allocations.some((a) => a.state !== 'released' && (ids.has(a.progressId) || a.detailId === input.detailId))) {
    reasons.push('LIVE_ALLOCATIONS');
  }
  // Laminated work of a bath (even without consumed rows, e.g. a closed owner's history) is an obligation too.
  if (input.balances.some((b) => b.detailId === input.detailId && b.stage === 'laminated' && b.membershipOpen
    && !b.isRework && b.doneQty > 0)) reasons.push('LAMINATED_WORK');
  if (input.openHoldEpisode) reasons.push('OPEN_HOLD');
  if (input.quarantined) reasons.push('QUARANTINED');
  if (reasons.length) return { ok: false, reasons };
  const moveProgressIds = own.filter((b) => b.membershipOpen && b.scope === 'position' && b.cardKind !== 'order')
    .map((b) => b.progressId).sort((a, b) => a - b);
  const ref = (m: MdfMembershipRef): MdfMembershipRef => ({ cardKind: m.cardKind, cardId: m.cardId, membershipGeneration: m.membershipGeneration });
  const key = (m: MdfMembershipRef) => `${m.cardKind}|${m.cardId}|${m.membershipGeneration}`;
  const byKey = (list: MdfMembershipRef[]) => [...new Map(list.map((m) => [key(m), ref(m)])).values()]
    .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  const memberships = input.memberships.filter((m) => m.detailId === input.detailId && m.orderId === input.fromOrderId && m.open);
  const fromBalances = own.filter((b) => b.membershipOpen);
  return {
    ok: true,
    moveMemberships: byKey([...memberships.filter((m) => m.scope === 'position' && m.cardKind !== 'order'),
      ...fromBalances.filter((b) => b.scope === 'position' && b.cardKind !== 'order')]),
    moveProgressIds,
    closeWholeOrderCards: byKey([...memberships.filter((m) => m.scope === 'whole_order'),
      ...fromBalances.filter((b) => b.scope === 'whole_order')]),
  };
}
