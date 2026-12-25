import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '323_client_autocreate_permission.sql'), 'utf8');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');
const databaseUrl = process.env.TEST_DATABASE_URL;

describe('migration 323: the right to create clients', () => {
  it('locks the authorization state first and has a probe and a post-apply check in the runner', () => {
    const code = sql.replace(/--.*$/gm, '');
    expect(code.indexOf('permissions_state WHERE id = true FOR UPDATE')).toBeLessThan(code.indexOf('role_permissions'));
    expect(runner.match(/323_client_autocreate_permission\*\)/g)).toHaveLength(2);
  });
});

describe.skipIf(!databaseUrl)('migration 323 (PostgreSQL, isolated schema)', () => {
  const schema = `e2e_migr_323_${randomUUID().replaceAll('-', '')}`;
  const db = new Client({ connectionString: databaseUrl });
  const apply = () => db.query(sql.replaceAll('public.', `"${schema}".`));
  const right = async () => (await db.query('SELECT is_enabled FROM role_permissions WHERE role_id = 33')).rows[0]?.is_enabled;
  const version = async () => (await db.query('SELECT version FROM permissions_state')).rows[0].version;
  const audits = async () => (await db.query(`SELECT before_json, after_json, metadata_json FROM audit_log WHERE source = 'migration'`)).rows;

  beforeAll(async () => {
    await db.connect();
    await db.query(`CREATE SCHEMA "${schema}"; SET search_path = "${schema}";
      CREATE TABLE permissions_state(id boolean PRIMARY KEY, version integer NOT NULL, updated_at timestamptz);
      CREATE TABLE roles(role_id integer PRIMARY KEY, role_code text);
      CREATE TABLE permissions_catalog(permission_name text PRIMARY KEY);
      CREATE TABLE role_permissions(role_id integer, permission_name text, is_enabled boolean NOT NULL, PRIMARY KEY(role_id, permission_name));
      CREATE TABLE audit_log(event text, entity_type text, entity_id text, request_id text, source text, before_json jsonb, after_json jsonb, diff_json jsonb, metadata_json jsonb)`);
  });
  afterAll(async () => { try { await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await db.end(); } });
  beforeEach(async () => {
    await db.query(`TRUNCATE permissions_state, roles, permissions_catalog, role_permissions, audit_log;
      INSERT INTO permissions_state VALUES (true, 7, now()); INSERT INTO roles VALUES (33, 'client_autolink_service'); INSERT INTO permissions_catalog VALUES ('clients.create')`);
  });

  it('switches on a missing and a disabled right; the owner\'s later refusal survives a rerun', async () => {
    for (const seed of ['', `INSERT INTO role_permissions VALUES (33, 'clients.create', false)`]) {
      await db.query(`TRUNCATE role_permissions, audit_log; UPDATE permissions_state SET version = 7; ${seed}`);
      await apply();
      expect([await right(), await version()]).toEqual([true, 8]);
      expect((await audits())[0].metadata_json).toMatchObject({ permissionsVersionBefore: 7, permissionsVersionAfter: 8 });
      await db.query('UPDATE role_permissions SET is_enabled = false');
      await apply();
      expect([await right(), await version(), (await audits()).length]).toEqual([false, 8, 1]);
    }
  });

  it('an enabled right only leaves the marker; an audit row with the same request id from outside is not the marker', async () => {
    await db.query(`INSERT INTO role_permissions VALUES (33, 'clients.create', true)`);
    await apply();
    expect([await version(), (await audits()).length]).toEqual([7, 1]);
    await db.query(`TRUNCATE role_permissions, audit_log; INSERT INTO audit_log(event, request_id, source) VALUES ('client.updated', 'migration-323', 'backend')`);
    await apply();
    expect(await right()).toBe(true);
  });

  it('refuses without the service role', async () => {
    await db.query('TRUNCATE roles');
    await expect(apply()).rejects.toThrow('client_autolink_service');
    await db.query('ROLLBACK');
  });
});
