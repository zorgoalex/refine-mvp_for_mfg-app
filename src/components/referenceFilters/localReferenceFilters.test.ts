import { describe, expect, it } from 'vitest';
import { applyLocalFilters, presentOptions, showsInactiveLocal } from './localReferenceFilters';

const rows = [
  { id: 1, name: 'Склад плёнки', workshop: 'Цех 1', qty: 10, active: true, enabled: true },
  { id: 2, name: 'Склад МДФ', workshop: 'Цех 2', qty: 0, active: false, enabled: false },
  { id: 3, name: 'Ёлка', workshop: null, qty: 5, active: true, enabled: true },
];

describe('local «Фильтры» (lists loaded whole)', () => {
  it('search looks in several columns, case- and ё-insensitive; inactive rows only with «Показывать неактивные»', () => {
    const options = { search: { field: 'q', columns: ['name', 'workshop'] }, isActive: (row: typeof rows[number]) => row.active };
    expect(applyLocalFilters(rows, [{ field: 'q', operator: 'contains', value: 'цех' }], options).map((row) => row.id)).toEqual([1]);
    expect(applyLocalFilters(rows, [{ field: 'q', operator: 'contains', value: 'елка' }], options).map((row) => row.id)).toEqual([3]);
    const withInactive = [{ field: 'is_active', operator: 'in', value: [true, false] }, { field: 'q', operator: 'contains', value: 'склад' }];
    expect(showsInactiveLocal(withInactive)).toBe(true);
    expect(applyLocalFilters(rows, withInactive, options).map((row) => row.id)).toEqual([1, 2]);
  });

  it('select (eq), boolean, range and own rules', () => {
    expect(applyLocalFilters(rows, [{ field: 'workshop', operator: 'eq', value: 'Цех 2' }]).map((row) => row.id)).toEqual([2]);
    expect(applyLocalFilters(rows, [{ field: 'enabled', operator: 'eq', value: false }]).map((row) => row.id)).toEqual([2]);
    expect(applyLocalFilters(rows, [{ field: 'qty', operator: 'gte', value: 1 }, { field: 'qty', operator: 'lte', value: 9 }]).map((row) => row.id)).toEqual([3]);
    expect(applyLocalFilters(rows, [{ field: 'x', operator: 'eq', value: 'big' }], { custom: { x: (row) => row.qty > 5 } }).map((row) => row.id)).toEqual([1]);
    expect(applyLocalFilters(rows, [{ field: 'workshop', operator: 'eq', value: '' }])).toHaveLength(3);
  });

  it('options are the values present, sorted naturally, without empties', () => {
    expect(presentOptions(rows, (row) => row.workshop)).toEqual([{ value: 'Цех 1', label: 'Цех 1' }, { value: 'Цех 2', label: 'Цех 2' }]);
  });
});

import { readFileSync } from 'node:fs';

describe('screens with the shared «Фильтры» bar render it', () => {
  it.each([
    'src/pages/groups/GroupsPage.tsx',
    'src/pages/inventory/WarehousesPage.tsx',
    'src/pages/projects/ProjectsList.tsx',
    'src/pages/order_workshops/list.tsx',
    'src/pages/film_vendors/list.tsx',
    'src/pages/configuration/components/broadcasts/BroadcastList.tsx',
    'src/pages/doweling_orders/list.tsx',
  ])('%s', (file) => {
    expect(readFileSync(file, 'utf8')).toMatch(/<ReferenceFilterBar[\s\S]*?storageKey=/);
  });
});
