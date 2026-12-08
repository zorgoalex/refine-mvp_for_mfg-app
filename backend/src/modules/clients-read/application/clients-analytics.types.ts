/** Longest period of the clients dashboard. */
export const CLIENTS_DASHBOARD_MAX_DAYS = 366;

export type ClientPersonType = 'individual' | 'legal';

export interface ClientsDashboardQuery {
  /** Inclusive period (order date / client creation date), at most {@link CLIENTS_DASHBOARD_MAX_DAYS} days. */
  dateFrom: string;
  dateTo: string;
  /** Limit everything to physical persons or to companies. */
  personType?: ClientPersonType;
}

/** How long ago the client ordered last, as of today. */
export const CLIENT_RECENCY_SEGMENTS = ['active', 'sleeping', 'lost', 'no_orders'] as const;
export type ClientRecencySegment = (typeof CLIENT_RECENCY_SEGMENTS)[number];
/** Days since the last order: up to 90 — active, up to 365 — sleeping, more — lost. */
export const ACTIVE_DAYS = 90;
export const SLEEPING_DAYS = 365;

/** Number of orders over the whole history. */
export const CLIENT_FREQUENCY_BUCKETS = ['1', '2-3', '4-9', '10+'] as const;
export type ClientFrequencyBucket = (typeof CLIENT_FREQUENCY_BUCKETS)[number];

/**
 * Dashboard of the clients analytics. Only real orders are counted (not deleted, not CRM requests or
 * drafts); an order amount is coalesce(final_amount, total_amount). Amounts are decimal strings.
 */
export interface ClientsDashboardDto extends ClientsDashboardSourcesDto {
  dateFrom: string;
  dateTo: string;
  personType: ClientPersonType | null;
  totals: {
    /** All clients (of the chosen person type). */
    clients: number;
    /** Created in the period. */
    newClients: number;
    /** Ordered in the period. */
    buyers: number;
    /** Of them, with at least two orders over the whole history. */
    repeatBuyers: number;
    /** Orders of the period and their amounts. */
    orders: number;
    amount: string;
    paid: string;
  };
  /** Every day of the period, oldest first. */
  byDay: Array<{ date: string; newClients: number; orders: number; amount: string }>;
  /** All clients by how long ago they ordered last (as of today) with their lifetime revenue. */
  byRecency: Array<{ segment: ClientRecencySegment; clients: number; amount: string }>;
  /** Clients who ordered at least once, by their number of orders over the whole history. */
  byFrequency: Array<{ bucket: ClientFrequencyBucket; clients: number; amount: string }>;
  /** Orders of the period by person type. */
  byPersonType: Array<{ personType: ClientPersonType; buyers: number; orders: number; amount: string }>;
  /** Largest clients of the period, at most ten. */
  topClients: Array<{ clientId: number; clientName: string; orders: number; amount: string; paid: string; lastOrderDate: string }>;
  /** Sleeping clients with the largest lifetime revenue — whom to call back, at most ten. */
  toReactivate: Array<{
    clientId: number; clientName: string; phone: string | null; orders: number; amount: string; lastOrderDate: string; daysSince: number;
    /**
     * The client is not asleep elsewhere: the date of a posted 1C document or a saw order of the last
     * {@link ACTIVE_DAYS} days (only from the sources the reader may see), otherwise null.
     */
    activeElsewhereDate: string | null;
  }>;
}

/** Everything about one client for the analytics card. Months without orders or payments are zero. */
export interface ClientAnalyticsCardDto extends ClientAnalyticsCardSourcesDto {
  client: {
    clientId: number;
    clientName: string;
    personType: ClientPersonType;
    isActive: boolean;
    notes: string | null;
    createdAt: string | null;
    phones: Array<{ phone: string; isPrimary: boolean }>;
  };
  totals: {
    orders: number;
    /** Orders not yet handed to the client. */
    ordersInProgress: number;
    amount: string;
    paid: string;
    /**
     * The client's balance: ordered − paid over all orders, the same figure as `debt_sum` of the analytics
     * list. Positive — the client owes; negative — an overpayment; an overpaid order offsets an unpaid one.
     */
    debt: string;
    discount: string;
    area: string;
    parts: number;
    firstOrderDate: string | null;
    lastOrderDate: string | null;
    daysSinceLastOrder: number | null;
    /** Average number of days between consecutive orders; `null` with fewer than two orders. */
    averageIntervalDays: number | null;
    payments: number;
    lastPaymentDate: string | null;
  };
  /** The last twelve calendar months, oldest first. */
  byMonth: Array<{ month: string; orders: number; amount: string; paid: string }>;
  paymentTypes: Array<{ typePaidName: string | null; count: number; amount: string }>;
  /** The last thirty orders, newest first. */
  orders: Array<{
    orderId: number;
    orderName: string;
    orderDate: string | null;
    statusName: string | null;
    paymentStatusName: string | null;
    amount: string;
    paid: string;
    /** The unpaid rest of this order, never negative. */
    debt: string;
  }>;
  /** The last thirty payments, newest first. */
  payments: Array<{ paymentId: number; paymentDate: string; amount: string; typePaidName: string | null; orderId: number; orderName: string }>;
}

/**
 * Sources besides the ERP orders that the analytics reads for a reader, each one only with the right of its own screen:
 * 1C documents of the counterparty (`clients.onec_documents.view`), Bazis saw orders (`bazis_saw_orders.view`, module
 * on) and the «ЛДСП-работы» board (`ldsp_board.view`, board on). Their figures are shown apart from the ERP orders and
 * never added to them: one deal is often both an ERP order and a 1C customer order.
 */
export interface ClientsAnalyticsSources {
  onec: boolean;
  saw: boolean;
  ldsp: boolean;
}

/** Currency of the charts of 1C money; totals are given per currency and never added across currencies. */
export const ONEC_CHART_CURRENCY = 'KZT';

/** Posted 1C money of a set of documents in one currency. */
export interface OnecMoneyDto {
  currency: string | null;
  /** Customer orders. */
  ordered: string;
  /** Sales shipments (realizations). */
  shipped: string;
  /** Cash and bank receipts. */
  received: string;
  /** Cash and bank refunds to the customer. */
  refunded: string;
}

export const LDSP_STAGES = ['to_saw', 'sawn', 'edged', 'drilled', 'done'] as const;
export type LdspStage = (typeof LDSP_STAGES)[number];

/** Sections of the dashboard read from the other sources; a section is absent when the reader may not see it. */
export interface ClientsDashboardSourcesDto {
  sources: ClientsAnalyticsSources;
  /** 1C: posted documents of the period of the clients linked to a 1C counterparty (of the chosen person type). */
  onec?: {
    /** Clients linked to a 1C counterparty / all clients of the type. */
    linkedClients: number;
    /** Linked clients with a posted shipment in the period. */
    buyers: number;
    totals: OnecMoneyDto[];
    /** Every day of the period in {@link ONEC_CHART_CURRENCY}. */
    byDay: Array<{ date: string; shipped: string; received: string; shipments: number }>;
    /** Largest linked clients of the period by shipments in {@link ONEC_CHART_CURRENCY}, at most ten. */
    topClients: Array<{ clientId: number; clientName: string; shipments: number; shipped: string; received: string; lastShipmentDate: string }>;
  };
  /** Bazis saw orders of the period (by order date); a saw order belongs to a client through its linked 1C customer order. */
  saw?: {
    /** All saw orders of the period, of any client or of none. */
    allOrders: number;
    /** Of them, those of no client at all (whatever the person type chosen): no live 1C order or its counterparty is no client. */
    withoutClient: number;
    /** Of them, those of a client (of the chosen person type). */
    orders: number;
    clients: number;
    sheets: number;
    areaM2: string;
    byDay: Array<{ date: string; orders: number }>;
    topClients: Array<{ clientId: number; clientName: string; orders: number; sheets: number; lastOrderDate: string }>;
  };
  /** «ЛДСП-работы»: the saw orders of clients (of the chosen person type) on the board. */
  ldsp?: {
    /**
     * Orders by their stage now, as the board shows it (an order without a row of its own stands in «К распилу», a copy
     * merged into it counts). «done» — every finished order, not only those of the period.
     */
    byStage: Array<{ stage: LdspStage; cards: number }>;
    /** Orders first moved to «Готово» in the period and the average days from ERP receiving the order to that move. */
    done: number;
    averageDaysToDone: number | null;
  };
  /** «Переделка» of ERP orders: rounds started in the period (a false alarm is not counted). */
  rework: {
    rounds: number;
    orders: number;
    byReason: Array<{ reason: string | null; rounds: number }>;
  };
}

/** Sections of the card of one client read from the other sources; absent when the reader may not see them. */
export interface ClientAnalyticsCardSourcesDto {
  sources: ClientsAnalyticsSources;
  /**
   * The latest date the client did anything in any source the reader may see: an ERP order, a posted 1C document,
   * a saw order. The recency of the list and the dashboard looks at ERP orders only; this one looks wider.
   */
  lastActivity: { date: string | null; source: 'order' | 'onec' | 'saw' | null };
  onec?: {
    /** The client has a 1C counterparty; without one every figure below is empty. */
    linked: boolean;
    totals: Array<OnecMoneyDto & { balance: string }>;
    /** Posted documents by group. */
    documents: { orders: number; shipments: number; receipts: number; refunds: number };
    firstDate: string | null;
    lastDate: string | null;
    /** The last twelve months in {@link ONEC_CHART_CURRENCY}. */
    byMonth: Array<{ month: string; shipped: string; received: string }>;
  };
  saw?: {
    orders: number;
    sheets: number;
    areaM2: string;
    firstOrderDate: string | null;
    lastOrderDate: string | null;
    byMonth: Array<{ month: string; orders: number }>;
    /** The latest ten saw orders; `ldspStage` only when the reader may see the board. */
    latest: Array<{ sawOrderId: number; folderName: string; orderDate: string | null; sheets: number | null; ldspStage: LdspStage | null }>;
  };
  /** The saw orders of the client on the board: by stage now and the average days to the first «Готово». */
  ldsp?: {
    byStage: Array<{ stage: LdspStage; cards: number }>;
    averageDaysToDone: number | null;
  };
  rework: {
    rounds: number;
    orders: number;
    lastStartedAt: string | null;
    byReason: Array<{ reason: string | null; rounds: number }>;
  };
}
