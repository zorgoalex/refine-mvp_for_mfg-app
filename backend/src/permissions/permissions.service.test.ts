import { describe, expect, it } from 'vitest';
import { defaultPermissionsForRoleCode, PermissionsService } from './permissions.service';

describe('PermissionsService', () => {
  const service = new PermissionsService();

  it('seeds the 1C management and command permissions as dangerous, viewing as ordinary', async () => {
    const calls: Array<{ text: string; params: unknown[] }> = [];
    const client = { query: async (text: string, params: unknown[] = []) => { calls.push({ text, params }); return { rows: [], rowCount: 0 }; } };
    await service.seedDefaults(client as never);
    const catalog = calls.find((call) => call.text.includes('permissions_catalog') && call.params.includes('onec.manage'));
    expect(catalog).toBeDefined();
    // Row layout: permission_name, domain, label, description, sort_order, is_dangerous.
    const dangerous = (name: string) => catalog!.params[catalog!.params.indexOf(name) + 5];
    expect(dangerous('onec.manage')).toBe(true);
    expect(dangerous('onec.commands.send')).toBe(true);
    expect(dangerous('onec.view')).toBe(false);
    expect(dangerous('whatsapp.manage')).toBe(true);
  });

  it('seeds permissions and scopes only for roles that exist in the database (new backend, old database)', async () => {
    const seed = async (roleIds: number[]) => {
      const calls: Array<{ text: string; params: unknown[] }> = [];
      const client = {
        query: async (text: string, params: unknown[] = []) => {
          calls.push({ text, params });
          return /SELECT role_id FROM roles/.test(text) ? { rows: roleIds.map((role_id) => ({ role_id })), rowCount: roleIds.length } : { rows: [], rowCount: 0 };
        },
      };
      await service.seedDefaults(client as never);
      const roleIdsIn = (table: string) => {
        const call = calls.find((entry) => entry.text.includes(`INSERT INTO ${table}`));
        return call ? [...new Set(call.params.filter((_, index) => index % 3 === 0))] : [];
      };
      return { permissions: roleIdsIn('role_permissions'), scopes: roleIdsIn('role_policy_scopes') };
    };

    // Role 32 (onec_operator) is not migrated yet: nothing is inserted for it, everybody else is seeded as before.
    const before = await seed([1, 2, 10, 11, 15, 20, 30, 31, 100]);
    expect(before.permissions.sort()).toEqual([1, 10, 100, 11, 15, 2, 20, 30]);
    expect(before.scopes).not.toContain(32);
    const after = await seed([1, 2, 10, 11, 15, 20, 30, 31, 32, 100]);
    expect(after.permissions).toContain(32);
    expect(after.scopes).toContain(32);
    // The non-login service role 31 is never seeded.
    expect(after.permissions).not.toContain(31);
    // An empty roles table inserts nothing instead of failing on an empty VALUES list.
    expect(await seed([])).toEqual({ permissions: [], scopes: [] });
  });

  it('db_reader.manage (explicit grant only): seeded disabled for every role, an explicit grant survives a reseed, reset takes it off', async () => {
    const calls: Array<{ text: string; params: unknown[] }> = [];
    const client = {
      query: async (text: string, params: unknown[] = []) => {
        calls.push({ text, params });
        return /SELECT role_id FROM roles/.test(text)
          ? { rows: [1, 2, 10].map((role_id) => ({ role_id })), rowCount: 3 }
          : { rows: [], rowCount: 0 };
      },
    };
    await service.seedDefaults(client as never);
    const insert = calls.find((entry) => entry.text.includes('INSERT INTO role_permissions'))!;
    // an existing row (an explicit grant) is never overwritten by the seed
    expect(insert.text).toMatch(/ON CONFLICT \(role_id, permission_name\) DO NOTHING/);
    const triples: Array<[unknown, unknown, unknown]> = [];
    for (let i = 0; i < insert.params.length; i += 3) triples.push([insert.params[i], insert.params[i + 1], insert.params[i + 2]]);
    const dbReader = triples.filter(([, permission]) => permission === 'db_reader.manage');
    expect(dbReader.map(([roleId]) => roleId).sort()).toEqual([1, 10, 2]);
    expect(dbReader.every(([, , enabled]) => enabled === false)).toBe(true);
    // the catalog marks it dangerous
    const catalog = calls.find((entry) => entry.text.includes('INSERT INTO permissions_catalog'))!;
    const at = catalog.params.indexOf('db_reader.manage');
    expect(catalog.params.slice(at, at + 6)).toContain(true);
    // «reset to defaults» of both administrator roles gives it back off
    expect(defaultPermissionsForRoleCode('superadmin')['db_reader.manage']).toBe(false);
    expect(defaultPermissionsForRoleCode('admin')['db_reader.manage']).toBe(false);
    expect(defaultPermissionsForRoleCode('superadmin')['roles.manage']).toBe(true);
  });

  it('maps role_id to canonical role', () => {
    expect(service.mapRoleIdToRole(2)).toBe('superadmin');
    expect(service.mapRoleIdToRole(30)).toBe('packer');
    expect(service.mapRoleIdToRole(999)).toBeNull();
  });

  it('checks role permissions', () => {
    expect(service.canRole('superadmin', 'system.superadmin')).toBe(true);
    expect(service.canRole('admin', 'system.superadmin')).toBe(false);
  });

  it('checks current user permissions without role_id shortcuts', () => {
    expect(
      service.canUser(
        {
          id: '1',
          username: 'manager',
          role: 'manager',
          roleId: 10,
          permissions: ['orders.view'],
        },
        'orders.view',
      ),
    ).toBe(true);
  });

  it('uses static authorization version when database is not configured', async () => {
    await expect(service.getAuthorizationVersion()).resolves.toBe(0);
    await expect(service.loadRoleAuthorization(10)).resolves.toMatchObject({
      version: 0,
      scopes: {
        payments: {
          view: 'own',
          create: 'own',
          update: 'own',
          delete: 'own',
        },
      },
    });
  });
});
