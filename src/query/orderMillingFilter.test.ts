import { describe, expect, it, vi } from 'vitest';
import { authSession } from '../api/authSession';
import { featureFlags } from '../config/featureFlags';
import { mapOrdersViewQueryToBackend } from './orderPrimaryBootstrap';
import { filterIdsOf, optionsWithChosen } from './orderMillingFilter';
import { buildOrderListFilterFormSync } from '../pages/orders/orderListFilterFormSync';

describe('orders list milling filter', () => {
  it('reads the ids from the form, from the URL text and from a long URL list (object with index keys)', () => {
    expect(filterIdsOf([2, '7', '7', null, 'x', 0])).toEqual([2, 7]);
    expect(filterIdsOf({ 0: '2', 21: '15' })).toEqual([2, 15]);
    expect(filterIdsOf('2,7')).toEqual([2, 7]);
    expect(filterIdsOf(undefined)).toEqual([]);
  });

  it('a chosen milling type always has a caption, never its id: loading, failed or missing reference is a dash', () => {
    const loaded = [{ value: 7, label: 'Модерн' }, { value: 8, label: '' }];
    expect(optionsWithChosen(loaded, [7, 8, 99])).toEqual([
      { value: 7, label: 'Модерн' }, { value: 8, label: '—' }, { value: 99, label: '—' },
    ]);
    expect(optionsWithChosen(undefined, ['7'])).toEqual([{ value: 7, label: '—' }]);
    expect(optionsWithChosen([], undefined)).toEqual([]);
  });

  it('goes to the backend list together with the other filters', () => {
    expect(mapOrdersViewQueryToBackend({ current: 1, pageSize: 20 }, [], [
      { field: 'milling_type_ids', operator: 'in', value: ['2', '7'] },
      { field: 'order_status_id', operator: 'eq', value: '4' },
    ])).toEqual({ page: 1, pageSize: 20, millingTypeIds: [2, 7], orderStatusId: 4 });
  });

  it('«Мои заказы» is the manager, «Создано» is the author — for the current user too', () => {
    const user = vi.spyOn(authSession, 'getUser').mockReturnValue({ id: '7' } as never);
    const map = (...filters: object[]) => mapOrdersViewQueryToBackend({ current: 1, pageSize: 20 }, [], filters);
    const base = { page: 1, pageSize: 20 };
    expect(map({ field: 'created_by', operator: 'eq', value: 7 })).toEqual({ ...base, createdBy: 7 });
    expect(map({ field: 'only_my_orders', operator: 'eq', value: 'true' }, { field: 'order_status_id', operator: 'eq', value: 4 }))
      .toEqual({ ...base, onlyMyOrders: true, orderStatusId: 4 });
    expect(map({ field: 'created_by', operator: 'ne', value: 9 })).toBeNull();
    expect(map({ field: 'doweling_order_name', operator: 'contains', value: 'D' })).toBeNull();
    user.mockRestore();
  });

  it('a money sort of a saved link is dropped for a user without the right to the money', () => {
    const before = featureFlags.useBackendPermissions;
    Object.assign(featureFlags, { useBackendPermissions: true });
    const user = vi.spyOn(authSession, 'getUser').mockReturnValue({ id: '9', role: 'worker', permissions: ['orders.view'] } as never);
    for (const field of ['discount', 'payment_date', 'final_amount', 'debt_amount', 'payment_status_name']) {
      expect(mapOrdersViewQueryToBackend({ current: 1, pageSize: 20 }, [{ field, order: 'asc' }], [])).toEqual({ page: 1, pageSize: 20 });
    }
    user.mockRestore();
    Object.assign(featureFlags, { useBackendPermissions: before });
  });

  it('every sortable column of the list sorts in the backend', () => {
    const user = vi.spyOn(authSession, 'getUser').mockReturnValue({ id: '7', role: 'manager', permissions: ['orders.view', 'orders.view_financials'] } as never);
    for (const [field, sortBy] of [['priority', 'priority'], ['parts_count', 'partsCount'], ['total_area', 'totalArea'], ['total_amount', 'totalAmount'], ['discount', 'discount'], ['surcharge', 'surcharge'], ['payment_date', 'paymentDate']]) {
      expect(mapOrdersViewQueryToBackend({ current: 1, pageSize: 20 }, [{ field, order: 'asc' }], [])).toMatchObject({ sortBy, sortOrder: 'asc' });
    }
    user.mockRestore();
  });

  it('amounts, Базис-проект and another author stay in the backend with the statuses and groups', () => {
    expect(mapOrdersViewQueryToBackend({ current: 1, pageSize: 20 }, [], [
      { field: 'order_status_id', operator: 'eq', value: '4' },
      { field: 'payment_status_id', operator: 'eq', value: 2 },
      { field: 'group_ids', operator: 'in', value: ['g1'] },
      { field: 'final_amount', operator: 'gte', value: '1000.5' },
      { field: 'final_amount', operator: 'lte', value: 0 },
      { field: 'paid_amount', operator: 'gte', value: 1 },
      { field: 'paid_amount', operator: 'lte', value: 2 },
      { field: 'doweling_order_name', operator: 'eq', value: 'D-1' },
      { field: 'created_by', operator: 'eq', value: '987' },
    ])).toEqual({
      page: 1, pageSize: 20, orderStatusId: 4, paymentStatusId: 2, groupIds: ['g1'],
      finalAmountMin: 1000.5, finalAmountMax: 0, paidAmountMin: 1, paidAmountMax: 2, dowelingOrderName: 'D-1', createdBy: 987,
    });
  });

  it('a long list of groups survives the URL (qs turns more than 20 items into an object)', () => {
    const ids = Array.from({ length: 50 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`);
    for (const value of [ids, { ...ids }, ids.join(',')]) {
      const filters = [{ field: 'group_ids', operator: 'in', value }];
      expect(mapOrdersViewQueryToBackend({ current: 1, pageSize: 20 }, [], filters)).toMatchObject({ groupIds: ids });
      expect(buildOrderListFilterFormSync(filters as never, { useBackendOrdersRead: true, canViewUsers: true }).values.group_ids).toEqual(ids);
    }
  });

  it('an author outside the loaded options is shown as «—», never as the id', () => {
    expect(optionsWithChosen([{ value: '7', label: 'ivan' }], 987)).toEqual([{ value: 7, label: 'ivan' }, { value: 987, label: '—' }]);
    expect(optionsWithChosen([{ value: 7, label: 'ivan' }], undefined)).toEqual([{ value: 7, label: 'ivan' }]);
  });

  it('material and film filters go to the backend and back to the form', () => {
    const filters = [
      { field: 'sheet_material_type_ids', operator: 'in', value: ['3'] },
      { field: 'film_ids', operator: 'in', value: { 0: '40000', 1: '7' } },
    ];
    expect(mapOrdersViewQueryToBackend({ current: 1, pageSize: 20 }, [], filters))
      .toEqual({ page: 1, pageSize: 20, sheetMaterialTypeIds: [3], filmIds: [40000, 7] });
    expect(buildOrderListFilterFormSync(filters as never, { useBackendOrdersRead: true, canViewUsers: true }).values)
      .toMatchObject({ sheet_material_type_ids: [3], film_ids: [40000, 7] });
  });
});
