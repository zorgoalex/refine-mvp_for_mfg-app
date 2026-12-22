export const USER_ROLES = [
  'superadmin',
  'admin',
  'top_manager',
  'manager',
  'operator',
  'worker',
  'packer',
  'viewer',
  // 1C integration operator: only the «Интеграция 1С» section (plan 2026-10-05-onec-operator-role).
  'onec_operator',
] as const;

export type UserRole = (typeof USER_ROLES)[number];

export const ROLE_ID_TO_ROLE = {
  1: 'admin',
  2: 'superadmin',
  10: 'manager',
  11: 'operator',
  15: 'top_manager',
  20: 'worker',
  30: 'packer',
  32: 'onec_operator',
  100: 'viewer',
} as const satisfies Record<number, UserRole>;

export type KnownRoleId = keyof typeof ROLE_ID_TO_ROLE;

export const ROLE_TO_ROLE_ID = {
  superadmin: 2,
  admin: 1,
  top_manager: 15,
  manager: 10,
  operator: 11,
  worker: 20,
  packer: 30,
  viewer: 100,
  onec_operator: 32,
} as const satisfies Record<UserRole, KnownRoleId>;

export const PERMISSIONS = [
  'cad.view',
  'cad.edit',
  'cad.export',
  'cad.technology',
  'cad.approve',
  'profile.view',
  'profile.update_own',
  'sessions.logout_own',
  'sessions.revoke_any',

  'orders.view',
  'orders.create',
  'orders.update',
  'orders.delete',
  'orders.change_status',
  'orders.change_production_status',
  'orders.rework',
  'orders.export',
  'orders.import',
  'orders.view_financials',
  'orders.view_audit',

  'payments.view',
  'payments.create',
  'payments.update',
  'payments.delete',
  'finance.view',
  'finance.analytics.view',
  'payments.onec.view',
  'payments.onec.manage',

  'clients.view',
  'clients.create',
  'clients.update',
  'clients.delete',
  'clients.analytics.view',

  'bitrix24.requests.view',
  'bitrix24.requests.update',
  'bitrix24.requests.convert',
  'bitrix24.payments.materialize',
  'bitrix24.payments.create',
  'bitrix24.payments.confirm_overpayment',
  'bitrix24.integration.manage',

  'suppliers.view',
  'suppliers.manage',
  'vendors.view',
  'vendors.manage',

  'materials.view',
  'materials.manage',
  'references.view',
  'references.manage',

  'calendar.view',
  'production.view',
  'production.manage',
  'production.tasks.view',
  'production.tasks.update',
  'workshops.view',
  'workshops.manage',
  'work_centers.view',
  'work_centers.manage',

  'requirements.view',
  'requirements.create',
  'requirements.update',
  'requirements.delete',
  'procurement.view',
  'procurement.manage',
  'inventory.view',
  'inventory.manage',

  'doweling.view',
  'doweling.create',
  'doweling.update',
  'doweling.delete',

  'bazis.view',
  'bazis.manage',

  'users.view',
  'users.create',
  'users.update',
  'users.change_password',
  'users.deactivate',
  'users.activate',
  'users.manage_sso',
  'employees.view',
  'employees.manage',

  'roles.manage',
  'permissions.manage',

  'vlm.use',
  'vlm.configure',
  'vlm.health.view',

  'deadlines.view',
  'deadlines.manage',
  'deadlines.override',
  'deadlines.pause',
  'deadlines.cancel',
  'deadlines.actions.manage',
  'deadlines.manage_order_overrides',
  'deadlines.audit.view',
  'deadlines.worker.manage',
  'deadlines.worker.schedule',

  'groups.view',
  'groups.create',
  'groups.update',
  'groups.archive',
  'groups.manage_links',
  'groups.view_history',
  'groups.members.view',
  'groups.members.manage',
  'groups.participants.view',
  'groups.participants.manage',

  'org.view',
  'org.manage',

  'cut.view',
  'cut.manage',
  'cnc.telegram_import.manage_all',

  'labels.view',
  'projects.view',
  'projects.manage',
  'labels.manage_templates',
  'labels.generate',

  'sheet_materials.view',
  'sheet_materials.manage',

  'settings.view',
  'settings.manage',
  'whatsapp.view',
  'whatsapp.manage',
  'onec.view',
  'onec.manage',
  'onec.commands.send',
  'onec.write.mappings',
  'message_signals.view',
  'message_signals.resolve',
  'message_signals.technical',
  'message_signals.manage_config',
  'audit.view',
  'audit.technical.view',
  'notifications.view_rules',
  'notifications.manage_rules',
  'status_automation.view',
  'status_automation.manage',
  'system.health.view',
  'system.superadmin',
  // Access groups 0A.3: former role-name checks as permissions (appended: catalog order of the rest unchanged).
  /** Bitrix24 requests: every request is visible (was superadmin/admin/top_manager). */
  'bitrix24.requests.view_all',
  /** Bitrix24 requests: only those assigned to the user (was manager/operator). */
  'bitrix24.requests.view_assigned',
  /** Batch linking of entities to a group (was the role list admin/top_manager). */
  'groups.batch_link',

  // 1C counterparty data of a client (user decision 2026-10-08: manager and above). Appended.
  /** Phones, emails, addresses and tax number of the matched 1C counterparty in the client card. */
  'clients.onec_data.view',
  /** «Документы 1С» of the matched counterparty in the client card (amounts also need orders.view_financials). */
  'clients.onec_documents.view',

  // «Отправить в чат» from the calendar day header (user decision 2026-10-11: top manager and above). Appended.
  /** Queue the order cards of a calendar day for the configured chat; the settings stay behind whatsapp.manage. */
  'whatsapp.calendar_send',

  // Quick add of an edge type / milling type / film from the order form (access groups 0Б, user decision
  // 2026-10-14: the roles that could do it through Hasura keep it, migration 253). Appended.
  /** Insert a new edge type, milling type or film from the order form; editing and deleting need references.manage. */
  'references.quick_create',

  // Journal of duplicates of integrations (user decision 2026-10-21; migration 267: superadmin, admin, top manager). Appended.
  /** «Интеграции → Дубли»: cases of duplicates; full values also need the right of their source. */
  'integrations.duplicates.view',
  /** «Не дубль», «Исправить в 1С», open a case again. */
  'integrations.duplicates.resolve',

  // «Контакты клиентов» screen (user decision 2026-10-22: top manager and above; migration 269). Appended. The client
  // card keeps clients.view / clients.update for its own contact editors.
  /** The list of phones, emails and messengers of all clients. */
  'clients.contacts.view',
  /** Change them in that list. */
  'clients.contacts.manage',

  // Merge of duplicate clients (D1 of the journal of duplicates, user decision 2026-10-22; migration 268: superadmin,
  // admin, top manager). Appended.
  /** Merge two clients of a case of the journal (orders, groups, phones, contacts, the 1C link move) and undo a merge. */
  'clients.merge',

  // Change the manager of an order (user decision 2026-10-28: administrators by default, configurable in the roles
  // matrix; migration 283). The manager owns the order's «own» visibility and its Bitrix24 responsible user. Appended.
  /** Choose another ERP user as the manager of an order (save-order, snapshot import). */
  'orders.manager.change',

  // «Заказы Базис-распила» (migration 300; user decision 2026-11-29: managers see the screen and the 1C sums, top
  // manager and above link by hand, administrators manage the agents on the computers). Appended.
  /** The screen: orders from the Bazis cutting folders, their materials, the linked 1C order. */
  'bazis_saw_orders.view',
  /** Sum, paid and payment state of the linked 1C order on that screen. */
  'bazis_saw_orders.view_financials',
  /** Link to a 1C order by hand, unlink, «не заказ 1С», confirm or move a workshop copy. */
  'bazis_saw_orders.manage',
  /** Registration codes of the agent on the computers, switch an agent off, change its mode. */
  'bazis_saw_orders.agents.manage',

  // «Печать бирок» (migration 304; user decision 2026-12-05: the roles that see «Заказы Базис-распила» see the
  // label print journal, the roles that manage the Bazis agents manage the print agents). Appended.
  /** The screen: journal of label print jobs of the saw centre, daily totals, station state. */
  'label_print.view',
  /** Stations, registration codes of the print agent, switch an agent off, change its settings. */
  'label_print.agents.manage',

  // «ЛДСП-работы» (migration 308): the roles that see «Заказы Базис-распила» see the board, the roles that link
  // saw orders to 1C by hand move the cards. Appended.
  /** The board of saw orders by production stage and the journal of card moves. */
  'ldsp_board.view',
  /** Move a card to another stage, confirm its stage for a changed composition of the order. */
  'ldsp_board.manage',

  // «Агенты чтения БД» (migration 319; plan db-reader §§17.9, 18.1): issue and revoke the keys of external agents
  // that read the whole ERP database (no secrets) through the read-only replica. Explicit grant only — no role has it
  // by default, superadmin included; whoever holds it opens the data to an outside program. Appended.
  /** Issue a key of a DB reader agent (shown once), revoke it, see the agents and their last use. */
  'db_reader.manage',

  // ERP → 1C business commands, phase 1 (migration 321; plan 1c-agent 2026-11-04 §6): send the creation of a 1C
  // counterparty, film nomenclature, customer order or cash receipt — together with the rights on the object itself.
  // Explicit grant only: it writes into the accounting base. Appended.
  /** Create objects in 1C from ERP (each route also checks the rights and scope of its ERP object). */
  'onec.write.request',
] as const;

export type PermissionName = (typeof PERMISSIONS)[number];

/**
 * Permissions no role gets by default — superadmin and admin included (plan db-reader §18.1). They are given to a
 * role or a group explicitly in the roles matrix or the access groups; «reset the role to defaults» takes them off.
 */
export const EXPLICIT_GRANT_ONLY_PERMISSIONS = ['db_reader.manage', 'onec.write.request'] as const satisfies readonly PermissionName[];
const explicitGrantOnly = new Set<PermissionName>(EXPLICIT_GRANT_ONLY_PERMISSIONS);

const ALL_PERMISSIONS = PERMISSIONS.filter((permission) => !explicitGrantOnly.has(permission));

const ADMIN_SERVICE_EXCLUDED_PERMISSIONS = [
  'roles.manage',
  'permissions.manage',
  'system.superadmin',
  'deadlines.worker.manage',
  'deadlines.worker.schedule',
  // sheet_materials: admin gets BOTH `view` and `manage` — full read + write of the
  // «Листовые материалы» catalog (writes via backend /api/v1/sheet-material-types;
  // user decision 2026-06-19). worker has neither.
] as const satisfies PermissionName[];

const adminServiceExcludedPermissions = new Set<PermissionName>(ADMIN_SERVICE_EXCLUDED_PERMISSIONS);

const adminServicePermissions = ALL_PERMISSIONS.filter(
  (permission) => !adminServiceExcludedPermissions.has(permission),
);

export const ROLE_PERMISSIONS = {
  // Every permission, batch linking included (user decision 2026-10-12, migration 252; 0A.3 had kept it off) —
  // except the explicit-grant-only ones.
  superadmin: ALL_PERMISSIONS,

  // Service application administrator: manages users, settings, references,
  // support operations, and integrations, but does not own superadmin-only
  // role/permission model changes or policy bypass.
  admin: adminServicePermissions,

  top_manager: [
    'message_signals.view',
    'message_signals.resolve',
    'profile.view',
    'profile.update_own',
    'sessions.logout_own',

    'orders.view',
    'orders.create',
    'orders.update',
    'orders.change_status',
    'orders.change_production_status',
    'orders.rework',
    'orders.export',
    'orders.import',
    'orders.delete',
    'orders.view_financials',
    'orders.view_audit',

    'payments.view',
    'payments.create',
    'payments.update',
    'payments.delete',
    'finance.view',
    'payments.onec.view',
    'payments.onec.manage',
    'finance.analytics.view',

    'clients.view',
    'clients.create',
    'clients.update',
    'clients.analytics.view',
    'clients.onec_data.view',
    'clients.onec_documents.view',
    'whatsapp.calendar_send',
    'integrations.duplicates.view',
    'integrations.duplicates.resolve',
    'clients.contacts.view',
    'clients.contacts.manage',
    'clients.merge',

    'bitrix24.requests.view',
    'bitrix24.requests.view_all',
    'bitrix24.requests.update',
    'bitrix24.requests.convert',
    'bitrix24.payments.materialize',
    'bitrix24.payments.create',
    'bitrix24.payments.confirm_overpayment',

    'suppliers.view',
    'suppliers.manage',
    'vendors.view',
    'vendors.manage',

    'materials.view',
    'materials.manage',
    'references.view',
    'references.manage',
    'references.quick_create',

    'calendar.view',
    'production.view',
    'production.manage',
    'production.tasks.view',
    'production.tasks.update',
    'workshops.view',
    'workshops.manage',
    'work_centers.view',
    'work_centers.manage',
    'org.view',
    'cut.view',
    'cut.manage',
    'labels.view',
    'projects.view',
    'projects.manage',
    'labels.manage_templates',
    'labels.generate',
    'sheet_materials.view',
    'sheet_materials.manage',

    'requirements.view',
    'requirements.create',
    'requirements.update',
    'requirements.delete',
    'procurement.view',
    'procurement.manage',
    'inventory.view',
    'inventory.manage',

    'doweling.view',
    'doweling.create',
    'doweling.update',

    'bazis.view',
    'bazis.manage',

    'employees.view',
    'employees.manage',

    'deadlines.view',
    'deadlines.override',
    'deadlines.pause',
    'deadlines.audit.view',

    'groups.view',
    'groups.manage_links',
    'groups.batch_link',
    'groups.view_history',
    'groups.members.view',
    'groups.participants.view',

    'vlm.use',

    'bazis_saw_orders.view',
    'bazis_saw_orders.view_financials',
    'bazis_saw_orders.manage',

    'label_print.view',

    'ldsp_board.view',
    'ldsp_board.manage',
  ],

  manager: [
    'message_signals.view',
    'profile.view',
    'profile.update_own',
    'sessions.logout_own',

    'orders.view',
    'orders.create',
    'orders.update',
    'orders.change_status',
    'orders.change_production_status',
    'orders.rework',
    'orders.export',
    'orders.import',
    'orders.delete',
    'orders.view_financials',

    'payments.view',
    'payments.create',
    'payments.update',
    'payments.delete',
    'finance.view',
    'payments.onec.view',
    'payments.onec.manage',

    'clients.view',
    'clients.create',
    'clients.update',
    'clients.analytics.view',
    'clients.onec_data.view',
    'clients.onec_documents.view',

    'bitrix24.requests.view',
    'bitrix24.requests.view_assigned',
    'bitrix24.requests.update',
    'bitrix24.requests.convert',
    'bitrix24.payments.materialize',
    'bitrix24.payments.create',

    'suppliers.view',
    'vendors.view',

    'materials.view',
    'references.view',
    'references.quick_create',

    'calendar.view',
    'production.view',
    'production.tasks.view',
    'production.tasks.update',
    'workshops.view',
    'work_centers.view',
    'cut.view',
    'cut.manage',
    'labels.view',
    'projects.view',
    'projects.manage',
    'labels.generate',
    'sheet_materials.view',
    'sheet_materials.manage',

    'requirements.view',
    'requirements.create',
    'requirements.update',
    'procurement.view',
    'inventory.view',

    'doweling.view',
    'doweling.create',
    'doweling.update',

    'bazis.view',
    'bazis.manage',

    'employees.view',

    'deadlines.view',
    'deadlines.override',
    'deadlines.pause',

    'groups.view',

    'vlm.use',

    'bazis_saw_orders.view',
    'bazis_saw_orders.view_financials',

    'label_print.view',

    'ldsp_board.view',
  ],

  operator: [
    'profile.view',
    'profile.update_own',
    'sessions.logout_own',

    'orders.view',
    'orders.create',
    'orders.update',
    'orders.change_status',
    'orders.change_production_status',
    'orders.rework',
    'orders.export',
    'orders.import',

    'clients.view',
    'clients.create',
    'clients.update',

    'bitrix24.requests.view',
    'bitrix24.requests.view_assigned',
    'bitrix24.requests.update',

    'suppliers.view',
    'vendors.view',

    'materials.view',
    'references.view',
    'references.quick_create',

    'calendar.view',
    'production.view',
    'production.tasks.view',
    'production.tasks.update',
    'workshops.view',
    'work_centers.view',
    'cut.view',
    'cut.manage',
    'labels.view',
    'projects.view',
    'projects.manage',
    'labels.generate',
    'sheet_materials.view',
    'sheet_materials.manage',

    'requirements.view',
    'requirements.create',
    'requirements.update',

    'doweling.view',
    'doweling.create',
    'doweling.update',

    'bazis.view',

    'employees.view',

    'deadlines.view',
    'deadlines.pause',

    'vlm.use',
  ],

  worker: [
    'profile.view',
    'profile.update_own',
    'sessions.logout_own',

    'orders.view',
    'orders.change_production_status',

    'materials.view',
    'references.view',

    'calendar.view',
    'production.view',
    'production.tasks.view',
    'production.tasks.update',
    'workshops.view',
    'work_centers.view',
    'cut.view',
    'projects.view',

    'requirements.view',
    'doweling.view',
    'bazis.view',

    'employees.view',

    'deadlines.view',
  ],

  packer: [
    'profile.view',
    'profile.update_own',
    'sessions.logout_own',

    'orders.view',
    'orders.change_status',
    'calendar.view',
  ],

  viewer: [
    'profile.view',
    'profile.update_own',
    'sessions.logout_own',

    'orders.view',

    'clients.view',
    'suppliers.view',
    'vendors.view',

    'materials.view',
    'references.view',

    'calendar.view',
    'production.view',
    'production.tasks.view',
    'workshops.view',
    'work_centers.view',
    'cut.view',
    'sheet_materials.view',
    'projects.view',

    'requirements.view',
    'doweling.view',
    'bazis.view',

    'employees.view',

    'deadlines.view',
    'groups.view',
  ],
  // Exactly the 1C section and the own profile; nothing of orders, payments, references, users or audit.
  onec_operator: [
    'profile.view',
    'profile.update_own',
    'sessions.logout_own',

    'onec.view',
    'onec.manage',
    'onec.commands.send',
  ],
} as const satisfies Record<UserRole, readonly PermissionName[]>;

export const HASURA_ALLOWED_ROLES = {
  superadmin: [
    'superadmin',
    'admin',
    'top_manager',
    'manager',
    'operator',
    'worker',
    'packer',
    'viewer',
  ],
  admin: ['admin', 'top_manager', 'manager', 'operator', 'worker', 'packer', 'viewer'],
  top_manager: ['top_manager', 'manager', 'operator', 'packer', 'viewer'],
  manager: ['manager', 'operator', 'packer', 'viewer'],
  operator: ['operator', 'packer', 'viewer'],
  worker: ['worker', 'viewer'],
  packer: ['packer', 'viewer'],
  viewer: ['viewer'],
  // Not listed for any other role: nobody switches to it; Hasura metadata has no grants for it.
  onec_operator: ['onec_operator'],
} as const satisfies Record<UserRole, readonly UserRole[]>;

export function isUserRole(value: unknown): value is UserRole {
  return typeof value === 'string' && USER_ROLES.includes(value as UserRole);
}

export function mapRoleIdToRole(roleId: number): UserRole | null {
  return ROLE_ID_TO_ROLE[roleId as KnownRoleId] ?? null;
}

export function mapRoleToRoleId(role: UserRole): KnownRoleId {
  return ROLE_TO_ROLE_ID[role];
}

export function getPermissionsForRole(role: UserRole): readonly PermissionName[] {
  return ROLE_PERMISSIONS[role];
}

export function can(role: UserRole, permission: PermissionName): boolean {
  return (ROLE_PERMISSIONS[role] as readonly PermissionName[]).includes(permission);
}

/**
 * Login roles that deliberately have NO Hasura grants: their accounts work through the backend API only, so the
 * Hasura metadata never mentions them (guard tests of the metadata iterate over HASURA_DATA_ROLES).
 */
export const ROLES_WITHOUT_HASURA_GRANTS: readonly UserRole[] = ['onec_operator'];

/** Roles that read application data through Hasura (every login role except the ones above). */
export const HASURA_DATA_ROLES: readonly UserRole[] = USER_ROLES.filter((role) => !ROLES_WITHOUT_HASURA_GRANTS.includes(role));

/** role_id of the 1C integration operator (migration 245); role changes to or from it are forbidden. */
export const ONEC_OPERATOR_ROLE_ID = 32;
