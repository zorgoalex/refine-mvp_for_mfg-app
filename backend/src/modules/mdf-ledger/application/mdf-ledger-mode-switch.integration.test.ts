import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client, Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditService } from '../../../common/audit/audit.service';
import { poolModeSwitchDatabase } from '../cli/mdf-ledger-mode-cli';
import {
  MdfLedgerModeSwitch,
  ModeSwitchRefusal,
  type ModeSwitchRequest,
} from './mdf-ledger-mode-switch';

/**
 * The mode-switch command on real PostgreSQL. A disposable schema holds the ledger tables (migration 315) and copies of
 * audit_log / outbox_events; users and the authorization snapshot come from `public` (the E2E users are removed after).
 */
const enabled = process.env.MDF_ENGINE_INTEGRATION === '1';
const migration = readFileSync(new URL('../../../../db/migrations/315_mdf_ledger_foundation.sql', import.meta.url), 'utf8');
const PREFIX = 'E2E-mdf-mode';

describe.skipIf(!enabled)('MDF ledger mode switch command on real PostgreSQL', { timeout: 60_000 }, () => {
  const schema = `e2e_mdf_mode_${randomUUID().replaceAll('-', '')}`;
  const connection = {
    host: process.env.PG_TAILSCALE_BIND_IP || process.env.PG_BIND_IP || '127.0.0.1',
    database: process.env.PG_DB, user: process.env.PG_USER, password: process.env.PG_PASSWORD,
    connectionTimeoutMillis: 5000,
    options: `-c search_path=${schema},public -c statement_timeout=20000 -c jit=off`,
  };
  const admin = new Client({ ...connection, options: '-c statement_timeout=20000 -c jit=off' });
  const holder = new Client(connection);
  const pool = new Pool({ ...connection, max: 4 });
  const command = new MdfLedgerModeSwitch(poolModeSwitchDatabase(pool), new AuditService());
  const tag = randomUUID().slice(0, 8);
  const superadminLogin = `${PREFIX}-super-${tag}`;
  const adminLogin = `${PREFIX}-admin-${tag}`;
  const inactiveLogin = `${PREFIX}-inactive-${tag}`;

  async function insertUser(login: string, roleId: number, active = true) {
    await admin.query(
      `INSERT INTO public.users (username, email, password_hash, role_id, is_active) VALUES ($1, $2, 'x', $3, $4)`,
      [login, `${login}@example.invalid`.toLowerCase(), roleId, active],
    );
  }
  async function state() {
    const row = (await admin.query(`SELECT mode, version FROM ${schema}.mdf_ledger_mode`)).rows[0];
    return { mode: row.mode as string, version: Number(row.version) };
  }
  const counts = async () => ({
    audit: Number((await admin.query(`SELECT count(*) AS n FROM ${schema}.audit_log`)).rows[0].n),
    outbox: Number((await admin.query(`SELECT count(*) AS n FROM ${schema}.outbox_events`)).rows[0].n),
  });
  async function request(overrides: Partial<ModeSwitchRequest> = {}): Promise<ModeSwitchRequest> {
    const current = await state();
    return {
      to: 'shadow', expect: current.mode as ModeSwitchRequest['expect'], expectVersion: current.version,
      operator: superadminLogin, reason: 'E2E-Тест переключения', operation: `${PREFIX}-${randomUUID()}`, ...overrides,
    };
  }
  const refusalOf = (promise: Promise<unknown>) => promise.then(
    () => { throw new Error('expected a refusal'); },
    (error: unknown) => {
      if (!(error instanceof ModeSwitchRefusal)) throw error;
      return error.code;
    },
  );

  beforeAll(async () => {
    await admin.connect(); await holder.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.query(`SET search_path=${schema},public`);
    await admin.query(migration);
    // Same columns, defaults, generated column and unique indexes as the real tables; no foreign keys or triggers.
    for (const table of ['audit_log', 'outbox_events']) {
      await admin.query(`CREATE TABLE ${schema}.${table} (LIKE public.${table} INCLUDING DEFAULTS INCLUDING GENERATED INCLUDING INDEXES)`);
    }
    await insertUser(superadminLogin, 2);
    await insertUser(adminLogin, 1);
    await insertUser(inactiveLogin, 2, false);
  }, 60_000);
  beforeEach(async () => {
    await admin.query(`DELETE FROM ${schema}.audit_log; DELETE FROM ${schema}.outbox_events;`);
    await admin.query(`UPDATE ${schema}.mdf_ledger_mode SET mode = 'legacy'`);
  });
  afterAll(async () => {
    try {
      await holder.query('ROLLBACK').catch(() => undefined);
      await pool.end().catch(() => undefined);
      await admin.query('DELETE FROM public.users WHERE username = ANY($1::text[])', [[superadminLogin, adminLogin, inactiveLogin]]);
      await admin.query(`SET search_path=public; DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      expect((await admin.query('SELECT 1 FROM pg_namespace WHERE nspname=$1', [schema])).rows).toHaveLength(0);
      expect((await admin.query('SELECT 1 FROM public.users WHERE username LIKE $1', [`${PREFIX}-%-${tag}`])).rows).toHaveLength(0);
    } finally { await admin.end(); await holder.end(); }
  }, 60_000);

  it('the fixture operators are what the tests assume (superadmin yes, admin no)', async () => {
    const rows = (await admin.query(
      `SELECT u.username, public.user_authorization_snapshot(u.user_id)->'permissions' ? 'system.superadmin' AS super
         FROM public.users u WHERE u.username = ANY($1::text[])`, [[superadminLogin, adminLogin]],
    )).rows;
    expect(Object.fromEntries(rows.map((row) => [row.username, row.super]))).toEqual({ [superadminLogin]: true, [adminLogin]: false });
  });

  it('legacy -> shadow writes the mode, one audit row and one outbox row', async () => {
    const before = await state();
    const req = await request();
    const result = await command.execute(req);
    expect(result).toEqual({ result: 'changed', mode: 'shadow', version: before.version + 1 });
    expect(await state()).toEqual({ mode: 'shadow', version: before.version + 1 });
    const changedBy = (await admin.query(`SELECT changed_by FROM ${schema}.mdf_ledger_mode`)).rows[0].changed_by;
    const operatorId = (await admin.query('SELECT user_id FROM public.users WHERE username = $1', [superadminLogin])).rows[0].user_id;
    expect(String(changedBy)).toBe(String(operatorId));

    const audit = (await admin.query(`SELECT * FROM ${schema}.audit_log`)).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      event: 'mdf.ledger_mode.changed', entity_type: 'mdf_ledger_mode', entity_id: 'singleton',
      request_id: req.operation, source: 'ops-cli', username: superadminLogin, role_code: 'superadmin',
      before_json: { mode: 'legacy', version: before.version },
      after_json: { mode: 'shadow', version: before.version + 1 },
      diff_json: { mode: { before: 'legacy', after: 'shadow' } },
    });
    expect(String(audit[0].user_id)).toBe(String(operatorId));
    expect(audit[0].metadata_json).toMatchObject({
      reason: req.reason, to: 'shadow', expect: 'legacy', expectVersion: before.version, operator: superadminLogin,
    });
    const outbox = (await admin.query(`SELECT * FROM ${schema}.outbox_events`)).rows;
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({
      event_type: 'mdf.ledger_mode.changed', aggregate_type: 'mdf_ledger_mode', aggregate_id: 'singleton',
      idempotency_key: `mdf.ledger_mode.changed:${req.operation}`, status: 'pending',
    });
    expect(outbox[0].payload_json).toMatchObject({
      operation: req.operation, reason: req.reason,
      before: { mode: 'legacy', version: before.version }, after: { mode: 'shadow', version: before.version + 1 },
      operatorUserId: Number(operatorId),
    });
  });

  it('shadow -> read_only is allowed; active is refused before any write', async () => {
    await command.execute(await request());
    const toReadOnly = await command.execute(await request({ to: 'read_only' }));
    expect(toReadOnly).toMatchObject({ result: 'changed', mode: 'read_only' });
    const before = await state();
    expect(await refusalOf(command.execute(await request({ to: 'active' as never })))).toBe('INVALID_ARGUMENTS');
    expect(await state()).toEqual(before);
  });

  it('the same operation key with the same arguments is replayed: nothing new is written', async () => {
    const req = await request();
    const first = await command.execute(req);
    const written = await counts();
    const stateAfter = await state();
    const second = await command.execute(req);
    expect(second).toEqual({ ...first, result: 'replayed' });
    expect(await counts()).toEqual(written);
    expect(await state()).toEqual(stateAfter);
    expect(written).toEqual({ audit: 1, outbox: 1 });
  });

  it('the same operation key with other arguments is refused', async () => {
    const req = await request();
    await command.execute(req);
    const written = await counts();
    const stateAfter = await state();
    for (const other of [{ reason: 'E2E-Тест другая причина' }, { to: 'read_only' as const }]) {
      expect(await refusalOf(command.execute({ ...req, ...other }))).toBe('OPERATION_KEY_REUSED');
    }
    expect(await counts()).toEqual(written);
    expect(await state()).toEqual(stateAfter);
  });

  it('replay compares the arguments as the audit recorded them (a redacted reason is still a replay)', async () => {
    const req = await request({ reason: 'E2E-Тест password=hunter2 в причине' });
    const first = await command.execute(req);
    expect(await command.execute(req)).toEqual({ ...first, result: 'replayed' });
    const recorded = (await admin.query(`SELECT metadata_json->>'reason' AS reason FROM ${schema}.audit_log`)).rows[0].reason;
    expect(recorded).not.toContain('hunter2');
    // codex r5-6: a different value inside the redacted fragment is a different argument.
    expect(await refusalOf(command.execute({ ...req, reason: 'E2E-Тест password=other в причине' }))).toBe('OPERATION_KEY_REUSED');
  });

  it('a wrong expected mode or version is refused and writes nothing', async () => {
    const current = await state();
    expect(await refusalOf(command.execute(await request({ expect: 'shadow' })))).toBe('EXPECTATION_MISMATCH');
    expect(await refusalOf(command.execute(await request({ expectVersion: current.version + 1 })))).toBe('EXPECTATION_MISMATCH');
    expect(await counts()).toEqual({ audit: 0, outbox: 0 });
    expect(await state()).toEqual(current);
  });

  it('a stale request after a full legacy -> shadow -> legacy cycle is refused', async () => {
    const start = await state();
    const stale = await request({ to: 'shadow' });
    await command.execute(await request({ to: 'shadow' }));
    await command.execute(await request({ to: 'legacy' }));
    const afterCycle = await state();
    expect(afterCycle).toEqual({ mode: 'legacy', version: start.version + 2 });
    const error = await command.execute(stale).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ModeSwitchRefusal);
    expect((error as ModeSwitchRefusal).code).toBe('EXPECTATION_MISMATCH');
    expect((error as ModeSwitchRefusal).details).toEqual({ actualMode: 'legacy', actualVersion: afterCycle.version });
    expect(await state()).toEqual(afterCycle);
    expect(await counts()).toEqual({ audit: 2, outbox: 2 });
  });

  it('an unknown, non-superadmin or inactive operator is refused and writes nothing', async () => {
    const current = await state();
    for (const operator of [`${PREFIX}-nobody-${tag}`, adminLogin, inactiveLogin]) {
      expect(await refusalOf(command.execute(await request({ operator })))).toBe('OPERATOR_NOT_ALLOWED');
    }
    expect(await counts()).toEqual({ audit: 0, outbox: 0 });
    expect(await state()).toEqual(current);
  });

  it('a target equal to the current mode is a noop: no write, no rows', async () => {
    const current = await state();
    const result = await command.execute(await request({ to: 'legacy' }));
    expect(result).toEqual({ result: 'noop', mode: 'legacy', version: current.version });
    expect(await state()).toEqual(current);
    expect(await counts()).toEqual({ audit: 0, outbox: 0 });
  });

  it('two concurrent switches with the same expectation: exactly one changes, the other is refused on the version', async () => {
    const current = await state();
    const a = await request({ to: 'shadow' });
    const b = await request({ to: 'read_only' });
    const outcomes = await Promise.allSettled([command.execute(a), command.execute(b)]);
    const done = outcomes.filter((o) => o.status === 'fulfilled');
    const refused = outcomes.filter((o): o is PromiseRejectedResult => o.status === 'rejected');
    expect(done).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(refused[0].reason).toBeInstanceOf(ModeSwitchRefusal);
    expect((refused[0].reason as ModeSwitchRefusal).code).toBe('EXPECTATION_MISMATCH');
    expect((await state()).version).toBe(current.version + 1);
    expect(await counts()).toEqual({ audit: 1, outbox: 1 });
  });

  it('a switch waits for the mode-switch lock and gives up after lock_timeout (5 s) with a refusal', async () => {
    await holder.query('BEGIN');
    await holder.query(`SELECT pg_advisory_xact_lock(hashtextextended('mdf_ledger_mode_switch', 0))`);
    const current = await state();
    const started = Date.now();
    try {
      expect(await refusalOf(command.execute(await request()))).toBe('LOCK_TIMEOUT');
    } finally { await holder.query('ROLLBACK'); }
    expect(Date.now() - started).toBeGreaterThanOrEqual(4500);
    expect(await state()).toEqual(current);
    expect(await counts()).toEqual({ audit: 0, outbox: 0 });
  });
});
