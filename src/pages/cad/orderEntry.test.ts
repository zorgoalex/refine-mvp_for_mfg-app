import { describe, expect, it } from 'vitest';
import type { SheetOrder } from '@shared/cad-sheets';
import { createTransfer, takeTransfer, resolveTransfer, canPlan, snapshotRows, supportsCadEntry } from './orderEntry';

const rows = [1, 2, 3, 4, 5].map((i) => ({
  detail_id: i + 10,
  detail_number: i,
  quantity: 2,
  width: 400,
  height: 800,
  sheet_material_type_id: 8,
}));
const order = {
  id: 33,
  name: '3339',
  details: rows.map((r) => ({
    id: r.detail_id,
    pos: r.detail_number,
    n: r.quantity,
    w: r.width,
    h: r.height,
    stock: 8,
  })),
} as SheetOrder;
const positions = snapshotRows([...rows].reverse(), [12, 11])!;
const request = { orderId: 33, owner: 'a', mode: 'jobs' as const, rows: positions };

describe('Evolution order → CAD', () => {
  it('resolves against the complete snapshot in server order, including all copies', () => {
    expect(resolveTransfer(request, [order])).toEqual([0, 1, 2, 3]);
    expect(resolveTransfer({ ...request, mode: 'focus', rows: snapshotRows(rows, [13])! }, [order])).toEqual([4]);
    expect(resolveTransfer(request, [order, order])).toBeNull();
    expect(resolveTransfer(request, [{ ...order, id: 55 }])).toBeNull();
  });
  it.each([{ id: 88 }, { pos: 4 }, { n: 3 }, { stock: 100 }, { w: 88 }, { h: 12 }])(
    'rejects a changed row %o',
    (change) => {
      const details = order.details.map((r, i) => (i === 1 ? { ...r, ...change } : r));
      expect(resolveTransfer(request, [{ ...order, details }])).toBeNull();
    }
  );
  it('never transfers a subset or an unknown material', () => {
    expect(snapshotRows(rows, [11, 99])).toBeNull();
    expect(snapshotRows([{ ...rows[0], sheet_material_type_id: null }], [11])).toBeNull();
    expect(snapshotRows(rows, [])).toBeNull();
    expect(snapshotRows(rows, [11, 11])).toBeNull();
  });
  it('consumes only the last push for this actor and order, once', () => {
    const old = createTransfer(request),
      key = createTransfer(request);
    expect(takeTransfer(old, 'a', 33, 'PUSH')).toBeUndefined();
    expect(takeTransfer(key, 'a', 33, 'PUSH')).toEqual(request);
    expect(takeTransfer(key, 'a', 33, 'PUSH')).toBeUndefined();
    for (const [owner, id, kind] of [
      ['a', 33, 'POP'],
      ['b', 33, 'PUSH'],
      ['a', 34, 'PUSH'],
    ] as const) {
      const token = createTransfer(request);
      expect(takeTransfer(token, owner, id, kind)).toBeUndefined();
      expect(takeTransfer(token, 'a', 33, 'PUSH')).toBeUndefined();
    }
  });
  it('checks individual rights and capabilities without requiring cut.manage or Bazis', () => {
    const caps = { enabled: true, editorEnabled: true, independentInstances: true, sheetsEnabled: true };
    const rights = ['orders.view', 'cad.view', 'cad.edit', 'cut.view'];
    expect(canPlan(caps, (r) => rights.includes(r))).toBe(true);
    for (const missing of rights) expect(canPlan(caps, (r) => r !== missing)).toBe(false);
    for (const key of Object.keys(caps)) expect(canPlan({ ...caps, [key]: false }, () => true)).toBe(false);
    expect(canPlan(undefined, () => true)).toBe(false);
  });
});

it('offers the order entry only in NewLine and the existing Evolution card', () => {
  expect(supportsCadEntry('workbench')).toBe(true);
  expect(supportsCadEntry('evolution')).toBe(true);
  for (const variant of ['legacy', 'line', 'air', 'neutral', undefined]) {
    expect(supportsCadEntry(variant)).toBe(false);
  }
});
