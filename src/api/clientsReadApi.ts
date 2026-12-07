import type { LdspStage } from './ldspBoardApi';
import { apiRoutes } from './apiRoutes';
import { httpClient } from './httpClient';
import { withQuery } from './ordersApi';

export interface ClientListFacts {
  clientId: number;
  primaryPhone: string | null;
  phonesCount: number;
  /** Orders the user may see; `null` — the user may not see orders. */
  orders: { count: number; last: { orderId: number; orderName: string; orderDate: string | null } | null } | null;
}

/** «Клиенты»: телефон, число заказов и последний заказ для клиентов одной страницы списка (backend). */
export const clientsReadApi = {
  async listFacts(clientIds: readonly number[]): Promise<ClientListFacts[]> {
    const ids = [...new Set(clientIds.filter((id) => Number.isInteger(id) && id > 0))].slice(0, 100);
    if (ids.length === 0) return [];
    const response = await httpClient.get<{ data: ClientListFacts[] }>(withQuery(apiRoutes.clientsRead.listFacts, { ids: ids.join(',') }));
    return response.data ?? [];
  },
};

/** Заказ клиента во вкладке «Заказы»; денег нет, если у пользователя нет права видеть финансы заказов. */
export interface ClientOrder {
  orderId: number;
  orderName: string;
  fullNumber: string | null;
  orderDate: string | null;
  orderStatusName: string | null;
  productionStatusName: string | null;
  /** Absent without the right to see order financials, as the money. */
  paymentStatusName?: string | null;
  finalAmount?: number;
  paidAmount?: number;
  debtAmount?: number;
}

export interface ClientOrdersResponse {
  data: ClientOrder[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  /** Какие заказы показаны: все заказы клиента или только свои (автор или менеджер). */
  scope: 'all' | 'own';
  /** Итог по всем страницам; нет без права видеть финансы. */
  summary?: { finalAmount: number; paidAmount: number; debtAmount: number };
}

/** Карточка клиента, «Заказы»: область видимости заказов применяет backend. */
/** Sorting of a client card tab over all pages (the server sorts; ties — the newest first). */
export interface ClientTabSort<K extends string> { key: K; direction: 'asc' | 'desc' }
export type ClientOrderSortKey = 'number' | 'date' | 'status' | 'production' | 'payment' | 'final' | 'paid' | 'debt';
export type ClientPaymentSortKey = 'date' | 'amount' | 'type' | 'order' | 'notes';

export const clientOrdersApi = {
  list(clientId: number, page: number, pageSize: number, sort?: ClientTabSort<ClientOrderSortKey>): Promise<ClientOrdersResponse> {
    return httpClient.get<ClientOrdersResponse>(withQuery(apiRoutes.clientsRead.orders(clientId), {
      page, pageSize, ...(sort ? { sort: sort.key, order: sort.direction } : {}),
    }));
  },
};

/** One payment of an order of the client («Платежи» of the client card). */
export interface ClientPayment {
  paymentId: number;
  paymentDate: string;
  amount: number;
  typePaidName: string | null;
  notes: string | null;
  /** The payment came from 1C. */
  fromOnec: boolean;
  order: { orderId: number; orderName: string; fullNumber: string | null };
}

export interface ClientPaymentsResponse {
  data: ClientPayment[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  /** «own»: only payments of the user's own orders; «restricted»: of the orders the user otherwise has access to. */
  scope: 'all' | 'own' | 'restricted';
  summary: { amount: number };
}

export const clientPaymentsApi = {
  list(clientId: number, page: number, pageSize: number, sort?: ClientTabSort<ClientPaymentSortKey>): Promise<ClientPaymentsResponse> {
    return httpClient.get<ClientPaymentsResponse>(withQuery(apiRoutes.clientsRead.payments(clientId), {
      page, pageSize, ...(sort ? { sort: sort.key, order: sort.direction } : {}),
    }));
  },
};

export type ClientPersonTypeCode = 'individual' | 'legal';
export type ClientRecencySegment = 'active' | 'sleeping' | 'lost' | 'no_orders';
export type ClientFrequencyBucket = '1' | '2-3' | '4-9' | '10+';

export interface ClientsDashboardResponse {
  dateFrom: string;
  dateTo: string;
  personType: ClientPersonTypeCode | null;
  totals: { clients: number; newClients: number; buyers: number; repeatBuyers: number; orders: number; amount: string; paid: string };
  byDay: Array<{ date: string; newClients: number; orders: number; amount: string }>;
  byRecency: Array<{ segment: ClientRecencySegment; clients: number; amount: string }>;
  byFrequency: Array<{ bucket: ClientFrequencyBucket; clients: number; amount: string }>;
  byPersonType: Array<{ personType: ClientPersonTypeCode; buyers: number; orders: number; amount: string }>;
  topClients: Array<{ clientId: number; clientName: string; orders: number; amount: string; paid: string; lastOrderDate: string }>;
  toReactivate: Array<{
    clientId: number; clientName: string; phone: string | null; orders: number; amount: string; lastOrderDate: string; daysSince: number;
    /** Дата документа 1С или заказа распила за последние 90 дней: клиент не спит в других источниках. Нет у старого backend. */
    activeElsewhereDate?: string | null;
  }>;
  /** Другие источники (1С, Базис-распил, ЛДСП, переделки). Нет у старого backend — разделов просто не показывать. */
  sources?: ClientsAnalyticsSources;
  onec?: {
    linkedClients: number;
    buyers: number;
    totals: OnecMoney[];
    byDay: Array<{ date: string; shipped: string; received: string; shipments: number }>;
    topClients: Array<{ clientId: number; clientName: string; shipments: number; shipped: string; received: string; lastShipmentDate: string }>;
  };
  saw?: {
    allOrders: number;
    /** Заказы распила периода без клиента вообще (не зависит от выбранного типа клиента). */
    withoutClient: number;
    orders: number;
    clients: number;
    sheets: number;
    areaM2: string;
    byDay: Array<{ date: string; orders: number }>;
    topClients: Array<{ clientId: number; clientName: string; orders: number; sheets: number; lastOrderDate: string }>;
  };
  ldsp?: { byStage: Array<{ stage: LdspStage; cards: number }>; done: number; averageDaysToDone: number | null };
  rework?: { rounds: number; orders: number; byReason: Array<{ reason: string | null; rounds: number }> };
}

/** Какие другие источники аналитики видит пользователь (каждый — по праву своего экрана). */
export interface ClientsAnalyticsSources {
  onec: boolean;
  saw: boolean;
  ldsp: boolean;
}

/** Проведённые документы 1С покупателя в одной валюте. */
export interface OnecMoney {
  currency: string | null;
  ordered: string;
  shipped: string;
  received: string;
  refunded: string;
}

export interface ClientAnalyticsCard {
  client: {
    clientId: number;
    clientName: string;
    personType: ClientPersonTypeCode;
    isActive: boolean;
    notes: string | null;
    createdAt: string | null;
    phones: Array<{ phone: string; isPrimary: boolean }>;
  };
  totals: {
    orders: number;
    ordersInProgress: number;
    amount: string;
    paid: string;
    debt: string;
    discount: string;
    area: string;
    parts: number;
    firstOrderDate: string | null;
    lastOrderDate: string | null;
    daysSinceLastOrder: number | null;
    averageIntervalDays: number | null;
    payments: number;
    lastPaymentDate: string | null;
  };
  byMonth: Array<{ month: string; orders: number; amount: string; paid: string }>;
  paymentTypes: Array<{ typePaidName: string | null; count: number; amount: string }>;
  orders: Array<{ orderId: number; orderName: string; orderDate: string | null; statusName: string | null; paymentStatusName: string | null; amount: string; paid: string; debt: string }>;
  payments: Array<{ paymentId: number; paymentDate: string; amount: string; typePaidName: string | null; orderId: number; orderName: string }>;
  /** Поля ниже — только у нового backend. */
  sources?: ClientsAnalyticsSources;
  lastActivity?: { date: string | null; source: 'order' | 'onec' | 'saw' | null };
  onec?: {
    linked: boolean;
    totals: Array<OnecMoney & { balance: string }>;
    documents: { orders: number; shipments: number; receipts: number; refunds: number };
    firstDate: string | null;
    lastDate: string | null;
    byMonth: Array<{ month: string; shipped: string; received: string }>;
  };
  saw?: {
    orders: number;
    sheets: number;
    areaM2: string;
    firstOrderDate: string | null;
    lastOrderDate: string | null;
    byMonth: Array<{ month: string; orders: number }>;
    latest: Array<{ sawOrderId: number; folderName: string; orderDate: string | null; sheets: number | null; ldspStage: LdspStage | null }>;
  };
  ldsp?: { byStage: Array<{ stage: LdspStage; cards: number }>; averageDaysToDone: number | null };
  rework?: { rounds: number; orders: number; lastStartedAt: string | null; byReason: Array<{ reason: string | null; rounds: number }> };
}

/** «+Клиенты (аналитика)»: дашборд и карточка клиента считает backend (права проверяются там же). */
export const clientsAnalyticsApi = {
  dashboard(params: { dateFrom: string; dateTo: string; personType?: ClientPersonTypeCode }): Promise<ClientsDashboardResponse> {
    return httpClient.get<ClientsDashboardResponse>(withQuery(apiRoutes.clientsRead.analyticsDashboard, params));
  },

  card(clientId: number): Promise<ClientAnalyticsCard> {
    if (!Number.isInteger(clientId) || clientId <= 0) throw new Error('clientId must be a positive integer');
    return httpClient.get<ClientAnalyticsCard>(apiRoutes.clientsRead.analyticsCard(clientId));
  },
};
