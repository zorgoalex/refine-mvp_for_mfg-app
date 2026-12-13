import {
  assertPieces, compareText, type MdfBathSnapshot, type MdfLedgerAllocation, type MdfLedgerBalance,
} from './mdf-ledger-types';

export interface MdfAllocationInput {
  balances: readonly MdfLedgerBalance[];
  /** Allocations as they stand; ids may be negative for rows a caller plans to insert. */
  allocations: readonly MdfLedgerAllocation[];
  baths: readonly MdfBathSnapshot[];
  quarantinedDetailIds: ReadonlySet<number>;
  /** Orders that are issued/finished: their positions neither supply nor demand (R4.5). */
  closedOrderIds: ReadonlySet<number>;
}

export interface MdfReservation {
  bathId: string;
  progressId: number;
  orderId: number;
  detailId: number;
  qty: number;
}

export type MdfAllocationReleaseReason = 'BATH_NEED_DECREASED' | 'OWNER_CLOSED' | 'INCOMPLETE_SET' | 'AUTO_RESERVE_BLOCKED';

export interface MdfRelease {
  allocationId: number;
  bathId: string;
  progressId: number;
  qty: number;
  reason: MdfAllocationReleaseReason;
}

export interface MdfBathProgress {
  bathId: string;
  /** Sawn pieces of the open-order demand: what the bath holds plus free supply left after the plan (display). */
  cut: number;
  required: number;
  ready: boolean;
}

export type MdfAllocationBlocker = { code: 'INCOMPLETE_COMPOSITION'; bathId: string };

export interface MdfAllocationPlan {
  releases: MdfRelease[];
  reservations: MdfReservation[];
  readyBathIds: string[];
  bathProgress: MdfBathProgress[];
  blockers: MdfAllocationBlocker[];
}

/** Supply (target plan §3.1): ordinary cut balances of open memberships, open owners, outside quarantine. */
export function isSupplyBalance(balance: MdfLedgerBalance, quarantined: ReadonlySet<number>,
  closedOrderIds: ReadonlySet<number>): boolean {
  return balance.stage === 'cut' && balance.roundId === null && !balance.isRework && balance.membershipOpen
    && !quarantined.has(balance.detailId) && !closedOrderIds.has(balance.orderId);
}

interface Row extends MdfLedgerAllocation { planned: boolean }

const MAX_PASSES = 1000;

/** Deterministic plan to a fixed point (target plan §3.2):
 * 1. a bath releases `reserved` pieces above its open-order need (closed owners and a blocked bath need nothing;
 *    a row whose qty overshoots is released whole and the kept part is reserved again for the SAME bath from the
 *    same balance); `consumed` stays as historical excess (R2.2); a set that cannot be completed from what is free
 *    gives its reserved pieces back before step 2;
 * 2. oldest bath first, a bath reserves its whole missing open-order set or nothing (supply by ascending progress id);
 * 3. a bath that still misses part of its set gives its `reserved` pieces back (all-or-nothing), and the passes repeat.
 * Frozen baths and incomplete compositions are not touched. Re-planning the result changes nothing. The executor holds
 * the balance locks; the DB triggers re-check every limit. */
export function planMdfAllocations(input: MdfAllocationInput): MdfAllocationPlan {
  const supply = new Map<number, MdfLedgerBalance>();
  const ids = new Set<number>();
  for (const balance of input.balances) {
    if (ids.has(balance.progressId)) throw new Error('DUPLICATE_BALANCE');
    ids.add(balance.progressId);
    assertPieces(balance.doneQty);
    if (isSupplyBalance(balance, input.quarantinedDetailIds, input.closedOrderIds)) supply.set(balance.progressId, balance);
  }
  const bathIds = new Set<string>();
  for (const bath of input.baths) {
    if (!bath.bathId || bathIds.has(bath.bathId) || !Number.isFinite(Date.parse(bath.createdAt))) throw new Error('INVALID_BATH');
    bathIds.add(bath.bathId);
  }
  const baths = [...input.baths].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || compareText(a.bathId, b.bathId));
  const initial = input.allocations.filter((a) => {
    if (assertPieces(a.qty) === 0) throw new Error('INVALID_ALLOCATION');
    return a.state !== 'released';
  });
  let rows: Row[] = initial.map((a) => ({ ...a, planned: false }));
  let nextId = Math.max(0, ...initial.map((a) => a.allocationId)) + 1;
  const releaseReason = new Map<number, MdfAllocationReleaseReason>();

  const used = (progressId: number) => rows.filter((r) => r.progressId === progressId).reduce((s, r) => s + r.qty, 0);
  const free = (progressId: number) => Math.max(0, (supply.get(progressId)?.doneQty ?? 0) - used(progressId));
  const available = (detailId: number, orderId: number) => [...supply.values()]
    .filter((b) => b.detailId === detailId && b.orderId === orderId).reduce((s, b) => s + free(b.progressId), 0);
  const held = (bathId: string, detailId: number) => rows.filter((r) => r.bathId === bathId && r.detailId === detailId)
    .reduce((s, r) => s + r.qty, 0);
  const demandOf = (bath: MdfBathSnapshot) => {
    const demand = new Map<number, { orderId: number; quantity: number }>();
    for (const item of bath.items) {
      if (!item.orderOpen || input.closedOrderIds.has(item.orderId)) continue;
      const current = demand.get(item.detailId);
      if (current && current.orderId !== item.orderId) throw new Error('INVALID_BATH_ITEM_OWNER');
      demand.set(item.detailId, { orderId: item.orderId, quantity: (current?.quantity ?? 0) + assertPieces(item.quantity) });
    }
    return [...demand].sort(([a], [b]) => a - b).map(([detailId, d]) => ({ detailId, ...d }));
  };
  const drop = (row: Row, reason: MdfAllocationReleaseReason) => {
    rows = rows.filter((r) => r !== row);
    if (!row.planned) releaseReason.set(row.allocationId, reason);
  };
  const reserve = (bath: MdfBathSnapshot, progressId: number, orderId: number, detailId: number, qty: number) => {
    rows.push({ allocationId: nextId++, progressId, orderId, detailId, bathId: bath.bathId, qty, state: 'reserved', planned: true });
  };
  const managed = (bath: MdfBathSnapshot) => bath.complete && !bath.frozen;

  for (let pass = 0; ; pass++) {
    if (pass >= MAX_PASSES) throw new Error('MDF_ALLOCATION_NO_FIXED_POINT');
    let changed = false;
    // 1. Pieces above the need.
    for (const bath of baths.filter(managed)) {
      const need = new Map(demandOf(bath).map((d) => [d.detailId, bath.autoReserveBlocked ? 0 : d.quantity]));
      const details = [...new Set(rows.filter((r) => r.bathId === bath.bathId).map((r) => r.detailId))].sort((a, b) => a - b);
      for (const detailId of details) {
        let excess = held(bath.bathId, detailId) - (need.get(detailId) ?? 0);
        const reason: MdfAllocationReleaseReason = bath.autoReserveBlocked ? 'AUTO_RESERVE_BLOCKED'
          : bath.items.some((i) => i.detailId === detailId) && !need.has(detailId) ? 'OWNER_CLOSED' : 'BATH_NEED_DECREASED';
        const reserved = rows.filter((r) => r.bathId === bath.bathId && r.detailId === detailId && r.state === 'reserved')
          .sort((a, b) => b.allocationId - a.allocationId);
        for (const row of reserved) {
          if (excess <= 0) break;
          const kept = Math.max(0, row.qty - excess);
          excess -= row.qty - kept;
          drop(row, reason);
          if (kept > 0) reserve(bath, row.progressId, row.orderId, detailId, kept);
          changed = true;
        }
      }
    }
    // 1b. A set that cannot be completed with what is free now gives its reserved pieces back BEFORE new reservations,
    //     so the freed pieces go to the oldest bath that can use them (not to whichever bath came next).
    for (const bath of baths.filter(managed)) {
      const needs = demandOf(bath).map((d) => ({ ...d, missing: Math.max(0, d.quantity - held(bath.bathId, d.detailId)) }));
      if (needs.length && needs.every((n) => n.missing === 0)) continue;
      const completable = !bath.autoReserveBlocked && needs.length > 0 && needs.every((n) => n.missing === 0
        || (!input.quarantinedDetailIds.has(n.detailId) && n.missing <= available(n.detailId, n.orderId)));
      if (completable) continue;
      for (const row of rows.filter((r) => r.bathId === bath.bathId && r.state === 'reserved')) {
        drop(row, bath.autoReserveBlocked ? 'AUTO_RESERVE_BLOCKED' : 'INCOMPLETE_SET');
        changed = true;
      }
    }
    // 2. Whole sets, oldest bath first.
    for (const bath of baths.filter((b) => managed(b) && !b.autoReserveBlocked)) {
      const needs = demandOf(bath).map((d) => ({ ...d, missing: Math.max(0, d.quantity - held(bath.bathId, d.detailId)) }));
      if (!needs.length || needs.every((n) => n.missing === 0)) continue;
      if (needs.some((n) => n.missing > 0 && (input.quarantinedDetailIds.has(n.detailId) || n.missing > available(n.detailId, n.orderId)))) continue;
      for (const n of needs) {
        let missing = n.missing;
        for (const balance of [...supply.values()].filter((b) => b.detailId === n.detailId && b.orderId === n.orderId)
          .sort((a, b) => a.progressId - b.progressId)) {
          if (missing === 0) break;
          const take = Math.min(missing, free(balance.progressId));
          if (take === 0) continue;
          reserve(bath, balance.progressId, n.orderId, n.detailId, take);
          missing -= take;
        }
      }
      changed = true;
    }
    // 3. All-or-nothing: an incomplete set holds no reserved piece.
    for (const bath of baths.filter(managed)) {
      const needs = demandOf(bath);
      if (needs.every((n) => held(bath.bathId, n.detailId) >= n.quantity) && needs.length) continue;
      for (const row of rows.filter((r) => r.bathId === bath.bathId && r.state === 'reserved')) {
        drop(row, bath.autoReserveBlocked ? 'AUTO_RESERVE_BLOCKED' : 'INCOMPLETE_SET');
        changed = true;
      }
    }
    if (!changed) break;
  }

  const plan: MdfAllocationPlan = { releases: [], reservations: [], readyBathIds: [], bathProgress: [], blockers: [] };
  const finalIds = new Set(rows.map((r) => r.allocationId));
  for (const a of [...initial].sort((x, y) => x.allocationId - y.allocationId)) {
    if (finalIds.has(a.allocationId)) continue;
    plan.releases.push({ allocationId: a.allocationId, bathId: a.bathId, progressId: a.progressId, qty: a.qty,
      reason: releaseReason.get(a.allocationId)! });
  }
  for (const r of rows.filter((x) => x.planned)) {
    plan.reservations.push({ bathId: r.bathId, progressId: r.progressId, orderId: r.orderId, detailId: r.detailId, qty: r.qty });
  }
  for (const bath of baths) {
    if (!bath.complete) {
      plan.blockers.push({ code: 'INCOMPLETE_COMPOSITION', bathId: bath.bathId });
      plan.bathProgress.push({ bathId: bath.bathId, cut: 0, required: 0, ready: false });
      continue;
    }
    const needs = demandOf(bath);
    const required = needs.reduce((s, n) => s + n.quantity, 0);
    const ready = needs.length > 0 && !bath.autoReserveBlocked && needs.every((n) => held(bath.bathId, n.detailId) >= n.quantity);
    const cut = needs.reduce((s, n) => s + Math.min(n.quantity, held(bath.bathId, n.detailId)
      + (input.quarantinedDetailIds.has(n.detailId) ? 0 : available(n.detailId, n.orderId))), 0);
    if (ready) plan.readyBathIds.push(bath.bathId);
    plan.bathProgress.push({ bathId: bath.bathId, cut: ready ? required : cut, required, ready });
  }
  return plan;
}
