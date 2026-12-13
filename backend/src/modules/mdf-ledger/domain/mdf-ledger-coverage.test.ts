import { describe, expect, it } from 'vitest';
import { activeWholeOrderQty, computeCoverage, wholeOrderSupplyQty } from './mdf-ledger-coverage';
import { balance } from './mdf-ledger.test-helpers';

const laminated = (detailId: number, doneQty: number) => balance({ detailId, doneQty, cardKind: 'bath', cardId: 'B', stage: 'laminated' });

describe('computeCoverage — T7 «сумма» on business examples', () => {
  it('A.5: need 2, sawn 1, one laminated piece → rolled 1, cut 0, one remaining', () => {
    expect(computeCoverage({ detailId: 1, required: 2, balances: [balance({ detailId: 1, doneQty: 1 }), laminated(1, 1)],
      wholeOrder: [], quarantined: false })).toMatchObject({ creditedRolled: 1, creditedCut: 0, remaining: 1 });
  });

  it('A.5: need 2, sawn 2, one laminated → rolled 1, cut 1, nothing remaining', () => {
    expect(computeCoverage({ detailId: 1, required: 2, balances: [balance({ detailId: 1, doneQty: 2 }), laminated(1, 1)],
      wholeOrder: [], quarantined: false })).toMatchObject({ creditedRolled: 1, creditedCut: 1, remaining: 0, excessCut: 0 });
  });

  it('A.2: detail ×2 sawn in two independent files A and B by one → covered 2', () => {
    const coverage = computeCoverage({ detailId: 1, required: 2, wholeOrder: [], quarantined: false,
      balances: [balance({ detailId: 1, doneQty: 1, cardId: 'A' }), balance({ detailId: 1, doneQty: 1, cardId: 'B' })] });
    expect(coverage).toMatchObject({ totalCut: 2, creditedCut: 2, remaining: 0 });
  });

  it('excess 4/3/2: sawn 4, laminated 3, need 2 → one extra sawn and one extra laminated piece', () => {
    expect(computeCoverage({ detailId: 1, required: 2, balances: [balance({ detailId: 1, doneQty: 4 }), laminated(1, 3)],
      wholeOrder: [], quarantined: false })).toMatchObject({ creditedRolled: 2, creditedCut: 0, remaining: 0, excessCut: 1, excessRolled: 1 });
  });

  it('task reduced to zero: all sawn work is excess', () => {
    expect(computeCoverage({ detailId: 1, required: 0, balances: [balance({ detailId: 1, doneQty: 3 })], wholeOrder: [], quarantined: false }))
      .toMatchObject({ creditedCut: 0, remaining: 0, excessCut: 3 });
  });

  it('R2.2: 10 → 8 without allocations: covered 8, excess 2', () => {
    expect(computeCoverage({ detailId: 1, required: 8, balances: [balance({ detailId: 1, doneQty: 10 })], wholeOrder: [], quarantined: false }))
      .toMatchObject({ creditedCut: 8, excessCut: 2 });
  });

  it('round, rework and closed-generation work is never coverage', () => {
    const coverage = computeCoverage({ detailId: 1, required: 10, wholeOrder: [], quarantined: false, balances: [
      balance({ detailId: 1, doneQty: 10 }), balance({ detailId: 1, doneQty: 2, roundId: 7 }),
      balance({ detailId: 1, doneQty: 5, cardId: 'R', isRework: true }),
      balance({ detailId: 1, doneQty: 5, cardId: 'Old', membershipOpen: false }),
    ] });
    expect(coverage).toMatchObject({ totalCut: 10, roundCut: 7, excessCut: 0, closedGenerationCut: 5 });
  });

  it('A.6: «весь заказ» on two files of one order → one coverage; a positional file is not added on top', () => {
    const declarations = [{ cardId: 'F1', detailId: 1, declaredQty: 3, open: true }, { cardId: 'F2', detailId: 1, declaredQty: 3, open: true }];
    expect(activeWholeOrderQty(declarations, 1)).toBe(3);
    expect(computeCoverage({ detailId: 1, required: 3, balances: [], wholeOrder: declarations, quarantined: false }).totalCut).toBe(3);
    const withFile = computeCoverage({ detailId: 1, required: 3, balances: [balance({ detailId: 1, doneQty: 2 })], wholeOrder: declarations, quarantined: false });
    expect(withFile.totalCut).toBe(3);
    expect(wholeOrderSupplyQty([balance({ detailId: 1, doneQty: 2 })], declarations, 1)).toBe(1);
  });

  it('R2.5: returning one of two marked files keeps the other file\'s coverage', () => {
    const declarations = [{ cardId: 'F1', detailId: 1, declaredQty: 3, open: false }, { cardId: 'F2', detailId: 1, declaredQty: 3, open: true }];
    expect(computeCoverage({ detailId: 1, required: 3, balances: [], wholeOrder: declarations, quarantined: false }).remaining).toBe(0);
  });

  it('quarantined position gives no coverage', () => {
    expect(computeCoverage({ detailId: 1, required: 2, balances: [balance({ detailId: 1, doneQty: 2 })], wholeOrder: [], quarantined: true }).remaining).toBe(2);
  });

  it('A.12: a packed detail without card work is credited on the board only', () => {
    const coverage = computeCoverage({ detailId: 1, required: 2, balances: [], wholeOrder: [], quarantined: false, detailStageReached: true });
    expect(coverage).toMatchObject({ remaining: 2, displayRemaining: 0, creditedCut: 0 });
  });
  it('xhigh 5: lamination recorded for a round is statistics, not ordinary coverage', () => {
    const coverage = computeCoverage({ detailId: 1, required: 1, wholeOrder: [], quarantined: false, balances: [
      balance({ detailId: 1, doneQty: 1 }),
      balance({ detailId: 1, doneQty: 1, cardKind: 'bath', cardId: 'B', stage: 'laminated', roundId: 7 })] });
    expect(coverage).toMatchObject({ totalRolled: 0, creditedCut: 1, remaining: 0 });
  });
});
