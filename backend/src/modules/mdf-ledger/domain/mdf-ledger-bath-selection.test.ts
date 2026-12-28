import { describe, expect, it } from 'vitest';
import { selectMdfBath, type MdfBathPlacement } from './mdf-ledger-bath-selection';

const placement = (fields: Partial<MdfBathPlacement>): MdfBathPlacement =>
  ({ orderId: 1, detailId: 1, quantity: 1, effectiveSheet: true, hdf: false, mdf: true, deleted: false, ...fields });

describe('selectMdfBath', () => {
  it('sums effective sheets, without HDF parts', () => {
    expect(selectMdfBath([placement({}), placement({}), placement({ detailId: 2, effectiveSheet: false }), placement({ detailId: 3, hdf: true })]))
      .toEqual({ complete: true, items: [{ orderId: 1, detailId: 1, quantity: 2 }] });
  });

  it('a detail that is not MDF now is not in the bath; nothing of MDF is no bath', () => {
    expect(selectMdfBath([placement({}), placement({ detailId: 2, mdf: false })])!.items).toEqual([{ orderId: 1, detailId: 1, quantity: 1 }]);
    expect(selectMdfBath([placement({ mdf: false })])).toBeNull();
  });

  it('a deleted detail leaves the bath; a bath that lost all its details stays, incomplete', () => {
    expect(selectMdfBath([placement({}), placement({ detailId: 2, deleted: true })])).toEqual({ complete: true, items: [{ orderId: 1, detailId: 1, quantity: 1 }] });
    expect(selectMdfBath([placement({ deleted: true })])).toEqual({ complete: false, items: [] });
  });

  it('an unresolved placement makes the composition incomplete, never a smaller complete one', () => {
    expect(selectMdfBath([placement({}), placement({ orderId: null, detailId: 5 })])).toMatchObject({ complete: false, items: [{ detailId: 1, quantity: 1 }] });
    expect(selectMdfBath([placement({ quantity: 0 })])).toEqual({ complete: false, items: [] });
    expect(selectMdfBath([placement({}), placement({ orderId: 2 })])).toMatchObject({ complete: false });
  });
});
