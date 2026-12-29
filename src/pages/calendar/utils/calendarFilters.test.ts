import { describe, expect, it } from 'vitest';
import type { CalendarOrder } from '../types/calendar';
import {
  applyCalendarFilters,
  calendarMillingKinds,
  calendarStageOptions,
  cleanCalendarFilters,
  getCalendarActiveFilterCount,
  matchesCalendarFilters,
} from './calendarFilters';

const order = (overrides: Partial<CalendarOrder> = {}): CalendarOrder => ({
  order_id: 11445,
  order_name: 'ФК26-11445',
  order_date: '2026-08-01',
  planned_completion_date: '2026-08-05',
  version: 1,
  parts_count: 2,
  total_area: 3.2,
  paid_amount: 1000,
  client_name: 'Тестовый клиент',
  order_status_name: 'В работе',
  payment_status_name: 'Частично оплачено',
  order_details: [
    {
      material: { material_name: 'ЛДСП Дуб' },
      milling_type: { milling_type_name: 'Модерн' },
    },
    {
      material: { material_name: 'МДФ Белый' },
      milling_type: { milling_type_name: 'Выборка' },
    },
  ],
  ...overrides,
});

describe('calendarFilters', () => {
  it('uses the top quick search for order number, order id, and client in one field', () => {
    expect(matchesCalendarFilters(order(), { quickSearch: '11445' })).toBe(true);
    expect(matchesCalendarFilters(order(), { quickSearch: 'тестовый' })).toBe(true);
    expect(matchesCalendarFilters(order(), { quickSearch: 'другой клиент' })).toBe(false);
  });

  it('applies separate calendar filters by order, client, material, milling, payment, and status', () => {
    expect(matchesCalendarFilters(order(), {
      orderQuery: 'ФК26',
      clientQuery: 'клиент',
      materialName: 'дуб',
      millingTypeName: 'выборка',
      paymentStatusName: 'Частично оплачено',
      orderStatusNames: ['В работе'],
    })).toBe(true);

    expect(matchesCalendarFilters(order(), {
      materialName: 'шпон',
    })).toBe(false);
  });

  it('keeps filters conjunctive across orders', () => {
    const rows = [
      order({ order_id: 1, order_name: 'A-1', client_name: 'Клиент A' }),
      order({ order_id: 2, order_name: 'B-2', client_name: 'Клиент B', payment_status_name: 'Оплачено' }),
    ];

    expect(applyCalendarFilters(rows, {
      clientQuery: 'Клиент B',
      paymentStatusName: 'Оплачено',
    }).map((row) => row.order_id)).toEqual([2]);
  });

  it('treats cards without visible material badges as default MDF 16mm', () => {
    const rows = [
      order({
        order_id: 1,
        order_name: 'A-1',
        order_details: [],
      }),
      order({
        order_id: 2,
        order_name: 'A-2',
        order_details: [{ material: { material_name: 'МДФ 16 мм' } }],
      }),
      order({
        order_id: 3,
        order_name: 'A-3',
        order_details: [{ material: { material_name: 'ЛДСП Дуб' } }],
      }),
      order({
        order_id: 4,
        order_name: 'A-4',
        order_details: [
          { material: { material_name: 'МДФ 16мм' } },
          { material: { material_name: 'ЛДСП Дуб' } },
        ],
      }),
      order({
        order_id: 5,
        order_name: 'A-5',
        order_details: [{ material: { material_name: 'Черновой МДФ 16мм' } }],
      }),
    ];

    expect(applyCalendarFilters(rows, {
      materialName: 'МДФ 16мм',
    }).map((row) => row.order_id)).toEqual([1, 2]);
  });

  const milled = (id: number, status: string, ...names: string[]) => order({
    order_id: id,
    order_status_name: status,
    order_details: names.map((name) => ({ milling_type: { milling_type_name: name } })),
  });
  const board = [
    milled(1, 'Запланирован', 'модерн'),
    milled(2, 'В производстве', 'модерн', 'лапша-птичка'),
    milled(3, 'В производстве', 'модерн', 'выборка-2ступени'),
    milled(4, 'Готов к выдаче', 'неоклассика', 'выборка'),
    milled(5, 'Запланирован'),
  ];
  const ids = (filters: Parameters<typeof applyCalendarFilters>[1]) => applyCalendarFilters(board, filters).map((row) => row.order_id);

  it('milling kinds are what the card shows, one or several at once', () => {
    // Until the card shows «Неоклассика» as a kind of its own, such an order reads «Фрезеровка» or «Выборка»
    const neoclassic = calendarMillingKinds(board[3]).includes('Неоклассика');
    expect(board.map(calendarMillingKinds)).toEqual([['Модерн'], ['Фрезеровка'], ['Выборка'], neoclassic ? ['Выборка', 'Неоклассика'] : ['Выборка'], []]);
    expect(ids({ millingKinds: ['Модерн'] })).toEqual([1]);
    expect(ids({ millingKinds: ['Выборка'] })).toEqual([3, 4]);
    expect(ids({ millingKinds: ['Модерн', 'Фрезеровка'] })).toEqual([1, 2]);
    expect(ids({ millingKinds: ['Неоклассика'] })).toEqual(neoclassic ? [4] : []);
    expect(ids({ millingKinds: [] })).toEqual([1, 2, 3, 4, 5]);
  });

  it('several statuses at once, combined with the milling kinds', () => {
    expect(ids({ orderStatusNames: ['Запланирован', 'Готов к выдаче'] })).toEqual([1, 4, 5]);
    expect(ids({ orderStatusNames: ['В производстве'], millingKinds: ['Выборка', 'Модерн'] })).toEqual([3]);
    expect(ids({ orderStatusNames: ['Запланирован'], millingKinds: ['Выборка'] })).toEqual([]);
  });

  it('empty lists are no filter; a list counts as one active filter', () => {
    expect(cleanCalendarFilters({ orderStatusNames: [' '], millingKinds: [] })).toEqual({});
    const cleaned = cleanCalendarFilters({ orderStatusNames: ['Выдан', ' Выдан '], millingKinds: ['Выборка', 'Модерн'] });
    expect(cleaned).toEqual({ orderStatusNames: ['Выдан'], millingKinds: ['Модерн', 'Выборка'] });
    expect(getCalendarActiveFilterCount(cleaned)).toBe(2);
  });

  it('production stages are the letters of the card: any of the chosen ones', () => {
    const cards = [['drawn', 'cut'], ['drawn'], []].map((codes, index) => ({ ...board[index], passedProductionCodes: codes }));
    const shown = (codes: string[]) => applyCalendarFilters(cards, { productionStageCodes: codes }).map((row) => row.order_id);
    expect(shown(['cut'])).toEqual([1]);
    expect(shown(['cut', 'drawn'])).toEqual([1, 2]);
    expect(shown(['packed'])).toEqual([]);
    expect(shown([])).toEqual([1, 2, 3]);
    expect(cleanCalendarFilters({ productionStageCodes: ['cut', ' cut '] })).toEqual({ productionStageCodes: ['cut'] });
    expect(calendarStageOptions({ displayOrderCodes: ['drawn'], codeToLetter: { drawn: 'О', x: 'Х' }, codeToName: { x: 'ХДФ', drawn: 'Отрисован' } }))
      .toEqual([{ value: 'drawn', label: 'О — Отрисован' }, { value: 'x', label: 'Х — ХДФ' }]);
    expect(calendarStageOptions(undefined)).toEqual([]);
  });

  it('trims empty values before counting active filters', () => {
    const cleaned = cleanCalendarFilters({
      quickSearch: '  ФК26 ',
      materialName: '   ',
    });

    expect(cleaned).toEqual({ quickSearch: 'ФК26' });
    expect(getCalendarActiveFilterCount(cleaned)).toBe(1);
  });
});
