import { describe, expect, it } from 'vitest';
import type { OrderDetail, OrderHdfDetail } from '../../types/orders';
import type { CutOrderHdfPlacement } from '../../api/types/cutApi.types';
import type { HdfRow } from './hdfDetailRows';
import { resolveOrderShowHdfDetails } from './orderShowHdfDetails';
import { hdfCoverage, hdfOverview, matchesCoverage } from './hdfCoverage';

const job = (quantity: number, createdAtMs = 20): CutOrderHdfPlacement =>
  ({ cutJobId: createdAtMs, name: 'Тест карта', cutNumber: 'А', orderHdfDetailId: 7, inBasket: false, quantity, createdAtMs, resultNo: 1 });
const set = (quantity: number, createdAtMs = 40, cutEnabled = true) =>
  ({ bazisCutSetId: createdAtMs, name: 'Тест лист', quantity, createdAtMs, cutEnabled });
function row(sets: OrderHdfDetail['bazis_cut_sets'] = [], change: Partial<HdfRow> = {}): HdfRow {
  return {
    detail: { detail_id: 7, production_round: 2 } as OrderDetail,
    part: { order_hdf_detail_id: 7, status: 'ok', bazis_cut_sets: sets } as OrderHdfDetail,
    status: 'ok', quantity: 10, isStale: false, heightMm: 500, widthMm: 200, areaM2: 1, ...change,
  };
}
const jobs = (...items: CutOrderHdfPlacement[]) => new Map([[7, items]]);

describe('HDF document coverage', () => {
  it('counts planned repeats, including pieces removed from the basket, without inferring their cause', () => {
    const item = hdfCoverage(row([set(5)]), jobs(job(8)), true);
    expect(item).toMatchObject({ balance: '13 из 10', excess: 3, state: 'excess', split: 'ЧПУ 8 · Базис 5' });
    expect(item.cnc.jobs[0].excess).toBe(0);
    expect(item.sets[0].excess).toBe(3);
    expect(item.hint).toContain('переделке, браке или возврате');
    expect(item.hint).toContain('основной позиции есть переделка');
  });

  it('assigns only the excess of each document in creation order across both sources', () => {
    const result = hdfCoverage(row([set(4, 10), set(3, 30)]), jobs(job(8), job(1, 50)), true);
    expect(result.cnc.jobs.map((j) => j.excess)).toEqual([2, 1]);
    expect(result.sets.map((s) => s.excess)).toEqual([0, 3]);
    expect(result.excess).toBe(6);
    expect(hdfCoverage(row([set(7, 10), set(6)]), jobs(), true).sets[1].excess).toBe(3);
    expect(hdfCoverage(row(), jobs(job(12)), true).cnc.jobs[0].excess).toBe(2);
  });

  it('excludes disabled rows, keeps links and never assumes a missing server response means zero', () => {
    const disabled = row([set(50, 5, false)]);
    expect(hdfCoverage(disabled, jobs(), true)).toMatchObject({ state: 'none', sets: [{ excess: 0 }] });
    expect(hdfCoverage(disabled, jobs(job(4)), true)).toMatchObject({ state: 'partial', shortage: 6 });
    expect(hdfCoverage(row([set(4)]), jobs(job(6)), true).state).toBe('exact');
    expect(hdfCoverage(row([set(10)]), undefined, true).state).toBe('unknown');
    expect(hdfCoverage(row([{ bazisCutSetId: 7, name: 'Тест' }]), jobs(), true).state).toBe('unknown');
    expect(hdfCoverage(row([set(40)]), jobs(), false).sets).toEqual([]);
    expect(hdfCoverage(row([], { part: undefined }), jobs(), true).state).toBe('pending');
    expect(hdfCoverage(row([], { quantity: 0 }), jobs(job(10)), true).excess).toBe(0);
  });

  it('preserves the previous plan on a linked part marked source_changed by the server', () => {
    const changed = row([set(5)], { status: 'source_changed' });
    changed.part = { ...changed.part!, status: 'source_changed', hdf_height_mm: 500, hdf_width_mm: 200, quantity: 10 };
    const result = hdfOverview(new Map([['1', changed]]), jobs(job(8)), true);
    expect(result).toMatchObject({ area: 0, counts: { stale: 1, excess: 1 }, excess: 3 });
    expect(result.items.get(changed)).toMatchObject({ state: 'stale', balance: '13 из 10', sets: [{ excess: 3 }] });
    changed.part.quantity = null;
    expect(hdfCoverage(changed, jobs(job(12)), true)).toMatchObject({
      known: false, balance: null, cnc: { target: null, assigned: 12, jobs: [{ excess: 0 }] },
    });
  });

  it('distinguishes a missing Bazis list from a confirmed empty list through DTO mapping', () => {
    function mapped(links: object) {
      const [part] = resolveOrderShowHdfDetails({
        header: { orderId: 7 }, hdfDetails: [{ id: 7, quantity: 10, status: 'ok', ...links }],
      });
      return row([], { part });
    }
    expect(hdfCoverage(mapped({}), jobs(), true).state).toBe('unknown');
    expect(hdfCoverage(mapped({}), jobs(job(10)), true).state).toBe('unknown');
    expect(hdfCoverage(mapped({ bazisCutSets: [] }), jobs(), true).state).toBe('none');
    const tie = hdfCoverage(row([set(5, 20)]), jobs(job(8, 20)), true);
    expect(tie.sets[0].excess).toBe(3);
  });

  it('never offsets a shortage with an excess on a different row or counts an outdated area', () => {
    const rows = new Map([
      ['1', row([set(13)])], ['2', row([set(7)])], ['3', row([set(12)], { isStale: true })],
      ['4', row([set(10)])], ['5', row([], { status: 'source_changed' })],
    ]);
    const result = hdfOverview(rows, jobs(), true);
    expect(result).toMatchObject({ quantity: 50, withArea: 3, area: 3, excess: 5,
      counts: { stale: 2, exact: 1, excess: 2, partial: 1 } });
    expect(matchesCoverage(result.items.get(rows.get('3')!)!, 'excess')).toBe(true);
    expect(matchesCoverage(result.items.get(rows.get('3')!)!, 'stale')).toBe(true);
  });
});
