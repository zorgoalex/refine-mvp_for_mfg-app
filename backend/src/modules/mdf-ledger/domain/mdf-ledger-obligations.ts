import { createHash } from 'node:crypto';
import { isSupplyBalance, planMdfAllocations, type MdfAllocationBlocker, type MdfBathProgress } from './mdf-ledger-allocation';
import { activeWholeOrderQty, positionalCut, type MdfWholeOrderDeclaration } from './mdf-ledger-coverage';
import {
  assertPieces, compareText, type MdfAllocationState, type MdfBathSnapshot, type MdfLedgerAllocation, type MdfLedgerBalance,
} from './mdf-ledger-types';

export interface MdfObligationInput {
  /** Allocations before the command (released rows are ignored). */
  allocations: readonly MdfLedgerAllocation[];
  /** Balances AFTER the command's own changes (done_qty, closed memberships), including the `laminated` balances of
   * every bath in `baths`: lamination consistency is checked against them. */
  balances: readonly MdfLedgerBalance[];
  /** Selected baths AFTER the command (composition, frozen, auto-reserve block, episode). */
  baths: readonly MdfBathSnapshot[];
  /** The command's own balance changes (before → after is in `balances`): owners and previous quantities enter the
   * affected owners and the digest even when no allocation moves. */
  balanceChanges: ReadonlyArray<{ progressId: number; orderId: number; previousDone: number; version?: number }>;
  /** Baths whose selected cut result disappears in this command, with their state BEFORE it. */
  removedBaths: ReadonlyArray<{
    bathId: string;
    frozen: boolean;
    /** It had laminated work (a positive laminated balance or consumed pieces) BEFORE the command. */
    laminated: boolean;
    /** Owners of its previous composition (co-owners are affected even without allocations). */
    ownerOrderIds: readonly number[];
  }>;
  /** «Весь заказ» declarations AFTER the command, by order (open and closed). */
  wholeOrder: ReadonlyMap<number, readonly MdfWholeOrderDeclaration[]>;
  quarantinedDetailIds: ReadonlySet<number>;
  closedOrderIds: ReadonlySet<number>;
  /** Lamination return of these baths: `consumed` → `reserved` (bath keeps its set) or → `released`. */
  laminationReturns?: ReadonlyArray<{ bathId: string; to: 'reserved' | 'released' }>;
  /** Lamination confirmation of these baths: their full set `reserved` → `consumed`. */
  laminationConfirmBathIds?: readonly string[];
  /** Orders reopened by this command (R4.5): historical lamination of their positions in a bath is attributed to the
   * proven supply the allocator reserves (reserved → consumed up to the laminated balance). Positions without proof
   * must be quarantined (`reopened_without_proof`) by the caller. */
  reopenedOrderIds?: ReadonlySet<number>;
  /** Baths whose lamination is attributed in this command (the shadow reconstructor's laminated baths, stage 3 R2.3):
   * like a reopened owner, their laminated balance takes proven supply BEFORE the allocator, oldest bath first, per
   * position, independently of the rest of the set; what stays unproven is the caller's `unattributed_lamination`. */
  laminationAttributionBathIds?: readonly string[];
  /** Details whose quarantine opens or is resolved in this command: their supply joins or leaves the pool. */
  quarantineChangedDetailIds?: ReadonlySet<number>;
  /** Baths that were ready before the command: a readiness change makes all their owners affected. */
  previouslyReadyBathIds: readonly string[];
  /** Orders crossing the open/closed boundary in this command (closed, reopened): their positions join or leave bath
   * demand, so every owner of a bath holding them is affected (matrix §6.4) even when nothing else moves. */
  statusChangedOrderIds?: ReadonlySet<number>;
}

export type MdfObligationConflict =
  | { code: 'CONSUMED_SUPPLY_REVOKED'; progressId: number; detailId: number; bathId: string }
  | { code: 'LAMINATED_BATH_REPLACED'; bathId: string }
  | { code: 'FROZEN_BATH_OBLIGATION'; bathId: string }
  | { code: 'BATH_NOT_READY'; bathId: string }
  | { code: 'LAMINATION_INCONSISTENT'; bathId: string; detailId: number; consumed: number; laminated: number }
  /** One command may not both reattribute and confirm/return lamination of the same bath × position: the SQL
   * conservation check of a reattribution compares the pair's whole consumed sum. Split the command. */
  | { code: 'REATTRIBUTION_WITH_LAMINATION_CHANGE'; bathId: string; detailId: number };

/** The SQL transition flag (`mdf_ledger.op`) the executor sets for the change. */
export type MdfLedgerOp = 'none' | 'lamination_confirm' | 'return' | 'reattribute';

export interface MdfAllocationTransition {
  /** Existing row id, or a negative `tempAllocationId` of a row inserted by this plan (applied after the inserts). */
  allocationId: number;
  from: Exclude<MdfAllocationState, 'released'>;
  to: MdfAllocationState;
  op: MdfLedgerOp;
  reason: string;
}
export interface MdfAllocationInsert {
  /** Temporary id; a later transition of the same row (e.g. lamination confirmation) refers to it. */
  tempAllocationId: number;
  bathId: string; progressId: number; orderId: number; detailId: number; qty: number;
  state: 'reserved' | 'consumed';
  op: MdfLedgerOp;
  reason: string;
}
export interface MdfBalanceUpdate { progressId: number; doneQty: number }
/** A «весь заказ» supply row the executor must create (temporary negative id until insert). */
export interface MdfBalanceCreate { tempProgressId: number; orderId: number; detailId: number; doneQty: number }
/** Registered before a `reattribute` change (R3.5/R4.8): Σ consumed of the pair before the command. */
export interface MdfReattributionPair { bathId: string; detailId: number; consumedBefore: number }

/** Executor order: (1) `balanceCreates`, `balanceUpdates` that raise a balance; (2) `reattributionPairs` registration;
 * (3) transitions of existing rows (positive ids, ascending); (4) `inserts` in order; (5) transitions of inserted rows
 * (negative temp ids, in insert order); (6) `balanceUpdates` that lower a balance (deferred checks run at commit). */
export interface MdfObligationPlan {
  balanceUpdates: MdfBalanceUpdate[];
  balanceCreates: MdfBalanceCreate[];
  transitions: MdfAllocationTransition[];
  inserts: MdfAllocationInsert[];
  reattributionPairs: MdfReattributionPair[];
  readyBathIds: string[];
  bathProgress: MdfBathProgress[];
  blockers: MdfAllocationBlocker[];
  affectedOrderIds: number[];
  conflicts: MdfObligationConflict[];
  /** Binds the preview to the plan AND to the state it was computed from (allocation versions, episodes, compositions). */
  digest: string;
}

interface Row {
  id: number; progressId: number; orderId: number; detailId: number; bathId: string; qty: number;
  state: 'reserved' | 'consumed'; op: MdfLedgerOp; reason: string; inserted: boolean;
  /** For an inserted row: how it is inserted (a later confirmation is a separate transition). */
  insertState?: 'reserved' | 'consumed'; insertOp?: MdfLedgerOp; insertReason?: string;
}

/** Every ledger write of a command goes through this plan before its first write (target plan §3.3).
 * Non-empty `conflicts` → the command answers 409 and writes nothing. */
export function planMdfObligations(input: MdfObligationInput): MdfObligationPlan {
  const conflicts: MdfObligationConflict[] = [];
  const balanceUpdates: MdfBalanceUpdate[] = [];
  const balanceCreates: MdfBalanceCreate[] = [];
  const frozen = new Set([...input.baths.filter((b) => b.frozen).map((b) => b.bathId),
    ...input.removedBaths.filter((b) => b.frozen).map((b) => b.bathId)]);
  const removed = new Set(input.removedBaths.map((b) => b.bathId));
  const returns = new Map((input.laminationReturns ?? []).map((r) => [r.bathId, r.to]));

  if (new Set(input.balances.map((b) => b.progressId)).size !== input.balances.length) throw new Error('DUPLICATE_BALANCE');
  let nextTempProgressId = Math.min(0, ...input.balances.map((b) => b.progressId)) - 1;
  // 1. «Весь заказ» supply rows: max(0, W_active − Σ positional of the SAME owner); a row whose detail left the order → 0.
  const balances = input.balances.map((b) => ({ ...b }));
  const orderRows = balances.filter((b) => b.cardKind === 'order' && b.stage === 'cut' && b.membershipOpen
    && b.roundId === null && !b.isRework);
  const pairs = new Map<string, { orderId: number; detailId: number }>();
  for (const [orderId, declarations] of input.wholeOrder) {
    for (const d of declarations) pairs.set(`${orderId}|${d.detailId}`, { orderId, detailId: d.detailId });
  }
  for (const row of orderRows) pairs.set(`${row.cardId}|${row.detailId}`, { orderId: Number(row.cardId), detailId: row.detailId });
  for (const { orderId, detailId } of [...pairs.values()].sort((a, b) => a.orderId - b.orderId || a.detailId - b.detailId)) {
    const declared = activeWholeOrderQty(input.wholeOrder.get(orderId) ?? [], detailId);
    const own = balances.filter((b) => b.orderId === orderId);
    const row = orderRows.find((b) => b.cardId === String(orderId) && b.detailId === detailId);
    const target = row && row.orderId !== orderId ? 0 : Math.max(0, declared - positionalCut(own, detailId));
    if (row) {
      if (row.doneQty !== target) { row.doneQty = target; balanceUpdates.push({ progressId: row.progressId, doneQty: target }); }
    } else if (target > 0) {
      const tempProgressId = nextTempProgressId--;
      balanceCreates.push({ tempProgressId, orderId, detailId, doneQty: target });
      balances.push({ progressId: tempProgressId, cardKind: 'order', cardId: String(orderId), detailId, orderId,
        scope: 'position', membershipGeneration: 1, membershipOpen: true, stage: 'cut', roundId: null, isRework: false,
        doneQty: target });
    }
  }
  const byId = new Map(balances.map((b) => [b.progressId, b]));

  // Working copy of the live allocations.
  const initial = input.allocations.filter((a) => a.state !== 'released');
  let rows: Row[] = initial.map((a) => ({ id: a.allocationId, progressId: a.progressId, orderId: a.orderId, detailId: a.detailId,
    bathId: a.bathId, qty: assertPieces(a.qty), state: a.state as Row['state'], op: 'none', reason: '', inserted: false }));
  const consumedBefore = new Map<string, number>();
  for (const r of rows.filter((x) => x.state === 'consumed')) {
    consumedBefore.set(`${r.bathId}|${r.detailId}`, (consumedBefore.get(`${r.bathId}|${r.detailId}`) ?? 0) + r.qty);
  }
  const transitions = new Map<number, MdfAllocationTransition>();
  let nextTemp = -1_000_000;
  const original = new Map(rows.map((r) => [r.id, r.state]));
  const release = (row: Row, op: MdfLedgerOp, reason: string) => {
    rows = rows.filter((r) => r !== row);
    // A piece returned from lamination earlier in this plan is released under the same `return` flag.
    const effective: MdfLedgerOp = op === 'none' && row.op === 'return' ? 'return' : op;
    if (!row.inserted) transitions.set(row.id, { allocationId: row.id, from: original.get(row.id)!, to: 'released', op: effective, reason });
  };
  const insert = (from: Row, progressId: number, qty: number, state: Row['state'], op: MdfLedgerOp, reason: string) => {
    rows.push({ ...from, id: nextTemp--, progressId, orderId: byId.get(progressId)?.orderId ?? from.orderId, qty, state, op, reason,
      inserted: true, insertState: state, insertOp: op, insertReason: reason });
  };
  const used = (progressId: number) => rows.filter((r) => r.progressId === progressId).reduce((s, r) => s + r.qty, 0);

  // 2. Lamination returns: consumed → reserved | released (op `return`). A frozen bath cannot change.
  for (const [bathId, to] of [...returns].sort(([a], [b]) => compareText(a, b))) {
    if (frozen.has(bathId)) { conflicts.push({ code: 'FROZEN_BATH_OBLIGATION', bathId }); continue; }
    for (const row of rows.filter((r) => r.bathId === bathId && r.state === 'consumed')) {
      if (to === 'released') release(row, 'return', 'LAMINATION_RETURNED');
      else {
        row.state = 'reserved'; row.op = 'return'; row.reason = 'LAMINATION_RETURNED';
        if (!row.inserted) transitions.set(row.id, { allocationId: row.id, from: 'consumed', to: 'reserved', op: 'return', reason: 'LAMINATION_RETURNED' });
      }
    }
  }

  // 3. Removed baths (matrix §6.2): a frozen bath cannot be replaced or hidden at all; a laminated one (consumed pieces
  //    or a positive laminated balance left) needs a lamination return first; otherwise its reserved pieces go back.
  for (const { bathId, laminated: wasLaminated } of [...input.removedBaths].sort((a, b) => compareText(a.bathId, b.bathId))) {
    if (frozen.has(bathId)) { conflicts.push({ code: 'FROZEN_BATH_OBLIGATION', bathId }); continue; }
    const laminatedLeft = balances.some((b) => b.cardKind === 'bath' && b.cardId === bathId && b.stage === 'laminated'
      && b.membershipOpen && !b.isRework && b.doneQty > 0);
    if ((wasLaminated && !returns.has(bathId)) || laminatedLeft || rows.some((r) => r.bathId === bathId && r.state === 'consumed')) {
      conflicts.push({ code: 'LAMINATED_BATH_REPLACED', bathId }); continue;
    }
    for (const row of rows.filter((r) => r.bathId === bathId).sort((x, y) => x.id - y.id)) release(row, 'none', 'BATH_REMOVED');
  }

  // 4. Balances below what they supply. Only the «весь заказ» row is a recalculation: its pieces move, split if needed,
  //    to other free supply of the same position for the SAME bath (consumed → op `reattribute`). Any other deficit
  //    (return of a card, a position leaving it, an incompatible edit) releases reserved pieces; consumed pieces need a
  //    lamination return first (matrix §6.3); a frozen bath's piece → conflict.
  const positional = (b: MdfLedgerBalance) => b.cardKind !== 'order' && b.stage === 'cut' && b.membershipOpen
    && b.roundId === null && !b.isRework;
  for (const balance of [...balances].sort((x, y) => x.progressId - y.progressId)) {
    let deficit = used(balance.progressId) - (balance.membershipOpen ? balance.doneQty : 0);
    if (deficit <= 0) continue;
    const recalculation = balance.cardKind === 'order';
    // Targets: exactly the positional work that shrank the «весь заказ» row (same predicate as positionalCut), even in
    // quarantine or of a closed owner — an existing piece keeps its bath, only NEW supply is barred there.
    const targets = (row: Row) => (recalculation ? balances.filter((b) => b.progressId !== balance.progressId
      && b.detailId === row.detailId && b.orderId === row.orderId && positional(b)).sort((x, y) => x.progressId - y.progressId) : []);
    const room = (row: Row) => targets(row).reduce((s, b) => s + Math.max(0, b.doneQty - used(b.progressId)), 0);
    const settle = (row: Row, move: number) => {
      const op: MdfLedgerOp = row.state === 'consumed' ? 'reattribute' : 'none';
      if (room(row) >= move) {
        const spread = targets(row);
        release(row, op, 'REATTRIBUTED');
        if (row.qty > move) insert(row, row.progressId, row.qty - move, row.state, op, 'REATTRIBUTED_KEPT');
        let left = move;
        for (const target of spread) {
          const take = Math.min(left, Math.max(0, target.doneQty - used(target.progressId)));
          if (take === 0) continue;
          insert(row, target.progressId, take, row.state, op, 'REATTRIBUTED');
          left -= take;
          if (left === 0) break;
        }
      } else if (frozen.has(row.bathId)) {
        conflicts.push({ code: 'FROZEN_BATH_OBLIGATION', bathId: row.bathId });
      } else if (row.state === 'consumed') {
        conflicts.push({ code: 'CONSUMED_SUPPLY_REVOKED', progressId: balance.progressId, detailId: row.detailId, bathId: row.bathId });
      } else {
        release(row, 'none', 'SUPPLY_REVOKED');
        if (row.qty > move) insert(row, row.progressId, row.qty - move, 'reserved', 'none', 'SUPPLY_REVOKED_KEPT');
      }
    };
    // Protected pieces (frozen bath, consumed) move only for the part ordinary reservations cannot absorb, and they get
    // the replacement room first; ordinary reservations then take what is left or are released (newest first).
    const own = rows.filter((r) => r.progressId === balance.progressId);
    const ordinary = own.filter((r) => r.state === 'reserved' && !frozen.has(r.bathId)).sort((x, y) => y.id - x.id);
    const isProtected = (r: Row) => r.state === 'consumed' || frozen.has(r.bathId);
    const tier = (r: Row) => (r.state === 'consumed' ? 1 : 0);
    const guarded = own.filter(isProtected).sort((x, y) => tier(x) - tier(y) || y.id - x.id);
    let protectedNeed = Math.max(0, deficit - ordinary.reduce((s, r) => s + r.qty, 0));
    for (const row of guarded) {
      if (protectedNeed <= 0) break;
      const move = Math.min(protectedNeed, row.qty);
      settle(row, move);
      protectedNeed -= move;
      deficit -= move;
    }
    for (const row of ordinary) {
      if (deficit <= 0) break;
      const move = Math.min(deficit, row.qty);
      settle(row, move);
      deficit -= move;
    }
  }

  // 5. A frozen bath keeps its obligations: a composition below what it holds is a conflict, not a release.
  for (const bath of input.baths.filter((b) => b.frozen)) {
    const need = new Map<number, number>();
    for (const item of bath.items) need.set(item.detailId, (need.get(item.detailId) ?? 0) + assertPieces(item.quantity));
    // Historical consumed excess is allowed (R2.2); reserved pieces beyond what is still needed are not.
    const reserved = new Map<number, number>();
    const consumed = new Map<number, number>();
    for (const r of rows.filter((x) => x.bathId === bath.bathId)) {
      const map = r.state === 'reserved' ? reserved : consumed;
      map.set(r.detailId, (map.get(r.detailId) ?? 0) + r.qty);
    }
    if (!bath.complete || [...reserved].some(([detailId, qty]) =>
      qty > Math.max(0, (need.get(detailId) ?? 0) - (consumed.get(detailId) ?? 0)))) {
      conflicts.push({ code: 'FROZEN_BATH_OBLIGATION', bathId: bath.bathId });
    }
  }

  // 5b. Reopened owner (R4.5, target plan §7): already laminated baths claim proven supply BEFORE the allocator hands
  //     free supply out (oldest bath first): historical lamination of a reopened owner's position becomes consumption of
  //     the bath's own reservations, then of free proven supply (reserved insert + `lamination_confirm`). What stays
  //     unproven is the caller's `reopened_without_proof` quarantine; otherwise step 8 reports it.
  const selected = input.baths.filter((b) => !removed.has(b.bathId));
  const byAge = [...selected].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || compareText(a.bathId, b.bathId));
  const byBath = new Map(selected.map((b) => [b.bathId, b]));
  const attribute = (row: Row) => {
    row.state = 'consumed';
    transitions.set(row.id, { allocationId: row.id, from: 'reserved', to: 'consumed', op: 'lamination_confirm', reason: 'REOPENED_ATTRIBUTED' });
  };
  const attributionBaths = new Set(input.laminationAttributionBathIds ?? []);
  const attributable = (bath: MdfBathSnapshot, orderId: number) =>
    (input.reopenedOrderIds?.has(orderId) || attributionBaths.has(bath.bathId)) && !input.closedOrderIds.has(orderId);
  for (const bath of byAge) {
    const items = [...new Map(bath.items.filter((i) => attributable(bath, i.orderId) && i.orderOpen
      && !input.quarantinedDetailIds.has(i.detailId)).map((i) => [i.detailId, i])).values()].sort((a, b) => a.detailId - b.detailId);
    for (const item of items) {
      const lam = balances.filter((b) => b.cardKind === 'bath' && b.cardId === bath.bathId && b.detailId === item.detailId
        && b.stage === 'laminated' && b.membershipOpen && !b.isRework && b.roundId === null).reduce((s, b) => s + b.doneQty, 0);
      const consumedNow = rows.filter((r) => r.bathId === bath.bathId && r.detailId === item.detailId && r.state === 'consumed')
        .reduce((s, r) => s + r.qty, 0);
      // Up to the CURRENT demand of the position (R2.2): lamination above it is historical excess, never a new reserve.
      const need = bath.items.filter((i) => i.detailId === item.detailId).reduce((s, i) => s + i.quantity, 0);
      let gap = Math.min(lam, need) - consumedNow;
      if (gap <= 0) continue;
      if (bath.frozen) { conflicts.push({ code: 'FROZEN_BATH_OBLIGATION', bathId: bath.bathId }); continue; }
      for (const row of rows.filter((r) => r.bathId === bath.bathId && r.detailId === item.detailId && r.state === 'reserved')
        .sort((x, y) => x.id - y.id)) {
        if (gap <= 0) break;
        if (row.qty > gap) {
          release(row, 'none', 'REOPENED_SPLIT');
          insert(row, row.progressId, row.qty - gap, 'reserved', 'none', 'REOPENED_SPLIT');
          insert(row, row.progressId, gap, 'reserved', 'none', 'REOPENED_ATTRIBUTED');
          attribute(rows[rows.length - 1]!);
          gap = 0;
        } else { attribute(row); gap -= row.qty; }
      }
      for (const supply of balances.filter((b) => b.detailId === item.detailId && b.orderId === item.orderId
        && isSupplyBalance(b, input.quarantinedDetailIds, input.closedOrderIds)).sort((x, y) => x.progressId - y.progressId)) {
        if (gap <= 0) break;
        const take = Math.min(gap, Math.max(0, supply.doneQty - used(supply.progressId)));
        if (take === 0) continue;
        rows.push({ id: nextTemp--, progressId: supply.progressId, orderId: item.orderId, detailId: item.detailId, bathId: bath.bathId,
          qty: take, state: 'reserved', op: 'none', reason: 'REOPENED_ATTRIBUTED', inserted: true,
          insertState: 'reserved', insertOp: 'none', insertReason: 'REOPENED_ATTRIBUTED' });
        attribute(rows[rows.length - 1]!);
        gap -= take;
      }
      // A laminated bath takes a piece another, unlaminated and not frozen, bath only reserved (codex/agy r5-1): the
      // lamination is a physical fact, a reservation is not. Youngest reservations first; the rest of a split row stays.
      const holders = rows.filter((r) => r.state === 'reserved' && r.bathId !== bath.bathId && !frozen.has(r.bathId)
        && r.detailId === item.detailId && r.orderId === item.orderId)
        .sort((x, y) => (Date.parse(byBath.get(y.bathId)?.createdAt ?? '') || 0) - (Date.parse(byBath.get(x.bathId)?.createdAt ?? '') || 0)
          || compareText(y.bathId, x.bathId) || y.id - x.id);
      for (const row of holders) {
        if (gap <= 0) break;
        const take = Math.min(gap, row.qty);
        release(row, 'none', 'LAMINATION_PREEMPTED');
        if (row.qty > take) insert(row, row.progressId, row.qty - take, 'reserved', 'none', 'LAMINATION_PREEMPTED');
        insert({ ...row, bathId: bath.bathId }, row.progressId, take, 'reserved', 'none', 'REOPENED_ATTRIBUTED');
        attribute(rows[rows.length - 1]!);
        gap -= take;
      }
    }
  }

  // 6. The allocator to its fixed point on the resulting state.
  const allocation = planMdfAllocations({
    balances: [...byId.values()], baths: selected, quarantinedDetailIds: input.quarantinedDetailIds,
    closedOrderIds: input.closedOrderIds,
    allocations: rows.map((r) => ({ allocationId: r.id, progressId: r.progressId, orderId: r.orderId, detailId: r.detailId,
      bathId: r.bathId, qty: r.qty, state: r.state })),
  });
  for (const r of allocation.releases) release(rows.find((x) => x.id === r.allocationId)!, 'none', r.reason);
  for (const r of allocation.reservations) {
    rows.push({ id: nextTemp--, ...r, state: 'reserved', op: 'none', reason: 'RESERVED', inserted: true,
      insertState: 'reserved', insertOp: 'none', insertReason: 'RESERVED' });
  }

  // 7. Lamination confirmation: the full open-order set, reserved → consumed.
  for (const bathId of [...(input.laminationConfirmBathIds ?? [])].sort(compareText)) {
    if (frozen.has(bathId)) { conflicts.push({ code: 'FROZEN_BATH_OBLIGATION', bathId }); continue; }
    if (!allocation.readyBathIds.includes(bathId)) { conflicts.push({ code: 'BATH_NOT_READY', bathId }); continue; }
    for (const row of rows.filter((r) => r.bathId === bathId && r.state === 'reserved')) {
      row.state = 'consumed'; row.op = 'lamination_confirm'; row.reason = 'LAMINATION_CONFIRMED';
      // SQL inserts only `reserved` here; a row inserted by this plan is confirmed by a transition on its temp id.
      transitions.set(row.id, { allocationId: row.id, from: 'reserved', to: 'consumed', op: 'lamination_confirm', reason: 'LAMINATION_CONFIRMED' });
    }
  }

  // 8. Σ consumed of a bath and position = its `laminated` balance (outside quarantine), target plan §2/§6.
  for (const bath of selected) {
    const details = new Set([...rows.filter((r) => r.bathId === bath.bathId && r.state === 'consumed').map((r) => r.detailId),
      ...balances.filter((b) => b.cardKind === 'bath' && b.cardId === bath.bathId && b.stage === 'laminated' && b.membershipOpen
        && !b.isRework && b.roundId === null && b.doneQty > 0).map((b) => b.detailId)]);
    const closedItems = new Set(bath.items.filter((i) => !i.orderOpen || input.closedOrderIds.has(i.orderId)).map((i) => i.detailId));
    for (const detailId of [...details].sort((a, b) => a - b)) {
      if (input.quarantinedDetailIds.has(detailId)) continue;
      const consumed = rows.filter((r) => r.bathId === bath.bathId && r.detailId === detailId && r.state === 'consumed').reduce((s, r) => s + r.qty, 0);
      const laminated = balances.filter((b) => b.cardKind === 'bath' && b.cardId === bath.bathId && b.detailId === detailId
        && b.stage === 'laminated' && b.membershipOpen && !b.isRework && b.roundId === null).reduce((s, b) => s + b.doneQty, 0);
      // A closed co-owner's position supplies nothing (R4.5): its lamination may be historical, only overspend is wrong.
      // A reopened owner's lamination above the current demand is historical excess (R2.2): consumed = min(laminated, demand).
      const demand = bath.items.filter((i) => i.detailId === detailId).reduce((s, i) => s + i.quantity, 0);
      const reopened = bath.items.some((i) => i.detailId === detailId && (input.reopenedOrderIds?.has(i.orderId) || attributionBaths.has(bath.bathId)));
      const expected = reopened ? Math.min(laminated, demand) : laminated;
      if (closedItems.has(detailId) ? consumed > laminated : consumed !== expected) conflicts.push({ code: 'LAMINATION_INCONSISTENT', bathId: bath.bathId, detailId, consumed, laminated });
    }
  }

  const inserts: MdfAllocationInsert[] = rows.filter((r) => r.inserted).map((r) => ({ tempAllocationId: r.id, bathId: r.bathId,
    progressId: r.progressId, orderId: r.orderId, detailId: r.detailId, qty: r.qty, state: r.insertState!, op: r.insertOp!,
    reason: r.insertReason! }));
  const insertedIds = new Set(inserts.map((i) => i.tempAllocationId));
  for (const [id] of transitions) if (id < 0 && !insertedIds.has(id)) transitions.delete(id);
  const rowOf = (id: number): { bathId: string; detailId: number; orderId: number } =>
    initial.find((a) => a.allocationId === id) ?? inserts.find((i) => i.tempAllocationId === id)!;
  const reattributionPairs = new Map<string, MdfReattributionPair>();
  const laminationChanged = new Set([...transitions.values()].filter((c) => c.op === 'lamination_confirm' || c.op === 'return')
    .map((c) => { const r = rowOf(c.allocationId); return `${r.bathId}|${r.detailId}`; }));
  for (const change of [...transitions.values(), ...inserts]) {
    if (change.op !== 'reattribute') continue;
    const row = 'allocationId' in change ? rowOf(change.allocationId) : change;
    const key = `${row.bathId}|${row.detailId}`;
    reattributionPairs.set(key, { bathId: row.bathId, detailId: row.detailId, consumedBefore: consumedBefore.get(key) ?? 0 });
  }
  for (const pair of reattributionPairs.values()) {
    if (laminationChanged.has(`${pair.bathId}|${pair.detailId}`)) {
      conflicts.push({ code: 'REATTRIBUTION_WITH_LAMINATION_CHANGE', bathId: pair.bathId, detailId: pair.detailId });
    }
  }
  // Every owner of a touched bath is affected (co-owners of a mixed bath see its readiness change).
  const touchedBaths = new Set([...inserts.map((i) => i.bathId), ...[...transitions.values()].map((t) => rowOf(t.allocationId).bathId)]);
  const owners = new Set<number>([...inserts.map((i) => i.orderId), ...[...transitions.values()].map((t) => rowOf(t.allocationId).orderId),
    ...balanceCreates.map((c) => c.orderId), ...balanceUpdates.map((u) => byId.get(u.progressId)!.orderId),
    ...input.balanceChanges.map((c) => c.orderId)]);
  for (const bath of input.baths) if (touchedBaths.has(bath.bathId)) for (const item of bath.items) owners.add(item.orderId);
  for (const a of initial) if (touchedBaths.has(a.bathId)) owners.add(a.orderId);
  for (const bath of input.removedBaths) for (const orderId of bath.ownerOrderIds) owners.add(orderId);
  // Readiness changed without any row moving (e.g. a co-owner reopened into quarantine): all owners of that bath.
  const wasReady = new Set(input.previouslyReadyBathIds);
  const boundary = new Set([...(input.statusChangedOrderIds ?? []), ...(input.reopenedOrderIds ?? [])]);
  // Details whose supply changed in this command: a bath holding them may change its displayed progress even when its
  // readiness does not (all-or-nothing), so all its co-owners are affected.
  // Allocation moves change free supply too (a release in one bath shows as progress in another).
  const changedDetails = new Set([...input.balanceChanges.map((c) => byId.get(c.progressId)?.detailId),
    ...balanceUpdates.map((u) => byId.get(u.progressId)?.detailId), ...balanceCreates.map((c) => c.detailId),
    ...inserts.map((i) => i.detailId), ...[...transitions.values()].map((c) => rowOf(c.allocationId).detailId),
    ...(input.quarantineChangedDetailIds ?? [])]
    .filter((id): id is number => id !== undefined));
  for (const bath of selected) {
    if (wasReady.has(bath.bathId) !== allocation.readyBathIds.includes(bath.bathId)
      || bath.items.some((i) => boundary.has(i.orderId) || changedDetails.has(i.detailId))) {
      for (const item of bath.items) owners.add(item.orderId);
    }
  }

  const plan = {
    balanceUpdates, balanceCreates,
    // Existing rows first (ascending id), then rows inserted by this plan (their temp ids, in insert order).
    transitions: [...transitions.values()].sort((a, b) => (a.allocationId < 0) === (b.allocationId < 0)
      ? (a.allocationId < 0 ? b.allocationId - a.allocationId : a.allocationId - b.allocationId) : a.allocationId < 0 ? 1 : -1),
    inserts,
    reattributionPairs: [...reattributionPairs.values()].sort((a, b) => compareText(a.bathId, b.bathId) || a.detailId - b.detailId),
    readyBathIds: allocation.readyBathIds, bathProgress: allocation.bathProgress, blockers: allocation.blockers,
    affectedOrderIds: [...owners].sort((a, b) => a - b),
    // Canonical order: the plan and its digest do not depend on the order of input baths.
    conflicts: [...new Map(conflicts.map((c) => [JSON.stringify(c), c])).entries()].sort(([a], [b]) => compareText(a, b)).map(([, c]) => c),
  };
  const basis = {
    allocations: initial.map((a) => [a.allocationId, a.state, a.qty, a.progressId, a.bathId, a.version ?? null])
      .sort((a, b) => (a[0] as number) - (b[0] as number)),
    balances: input.balances.map((b) => [b.progressId, b.doneQty, b.membershipOpen, b.orderId]).sort((a, b) => (a[0] as number) - (b[0] as number)),
    baths: [...input.baths].sort((a, b) => compareText(a.bathId, b.bathId)).map((b) => [b.bathId, b.complete, b.frozen,
      b.episodeId ?? null, b.autoReserveBlocked, b.items.map((i) => [i.orderId, i.detailId, i.quantity, i.orderOpen])
        .sort((x, y) => (x[1] as number) - (y[1] as number) || (x[0] as number) - (y[0] as number))]),
    removedBaths: [...input.removedBaths].sort((a, b) => compareText(a.bathId, b.bathId))
      .map((b) => [b.bathId, b.frozen, b.laminated, [...b.ownerOrderIds].sort((x, y) => x - y)]),
    reopened: [...(input.reopenedOrderIds ?? [])].sort((a, b) => a - b),
    attribution: [...attributionBaths].sort(compareText),
    previouslyReady: [...wasReady].sort(compareText),
    quarantineChanged: [...(input.quarantineChangedDetailIds ?? [])].sort((a, b) => a - b),
    statusChanged: [...boundary].sort((a, b) => a - b),
    balanceChanges: [...input.balanceChanges].map((c) => [c.progressId, c.orderId, c.previousDone, c.version ?? null])
      .sort((a, b) => (a[0] as number) - (b[0] as number)),
  };
  return { ...plan, digest: createHash('sha256').update(JSON.stringify({ plan, basis })).digest('hex') };
}
