import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type WritePermission = { role: string; permission: { columns: string[] | '*'; set?: Record<string, string> } };
type HasuraTable = {
  table: { name: string; schema: string };
  insert_permissions?: WritePermission[];
  update_permissions?: WritePermission[];
};
type HasuraMetadata = { sources: Array<{ tables: HasuraTable[] }> };

const metadata = JSON.parse(readFileSync(new URL('./metadata.json', import.meta.url), 'utf8')) as HasuraMetadata;
const table = metadata.sources.flatMap((source) => source.tables)
  .find((entry) => entry.table.schema === 'public' && entry.table.name === 'payment_types');
const roles = ['erp_admin', 'manager', 'operator', 'superadmin', 'top_manager'];
/** What the payment types reference editor writes; the settlement kind is backend-owned (migration 314). */
const allowlist = ['type_paid_name', 'sort_order', 'is_active', 'ref_key_1c'];
const backendOwned = ['settlement_kind'];

describe('payment_types backend-owned Hasura write columns', () => {
  it('limits insert and update to the explicit editor allowlist, never the settlement kind', () => {
    expect(table).toBeDefined();
    for (const permissionType of ['insert_permissions', 'update_permissions'] as const) {
      const permissions = table?.[permissionType] ?? [];
      expect(permissions.map((permission) => permission.role).sort()).toEqual([...roles].sort());
      for (const permission of permissions) {
        expect(permission.permission.columns).toEqual(allowlist);
        for (const column of backendOwned) {
          expect(permission.permission.columns).not.toContain(column);
          expect(Object.keys(permission.permission.set ?? {})).not.toContain(column);
        }
      }
    }
  });
});
