import { describe, expect, it } from 'vitest';
import type { ClientAnalyticsCard, ClientsDashboardResponse } from '../../api/clientsReadApi';
import { activeElsewhereText, cardSourcesView, dashboardSourcesView, splitByCurrency } from './clientsAnalyticsSources';

const baseDashboard: ClientsDashboardResponse = {
  dateFrom: '2026-11-01', dateTo: '2026-11-30', personType: null,
  totals: { clients: 200, newClients: 0, buyers: 0, repeatBuyers: 0, orders: 0, amount: '0', paid: '0' },
  byDay: [], byRecency: [], byFrequency: [], byPersonType: [], topClients: [], toReactivate: [],
};

const baseCard: ClientAnalyticsCard = {
  client: { clientId: 5, clientName: 'ИП Алер', personType: 'legal', isActive: true, notes: null, createdAt: null, phones: [] },
  totals: {
    orders: 1, ordersInProgress: 0, amount: '0', paid: '0', debt: '0', discount: '0', area: '0', parts: 0,
    firstOrderDate: '2026-03-01', lastOrderDate: '2026-03-01', daysSinceLastOrder: 280, averageIntervalDays: null, payments: 0, lastPaymentDate: null,
  },
  byMonth: [], paymentTypes: [], orders: [], payments: [],
};

describe('«+Клиенты»: другие источники', () => {
  it('старый backend без разделов — разделов нет', () => {
    expect(dashboardSourcesView(baseDashboard)).toEqual({ onec: null, saw: null, ldsp: null, rework: null });
    expect(cardSourcesView(baseCard)).toEqual({ lastActivity: null, onec: null, saw: null, ldsp: null, rework: null });
    expect(activeElsewhereText(undefined)).toBeNull();
    expect(activeElsewhereText('2026-11-20')).toBe('есть движение в 1С или распиле: 20.11.2026');
  });

  it('деньги 1С: тенге отдельно, другие валюты не складываются; долг = отгружено − (получено − возвраты)', () => {
    const split = splitByCurrency([
      { currency: 'USD', ordered: '10', shipped: '10', received: '0', refunded: '0' },
      { currency: 'KZT', ordered: '900', shipped: '800', received: '700', refunded: '50' },
    ]);
    expect(split.main).toEqual({ currency: 'KZT', ordered: 900, shipped: 800, received: 700, refunded: 50, balance: 150 });
    expect(split.other.map((row) => row.currency)).toEqual(['USD']);
    expect(splitByCurrency([]).main).toBeNull();
  });

  it('дашборд: доля связанных с 1С, заказы распила без клиента, стадии доски по порядку, причины переделок', () => {
    const view = dashboardSourcesView({
      ...baseDashboard,
      sources: { onec: true, saw: true, ldsp: true },
      onec: { linkedClients: 50, buyers: 10, totals: [{ currency: 'KZT', ordered: '1', shipped: '400', received: '300', refunded: '0' }], byDay: [{ date: '2026-11-01', shipped: '400', received: '300', shipments: 2 }], topClients: [] },
      saw: { allOrders: 30, withoutClient: 6, orders: 9, clients: 4, sheets: 55, areaM2: '120.50', byDay: [{ date: '2026-11-01', orders: 3 }], topClients: [] },
      ldsp: { byStage: [{ stage: 'sawn', cards: 3 }, { stage: 'done', cards: 1 }], done: 1, averageDaysToDone: 2.5 },
      rework: { rounds: 3, orders: 2, byReason: [{ reason: 'Брак', rounds: 2 }, { reason: null, rounds: 1 }] },
    });
    expect(view.onec).toMatchObject({ linkedClients: 50, linkedShare: 0.25, buyers: 10, days: [{ date: '2026-11-01', value: 400, count: 2 }] });
    expect(view.onec?.main?.balance).toBe(100);
    // «без клиента» — с backend, а не «всего минус клиенты выбранного типа» (при фильтре «Компании» это были бы и физлица)
    expect(view.saw).toMatchObject({ orders: 9, withoutClient: 6, area: 120.5, days: [{ date: '2026-11-01', value: 3 }] });
    // на дашборде — только этапы в работе: готовые за всё время перекрыли бы остальные
    expect(view.ldsp?.stages.map((row) => [row.label, row.cards, row.share])).toEqual([['К распилу', 0, 0], ['Распилено', 3, 1], ['Закромлено', 0, 0], ['Присажено', 0, 0]]);
    expect(view.ldsp?.inWork).toBe(3);
    expect(view.rework?.reasons).toEqual([{ name: 'Брак', rounds: 2, share: 2 / 3 }, { name: 'Причина не уточнена', rounds: 1, share: 1 / 3 }]);
  });

  it('карточка: активность свежее заказов ERP, месяцы 1С с поступлениями, стадия доски у заказа распила', () => {
    const view = cardSourcesView({
      ...baseCard,
      sources: { onec: true, saw: true, ldsp: true },
      lastActivity: { date: '2026-11-25', source: 'saw' },
      onec: {
        linked: true, totals: [{ currency: 'KZT', ordered: '900', shipped: '800', received: '700', refunded: '0', balance: '100' }],
        documents: { orders: 3, shipments: 4, receipts: 5, refunds: 0 }, firstDate: '2026-01-05', lastDate: '2026-11-20',
        byMonth: [{ month: '2025-12', shipped: '0', received: '0' }, { month: '2026-01', shipped: '400', received: '100' }, { month: '2026-02', shipped: '200', received: '0' }],
      },
      saw: {
        orders: 1, sheets: 5, areaM2: '20.10', firstOrderDate: '2026-11-25', lastOrderDate: '2026-11-25',
        byMonth: [{ month: '2026-11', orders: 1 }],
        latest: [{ sawOrderId: 31, folderName: '9812-Антрацит', orderDate: '2026-11-25', sheets: 5, ldspStage: 'edged' }],
      },
      rework: { rounds: 0, orders: 0, lastStartedAt: null, byReason: [] },
    });
    expect(view.lastActivity).toEqual({ date: '2026-11-25', source: 'заказ распила', newerThanOrders: true });
    expect(view.onec?.months.map((month) => [month.label, month.year, month.value, month.second, month.share])).toEqual([
      ['дек', '2025', 0, 0, 0], ['янв', '2026', 400, 100, 1], ['фев', null, 200, 0, 0.5],
    ]);
    expect(view.saw?.latest[0]).toEqual({ sawOrderId: 31, folderName: '9812-Антрацит', orderDate: '2026-11-25', sheets: 5, stage: 'Закромлено' });
    expect(view.ldsp).toBeNull();

    const onlyOrders = cardSourcesView({ ...baseCard, lastActivity: { date: '2026-03-01', source: 'order' } });
    expect(onlyOrders.lastActivity).toEqual({ date: '2026-03-01', source: 'заказ ERP', newerThanOrders: false });
  });
});
