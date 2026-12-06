import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/apiError';
import { sawOrdersSearch } from '../../api/bazisSawOrdersApi';
import { canSeeClientSawOrders, clientSawFailure, clientSawFiltered, clientSawQuery, type ClientSawOrdersPermission } from './clientSawOrdersModel';

describe('«Заказы Базис-распила» в карточке клиента', () => {
  it('вкладка — только при праве на заказы распила и на клиентов', () => {
    const only = (...rights: ClientSawOrdersPermission[]) => (permission: ClientSawOrdersPermission) => rights.includes(permission);
    expect(canSeeClientSawOrders(only('bazis_saw_orders.view', 'clients.view'))).toBe(true);
    expect(canSeeClientSawOrders(only('bazis_saw_orders.view'))).toBe(false);
    expect(canSeeClientSawOrders(only('clients.view'))).toBe(false);
  });

  it('запрашивает заказы распила этого клиента', () => {
    expect(sawOrdersSearch(clientSawQuery(42, 2))).toBe('page=2&pageSize=20&clientId=42');
  });

  it('выключенный раздел прячет вкладку, остальные сбои — текст во вкладке', () => {
    expect(clientSawFailure(new ApiError({ code: 'BAZIS_SAW_ORDERS_DISABLED', message: 'x', status: 503 }))).toEqual({ hidden: true });
    const other = clientSawFailure(new ApiError({ code: 'VALIDATION_ERROR', message: 'Некорректный клиент', status: 422 }));
    expect(other.hidden).toBe(false);
  });

  it('показывает только ответ, где backend подтвердил фильтр этого клиента (старый backend отдал бы всех)', () => {
    expect(clientSawFiltered({ clientId: 42 }, 42)).toBe(true);
    expect(clientSawFiltered({}, 42)).toBe(false);
    expect(clientSawFiltered({ clientId: 7 }, 42)).toBe(false);
  });
});
