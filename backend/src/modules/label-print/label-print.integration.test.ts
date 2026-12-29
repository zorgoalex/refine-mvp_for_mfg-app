import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError } from '../../common/errors/api-error';
import type { DatabaseService } from '../../database/database.service';
import type { RequestWithCurrentUser } from '../../permissions/current-user';
import { PgLabelPrintAgentsRepository, type LabelPrintAgentContext } from './adapters/pg-label-print-agents-repository';
import { PgLabelPrintReadRepository } from './adapters/pg-label-print-read-repository';
import type { PgLabelPrintSawOrdersRepository } from './adapters/pg-label-print-saw-orders-repository';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { RateLimitService } from '../../rate-limit/rate-limit.service';
import {
  LabelPrintAgentAuthGuard, LabelPrintAllowDisabledAgent, LabelPrintNoAgentKey, type LabelPrintAgentRequest,
} from './http/label-print-agent-auth.guard';
import { LabelPrintAgentController } from './http/label-print-agent.controller';
import { LabelPrintController } from './http/label-print.controller';
import { LABEL_PRINT_AGENT_KEY_HEADER, type LabelPrintRuntimeConfigService } from './label-print-runtime-config.service';

const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)('«Печать бирок»: registration, intake of events, journal and administration (PostgreSQL, isolated schema)', () => {
  const schema = `e2e_label_print_${randomUUID().replaceAll('-', '')}`;
  let pool: Pool;
  /** The level of a transaction that asks for none, as a server or a pool may set it. */
  let defaultIsolation = 'read committed';
  let client: PoolClient;
  let agents: PgLabelPrintAgentsRepository;
  let reads: PgLabelPrintReadRepository;
  let agentApi: LabelPrintAgentController;
  let screen: LabelPrintController;
  const linkCalls: { sawOrders: boolean; cutSets: boolean }[] = [];
  let database: DatabaseService;
  const denied: string[] = [];
  const q = <T extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []) => client.query<T>(text, params);
  const scalar = async (text: string, params: unknown[] = []) => Number((await q<{ n: string }>(text, params)).rows[0]!.n);
  const failure = (promise: Promise<unknown>) => promise.then(() => 'ok', (error: unknown) => (error instanceof ApiError ? error.code : String(error)));

  const admin = (requestId = 'req-admin', extra: string[] = []) => ({
    user: { id: '9', username: 'admin9', role: 'admin', permissions: ['label_print.view', 'label_print.agents.manage', ...extra] }, requestId,
  }) as unknown as RequestWithCurrentUser;
  const asAgent = (agent: LabelPrintAgentContext, headers: Record<string, string> = {}): LabelPrintAgentRequest =>
    ({ headers: { 'x-agent-version': '0.1.0', ...headers }, labelPrintAgent: agent });
  const preAuth = (requestId = 'req-register'): LabelPrintAgentRequest =>
    ({ headers: {}, labelPrintPreAuth: { clientIp: '100.64.0.7', requestId } });

  /** A station with a registered agent, through the same routes an administrator and the installer use. */
  const station = async (code: string): Promise<{ stationId: number; agent: LabelPrintAgentContext; register: () => Promise<LabelPrintAgentContext> }> => {
    const created = await screen.createStation({ code, title: `Станок ${code}` }, admin());
    const register = async (): Promise<LabelPrintAgentContext> => {
      const issued = await screen.issueCode(String(created.stationId), {}, admin());
      const answer = await agentApi.register({ registrationCode: issued.registrationCode, machineName: `pc-${code}`, agentVersion: '0.1.0' }, preAuth());
      const found = await agents.findBySecret(answer.agentSecret);
      return { ...found!, requestId: `req-${code}-${randomUUID().slice(0, 8)}` };
    };
    return { stationId: created.stationId, agent: await register(), register };
  };
  const printed = (eventId: string, extra: Record<string, unknown> = {}) => ({
    type: 'label_printed', eventId, occurredAt: '2026-12-05T13:31:26.994+00:00', printedAt: '2026-12-05T13:31:26.994+00:00',
    printJobId: 7, printer: 'Xprinter XP-350B', reprintNo: 0, orderFolder: '1791-3', mapFolder: 'ЛДСП-Дуб-3', labelNo: 24,
    part: { partGuid: '184862cd-d296-48a9-bb91-69b18439d02a', partName: 'планка', length: 716, width: 560, thickness: 16 },
    ...extra,
  });
  const send = (agent: LabelPrintAgentContext, events: unknown[]) => agentApi.events({ events }, asAgent(agent));
  const eventRows = (stationId: number) => scalar(`SELECT count(*) AS n FROM label_print_events WHERE station_id = $1`, [stationId]);

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 6 });
    // The time zone of the servers (ops/templates/docker-compose.vps.yml): the reader's day must not depend on it.
    pool.on('connect', (connection) => { void connection.query(`SET search_path="${schema}",public; SET TIME ZONE 'Asia/Almaty'`); });
    client = await pool.connect();
    await q(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await q(`SET search_path="${schema}",public`);
    await q(`SET TIME ZONE 'Asia/Almaty'`);
    await q(`CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public`);
    // Every table the module touches lives in the test schema; nothing of a live schema is read or written.
    await q(`CREATE TABLE users(user_id bigint PRIMARY KEY, username text, full_name text);
      INSERT INTO users VALUES (9, 'admin9', 'Админ');
      CREATE TABLE audit_log(audit_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),event text NOT NULL,entity_type text,entity_id text,
        user_id bigint, username text,role_code text,role text,request_id text NOT NULL,source text,related_order_id bigint,
        related_client_id bigint,related_payment_id bigint,related_production_event_id bigint,related_deadline_id bigint,
        related_user_id bigint,status_field text,status_id bigint,status_name text,status_code text,stage_code text,
        before_json jsonb,after_json jsonb,diff_json jsonb,metadata_json jsonb,created_at timestamptz DEFAULT clock_timestamp());
      CREATE TABLE audit_log_related_entity(audit_id uuid NOT NULL,entity_type text NOT NULL,entity_id bigint NOT NULL,PRIMARY KEY(audit_id,entity_type,entity_id));
      CREATE TABLE roles(role_id integer PRIMARY KEY, role_code text UNIQUE);
      INSERT INTO roles VALUES (1,'superadmin'),(2,'admin'),(3,'top_manager'),(4,'manager'),(5,'viewer');
      CREATE TABLE permissions_state(id boolean PRIMARY KEY, version integer NOT NULL, updated_at timestamptz);
      INSERT INTO permissions_state VALUES (true, 1, now());
      CREATE TABLE permissions_catalog(permission_name text PRIMARY KEY, domain text, label text, description text, sort_order integer,
        is_dangerous boolean, is_active boolean, updated_at timestamptz DEFAULT now());
      CREATE TABLE role_permissions(role_id integer, permission_name text, is_enabled boolean, PRIMARY KEY(role_id, permission_name));
      -- Who sees the saw orders at the moment of the migration: the manager's right was switched off by hand.
      INSERT INTO role_permissions VALUES (1,'bazis_saw_orders.view',true),(2,'bazis_saw_orders.view',true),
        (3,'bazis_saw_orders.view',true),(4,'bazis_saw_orders.view',false),
        (1,'bazis_saw_orders.agents.manage',true),(2,'bazis_saw_orders.agents.manage',true);`);
    const migration = (await readFile(new URL('../../../db/migrations/304_label_print_tracking.sql', import.meta.url), 'utf8')).replaceAll('public.', '');
    await q(migration);
    await q(`SET search_path="${schema}",public`);
    await q(migration); // rerun-safe
    await q(`SET search_path="${schema}",public`);
    const migration312 = (await readFile(new URL('../../../db/migrations/312_label_print_events_supersedes_index.sql', import.meta.url), 'utf8')).replaceAll('public.', '');
    await q(migration312);
    await q(`SET search_path="${schema}",public`);
    await q(migration312); // rerun-safe
    await q(`SET search_path="${schema}",public`);
    const migration328 = (await readFile(new URL('../../../db/migrations/328_label_print_xbir_reads.sql', import.meta.url), 'utf8')).replaceAll('public.', '');
    await q(migration328);
    await q(`SET search_path="${schema}",public`);
    await q(migration328); // rerun-safe
    await q(`SET search_path="${schema}",public`);

    database = {
      isConfigured: true,
      query: <T extends QueryResultRow = QueryResultRow>(text: string, params: readonly unknown[] = []) => pool.query<T>(text, [...params]),
      transaction: async <T>(handler: (tx: unknown) => Promise<T>, options: { isolation?: string } = {}) => {
        const connection = await pool.connect();
        try {
          await connection.query(`SET search_path="${schema}",public`);
          await connection.query(`SET TIME ZONE 'Asia/Almaty'`);
          await connection.query(`BEGIN ISOLATION LEVEL ${options.isolation ?? defaultIsolation}`);
          try {
            const value = await handler({ query: <R extends QueryResultRow = QueryResultRow>(text: string, params: readonly unknown[] = []) => connection.query<R>(text, [...params]) });
            await connection.query('COMMIT');
            return value;
          } catch (error) {
            await connection.query('ROLLBACK');
            throw error;
          }
        } finally {
          connection.release();
        }
      },
    } as unknown as DatabaseService;
    agents = new PgLabelPrintAgentsRepository(database);
    reads = new PgLabelPrintReadRepository(database);
    const guard = { deny: async (reason: string) => { denied.push(reason); }, refundPreAuth: async () => undefined } as unknown as LabelPrintAgentAuthGuard;
    agentApi = new LabelPrintAgentController(agents, guard);
    screen = new LabelPrintController(reads, agents, { get: () => ({ enabled: true, agentPort: 3002, ingressSecrets: [] }) } as unknown as LabelPrintRuntimeConfigService,
      // The links of the journal read the tables of other modules: label-print-saw-orders.integration.test.ts.
      { journalLinks: async (keys: { stationId: number; eventId: string }[], scope: { sawOrders: boolean; cutSets: boolean }) => {
        linkCalls.push(scope);
        return keys.slice(0, 1).map((key) => ({ ...key, sawOrderId: scope.sawOrders ? 61 : null, cutSet: scope.cutSets ? { cutSetId: 5, name: 'БР-137' } : null,
          xbirCheck: { state: 'cut_set', setName: 'БР-137' } }));
      } } as unknown as PgLabelPrintSawOrdersRepository);
  });

  afterAll(async () => {
    if (client) {
      await q(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      client.release();
    }
    await pool?.end();
  });

  it('migration: grants the new rights to the roles that hold the matching saw-order right, once', async () => {
    const grants = await q<{ role: string; permission: string }>(
      `SELECT ro.role_code AS role, rp.permission_name AS permission FROM role_permissions rp JOIN roles ro USING (role_id)
        WHERE rp.permission_name LIKE 'label_print.%' AND rp.is_enabled ORDER BY 2, 1`);
    expect(grants.rows).toEqual([
      { role: 'admin', permission: 'label_print.agents.manage' }, { role: 'superadmin', permission: 'label_print.agents.manage' },
      { role: 'admin', permission: 'label_print.view' }, { role: 'superadmin', permission: 'label_print.view' },
      { role: 'top_manager', permission: 'label_print.view' },
    ]);
    expect(await scalar(`SELECT count(*) AS n FROM permissions_catalog WHERE permission_name LIKE 'label_print.%' AND is_active`)).toBe(2);
    expect(await scalar(`SELECT count(*) AS n FROM permissions_catalog WHERE permission_name = 'label_print.agents.manage' AND is_dangerous`)).toBe(1);
    // The second run of the migration granted nothing, so it neither bumped the version nor wrote an audit row.
    expect(await scalar(`SELECT version AS n FROM permissions_state`)).toBe(2);
    expect(await scalar(`SELECT count(*) AS n FROM audit_log WHERE request_id = 'migration-304'`)).toBe(1);
  });

  it('registers an agent with a one-time code; a wrong or spent code is refused; the key is stored only as a hash', async () => {
    const created = await screen.createStation({ code: 'KS828D-01', title: 'Пильный центр KDT' }, admin());
    expect(await failure(screen.createStation({ code: 'ks828d-01', title: 'Дубль' }, admin()))).toBe('LABEL_PRINT_STATION_EXISTS');
    const issued = await screen.issueCode(String(created.stationId), { note: 'первая установка' }, admin());
    expect(issued.registrationCode).toMatch(/^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/);

    expect(await failure(agentApi.register({ registrationCode: 'AAAAA-AAAAA-AAAAA-AAAAA', machineName: 'pc', agentVersion: '0.1.0' }, preAuth())))
      .toBe('REGISTRATION_CODE_INVALID');
    expect(denied).toContain('registration_code_invalid');

    const answer = await agentApi.register({ registrationCode: issued.registrationCode, machineName: 'E0022464A174C', agentVersion: '0.1.0' }, preAuth('req-reg-1'));
    expect(answer).toMatchObject({ stationId: 'KS828D-01', stationTitle: 'Пильный центр KDT' });
    expect(answer.agentSecret.length).toBeGreaterThanOrEqual(43);
    expect(await failure(agentApi.register({ registrationCode: issued.registrationCode, machineName: 'E0022464A174C', agentVersion: '0.1.0' }, preAuth())))
      .toBe('REGISTRATION_CODE_INVALID');

    const found = await agents.findBySecret(answer.agentSecret);
    expect(found).toMatchObject({ agentId: answer.agentId, stationCode: 'KS828D-01', mode: 'enabled', revokedAt: null });
    expect(await agents.findBySecret(`${answer.agentSecret}x`)).toBe(null);
    // Neither the key nor the code is in any text column or audit row.
    const dump = JSON.stringify((await q(`SELECT after_json, before_json, metadata_json FROM audit_log`)).rows)
      + JSON.stringify((await q(`SELECT note FROM label_print_registration_codes`)).rows);
    expect(dump).not.toContain(answer.agentSecret);
    expect(dump).not.toContain(issued.registrationCode);
    const audit = await q<{ event: string; request_id: string }>(
      `SELECT a.event, a.request_id FROM audit_log a JOIN label_print_audit_links l USING (audit_id)
        WHERE l.station_id = $1 ORDER BY a.created_at`, [created.stationId]);
    expect(audit.rows.map((row) => row.event)).toEqual(['label_print.station_created', 'label_print.registration_code_issued', 'label_print.agent_registered']);
    expect(audit.rows[2]!.request_id).toBe('req-reg-1');
  });

  it('stores a batch once: a repeat is accepted without a second row, a changed content is refused and changes nothing', async () => {
    const { stationId, agent } = await station('DEDUP-1');
    const a = randomUUID();
    const b = randomUUID();
    expect(await send(agent, [printed(a), printed(b, { labelNo: 25 })])).toEqual({ accepted: [a, b], rejected: [] });
    expect(await eventRows(stationId)).toBe(2);

    // The agent did not get the answer and sends the batch again, with the keys in another order.
    const reordered = Object.fromEntries(Object.entries(printed(a)).reverse());
    expect(await send(agent, [reordered, printed(b, { labelNo: 25 })])).toEqual({ accepted: [a, b], rejected: [] });
    expect(await eventRows(stationId)).toBe(2);

    const changed = await send(agent, [printed(a, { labelNo: 99 })]);
    expect(changed.accepted).toEqual([]);
    expect(changed.rejected).toEqual([expect.objectContaining({ eventId: a, code: 'EVENT_ID_CONFLICT' })]);
    expect(await scalar(`SELECT label_no AS n FROM label_print_events WHERE station_id = $1 AND event_id = $2`, [stationId, a])).toBe(24);
    expect(await scalar(`SELECT count(*) AS n FROM audit_log WHERE event = 'label_print.event_id_conflict'`)).toBe(1);

    const stored = await q(`SELECT agent_id, request_id, payload_sha256, part_guid, order_folder, map_folder, payload->'part'->>'partName' AS part
                              FROM label_print_events WHERE station_id = $1 AND event_id = $2`, [stationId, a]);
    expect(stored.rows[0]).toMatchObject({ agent_id: agent.agentId, request_id: agent.requestId, order_folder: '1791-3',
      map_folder: 'ЛДСП-Дуб-3', part_guid: '184862cd-d296-48a9-bb91-69b18439d02a', part: 'планка' });
  });

  it('keeps event ids apart by station: another station cannot take or block an id', async () => {
    const one = await station('SPACE-1');
    const two = await station('SPACE-2');
    const id = randomUUID();
    expect((await send(two.agent, [printed(id, { labelNo: 1 })])).accepted).toEqual([id]);
    // The real owner of the id sends its own event afterwards: it is stored, not «accepted» as someone else's row.
    expect(await send(one.agent, [printed(id, { labelNo: 2 })])).toEqual({ accepted: [id], rejected: [] });
    expect(await scalar(`SELECT label_no AS n FROM label_print_events WHERE station_id = $1 AND event_id = $2`, [one.stationId, id])).toBe(2);
    expect(await scalar(`SELECT label_no AS n FROM label_print_events WHERE station_id = $1 AND event_id = $2`, [two.stationId, id])).toBe(1);
  });

  it('a reinstalled agent supersedes the previous one and its resent events are repeats of the same station', async () => {
    const first = await station('REINSTALL-1');
    const id = randomUUID();
    await send(first.agent, [printed(id)]);
    const second = await first.register();
    expect(second.agentId).not.toBe(first.agent.agentId);
    const old = await q<{ revoked_reason: string; superseded_by: string }>(
      `SELECT revoked_reason, superseded_by FROM label_print_agents WHERE agent_id = $1`, [first.agent.agentId]);
    expect(old.rows[0]).toEqual({ revoked_reason: 'superseded', superseded_by: second.agentId });
    expect(await scalar(`SELECT count(*) AS n FROM label_print_agents WHERE station_id = $1 AND revoked_at IS NULL`, [first.stationId])).toBe(1);
    // The replaced agent is found in the audit by its own id, with who replaced it.
    const superseded = await q<{ after_json: Record<string, unknown>; entity_id: string }>(
      `SELECT a.after_json, a.entity_id FROM audit_log a JOIN label_print_audit_links l USING (audit_id)
        WHERE a.event = 'label_print.agent_superseded' AND l.agent_id = $1`, [first.agent.agentId]);
    expect(superseded.rows).toEqual([{ entity_id: first.agent.agentId, after_json: { revoked: true, reason: 'superseded', supersededBy: second.agentId } }]);

    const newId = randomUUID();
    expect(await send(second, [printed(id), printed(newId, { labelNo: 30 })])).toEqual({ accepted: [id, newId], rejected: [] });
    expect(await eventRows(first.stationId)).toBe(2);
    expect(await scalar(`SELECT count(*) AS n FROM label_print_events WHERE station_id = $1 AND agent_id = $2`, [first.stationId, second.agentId])).toBe(1);
  });

  it('a bad event does not fail the batch: the good ones are stored, the bad ones are named', async () => {
    const { stationId, agent } = await station('MIXED-1');
    const good = randomUUID();
    const bad = randomUUID();
    const answer = await send(agent, [
      printed(good), printed(bad, { labelNo: 0 }), { type: 'label_printed' }, 'not an object',
      { type: 'job_without_label', eventId: randomUUID(), occurredAt: '2026-12-05T13:40:00Z', printJobId: 8, printer: 'Xprinter XP-350B' },
    ]);
    expect(answer.accepted).toHaveLength(2);
    expect(answer.accepted[0]).toBe(good);
    expect(answer.rejected).toEqual([
      expect.objectContaining({ eventId: bad, code: 'EVENT_INVALID', field: 'labelNo' }),
      expect.objectContaining({ eventId: null, code: 'EVENT_INVALID' }),
      expect.objectContaining({ eventId: null, code: 'EVENT_INVALID' }),
    ]);
    expect(await eventRows(stationId)).toBe(2);
    expect(await failure(agentApi.events({ events: [] }, asAgent(agent)))).toBe('REQUEST_INVALID');
    expect(await failure(agentApi.events({ events: Array.from({ length: 101 }, () => printed(randomUUID())) }, asAgent(agent)))).toBe('REQUEST_INVALID');
    expect(await eventRows(stationId)).toBe(2);
  });

  it('an event that would break a column type or a constraint never fails the batch, now or on a retry', async () => {
    const { stationId, agent } = await station('POISON-1');
    const good = randomUUID();
    const shift = randomUUID();
    const job = randomUUID();
    const badLabel = randomUUID();
    const surrogate = randomUUID();
    const surrogateKey = randomUUID();
    const emoji = randomUUID();
    const batch = [
      printed(good),
      // Fields of a printed label inside other types: out of an integer, not a hash, far too long.
      { type: 'shift_closed', eventId: shift, occurredAt: '2026-12-05T14:00:00Z', labelNo: 2147483648, xbirSha256: 'bad',
        reprintNo: 1e12, printJobId: -5, orderFolder: 'x'.repeat(3000), part: { partGuid: 'not-a-guid' } },
      { type: 'job_without_label', eventId: job, occurredAt: '2026-12-05T14:01:00Z', printJobId: 3, labelNo: 2147483648, xbirSha256: 'bad' },
      printed(badLabel, { labelNo: 2147483648 }),
      // Valid JSON that jsonb refuses: an unpaired surrogate in a value and in a key. A proper pair is fine.
      { type: 'shift_closed', eventId: surrogate, occurredAt: '2026-12-05T14:02:00Z', extra: JSON.parse('"\\ud800"') as string },
      { type: 'shift_closed', eventId: surrogateKey, occurredAt: '2026-12-05T14:03:00Z', [JSON.parse('"k\\udc00"') as string]: 1 },
      { type: 'shift_closed', eventId: emoji, occurredAt: '2026-12-05T14:04:00Z', note: 'смена закрыта 😀' },
    ];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const answer = await send(agent, batch);
      expect(answer.accepted).toEqual([good, shift, job, emoji]);
      expect(answer.rejected).toEqual([
        expect.objectContaining({ eventId: badLabel, code: 'EVENT_INVALID', field: 'labelNo' }),
        expect.objectContaining({ eventId: surrogate, code: 'EVENT_INVALID', field: 'event' }),
        expect.objectContaining({ eventId: surrogateKey, code: 'EVENT_INVALID', field: 'event' }),
      ]);
    }
    expect(await eventRows(stationId)).toBe(4);
    expect((await q(`SELECT payload->>'note' AS note FROM label_print_events WHERE station_id = $1 AND event_id = $2`, [stationId, emoji])).rows[0])
      .toEqual({ note: 'смена закрыта 😀' });
    const stored = await q(`SELECT label_no, xbir_sha256, order_folder, print_job_id, payload->>'labelNo' AS raw
                              FROM label_print_events WHERE station_id = $1 AND event_id = $2`, [stationId, shift]);
    expect(stored.rows[0]).toEqual({ label_no: null, xbir_sha256: null, order_folder: null, print_job_id: null, raw: '2147483648' });
  });

  it('two identical batches sent at the same moment leave one row each and are both accepted', async () => {
    const { stationId, agent } = await station('RACE-1');
    const ids = Array.from({ length: 20 }, () => randomUUID());
    const batch = ids.map((id, index) => printed(id, { labelNo: index + 1 }));
    const answers = await Promise.all([send(agent, batch), send(agent, batch), send(agent, batch)]);
    for (const answer of answers) expect(answer).toEqual({ accepted: ids, rejected: [] });
    expect(await eventRows(stationId)).toBe(20);
  });

  const snapshot = (eventId: string, extra: Record<string, unknown> = {}) => ({
    type: 'xbir_read', eventId, occurredAt: '2026-12-29T01:00:00.000Z', orderFolder: '1811',
    maps: [{ mapFolder: 'A', xbir: { sha256: 'a'.repeat(64), labelNos: [2, 1] } }, { mapFolder: 'B', xbir: null }], ...extra,
  });
  const readRows = (stationId: number) => scalar(`SELECT count(*) AS n FROM label_print_xbir_reads WHERE station_id = $1`, [stationId]);

  it('snapshots of folders: stored apart from the journal, repeated, refused one by one', async () => {
    const { stationId, agent } = await station('SNAP-1');
    const [first, print, bad, long] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const batch = [snapshot(first), printed(print), snapshot(bad, { maps: [{ mapFolder: 'A\u0000' }] }), snapshot(long, { orderFolder: 'x'.repeat(401) })];
    const answer = await send(agent, batch);
    expect(answer.accepted).toEqual([first, print]);
    expect(answer.rejected.map((item) => [item.eventId, item.code])).toEqual([[bad, 'EVENT_INVALID'], [long, 'EVENT_INVALID']]);
    const [two, wrong] = [randomUUID(), randomUUID()];
    expect(await send(agent, [snapshot(two, { orderFolder: '1900', ambiguous: true, maps: [] }), snapshot(wrong, { ambiguous: true })]))
      .toMatchObject({ accepted: [two], rejected: [{ eventId: wrong, code: 'EVENT_INVALID', field: 'maps' }] });
    expect(await scalar(`SELECT count(*) AS n FROM label_print_xbir_reads WHERE station_id = $1 AND ambiguous`, [stationId])).toBe(1);
    expect(await send(agent, [snapshot(first)])).toEqual({ accepted: [first], rejected: [] });
    expect(await send(agent, [snapshot(first, { orderFolder: '1812' })])).toMatchObject({ accepted: [], rejected: [{ eventId: first, code: 'EVENT_ID_CONFLICT' }] });
    // An id is one event of the station, whatever the table: neither kind may take the id of the other.
    expect(await send(agent, [printed(first)])).toMatchObject({ accepted: [], rejected: [{ eventId: first, code: 'EVENT_ID_CONFLICT' }] });
    expect(await send(agent, [snapshot(print)])).toMatchObject({ accepted: [], rejected: [{ eventId: print, code: 'EVENT_ID_CONFLICT' }] });
    expect(await scalar(`SELECT count(*) AS n FROM audit_log a JOIN label_print_audit_links l USING (audit_id)
                          WHERE a.event = 'label_print.event_id_conflict' AND l.agent_id = $1 AND l.event_id = $2`, [agent.agentId, first])).toBe(1);
    expect(await readRows(stationId)).toBe(2);
    expect(await eventRows(stationId)).toBe(1);
    expect((await q(`SELECT maps FROM label_print_xbir_reads WHERE event_id = $1`, [first])).rows[0]).toEqual({ maps: [
      { mapFolder: 'A', xbir: { fileName: null, sha256: 'a'.repeat(64), modifiedAt: null, labelNos: [1, 2] } }, { mapFolder: 'B', xbir: null }] });
    // The journal, the totals and the last event of the station know nothing of snapshots.
    expect((await screen.events({ stationId: String(stationId) }, admin())).total).toBe(1);
    const seen = (await screen.stations()).stations.find((row) => row.stationId === stationId)!;
    expect(new Date(seen.lastEventAt as string).toISOString()).toBe('2026-12-05T13:31:26.994Z');
  });

  it('one id sent at the same moment as a print and as a snapshot is stored once', async () => {
    const { stationId, agent } = await station('SNAP-RACE');
    for (let round = 0; round < 10; round += 1) {
      const id = randomUUID();
      const answers = await Promise.all([send(agent, [printed(id)]), send(agent, [snapshot(id)])]);
      expect(answers.flatMap((answer) => answer.accepted)).toEqual([id]);
      expect(answers.flatMap((answer) => answer.rejected.map((item) => item.code))).toEqual(['EVENT_ID_CONFLICT']);
    }
    expect(await eventRows(stationId) + await readRows(stationId)).toBe(10);
  });

  it('a batch that waits for the station sees the pause that commits meanwhile; another station does not wait', async () => {
    const held = await station('SNAP-HELD');
    const other = await station('SNAP-FREE');
    const holder = await pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM label_print_stations WHERE station_id = $1 FOR UPDATE', [held.stationId]);
      defaultIsolation = 'repeatable read'; // the intake must ask for its level itself
      const waiting = failure(send(held.agent, [printed(randomUUID())]));
      expect((await send(other.agent, [printed(randomUUID())])).accepted).toHaveLength(1);
      let waits = 0;
      for (const until = Date.now() + 10_000; waits === 0 && Date.now() < until;) {
        waits = (await holder.query(`SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`)).rows.length;
      }
      expect(waits).toBe(1);
      await holder.query(`UPDATE label_print_agents SET mode = 'disabled' WHERE agent_id = $1`, [held.agent.agentId]);
      await holder.query('COMMIT');
      expect(await waiting).toBe('AGENT_DISABLED');
      expect(await eventRows(held.stationId)).toBe(0);
    } finally { defaultIsolation = 'read committed'; await holder.query('ROLLBACK'); holder.release(); }
  });

  it('a batch the guard let in before a pause or a new registration stores nothing', async () => {
    const paused = await station('SNAP-PAUSE');
    await screen.updateAgent(paused.agent.agentId, { mode: 'disabled' }, admin());
    // `paused.agent` is what the guard read before the pause.
    expect(await failure(send(paused.agent, [printed(randomUUID()), snapshot(randomUUID())]))).toBe('AGENT_DISABLED');
    expect(await eventRows(paused.stationId) + await readRows(paused.stationId)).toBe(0);
    const replaced = await station('SNAP-REPLACED');
    const next = await replaced.register();
    expect(await failure(send(replaced.agent, [printed(randomUUID())]))).toBe('UNAUTHORIZED');
    expect((await send(next, [printed(randomUUID())])).accepted).toHaveLength(1);
  });

  it('heartbeat and configuration: the agent learns its settings and its mode; a change is a new version', async () => {
    const { stationId, agent } = await station('CONFIG-1');
    const sentHeaders: string[] = [];
    const poll = async (currentVersion?: string) => {
      const out: { status?: number; body?: unknown } = {};
      const response = { setHeader(name: string, value: string) { sentHeaders.push(`${name}: ${value}`); }, status(code: number) { out.status = code; return response; }, json(body: unknown) { out.body = body; }, end() { /* 304 */ } };
      await agentApi.configuration(currentVersion, asAgent(agent), response);
      return out;
    };
    expect(await poll()).toEqual({ status: 200, body: { version: 1, mode: 'enabled', stationId: 'CONFIG-1' } });
    expect((await poll('1')).status).toBe(304);
    // The permission to send snapshots goes with every answer, a 304 included.
    expect(sentHeaders).toEqual(['X-Accepted-Events: xbir_read', 'X-Accepted-Events: xbir_read']);

    const settings = { watch: { orderFolders: ['U:\\УП\\PC.KDT'] }, dailyExport: { enabled: true, interval: '01:00:00' }, shift: { idleCloseMinutes: 90 } };
    const updated = await screen.updateStation(String(stationId), { version: 1, config: settings }, admin());
    expect(updated.configVersion).toBe(2);
    // The same settings again are not a new version and not a new audit row.
    expect((await screen.updateStation(String(stationId), { version: 2, config: settings }, admin())).configVersion).toBe(2);
    expect(await scalar(`SELECT count(*) AS n FROM audit_log a JOIN label_print_audit_links l USING (audit_id)
                          WHERE a.event = 'label_print.station_updated' AND l.station_id = $1`, [stationId])).toBe(1);
    expect(await failure(screen.updateStation(String(stationId), { version: 2, config: { command: 'run' } }, admin()))).toBe('VALIDATION_ERROR');
    expect(await failure(screen.updateStation(String(stationId), { config: settings }, admin()))).toBe('VALIDATION_ERROR');
    // The agent reads the settings flat beside the version and the mode.
    expect(await poll('1')).toEqual({ status: 200, body: { version: 2, mode: 'enabled', stationId: 'CONFIG-1', ...settings } });

    // A form opened before someone else's change is refused: a rename must not put the old settings back.
    expect(await failure(screen.updateStation(String(stationId), { version: 1, title: 'Старое окно', config: {} }, admin()))).toBe('LABEL_PRINT_STATION_STALE');
    expect((await screen.updateStation(String(stationId), { version: 2, title: 'Пильный центр' }, admin())).configVersion).toBe(3);
    expect(await failure(screen.updateStation(String(stationId), { version: 2, config: {} }, admin()))).toBe('LABEL_PRINT_STATION_STALE');
    expect(await poll('3')).toMatchObject({ status: 304 });
    expect(await scalar(`SELECT (config->'shift'->>'idleCloseMinutes')::int AS n FROM label_print_stations WHERE station_id = $1`, [stationId])).toBe(90);

    await screen.updateAgent(agent.agentId, { mode: 'disabled' }, admin());
    expect(await poll('3')).toMatchObject({ status: 200, body: { version: 4, mode: 'disabled' } });
    await screen.updateAgent(agent.agentId, { mode: 'disabled' }, admin()); // a repeat changes nothing
    expect((await poll('4')).status).toBe(304);

    await agentApi.heartbeat({ state: 'degraded', stateReason: 'print_log', queueLength: 12, quarantined: 1,
      sources: { etw_file_open: 'running', print_log: 'stopped' }, agentTime: '2026-12-05T13:00:00Z', somethingNew: 1 }, asAgent(agent));
    const stations = (await screen.stations()).stations.find((row) => row.stationId === stationId)!;
    expect(stations).toMatchObject({ code: 'CONFIG-1', agentId: agent.agentId, mode: 'disabled', state: 'degraded',
      stateReason: 'print_log', queueLength: 12, quarantined: 1, offline: false, agentVersion: '0.1.0' });
    await q(`UPDATE label_print_agents SET last_heartbeat_at = now() - interval '4 minutes' WHERE agent_id = $1`, [agent.agentId]);
    expect((await screen.stations()).stations.find((row) => row.stationId === stationId)).toMatchObject({ offline: true });
  });

  it('revoking an agent is audited once; a revoked agent cannot be changed', async () => {
    const { stationId, agent } = await station('REVOKE-1');
    expect(await screen.revoke(agent.agentId, admin('req-revoke'))).toEqual({ agentId: agent.agentId, revoked: true });
    await screen.revoke(agent.agentId, admin());
    expect(await scalar(`SELECT count(*) AS n FROM audit_log a JOIN label_print_audit_links l USING (audit_id)
                          WHERE a.event = 'label_print.agent_revoked' AND l.agent_id = $1 AND a.user_id = 9 AND a.request_id = 'req-revoke'`, [agent.agentId])).toBe(1);
    expect((await agents.findBySecret('x'.repeat(43)))).toBe(null);
    expect(await failure(screen.updateAgent(agent.agentId, { mode: 'disabled' }, admin()))).toBe('LABEL_PRINT_AGENT_REVOKED');
    expect(await failure(screen.revoke(randomUUID(), admin()))).toBe('LABEL_PRINT_AGENT_NOT_FOUND');
    expect((await screen.stations()).stations.find((row) => row.stationId === stationId)).toMatchObject({ agentId: null, offline: null });
    const index = await screen.agentsIndex();
    expect(index.agents.find((row) => row.agentId === agent.agentId)).toMatchObject({ revokedReason: 'manual' });
  });

  it('the agent guard: only a stamped request with the working key of this API and its own agent id passes', async () => {
    const { stationId, agent, register } = await station('GUARD-1');
    const issued = await screen.issueCode(String(stationId), {}, admin());
    const reinstalled = await agentApi.register({ registrationCode: issued.registrationCode, machineName: 'pc-guard', agentVersion: '0.2.0', stationId: 'ignored' }, preAuth());
    void register;
    const calls: string[] = [];
    let blocked = false;
    const rateLimit = {
      assertAllowed: async (input: { rule: { feature: string } }) => {
        calls.push(`allow:${input.rule.feature}`);
        if (blocked) throw new ApiError(429, 'RATE_LIMITED', 'Too many requests');
      },
      refund: async (input: { rule: { feature: string } }) => { calls.push(`refund:${input.rule.feature}`); },
    } as unknown as RateLimitService;
    const config = { enabled: true, agentPort: 3002, ingressSecrets: ['i'.repeat(40), 'p'.repeat(40)] };
    const meta = new Map<unknown, Record<string, boolean>>();
    const handlers = { events: () => undefined, heartbeat: () => undefined, register: () => undefined };
    meta.set(handlers.heartbeat, { 'label_print:allow_disabled_agent': true });
    meta.set(handlers.register, { 'label_print:no_agent_key': true });
    void LabelPrintAllowDisabledAgent; void LabelPrintNoAgentKey;
    const reflector = { getAllAndOverride: (key: string, targets: unknown[]) => meta.get(targets[0])?.[key] } as unknown as Reflector;
    const guard = new LabelPrintAgentAuthGuard(reflector, { get: () => config } as unknown as LabelPrintRuntimeConfigService, agents, rateLimit);
    const attempt = (headers: Record<string, string>, options: { port?: number; handler?: () => undefined } = {}) => {
      const request: LabelPrintAgentRequest = { headers: { 'x-real-ip': '100.64.0.9', 'x-request-id': 'req-guard', ...headers },
        socket: { localPort: options.port ?? 3002, remoteAddress: '10.0.0.1' } };
      const context = { switchToHttp: () => ({ getRequest: () => request }), getHandler: () => options.handler ?? handlers.events,
        getClass: () => LabelPrintAgentController } as unknown as ExecutionContext;
      return guard.canActivate(context).then(() => ({ status: 200, code: 'ok', request }),
        (error: unknown) => ({ status: error instanceof ApiError ? error.statusCode : 500, code: error instanceof ApiError ? error.code : String(error), request }));
    };
    const stamp = { 'x-bazis-ingress-auth': 'i'.repeat(40) };
    const key = { ...stamp, [LABEL_PRINT_AGENT_KEY_HEADER]: reinstalled.agentSecret, 'x-agent-id': reinstalled.agentId.toUpperCase() };

    const ok = await attempt(key);
    expect(ok).toMatchObject({ status: 200 });
    expect(ok.request.labelPrintAgent).toMatchObject({ agentId: reinstalled.agentId, stationId, stationCode: 'GUARD-1', requestId: 'req-guard' });
    expect(calls).toEqual(['allow:label_print_agent_auth_failures', 'refund:label_print_agent_auth_failures', 'allow:label_print_agent_requests']);
    expect(await attempt({ ...key, 'x-bazis-ingress-auth': 'p'.repeat(40) })).toMatchObject({ status: 200 }); // the previous ingress secret

    expect(await attempt(key, { port: 3001 })).toMatchObject({ status: 404 });
    expect(await attempt({ ...key, 'x-bazis-ingress-auth': 'wrong' })).toMatchObject({ status: 403, code: 'UNAUTHORIZED' });
    expect(await attempt({ [LABEL_PRINT_AGENT_KEY_HEADER]: reinstalled.agentSecret, 'x-agent-id': reinstalled.agentId })).toMatchObject({ status: 403 });
    expect(await attempt(stamp)).toMatchObject({ status: 401 });
    // The key travels only in the header of this API: the same value in the header of the Bazis agent API is no key.
    expect(await attempt({ ...stamp, 'x-bazis-agent-key': reinstalled.agentSecret, 'x-agent-id': reinstalled.agentId })).toMatchObject({ status: 401 });
    expect(await attempt({ ...key, [LABEL_PRINT_AGENT_KEY_HEADER]: 'k'.repeat(43) })).toMatchObject({ status: 401 });
    expect(await attempt({ ...key, 'x-agent-id': randomUUID() })).toMatchObject({ status: 401 });
    expect(await attempt({ ...stamp, [LABEL_PRINT_AGENT_KEY_HEADER]: reinstalled.agentSecret })).toMatchObject({ status: 401 });
    // The key of the agent the reinstall replaced stopped working at once.
    const oldSecret = await q<{ n: string }>(`SELECT count(*) AS n FROM label_print_agents WHERE agent_id = $1 AND revoked_reason = 'superseded'`, [agent.agentId]);
    expect(Number(oldSecret.rows[0]!.n)).toBe(1);

    // A paused agent: its batch is refused with a retryable 503, the heartbeat still passes.
    await screen.updateAgent(reinstalled.agentId, { mode: 'disabled' }, admin());
    expect(await attempt(key)).toMatchObject({ status: 503, code: 'AGENT_DISABLED' });
    expect(await attempt(key, { handler: handlers.heartbeat })).toMatchObject({ status: 200 });
    await screen.updateAgent(reinstalled.agentId, { mode: 'enabled' }, admin());
    expect(await attempt(key)).toMatchObject({ status: 200 });

    // Registration needs the ingress stamp, no key; the budget of failed attempts is checked before anything else.
    const registration = await attempt(stamp, { handler: handlers.register });
    expect(registration.request.labelPrintPreAuth).toEqual({ clientIp: '100.64.0.9', requestId: 'req-guard' });
    expect(await attempt({}, { handler: handlers.register })).toMatchObject({ status: 403 });
    blocked = true;
    expect(await attempt(key)).toMatchObject({ status: 429 });
    blocked = false;

    await screen.revoke(reinstalled.agentId, admin());
    expect(await attempt(key)).toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
    expect(await attempt(key, { handler: handlers.heartbeat })).toMatchObject({ status: 401 });

    // Refusals are audited once per reason and address, without the key.
    const deniedRows = await q<{ status_code: string; n: string }>(
      `SELECT a.status_code, count(*) AS n FROM audit_log a WHERE a.event = 'label_print.ingest_denied' AND a.request_id = 'req-guard'
        GROUP BY 1 ORDER BY 1`);
    expect(deniedRows.rows).toEqual([
      { status_code: 'agent_id_mismatch', n: '1' }, { status_code: 'agent_revoked', n: '1' },
      { status_code: 'ingress_auth_failed', n: '1' }, { status_code: 'key_required', n: '1' }, { status_code: 'unknown_key', n: '1' },
    ]);
    expect(JSON.stringify((await q(`SELECT * FROM audit_log WHERE event = 'label_print.ingest_denied'`)).rows)).not.toContain(reinstalled.agentSecret);

    const off = new LabelPrintAgentAuthGuard(reflector, { get: () => ({ ...config, enabled: false }) } as unknown as LabelPrintRuntimeConfigService, agents, rateLimit);
    const offContext = { switchToHttp: () => ({ getRequest: () => ({ headers: key, socket: { localPort: 3002 } }) }), getHandler: () => handlers.events,
      getClass: () => LabelPrintAgentController } as unknown as ExecutionContext;
    expect(await failure(off.canActivate(offContext))).toBe('NOT_FOUND');
  });

  it('a reinstall and a pause of the same station at the same moment never deadlock', async () => {
    const { stationId, agent } = await station('LOCKS-1');
    let current = agent;
    for (let round = 0; round < 8; round += 1) {
      const issued = await screen.issueCode(String(stationId), {}, admin());
      const mode = round % 2 === 0 ? 'disabled' : 'enabled';
      const [registered, paused] = await Promise.allSettled([
        agentApi.register({ registrationCode: issued.registrationCode, machineName: 'pc-locks', agentVersion: '0.2.0' }, preAuth()),
        screen.updateAgent(current.agentId, { mode }, admin()),
      ]);
      expect(registered.status).toBe('fulfilled');
      // The pause either changed the agent before it was replaced or found it already replaced — never a deadlock.
      if (paused.status === 'rejected') expect((paused.reason as ApiError).code).toBe('LABEL_PRINT_AGENT_REVOKED');
      const found = await agents.findBySecret((registered as PromiseFulfilledResult<{ agentSecret: string }>).value.agentSecret);
      current = { ...found!, requestId: 'req-locks' };
    }
    expect(await scalar(`SELECT count(*) AS n FROM label_print_agents WHERE station_id = $1 AND revoked_at IS NULL`, [stationId])).toBe(1);
    expect(database.isConfigured).toBe(true);
  });

  it('journal and daily totals: filters, the reader\'s day and counts from the events themselves', async () => {
    const { stationId, agent } = await station('JOURNAL-1');
    const at = (time: string) => ({ occurredAt: time, printedAt: time });
    await send(agent, [
      // 20:30 UTC on 01.12 is 01:30 on 02.12 for a reader five hours ahead of UTC.
      printed(randomUUID(), { ...at('2026-12-01T20:30:00Z'), orderFolder: '9799-Кашемир', labelNo: 1, xbirSha256: 'a'.repeat(64) }),
      printed(randomUUID(), { ...at('2026-12-02T06:00:00Z'), orderFolder: '9799-Кашемир', labelNo: 2, reprintNo: 1 }),
      printed(randomUUID(), { ...at('2026-12-02T07:00:00Z'), orderFolder: '1740', labelNo: 1 }),
      // 16:00 UTC is 21:00 for the same reader: still 01.12, whatever the time zone of the database session is.
      printed(randomUUID(), { ...at('2026-12-01T16:00:00Z'), orderFolder: '1741', labelNo: 7 }),
      { type: 'job_without_label', eventId: randomUUID(), occurredAt: '2026-12-02T07:10:00Z', printJobId: 31 },
      { type: 'label_opened_not_printed', eventId: randomUUID(), occurredAt: '2026-12-02T07:20:00Z', orderFolder: '1740', mapFolder: 'ХДФ', labelNo: 5 },
      { type: 'print_error', eventId: randomUUID(), occurredAt: '2026-12-02T07:30:00Z', level: 'Error', printer: 'Xprinter XP-350B' },
      { type: 'shift_closed', eventId: randomUUID(), occurredAt: '2026-12-02T14:00:00Z', labelsPrinted: 3 },
    ]);
    const base = { stationId: String(stationId), tzOffset: '300' };
    const all = await screen.events({ ...base }, admin());
    expect(all.total).toBe(8);
    expect(all.items[0]).toMatchObject({ type: 'shift_closed', stationCode: 'JOURNAL-1', shift: expect.objectContaining({ labelsPrinted: 3 }) });
    expect(all.rights).toEqual({ canManageAgents: true });

    const day2 = await screen.events({ ...base, dateFrom: '2026-12-02', dateTo: '2026-12-02', type: 'label_printed' }, admin());
    expect(day2.items.map((row) => [row.orderFolder, row.labelNo, row.hasXbirHash])).toEqual([['1740', 1, false], ['9799-Кашемир', 2, false], ['9799-Кашемир', 1, true]]);
    expect((await screen.events({ ...base, dateFrom: '2026-12-02', dateTo: '2026-12-02', tzOffset: '0', type: 'label_printed' }, admin())).total).toBe(2);
    expect((await screen.events({ ...base, q: 'кашем' }, admin())).total).toBe(2);
    expect((await screen.events({ ...base, q: '%' }, admin())).total).toBe(0);
    expect((await screen.events({ ...base, type: 'print_error,job_without_label,bogus' }, admin())).total).toBe(2);
    const paged = await screen.events({ ...base, pageSize: '2', page: '2' }, admin());
    expect(paged.items).toHaveLength(2);
    expect(paged).toMatchObject({ total: 8, page: 2, pageSize: 2 });

    const daily = await screen.daily({ ...base });
    expect(daily.days).toEqual([
      expect.objectContaining({ day: '2026-12-02', stationId, labelsPrinted: 3, reprints: 1, labelsWithoutXbirHash: 2, orderFolders: 2,
        jobsWithoutLabel: 1, labelsOpenedNotPrinted: 1, printErrors: 1 }),
      expect.objectContaining({ day: '2026-12-01', stationId, labelsPrinted: 1, orderFolders: 1 }),
    ]);
    expect((await screen.events({ ...base, dateFrom: '2026-12-01', dateTo: '2026-12-01' }, admin())).items.map((row) => row.orderFolder)).toEqual(['1741']);
    const utc = await screen.daily({ stationId: String(stationId) });
    expect(utc.days.map((row) => [row.day, row.labelsPrinted])).toEqual([['2026-12-02', 2], ['2026-12-01', 2]]);
  });

  it('the journal links a folder to its saw order and set only for a reader of those screens; the file check for every reader', async () => {
    const { stationId, agent } = await station('LINKS-1');
    await send(agent, [printed(randomUUID(), { orderFolder: 'БР-137-МДФ', labelNo: 1 }), printed(randomUUID(), { orderFolder: 'БР-137-МДФ', labelNo: 2 })]);
    const base = { stationId: String(stationId) };
    linkCalls.length = 0;
    const plain = await screen.events({ ...base }, admin());
    expect(plain.items.map((row) => [row.sawOrderId, row.cutSet, row.xbirCheck])).toEqual([[null, null, { state: 'cut_set', setName: 'БР-137' }], [null, null, null]]);
    expect(linkCalls).toEqual([{ sawOrders: false, cutSets: false }]);
    const both = await screen.events({ ...base }, admin('req-links', ['bazis_saw_orders.view', 'cut.view']));
    expect(linkCalls[1]).toEqual({ sawOrders: true, cutSets: true });
    expect(both.items.map((row) => [row.sawOrderId, row.cutSet])).toEqual([[61, { cutSetId: 5, name: 'БР-137' }], [null, null]]);
    await screen.events({ ...base }, admin('req-links-2', ['cut.view']));
    expect(linkCalls[2]).toEqual({ sawOrders: false, cutSets: true });
  });

  it('a label recovered after the fact replaces its «job without a label» in the journal and the totals', async () => {
    const { stationId, agent } = await station('RECOVER-1');
    const other = await station('RECOVER-2');
    const [replaced, kept, foreign] = [randomUUID(), randomUUID(), randomUUID()];
    const at = (time: string) => ({ occurredAt: time, printedAt: time });
    await send(agent, [
      { type: 'job_without_label', eventId: replaced, occurredAt: '2026-12-09T05:00:00Z', printJobId: 41 },
      { type: 'job_without_label', eventId: kept, occurredAt: '2026-12-09T05:01:00Z', printJobId: 42 },
      printed(randomUUID(), { ...at('2026-12-09T05:02:00Z'), orderFolder: '1750', labelNo: 3 }),
    ]);
    // The same event id on another station is another event: a label of this station never replaces it.
    await send(other.agent, [{ type: 'job_without_label', eventId: replaced, occurredAt: '2026-12-09T05:00:00Z', printJobId: 41 },
      { type: 'job_without_label', eventId: foreign, occurredAt: '2026-12-09T05:03:00Z', printJobId: 43 }]);
    const base = { stationId: String(stationId) };
    expect((await screen.events({ ...base }, admin())).total).toBe(3);
    expect((await screen.daily({ ...base })).days[0]).toMatchObject({ labelsPrinted: 1, labelsRecovered: 0, jobsWithoutLabel: 2 });

    // The utility sends the id as it likes: the case of the letters does not matter. A reference that is not an id
    // of a stored job, or is not a string at all, replaces nothing and does not refuse the label.
    await send(agent, [
      printed(randomUUID(), { ...at('2026-12-09T05:00:00Z'), orderFolder: '1750', labelNo: 1, printJobId: 41,
        recovered: 'file_access_time', supersedesEventId: replaced.toUpperCase() }),
      printed(randomUUID(), { ...at('2026-12-09T05:04:00Z'), orderFolder: '1750', labelNo: 2, recovered: 'file_access_time', supersedesEventId: foreign }),
      printed(randomUUID(), { ...at('2026-12-09T05:05:00Z'), orderFolder: '1750', labelNo: 4, supersedesEventId: 17 }),
    ]);
    // A value far longer than a B-tree entry can hold (random, so it does not compress) is stored with the rest of
    // its batch: it is not an id, so it is outside the index.
    const huge = Array.from({ length: 800 }, () => randomUUID()).join('');
    const mixed = await send(agent, [
      printed(randomUUID(), { ...at('2026-12-08T05:00:00Z'), orderFolder: '1751', labelNo: 1, supersedesEventId: huge }),
      printed(randomUUID(), { ...at('2026-12-08T05:01:00Z'), orderFolder: '1751', labelNo: 2, supersedesEventId: { id: huge } }),
      printed(randomUUID(), { ...at('2026-12-08T05:02:00Z'), orderFolder: '1751', labelNo: 3, supersedesEventId: ` ${kept}` }),
    ]);
    expect(mixed.accepted).toHaveLength(3);
    expect(mixed.rejected).toEqual([]);
    const all = await screen.events({ ...base, dateFrom: '2026-12-09' }, admin());
    expect(all.total).toBe(5);
    expect(all.items.filter((row) => row.type === 'job_without_label').map((row) => row.eventId)).toEqual([kept]);
    expect(all.items.filter((row) => row.type === 'label_printed').map((row) => [row.labelNo, row.recovered]))
      .toEqual([[4, false], [2, true], [3, false], [1, true]]);
    expect((await screen.events({ ...base, type: 'job_without_label' }, admin())).total).toBe(1);
    expect((await screen.daily({ ...base })).days[0]).toMatchObject({ labelsPrinted: 4, labelsRecovered: 2, jobsWithoutLabel: 1 });
    // The other station keeps both of its jobs.
    expect((await screen.daily({ stationId: String(other.stationId) })).days[0]).toMatchObject({ jobsWithoutLabel: 2 });
  });
});
