import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditService } from '../../../common/audit/audit.service';
import type { DatabaseService } from '../../../database/database.service';
import type { CurrentUser } from '../../../permissions/current-user';
import { TaskBoardHandoffService } from './task-board-handoff.service';

const databaseUrl = process.env.TEST_DATABASE_URL;

/**
 * The handoff on real PostgreSQL (isolated schema, migration 313 itself): one code — one exchange under concurrency;
 * expiry judged after lock waits (clock_timestamp); a user disabled while the exchange waits is refused; a failed
 * success audit leaves the code unconsumed; revoked sessions issue nothing; audit rows persist with their entity.
 */
describe.skipIf(!databaseUrl)('task board handoff (PostgreSQL, isolated schema)', () => {
  const schema = `e2e_handoff_${randomUUID().replaceAll('-', '')}`;
  let pool: Pool;
  let client: PoolClient;
  const q = <T extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []) => client.query<T>(text, params);
  const SECRET = 'k'.repeat(40);
  const STATE = 'S'.repeat(43);
  let userId = 0;
  let sessionId = '';

  const database = (): DatabaseService => ({
    query: (text: string, params: unknown[] = []) => pool.query(text, params),
    transaction: async <T>(handler: (tx: PoolClient) => Promise<T>): Promise<T> => {
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        const result = await handler(connection);
        await connection.query('COMMIT');
        return result;
      } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
      } finally {
        connection.release();
      }
    },
  }) as unknown as DatabaseService;

  const service = (ttlSeconds = 30) => new TaskBoardHandoffService(database(), { assertAllowed: async () => undefined }, {
    enabled: true, boardUrl: 'https://tasks-dev.mebelkz.app', secret: SECRET, ttlSeconds, sessionTtlSeconds: 172800,
  });
  const currentUser = (): CurrentUser => ({
    id: String(userId), username: 'alice', role: 'manager', roleId: 10, permissions: [], sessionId,
  });
  const ctx = () => ({ requestId: `req-${randomUUID()}` });
  const issue = async (ttl = 30) => {
    const result = await service(ttl).issue({ currentUser: currentUser(), body: { target: 'task-board', state: STATE, expect: String(userId) } }, ctx());
    return new URL(result.url).searchParams.get('code')!;
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 6 });
    pool.on('connect', (connection) => { void connection.query(`SET search_path="${schema}",public`); });
    client = await pool.connect();
    await q(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await q(`SET search_path="${schema}"`);
    await q(`
      CREATE TABLE employees(employee_id bigserial PRIMARY KEY, full_name varchar);
      CREATE TABLE users(user_id bigserial PRIMARY KEY, username text NOT NULL, role_id int NOT NULL DEFAULT 10,
        is_active boolean NOT NULL DEFAULT true, is_service_account boolean NOT NULL DEFAULT false,
        employee_id bigint REFERENCES employees, full_name text);
      CREATE TABLE auth_sessions(session_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id bigint NOT NULL REFERENCES users,
        status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
        revoked_at timestamptz);
      CREATE TABLE audit_log(audit_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event text NOT NULL, entity_type text, entity_id text, user_id bigint,
        username text, role_code text, role text, request_id text NOT NULL, source text, related_order_id bigint, related_client_id bigint,
        related_payment_id bigint, related_production_event_id bigint, related_deadline_id bigint, related_user_id bigint, status_field text,
        status_id bigint, status_name text, status_code text, stage_code text,
        before_json jsonb, after_json jsonb, diff_json jsonb, metadata_json jsonb, created_at timestamptz DEFAULT clock_timestamp());
      CREATE TABLE audit_log_related_entity(audit_id uuid NOT NULL, entity_type text NOT NULL, entity_id bigint NOT NULL,
        PRIMARY KEY(audit_id, entity_type, entity_id));`);
    const migration = (await readFile(new URL('../../../../db/migrations/313_auth_handoff_codes.sql', import.meta.url), 'utf8'))
      .replaceAll('public.', '');
    await q(migration);
    await q(`SET search_path="${schema}",public`);
  });

  afterAll(async () => {
    await q(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    client.release();
    await pool.end();
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    await q('TRUNCATE audit_log, audit_log_related_entity, auth_handoff_codes, auth_sessions, users, employees RESTART IDENTITY CASCADE');
    const employee = await q<{ employee_id: string }>("INSERT INTO employees(full_name) VALUES ('Алиса Иванова') RETURNING employee_id");
    const user = await q<{ user_id: string }>('INSERT INTO users(username, employee_id) VALUES ($1, $2) RETURNING user_id', ['alice', employee.rows[0]!.employee_id]);
    userId = Number(user.rows[0]!.user_id);
    const session = await q<{ session_id: string }>("INSERT INTO auth_sessions(user_id, expires_at) VALUES ($1, now() + interval '1 day') RETURNING session_id", [userId]);
    sessionId = session.rows[0]!.session_id;
  });

  it('issues and exchanges once; the second exchange is refused; audit rows carry the code entity', async () => {
    const code = await issue();
    await expect(service().exchange(SECRET, { code, state: STATE }, ctx())).resolves.toMatchObject({
      user: { id: String(userId), username: 'alice', employeeId: expect.any(Number), fullName: 'Алиса Иванова' },
    });
    await expect(service().exchange(SECRET, { code, state: STATE }, ctx())).rejects.toMatchObject({ statusCode: 400 });
    const rows = (await q<{ event: string; entity_type: string; entity_id: string; related_user_id: string }>(
      'SELECT event, entity_type, entity_id, related_user_id FROM audit_log ORDER BY created_at')).rows;
    expect(rows.map((row) => row.event)).toEqual(['auth.handoff.issued', 'auth.handoff.exchanged', 'auth.handoff.denied']);
    const id = (await q<{ id: string }>('SELECT handoff_code_id::text AS id FROM auth_handoff_codes')).rows[0]!.id;
    expect(rows.filter((row) => row.entity_type === 'auth_handoff' && row.entity_id === id).map((row) => row.event))
      .toEqual(['auth.handoff.issued', 'auth.handoff.exchanged', 'auth.handoff.denied']);
    expect(rows.every((row) => Number(row.related_user_id) === userId)).toBe(true);
    // no code or state in the database or the audit, only hashes
    const dump = JSON.stringify((await q('SELECT * FROM audit_log')).rows) + JSON.stringify((await q('SELECT * FROM auth_handoff_codes')).rows);
    expect(dump).not.toContain(code);
    expect(dump).not.toContain(STATE);
  });

  it('a code of another state is refused and stays unconsumed', async () => {
    const code = await issue();
    await expect(service().exchange(SECRET, { code, state: 'T'.repeat(43) }, ctx())).rejects.toMatchObject({ statusCode: 400 });
    await expect(service().exchange(SECRET, { code, state: STATE }, ctx())).resolves.toBeTruthy();
  });

  it('two parallel exchanges of one code: exactly one succeeds', async () => {
    const code = await issue();
    const results = await Promise.allSettled([
      service().exchange(SECRET, { code, state: STATE }, ctx()),
      service().exchange(SECRET, { code, state: STATE }, ctx()),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  });

  it('expiry is judged after the lock wait: an exchange that waited past the expiry is refused', async () => {
    const code = await issue(10);
    const holder = await pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(`SET search_path="${schema}",public`);
      await holder.query('SELECT 1 FROM users WHERE user_id = $1 FOR UPDATE', [userId]);
      // move the code's expiry to 1.5 s from now while the user row is held
      await q("UPDATE auth_handoff_codes SET expires_at = clock_timestamp() + interval '1500 milliseconds'");
      const pending = service().exchange(SECRET, { code, state: STATE }, ctx());
      await new Promise((resolve) => setTimeout(resolve, 2500));
      await holder.query('ROLLBACK');
      await expect(pending).rejects.toMatchObject({ statusCode: 400 });
    } finally {
      holder.release();
    }
    expect((await q<{ consumed_at: Date | null }>('SELECT consumed_at FROM auth_handoff_codes')).rows[0]!.consumed_at).toBeNull();
  });

  it('a session that expired while the issuance waited on its row is refused (no code, no issued audit)', async () => {
    await q("UPDATE auth_sessions SET expires_at = clock_timestamp() + interval '1500 milliseconds'");
    const holder = await pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(`SET search_path="${schema}",public`);
      await holder.query('SELECT 1 FROM auth_sessions WHERE session_id = $1 FOR UPDATE', [sessionId]);
      const pending = issue();
      await new Promise((resolve) => setTimeout(resolve, 2500));
      await holder.query('ROLLBACK');
      await expect(pending).rejects.toMatchObject({ statusCode: 401, code: 'HANDOFF_SESSION_REVOKED' });
    } finally {
      holder.release();
    }
    expect((await q<{ n: number }>('SELECT count(*)::int AS n FROM auth_handoff_codes')).rows[0]!.n).toBe(0);
    expect((await q<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE event = 'auth.handoff.issued'")).rows[0]!.n).toBe(0);
  });

  it('a user disabled while the exchange waits is refused (the code stays unconsumed)', async () => {
    const code = await issue();
    const admin = await pool.connect();
    try {
      await admin.query('BEGIN');
      await admin.query(`SET search_path="${schema}",public`);
      await admin.query('UPDATE users SET is_active = false WHERE user_id = $1', [userId]);
      const pending = service().exchange(SECRET, { code, state: STATE }, ctx());
      await new Promise((resolve) => setTimeout(resolve, 300));
      await admin.query('COMMIT');
      await expect(pending).rejects.toMatchObject({ statusCode: 400 });
    } finally {
      admin.release();
    }
    const denied = (await q<{ reason: string }>("SELECT metadata_json->>'reason' AS reason FROM audit_log WHERE event = 'auth.handoff.denied'")).rows;
    expect(denied).toEqual([{ reason: 'inactive_user' }]);
  });

  it('a failed success audit rolls back: the code is not consumed', async () => {
    const code = await issue();
    const original = auditService.record.bind(auditService);
    vi.spyOn(auditService, 'record').mockImplementation(async (connection, event) => {
      if (event.event === 'auth.handoff.exchanged') throw new Error('audit down');
      return original(connection, event);
    });
    await expect(service().exchange(SECRET, { code, state: STATE }, ctx())).rejects.toThrow('audit down');
    expect((await q<{ consumed_at: Date | null }>('SELECT consumed_at FROM auth_handoff_codes')).rows[0]!.consumed_at).toBeNull();
  });

  it('a revoked session or one past the configured lifetime issues nothing', async () => {
    await q("UPDATE auth_sessions SET status = 'revoked', revoked_at = now()");
    await expect(issue()).rejects.toMatchObject({ statusCode: 401, code: 'HANDOFF_SESSION_REVOKED' });
    await q("UPDATE auth_sessions SET status = 'active', revoked_at = NULL, created_at = now() - interval '3 days'");
    await expect(issue()).rejects.toMatchObject({ statusCode: 401 });
    expect((await q<{ n: number }>('SELECT count(*)::int AS n FROM auth_handoff_codes')).rows[0]!.n).toBe(0);
  });
});
