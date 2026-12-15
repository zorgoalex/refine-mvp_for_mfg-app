import { describe, expect, it } from 'vitest';
import { planMdfAllocations, type MdfAllocationInput } from './mdf-ledger-allocation';
import { allocation, balance, bath, none } from './mdf-ledger.test-helpers';
import type { MdfLedgerAllocation } from './mdf-ledger-types';

const plan = (input: Partial<MdfAllocationInput>) => planMdfAllocations({
  balances: [], allocations: [], baths: [], quarantinedDetailIds: none, closedOrderIds: none, ...input,
});
/** Apply a plan to the allocation list (what the stage-4 executor does) — for the fixed-point property. */
function afterPlan(input: MdfAllocationInput, result: ReturnType<typeof planMdfAllocations>): MdfLedgerAllocation[] {
  const released = new Set(result.releases.map((r) => r.allocationId));
  let id = 9000;
  return [
    ...input.allocations.filter((a) => !released.has(a.allocationId)),
    ...result.reservations.map((r) => allocation({ allocationId: id++, ...r })),
  ];
}

describe('planMdfAllocations', () => {
  it('A.1: one detail ×1 in two baths, one piece sawn → exactly the oldest bath is ready', () => {
    const supply = balance({ detailId: 1, doneQty: 1 });
    const result = plan({ balances: [supply], baths: [bath('new', '2026-12-02T00:00:00Z', [[1, 1]]), bath('old', '2026-12-01T00:00:00Z', [[1, 1]])] });
    expect(result.readyBathIds).toEqual(['old']);
    expect(result.reservations).toEqual([{ bathId: 'old', progressId: supply.progressId, orderId: 1, detailId: 1, qty: 1 }]);
    expect(result.bathProgress.find((p) => p.bathId === 'new')).toEqual({ bathId: 'new', cut: 0, required: 1, ready: false });
  });

  it('A.2: detail ×2 from files A and B by one → both baths of one piece ready', () => {
    const result = plan({ balances: [balance({ detailId: 1, doneQty: 1, cardId: 'A' }), balance({ detailId: 1, doneQty: 1, cardId: 'B' })],
      baths: [bath('b1', '2026-12-01T00:00:00Z', [[1, 1]]), bath('b2', '2026-12-02T00:00:00Z', [[1, 1]])] });
    expect(result.readyBathIds).toEqual(['b1', 'b2']);
  });

  it('is all-or-nothing and counts what the bath already holds', () => {
    const d1 = balance({ detailId: 1, doneQty: 1 });
    const d2 = balance({ detailId: 2, doneQty: 0 });
    const result = plan({ balances: [d1, d2], baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 1], [2, 1]])] });
    expect(result.reservations).toEqual([]);
    expect(result.bathProgress).toEqual([{ bathId: 'b', cut: 1, required: 2, ready: false }]);
    const held = plan({ balances: [d1, { ...d2, doneQty: 1 }], allocations: [allocation({ allocationId: 1, progressId: d1.progressId, detailId: 1, bathId: 'b', qty: 1 })],
      baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 1], [2, 1]])] });
    expect(held.reservations).toEqual([{ bathId: 'b', progressId: d2.progressId, orderId: 1, detailId: 2, qty: 1 }]);
  });

  it('A.11: partial cut in a bath that is not ready → «1 / 2 (ожидает комплекта)»', () => {
    const result = plan({ balances: [balance({ detailId: 1, doneQty: 1 })], baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 2]])] });
    expect(result.bathProgress).toEqual([{ bathId: 'b', cut: 1, required: 2, ready: false }]);
  });

  it('A.13: a bath returned to `baths` gets no automatic reservation', () => {
    const result = plan({ balances: [balance({ detailId: 1, doneQty: 1 })], baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 1]], { autoReserveBlocked: true })] });
    expect(result.reservations).toEqual([]);
    expect(result.readyBathIds).toEqual([]);
  });

  it('round, rework, closed-generation and quarantined work never supplies a bath', () => {
    const baths = [bath('b', '2026-12-01T00:00:00Z', [[1, 1]])];
    for (const supply of [balance({ detailId: 1, doneQty: 1, roundId: 2 }), balance({ detailId: 1, doneQty: 1, isRework: true }),
      balance({ detailId: 1, doneQty: 1, membershipOpen: false }), balance({ detailId: 1, doneQty: 1, stage: 'laminated', cardKind: 'bath' })]) {
      expect(plan({ balances: [supply], baths }).reservations).toEqual([]);
    }
    expect(plan({ balances: [balance({ detailId: 1, doneQty: 1 })], baths, quarantinedDetailIds: new Set([1]) }).reservations).toEqual([]);
  });

  it('A.9 / R4.5: a mixed bath of an open and an issued order is ready by the open order\'s positions only', () => {
    const result = plan({ balances: [balance({ detailId: 1, doneQty: 1 })], closedOrderIds: new Set([2]),
      baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 1, 1], [2, 1, 2, false]])] });
    expect(result.readyBathIds).toEqual(['b']);
    expect(result.reservations).toHaveLength(1);
  });

  it('R4.5: two competing mixed baths with a closed co-owner; a closed owner\'s sawn work supplies nothing', () => {
    const closedSupply = balance({ detailId: 2, doneQty: 5, orderId: 2 });
    const result = plan({ balances: [balance({ detailId: 1, doneQty: 1 }), closedSupply], closedOrderIds: new Set([2]),
      baths: [bath('x', '2026-12-01T00:00:00Z', [[1, 1], [2, 1, 2, false]]), bath('y', '2026-12-02T00:00:00Z', [[1, 1], [2, 1, 2, false]])] });
    expect(result.readyBathIds).toEqual(['x']);
    expect(result.reservations.every((r) => r.progressId !== closedSupply.progressId)).toBe(true);
    // Reopened co-owner: its positions are demand again and need proven sawn work.
    const reopened = plan({ balances: [balance({ detailId: 1, doneQty: 1 })], baths: [bath('x', '2026-12-01T00:00:00Z', [[1, 1], [2, 1, 2]])] });
    expect(reopened.readyBathIds).toEqual([]);
  });

  it('R2.2: need 10 → 8 with a reservation of 10 releases 2 (row released whole, 8 reserved again for the same bath)', () => {
    const supply = balance({ detailId: 1, doneQty: 10 });
    const result = plan({ balances: [supply], allocations: [allocation({ allocationId: 1, progressId: supply.progressId, detailId: 1, bathId: 'b', qty: 10 })],
      baths: [bath('old', '2026-12-01T00:00:00Z', [[1, 2]]), bath('b', '2026-12-02T00:00:00Z', [[1, 8]])] });
    expect(result.releases).toEqual([{ allocationId: 1, bathId: 'b', progressId: supply.progressId, qty: 10, reason: 'BATH_NEED_DECREASED' }]);
    // The kept 8 never pass through the pool: the older bath gets only the 2 released pieces.
    expect(result.reservations).toEqual([
      { bathId: 'b', progressId: supply.progressId, orderId: 1, detailId: 1, qty: 8 },
      { bathId: 'old', progressId: supply.progressId, orderId: 1, detailId: 1, qty: 2 },
    ]);
  });

  it('R2.2: need 10 → 8 with 10 consumed keeps 10 (historical excess) and adds nothing', () => {
    const supply = balance({ detailId: 1, doneQty: 10 });
    const result = plan({ balances: [supply], allocations: [allocation({ allocationId: 1, progressId: supply.progressId, detailId: 1, bathId: 'b', qty: 10, state: 'consumed' })],
      baths: [bath('b', '2026-12-02T00:00:00Z', [[1, 8]])] });
    expect(result.releases).toEqual([]);
    expect(result.reservations).toEqual([]);
    expect(result.readyBathIds).toEqual(['b']);
  });

  it('a frozen bath keeps its reservations and gets nothing new', () => {
    const supply = balance({ detailId: 1, doneQty: 5 });
    const result = plan({ balances: [supply], allocations: [allocation({ allocationId: 1, progressId: supply.progressId, detailId: 1, bathId: 'f', qty: 3 })],
      baths: [bath('f', '2026-12-01T00:00:00Z', [[1, 1]], { frozen: true })] });
    expect(result.releases).toEqual([]);
    expect(result.reservations).toEqual([]);
  });

  it('an incomplete composition is a blocker and its reservations are not touched', () => {
    const supply = balance({ detailId: 1, doneQty: 1 });
    const result = plan({ balances: [supply], allocations: [allocation({ allocationId: 1, progressId: supply.progressId, detailId: 1, bathId: 'b', qty: 1 })],
      baths: [bath('b', '2026-12-01T00:00:00Z', [], { complete: false })] });
    expect(result.blockers).toEqual([{ code: 'INCOMPLETE_COMPOSITION', bathId: 'b' }]);
    expect(result.releases).toEqual([]);
  });

  it('reaches a fixed point with release of a neighbour: bath A loses the detail, bath B gets it; a second run changes nothing', () => {
    const supply = balance({ detailId: 1, doneQty: 1 });
    const input: MdfAllocationInput = { balances: [supply], quarantinedDetailIds: none, closedOrderIds: none,
      allocations: [allocation({ allocationId: 1, progressId: supply.progressId, detailId: 1, bathId: 'A', qty: 1 })],
      baths: [bath('A', '2026-12-01T00:00:00Z', [[2, 1]]), bath('B', '2026-12-02T00:00:00Z', [[1, 1]])] };
    const first = planMdfAllocations(input);
    expect(first.releases.map((r) => r.allocationId)).toEqual([1]);
    expect(first.readyBathIds).toEqual(['B']);
    const second = planMdfAllocations({ ...input, allocations: afterPlan(input, first) });
    expect(second.releases).toEqual([]);
    expect(second.reservations).toEqual([]);
  });

  it('is deterministic: the order of input baths and balances does not change the plan', () => {
    const balances = [balance({ detailId: 1, doneQty: 1, cardId: 'X' }), balance({ detailId: 1, doneQty: 1, cardId: 'Y' })];
    const baths = [bath('b1', '2026-12-01T00:00:00Z', [[1, 1]]), bath('b2', '2026-12-01T00:00:00Z', [[1, 1]]), bath('b3', '2026-12-01T00:00:00Z', [[1, 1]])];
    const forward = plan({ balances, baths });
    const reversed = plan({ balances: [...balances].reverse(), baths: [...baths].reverse() });
    expect(reversed).toEqual(forward);
    expect(forward.readyBathIds).toEqual(['b1', 'b2']);
  });

  it('property: Σ allocations of a balance never exceeds it, one piece goes to one bath', () => {
    let exercised = 0;
    for (let seed = 1; seed <= 60; seed++) {
      let state = seed;
      // Integer-safe LCG; the high bits are the random part.
      const random = (n: number) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return (state >>> 16) % n; };
      const balances = [1, 2, 3].map((detailId) => balance({ detailId, doneQty: random(4) }));
      const baths = Array.from({ length: 4 }, (_, i) => bath(`b${i}`, `2026-12-0${1 + random(3)}T00:00:00Z`,
        [1, 2, 3].filter(() => random(2) === 1).map((d) => [d, 1 + random(2)] as [number, number])));
      const result = plan({ balances, baths: baths.filter((b) => b.items.length) });
      exercised += result.reservations.length;
      for (const supply of balances) {
        expect(result.reservations.filter((r) => r.progressId === supply.progressId).reduce((s, r) => s + r.qty, 0)).toBeLessThanOrEqual(supply.doneQty);
      }
    }
    expect(exercised).toBeGreaterThan(20);
  });
  it('agy 2.1: a bath that lost part of its set gives back its other reserved pieces; an older or younger bath may take them', () => {
    const d1 = balance({ detailId: 1, doneQty: 1 });
    const d2 = balance({ detailId: 2, doneQty: 0 });
    const input: MdfAllocationInput = { balances: [d1, d2], quarantinedDetailIds: none, closedOrderIds: none,
      allocations: [allocation({ allocationId: 1, progressId: d1.progressId, detailId: 1, bathId: 'A', qty: 1 })],
      baths: [bath('A', '2026-12-01T00:00:00Z', [[1, 1], [2, 1]]), bath('B', '2026-12-02T00:00:00Z', [[1, 1]])] };
    const result = planMdfAllocations(input);
    expect(result.releases).toEqual([{ allocationId: 1, bathId: 'A', progressId: d1.progressId, qty: 1, reason: 'INCOMPLETE_SET' }]);
    expect(result.readyBathIds).toEqual(['B']);
    const again = planMdfAllocations({ ...input, allocations: afterPlan(input, result) });
    expect([again.releases, again.reservations]).toEqual([[], []]);
    expect(again.bathProgress).toEqual(result.bathProgress);
  });

  it('agy 2.2 / R4.5: reserved pieces of a co-owner whose order closed are released; consumed ones stay', () => {
    const open = balance({ detailId: 1, doneQty: 1 });
    const closed = balance({ detailId: 2, doneQty: 2, orderId: 2 });
    const result = plan({ balances: [open, closed], closedOrderIds: new Set([2]),
      allocations: [allocation({ allocationId: 1, progressId: open.progressId, detailId: 1, bathId: 'm', qty: 1 }),
        allocation({ allocationId: 2, progressId: closed.progressId, detailId: 2, orderId: 2, bathId: 'm', qty: 1 }),
        allocation({ allocationId: 3, progressId: closed.progressId, detailId: 2, orderId: 2, bathId: 'm', qty: 1, state: 'consumed' })],
      baths: [bath('m', '2026-12-01T00:00:00Z', [[1, 1, 1], [2, 2, 2, false]])] });
    expect(result.releases).toEqual([{ allocationId: 2, bathId: 'm', progressId: closed.progressId, qty: 1, reason: 'OWNER_CLOSED' }]);
    expect(result.readyBathIds).toEqual(['m']);
  });

  it('Codex 9: a returned bath (`autoReserveBlocked`) releases what it held and is not ready', () => {
    const supply = balance({ detailId: 1, doneQty: 1 });
    const result = plan({ balances: [supply], allocations: [allocation({ allocationId: 1, progressId: supply.progressId, detailId: 1, bathId: 'b', qty: 1 })],
      baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 1]], { autoReserveBlocked: true })] });
    expect(result.releases).toMatchObject([{ allocationId: 1, reason: 'AUTO_RESERVE_BLOCKED' }]);
    expect(result).toMatchObject({ readyBathIds: [], reservations: [] });
  });

  it('Codex 10: display progress is computed on the final state and survives re-planning', () => {
    const supply = balance({ detailId: 1, doneQty: 1 });
    const input: MdfAllocationInput = { balances: [supply], allocations: [], quarantinedDetailIds: none, closedOrderIds: none,
      baths: [bath('old', '2026-12-01T00:00:00Z', [[1, 2]]), bath('young', '2026-12-02T00:00:00Z', [[1, 1]])] };
    const first = planMdfAllocations(input);
    expect(first.readyBathIds).toEqual(['young']);
    expect(first.bathProgress.find((p) => p.bathId === 'old')).toEqual({ bathId: 'old', cut: 0, required: 2, ready: false });
    expect(planMdfAllocations({ ...input, allocations: afterPlan(input, first) }).bathProgress).toEqual(first.bathProgress);
  });
  it('xhigh 4: a set that cannot be completed releases first, so the older bath A (not the younger B) gets the pieces', () => {
    const x = balance({ detailId: 1, doneQty: 1 });
    const y = balance({ detailId: 2, doneQty: 1 });
    const z = balance({ detailId: 3, doneQty: 0 });
    const result = plan({ balances: [x, y, z],
      allocations: [allocation({ allocationId: 1, progressId: y.progressId, detailId: 2, bathId: 'C', qty: 1 })],
      baths: [bath('C', '2026-12-01T00:00:00Z', [[2, 1], [3, 1]]), bath('A', '2026-12-02T00:00:00Z', [[1, 1], [2, 1]]),
        bath('B', '2026-12-03T00:00:00Z', [[1, 1]])] });
    expect(result.releases).toMatchObject([{ allocationId: 1, bathId: 'C', reason: 'INCOMPLETE_SET' }]);
    expect(result.readyBathIds).toEqual(['A']);
  });
  it('xhigh-r2 4: availability changing mid-plan still gives the oldest completable baths priority (D and A, not B)', () => {
    const x = balance({ detailId: 1, doneQty: 1 });
    const y = balance({ detailId: 2, doneQty: 1 });
    const z = balance({ detailId: 3, doneQty: 1 });
    const input: MdfAllocationInput = { balances: [x, y, z], quarantinedDetailIds: none, closedOrderIds: none,
      allocations: [allocation({ allocationId: 1, progressId: y.progressId, detailId: 2, bathId: 'C', qty: 1 })],
      baths: [bath('D', '2026-12-01T00:00:00Z', [[3, 1]]), bath('C', '2026-12-02T00:00:00Z', [[2, 1], [3, 1]]),
        bath('A', '2026-12-03T00:00:00Z', [[1, 1], [2, 1]]), bath('B', '2026-12-04T00:00:00Z', [[1, 1]])] };
    const result = planMdfAllocations(input);
    expect(result.readyBathIds).toEqual(['D', 'A']);
    const again = planMdfAllocations({ ...input, allocations: afterPlan(input, result) });
    expect([again.releases, again.reservations]).toEqual([[], []]);
  });

  it('a partial set released and re-taken by the same bath from the same balance stays put (no churn)', () => {
    const y = balance({ detailId: 2, doneQty: 1 });
    const z = balance({ detailId: 3, doneQty: 1 });
    const result = plan({ balances: [y, z], allocations: [allocation({ allocationId: 1, progressId: y.progressId, detailId: 2, bathId: 'C', qty: 1 })],
      baths: [bath('C', '2026-12-01T00:00:00Z', [[2, 1], [3, 1]])] });
    expect(result.releases).toEqual([]);
    expect(result.reservations).toEqual([{ bathId: 'C', progressId: z.progressId, orderId: 1, detailId: 3, qty: 1 }]);
  });
});
