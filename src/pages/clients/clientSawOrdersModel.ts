import type { SawListQuery, SawOrdersPage } from '../../api/bazisSawOrdersApi';
import { classifyFailure } from '../bazisSawOrders/bazisSawOrdersModel';

/**
 * Права вкладки «Заказы Базис-распила» карточки клиента — те же, что нужны backend: список заказов распила и клиенты
 * (без `clients.view` фильтр по клиенту отдаёт пустую страницу).
 */
export const CLIENT_SAW_ORDERS_PERMISSIONS = ['bazis_saw_orders.view', 'clients.view'] as const;
export type ClientSawOrdersPermission = (typeof CLIENT_SAW_ORDERS_PERMISSIONS)[number];

export function canSeeClientSawOrders(can: (permission: ClientSawOrdersPermission) => boolean): boolean {
  return CLIENT_SAW_ORDERS_PERMISSIONS.every((permission) => can(permission));
}

export const CLIENT_SAW_PAGE_SIZE = 20;
export const CLIENT_SAW_EMPTY_TEXT = 'У клиента нет заказов Базис-распила, привязанных к заказам 1С его контрагента';
export const CLIENT_SAW_NOTE = 'Заказ распила попадает сюда, когда он привязан к заказу 1С, а контрагент этого заказа сопоставлен с клиентом.';

/** Запрос страницы вкладки: заказы распила этого клиента. */
export function clientSawQuery(clientId: number, page: number): SawListQuery {
  return { page, pageSize: CLIENT_SAW_PAGE_SIZE, clientId };
}

/**
 * Что значит сбой загрузки для вкладки: раздел выключен — вкладку не показывать; иначе — текст ошибки во вкладке.
 */
export function clientSawFailure(caught: unknown): { hidden: true } | { hidden: false; text: string } {
  const failure = classifyFailure(caught);
  if (failure.kind === 'disabled') return { hidden: true };
  return { hidden: false, text: failure.kind === 'error' ? failure.message : 'Не удалось загрузить заказы Базис-распила' };
}

/**
 * Ответ годится для вкладки, только если backend подтвердил фильтр этого клиента. Backend без фильтра (фронтенд
 * выложен раньше backend или backend откатили) вернул бы заказы всех клиентов — такой ответ не показывается.
 */
export function clientSawFiltered(response: Pick<SawOrdersPage, 'clientId'>, clientId: number): boolean {
  return response.clientId === clientId;
}
