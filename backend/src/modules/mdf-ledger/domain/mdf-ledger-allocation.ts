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

/** Deterministic plan (target plan §3.2), one pass, a fixed point by construction:
 * 1. a bath releases `reserved` pieces above its open-order need (closed owners and a blocked bath need nothing; a row
 *    whose qty overshoots is released whole and the kept part is reserved again for the SAME bath from the same balance);
 *    `consumed` stays as historical excess (R2.2);
 * 2. a bath whose set is complete keeps it; every partial set gives its reserved pieces back;
 * 3. oldest bath first, a bath that is not complete takes its whole missing set from free supply or nothing (the
 *    balances it held before first, then ascending progress id);
 * 4. a piece given back in step 2 and taken again by the same bath from the same balance stays where it was.
 * Frozen baths and incomplete compositions are not touched. The executor holds the locks; the DB re-checks limits. */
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
  const dropped: Row[] = [];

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
  const covered = (bath: MdfBathSnapshot) => {
    const needs = demandOf(bath);
    return needs.length > 0 && !bath.autoReserveBlocked && needs.every((n) => held(bath.bathId, n.detailId) >= n.quantity);
  };
  const drop = (row: Row, reason: MdfAllocationReleaseReason) => {
    rows = rows.filter((r) => r !== row);
    if (!row.planned) { releaseReason.set(row.allocationId, reason); dropped.push(row); }
  };
  const reserve = (bathId: string, progressId: number, orderId: number, detailId: number, qty: number) => {
    rows.push({ allocationId: nextId++, progressId, orderId, detailId, bathId, qty, state: 'reserved', planned: true });
  };
  const managed = baths.filter((bath) => bath.complete && !bath.frozen);

  // 1. Pieces above the need.
  for (const bath of managed) {
    const need = new Map(demandOf(bath).map((d) => [d.detailId, bath.autoReserveBlocked ? 0 : d.quantity]));
    const details = [...new Set(rows.filter((r) => r.bathId === bath.bathId).map((r) => r.detailId))].sort((a, b) => a - b);
    for (const detailId of details) {
      let excess = held(bath.bathId, detailId) - (need.get(detailId) ?? 0);
      const reason: MdfAllocationReleaseReason = bath.autoReserveBlocked ? 'AUTO_RESERVE_BLOCKED'
        : bath.items.some((i) => i.detailId === detailId) && !need.has(detailId) ? 'OWNER_CLOSED' : 'BATH_NEED_DECREASED';
      for (const row of rows.filter((r) => r.bathId === bath.bathId && r.detailId === detailId && r.state === 'reserved')
        .sort((a, b) => b.allocationId - a.allocationId)) {
        if (excess <= 0) break;
        const kept = Math.max(0, row.qty - excess);
        excess -= row.qty - kept;
        drop(row, reason);
        if (kept > 0) reserve(bath.bathId, row.progressId, row.orderId, detailId, kept);
      }
    }
  }
  // 2. Complete sets stay; partial sets give their reserved pieces back and compete again in step 3.
  for (const bath of managed) {
    if (covered(bath)) continue;
    for (const row of rows.filter((r) => r.bathId === bath.bathId && r.state === 'reserved')) {
      drop(row, bath.autoReserveBlocked ? 'AUTO_RESERVE_BLOCKED' : 'INCOMPLETE_SET');
    }
  }
  // 3. Oldest bath first, whole missing set or nothing.
  for (const bath of managed.filter((b) => !b.autoReserveBlocked && !covered(b))) {
    const needs = demandOf(bath).map((d) => ({ ...d, missing: Math.max(0, d.quantity - held(bath.bathId, d.detailId)) }));
    if (!needs.length || needs.some((n) => n.missing > 0
      && (input.quarantinedDetailIds.has(n.detailId) || n.missing > available(n.detailId, n.orderId)))) continue;
    const before = new Set(dropped.filter((r) => r.bathId === bath.bathId).map((r) => r.progressId));
    for (const n of needs) {
      let missing = n.missing;
      for (const balance of [...supply.values()].filter((b) => b.detailId === n.detailId && b.orderId === n.orderId)
        .sort((a, b) => Number(before.has(b.progressId)) - Number(before.has(a.progressId)) || a.progressId - b.progressId)) {
        if (missing === 0) break;
        const take = Math.min(missing, free(balance.progressId));
        if (take === 0) continue;
        reserve(bath.bathId, balance.progressId, n.orderId, n.detailId, take);
        missing -= take;
      }
    }
  }
  // 4. No churn: a row given back in step 2 and re-taken by the same bath from the same balance stays as it was.
  for (const original of dropped.filter((r) => releaseReason.get(r.allocationId) === 'INCOMPLETE_SET')
    .sort((a, b) => a.allocationId - b.allocationId)) {
    const planned = rows.filter((r) => r.planned && r.bathId === original.bathId && r.progressId === original.progressId)
      .sort((a, b) => b.allocationId - a.allocationId);
    if (planned.reduce((s, r) => s + r.qty, 0) < original.qty) continue;
    let left = original.qty;
    for (const row of planned) {
      if (left === 0) break;
      const take = Math.min(left, row.qty);
      row.qty -= take;
      left -= take;
    }
    rows = rows.filter((r) => !r.planned || r.qty > 0);
    rows.push({ ...original });
    releaseReason.delete(original.allocationId);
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
