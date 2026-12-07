// «+Клиенты (аналитика)»: разделы других источников — 1С, Базис-распил, «ЛДСП-работы», переделки. Чистые функции.
import dayjs from 'dayjs';
import type { ClientAnalyticsCard, ClientsDashboardResponse, OnecMoney } from '../../api/clientsReadApi';
import { LDSP_STAGES, type LdspStage } from '../../api/ldspBoardApi';
import { LDSP_STAGE_TITLES } from '../ldspBoard/ldspBoardModel';

/** Валюта графиков и топа 1С (так же считает backend); итоги в других валютах показываются отдельной строкой. */
export const ONEC_CHART_CURRENCY = 'KZT';

export const SOURCES_NOTE = 'Данные 1С и Базис-распила показаны отдельно и не складываются с заказами ERP: одна сделка часто есть и там, и там.';

const number = (value: string | number | null | undefined) => Number(value) || 0;
const MONTHS = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'] as const;

export interface OnecMoneyView {
  currency: string;
  ordered: number;
  shipped: number;
  received: number;
  refunded: number;
  /** Отгружено минус (получено − возвращено): плюс — клиент должен, минус — аванс. */
  balance: number;
}

function moneyView(row: OnecMoney): OnecMoneyView {
  const shipped = number(row.shipped);
  const received = number(row.received);
  const refunded = number(row.refunded);
  return {
    currency: row.currency ?? '—', ordered: number(row.ordered), shipped, received, refunded,
    balance: Math.round((shipped - (received - refunded)) * 100) / 100,
  };
}

/** Итог в валюте графиков и итоги в остальных валютах (никогда не складываются). */
export function splitByCurrency(rows: OnecMoney[]): { main: OnecMoneyView | null; other: OnecMoneyView[] } {
  const views = rows.map(moneyView);
  return {
    main: views.find((row) => row.currency === ONEC_CHART_CURRENCY) ?? null,
    other: views.filter((row) => row.currency !== ONEC_CHART_CURRENCY),
  };
}

export interface DashboardSourcesView {
  onec: null | {
    linkedClients: number;
    /** Доля клиентов, связанных с контрагентом 1С, 0..1. */
    linkedShare: number | null;
    buyers: number;
    main: OnecMoneyView | null;
    other: OnecMoneyView[];
    days: Array<{ date: string; value: number; count: number }>;
    top: NonNullable<ClientsDashboardResponse['onec']>['topClients'];
  };
  saw: null | {
    allOrders: number;
    orders: number;
    /** Заказы распила периода без клиента вообще (заказ 1С не привязан или контрагент не сопоставлен), при любом типе клиента. */
    withoutClient: number;
    clients: number;
    sheets: number;
    area: number;
    days: Array<{ date: string; value: number }>;
    top: NonNullable<ClientsDashboardResponse['saw']>['topClients'];
  };
  /** `stages` — только этапы в работе (без «Готово»: готовые за всё время перекрыли бы остальные). */
  ldsp: null | { stages: StageRow[]; inWork: number; done: number; averageDaysToDone: number | null };
  rework: null | { rounds: number; orders: number; reasons: Array<{ name: string; rounds: number; share: number }> };
}

export interface StageRow {
  stage: LdspStage;
  label: string;
  cards: number;
  share: number;
}

function stageRows(rows: Array<{ stage: LdspStage; cards: number }>): StageRow[] {
  const total = rows.reduce((sum, row) => sum + row.cards, 0);
  return LDSP_STAGES.map((stage) => {
    const cards = rows.find((row) => row.stage === stage)?.cards ?? 0;
    return { stage, label: LDSP_STAGE_TITLES[stage], cards, share: total > 0 ? cards / total : 0 };
  });
}

function reasonRows(rows: Array<{ reason: string | null; rounds: number }>): Array<{ name: string; rounds: number; share: number }> {
  const total = rows.reduce((sum, row) => sum + row.rounds, 0);
  return rows.map((row) => ({ name: row.reason?.trim() || 'Причина не уточнена', rounds: row.rounds, share: total > 0 ? row.rounds / total : 0 }));
}

/** Разделы дашборда по другим источникам; раздел, которого нет в ответе (нет права или старый backend), — null. */
export function dashboardSourcesView(response: ClientsDashboardResponse): DashboardSourcesView {
  const onec = response.onec;
  const saw = response.saw;
  const ldsp = response.ldsp;
  const rework = response.rework;
  return {
    onec: onec ? {
      linkedClients: onec.linkedClients,
      linkedShare: response.totals.clients > 0 ? onec.linkedClients / response.totals.clients : null,
      buyers: onec.buyers,
      ...splitByCurrency(onec.totals),
      days: onec.byDay.map((day) => ({ date: day.date, value: number(day.shipped), count: day.shipments })),
      top: onec.topClients,
    } : null,
    saw: saw ? {
      allOrders: saw.allOrders,
      orders: saw.orders,
      withoutClient: saw.withoutClient,
      clients: saw.clients,
      sheets: saw.sheets,
      area: number(saw.areaM2),
      days: saw.byDay.map((day) => ({ date: day.date, value: day.orders })),
      top: saw.topClients,
    } : null,
    ldsp: ldsp ? {
      stages: stageRows(ldsp.byStage.filter((row) => row.stage !== 'done')).filter((row) => row.stage !== 'done'),
      inWork: ldsp.byStage.filter((row) => row.stage !== 'done').reduce((sum, row) => sum + row.cards, 0),
      done: ldsp.done,
      averageDaysToDone: ldsp.averageDaysToDone,
    } : null,
    rework: rework ? { rounds: rework.rounds, orders: rework.orders, reasons: reasonRows(rework.byReason) } : null,
  };
}

/** Подпись «активен в 1С/распиле» для клиента из списка «Кому позвонить»; null — клиент спит везде, где видно. */
export function activeElsewhereText(date: string | null | undefined): string | null {
  return date ? `есть движение в 1С или распиле: ${dayjs(date).format('DD.MM.YYYY')}` : null;
}

const SOURCE_NAMES = { order: 'заказ ERP', onec: 'документ 1С', saw: 'заказ распила' } as const;

export interface CardSourcesView {
  lastActivity: null | { date: string; source: string; /** Последняя активность свежее последнего заказа ERP. */ newerThanOrders: boolean };
  onec: null | {
    linked: boolean;
    main: OnecMoneyView | null;
    other: OnecMoneyView[];
    documents: { orders: number; shipments: number; receipts: number; refunds: number };
    firstDate: string | null;
    lastDate: string | null;
    months: MonthBar[];
  };
  saw: null | {
    orders: number;
    sheets: number;
    area: number;
    firstOrderDate: string | null;
    lastOrderDate: string | null;
    months: MonthBar[];
    latest: Array<{ sawOrderId: number; folderName: string; orderDate: string | null; sheets: number | null; stage: string | null }>;
  };
  ldsp: null | { stages: StageRow[]; inWork: number; averageDaysToDone: number | null };
  rework: null | { rounds: number; orders: number; lastStartedAt: string | null; reasons: Array<{ name: string; rounds: number; share: number }> };
}

export interface MonthBar {
  key: string;
  label: string;
  year: string | null;
  value: number;
  /** Второе значение месяца (поступления 1С); у распила — 0. */
  second: number;
  share: number;
}

function monthBars<T extends { month: string }>(rows: T[], value: (row: T) => number, second: (row: T) => number = () => 0): MonthBar[] {
  const best = Math.max(0, ...rows.map(value));
  let previousYear: string | null = null;
  return rows.map((row) => {
    const [year, monthNumber] = row.month.split('-');
    const yearLabel = year !== previousYear ? year : null;
    previousYear = year;
    const amount = value(row);
    return {
      key: row.month, label: MONTHS[Number(monthNumber) - 1] ?? row.month, year: yearLabel,
      value: amount, second: second(row), share: best > 0 ? amount / best : 0,
    };
  });
}

/** Разделы карточки клиента по другим источникам; раздела нет в ответе — null. */
export function cardSourcesView(card: ClientAnalyticsCard): CardSourcesView {
  const activity = card.lastActivity;
  const onec = card.onec;
  const saw = card.saw;
  const ldsp = card.ldsp;
  const rework = card.rework;
  return {
    lastActivity: activity?.date && activity.source ? {
      date: activity.date,
      source: SOURCE_NAMES[activity.source],
      newerThanOrders: activity.source !== 'order' && (card.totals.lastOrderDate === null || activity.date > card.totals.lastOrderDate),
    } : null,
    onec: onec ? {
      linked: onec.linked,
      ...splitByCurrency(onec.totals),
      documents: onec.documents,
      firstDate: onec.firstDate,
      lastDate: onec.lastDate,
      months: monthBars(onec.byMonth, (row) => number(row.shipped), (row) => number(row.received)),
    } : null,
    saw: saw ? {
      orders: saw.orders,
      sheets: saw.sheets,
      area: number(saw.areaM2),
      firstOrderDate: saw.firstOrderDate,
      lastOrderDate: saw.lastOrderDate,
      months: monthBars(saw.byMonth, (row) => row.orders),
      latest: saw.latest.map((row) => ({
        sawOrderId: row.sawOrderId, folderName: row.folderName, orderDate: row.orderDate, sheets: row.sheets,
        stage: row.ldspStage ? LDSP_STAGE_TITLES[row.ldspStage] : null,
      })),
    } : null,
    ldsp: ldsp ? {
      stages: stageRows(ldsp.byStage),
      inWork: ldsp.byStage.filter((row) => row.stage !== 'done').reduce((sum, row) => sum + row.cards, 0),
      averageDaysToDone: ldsp.averageDaysToDone,
    } : null,
    rework: rework ? { rounds: rework.rounds, orders: rework.orders, lastStartedAt: rework.lastStartedAt, reasons: reasonRows(rework.byReason) } : null,
  };
}
