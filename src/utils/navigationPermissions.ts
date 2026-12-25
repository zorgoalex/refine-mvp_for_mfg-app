import type { PermissionName } from '../api/types/authApi.types';
import { can, canAny, type PermissionCarrier } from './permissions';
import { isPackerUser, type PackerRoleCarrier } from './packerStatusAccess';

const FINANCIAL_NAVIGATION_RESOURCES = new Set(['payments', 'payments_view']);

export const SETTINGS_CATEGORY_PERMISSIONS: PermissionName[] = [
  'settings.view',
  'settings.manage',
  'users.view',
  'deadlines.view',
  'whatsapp.view',
  'whatsapp.manage',
  'message_signals.manage_config',
  // «Интеграция 1С» lives in this category: its operator role has no settings.* permission.
  'onec.view',
  // «Причины переделки» tab in /configuration.
  'references.manage',
  // «Агенты чтения БД» tab in /configuration (explicit-grant-only permission).
  'db_reader.manage',
];

export const TASK_BOARD_RESOURCE = 'task_board';
export const MESSENGER_RESOURCE = 'messenger';

export const RESOURCE_PERMISSION_MAP: Record<string, PermissionName[]> = {
  orders_view: ['orders.view'],
  'orders-trash': ['orders.delete'],
  calendar: ['calendar.view'],
  'order-status-board': ['orders.view'],
  'mdf-work-board': ['orders.view'],
  scan: ['labels.view'],
  doweling_orders_view: ['doweling.view'],
  order_workshops: ['orders.view'],
  order_resource_requirements: ['orders.view'],
  onec_purchase_documents: ['procurement.view'],
  'film-inventory': ['inventory.view'],
  'inventory-warehouses': ['inventory.view'],
  crm: ['orders.view'],
  clients: ['references.view'],
  client_contacts: ['clients.contacts.view'],
  bazis_saw_orders: ['bazis_saw_orders.view'],
  ldsp_board: ['ldsp_board.view'],
  label_print: ['label_print.view'],
  bitrix24_incoming_requests: ['bitrix24.requests.view'],
  materials: ['references.view'],
  milling_types: ['references.view'],
  extra_resources: ['settings.view', 'settings.manage'],
  catalog_items: ['references.view', 'references.manage'],
  films: ['references.view'],
  edge_types: ['references.view'],
  vendors: ['references.view'],
  suppliers: ['references.view'],
  film_types: ['references.view'],
  material_types: ['references.view'],
  units: ['references.view'],
  order_statuses: ['references.view'],
  payment_statuses: ['references.view'],
  payment_types: ['references.view'],
  requisition_statuses: ['references.view'],
  movements_statuses: ['references.view'],
  material_transaction_types: ['references.view'],
  transaction_direction: ['references.view'],
  production_statuses: ['references.view'],
  resource_requirements_statuses: ['references.view'],
  workshops: ['references.view'],
  work_centers: ['references.view'],
  payments: ['payments.view'],
  // «+Платежи» — аналитика: только finance.analytics.view (у менеджера его нет); список «Платежи» — payments.view.
  payments_view: ['finance.analytics.view'],
  clients_analytics_view: ['clients.analytics.view'],
  groups: ['groups.view'],
  projects: ['projects.view'],
  users: ['users.view'],
  employees: ['employees.view'],
  configuration: [
    'settings.view',
    'settings.manage',
    'deadlines.view',
    'whatsapp.view',
    'whatsapp.manage',
    'message_signals.manage_config',
    // «Оповещения 1С» (plan 2026-10-19 §3): the tab is gated on the 1C integration permissions.
    'onec.view',
    'onec.manage',
    'onec.commands.send',
    'references.manage',
    'db_reader.manage',
  ],
  audit: ['audit.view'],
  onec: ['onec.view', 'onec.manage', 'onec.commands.send'],
  'inbound-signals': ['message_signals.view'],
  integrations: ['integrations.duplicates.view'],
  'cut-jobs': ['cut.view'],
  cad: ['cad.view'],
  'bazis-cut-sets': ['cut.view'],
  bazis: ['bazis.view'],
  sheet_material_types: ['sheet_materials.view'],
};

export interface LegacyPermissionCarrier extends PermissionCarrier {
  role?: string;
  role_id?: number;
}

export function isLegacyAdminUser(
  user: LegacyPermissionCarrier | null | undefined,
  backendPermissionsEnabled: boolean,
): boolean {
  if (backendPermissionsEnabled || !user) return false;

  return (
    user.role_id === 1 ||
    user.role_id === 2 ||
    user.role === 'admin' ||
    user.role === 'superadmin'
  );
}

export function canViewSettingsCategory(
  user: PermissionCarrier | null | undefined,
  backendPermissionsEnabled: boolean,
  legacyIsAdmin: boolean,
): boolean {
  if (!backendPermissionsEnabled) return legacyIsAdmin;
  return canAny(SETTINGS_CATEGORY_PERMISSIONS, user);
}

export function canViewNavigationResource(
  resourceName: string,
  user: PermissionCarrier | null | undefined,
  backendPermissionsEnabled: boolean,
  financialLayerVisible?: boolean,
): boolean {
  if (
    resourceName === 'mdf-work-board'
    && isPackerUser(user as (PermissionCarrier & PackerRoleCarrier) | null | undefined)
  ) {
    return false;
  }
  // «Доска задач» opens the task board in a new tab: every signed-in user sees it, the board decides who gets in.
  if (resourceName === TASK_BOARD_RESOURCE) return true;
  // «Чат» is for every signed-in user; its resource exists only while the feature is on.
  if (resourceName === MESSENGER_RESOURCE) return true;
  if (FINANCIAL_NAVIGATION_RESOURCES.has(resourceName) && financialLayerVisible === false) {
    return false;
  }
  if (!backendPermissionsEnabled) return true;

  if (
    FINANCIAL_NAVIGATION_RESOURCES.has(resourceName)
    && !(financialLayerVisible ?? can('orders.view_financials', user))
  ) {
    return false;
  }

  const permissions = RESOURCE_PERMISSION_MAP[resourceName];
  if (!permissions) return false;

  return canAny(permissions, user);
}
