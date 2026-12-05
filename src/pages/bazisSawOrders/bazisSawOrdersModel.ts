import { ApiError } from '../../api/apiError';
import type { SawAgent, SawOrder, SawOrderCard, SawSource, SawEvent, SawRevision } from '../../api/bazisSawOrdersApi';
import { formatDate, formatDateTime } from '../../utils/dateFormat';

export const PAGE_SIZE = 50;
export const EMPTY_TEXT = 'Заказов пока нет. Они появятся, когда утилита на рабочем месте менеджера отправит первую папку';
export const DISABLED_TEXT = 'Раздел сейчас выключен';

export interface SawRow {
  orderId: number;
  folderName: string;
  orderDate: string;
  orderCreatedAt: string | null;
  materialCount: number;
  sheets: number | null;
  machine: string;
  manager: string | null;
  workshopCopy: boolean;
  copyAmbiguous: boolean;
  copyDiffers: boolean;
  folderRemoved: boolean;
  /** A material folder holds several cuttings: only one of them counts. */
  multipleCuttings: boolean;
  onecText: string;
  onecState: 'linked' | 'not_in_onec' | 'unknown';
  amount: string | null;
  cutSet: { cutSetId: number; name: string } | null;
  /** How many «Базис-раскрой» sets bear the name of the folder when there are several; null otherwise. */
  cutSetTwins: number | null;
  clients: SawClientRef[];
}

/** An ERP client of a saw order. */
export interface SawClientRef { clientId: number; name: string }

/**
 * The ERP client of a saw order: the one linked to the counterparty of its 1C order. The clients of the orders of a
 * «Базис-раскрой» set are not the clients of the folder (a set mixes orders of several clients) and stay in its block.
 */
export function orderClients(order: Pick<SawOrder, 'onec'>): SawClientRef[] {
  return order.onec?.kind === 'linked' ? (order.onec.clients ?? []).map((client) => ({ clientId: client.clientId, name: client.name })) : [];
}

export function primarySource(order: Pick<SawOrder, 'sources'>): SawSource | null {
  return order.sources.find((source) => source.primary) ?? order.sources.find((source) => source.role === 'intake') ?? order.sources[0] ?? null;
}

function sheetsOf(totals: SawOrder['totals']): number | null {
  const value = totals?.sheetCount;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** One list row: the order is one row, a copy on the new-workshop computer only adds marks. */
export function toRow(order: SawOrder): SawRow {
  const primary = primarySource(order);
  const copies = order.sources.filter((source) => source.role === 'workshop_copy');
  const onec = order.onec;
  const onecState = !onec ? 'unknown' : onec.kind;
  const onecText = !onec ? 'ещё не найден в 1С'
    : onec.kind === 'not_in_onec' ? 'не заказ 1С'
      : [onec.number ? `№ ${onec.number}` : null, onec.date, onec.counterpartyName].filter(Boolean).join(' · ') || 'привязан';
  const amount = onec && onec.amount !== undefined && onec.amount !== null && onec.amount !== ''
    ? `${onec.amount}${onec.currency ? ` ${onec.currency}` : ''}` : null;
  return {
    orderId: order.orderId,
    folderName: order.folderName,
    orderDate: order.orderDate,
    orderCreatedAt: order.orderCreatedAt ?? null,
    materialCount: order.materialCount,
    sheets: sheetsOf(order.activeTotals ?? order.totals),
    machine: primary?.machineName ?? '—',
    manager: primary?.managerName ?? null,
    workshopCopy: copies.length > 0,
    copyAmbiguous: copies.some((source) => source.pairingState === 'ambiguous'),
    copyDiffers: copies.some((source) => source.copyState === 'differs'),
    folderRemoved: primary?.folderState === 'removed',
    multipleCuttings: Boolean(order.activeTotals),
    onecText, onecState, amount,
    cutSet: order.cutSet && 'cutSetId' in order.cutSet ? { cutSetId: order.cutSet.cutSetId, name: order.cutSet.name } : null,
    cutSetTwins: order.cutSet && 'count' in order.cutSet ? order.cutSet.count : null,
    clients: orderClients(order),
  };
}

export const ROLE_LABELS: Record<SawSource['role'], string> = { intake: 'приёмное рабочее место', workshop_copy: 'новый цех' };
export const DATE_SOURCE_LABELS: Record<SawOrder['orderDateSource'], string> = { received: 'по дню получения', files: 'по файлам' };

export interface HistoryItem { at: string; text: string; key: string }

const EVENT_LABELS: Record<SawEvent['eventType'], string> = {
  source_removed: 'Папка удалена', source_restored: 'Папка восстановлена', parse_failed: 'Файл не разобран',
};

/** Revisions and events of the card merged by time, newest first. */
export function buildHistory(card: Pick<SawOrderCard, 'revisions' | 'events'>): HistoryItem[] {
  const items: HistoryItem[] = [
    ...card.revisions.map((revision: SawRevision) => ({
      at: revision.receivedAt, key: `r${revision.sourceId}-${revision.revisionNo}`,
      text: `Версия ${revision.revisionNo} · ${revision.machineName} (${ROLE_LABELS[revision.role] ?? revision.role})`,
    })),
    ...card.events.map((event: SawEvent, index) => ({
      at: event.occurredAt ?? event.receivedAt ?? '', key: `e${index}`,
      text: [EVENT_LABELS[event.eventType] ?? event.eventType, event.machineName, event.errorCode].filter(Boolean).join(' · '),
    })),
  ];
  return items.sort((a, b) => b.at.localeCompare(a.at));
}

export type AgentState = 'active' | 'revoked' | 'superseded';
export const AGENT_STATE_LABELS: Record<AgentState, string> = { active: 'активен', revoked: 'отключён', superseded: 'заменён' };

export function agentState(agent: Pick<SawAgent, 'revokedAt' | 'revokedReason'>): AgentState {
  if (!agent.revokedAt) return 'active';
  return agent.revokedReason === 'superseded' ? 'superseded' : 'revoked';
}

export const MODE_LABELS: Record<SawAgent['mode'], string> = { normal: 'Работает', pause_delivery: 'Пауза отправки', disabled: 'Выключен' };

export type LoadFailure = { kind: 'disabled' } | { kind: 'merged'; orderId: number } | { kind: 'error'; message: string };

/** What an API failure means for the screen: a switched-off section, a merged order or a plain error. */
export function classifyFailure(caught: unknown): LoadFailure {
  if (caught instanceof ApiError) {
    if (caught.code === 'BAZIS_SAW_ORDERS_DISABLED') return { kind: 'disabled' };
    if (caught.code === 'BAZIS_SAW_ORDER_MERGED') {
      const id = Number((caught.details as { mergedIntoOrderId?: unknown } | undefined)?.mergedIntoOrderId);
      if (Number.isSafeInteger(id) && id > 0) return { kind: 'merged', orderId: id };
    }
    if (caught.code === 'BAZIS_SAW_ORDER_STALE') return { kind: 'error', message: 'Заказ изменился. Обновите страницу и повторите' };
    if (caught.code === 'BAZIS_SAW_ORDER_NOT_FOUND') return { kind: 'error', message: 'Заказ не найден' };
    if (caught.status === 404) return { kind: 'error', message: 'Экран ещё недоступен: backend не обновлён' };
  }
  return { kind: 'error', message: caught instanceof Error ? caught.message : 'Не удалось загрузить данные' };
}

export function requestGate() {
  let latest = 0;
  return { start: () => ++latest, isLatest: (token: number) => token === latest };
}

/**
 * The date of an order and, when known, the time it was created. With a creation time both come from it, in the
 * time zone of the reader; an order received before the time was kept has only its date.
 */
export function orderDateParts(orderDate: string, orderCreatedAt: string | null | undefined): { date: string; time: string | null } {
  if (!orderCreatedAt) return { date: formatDate(orderDate), time: null };
  const whole = formatDateTime(orderCreatedAt);
  const cut = whole.lastIndexOf(' ');
  return cut > 0 ? { date: whole.slice(0, cut), time: whole.slice(cut + 1) } : { date: whole, time: null };
}

/** The state of the matching with 1C in words. */
export function onecStateText(state: 'linked' | 'not_in_onec' | 'ambiguous' | 'not_found'): string {
  return { linked: 'привязан', not_in_onec: 'не заказ 1С', ambiguous: 'в 1С несколько заказов', not_found: 'ещё не найден в 1С' }[state];
}
