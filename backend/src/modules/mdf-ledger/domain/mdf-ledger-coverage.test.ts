import { describe, expect, it } from 'vitest';
import { computeCoverage } from './mdf-ledger-coverage';
import { row } from './mdf-ledger.test-helpers';
import { detailTotals, type MdfProgressRow } from './mdf-ledger-types';

const cut = (cardId: string, qty: number) => row({ cardId, detailId: 1, qty });
const lam = (qty: number, roundId: number | null = null) => row({ cardKind: 'bath', cardId: '8', kind: 'laminated', detailId: 1, qty, roundId });
const whole = (cardId: string, qty: number) => row({ cardId, kind: 'cut_whole_order', detailId: 1, qty });
const coverage = (required: number, rows: MdfProgressRow[], detailStageReached = false) =>
  computeCoverage({ required, ...(detailTotals(rows).get(1) ?? { cut: 0, laminated: 0 }), detailStageReached });

describe('detailTotals', () => {
  it('files add up; «весь заказ» marks name the same pieces, so the largest counts, and only above the files', () => {
    expect(detailTotals([cut('A', 1), cut('B', 1)]).get(1)).toEqual({ cut: 2, laminated: 0 });
    expect(detailTotals([whole('A', 3), whole('B', 3)]).get(1)).toEqual({ cut: 3, laminated: 0 });
    expect(detailTotals([whole('A', 3), whole('B', 3), cut('C', 2)]).get(1)).toEqual({ cut: 3, laminated: 0 });
    expect(detailTotals([cut('A', 4), whole('A', 10), cut('B', 8)]).get(1)).toEqual({ cut: 12, laminated: 0 });
  });

  it('round and rework work is never supply', () => {
    expect(detailTotals([cut('A', 10), row({ detailId: 1, qty: 2, roundId: 7 }), row({ detailId: 1, qty: 5, kind: 'cut_rework' }), lam(1, 7)]).get(1))
      .toEqual({ cut: 10, laminated: 0 });
    expect(detailTotals([row({ detailId: 1, qty: 5, kind: 'cut_rework' })]).size).toBe(0);
  });

  it('rejects a quantity that is not whole pieces', () => {
    expect(() => detailTotals([cut('A', 1.5)])).toThrow('INVALID_MDF_QUANTITY');
    expect(() => detailTotals([cut('A', -1)])).toThrow('INVALID_MDF_QUANTITY');
  });
});

describe('computeCoverage', () => {
  it('one piece of two sawn and laminated: one is still missing', () => {
    expect(coverage(2, [cut('A', 1), lam(1)])).toBe(1);
    expect(coverage(2, [cut('A', 2), lam(1)])).toBe(0);
  });

  it('work above the demand covers it, never more', () => {
    expect(coverage(8, [cut('A', 10)])).toBe(0);
    expect(coverage(2, [cut('A', 4), lam(3)])).toBe(0);
    expect(coverage(0, [cut('A', 3)])).toBe(0);
    expect(coverage(10, [cut('A', 12), lam(4)])).toBe(0);
  });

  it('lamination without a cut covers its own pieces only', () => {
    expect(coverage(10, [lam(8)])).toBe(2);
  });

  it('one of two files with the marker returned: the other still covers the order', () => {
    expect(coverage(3, [whole('B', 3)])).toBe(0);
    expect(coverage(12, [whole('B', 10)])).toBe(2);
  });

  it('the stage of the detail closes the display', () => {
    expect(coverage(2, [], true)).toBe(0);
    expect(coverage(2, [])).toBe(2);
  });
});
