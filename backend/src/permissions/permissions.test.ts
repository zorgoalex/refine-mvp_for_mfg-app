import { existsSync, readdirSync, readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';
import {
  can,
  getPermissionsForRole,
  HASURA_ALLOWED_ROLES,
  mapRoleToRoleId,
  mapRoleIdToRole,
  ONEC_OPERATOR_ROLE_ID,
  EXPLICIT_GRANT_ONLY_PERMISSIONS,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  USER_ROLES,
} from './permissions';
import { ROLE_POLICIES } from './policies/role-policies';

describe('permissions foundation', () => {
  it('maps live DB role_id=2 to canonical superadmin', () => {
    expect(mapRoleIdToRole(2)).toBe('superadmin');
    expect(mapRoleToRoleId('superadmin')).toBe(2);
    expect(mapRoleToRoleId('admin')).toBe(1);
    expect(mapRoleIdToRole(30)).toBe('packer');
    expect(mapRoleToRoleId('packer')).toBe(30);
    expect(USER_ROLES).toContain('superadmin');
  });

  it('keeps admin as a service role below superadmin', () => {
    expect(mapRoleIdToRole(1)).toBe('admin');
    expect(can('admin', 'settings.manage')).toBe(true);
    expect(can('admin', 'users.create')).toBe(true);
    expect(can('admin', 'system.superadmin')).toBe(false);
    expect(can('admin', 'roles.manage')).toBe(false);
    expect(can('admin', 'permissions.manage')).toBe(false);
  });

  it('grants users.manage_sso to admin and superadmin, denies worker', () => {
    expect(can('superadmin', 'users.manage_sso')).toBe(true);
    expect(can('admin', 'users.manage_sso')).toBe(true);
    expect(can('worker', 'users.manage_sso')).toBe(false);
  });

  it('grants superadmin every registered permission (batch linking too — migration 252) except the explicit-grant-only ones', () => {
    expect(getPermissionsForRole('superadmin')).toHaveLength(PERMISSIONS.length - EXPLICIT_GRANT_ONLY_PERMISSIONS.length);

    for (const permission of PERMISSIONS) {
      expect(can('superadmin', permission)).toBe(!(EXPLICIT_GRANT_ONLY_PERMISSIONS as readonly string[]).includes(permission));
    }
  });

  it('no role gets db_reader.manage by default: explicit grant only (plan db-reader §18.1)', () => {
    expect(EXPLICIT_GRANT_ONLY_PERMISSIONS).toContain('db_reader.manage');
    expect(EXPLICIT_GRANT_ONLY_PERMISSIONS).toContain('onec.write.request');
    for (const role of USER_ROLES) expect(ROLE_PERMISSIONS[role]).not.toContain('db_reader.manage');
  });

  it('does not give lower roles superadmin-only permissions', () => {
    for (const role of USER_ROLES) {
      if (role === 'superadmin') {
        continue;
      }

      expect(ROLE_PERMISSIONS[role]).not.toContain('system.superadmin');
      expect(ROLE_PERMISSIONS[role]).not.toContain('roles.manage');
      expect(ROLE_PERMISSIONS[role]).not.toContain('permissions.manage');
    }
  });

  it('assigns cut permissions: management to operator/manager/top_manager, view to production roles', () => {
    expect(can('superadmin', 'cut.manage')).toBe(true);
    expect(can('admin', 'cut.manage')).toBe(true);
    expect(can('top_manager', 'cut.manage')).toBe(true);
    expect(can('manager', 'cut.manage')).toBe(true);
    expect(can('operator', 'cut.manage')).toBe(true);
    expect(can('worker', 'cut.manage')).toBe(false);
    expect(can('viewer', 'cut.manage')).toBe(false);

    expect(can('operator', 'cut.view')).toBe(true);
    expect(can('worker', 'cut.view')).toBe(true);
    expect(can('viewer', 'cut.view')).toBe(true);
  });

  it('assigns label permissions to approved order roles only', () => {
    expect(can('superadmin', 'labels.manage_templates')).toBe(true);
    expect(can('admin', 'labels.manage_templates')).toBe(true);
    expect(can('top_manager', 'labels.manage_templates')).toBe(true);
    expect(can('manager', 'labels.manage_templates')).toBe(false);
    expect(can('operator', 'labels.manage_templates')).toBe(false);

    expect(can('manager', 'labels.view')).toBe(true);
    expect(can('manager', 'labels.generate')).toBe(true);
    expect(can('operator', 'labels.view')).toBe(true);
    expect(can('operator', 'labels.generate')).toBe(true);
    expect(can('worker', 'labels.view')).toBe(false);
    expect(can('viewer', 'labels.view')).toBe(false);
  });

  it('assigns deadline permissions by role without giving worker controls to service admin', () => {
    expect(can('superadmin', 'deadlines.worker.manage')).toBe(true);
    expect(can('superadmin', 'deadlines.worker.schedule')).toBe(true);
    expect(can('superadmin', 'deadlines.manage_order_overrides')).toBe(true);
    expect(can('admin', 'deadlines.manage')).toBe(true);
    expect(can('admin', 'deadlines.actions.manage')).toBe(true);
    expect(can('admin', 'deadlines.manage_order_overrides')).toBe(true);
    expect(can('admin', 'deadlines.worker.manage')).toBe(false);
    expect(can('admin', 'deadlines.worker.schedule')).toBe(false);

    expect(can('top_manager', 'deadlines.audit.view')).toBe(true);
    expect(can('top_manager', 'deadlines.manage_order_overrides')).toBe(false);
    expect(can('manager', 'deadlines.override')).toBe(true);
    expect(can('manager', 'deadlines.manage_order_overrides')).toBe(false);
    expect(can('operator', 'deadlines.pause')).toBe(true);
    expect(can('operator', 'deadlines.override')).toBe(false);
    expect(can('operator', 'deadlines.manage_order_overrides')).toBe(false);
    expect(can('worker', 'deadlines.view')).toBe(true);
    expect(can('worker', 'deadlines.pause')).toBe(false);
    expect(can('worker', 'deadlines.manage_order_overrides')).toBe(false);
    expect(can('viewer', 'deadlines.view')).toBe(true);
    expect(can('viewer', 'deadlines.manage_order_overrides')).toBe(false);
  });

  it('assigns group permissions by role including P4 members foundation', () => {
    expect(can('superadmin', 'groups.manage_links')).toBe(true);
    expect(can('superadmin', 'groups.members.manage')).toBe(true);
    expect(can('superadmin', 'groups.participants.manage')).toBe(true);
    expect(can('admin', 'groups.members.manage')).toBe(true);
    expect(can('admin', 'groups.members.view')).toBe(true);
    expect(can('admin', 'groups.participants.manage')).toBe(true);
    expect(can('admin', 'groups.archive')).toBe(true);
    expect(can('admin', 'groups.view_history')).toBe(true);

    expect(can('top_manager', 'groups.view')).toBe(true);
    expect(can('top_manager', 'groups.view_history')).toBe(true);
    expect(can('top_manager', 'groups.manage_links')).toBe(true);
    expect(can('top_manager', 'groups.members.view')).toBe(true);
    expect(can('top_manager', 'groups.participants.view')).toBe(true);
    expect(can('top_manager', 'groups.participants.manage')).toBe(false);
    expect(can('top_manager', 'groups.members.manage')).toBe(false);
    expect(can('top_manager', 'groups.create')).toBe(false);

    expect(can('manager', 'groups.view')).toBe(true);
    expect(can('manager', 'groups.view_history')).toBe(false);
    expect(can('manager', 'groups.members.view')).toBe(false);
    expect(can('manager', 'groups.members.manage')).toBe(false);
    expect(can('manager', 'groups.participants.view')).toBe(false);
    expect(can('manager', 'groups.participants.manage')).toBe(false);
    expect(can('viewer', 'groups.view')).toBe(true);
    expect(can('viewer', 'groups.members.view')).toBe(false);
    expect(can('viewer', 'groups.participants.view')).toBe(false);
    expect(can('viewer', 'groups.participants.manage')).toBe(false);

    expect(can('operator', 'groups.view')).toBe(false);
    expect(can('operator', 'groups.members.view')).toBe(false);
    expect(can('operator', 'groups.participants.view')).toBe(false);
    expect(can('operator', 'groups.participants.manage')).toBe(false);
    expect(can('worker', 'groups.view')).toBe(false);
    expect(can('worker', 'groups.members.view')).toBe(false);
    expect(can('worker', 'groups.participants.view')).toBe(false);
    expect(can('worker', 'groups.participants.manage')).toBe(false);
  });

  it('keeps operator away from payment and finance visibility until business approval', () => {
    expect(can('operator', 'payments.view')).toBe(false);
    expect(can('operator', 'payments.create')).toBe(false);
    expect(can('operator', 'payments.update')).toBe(false);
    expect(can('operator', 'payments.delete')).toBe(false);
    expect(can('operator', 'finance.view')).toBe(false);
    expect(can('operator', 'finance.analytics.view')).toBe(false);
    expect(can('operator', 'orders.view_financials')).toBe(false);
  });

  it('keeps viewer read-only without payment or financial field visibility', () => {
    expect(can('viewer', 'orders.view')).toBe(true);
    expect(can('viewer', 'orders.create')).toBe(false);
    expect(can('viewer', 'orders.update')).toBe(false);
    expect(can('viewer', 'payments.view')).toBe(false);
    expect(can('viewer', 'payments.create')).toBe(false);
    expect(can('viewer', 'payments.update')).toBe(false);
    expect(can('viewer', 'payments.delete')).toBe(false);
    expect(can('viewer', 'finance.view')).toBe(false);
    expect(can('viewer', 'finance.analytics.view')).toBe(false);
    expect(can('viewer', 'orders.view_financials')).toBe(false);
  });

  it('keeps packer limited to viewing orders and setting issue-ready order statuses', () => {
    expect(getPermissionsForRole('packer')).toEqual([
      'profile.view',
      'profile.update_own',
      'sessions.logout_own',
      'orders.view',
      'orders.change_status',
      'calendar.view',
    ]);
    expect(can('packer', 'orders.view')).toBe(true);
    expect(can('packer', 'orders.change_status')).toBe(true);
    expect(can('packer', 'calendar.view')).toBe(true);
    expect(can('packer', 'orders.update')).toBe(false);
    expect(can('packer', 'orders.change_production_status')).toBe(false);
    expect(can('packer', 'payments.view')).toBe(false);
    expect(can('packer', 'orders.view_financials')).toBe(false);
    expect(can('packer', 'production.tasks.update')).toBe(false);
    expect(can('packer', 'cut.view')).toBe(false);
  });

  it('grants manager and top manager scoped payment delete permission', () => {
    expect(can('manager', 'payments.view')).toBe(true);
    expect(can('manager', 'payments.create')).toBe(true);
    expect(can('manager', 'payments.update')).toBe(true);
    expect(can('manager', 'payments.delete')).toBe(true);
    expect(can('manager', 'finance.view')).toBe(true);
    expect(can('manager', 'finance.analytics.view')).toBe(false);
    expect(can('manager', 'orders.view_financials')).toBe(true);

    expect(can('top_manager', 'payments.view')).toBe(true);
    expect(can('top_manager', 'payments.create')).toBe(true);
    expect(can('top_manager', 'payments.update')).toBe(true);
    expect(can('top_manager', 'payments.delete')).toBe(true);
    expect(can('top_manager', 'finance.view')).toBe(true);
    expect(can('top_manager', 'finance.analytics.view')).toBe(true);
    expect(can('top_manager', 'orders.view_financials')).toBe(true);
  });

  it('grants order delete only to roles approved for scoped deletion', () => {
    expect(can('top_manager', 'orders.delete')).toBe(true);
    expect(can('manager', 'orders.delete')).toBe(true);
    expect(can('operator', 'orders.delete')).toBe(false);
    expect(can('worker', 'orders.delete')).toBe(false);
    expect(can('viewer', 'orders.delete')).toBe(false);
  });

  it('grants notification rule permissions to admin and superadmin only', () => {
    expect(can('superadmin', 'notifications.manage_rules')).toBe(true);
    expect(can('admin', 'notifications.manage_rules')).toBe(true);
    expect(can('admin', 'notifications.view_rules')).toBe(true);
    expect(can('top_manager', 'notifications.manage_rules')).toBe(false);
    expect(can('manager', 'notifications.view_rules')).toBe(false);
  });

  it('grants status automation permissions to admin roles', () => {
    expect(getPermissionsForRole('admin')).toEqual(
      expect.arrayContaining(['status_automation.view', 'status_automation.manage']),
    );
    expect(getPermissionsForRole('manager')).not.toContain('status_automation.manage');
  });

  it('sets legacy Hasura allowed roles with superadmin at the top', () => {
    expect(HASURA_ALLOWED_ROLES.superadmin).toEqual([
      'superadmin',
      'admin',
      'top_manager',
      'manager',
      'operator',
      'worker',
      'packer',
      'viewer',
    ]);
    expect(HASURA_ALLOWED_ROLES.admin).not.toContain('superadmin');
  });

  it('keeps Task 4 deadline worker permissions in the static OpenAPI PermissionName enum', () => {
    const contract = readOpenApiContract();
    const contractPermissions = readPermissionNameEnum(contract);
    const deadlineWorkerPermissions = PERMISSIONS.filter((permission) =>
      permission.startsWith('deadlines.worker.'),
    );

    expect(contractPermissions).toEqual(expect.arrayContaining(deadlineWorkerPermissions));
  });

  it('keeps order override management permission in static OpenAPI after API slice', () => {
    const contract = readOpenApiContract();
    const contractPermissions = readPermissionNameEnum(contract);

    expect(PERMISSIONS).toContain('deadlines.manage_order_overrides');
    expect(contractPermissions).toContain('deadlines.manage_order_overrides');
  });

  it('keeps group permissions registered in the PermissionName catalog and OpenAPI contract', () => {
    const groupPermissions = PERMISSIONS.filter((permission) => permission.startsWith('groups.'));

    const expectedGroupPermissions = [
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
      'groups.batch_link',
    ];

    // Audit event names (groups.*_changed / groups.notification_created) are NOT
    // grant permissions and must NOT leak into the RBAC catalog.
    expect(groupPermissions).toEqual(expectedGroupPermissions);

    // Contract parity: every group grant permission must exist in the OpenAPI
    // PermissionName enum (regression guard — restored after critic R5 flagged
    // a weakened self-check that hid contract drift).
    const contractPermissions = readPermissionNameEnum(readOpenApiContract());
    for (const permission of expectedGroupPermissions) {
      expect(contractPermissions).toContain(permission);
    }
  });

  it('keeps the permissions of the former role-name checks in the OpenAPI PermissionName enum (0A.3)', () => {
    const contractPermissions = readPermissionNameEnum(readOpenApiContract());
    for (const permission of ['bitrix24.requests.view_all', 'bitrix24.requests.view_assigned', 'groups.batch_link']) {
      expect(contractPermissions).toContain(permission);
    }
  });

  it('keeps the 1C data permissions of the client card in the OpenAPI PermissionName enum, for manager and above only', () => {
    const contractPermissions = readPermissionNameEnum(readOpenApiContract());
    for (const permission of ['clients.onec_data.view', 'clients.onec_documents.view'] as const) {
      expect(contractPermissions).toContain(permission);
      for (const role of ['superadmin', 'admin', 'top_manager', 'manager'] as const) expect(can(role, permission)).toBe(true);
      for (const role of ['operator', 'worker', 'packer', 'viewer', 'onec_operator'] as const) expect(can(role, permission)).toBe(false);
    }
  });

  it('keeps the journal of duplicates permissions in the OpenAPI PermissionName enum, for top manager and above only', () => {
    const contractPermissions = readPermissionNameEnum(readOpenApiContract());
    for (const permission of ['integrations.duplicates.view', 'integrations.duplicates.resolve', 'clients.merge'] as const) {
      expect(contractPermissions).toContain(permission);
      for (const role of ['superadmin', 'admin', 'top_manager'] as const) expect(can(role, permission)).toBe(true);
      for (const role of ['manager', 'operator', 'worker', 'packer', 'viewer', 'onec_operator'] as const) expect(can(role, permission)).toBe(false);
    }
  });

  it('keeps the calendar send permission in the OpenAPI PermissionName enum, for top manager and above only', () => {
    expect(readPermissionNameEnum(readOpenApiContract())).toContain('whatsapp.calendar_send');
    for (const role of ['superadmin', 'admin', 'top_manager'] as const) expect(can(role, 'whatsapp.calendar_send')).toBe(true);
    for (const role of ['manager', 'operator', 'worker', 'packer', 'viewer', 'onec_operator'] as const) expect(can(role, 'whatsapp.calendar_send')).toBe(false);
  });

  it('keeps the quick add of references in the OpenAPI PermissionName enum, for the roles that could add them (0Б)', () => {
    expect(readPermissionNameEnum(readOpenApiContract())).toContain('references.quick_create');
    for (const role of ['superadmin', 'admin', 'top_manager', 'manager', 'operator'] as const) expect(can(role, 'references.quick_create')).toBe(true);
    for (const role of ['worker', 'packer', 'viewer', 'onec_operator'] as const) expect(can(role, 'references.quick_create')).toBe(false);
  });

  it('keeps label permissions in the static OpenAPI PermissionName enum', () => {
    const contract = readOpenApiContract();
    const contractPermissions = readPermissionNameEnum(contract);
    const labelPermissions = PERMISSIONS.filter((permission) => permission.startsWith('labels.'));

    expect(labelPermissions).toEqual([
      'labels.view',
      'labels.manage_templates',
      'labels.generate',
    ]);
    expect(contractPermissions).toEqual(expect.arrayContaining(labelPermissions));
  });

  it('keeps finance visibility permissions in the static OpenAPI PermissionName enum', () => {
    const contract = readOpenApiContract();
    const contractPermissions = readPermissionNameEnum(contract);

    expect(contractPermissions).toEqual(
      expect.arrayContaining([
        'orders.view_financials',
        'finance.view',
        'finance.analytics.view',
      ]),
    );
  });
});

function readOpenApiContract(): string {
  const candidates = [
    resolve(process.cwd(), 'backend/contracts/04-api-contract.openapi.yaml'),
    resolve(process.cwd(), 'contracts/04-api-contract.openapi.yaml'),
  ];
  const contractPath = candidates.find((candidate) => existsSync(candidate));

  expect(contractPath).toBeDefined();

  return readFileSync(contractPath as string, 'utf8');
}

function readPermissionNameEnum(contract: string): string[] {
  const match = /    PermissionName:\n      type: string\n      enum:\n((?:        - .+\n)+)/.exec(contract);

  expect(match, 'Expected PermissionName enum in static OpenAPI contract').toBeDefined();

  return (match?.[1] ?? '')
    .trim()
    .split('\n')
    .map((line) => line.trim().replace(/^- /, ''));
}

describe('onec_operator role', () => {
  const sourceFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(path);
    return /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [path] : [];
  });

  it('is role 32 with exactly the 1C section and the own profile', () => {
    expect(mapRoleIdToRole(32)).toBe('onec_operator');
    expect(mapRoleToRoleId('onec_operator')).toBe(32);
    expect(ONEC_OPERATOR_ROLE_ID).toBe(32);
    expect([...getPermissionsForRole('onec_operator')].sort()).toEqual([
      'onec.commands.send', 'onec.manage', 'onec.view', 'profile.update_own', 'profile.view', 'sessions.logout_own',
    ]);
    for (const permission of PERMISSIONS) {
      const expected = ['onec.commands.send', 'onec.manage', 'onec.view', 'profile.update_own', 'profile.view', 'sessions.logout_own'].includes(permission);
      expect(can('onec_operator', permission), permission).toBe(expected);
    }
  });

  it('has no order, payment or production scope', () => {
    expect(ROLE_POLICIES.onec_operator).toEqual({
      orders: { view: 'none', update: 'none', export: 'none', delete: 'none' },
      payments: { view: 'none', create: 'none', update: 'none', delete: 'none' },
      productionTasks: { view: 'none', update: 'none' },
    });
  });

  it('is its own only Hasura role and no other role can switch to it', () => {
    expect(HASURA_ALLOWED_ROLES.onec_operator).toEqual(['onec_operator']);
    for (const role of USER_ROLES.filter((name) => name !== 'onec_operator')) {
      expect(HASURA_ALLOWED_ROLES[role], role).not.toContain('onec_operator');
    }
  });

  it('is named by no business module: only the permission maps, the user policy and Hasura claims know the role', () => {
    const allowed = new Set([
      resolve(__dirname, 'permissions.ts'),
      resolve(__dirname, 'policies/role-policies.ts'),
      resolve(__dirname, 'policies/user-access.policy.ts'),
      // Maps the errors of the role guard trigger (migration 245) to API errors.
      resolve(__dirname, '../modules/users/adapters/pg-user-repository.ts'),
    ]);
    const mentions = sourceFiles(resolve(__dirname, '..')).filter((file) => readFileSync(file, 'utf8').includes('onec_operator'));
    expect(mentions.filter((file) => !allowed.has(file))).toEqual([]);
    // The maintenance bypass of the role guard trigger is used by the manual rollback script only.
    expect(sourceFiles(resolve(__dirname, '..')).filter((file) => readFileSync(file, 'utf8').includes('onec_operator_role_maintenance'))).toEqual([]);
  });
});

describe('org management permissions', () => {
  it('exposes org.view and org.manage in the catalog', () => {
    expect(PERMISSIONS).toContain('org.view');
    expect(PERMISSIONS).toContain('org.manage');
  });

  it('grants org.manage only to superadmin and admin', () => {
    expect(can('superadmin', 'org.manage')).toBe(true);
    expect(can('admin', 'org.manage')).toBe(true);
    expect(can('top_manager', 'org.manage')).toBe(false);
    expect(can('manager', 'org.manage')).toBe(false);
  });

  it('grants org.view to superadmin, admin, and top_manager only', () => {
    expect(can('superadmin', 'org.view')).toBe(true);
    expect(can('admin', 'org.view')).toBe(true);
    expect(can('top_manager', 'org.view')).toBe(true);
    expect(can('manager', 'org.view')).toBe(false);
  });
});

describe('bazis permissions', () => {
  it('registers bazis.view and bazis.manage', () => {
    expect(PERMISSIONS).toContain('bazis.view');
    expect(PERMISSIONS).toContain('bazis.manage');
  });

  it('grants manage only to roles that also hold orders.create + orders.view_financials', () => {
    expect(ROLE_PERMISSIONS.superadmin).toContain('bazis.manage');
    expect(ROLE_PERMISSIONS.admin).toContain('bazis.manage');
    expect(ROLE_PERMISSIONS.manager).toContain('bazis.manage');
    expect(ROLE_PERMISSIONS.top_manager).toContain('bazis.manage');
    expect(ROLE_PERMISSIONS.operator).not.toContain('bazis.manage');
    expect(ROLE_PERMISSIONS.operator).toContain('bazis.view');
    expect(ROLE_PERMISSIONS.viewer).toContain('bazis.view');
    expect(ROLE_PERMISSIONS.viewer).not.toContain('bazis.manage');
  });
});
