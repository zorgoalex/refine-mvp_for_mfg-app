import { describe, expect, it } from 'vitest';
import { planMdfObligations, type MdfObligationInput } from './mdf-ledger-obligations';
import { applyConfirmation } from './mdf-ledger-progress';
import { allocation, balance, bath, none } from './mdf-ledger.test-helpers';

const plan = (input: Partial<MdfObligationInput>) => planMdfObligations({
  allocations: [], balances: [], balanceChanges: [], baths: [], removedBaths: [], wholeOrder: new Map(), quarantinedDetailIds: none,
  closedOrderIds: none, previouslyReadyBathIds: [], ...input,
});
const laminated = (bathId: string, detailId: number, doneQty: number) =>
  balance({ detailId, doneQty, cardKind: 'bath', cardId: bathId, stage: 'laminated' });
const removedBath = (bathId: string, frozen: boolean, laminated = false, ownerOrderIds: number[] = []) =>
  ({ bathId, frozen, laminated, ownerOrderIds });
const wholeOrder = (declaredQty: number, detailId = 1) => new Map([[1, [{ cardId: 'W', detailId, declaredQty, open: true }]]]);

describe('planMdfObligations', () => {
  it('codex/agy r5-1: a laminated bath takes the piece an older unlaminated bath only reserved', () => {
    const supply = balance({ detailId: 1, doneQty: 1 });
    const result = plan({ balances: [supply, laminated('new', 1, 1)],
      allocations: [allocation({ allocationId: 1, progressId: supply.progressId, detailId: 1, bathId: 'old', qty: 1 })],
      baths: [bath('old', '2026-12-01T00:00:00Z', [[1, 1]]), bath('new', '2026-12-02T00:00:00Z', [[1, 1]])],
      laminationAttributionBathIds: ['new'] });
    expect(result.conflicts).toEqual([]);
    expect(result.transitions.find((t) => t.allocationId === 1)).toMatchObject({ to: 'released', reason: 'LAMINATION_PREEMPTED' });
    expect(result.inserts).toMatchObject([{ bathId: 'new', qty: 1 }]);
    expect(result.transitions.find((t) => t.allocationId < 0)).toMatchObject({ to: 'consumed', op: 'lamination_confirm' });
  });

  it('a frozen bath keeps its reservation against a laminated one', () => {
    const supply = balance({ detailId: 1, doneQty: 1 });
    const result = plan({ balances: [supply, laminated('new', 1, 1)],
      allocations: [allocation({ allocationId: 1, progressId: supply.progressId, detailId: 1, bathId: 'old', qty: 1 })],
      baths: [{ ...bath('old', '2026-12-01T00:00:00Z', [[1, 1]]), frozen: true }, bath('new', '2026-12-02T00:00:00Z', [[1, 1]])],
      laminationAttributionBathIds: ['new'] });
    expect(result.transitions.find((t) => t.allocationId === 1)).toBeUndefined();
  });

  it('a full return of a card releases its reserved supply and gives the piece to nobody else', () => {
    const supply = balance({ detailId: 1, doneQty: 0 });
    const result = plan({ balances: [supply], allocations: [allocation({ allocationId: 1, progressId: supply.progressId, detailId: 1, bathId: 'b', qty: 1 })],
      baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 1]])] });
    expect(result.transitions).toEqual([{ allocationId: 1, from: 'reserved', to: 'released', op: 'none', reason: 'SUPPLY_REVOKED' }]);
    expect(result.inserts).toEqual([]);
    expect(result.conflicts).toEqual([]);
  });

  it('a return below what is laminated is a conflict unless the bath\'s lamination is returned in the same command', () => {
    const supply = balance({ detailId: 1, doneQty: 0 });
    const consumed = [allocation({ allocationId: 1, progressId: supply.progressId, detailId: 1, bathId: 'b', qty: 1, state: 'consumed' })];
    const baths = [bath('b', '2026-12-01T00:00:00Z', [[1, 1]])];
    expect(plan({ balances: [supply, laminated('b', 1, 1)], allocations: consumed, baths }).conflicts)
      .toEqual([{ code: 'CONSUMED_SUPPLY_REVOKED', progressId: supply.progressId, detailId: 1, bathId: 'b' }]);
    const returned = plan({ balances: [supply, laminated('b', 1, 0)], allocations: consumed, baths, laminationReturns: [{ bathId: 'b', to: 'reserved' }] });
    expect(returned.conflicts).toEqual([]);
    expect(returned.transitions).toEqual([{ allocationId: 1, from: 'consumed', to: 'released', op: 'return', reason: 'SUPPLY_REVOKED' }]);
  });

  it('Codex 7: a destructive revocation with spare supply present still needs a lamination return (no silent reattribution)', () => {
    const revoked = balance({ detailId: 1, doneQty: 0 });
    const spare = balance({ detailId: 1, doneQty: 1, cardId: 'S' });
    const result = plan({ balances: [revoked, spare, laminated('b', 1, 1)], baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 1]])],
      allocations: [allocation({ allocationId: 1, progressId: revoked.progressId, detailId: 1, bathId: 'b', qty: 1, state: 'consumed' })] });
    expect(result.conflicts).toEqual([{ code: 'CONSUMED_SUPPLY_REVOKED', progressId: revoked.progressId, detailId: 1, bathId: 'b' }]);
    const left = balance({ detailId: 1, doneQty: 1, membershipOpen: false });
    expect(plan({ balances: [left, spare, laminated('b', 1, 1)], baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 1]])],
      allocations: [allocation({ allocationId: 1, progressId: left.progressId, detailId: 1, bathId: 'b', qty: 1, state: 'consumed' })] }).conflicts)
      .toMatchObject([{ code: 'CONSUMED_SUPPLY_REVOKED' }]);
  });

  it('Codex 4 / agy 3: lamination return with intact supply: consumed → reserved, the bath keeps its set; frozen → conflict', () => {
    const supply = balance({ detailId: 1, doneQty: 2 });
    const allocations = [allocation({ allocationId: 1, progressId: supply.progressId, detailId: 1, bathId: 'b', qty: 2, state: 'consumed' })];
    const result = plan({ balances: [supply, laminated('b', 1, 0)], allocations, baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 2]])],
      laminationReturns: [{ bathId: 'b', to: 'reserved' }] });
    expect(result).toMatchObject({ conflicts: [], readyBathIds: ['b'],
      transitions: [{ allocationId: 1, from: 'consumed', to: 'reserved', op: 'return' }] });
    expect(plan({ balances: [supply, laminated('b', 1, 0)], allocations, laminationReturns: [{ bathId: 'b', to: 'reserved' }],
      baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 2]], { frozen: true })] }).conflicts).toContainEqual({ code: 'FROZEN_BATH_OBLIGATION', bathId: 'b' });
  });

  it('a lamination balance that disagrees with consumed pieces is a conflict (Σ consumed = laminated)', () => {
    const supply = balance({ detailId: 1, doneQty: 2 });
    const allocations = [allocation({ allocationId: 1, progressId: supply.progressId, detailId: 1, bathId: 'b', qty: 2, state: 'consumed' })];
    expect(plan({ balances: [supply], allocations, baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 2]])] }).conflicts)
      .toEqual([{ code: 'LAMINATION_INCONSISTENT', bathId: 'b', detailId: 1, consumed: 2, laminated: 0 }]);
    expect(plan({ balances: [supply], allocations, baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 2]])], quarantinedDetailIds: new Set([1]) }).conflicts)
      .toEqual([]);
  });

  it('lamination confirmation: the full set reserved → consumed; an incomplete set → BATH_NOT_READY', () => {
    const supply = balance({ detailId: 1, doneQty: 2 });
    const result = plan({ balances: [supply, laminated('b', 1, 2)], baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 2]])],
      allocations: [allocation({ allocationId: 1, progressId: supply.progressId, detailId: 1, bathId: 'b', qty: 2 })], laminationConfirmBathIds: ['b'] });
    expect(result).toMatchObject({ conflicts: [], transitions: [{ allocationId: 1, from: 'reserved', to: 'consumed', op: 'lamination_confirm' }] });
    expect(plan({ balances: [balance({ detailId: 1, doneQty: 1 }), laminated('b', 1, 2)], baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 2]])],
      laminationConfirmBathIds: ['b'] }).conflicts).toContainEqual({ code: 'BATH_NOT_READY', bathId: 'b' });
  });

  it('§11 A.3 with lamination between the two proofs: the second proof changes nothing', () => {
    const supply = balance({ detailId: 1, doneQty: 1 });
    const result = plan({ balances: [supply, laminated('b', 1, 1)], baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 1]])],
      allocations: [allocation({ allocationId: 1, progressId: supply.progressId, detailId: 1, bathId: 'b', qty: 1, state: 'consumed' })] });
    expect(result).toMatchObject({ transitions: [], inserts: [], conflicts: [], readyBathIds: ['b'] });
  });

  it('«весь заказ» after a reservation: a later positional file takes the piece over for the same bath', () => {
    const orderRow = balance({ detailId: 1, doneQty: 2, cardKind: 'order', cardId: '1' });
    const file = balance({ detailId: 1, doneQty: 2, cardId: 'F' });
    const result = plan({ balances: [orderRow, file], wholeOrder: wholeOrder(2), baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 2]])],
      allocations: [allocation({ allocationId: 1, progressId: orderRow.progressId, detailId: 1, bathId: 'b', qty: 2 })] });
    expect(result.balanceUpdates).toEqual([{ progressId: orderRow.progressId, doneQty: 0 }]);
    expect(result.transitions).toEqual([{ allocationId: 1, from: 'reserved', to: 'released', op: 'none', reason: 'REATTRIBUTED' }]);
    expect(result.inserts).toMatchObject([{ bathId: 'b', progressId: file.progressId, orderId: 1, detailId: 1, qty: 2, state: 'reserved', op: 'none', reason: 'REATTRIBUTED' }]);
    expect(result.readyBathIds).toEqual(['b']);
  });

  it('R3.5 / Codex 6 / agy 1: «весь заказ» 2 → 1 after lamination: 2 consumed split into 1 kept + 1 moved, pair registered', () => {
    const orderRow = balance({ detailId: 1, doneQty: 2, cardKind: 'order', cardId: '1' });
    const file = balance({ detailId: 1, doneQty: 1, cardId: 'F' });
    const result = plan({ balances: [orderRow, file, laminated('b', 1, 2)], wholeOrder: wholeOrder(2), baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 2]])],
      allocations: [allocation({ allocationId: 1, progressId: orderRow.progressId, detailId: 1, bathId: 'b', qty: 2, state: 'consumed' })] });
    expect(result.conflicts).toEqual([]);
    expect(result.balanceUpdates).toEqual([{ progressId: orderRow.progressId, doneQty: 1 }]);
    expect(result.transitions).toEqual([{ allocationId: 1, from: 'consumed', to: 'released', op: 'reattribute', reason: 'REATTRIBUTED' }]);
    expect(result.inserts.map((i) => [i.progressId, i.qty, i.state, i.op])).toEqual([
      [orderRow.progressId, 1, 'consumed', 'reattribute'], [file.progressId, 1, 'consumed', 'reattribute']]);
    expect(result.reattributionPairs).toEqual([{ bathId: 'b', detailId: 1, consumedBefore: 2 }]);
  });

  it('R3.5: 2 → 1 + 1 across two positional files when the «весь заказ» row drops to 0', () => {
    const orderRow = balance({ detailId: 1, doneQty: 2, cardKind: 'order', cardId: '1' });
    const f1 = balance({ detailId: 1, doneQty: 1, cardId: 'F1' });
    const f2 = balance({ detailId: 1, doneQty: 1, cardId: 'F2' });
    const result = plan({ balances: [orderRow, f1, f2, laminated('b', 1, 2)], wholeOrder: wholeOrder(2), baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 2]])],
      allocations: [allocation({ allocationId: 1, progressId: orderRow.progressId, detailId: 1, bathId: 'b', qty: 2, state: 'consumed' })] });
    expect(result.conflicts).toEqual([]);
    expect(result.inserts.map((i) => [i.progressId, i.qty])).toEqual([[f1.progressId, 1], [f2.progressId, 1]]);
  });

  it('agy 5: a «весь заказ» row with no open declaration left goes to 0; positional work of another owner does not count', () => {
    const orderRow = balance({ detailId: 1, doneQty: 3, cardKind: 'order', cardId: '1' });
    expect(plan({ balances: [orderRow] }).balanceUpdates).toEqual([{ progressId: orderRow.progressId, doneQty: 0 }]);
    const otherOwner = balance({ detailId: 1, doneQty: 3, orderId: 2 });
    expect(plan({ balances: [orderRow, otherOwner], wholeOrder: wholeOrder(3) }).balanceUpdates).toEqual([]);
  });

  it('creates the «весь заказ» supply row when a declaration appears', () => {
    const result = plan({ wholeOrder: new Map([[7, [{ cardId: 'W', detailId: 3, declaredQty: 4, open: true }]]]),
      baths: [bath('b', '2026-12-01T00:00:00Z', [[3, 4, 7]])] });
    expect(result.balanceCreates).toEqual([{ tempProgressId: -1, orderId: 7, detailId: 3, doneQty: 4 }]);
    expect(result.inserts).toMatchObject([{ bathId: 'b', progressId: -1, orderId: 7, detailId: 3, qty: 4, state: 'reserved' }]);
    expect(result.affectedOrderIds).toEqual([7]);
  });

  it('Codex 5: removing a bath that WAS frozen is a conflict even though it is gone from the after-state', () => {
    const supply = balance({ detailId: 1, doneQty: 3 });
    const allocations = [allocation({ allocationId: 1, progressId: supply.progressId, detailId: 1, bathId: 'gone', qty: 1 })];
    expect(plan({ balances: [supply], allocations, removedBaths: [removedBath('gone', true)] }).conflicts)
      .toEqual([{ code: 'FROZEN_BATH_OBLIGATION', bathId: 'gone' }]);
    expect(plan({ balances: [supply], allocations, removedBaths: [removedBath('gone', false)] }).transitions)
      .toMatchObject([{ allocationId: 1, to: 'released', reason: 'BATH_REMOVED' }]);
    expect(plan({ balances: [supply], allocations: [{ ...allocations[0]!, state: 'consumed' }], removedBaths: [removedBath('gone', false)] }).conflicts)
      .toEqual([{ code: 'LAMINATED_BATH_REPLACED', bathId: 'gone' }]);
  });

  it('a revocation that would take a frozen bath\'s piece is a conflict', () => {
    const revoked = balance({ detailId: 1, doneQty: 0 });
    expect(plan({ balances: [revoked], baths: [bath('f', '2026-12-01T00:00:00Z', [[1, 1]], { frozen: true })],
      allocations: [allocation({ allocationId: 1, progressId: revoked.progressId, detailId: 1, bathId: 'f', qty: 1 })] }).conflicts)
      .toEqual([{ code: 'FROZEN_BATH_OBLIGATION', bathId: 'f' }]);
  });

  it('a frozen bath whose composition shrank below what it holds is a conflict', () => {
    const supply = balance({ detailId: 1, doneQty: 2 });
    expect(plan({ balances: [supply], baths: [bath('f', '2026-12-01T00:00:00Z', [[1, 1]], { frozen: true })],
      allocations: [allocation({ allocationId: 1, progressId: supply.progressId, detailId: 1, bathId: 'f', qty: 2 })] }).conflicts)
      .toEqual([{ code: 'FROZEN_BATH_OBLIGATION', bathId: 'f' }]);
  });

  it('Codex 9 / A.13: returning a ready bath to `baths` releases its reservation and it stays not ready', () => {
    const supply = balance({ detailId: 1, doneQty: 1 });
    const result = plan({ balances: [supply], baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 1]], { autoReserveBlocked: true })],
      allocations: [allocation({ allocationId: 1, progressId: supply.progressId, detailId: 1, bathId: 'b', qty: 1 })] });
    expect(result.transitions).toEqual([{ allocationId: 1, from: 'reserved', to: 'released', op: 'none', reason: 'AUTO_RESERVE_BLOCKED' }]);
    expect(result.readyBathIds).toEqual([]);
  });

  it('Codex 11: incomplete compositions are carried in the plan and its digest', () => {
    const incomplete = plan({ baths: [bath('b', '2026-12-01T00:00:00Z', [], { complete: false })] });
    expect(incomplete.blockers).toEqual([{ code: 'INCOMPLETE_COMPOSITION', bathId: 'b' }]);
    expect(incomplete.digest).not.toBe(plan({}).digest);
  });

  it('Codex 8: co-owners of a touched mixed bath are affected; the digest binds allocation versions and episodes', () => {
    const a = balance({ detailId: 1, doneQty: 1, orderId: 1 });
    const b = balance({ detailId: 2, doneQty: 1, orderId: 2 });
    const input = { balances: [a, b], baths: [bath('m', '2026-12-01T00:00:00Z', [[1, 1, 1], [2, 1, 2]])],
      allocations: [allocation({ allocationId: 1, progressId: a.progressId, detailId: 1, bathId: 'm', qty: 1, version: 1 })] };
    const result = plan(input);
    expect(result.inserts).toMatchObject([{ orderId: 2 }]);
    expect(result.affectedOrderIds).toEqual([1, 2]);
    expect(plan({ ...input, allocations: [{ ...input.allocations[0]!, version: 2 }] }).digest).not.toBe(result.digest);
    expect(plan({ ...input, baths: [{ ...input.baths[0]!, episodeId: 5 }] }).digest).not.toBe(result.digest);
    expect(plan(input).digest).toBe(result.digest);
  });
  it('Codex 3 / agy 1: confirming a bath whose set is reserved by this same plan = insert reserved, then a transition', () => {
    const supply = balance({ detailId: 1, doneQty: 2 });
    const result = plan({ balances: [supply, laminated('b', 1, 2)], baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 2]])], laminationConfirmBathIds: ['b'] });
    expect(result.conflicts).toEqual([]);
    expect(result.inserts).toMatchObject([{ progressId: supply.progressId, qty: 2, state: 'reserved', op: 'none' }]);
    expect(result.transitions).toEqual([{ allocationId: result.inserts[0]!.tempAllocationId, from: 'reserved', to: 'consumed',
      op: 'lamination_confirm', reason: 'LAMINATION_CONFIRMED' }]);
  });

  it('Codex 4 / agy 5: a frozen bath without allocations and a laminated bath without consumed rows cannot be removed', () => {
    expect(plan({ removedBaths: [removedBath('10', true)] }).conflicts).toEqual([{ code: 'FROZEN_BATH_OBLIGATION', bathId: '10' }]);
    expect(plan({ balances: [laminated('10', 1, 2)], quarantinedDetailIds: new Set([1]), removedBaths: [removedBath('10', false)] }).conflicts)
      .toEqual([{ code: 'LAMINATED_BATH_REPLACED', bathId: '10' }]);
  });

  it('agy 4: a shrinking supplier releases an unprotected reservation before touching a frozen bath', () => {
    const orderRow = balance({ detailId: 1, doneQty: 2, cardKind: 'order', cardId: '1' });
    const result = plan({ balances: [orderRow], wholeOrder: new Map([[1, [{ cardId: 'W2', detailId: 1, declaredQty: 1, open: true }]]]),
      baths: [bath('u', '2026-12-01T00:00:00Z', [[1, 1]]), bath('f', '2026-12-02T00:00:00Z', [[1, 1]], { frozen: true })],
      allocations: [allocation({ allocationId: 1, progressId: orderRow.progressId, detailId: 1, bathId: 'u', qty: 1 }),
        allocation({ allocationId: 2, progressId: orderRow.progressId, detailId: 1, bathId: 'f', qty: 1 })] });
    expect(result.conflicts).toEqual([]);
    expect(result.transitions).toMatchObject([{ allocationId: 1, to: 'released' }]);
  });

  it('Codex 6: historical consumed excess of a bath that is later frozen is not a conflict', () => {
    const supply = balance({ detailId: 1, doneQty: 10 });
    expect(plan({ balances: [supply, laminated('f', 1, 10)], baths: [bath('f', '2026-12-01T00:00:00Z', [[1, 8]], { frozen: true })],
      allocations: [allocation({ allocationId: 1, progressId: supply.progressId, detailId: 1, bathId: 'f', qty: 10, state: 'consumed' })] }).conflicts)
      .toEqual([]);
  });

  it('agy 2: a closed co-owner\'s historical lamination is not an inconsistency', () => {
    const open = balance({ detailId: 1, doneQty: 1 });
    const result = plan({ balances: [open, laminated('m', 1, 1), laminated('m', 2, 1)], closedOrderIds: new Set([2]),
      baths: [bath('m', '2026-12-01T00:00:00Z', [[1, 1, 1], [2, 1, 2, false]])],
      allocations: [allocation({ allocationId: 1, progressId: open.progressId, detailId: 1, bathId: 'm', qty: 1 })], laminationConfirmBathIds: ['m'] });
    expect(result.conflicts).toEqual([]);
  });

  it('Codex 5: a balance-only correction names its owner and binds the previous quantity in the digest', () => {
    const returned = balance({ detailId: 1, doneQty: 0, orderId: 4 });
    const five = plan({ balances: [returned], balanceChanges: [{ progressId: returned.progressId, orderId: 4, previousDone: 5 }] });
    const twelve = plan({ balances: [returned], balanceChanges: [{ progressId: returned.progressId, orderId: 4, previousDone: 12 }] });
    expect(five.affectedOrderIds).toEqual([4]);
    expect(five.digest).not.toBe(twelve.digest);
  });

  it('agy 3: duplicate balance ids are refused and created rows never collide with caller temporary ids', () => {
    const fresh = balance({ detailId: 1, doneQty: 1, progressId: -1 });
    expect(() => plan({ balances: [fresh, { ...fresh }] })).toThrow('DUPLICATE_BALANCE');
    const result = plan({ balances: [fresh], wholeOrder: wholeOrder(2), baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 2]])] });
    expect(result.balanceCreates).toEqual([{ tempProgressId: -2, orderId: 1, detailId: 1, doneQty: 1 }]);
    expect(result.readyBathIds).toEqual(['b']);
  });
  it('Codex 2: a bath laminated before the command cannot be removed without a lamination return, even if its membership closed', () => {
    const closedLam = balance({ detailId: 1, doneQty: 2, cardKind: 'bath', cardId: '10', stage: 'laminated', membershipOpen: false });
    expect(plan({ balances: [closedLam], removedBaths: [removedBath('10', false, true)] }).conflicts)
      .toEqual([{ code: 'LAMINATED_BATH_REPLACED', bathId: '10' }]);
    expect(plan({ balances: [closedLam], removedBaths: [removedBath('10', false, true)], laminationReturns: [{ bathId: '10', to: 'released' }] }).conflicts)
      .toEqual([]);
  });

  it('Codex 3: protected (consumed) pieces get the replacement room before ordinary reservations', () => {
    const orderRow = balance({ detailId: 1, doneQty: 2, cardKind: 'order', cardId: '1' });
    const file = balance({ detailId: 1, doneQty: 1, cardId: 'F' });
    const result = plan({ balances: [orderRow, file, laminated('c', 1, 1)], baths: [bath('r', '2026-12-01T00:00:00Z', [[1, 1]]), bath('c', '2026-12-02T00:00:00Z', [[1, 1]])],
      allocations: [allocation({ allocationId: 1, progressId: orderRow.progressId, detailId: 1, bathId: 'r', qty: 1 }),
        allocation({ allocationId: 2, progressId: orderRow.progressId, detailId: 1, bathId: 'c', qty: 1, state: 'consumed' })] });
    expect(result.conflicts).toEqual([]);
    expect(result.transitions).toMatchObject([{ allocationId: 1, to: 'released', reason: 'SUPPLY_REVOKED' },
      { allocationId: 2, to: 'released', op: 'reattribute' }]);
    expect(result.inserts).toMatchObject([{ progressId: file.progressId, state: 'consumed', bathId: 'c' }]);
  });

  it('Codex 4: owners of a removed mixed bath are affected even when no allocation moves', () => {
    expect(plan({ removedBaths: [removedBath('m', false, false, [1, 2])] }).affectedOrderIds).toEqual([1, 2]);
    expect(plan({ removedBaths: [removedBath('m', false, false, [1, 2])] }).digest).not.toBe(plan({ removedBaths: [removedBath('m', false, false, [1])] }).digest);
  });

  it('Codex 5: a reopened co-owner\'s historical lamination takes its proven supply instead of a false inconsistency', () => {
    const proven = balance({ detailId: 2, doneQty: 1, orderId: 2 });
    const open = balance({ detailId: 1, doneQty: 1 });
    const result = plan({ balances: [open, proven, laminated('m', 2, 1)], reopenedOrderIds: new Set([2]),
      baths: [bath('m', '2026-12-01T00:00:00Z', [[1, 1, 1], [2, 1, 2]])] });
    expect(result.conflicts).toEqual([]);
    const attributed = result.inserts.find((i) => i.detailId === 2)!;
    expect(result.transitions).toContainEqual({ allocationId: attributed.tempAllocationId, from: 'reserved', to: 'consumed',
      op: 'lamination_confirm', reason: 'REOPENED_ATTRIBUTED' });
  });

  it('agy 2: a «весь заказ» piece moves to positional work of a quarantined detail or a closed owner (no new supply there)', () => {
    for (const extra of [{ quarantinedDetailIds: new Set([1]) }, { closedOrderIds: new Set([1]) }]) {
      const orderRow = balance({ detailId: 1, doneQty: 2, cardKind: 'order', cardId: '1' });
      const file = balance({ detailId: 1, doneQty: 2, cardId: 'F' });
      const result = plan({ balances: [orderRow, file, laminated('b', 1, 2)], wholeOrder: wholeOrder(2), ...extra,
        baths: [bath('b', '2026-12-01T00:00:00Z', [[1, 2]])],
        allocations: [allocation({ allocationId: 1, progressId: orderRow.progressId, detailId: 1, bathId: 'b', qty: 2, state: 'consumed' })] });
      expect(result.conflicts).toEqual([]);
      expect(result.inserts).toMatchObject([{ progressId: file.progressId, qty: 2, state: 'consumed', op: 'reattribute' }]);
    }
  });
  it('r4 Codex 1 / agy 1: a reopened owner\'s laminated bath claims proven supply before an older unlaminated bath', () => {
    const proven = balance({ detailId: 2, doneQty: 1, orderId: 2 });
    const result = plan({ balances: [proven, laminated('m', 2, 1)], reopenedOrderIds: new Set([2]),
      baths: [bath('old', '2026-12-01T00:00:00Z', [[2, 1, 2]]), bath('m', '2026-12-02T00:00:00Z', [[2, 1, 2]])] });
    expect(result.conflicts).toEqual([]);
    expect(result.inserts).toMatchObject([{ bathId: 'm', detailId: 2, state: 'reserved' }]);
    expect(result.readyBathIds).toEqual(['m']);
  });

  it('r4 agy 1: attribution does not depend on the all-or-nothing set (another position quarantined); frozen → conflict', () => {
    const proven = balance({ detailId: 2, doneQty: 1, orderId: 2 });
    const input = { balances: [proven, laminated('m', 2, 1)], reopenedOrderIds: new Set([2]), quarantinedDetailIds: new Set([3]),
      baths: [bath('m', '2026-12-01T00:00:00Z', [[2, 1, 2], [3, 1, 2]])] };
    expect(plan(input).conflicts).toEqual([]);
    expect(plan({ ...input, baths: [bath('m', '2026-12-01T00:00:00Z', [[2, 1, 2], [3, 1, 2]], { frozen: true })] }).conflicts)
      .toContainEqual({ code: 'FROZEN_BATH_OBLIGATION', bathId: 'm' });
  });

  it('r4 Codex 4: the plan and its digest do not depend on the order of input baths', () => {
    const s1 = balance({ detailId: 1, doneQty: 2, orderId: 2 });
    const s2 = balance({ detailId: 2, doneQty: 2, orderId: 2 });
    const baths = [bath('a', '2026-12-01T00:00:00Z', [[1, 2, 2]]), bath('b', '2026-12-02T00:00:00Z', [[2, 2, 2]])];
    const input = { balances: [s1, s2, laminated('a', 1, 1), laminated('b', 2, 1)], reopenedOrderIds: new Set([2]),
      allocations: [allocation({ allocationId: 1, progressId: s1.progressId, detailId: 1, orderId: 2, bathId: 'a', qty: 2 }),
        allocation({ allocationId: 2, progressId: s2.progressId, detailId: 2, orderId: 2, bathId: 'b', qty: 2 })] };
    expect(plan({ ...input, baths }).digest).toBe(plan({ ...input, baths: [...baths].reverse() }).digest);
  });

  it('r4 Codex 5 / agy 2: reattribution and a lamination change of the same pair in one command → conflict', () => {
    const orderRow = balance({ detailId: 2, doneQty: 1, cardKind: 'order', cardId: '2', orderId: 2 });
    const file = balance({ detailId: 2, doneQty: 2, cardId: 'F', orderId: 2 });
    const result = plan({ balances: [orderRow, file, laminated('101', 2, 2)], reopenedOrderIds: new Set([2]),
      wholeOrder: new Map([[2, [{ cardId: 'W', detailId: 2, declaredQty: 1, open: true }]]]),
      baths: [bath('101', '2026-12-01T00:00:00Z', [[2, 2, 2]])],
      allocations: [allocation({ allocationId: 1, progressId: orderRow.progressId, detailId: 2, orderId: 2, bathId: '101', qty: 1, state: 'consumed' })] });
    expect(result.conflicts).toContainEqual({ code: 'REATTRIBUTION_WITH_LAMINATION_CHANGE', bathId: '101', detailId: 2 });
  });

  it('r4 Codex 3: a bath whose readiness changes with no row moving makes all its owners affected', () => {
    const a = balance({ detailId: 1, doneQty: 1 });
    const result = plan({ balances: [a, laminated('m', 1, 1)], quarantinedDetailIds: new Set([2]), previouslyReadyBathIds: ['m'],
      baths: [bath('m', '2026-12-01T00:00:00Z', [[1, 1, 1], [2, 1, 2]])],
      allocations: [allocation({ allocationId: 1, progressId: a.progressId, detailId: 1, bathId: 'm', qty: 1, state: 'consumed' })] });
    expect([result.transitions, result.inserts]).toEqual([[], []]);
    expect(result.affectedOrderIds).toEqual([1, 2]);
  });
  it('r5 Codex 1: a co-owner crossing the status boundary makes the bath\'s owners affected though readiness stays false', () => {
    const a = balance({ detailId: 1, doneQty: 1 });
    const result = plan({ balances: [a], quarantinedDetailIds: new Set([2]), statusChangedOrderIds: new Set([2]),
      baths: [bath('m', '2026-12-01T00:00:00Z', [[1, 2, 1], [2, 1, 2]])] });
    expect(result.readyBathIds).toEqual([]);
    expect(result.affectedOrderIds).toEqual([1, 2]);
  });

  it('r5 Codex 2 / agy: conflicts (and the digest) do not depend on the order of input baths', () => {
    const input = { removedBaths: [removedBath('x', true), removedBath('y', true)],
      balances: [laminated('p', 1, 1), laminated('q', 1, 1)] };
    const baths = [bath('p', '2026-12-01T00:00:00Z', [[1, 1]]), bath('q', '2026-12-02T00:00:00Z', [[1, 1]])];
    const forward = plan({ ...input, baths });
    const reversed = plan({ ...input, baths: [...baths].reverse(), removedBaths: [...input.removedBaths].reverse() });
    expect(forward.conflicts.length).toBeGreaterThan(1);
    expect(reversed.digest).toBe(forward.digest);
  });
  it('xhigh-r3 5: supply of one owner changing in a mixed bath makes the co-owner affected, though the bath stays not ready', () => {
    const a = balance({ detailId: 1, doneQty: 1, orderId: 1 });
    const result = plan({ balances: [a], balanceChanges: [{ progressId: a.progressId, orderId: 1, previousDone: 0 }],
      baths: [bath('m', '2026-12-01T00:00:00Z', [[1, 1, 1], [2, 1, 2]])] });
    expect(result.readyBathIds).toEqual([]);
    expect(result.affectedOrderIds).toEqual([1, 2]);
  });
  it('xhigh-r4 2: a release in one bath that changes another mixed bath\'s progress makes its co-owner affected', () => {
    const x = balance({ detailId: 1, doneQty: 1, orderId: 1 });
    const result = plan({ balances: [x],
      allocations: [allocation({ allocationId: 1, progressId: x.progressId, detailId: 1, bathId: 'A', qty: 1 })],
      baths: [bath('A', '2026-12-01T00:00:00Z', [[1, 1, 1]], { autoReserveBlocked: true }),
        bath('B', '2026-12-02T00:00:00Z', [[1, 1, 1], [2, 1, 2]])] });
    expect(result.bathProgress.find((p) => p.bathId === 'B')).toMatchObject({ cut: 1, required: 2, ready: false });
    expect(result.affectedOrderIds).toEqual([1, 2]);
  });

  it('xhigh-r4 5 / §11: manual confirmation and 👍 in both orders, with a reservation or lamination between → one balance, nothing moves', () => {
    for (const lamination of [false, true]) {
      for (const order of [['manual', 'cnc'], ['cnc', 'manual']]) {
        // First proof → balance 1.
        const first = applyConfirmation({ rows: [], membership: { open: true, generation: 1, balanceGeneration: 1 },
          asserted: 1, registeredRound: null, cardIsRework: false });
        expect(first, order.join('→')).toMatchObject({ kind: 'increment', newDone: 1 });
        const supply = balance({ detailId: 1, doneQty: 1 });
        const baths = [bath('b', '2026-12-01T00:00:00Z', [[1, 1]])];
        const planned = plan({ balances: [supply, laminated('b', 1, 0)], baths });
        const inserted = planned.inserts[0]!;
        const allocations = [allocation({ allocationId: 1, progressId: inserted.progressId, detailId: 1, bathId: 'b', qty: 1,
          state: lamination ? 'consumed' : 'reserved' })];
        // Second proof of the same quantity → nothing.
        expect(applyConfirmation({ rows: [supply], membership: { open: true, generation: 1, balanceGeneration: 1 },
          asserted: 1, registeredRound: null, cardIsRework: false })).toMatchObject({ kind: 'noop', reason: 'ALREADY_COVERED' });
        const replan = plan({ balances: [supply, laminated('b', 1, lamination ? 1 : 0)], baths, allocations });
        expect(replan).toMatchObject({ transitions: [], inserts: [], conflicts: [], readyBathIds: ['b'] });
      }
    }
  });
  it('xhigh-r5 3: a reopened owner\'s lamination of 10 against a demand of 8 attributes 8; the rest is historical excess', () => {
    const proven = balance({ detailId: 2, doneQty: 10, orderId: 2 });
    const result = plan({ balances: [proven, laminated('m', 2, 10)], reopenedOrderIds: new Set([2]),
      baths: [bath('m', '2026-12-01T00:00:00Z', [[2, 8, 2]])] });
    expect(result.conflicts).toEqual([]);
    expect(result.inserts).toMatchObject([{ detailId: 2, qty: 8, state: 'reserved' }]);
    expect(result.transitions).toMatchObject([{ to: 'consumed', op: 'lamination_confirm' }]);
  });

  it('xhigh-r5 4: resolving a quarantine makes the co-owners of a mixed bath affected', () => {
    const x = balance({ detailId: 1, doneQty: 1, orderId: 1 });
    const result = plan({ balances: [x], quarantineChangedDetailIds: new Set([1]),
      baths: [bath('m', '2026-12-01T00:00:00Z', [[1, 1, 1], [2, 1, 2]])] });
    expect(result.affectedOrderIds).toEqual([1, 2]);
  });
});
