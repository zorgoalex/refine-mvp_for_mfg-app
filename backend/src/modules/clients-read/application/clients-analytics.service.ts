import { ApiError } from '../../../common/errors/api-error';
import { auditService } from '../../../common/audit/audit.service';
import type { DatabaseClient } from '../../../database/database.types';
import type { CurrentUser } from '../../../permissions/current-user';
import { rolePolicyForUser } from '../../../permissions/policies/scope';
import type { ClientAnalyticsCardDto, ClientsAnalyticsSources, ClientsDashboardDto, ClientsDashboardQuery } from './clients-analytics.types';

/**
 * The clients analytics shows the orders, amounts and payments of every client, so all five are needed:
 * the analytics right, the clients, the orders, the money of orders and the payments.
 */
export const CLIENTS_ANALYTICS_PERMISSIONS = [
  'clients.analytics.view',
  'clients.view',
  'orders.view',
  'orders.view_financials',
  'payments.view',
] as const;

export interface ClientsAnalyticsReadPort {
  dashboard(query: ClientsDashboardQuery, sources: ClientsAnalyticsSources): Promise<ClientsDashboardDto>;
  card(clientId: number, sources: ClientsAnalyticsSources): Promise<ClientAnalyticsCardDto | null>;
}

/** Which modules are switched on in this backend (a source of a switched-off module is never read). */
export interface ClientsAnalyticsModules {
  bazisSawOrders: boolean;
  ldspBoard: boolean;
}

/**
 * The other sources a reader of the analytics may see: each needs the right of its own screen (literal membership)
 * and, for a module behind a switch, the module on. 1C documents: `clients.onec_documents.view` (the money of them is
 * covered by `orders.view_financials`, a right of the analytics itself); saw orders: `bazis_saw_orders.view` (no money
 * of a saw order is read, so `bazis_saw_orders.view_financials` is not involved); the board: `ldsp_board.view` with the
 * saw orders readable too (a card is a saw order).
 */
export function analyticsSourcesFor(user: Pick<CurrentUser, 'permissions'>, modules: ClientsAnalyticsModules): ClientsAnalyticsSources {
  const has = (permission: CurrentUser['permissions'][number]) => user.permissions.includes(permission);
  const saw = modules.bazisSawOrders && has('bazis_saw_orders.view');
  return {
    onec: has('clients.onec_documents.view'),
    saw,
    ldsp: saw && modules.ldspBoard && has('ldsp_board.view'),
  };
}

/**
 * Clients analytics: the dashboard and the card of one client. Open only to a user who holds the
 * rights above and whose visibility of BOTH orders and payments is not limited («all»): the figures
 * and the lists cover the orders and the payments of all managers. The rights are checked here rather than by a decorator: a refusal is audited.
 */
export class ClientsAnalyticsService {
  constructor(private readonly ports: { read: ClientsAnalyticsReadPort; auditClient: DatabaseClient; modules?: ClientsAnalyticsModules }) {}

  private sources(user: CurrentUser): ClientsAnalyticsSources {
    return analyticsSourcesFor(user, this.ports.modules ?? { bazisSawOrders: false, ldspBoard: false });
  }

  async dashboard(user: CurrentUser, query: ClientsDashboardQuery, requestId: string): Promise<ClientsDashboardDto> {
    await this.authorize(user, 'dashboard', null, requestId);
    return this.ports.read.dashboard(query, this.sources(user));
  }

  async card(user: CurrentUser, clientId: number, requestId: string): Promise<ClientAnalyticsCardDto> {
    await this.authorize(user, 'card', clientId, requestId);
    const card = await this.ports.read.card(clientId, this.sources(user));
    if (!card) throw new ApiError(404, 'CLIENT_NOT_FOUND', 'Клиент не найден');
    return card;
  }

  private async authorize(user: CurrentUser, action: 'dashboard' | 'card', clientId: number | null, requestId: string): Promise<void> {
    const missing = CLIENTS_ANALYTICS_PERMISSIONS.filter((permission) => !user.permissions.includes(permission));
    const policy = rolePolicyForUser(user);
    const limited = policy.orders.view !== 'all' ? 'orders_scope_not_all' : policy.payments.view !== 'all' ? 'payments_scope_not_all' : null;
    if (missing.length === 0 && limited === null) return;
    await auditService.recordDenied(this.ports.auditClient, {
      event: 'clients.analytics_denied',
      entityType: 'client',
      entityId: clientId ?? 0,
      actorUserId: user.id,
      actorUsername: user.username,
      actorRole: user.role,
      requestId,
      source: 'backend-clients-read',
      relatedClientId: clientId,
      reason: missing.length > 0 ? 'missing_permission' : (limited ?? 'scope_not_all'),
      requiredPermissions: [...CLIENTS_ANALYTICS_PERMISSIONS],
      metadata: { action },
    });
    throw new ApiError(403, 'PERMISSION_DENIED', 'Недостаточно прав для просмотра аналитики клиентов', {
      requiredPermissions: [...CLIENTS_ANALYTICS_PERMISSIONS],
    });
  }
}
