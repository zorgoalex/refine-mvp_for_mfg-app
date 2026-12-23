import { describe, expect, it } from 'vitest';
import { mapOrdersViewQueryToBackend } from './orderPrimaryBootstrap';
import { millingTypeIdsOf, millingTypeOptions } from './orderMillingFilter';

describe('orders list milling filter', () => {
  it('reads the ids from the form, from the URL text and from a long URL list (object with index keys)', () => {
    expect(millingTypeIdsOf([2, '7', '7', null, 'x', 0])).toEqual([2, 7]);
    expect(millingTypeIdsOf({ 0: '2', 21: '15' })).toEqual([2, 15]);
    expect(millingTypeIdsOf('2,7')).toEqual([2, 7]);
    expect(millingTypeIdsOf(undefined)).toEqual([]);
  });

  it('a chosen milling type always has a caption, never its id: loading, failed or missing reference is a dash', () => {
    const loaded = [{ value: 7, label: 'Модерн' }, { value: 8, label: '' }];
    expect(millingTypeOptions(loaded, [7, 8, 99])).toEqual([
      { value: 7, label: 'Модерн' }, { value: 8, label: '—' }, { value: 99, label: '—' },
    ]);
    expect(millingTypeOptions(undefined, ['7'])).toEqual([{ value: 7, label: '—' }]);
    expect(millingTypeOptions([], undefined)).toEqual([]);
  });

  it('goes to the backend list together with the other filters', () => {
    expect(mapOrdersViewQueryToBackend({ current: 1, pageSize: 20 }, [], [
      { field: 'milling_type_ids', operator: 'in', value: ['2', '7'] },
      { field: 'order_status_id', operator: 'eq', value: '4' },
    ])).toEqual({ page: 1, pageSize: 20, millingTypeIds: [2, 7], orderStatusId: 4 });
  });
});
