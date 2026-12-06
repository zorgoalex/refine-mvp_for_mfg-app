import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PERMISSIONS } from '../../src/permissions/permissions';
import { applyPermissionDependencies } from '../../src/permissions/permissions.service';

const sql = readFileSync(resolve(__dirname, '310_client_autolink_service.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

describe('migration 310: the service role and account of the automatic client links', () => {
  it('is one transaction under bounded timeouts', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code).toContain("SET LOCAL statement_timeout = '60s';");
  });

  it('refuses a taken role id or code, and a person account under the service name', () => {
    expect(code).toContain("role_id 33 is taken by another role");
    expect(code).toContain("role_code client_autolink_service exists with another role_id");
    expect(code).toContain("user client_autolink_service exists and is not a service account");
  });

  it('grants exactly the three rights, closed under the matrix dependencies, and no order/payment scope', () => {
    expect(code).toMatch(/permission_name IN \('clients\.view', 'clients\.update', 'clients\.onec_data\.view'\)/);
    expect(code.match(/INSERT INTO public\.role_permissions/g)).toHaveLength(1);
    expect(code).toMatch(/SELECT 33, key, 'none'/);
    expect(code).not.toMatch(/is_enabled\s*=\s*true|DO UPDATE/);
  });

  it('a save of the permissions matrix keeps the role as granted: the rights are closed under its dependencies', () => {
    const granted = ['clients.view', 'clients.update', 'clients.onec_data.view'];
    const row = Object.fromEntries(PERMISSIONS.map((permission) => [permission, granted.includes(permission)]));
    applyPermissionDependencies(row);
    expect(Object.keys(row).filter((permission) => row[permission]).sort()).toEqual([...granted].sort());
  });

  it('creates a service account without a password and moves only a service account with that name', () => {
    expect(code).toMatch(/'client_autolink_service', '!no-login', 33, true, '[^']+@service\.invalid', 'local', true/);
    expect(code).toMatch(/ON CONFLICT \(username\) DO NOTHING/);
    expect(code).toMatch(/WHERE username = 'client_autolink_service' AND is_service_account AND role_id <> 33 FOR UPDATE/);
  });

  it('audits only what changed: grants, the created account, the moved account; a rerun audits nothing', () => {
    expect(code).toMatch(/IF cardinality\(granted\) = 0 AND account_id IS NULL AND moved_id IS NULL THEN\s+RETURN;/);
    expect(code).toContain("VALUES ('permissions.roles_matrix.update'");
    expect(code).toContain("VALUES ('users.create', 'user'");
    expect(code).toContain("VALUES ('users.update', 'user'");
    expect(code.match(/'migration-310', 'migration'/g)).toHaveLength(3);
    expect(code).toContain('UPDATE public.permissions_state SET version = version + 1');
    // The state is locked before ANY authorization write (roles, scopes, rights, users), and the version read only once.
    const lock = code.indexOf('SELECT 1 FROM public.permissions_state WHERE id = true FOR UPDATE;');
    expect(lock).toBeGreaterThan(0);
    const writes = [...code.matchAll(/\b(INSERT INTO|UPDATE) public\.(roles|role_policy_scopes|role_permissions|users|permissions_state|audit_log)\b/g)];
    expect(writes.length).toBeGreaterThan(5);
    for (const write of writes) expect(write.index).toBeGreaterThan(lock);
    expect(code.match(/INTO version_before/g)).toHaveLength(1);
    expect(code).not.toMatch(/password_hash',|'passwordHash'/);
  });

  it('has an end-state probe and a post-apply check in the migration runner', () => {
    expect(runner).toMatch(/310_client_autolink_service\*\) probe_all \\\n\s+"SELECT EXISTS \(SELECT 1 FROM roles WHERE role_id = 33/);
    expect(runner.match(/310_client_autolink_service\*\)/g)).toHaveLength(2);
  });
});
