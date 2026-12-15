import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '303_db_reader.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const policy = JSON.parse(readFileSync(resolve(__dirname, '../db-reader/column-policy.v1.json'), 'utf8')) as {
  boundary_migration: string;
  columns: Array<{ table: string; column: string; decision: 'allow' | 'deny'; reason?: string }>;
};
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

describe('migration 303: DB reader connector', () => {
  it('is one transaction under bounded timeouts, taking permissions_state first', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code.indexOf('FROM public.permissions_state WHERE id = true FOR UPDATE'))
      .toBeLessThan(code.indexOf('CREATE SCHEMA IF NOT EXISTS db_reader'));
  });

  it('lives in its own schema closed to PUBLIC (not public — Hasura auto-tracking does not see it)', () => {
    expect(code).toContain('REVOKE ALL ON SCHEMA db_reader FROM PUBLIC;');
    expect(code).not.toMatch(/CREATE TABLE IF NOT EXISTS public\./);
    expect(code).toMatch(/CREATE TABLE IF NOT EXISTS db_reader\.query_log[\s\S]*?PARTITION BY RANGE \(logged_at\)/);
  });

  it('inserts exactly the reviewed column registry (build-303.py), every deny with a reason', () => {
    const values = [...code.matchAll(/^\s*\('([^']*)', '([^']*)', '(allow|deny)', (NULL|'[^']*'), '303'\)/gm)]
      .map((m) => `${m[1]}.${m[2]}=${m[3]}`);
    expect(values).toEqual(policy.columns.map((c) => `${c.table}.${c.column}=${c.decision}`));
    expect(policy.boundary_migration).toBe('314');
    expect(policy.columns.filter((c) => c.decision === 'deny').every((c) => c.reason)).toBe(true);
  });

  it('denies every known secret column', () => {
    const deny = new Set(policy.columns.filter((c) => c.decision === 'deny').map((c) => `${c.table}.${c.column}`));
    for (const secret of [
      'users.password_hash', 'refresh_tokens.token_hash', 'file_uploads.signed_url', 'file_uploads.public_url',
      'bazis_agents.secret_sha256', 'label_print_agents.secret_sha256', 'auth_handoff_codes.code_hash',
      'auth_handoff_codes.state_hash', 'bitrix24_app_installation.access_token_ciphertext',
      'whatsapp_order_send_settings.identity_salt', 'auth_sessions.provider_session_id',
    ]) expect(deny.has(secret), secret).toBe(true);
    // a column whose name looks like a secret is classified explicitly (no silent allow by omission)
    const looksSecret = /(secret|password|cipher|salt|api_?key|private)/;
    const allowedLookalikes = policy.columns.filter((c) => c.decision === 'allow' && looksSecret.test(c.column));
    expect(allowedLookalikes).toEqual([]);
  });

  it('functions are closed to PUBLIC; only gate/replica_identity are SECURITY DEFINER with a fixed search_path', () => {
    for (const fn of ['refresh_grants()', 'gate()', 'replica_identity()', 'row_guard(text)',
      'ensure_query_log_partitions(integer)', 'drop_old_query_log_partitions(integer)']) {
      expect(code).toContain(`REVOKE ALL ON FUNCTION db_reader.${fn} FROM PUBLIC;`);
    }
    expect(code.match(/SECURITY DEFINER/g)).toHaveLength(2);
    expect(code).toMatch(/FUNCTION db_reader\.gate\(\)[\s\S]*?SECURITY DEFINER SET search_path = pg_catalog/);
    expect(code).toMatch(/FUNCTION db_reader\.refresh_grants\(\)[\s\S]*?SET search_path = pg_catalog AS/);
  });

  it('refresh_grants is differential and a no-op without the role; only permanent base tables of public', () => {
    expect(code).toContain("IF role_oid IS NULL THEN");
    expect(code).toContain("c.relkind IN ('r', 'p') AND c.relpersistence = 'p'");
    expect(code).toMatch(/IF changed > 0 THEN\s+UPDATE db_reader\.state SET grant_version = grant_version \+ 1/);
  });

  it('registers no permission (db_reader.manage comes with its backend wiring) and grants no ERP role anything', () => {
    expect(code).not.toMatch(/INSERT INTO public\.permissions_catalog/i);
    expect(code).not.toMatch(/INSERT INTO (public\.)?role_permissions/i);
  });

  it('refresh_grants keeps exactly SELECT without grant option and pauses on any effective privilege outside the registry', () => {
    expect(code).toContain("bool_or(x.privilege_type <> 'SELECT' OR x.is_grantable) AS has_extra");
    expect(code).toContain("has_column_privilege(role_oid, c.oid, a.attnum, 'SELECT')");
    expect(code).toContain("has_any_column_privilege(role_oid, c.oid, 'INSERT, UPDATE, REFERENCES')");
    expect(code).toMatch(/IF leaks > 0 THEN\s+UPDATE db_reader\.state\s+SET operator_paused = true/);
    for (const fn of ['db_reader.gate()', 'db_reader.replica_identity()', 'db_reader.row_guard(text)']) {
      expect(code).toContain(`'${fn}'`);
    }
  });

  it('is registered in the migration runner with an end-state probe and the connector barrier', () => {
    expect(runner).toMatch(/303_db_reader\*\) probe_all/);
    expect(runner).toContain('/db-reader/migration-barrier.sh');
    expect(runner.match(/db_reader_barrier_begin/g)).toHaveLength(2);
    expect(runner.match(/db_reader_barrier_end/g)).toHaveLength(2);
    expect(runner).toContain('db_reader_barrier_reconcile; echo "Nothing to apply."');
  });
});
