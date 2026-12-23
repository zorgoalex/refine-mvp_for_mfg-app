import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '../../common/errors/api-error';
import type { DatabaseService } from '../../database/database.service';
import { newRegistrationCode, PgBazisAgentsAdminRepository } from './adapters/pg-bazis-agents-admin-repository';
import { PgBazisAgentsRepository, sha256 } from './adapters/pg-bazis-agents-repository';
import { BazisSawOrdersController } from './http/bazis-saw-orders.controller';
import { PgBazisSawReadRepository, type BazisSawReadScope } from './adapters/pg-bazis-saw-read-repository';
import { PgBazisSawRepository, type BazisAgentContext } from './adapters/pg-bazis-saw-repository';
import { PgBazisSawOnecRepository } from './adapters/pg-bazis-saw-onec-repository';
import { BazisSawIngestService } from './application/bazis-saw-ingest.service';
import { BazisSawOnecMatchService } from './application/bazis-saw-onec-match.service';
import type { BazisSawRuntimeConfigService } from './bazis-saw-runtime-config.service';
import { sha256Hex } from './domain/bazis-order-document';

const databaseUrl = process.env.TEST_DATABASE_URL;
const F1 = '1'.repeat(64);
const F2 = '2'.repeat(64);

describe.skipIf(!databaseUrl)('«Заказы Базис-распила»: intake of revisions, sources and agent events (PostgreSQL, isolated schema)', () => {
  const schema = `e2e_bazis_saw_${randomUUID().replaceAll('-', '')}`;
  let pool: Pool;
  let client: PoolClient;
  let orders: PgBazisSawRepository;
  let agents: PgBazisAgentsRepository;
  let ingest: BazisSawIngestService;
  let reads: PgBazisSawReadRepository;
  let admin: PgBazisAgentsAdminRepository;
  let onec: PgBazisSawOnecRepository;
  let matcher: BazisSawOnecMatchService;
  const q = <T extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []) => client.query<T>(text, params);
  const scalar = async (text: string, params: unknown[] = []) => Number((await q<{ n: string }>(text, params)).rows[0]!.n);
  const failure = (promise: Promise<unknown>) => promise.then(() => 'ok', (error: unknown) => (error instanceof ApiError ? error.code : String(error)));

  const agent = async (machineName: string, options: { newWorkshop?: boolean } = {}): Promise<BazisAgentContext> => {
    const agentId = randomUUID();
    await q(`INSERT INTO bazis_agents (agent_id, machine_name, secret_sha256, is_new_workshop) VALUES ($1, $2, $3, $4)`,
      [agentId, machineName, sha256(agentId), options.newWorkshop ?? false]);
    return { agentId, machineName, isNewWorkshop: options.newWorkshop ?? false, managerUserId: null, mode: 'normal', requestId: `req-${machineName}` };
  };
  /** The same computer registered again: the previous agent is superseded by a new one. */
  const supersede = async (previous: BazisAgentContext): Promise<BazisAgentContext> => {
    await q(`UPDATE bazis_agents SET revoked_at = now(), revoked_reason = 'superseded' WHERE agent_id = $1`, [previous.agentId]);
    const next = await agent(previous.machineName, { newWorkshop: previous.isNewWorkshop });
    await q(`UPDATE bazis_agents SET superseded_by = $2 WHERE agent_id = $1`, [previous.agentId, next.agentId]);
    return next;
  };
  const put = (who: BazisAgentContext, orderKey: string, revisionNo: number, fingerprint: string, extra: Record<string, unknown> = {}) => {
    const json = Buffer.from(JSON.stringify({
      schema: 'bazis-order/v1', orderKey,
      header: { bazisOrderNumber: orderKey.replaceAll('-', ' '), partFingerprint: fingerprint, ...(extra.header as object ?? {}) },
      materials: (extra.materials as unknown[]) ?? [{ materialKey: 'ЛДСП-16-Белый-3', name: 'ЛДСП 16 Белый', thickness: 16, sheetsUsed: 2 }],
      totals: { materialCount: 1 }, salt: extra.salt ?? null,
      ...(extra.sourceFiles ? { sourceFiles: extra.sourceFiles } : {}),
      ...(extra.parts ? { parts: extra.parts } : {}),
    }));
    const body = gzipSync(json);
    return ingest.storeRevision(who, { rootId: 'main', orderKey, revisionNo, body, contentSha256: sha256Hex(body), revisionHash: sha256Hex(json) });
  };
  const liveOrders = () => scalar(`SELECT count(*) AS n FROM bazis_saw_orders WHERE merged_into_order_id IS NULL`);
  const sourcesOf = async (orderId: string) => (await q<{ role: string; basis: string; pairing: string | null; state: string | null; copy: string | null; replaced: boolean }>(
    `SELECT role, attach_basis AS basis, pairing_basis AS pairing, pairing_state AS state, copy_state AS copy,
            replaced_by_source_id IS NOT NULL AS replaced
       FROM bazis_saw_order_sources WHERE bazis_saw_order_id = $1 ORDER BY bazis_saw_order_source_id`, [orderId])).rows;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 6 });
    pool.on('connect', (connection) => { void connection.query(`SET search_path="${schema}",public`); });
    client = await pool.connect();
    await q(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await q(`SET search_path="${schema}",public`);
    await q(`CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public`);
    // Every table the intake touches lives in the test schema; nothing of a live schema is read or written.
    await q(`CREATE TABLE users(user_id bigint PRIMARY KEY, username text, full_name text);
      CREATE TABLE onec_documents(source_id bigint, doc_kind text, onec_ref_key uuid, number text, doc_date date, posted boolean,
        deleted_in_onec boolean, counterparty_name text, amount numeric(14,2), currency char(3),
        missing_in_source_at timestamptz, load_conflict jsonb, onec_document_id bigserial, counterparty_ref_key uuid);
      CREATE TABLE clients(client_id bigint PRIMARY KEY, client_name text, ref_key_1c uuid UNIQUE);
      CREATE TABLE orders(order_id bigint PRIMARY KEY, order_name text, client_id bigint, deleted_at timestamptz, created_by bigint, manager_id bigint);
      CREATE TABLE bazis_cut_sets(bazis_cut_set_id bigint PRIMARY KEY, name text);
      CREATE TABLE bazis_cut_set_details(bazis_cut_set_id bigint, source_order_id bigint);
      CREATE TABLE onec_customer_orders(onec_document_id bigint PRIMARY KEY, state_name text, shipment_date date, payment_status text);
      CREATE TABLE audit_log(audit_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),event text NOT NULL,entity_type text,entity_id text,
        user_id bigint, username text,role_code text,role text,request_id text NOT NULL,source text,related_order_id bigint,
        related_client_id bigint,related_payment_id bigint,related_production_event_id bigint,related_deadline_id bigint,
        related_user_id bigint,status_field text,status_id bigint,status_name text,status_code text,stage_code text,
        before_json jsonb,after_json jsonb,diff_json jsonb,metadata_json jsonb,created_at timestamptz DEFAULT clock_timestamp());
      CREATE TABLE audit_log_related_entity(audit_id uuid NOT NULL,entity_type text NOT NULL,entity_id bigint NOT NULL,PRIMARY KEY(audit_id,entity_type,entity_id));
      CREATE TABLE outbox_events(outbox_event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_type text NOT NULL, aggregate_type text NOT NULL,
        aggregate_id text NOT NULL, payload_json jsonb NOT NULL, idempotency_key text UNIQUE);
      CREATE TABLE onec_sources(source_id bigint PRIMARY KEY);
      INSERT INTO onec_sources VALUES (1);
      CREATE TABLE roles(role_id integer PRIMARY KEY, role_code text UNIQUE);
      INSERT INTO roles VALUES (1,'superadmin'),(2,'admin'),(3,'top_manager'),(4,'manager'),(5,'viewer');
      CREATE TABLE permissions_state(id boolean PRIMARY KEY, version integer NOT NULL, updated_at timestamptz);
      INSERT INTO permissions_state VALUES (true, 1, now());
      CREATE TABLE permissions_catalog(permission_name text PRIMARY KEY, domain text, label text, description text, sort_order integer,
        is_dangerous boolean, is_active boolean, updated_at timestamptz DEFAULT now());
      CREATE TABLE role_permissions(role_id integer, permission_name text, is_enabled boolean, PRIMARY KEY(role_id, permission_name));`);
    const migration = (await readFile(new URL('../../../db/migrations/300_bazis_saw_orders.sql', import.meta.url), 'utf8')).replaceAll('public.', '');
    await q(migration);
    await q((await readFile(new URL('../../../db/migrations/301_bazis_saw_cutting_choices.sql', import.meta.url), 'utf8')).replaceAll('public.', ''));
    await q((await readFile(new URL('../../../db/migrations/302_bazis_saw_order_created_at.sql', import.meta.url), 'utf8')).replaceAll('public.', ''));
    await q((await readFile(new URL('../../../db/migrations/305_bazis_agent_display_name.sql', import.meta.url), 'utf8')).replaceAll('public.', ''));
    await q((await readFile(new URL('../../../db/migrations/306_bazis_saw_order_source_files.sql', import.meta.url), 'utf8')).replaceAll('public.', ''));
    await q((await readFile(new URL('../../../db/migrations/309_bazis_saw_part_labels.sql', import.meta.url), 'utf8')).replaceAll('public.', ''));
    await q((await readFile(new URL('../../../db/migrations/320_bazis_saw_cutting_files_in_force.sql', import.meta.url), 'utf8')).replaceAll('public.', ''));
    await q(`SET search_path="${schema}",public`);

    const database = {
      isConfigured: true,
      query: <T extends QueryResultRow = QueryResultRow>(text: string, params: readonly unknown[] = []) => pool.query<T>(text, [...params]),
      transaction: async <T>(handler: (tx: unknown) => Promise<T>) => {
        const connection = await pool.connect();
        try {
          await connection.query(`SET search_path="${schema}",public`);
          await connection.query('BEGIN');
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
    orders = new PgBazisSawRepository(database);
    agents = new PgBazisAgentsRepository(database);
    ingest = new BazisSawIngestService(orders);
    reads = new PgBazisSawReadRepository(database);
    admin = new PgBazisAgentsAdminRepository(database);
    onec = new PgBazisSawOnecRepository(database);
    matcher = new BazisSawOnecMatchService(database, orders, onec,
      { get: () => ({ matchOwner: 'in_process', matchActorUserId: 9, onecConsumer: false, poolMax: 6 }) } as unknown as BazisSawRuntimeConfigService);
    await q(`INSERT INTO users VALUES (9, 'bazis_saw_matcher', 'Сопоставление с 1С'), (7, 'admin', 'Администратор') ON CONFLICT DO NOTHING`);
  });

  beforeEach(async () => {
    await q(`TRUNCATE onec_documents, onec_customer_orders, clients, orders, bazis_cut_sets, bazis_cut_set_details`);
    await q(`TRUNCATE bazis_saw_audit_links, audit_log, outbox_events, bazis_saw_match_queue, bazis_saw_order_events,
      bazis_saw_source_states, bazis_saw_order_onec_links, bazis_saw_order_revisions, bazis_saw_order_materials,
      bazis_saw_order_cutting_choices,
      bazis_saw_order_sources, bazis_saw_orders, bazis_agent_roots, bazis_agent_registration_codes, bazis_agents CASCADE`);
  });

  afterAll(async () => {
    await q(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    client?.release();
    await pool?.end();
  });

  it('the migration grants the screen rights by role', async () => {
    const rows = (await q<{ role_code: string; n: string }>(
      `SELECT r.role_code, count(*) AS n FROM role_permissions rp JOIN roles r USING (role_id) GROUP BY 1 ORDER BY 1`)).rows;
    expect(rows.map((row) => [row.role_code, Number(row.n)])).toEqual([['admin', 4], ['manager', 2], ['superadmin', 4], ['top_manager', 3]]);
  });

  it('stores the first revision as an order at once, with materials, audit, an event and a match request', async () => {
    const pc = await agent('bazis2');
    const first = await put(pc, '9799-Кашемир', 3, F1);
    // The first revision of a key may carry any number: the agent keeps counting after a move to another ERP.
    expect(first).toMatchObject({ created: true, ack: { status: 'stored', revisionNo: 3, erpOrderNumber: '9799 Кашемир', changesRequireReview: false } });
    const order = (await q(`SELECT number_prefix, number_value, material_count, version, primary_source_id IS NOT NULL AS has_primary FROM bazis_saw_orders`)).rows[0];
    expect(order).toMatchObject({ number_prefix: '', number_value: '9799', material_count: 1, has_primary: true });
    expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_order_materials`)).toBe(1);
    expect((await q(`SELECT event FROM audit_log ORDER BY created_at`)).rows.map((row) => row.event)).toEqual(['bazis_saw.order_created']);
    expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_audit_links WHERE bazis_saw_order_id IS NOT NULL AND agent_id = $1`, [pc.agentId])).toBe(1);
    expect((await q(`SELECT event_type, idempotency_key FROM outbox_events`)).rows).toEqual([
      { event_type: 'bazis_saw.order_created', idempotency_key: `bazis_saw_order:${first.ack.erpOrderId}:created` }]);
    expect((await q(`SELECT kind, key FROM bazis_saw_match_queue`)).rows).toEqual([{ kind: 'order', key: first.ack.erpOrderId }]);
    // The envelope names who caused the event and carries one correlation id through audit and outbox.
    const envelope = (await q<{ payload: Record<string, unknown> }>(`SELECT payload_json AS payload FROM outbox_events LIMIT 1`)).rows[0]!.payload;
    expect(envelope).toMatchObject({ actor: 'agent', actorUserId: null, requestId: expect.any(String) });
    expect(envelope.actorAgentId).toMatch(/^[0-9a-f-]{36}$/);
    expect(envelope.correlationId).toBe(envelope.requestId);
    expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_audit_links WHERE correlation_id IS NULL`)).toBe(0);
  });

  it('answers a repeat with the same receipt and writes nothing; refuses another content and an older number', async () => {
    const pc = await agent('bazis2');
    const first = await put(pc, '1774', 2, F1);
    const again = await put(pc, '1774', 2, F1);
    expect(again).toMatchObject({ created: false, ack: { status: 'duplicate', erpOrderId: first.ack.erpOrderId, storedAtUtc: first.ack.storedAtUtc } });
    expect(await scalar(`SELECT count(*) AS n FROM outbox_events`)).toBe(1);
    expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_order_revisions`)).toBe(1);
    expect(await failure(put(pc, '1774', 2, F2))).toBe('REVISION_HASH_CONFLICT');
    expect(await failure(put(pc, '1774', 1, F1))).toBe('REVISION_STALE');
    // Numbers grow, gaps are allowed.
    expect((await put(pc, '1774', 7, F2)).created).toBe(true);
    expect(await ingest.findRevision(pc, 'main', '1774', 7)).toMatchObject({ revisionNo: 7, erpOrderId: first.ack.erpOrderId });
    expect(await ingest.findRevision(pc, 'main', '1774', 5)).toBeNull();
  });

  it('refuses a damaged body as a checksum mismatch and a foreign document as invalid, storing nothing', async () => {
    const pc = await agent('bazis2');
    const body = gzipSync(Buffer.from('{}'));
    expect(await failure(ingest.storeRevision(pc, { rootId: 'main', orderKey: '1', revisionNo: 1, body, contentSha256: 'f'.repeat(64), revisionHash: 'f'.repeat(64) }))).toBe('CHECKSUM_MISMATCH');
    expect(await failure(ingest.storeRevision(pc, { rootId: 'main', orderKey: '1', revisionNo: 1, body, contentSha256: sha256Hex(body), revisionHash: sha256Hex(Buffer.from('{}')) }))).toBe('ORDER_INVALID');
    expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_orders`)).toBe(0);
  });

  it('a copy in the new workshop is a second source of the same order, not a second order', async () => {
    const intake = await agent('bazis2');
    const workshop = await agent('bazis6-muka4', { newWorkshop: true });
    const original = await put(intake, '9799-Кашемир', 1, F1);
    const copy = await put(workshop, '9799-Кашемир', 1, F1);
    expect(copy.ack.erpOrderId).toBe(original.ack.erpOrderId);
    expect(await liveOrders()).toBe(1);
    expect(await sourcesOf(original.ack.erpOrderId)).toEqual([
      { role: 'intake', basis: 'own', pairing: null, state: null, copy: null, replaced: false },
      { role: 'workshop_copy', basis: 'fingerprint', pairing: 'auto', state: 'confirmed', copy: 'same', replaced: false }]);
    // A revision of the copy changes neither the order fields nor the 1C match queue.
    await q(`DELETE FROM bazis_saw_match_queue`);
    const before = (await q(`SELECT material_count, part_fingerprint FROM bazis_saw_orders`)).rows[0];
    await put(workshop, '9799-Кашемир', 2, F2, { materials: [] });
    expect((await q(`SELECT material_count, part_fingerprint FROM bazis_saw_orders`)).rows[0]).toEqual(before);
    expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_match_queue`)).toBe(0);
    expect((await sourcesOf(original.ack.erpOrderId))[1]).toMatchObject({ copy: 'differs' });
    // The same revision number of the two sources gives two events, a repeat gives none.
    await put(intake, '9799-Кашемир', 2, F1, { salt: 'x' });
    await put(workshop, '9799-Кашемир', 2, F2, { materials: [] });
    expect((await q(`SELECT idempotency_key FROM outbox_events WHERE idempotency_key LIKE '%:rev:2' ORDER BY 1`)).rows).toHaveLength(2);
  });

  it('a copy that arrives before its original still ends as one order, the original owning the order fields', async () => {
    const intake = await agent('bazis2');
    const workshop = await agent('bazis6-muka4', { newWorkshop: true });
    const copy = await put(workshop, '1782', 1, F1);
    const original = await put(intake, '1782', 4, F1);
    expect(original.ack.erpOrderId).toBe(copy.ack.erpOrderId);
    expect(await liveOrders()).toBe(1);
    expect(await sourcesOf(copy.ack.erpOrderId)).toEqual([
      { role: 'workshop_copy', basis: 'own', pairing: 'auto', state: 'confirmed', copy: 'same', replaced: false },
      { role: 'intake', basis: 'fingerprint', pairing: null, state: null, copy: null, replaced: false }]);
    expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_orders o JOIN bazis_saw_order_sources s
      ON s.bazis_saw_order_source_id = o.primary_source_id WHERE s.role = 'intake'`)).toBe(1);
    expect((await q(`SELECT event FROM audit_log WHERE event IN ('bazis_saw.source_attached','bazis_saw.primary_source_changed') ORDER BY event`)).rows)
      .toEqual([{ event: 'bazis_saw.primary_source_changed' }, { event: 'bazis_saw.source_attached' }]);
  });

  it('two managers with the same folder name without an order number stay two orders; the copy goes to the one whose parts match, in any order', async () => {
    for (const sequence of [['a', 'b', 'copy'], ['b', 'copy', 'a'], ['copy', 'b', 'a'], ['copy', 'a', 'b'], ['a', 'copy', 'b'], ['b', 'a', 'copy']]) {
      await q(`TRUNCATE bazis_saw_audit_links, audit_log, outbox_events, bazis_saw_match_queue, bazis_saw_order_onec_links,
        bazis_saw_order_revisions, bazis_saw_order_materials, bazis_saw_order_sources, bazis_saw_orders, bazis_agents CASCADE`);
      const who = { a: await agent('bazis2'), b: await agent('bazis7'), copy: await agent('bazis6-muka4', { newWorkshop: true }) };
      const acks: Record<string, string> = {};
      for (const step of sequence) {
        acks[step] = (await put(who[step as 'a'], 'Кухня-А', 1, step === 'b' ? F2 : F1)).ack.erpOrderId;
      }
      expect(await liveOrders(), sequence.join('→')).toBe(2);
      // Wherever the copy was first put, it ends with the original A and never with B.
      const copyOrder = (await q<{ id: string }>(`SELECT bazis_saw_order_id AS id FROM bazis_saw_order_sources WHERE agent_id = $1`, [who.copy.agentId])).rows[0]!.id;
      const aOrder = (await q<{ id: string }>(`SELECT bazis_saw_order_id AS id FROM bazis_saw_order_sources WHERE agent_id = $1`, [who.a.agentId])).rows[0]!.id;
      expect(copyOrder, sequence.join('→')).toBe(aOrder);
      expect((await ingest.findRevision(who.copy, 'main', 'Кухня-А', 1))!.erpOrderId).toBe(String(aOrder));
    }
  }, 60_000);

  it('a copy whose parts the server never saw at the original stays apart, and joins once the original shows them', async () => {
    const intake = await agent('bazis2');
    const workshop = await agent('bazis6-muka4', { newWorkshop: true });
    const original = await put(intake, 'Кухня-Б', 1, F2);
    const copy = await put(workshop, 'Кухня-Б', 1, F1);
    expect(copy.ack.erpOrderId).not.toBe(original.ack.erpOrderId);
    expect(await liveOrders()).toBe(2);
    // The original is saved back to the set of parts the copy was made from.
    await put(intake, 'Кухня-Б', 2, F1);
    expect(await liveOrders()).toBe(1);
    const merged = (await q(`SELECT merged_into_order_id, primary_source_id FROM bazis_saw_orders WHERE bazis_saw_order_id = $1`, [copy.ack.erpOrderId])).rows[0];
    expect(merged).toEqual({ merged_into_order_id: original.ack.erpOrderId, primary_source_id: null });
    expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_match_queue WHERE key = $1`, [copy.ack.erpOrderId])).toBe(0);
    expect((await ingest.findRevision(workshop, 'main', 'Кухня-Б', 1))!.erpOrderId).toBe(original.ack.erpOrderId);
    expect((await q(`SELECT event FROM audit_log WHERE event IN ('bazis_saw.source_moved','bazis_saw.order_merged') ORDER BY event`)).rows)
      .toEqual([{ event: 'bazis_saw.order_merged' }, { event: 'bazis_saw.source_moved' }]);
  });

  it('an order with a manual 1C decision is never merged away: the original of the same content joins it', async () => {
    const intake = await agent('bazis2');
    const workshop = await agent('bazis6-muka4', { newWorkshop: true });
    const original = await put(intake, 'Кухня-Б', 1, F2);
    const copy = await put(workshop, 'Кухня-Б', 1, F1);
    await q(`INSERT INTO bazis_saw_order_onec_links (bazis_saw_order_id, kind, origin) VALUES ($1, 'not_in_onec', 'manual')`, [copy.ack.erpOrderId]);
    const joined = await put(intake, 'Кухня-Б', 2, F1);
    expect(await liveOrders()).toBe(1);
    // The receipt names the order the folder ended in and never counts it as its own duplicate, now and on a repeat.
    expect(joined.ack).toMatchObject({ erpOrderId: copy.ack.erpOrderId, possibleDuplicates: [] });
    expect((await put(intake, 'Кухня-Б', 2, F1)).ack).toMatchObject({ status: 'duplicate', erpOrderId: copy.ack.erpOrderId, possibleDuplicates: [] });
    expect(await ingest.findRevision(intake, 'main', 'Кухня-Б', 2)).toMatchObject({ erpOrderId: copy.ack.erpOrderId, possibleDuplicates: [] });
    const left = (await q(`SELECT merged_into_order_id FROM bazis_saw_orders WHERE bazis_saw_order_id = $1`, [original.ack.erpOrderId])).rows[0];
    expect(left).toEqual({ merged_into_order_id: copy.ack.erpOrderId });
    // The original now gives the order its fields.
    expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_orders o JOIN bazis_saw_order_sources s
      ON s.bazis_saw_order_source_id = o.primary_source_id WHERE s.agent_id = $1 AND o.bazis_saw_order_id = $2`, [intake.agentId, copy.ack.erpOrderId])).toBe(1);
  });

  it('an order is its content: two intake computers, two copies of replaced workshop computers — one order', async () => {
    const workshopOld = await agent('bazis6-muka4', { newWorkshop: true });
    const workshopNew = await agent('muka4', { newWorkshop: true });
    const a = await agent('bazis2');
    const b = await agent('bazis7');
    const first = await put(workshopOld, '21423-Ясень-темный', 1, F1);
    await put(workshopNew, '21423-Ясень-темный', 1, F1);
    await put(a, '21423-Ясень-темный', 1, F1);
    await put(b, '21423-Ясень-темный', 1, F1);
    expect(await liveOrders()).toBe(1);
    const sources = await sourcesOf(first.ack.erpOrderId);
    expect(sources.map((row) => [row.role, row.state])).toEqual([
      ['workshop_copy', 'confirmed'], ['workshop_copy', 'confirmed'], ['intake', null], ['intake', null]]);
    // The first original owns the order fields; the second one does not take them over.
    expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_orders o JOIN bazis_saw_order_sources s
      ON s.bazis_saw_order_source_id = o.primary_source_id WHERE s.agent_id = $1`, [a.agentId])).toBe(1);
    for (const who of [workshopOld, workshopNew, a, b]) {
      expect((await ingest.findRevision(who, 'main', '21423-Ясень-темный', 1))!.erpOrderId).toBe(first.ack.erpOrderId);
    }
    expect(await scalar(`SELECT count(*) AS n FROM outbox_events WHERE event_type = 'bazis_saw.source_pairing_ambiguous'`)).toBe(0);
  });

  it('the periodic pass brings together orders the earlier rules left apart, once, as a service', async () => {
    const workshopOld = await agent('bazis6-muka4', { newWorkshop: true });
    const workshopNew = await agent('muka4', { newWorkshop: true });
    const intake = await agent('bazis7');
    // Three orders of one content as the earlier rules left them: put with other parts, then made equal.
    const c1 = await put(workshopOld, 'Ясень-темный', 1, F1);
    const c2 = await put(workshopNew, 'Ясень-темный', 1, F2);
    const o = await put(intake, 'Ясень-темный', 1, '3'.repeat(64));
    expect(await liveOrders()).toBe(3);
    await q(`UPDATE bazis_saw_order_revisions SET part_fingerprint = $1`, [F1]);
    await q(`UPDATE bazis_saw_order_sources SET part_fingerprint = $1`, [F1]);
    await q(`UPDATE bazis_saw_orders SET part_fingerprint = $1`, [F1]);
    // An order merged earlier into one of them follows to the one that stays (one step for every reader).
    const older = await put(await agent('old-pc', { newWorkshop: true }), 'Ясень-архив', 1, F2);
    await q(`UPDATE bazis_saw_orders SET merged_into_order_id = $2, merged_at = now() WHERE bazis_saw_order_id = $1`, [older.ack.erpOrderId, c2.ack.erpOrderId]);
    await q(`INSERT INTO bazis_saw_order_onec_links (bazis_saw_order_id, kind, origin, source_id, onec_ref_key) VALUES ($1, 'linked', 'auto', 1, $2)`,
      [c1.ack.erpOrderId, randomUUID()]);

    expect(await ingest.reconcileAllNames()).toBe(2);
    expect(await liveOrders()).toBe(1);
    const merged = (await q<{ id: string; into: string | null }>(
      `SELECT bazis_saw_order_id AS id, merged_into_order_id AS into FROM bazis_saw_orders ORDER BY 1`)).rows;
    expect(merged).toEqual([
      { id: c1.ack.erpOrderId, into: o.ack.erpOrderId }, { id: c2.ack.erpOrderId, into: o.ack.erpOrderId },
      { id: o.ack.erpOrderId, into: null }, { id: older.ack.erpOrderId, into: o.ack.erpOrderId }]);
    expect((await sourcesOf(o.ack.erpOrderId)).map((row) => [row.role, row.basis, row.state, row.copy])).toEqual([
      ['workshop_copy', 'fingerprint', 'confirmed', 'same'], ['workshop_copy', 'fingerprint', 'confirmed', 'same'], ['intake', 'own', null, null]]);
    // The automatic 1C decision of a merged order is closed; the order that stays is matched again.
    expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_order_onec_links WHERE removed_at IS NULL`)).toBe(0);
    expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_match_queue WHERE key = $1`, [o.ack.erpOrderId])).toBe(1);
    const audit = (await q<{ event: string; kind: string; source: string }>(
      `SELECT a.event, l.actor_kind AS kind, a.source FROM audit_log a JOIN bazis_saw_audit_links l USING (audit_id)
        WHERE a.event IN ('bazis_saw.order_merged', 'bazis_saw.source_moved') ORDER BY a.event`)).rows;
    expect(audit).toEqual([
      { event: 'bazis_saw.order_merged', kind: 'service', source: 'bazis_saw_reconcile' },
      { event: 'bazis_saw.order_merged', kind: 'service', source: 'bazis_saw_reconcile' },
      { event: 'bazis_saw.source_moved', kind: 'service', source: 'bazis_saw_reconcile' },
      { event: 'bazis_saw.source_moved', kind: 'service', source: 'bazis_saw_reconcile' }]);
    const envelope = (await q<{ payload: Record<string, unknown> }>(
      `SELECT payload_json AS payload FROM outbox_events WHERE event_type = 'bazis_saw.order_merged' LIMIT 1`)).rows[0]!.payload;
    expect(envelope).toMatchObject({ actor: 'service', actorUserId: null, actorAgentId: null, source: 'bazis_saw_reconcile' });
    // A second pass finds nothing to do and writes nothing.
    const outbox = await scalar(`SELECT count(*) AS n FROM outbox_events`);
    expect(await ingest.reconcileAllNames()).toBe(0);
    expect(await scalar(`SELECT count(*) AS n FROM outbox_events`)).toBe(outbox);
  });

  it('the periodic pass confirms a pairing the earlier rules left «не подтверждено» on an order alone, keeping the time it was seen', async () => {
    const intake = await agent('bazis2');
    const workshop = await agent('muka4', { newWorkshop: true });
    const original = await put(intake, '1795', 1, F1);
    await put(workshop, '1795', 1, F1);
    await q(`UPDATE bazis_saw_order_sources SET pairing_state = 'ambiguous' WHERE role = 'workshop_copy'`);
    await q(`UPDATE bazis_saw_orders SET last_seen_at = '2026-12-01T00:00:00Z'`);
    expect(await ingest.reconcileAllNames()).toBe(0);
    expect((await sourcesOf(original.ack.erpOrderId))[1]).toMatchObject({ pairing: 'auto', state: 'confirmed' });
    expect(await scalar(`SELECT count(*) AS n FROM outbox_events WHERE event_type = 'bazis_saw.source_pairing_confirmed'`)).toBe(1);
    expect(await scalar(`SELECT count(*) AS n FROM audit_log WHERE event = 'bazis_saw.source_pairing_confirmed' AND source = 'bazis_saw_reconcile'`)).toBe(1);
    expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_orders WHERE last_seen_at = '2026-12-01T00:00:00Z'`)).toBe(1);
  });

  it('a merge moves the history of a reinstalled computer too, and says so for every source; the card gives the time of the files', async () => {
    const workshop = await agent('muka4', { newWorkshop: true });
    const intake = await agent('bazis7');
    const copy = await put(workshop, 'Шкаф-В', 1, F1, { header: { sourceFilesModifiedMinUtc: '2026-12-10T06:16:00Z' } });
    const workshop2 = await supersede(workshop);
    await put(workshop2, 'Шкаф-В', 2, F1);
    // The original as the earlier rules could leave it: its own order with other parts, then made equal.
    const original = await put(intake, 'Шкаф-В', 1, F2, { header: { sourceFilesModifiedMinUtc: '2026-12-10T06:10:00Z' } });
    await q(`UPDATE bazis_saw_order_revisions SET part_fingerprint = $1`, [F1]);
    await q(`UPDATE bazis_saw_order_sources SET part_fingerprint = $1`, [F1]);
    expect(await ingest.reconcileAllNames()).toBe(1);
    const kept = original.ack.erpOrderId;
    expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_order_sources WHERE bazis_saw_order_id = $1`, [kept])).toBe(3);
    const moved = (await q<{ replaced: boolean }>(
      `SELECT (a.after_json->>'replaced')::boolean AS replaced FROM audit_log a WHERE a.event = 'bazis_saw.source_moved' ORDER BY 1`)).rows;
    expect(moved.map((row) => row.replaced)).toEqual([false, true]);
    expect((await q<{ ids: number[] }>(`SELECT after_json->'sourceIds' AS ids FROM audit_log WHERE event = 'bazis_saw.order_merged'`)).rows[0]!.ids)
      .toHaveLength(2);
    // The successor of the reinstalled computer still finds its source.
    expect((await ingest.findRevision(workshop2, 'main', 'Шкаф-В', 2))!.erpOrderId).toBe(kept);
    const card = await reads.card(Number(kept), false) as { sources: Array<{ role: string; filesModifiedAt: string | null }> };
    expect(card.sources.map((source) => [source.role, source.filesModifiedAt])).toEqual([
      ['workshop_copy', null], ['intake', '2026-12-10T06:10:00.000Z']]);
    expect(copy.ack.erpOrderId).not.toBe(kept);
  });

  it('a merge names the order each source actually left; a receipt stored before a merge is answered against the order that stays', async () => {
    const workshop = await agent('muka4', { newWorkshop: true });
    const intake = await agent('bazis7');
    const kept = await agent('bazis2');
    // As the earlier rules left it: copy A (its computer reinstalled) merged into original B with its working source only.
    const a = await put(workshop, 'Шкаф-Г', 1, F1);
    const workshop2 = await supersede(workshop);
    await put(workshop2, 'Шкаф-Г', 2, F1);
    const b = await put(intake, 'Шкаф-Г', 1, F2);
    await q(`UPDATE bazis_saw_order_sources SET bazis_saw_order_id = $2 WHERE bazis_saw_order_id = $1 AND replaced_by_source_id IS NULL`,
      [a.ack.erpOrderId, b.ack.erpOrderId]);
    await q(`UPDATE bazis_saw_orders SET merged_into_order_id = $2, merged_at = now(), primary_source_id = NULL WHERE bazis_saw_order_id = $1`,
      [a.ack.erpOrderId, b.ack.erpOrderId]);
    // C: the same content on another intake computer, with a person's 1C decision: it stays, B joins it.
    const c = await put(kept, 'Шкаф-Г-2', 1, F1);
    await q(`UPDATE bazis_saw_orders SET folder_name = 'Шкаф-Г' WHERE bazis_saw_order_id = $1`, [c.ack.erpOrderId]);
    await q(`INSERT INTO bazis_saw_order_onec_links (bazis_saw_order_id, kind, origin) VALUES ($1, 'not_in_onec', 'manual')`, [c.ack.erpOrderId]);
    await q(`UPDATE bazis_saw_order_revisions r SET receipt = receipt || jsonb_build_object('possibleDuplicates', jsonb_build_array($1::text))
              FROM bazis_saw_order_sources s WHERE s.bazis_saw_order_source_id = r.bazis_saw_order_source_id AND s.agent_id = $2`,
      [c.ack.erpOrderId, workshop2.agentId]);
    await q(`UPDATE bazis_saw_order_revisions SET part_fingerprint = $1`, [F1]);
    await q(`UPDATE bazis_saw_order_sources SET part_fingerprint = $1`, [F1]);
    expect(await ingest.reconcileAllNames()).toBe(1);
    const moved = (await q<{ before: string; replaced: boolean; merged: string }>(
      `SELECT before_json->>'orderId' AS before, (after_json->>'replaced')::boolean AS replaced, after_json->>'mergedOrderId' AS merged
         FROM audit_log WHERE event = 'bazis_saw.source_moved' ORDER BY replaced, before`)).rows;
    expect(moved).toEqual([
      { before: b.ack.erpOrderId, replaced: false, merged: b.ack.erpOrderId },
      { before: b.ack.erpOrderId, replaced: false, merged: b.ack.erpOrderId },
      { before: a.ack.erpOrderId, replaced: true, merged: b.ack.erpOrderId }]);
    // The whole history is on C, and the old receipt of the copy no longer names C as a duplicate of itself.
    expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_order_sources WHERE bazis_saw_order_id = $1`, [c.ack.erpOrderId])).toBe(4);
    expect(await ingest.findRevision(workshop2, 'main', 'Шкаф-Г', 2)).toMatchObject({ erpOrderId: c.ack.erpOrderId, possibleDuplicates: [] });
  });

  it('a manual cutting choice of a merged order goes to the order that stays when the periodic pass merges them', async () => {
    await q(`INSERT INTO users VALUES (7, 'admin', 'Администратор') ON CONFLICT (user_id) DO NOTHING`);
    const workshop = await agent('muka4', { newWorkshop: true });
    const intake = await agent('bazis7');
    const two = [
      { materialKey: 'Дуб/old', name: 'Дуб', thickness: 16, sheetsUsed: 1, cuttingVariant: { folder: 'Дуб', modifiedUtc: '2026-11-01T10:00:00Z' } },
      { materialKey: 'Дуб/new', name: 'Дуб', thickness: 16, sheetsUsed: 2, cuttingVariant: { folder: 'Дуб', modifiedUtc: '2026-11-02T10:00:00Z' } },
    ];
    const copy = await put(workshop, 'Шкаф-Д', 1, F1, { materials: two });
    await q(`INSERT INTO bazis_saw_order_cutting_choices (bazis_saw_order_id, cutting_folder, material_key, chosen_by, chosen_at)
              VALUES ($1, 'Дуб', 'Дуб/old', 7, now())`, [copy.ack.erpOrderId]);
    const original = await put(intake, 'Шкаф-Д', 1, F2, { materials: two });
    await q(`UPDATE bazis_saw_order_revisions SET part_fingerprint = $1`, [F1]);
    await q(`UPDATE bazis_saw_order_sources SET part_fingerprint = $1`, [F1]);
    expect(await ingest.reconcileAllNames()).toBe(1);
    expect((await q(`SELECT bazis_saw_order_id AS id, material_key AS key FROM bazis_saw_order_cutting_choices`)).rows)
      .toEqual([{ id: original.ack.erpOrderId, key: 'Дуб/old' }]);
    expect((await q(`SELECT material_key AS key, is_active AS active FROM bazis_saw_order_materials WHERE bazis_saw_order_id = $1 ORDER BY 1`,
      [original.ack.erpOrderId])).rows).toEqual([{ key: 'Дуб/new', active: false }, { key: 'Дуб/old', active: true }]);
    expect((await q<{ carried: unknown[] }>(`SELECT after_json->'cuttingChoicesCarried' AS carried FROM audit_log WHERE event = 'bazis_saw.order_merged'`)).rows[0]!.carried)
      .toEqual([{ folder: 'Дуб', materialKey: 'Дуб/old' }]);
  });

  it('a reinstalled agent continues the same orders as a successor, for the intake and for the workshop computer', async () => {
    const intake = await agent('bazis2');
    const workshop = await agent('bazis6-muka4', { newWorkshop: true });
    const original = await put(intake, '9776-ХДФ', 5, F1);
    await put(workshop, '9776-ХДФ', 2, F1);
    const intake2 = await supersede(intake);
    const workshop2 = await supersede(workshop);
    // After a reinstall with its data kept the agent goes on counting; the first revision of the new key is not 1.
    expect((await put(intake2, '9776-ХДФ', 6, F1)).ack.erpOrderId).toBe(original.ack.erpOrderId);
    expect((await put(workshop2, '9776-ХДФ', 3, F1)).ack.erpOrderId).toBe(original.ack.erpOrderId);
    expect(await liveOrders()).toBe(1);
    expect(await sourcesOf(original.ack.erpOrderId)).toEqual([
      { role: 'intake', basis: 'own', pairing: null, state: null, copy: null, replaced: true },
      { role: 'workshop_copy', basis: 'fingerprint', pairing: 'auto', state: 'confirmed', copy: 'same', replaced: true },
      { role: 'intake', basis: 'successor', pairing: null, state: null, copy: null, replaced: false },
      { role: 'workshop_copy', basis: 'successor', pairing: 'auto', state: 'confirmed', copy: 'same', replaced: false }]);
    expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_orders o JOIN bazis_saw_order_sources s
      ON s.bazis_saw_order_source_id = o.primary_source_id WHERE s.agent_id = $1`, [intake2.agentId])).toBe(1);
  });

  it('two first uploads of one folder name at the same moment make one order', async () => {
    const intake = await agent('bazis2');
    const workshop = await agent('bazis6-muka4', { newWorkshop: true });
    const [original, copy] = await Promise.all([put(intake, '1782', 1, F1), put(workshop, '1782', 1, F1)]);
    expect(await liveOrders()).toBe(1);
    expect((await ingest.findRevision(intake, 'main', '1782', 1))!.erpOrderId)
      .toBe((await ingest.findRevision(workshop, 'main', '1782', 1))!.erpOrderId);
    expect([original.created, copy.created]).toEqual([true, true]);
  });

  describe('a folder name with an order number is the order itself', () => {
    // When the files were changed, in days from now (the dates must stay within the 60-day window of today).
    // One base for the whole group: the same folder on two computers has the same file times to the millisecond.
    const base = Math.floor(Date.now() / 1000) * 1000;
    const at = (days: number) => {
      const time = new Date(base + days * 86_400_000).toISOString();
      return { header: { sourceFilesModifiedMinUtc: time, sourceFilesModifiedMaxUtc: time } };
    };
    const primaryAgent = async (orderId: string) => (await q<{ agent: string }>(
      `SELECT s.agent_id AS agent FROM bazis_saw_orders o JOIN bazis_saw_order_sources s ON s.bazis_saw_order_source_id = o.primary_source_id
        WHERE o.bazis_saw_order_id = $1`, [orderId])).rows[0]!.agent;
    const F3 = '3'.repeat(64);

    it('the production case 21423: the order changed and saved as a new folder elsewhere is the same order, its fresher version shown', async () => {
      const kdt = await agent('bazis7');
      const copy = await agent('muka4', { newWorkshop: true });
      const nanxing = await agent('bazis2');
      const first = await put(kdt, '21423-Ясень-темный', 1, F1, at(-7));
      await put(copy, '21423-Ясень-темный', 1, F1, at(-7));
      const changed = await put(nanxing, '21423-Ясень-темный', 1, F2, at(-2));
      expect(changed.ack.erpOrderId).toBe(first.ack.erpOrderId);
      expect(await liveOrders()).toBe(1);
      const id = first.ack.erpOrderId;
      expect(await primaryAgent(id)).toBe(nanxing.agentId);
      expect((await q(`SELECT part_fingerprint AS fp FROM bazis_saw_orders WHERE bazis_saw_order_id = $1`, [id])).rows[0]).toEqual({ fp: F2 });
      // The folders of the earlier version — the old original and the copy of the workshop — are «состав отличается».
      expect((await sourcesOf(id)).map((row) => [row.role, row.copy])).toEqual([['intake', 'differs'], ['workshop_copy', 'differs'], ['intake', null]]);
      const audit = (await q<{ event: string; basis: string | null; reason: string | null }>(
        `SELECT event, after_json->>'basis' AS basis, after_json->>'reason' AS reason FROM audit_log
          WHERE event IN ('bazis_saw.source_attached', 'bazis_saw.primary_source_changed') ORDER BY created_at`)).rows;
      expect(audit).toEqual([
        { event: 'bazis_saw.source_attached', basis: 'fingerprint', reason: null },
        { event: 'bazis_saw.primary_source_changed', basis: null, reason: 'fresher_version' },
        { event: 'bazis_saw.source_attached', basis: 'name', reason: null }]);
      expect(await scalar(`SELECT count(*) AS n FROM outbox_events WHERE event_type = 'bazis_saw.primary_source_changed'`)).toBe(1);
      expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_match_queue WHERE key = $1`, [id])).toBe(1);

      // The old folder sent again, unchanged, never takes the order back; a newer change of it does.
      await put(kdt, '21423-Ясень-темный', 2, F1, { ...at(-7), salt: 'again' });
      expect(await primaryAgent(id)).toBe(nanxing.agentId);
      await put(kdt, '21423-Ясень-темный', 3, F3, at(-1));
      expect(await primaryAgent(id)).toBe(kdt.agentId);
      expect((await q(`SELECT part_fingerprint AS fp FROM bazis_saw_orders WHERE bazis_saw_order_id = $1`, [id])).rows[0]).toEqual({ fp: F3 });
      // The copy still holds an earlier version: «состав отличается» until it is copied again.
      expect((await sourcesOf(id)).map((row) => row.copy)).toEqual([null, 'differs', 'differs']);
    });

    it('a computer sending the same version again keeps the order where it is; with no file times the later arrival is fresher', async () => {
      const a = await agent('bazis7');
      const b = await agent('bazis2');
      const first = await put(a, '9775-Белый', 1, F1, at(-20));
      await put(b, '9775-Белый', 1, F1, at(-20));
      expect(await primaryAgent(first.ack.erpOrderId)).toBe(a.agentId);
      expect(await scalar(`SELECT count(*) AS n FROM audit_log WHERE event = 'bazis_saw.primary_source_changed'`)).toBe(0);
      const c = await agent('bazis8');
      await put(c, '9775-Белый', 1, F2);
      expect(await liveOrders()).toBe(1);
      expect(await primaryAgent(first.ack.erpOrderId)).toBe(c.agentId);
    });

    it('the periodic pass brings together the orders of one numbered name the earlier rules left apart, the freshest version shown', async () => {
      const a = await agent('bazis7');
      const b = await agent('bazis2');
      const copy = await agent('muka4', { newWorkshop: true });
      const older = await put(a, '21339-Кашемир', 1, F1, at(-20));
      await put(copy, '21339-Кашемир', 1, F1, at(-20));
      const other = await put(b, '21339-Кашемир-x', 1, F2, at(-19));
      await q(`UPDATE bazis_saw_orders SET folder_name = '21339-Кашемир' WHERE bazis_saw_order_id = $1`, [other.ack.erpOrderId]);
      expect(await liveOrders()).toBe(2);
      expect(await ingest.reconcileAllNames()).toBe(1);
      expect(await liveOrders()).toBe(1);
      const kept = older.ack.erpOrderId;
      expect(await primaryAgent(kept)).toBe(b.agentId);
      expect((await q<{ basis: string }>(`SELECT after_json->>'basis' AS basis FROM audit_log WHERE event = 'bazis_saw.order_merged'`)).rows)
        .toEqual([{ basis: 'name' }]);
      expect(await scalar(`SELECT count(*) AS n FROM audit_log WHERE event = 'bazis_saw.primary_source_changed' AND after_json->>'reason' = 'moved'`)).toBe(1);
      expect(await ingest.reconcileAllNames()).toBe(0);
    });

    it('a manual cutting choice survives an upload of a version that does not become the main one', async () => {
      await q(`INSERT INTO users VALUES (7, 'admin', 'Администратор') ON CONFLICT (user_id) DO NOTHING`);
      const a = await agent('bazis7');
      const b = await agent('bazis2');
      const two = [
        { materialKey: 'Дуб/old', name: 'Дуб', thickness: 16, sheetsUsed: 1, cuttingVariant: { folder: 'Дуб', modifiedUtc: '2026-11-01T10:00:00Z' } },
        { materialKey: 'Дуб/new', name: 'Дуб', thickness: 16, sheetsUsed: 2, cuttingVariant: { folder: 'Дуб', modifiedUtc: '2026-11-02T10:00:00Z' } },
      ];
      const first = await put(a, '1810-Дуб', 1, F1, { ...at(-3), materials: two });
      await put(b, '1810-Дуб', 1, F1, { ...at(-5), materials: two });
      const id = first.ack.erpOrderId;
      expect(await primaryAgent(id)).toBe(a.agentId);
      await q(`INSERT INTO bazis_saw_order_cutting_choices (bazis_saw_order_id, cutting_folder, material_key, chosen_by, chosen_at)
                VALUES ($1, 'Дуб', 'Дуб/old', 7, now())`, [id]);
      // A saves another version whose files are older than those of B: B becomes the main one; A's document is never
      // applied, so the choice it lacks is not dropped on the way.
      await put(a, '1810-Дуб', 2, F2, { ...at(-6), materials: [two[1]] });
      expect(await primaryAgent(id)).toBe(b.agentId);
      expect((await q(`SELECT material_key AS key FROM bazis_saw_order_cutting_choices WHERE bazis_saw_order_id = $1`, [id])).rows)
        .toEqual([{ key: 'Дуб/old' }]);
      expect(await scalar(`SELECT count(*) AS n FROM audit_log WHERE event = 'bazis_saw.primary_source_changed'`)).toBe(1);
    });

    it('the periodic pass sets right an order the earlier rules settled: its originals went apart, the older one is still the main one', async () => {
      const a = await agent('bazis7');
      const b = await agent('bazis2');
      const copy = await agent('muka4', { newWorkshop: true });
      const first = await put(a, '9720-Белый', 1, F1, at(-6));
      await put(b, '9720-Белый', 1, F1, at(-6));
      await put(copy, '9720-Белый', 1, F1, at(-6));
      // As 0.5.89 left it: B changed (fresher, other parts) while A stayed the main one; the copy «same» by history.
      await q(`UPDATE bazis_saw_order_sources SET part_fingerprint = $2 WHERE agent_id = $1`, [b.agentId, F2]);
      await q(`UPDATE bazis_saw_order_revisions r SET part_fingerprint = $2, body_gzip = $3 FROM bazis_saw_order_sources s
                WHERE s.bazis_saw_order_source_id = r.bazis_saw_order_source_id AND s.agent_id = $1`,
        [b.agentId, F2, gzipSync(Buffer.from(JSON.stringify({ schema: 'bazis-order/v1', orderKey: '9720-Белый',
          header: { partFingerprint: F2, ...at(-1).header }, materials: [], totals: { materialCount: 0 } })))]);
      expect(await ingest.reconcileAllNames()).toBe(0);
      const id = first.ack.erpOrderId;
      expect(await primaryAgent(id)).toBe(b.agentId);
      expect((await sourcesOf(id)).map((row) => row.copy)).toEqual(['differs', null, 'differs']);
      expect(await scalar(`SELECT count(*) AS n FROM audit_log WHERE event = 'bazis_saw.primary_source_changed' AND after_json->>'reason' = 'recheck'`)).toBe(1);
      // A later recheck that only changes copy states still moves the order version on, once.
      await q(`UPDATE bazis_saw_order_sources SET copy_state = 'same' WHERE agent_id = $1`, [copy.agentId]);
      const version = await scalar(`SELECT version AS n FROM bazis_saw_orders WHERE bazis_saw_order_id = $1`, [id]);
      expect(await ingest.reconcileAllNames()).toBe(0);
      expect(await scalar(`SELECT version AS n FROM bazis_saw_orders WHERE bazis_saw_order_id = $1`, [id])).toBe(version + 1);
      expect(await scalar(`SELECT count(*) AS n FROM audit_log WHERE event = 'bazis_saw.copy_states_changed'`)).toBe(1);
      // Nothing left to set right: a second pass writes nothing.
      const outbox = await scalar(`SELECT count(*) AS n FROM outbox_events`);
      expect(await ingest.reconcileAllNames()).toBe(0);
      expect(await scalar(`SELECT count(*) AS n FROM outbox_events`)).toBe(outbox);
    });

    it('a reinstalled computer whose version is not the freshest: one transition from the source that was the main one', async () => {
      const a = await agent('bazis7');
      const b = await agent('bazis2');
      const first = await put(a, '1811-Дуб', 1, F1, at(-5));
      await put(b, '1811-Дуб', 1, F1, at(-5));
      const id = first.ack.erpOrderId;
      const aSource = (await q<{ id: string }>(`SELECT bazis_saw_order_source_id AS id FROM bazis_saw_order_sources WHERE agent_id = $1`, [a.agentId])).rows[0]!.id;
      const bSource = (await q<{ id: string }>(`SELECT bazis_saw_order_source_id AS id FROM bazis_saw_order_sources WHERE agent_id = $1`, [b.agentId])).rows[0]!.id;
      const a2 = await supersede(a);
      await put(a2, '1811-Дуб', 2, F2, at(-6));
      expect(await primaryAgent(id)).toBe(b.agentId);
      const changes = (await q<{ before: string; after: string }>(
        `SELECT before_json->>'primarySourceId' AS before, after_json->>'primarySourceId' AS after FROM audit_log
          WHERE event = 'bazis_saw.primary_source_changed'`)).rows;
      expect(changes).toEqual([{ before: aSource, after: bSource }]);
      expect((await q<{ payload: Record<string, unknown> }>(
        `SELECT payload_json AS payload FROM outbox_events WHERE event_type = 'bazis_saw.primary_source_changed'`)).rows[0]!.payload)
        .toMatchObject({ previousSourceId: Number(aSource), sourceId: Number(bSource) });
      // The same upload again changes nothing.
      expect((await put(a2, '1811-Дуб', 2, F2, at(-6))).ack.status).toBe('duplicate');
      expect(await scalar(`SELECT count(*) AS n FROM audit_log WHERE event = 'bazis_saw.primary_source_changed'`)).toBe(1);
    });

    it('the same parts with files changed later on another computer (drilling, materials) become the main version', async () => {
      const a = await agent('bazis7');
      const b = await agent('bazis2');
      const first = await put(a, '1812-Дуб', 1, F1, at(-5));
      await put(b, '1812-Дуб', 1, F1, { ...at(-2), materials: [] });
      expect(await primaryAgent(first.ack.erpOrderId)).toBe(b.agentId);
      expect((await q(`SELECT material_count FROM bazis_saw_orders WHERE bazis_saw_order_id = $1`, [first.ack.erpOrderId])).rows[0])
        .toEqual({ material_count: 0 });
    });

    it('the first pass after a start re-elects orders an earlier backend settled with several originals of the same parts', async () => {
      await ingest.reconcileAllNames(); // the shared service has had its first pass
      const a = await agent('bazis7');
      const b = await agent('bazis2');
      const first = await put(a, '1813-Дуб', 1, F1, at(-6));
      await put(b, '1813-Дуб', 1, F1, at(-6));
      const id = first.ack.erpOrderId;
      // As an earlier backend left it: B's files were changed later (drilling), A stayed the main one.
      await q(`UPDATE bazis_saw_order_revisions r SET body_gzip = $2 FROM bazis_saw_order_sources s
                WHERE s.bazis_saw_order_source_id = r.bazis_saw_order_source_id AND s.agent_id = $1`,
        [b.agentId, gzipSync(Buffer.from(JSON.stringify({ schema: 'bazis-order/v1', orderKey: '1813-Дуб',
          header: { partFingerprint: F1, ...at(-1).header }, materials: [], totals: { materialCount: 0 } })))]);
      expect(await primaryAgent(id)).toBe(a.agentId);
      // A pass that is not the first one after a start does not look at it; the first one does, once.
      expect(await ingest.reconcileAllNames()).toBe(0);
      expect(await primaryAgent(id)).toBe(a.agentId);
      // An order of copies only, settled the same way: the older copy is the main one.
      const c1 = await agent('muka4', { newWorkshop: true });
      const c2 = await agent('muka5', { newWorkshop: true });
      const copies = await put(c1, '1814-Дуб', 1, F1, at(-6));
      await put(c2, '1814-Дуб', 1, F1, at(-6));
      await q(`UPDATE bazis_saw_order_revisions r SET body_gzip = $2 FROM bazis_saw_order_sources s
                WHERE s.bazis_saw_order_source_id = r.bazis_saw_order_source_id AND s.agent_id = $1`,
        [c2.agentId, gzipSync(Buffer.from(JSON.stringify({ schema: 'bazis-order/v1', orderKey: '1814-Дуб',
          header: { partFingerprint: F1, ...at(-1).header }, materials: [], totals: { materialCount: 0 } })))]);
      // The first pass after a start fails on a folder name: it is repeated whole by the next pass.
      const restarted = new BazisSawIngestService(orders);
      const transaction = orders.transaction.bind(orders);
      let calls = 0;
      orders.transaction = ((handler: Parameters<typeof transaction>[0]) => {
        calls += 1;
        return calls === 1 ? Promise.reject(new Error('lock timeout')) : transaction(handler);
      }) as typeof orders.transaction;
      try {
        await restarted.reconcileAllNames();
      } finally {
        orders.transaction = transaction;
      }
      expect(await restarted.reconcileAllNames()).toBe(0);
      expect(await primaryAgent(id)).toBe(b.agentId);
      expect(await primaryAgent(copies.ack.erpOrderId)).toBe(c2.agentId);
      expect(await scalar(`SELECT count(*) AS n FROM outbox_events WHERE event_type = 'bazis_saw.primary_source_changed'`)).toBe(2);
      const outbox = await scalar(`SELECT count(*) AS n FROM outbox_events`);
      expect(await new BazisSawIngestService(orders).reconcileAllNames()).toBe(0);
      expect(await scalar(`SELECT count(*) AS n FROM outbox_events`)).toBe(outbox);
    });

    it('a manual cutting choice survives a version applied on the way to a merge (a name without a number)', async () => {
      await q(`INSERT INTO users VALUES (7, 'admin', 'Администратор') ON CONFLICT (user_id) DO NOTHING`);
      const a1 = await agent('bazis7');
      const a2 = await agent('bazis2');
      const b = await agent('bazis8');
      const two = [
        { materialKey: 'Дуб/old', name: 'Дуб', thickness: 16, sheetsUsed: 1, cuttingVariant: { folder: 'Дуб', modifiedUtc: '2026-11-01T10:00:00Z' } },
        { materialKey: 'Дуб/new', name: 'Дуб', thickness: 16, sheetsUsed: 2, cuttingVariant: { folder: 'Дуб', modifiedUtc: '2026-11-02T10:00:00Z' } },
      ];
      const order = await put(a1, 'Кухня-Ж', 1, F1, { ...at(-8), materials: two });
      await put(a2, 'Кухня-Ж', 1, F1, { ...at(-9), materials: two });
      const id = order.ack.erpOrderId;
      await q(`INSERT INTO bazis_saw_order_cutting_choices (bazis_saw_order_id, cutting_folder, material_key, chosen_by, chosen_at)
                VALUES ($1, 'Дуб', 'Дуб/old', 7, now())`, [id]);
      await put(b, 'Кухня-Ж', 1, F2, { ...at(-3), materials: two });
      expect(await liveOrders()).toBe(2);
      // The second computer of A saves the parts of B with only the new cutting: its version wins inside A, then A and
      // B become one order and B, the freshest, gives the fields — with the cutting the person chose.
      await put(a2, 'Кухня-Ж', 2, F2, { ...at(-6), materials: [two[1]] });
      expect(await liveOrders()).toBe(1);
      expect(await primaryAgent(id)).toBe(b.agentId);
      expect((await q(`SELECT material_key AS key FROM bazis_saw_order_cutting_choices WHERE bazis_saw_order_id = $1`, [id])).rows)
        .toEqual([{ key: 'Дуб/old' }]);
      expect((await q(`SELECT material_key AS key, is_active AS active FROM bazis_saw_order_materials WHERE bazis_saw_order_id = $1 ORDER BY 1`, [id])).rows)
        .toEqual([{ key: 'Дуб/new', active: false }, { key: 'Дуб/old', active: true }]);
      expect(await scalar(`SELECT count(*) AS n FROM audit_log WHERE event = 'bazis_saw.cutting_choice_kept'`)).toBe(1);
    });

    it('on a merge the choice of the order that stays wins over the choice of the merged one; a choice that no longer applies is not kept', async () => {
      await q(`INSERT INTO users VALUES (7, 'admin', 'Администратор'), (8, 'master', 'Мастер') ON CONFLICT (user_id) DO NOTHING`);
      const a1 = await agent('bazis7');
      const a2 = await agent('bazis2');
      const b = await agent('bazis8');
      const two = [
        { materialKey: 'Дуб/old', name: 'Дуб', thickness: 16, sheetsUsed: 1, cuttingVariant: { folder: 'Дуб', modifiedUtc: '2026-11-01T10:00:00Z' } },
        { materialKey: 'Дуб/new', name: 'Дуб', thickness: 16, sheetsUsed: 2, cuttingVariant: { folder: 'Дуб', modifiedUtc: '2026-11-02T10:00:00Z' } },
      ];
      const order = await put(a1, 'Кухня-З', 1, F1, { ...at(-8), materials: two });
      await put(a2, 'Кухня-З', 1, F1, { ...at(-9), materials: two });
      const id = order.ack.erpOrderId;
      const other = await put(b, 'Кухня-З', 1, F2, { ...at(-3), materials: two });
      await q(`INSERT INTO bazis_saw_order_cutting_choices (bazis_saw_order_id, cutting_folder, material_key, chosen_by, chosen_at)
                VALUES ($1, 'Дуб', 'Дуб/old', 7, now()), ($2, 'Дуб', 'Дуб/new', 8, now())`, [id, other.ack.erpOrderId]);
      await put(a2, 'Кухня-З', 2, F2, { ...at(-6), materials: [two[1]] });
      expect(await liveOrders()).toBe(1);
      expect((await q(`SELECT material_key AS key, chosen_by AS who FROM bazis_saw_order_cutting_choices WHERE bazis_saw_order_id = $1`, [id])).rows)
        .toEqual([{ key: 'Дуб/old', who: '7' }]);
      expect((await q(`SELECT material_key AS key FROM bazis_saw_order_materials WHERE bazis_saw_order_id = $1 AND is_active`, [id])).rows)
        .toEqual([{ key: 'Дуб/old' }]);
      expect((await q<{ before: string | null }>(`SELECT before_json->>'materialKey' AS before FROM audit_log WHERE event = 'bazis_saw.cutting_choice_kept'`)).rows)
        .toEqual([{ before: 'Дуб/new' }]);
      // The freshest version keeps one cutting of the folder only: no choice is left to keep, and nothing is recorded.
      await q(`DELETE FROM audit_log WHERE event = 'bazis_saw.cutting_choice_kept'`);
      await put(b, 'Кухня-З', 2, F2, { ...at(-1), materials: [two[0]] });
      expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_order_cutting_choices WHERE bazis_saw_order_id = $1`, [id])).toBe(0);
      expect(await scalar(`SELECT count(*) AS n FROM audit_log WHERE event = 'bazis_saw.cutting_choice_kept'`)).toBe(0);
    });

    it('stays apart: a name without a number, dates more than 60 days apart, two manual 1C decisions', async () => {
      const a = await agent('bazis7');
      const b = await agent('bazis2');
      await put(a, 'Новый-раскрой', 1, F1);
      await put(b, 'Новый-раскрой', 1, F2);
      expect(await liveOrders()).toBe(2);
      const old = await put(a, '1742', 1, F1);
      await q(`UPDATE bazis_saw_orders SET order_date = order_date - 61 WHERE bazis_saw_order_id = $1`, [old.ack.erpOrderId]);
      await put(b, '1742', 1, F2);
      expect(await liveOrders()).toBe(4);
      const m1 = await put(a, '188-МДФ', 1, F1);
      const m2 = await put(b, '188-МДФ-x', 1, F2);
      await q(`UPDATE bazis_saw_orders SET folder_name = '188-МДФ' WHERE bazis_saw_order_id = $1`, [m2.ack.erpOrderId]);
      for (const order of [m1, m2]) {
        await q(`INSERT INTO bazis_saw_order_onec_links (bazis_saw_order_id, kind, origin) VALUES ($1, 'not_in_onec', 'manual')`, [order.ack.erpOrderId]);
      }
      expect(await ingest.reconcileAllNames()).toBe(0);
      expect(await liveOrders()).toBe(6);
    });
  });

  describe('registration and agent events', () => {
    const issue = async (code: string) => {
      await q(`INSERT INTO users VALUES (7, 'admin') ON CONFLICT DO NOTHING`);
      await q(`INSERT INTO bazis_agent_registration_codes (code_sha256, created_by, expires_at) VALUES ($1, 7, now() + interval '1 day')`, [sha256(code)]);
    };
    const register = (code: string, machineName: string) =>
      agents.transaction((tx) => agents.register(tx, { code, machineName, agentVersion: '1.0.0' }));

    it('spends a code once; registering the same computer again supersedes its agent and frees its catalogs', async () => {
      await issue('code-one-12345');
      const first = (await register('code-one-12345', 'BAZIS2'))!;
      expect(await register('code-one-12345', 'BAZIS2')).toBeNull();
      expect(await agents.findBySecret(first.secret)).toMatchObject({ agentId: first.agent.agentId, revokedAt: null });
      expect(await agents.transaction((tx) => agents.bindRoots(tx, first.agent.agentId, [{ rootId: 'main', displayPath: 'D:\\Заказы', machineName: 'BAZIS2' }]))).toEqual([]);
      await q(`UPDATE bazis_agents SET is_new_workshop = true WHERE agent_id = $1`, [first.agent.agentId]);

      await issue('code-two-12345');
      const second = (await register('code-two-12345', 'bazis2'))!;
      expect(second.supersededAgentIds).toEqual([first.agent.agentId]);
      expect(second.agent.isNewWorkshop).toBe(true);
      expect((await agents.findBySecret(first.secret))!.revokedAt).not.toBeNull();
      // The catalog of the superseded agent is free: the new agent of the same computer is not refused its folder.
      expect(await agents.transaction((tx) => agents.bindRoots(tx, second.agent.agentId, [{ rootId: 'main', displayPath: 'd:\\заказы\\', machineName: 'bazis2' }]))).toEqual([]);
      expect(await agents.hasRoot(pool, second.agent.agentId, 'main')).toBe(true);
    });

    it('binds a network catalog to one agent whatever the computer, a local one per computer', async () => {
      const one = await agent('bazis2'); const two = await agent('bazis7');
      const bind = (who: BazisAgentContext, displayPath: string) =>
        agents.transaction((tx) => agents.bindRoots(tx, who.agentId, [{ rootId: 'main', displayPath, machineName: who.machineName }]));
      expect(await bind(one, 'D:\\Orders')).toEqual([]);
      expect(await bind(two, 'D:\\Orders')).toEqual([]);
      const three = await agent('comp1'); const four = await agent('comp9');
      expect(await bind(three, '\\\\srv\\share\\Orders')).toEqual([]);
      expect(await bind(four, '\\\\SRV\\share\\orders\\')).toEqual(['main']);
    });

    const event = (who: BazisAgentContext, orderKey: string, type: 'source_removed' | 'source_restored', occurredAt: string, idempotencyKey = randomUUID()) =>
      agents.transaction((tx) => agents.recordEvent(tx, {
        agentId: who.agentId, rootId: 'main', orderKey, idempotencyKey, eventId: idempotencyKey, type,
        occurredAt: new Date(occurredAt), errorCode: null, payloadSha256: `${type}:${occurredAt}`, requestId: randomUUID(),
      }));
    const state = async (who: BazisAgentContext, orderKey: string) =>
      (await q<{ state: string }>(`SELECT state FROM bazis_saw_source_states WHERE agent_id = $1 AND order_key = $2`, [who.agentId, orderKey])).rows[0]?.state;

    it('keeps the folder state by key before the order exists, and a repeat with a new request id changes nothing', async () => {
      const pc = await agent('bazis2');
      const key = randomUUID();
      expect(await event(pc, '1739', 'source_removed', '2026-11-25T10:00:00Z', key)).toMatchObject({ outcome: 'recorded', applied: true, sourceOrderId: null });
      expect(await event(pc, '1739', 'source_removed', '2026-11-25T10:00:00Z', key)).toEqual({ outcome: 'repeat' });
      expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_order_events`)).toBe(1);
      // The first revision arrives later: the mark is already there for it.
      await put(pc, '1739', 1, F1);
      expect(await state(pc, '1739')).toBe('removed');
      // The same key with another content is a conflict.
      expect(await agents.transaction((tx) => agents.recordEvent(tx, {
        agentId: pc.agentId, rootId: 'main', orderKey: '1739', idempotencyKey: key, eventId: key, type: 'source_restored',
        occurredAt: new Date('2026-11-26T10:00:00Z'), errorCode: null, payloadSha256: 'other', requestId: 'r',
      }))).toEqual({ outcome: 'conflict' });
    });

    it('a late older event is kept but does not roll the folder state back', async () => {
      const pc = await agent('bazis2');
      await put(pc, '1740', 1, F1);
      expect(await event(pc, '1740', 'source_restored', '2026-11-25T12:00:00Z')).toMatchObject({ applied: true });
      expect(await event(pc, '1740', 'source_removed', '2026-11-25T11:00:00Z')).toMatchObject({ outcome: 'recorded', applied: false });
      expect(await state(pc, '1740')).toBe('present');
      expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_order_events WHERE NOT applied`)).toBe(1);
    });
  });

  describe('the screen and the administration of agents', () => {
    const listAll = (financials: boolean) => reads.list(
      { q: null, page: 1, pageSize: 50, onec: null, workshopCopy: false, dateFrom: null, dateTo: null }, financials);

    it('keeps the creation time of an order and lists the newest first, whatever the order of arrival', async () => {
      const pc = await agent('bazis2');
      await put(pc, '2001', 1, F1, { header: { sourceFilesModifiedMinUtc: '2026-11-18T09:12:40+00:00' } });
      await put(pc, '2002', 1, F2, { header: { sourceFilesModifiedMinUtc: '2026-11-18T15:00:00+00:00' } });
      await put(pc, '2003', 1, '3'.repeat(64), { header: { sourceFilesModifiedMinUtc: '2026-11-17T23:59:00+00:00' } });
      // A row an older backend wrote has no time: its date stands in, so it sorts as the start of that day.
      await put(pc, '2004', 1, '4'.repeat(64), { header: { sourceFilesModifiedMinUtc: '2026-11-18T12:00:00+00:00' } });
      await q(`UPDATE bazis_saw_orders SET order_created_at = NULL WHERE folder_name = '2004'`);
      const items = (await listAll(false)).items as { folderName: string; orderCreatedAt: Date | null }[];
      expect(items.map((item) => item.folderName)).toEqual(['2002', '2001', '2004', '2003']);
      expect(new Date(items[1]!.orderCreatedAt!).toISOString()).toBe('2026-11-18T09:12:40.000Z');
      expect(items[2]!.orderCreatedAt).toBeNull();
      // A later revision without file times keeps the time; one with them moves it.
      await put(pc, '2001', 2, F1, { salt: 'a' });
      expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_orders WHERE folder_name = '2001' AND order_created_at = '2026-11-18T09:12:40Z'`)).toBe(1);
      await put(pc, '2001', 3, F1, { header: { sourceFilesModifiedMinUtc: '2026-11-18T08:00:00+00:00' } });
      expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_orders WHERE folder_name = '2001' AND order_created_at = '2026-11-18T08:00:00Z'`)).toBe(1);
      // The audit of the revision shows the time before and after.
      const moved = (await q<{ before: { orderCreatedAt: string }; after: { orderCreatedAt: string } }>(
        `SELECT before_json AS before, after_json AS after FROM audit_log WHERE after_json->>'orderCreatedAt' = '2026-11-18T08:00:00Z'`)).rows;
      expect(moved).toHaveLength(1);
      expect(moved[0]!.before.orderCreatedAt).toBe('2026-11-18T09:12:40Z');
      // The date filter counts the reader's days: 23:59 UTC of the 17th is the 18th at UTC+5 and the 17th in UTC.
      const days = async (day: string, tzOffsetMinutes?: number) => ((await reads.list(
        { q: null, page: 1, pageSize: 50, onec: null, workshopCopy: false, dateFrom: day, dateTo: day, tzOffsetMinutes }, false))
        .items as { folderName: string }[]).map((item) => item.folderName).sort();
      expect(await days('2026-11-17')).toEqual(['2003']);
      expect(await days('2026-11-17', 300)).toEqual([]);
      // «2004» has no time: it is found by its date in any zone.
      expect(await days('2026-11-18', 300)).toEqual(['2001', '2002', '2003', '2004']);
      expect(await days('2026-11-18')).toEqual(['2001', '2002', '2004']);
      // No file times at all: the moment of the first receipt.
      await put(pc, '2005', 1, '5'.repeat(64));
      expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_orders WHERE folder_name = '2005' AND order_created_at > now() - interval '1 minute'`)).toBe(1);
    });

    it('lists an order once with both its sources; the sum of the 1C order only with the financial right', async () => {
      const intake = await agent('bazis2');
      const workshop = await agent('bazis6-muka4', { newWorkshop: true });
      const stored = await put(intake, 'М Рас-9799', 1, F1);
      await put(workshop, 'М Рас-9799', 1, F1);
      await put(intake, '1771', 1, F2);
      const ref = randomUUID();
      await q(`INSERT INTO onec_documents VALUES (1, 'customer_order', $1, 'М Рас-00009799', '2026-11-20', true, false, 'ТОО Тест', 125000, 'KZT')`, [ref]);
      await q(`INSERT INTO bazis_saw_order_onec_links (bazis_saw_order_id, kind, origin, source_id, onec_ref_key) VALUES ($1, 'linked', 'auto', 1, $2)`,
        [stored.ack.erpOrderId, ref]);

      const page = await listAll(true);
      expect(page.total).toBe(2);
      const row = page.items.find((item) => item.orderId === Number(stored.ack.erpOrderId))!;
      expect((row.sources as { role: string; primary: boolean; machineName: string }[]).map((source) => [source.role, source.primary, source.machineName]))
        .toEqual([['intake', true, 'bazis2'], ['workshop_copy', false, 'bazis6-muka4']]);
      expect(row.onec).toMatchObject({ kind: 'linked', number: 'М Рас-00009799', counterpartyName: 'ТОО Тест', amount: 125000 });

      const withoutSums = (await listAll(false)).items.find((item) => item.orderId === row.orderId)!;
      expect(withoutSums.onec).toMatchObject({ number: 'М Рас-00009799' });
      expect(withoutSums.onec).not.toHaveProperty('amount');
      expect(JSON.stringify(await reads.card(Number(row.orderId), false))).not.toContain('125000');

      const filter = { q: null, page: 1, pageSize: 50, onec: null, workshopCopy: false, dateFrom: null, dateTo: null };
      expect((await reads.list({ ...filter, workshopCopy: true }, false)).total).toBe(1);
      expect((await reads.list({ ...filter, onec: 'unlinked' }, false)).items.map((item) => item.folderName)).toEqual(['1771']);
      expect((await reads.list({ ...filter, q: 'рас-97' }, false)).total).toBe(1);
      expect((await reads.list({ ...filter, q: '100%' }, false)).total).toBe(0);
    });

    it('a folder «БР-N» carries the «Базис-раскрой» set of the same name; the 1C counterparty brings its ERP client', async () => {
      const pc = await agent('bazis2');
      const mdf = await put(pc, 'БР-128-МДФ', 1, F1);
      const other = await put(pc, 'БР-129-МДФ', 1, F2);
      const plain = await put(pc, '128', 1, '3'.repeat(64));
      const counterparty = randomUUID();
      await q(`INSERT INTO clients VALUES (7, 'Иванов', NULL), (9, 'Петров', $1), (11, 'Сидоров', NULL)`, [counterparty]);
      await q(`INSERT INTO orders VALUES (1, '2744', 7, NULL, 50, NULL), (2, '2747', 9, NULL, 60, 61), (3, '2749', 11, now(), 50, NULL)`);
      await q(`INSERT INTO bazis_cut_sets VALUES (128, ' бр-128 '), (500, 'БР-1280')`);
      await q(`INSERT INTO bazis_cut_set_details VALUES (128, 2), (128, 1), (128, 1), (128, 3), (128, NULL)`);
      const ref = randomUUID();
      await q(`INSERT INTO onec_documents (source_id, doc_kind, onec_ref_key, number, doc_date, posted, deleted_in_onec, counterparty_name, counterparty_ref_key)
               VALUES (1, 'customer_order', $1, 'Рас-128', '2026-11-20', true, false, 'ТОО Тест', $2)`, [ref, counterparty]);
      await q(`INSERT INTO bazis_saw_order_onec_links (bazis_saw_order_id, kind, origin, source_id, onec_ref_key) VALUES ($1, 'linked', 'manual', 1, $2)`,
        [mdf.ack.erpOrderId, ref]);
      const filter = { q: null, page: 1, pageSize: 50, onec: null, workshopCopy: false, dateFrom: null, dateTo: null };
      const all = { financials: false, clients: true, cutSets: true, orderVisibility: () => 'TRUE' };
      const find = async (scope: BazisSawReadScope, orderId: unknown) =>
        (await reads.list(filter, scope)).items.find((item) => item.orderId === Number(orderId))!;

      const row = await find(all, mdf.ack.erpOrderId);
      // The trashed ERP order 3 and the detail without an order are left out; an order is listed once.
      expect(row.cutSet).toEqual({ cutSetId: 128, name: ' бр-128 ', orders: [
        { orderId: 1, name: '2744', clientId: 7, clientName: 'Иванов' }, { orderId: 2, name: '2747', clientId: 9, clientName: 'Петров' }] });
      // The client comes from the link itself (clients.ref_key_1c): no copy of the contacts sync is needed.
      expect((row.onec as { clients: unknown }).clients).toEqual([{ clientId: 9, name: 'Петров' }]);
      // No set «БР-129»; a folder without the series is not a «Базис-раскрой» order even with the same number.
      expect((await find(all, other.ack.erpOrderId)).cutSet).toBeNull();
      expect((await find(all, plain.ack.erpOrderId)).cutSet).toBeNull();
      expect(((await reads.card(Number(mdf.ack.erpOrderId), all)) as { cutSet: { cutSetId: number } }).cutSet.cutSetId).toBe(128);
      expect((await reads.list({ ...filter, cutSet: 'linked' }, all)).items.map((item) => item.folderName)).toEqual(['БР-128-МДФ']);
      expect((await reads.list({ ...filter, cutSet: 'unlinked' }, all)).total).toBe(2);

      // Only the rights of the saw orders: nothing of the other screens goes out, and the filter tells nothing.
      const bare = await find({ financials: false, clients: false, cutSets: false, orderVisibility: null }, mdf.ack.erpOrderId);
      expect(bare.cutSet).toBeNull();
      expect(bare.onec).not.toHaveProperty('clients');
      expect(JSON.stringify(bare)).not.toMatch(/Иванов|Петров|2744/);
      expect((await reads.list({ ...filter, cutSet: 'linked' }, false)).total).toBe(3);
      expect(JSON.stringify(await reads.card(Number(mdf.ack.erpOrderId), false))).not.toMatch(/Иванов|Петров|2744/);
      // The set without the right to see orders or clients: the set alone; orders without their clients.
      expect((await find({ ...all, orderVisibility: null }, mdf.ack.erpOrderId)).cutSet).toEqual({ cutSetId: 128, name: ' бр-128 ' });
      expect((await find({ ...all, clients: false }, mdf.ack.erpOrderId)).cutSet).toMatchObject({ orders: [{ orderId: 1, name: '2744' }, { orderId: 2, name: '2747' }] });
      expect(JSON.stringify(await find({ ...all, clients: false }, mdf.ack.erpOrderId))).not.toMatch(/Иванов|Петров/);
      // A reader of own orders only sees the order they manage; the parameter of the visibility reaches the query.
      const own = { ...all, orderVisibility: (params: unknown[], alias: string) => { const n = params.push(61); return `(${alias}.created_by = $${n} OR ${alias}.manager_id = $${n})`; } };
      expect(((await find(own, mdf.ack.erpOrderId)).cutSet as { orders: { orderId: number }[] }).orders.map((item) => item.orderId)).toEqual([2]);
      expect((((await reads.card(Number(mdf.ack.erpOrderId), own)) as { cutSet: { orders: { orderId: number }[] } }).cutSet.orders).map((item) => item.orderId)).toEqual([2]);

      // A second set renamed into the same name: neither is taken, and the folder is not «linked».
      await q(`UPDATE bazis_cut_sets SET name = 'БР-128' WHERE bazis_cut_set_id = 500`);
      expect((await find(all, mdf.ack.erpOrderId)).cutSet).toEqual({ ambiguous: true, count: 2 });
      expect((await reads.list({ ...filter, cutSet: 'linked' }, all)).total).toBe(0);

      // The client filter of the client card: the client of the 1C counterparty, the same one the row shows.
      const ofClient = async (clientId: number, scope: BazisSawReadScope = all) =>
        (await reads.list({ ...filter, clientId }, scope)).items.map((item) => item.folderName);
      expect(await ofClient(9)).toEqual(['БР-128-МДФ']);
      // A client of an ERP order of the «Базис-раскрой» set is not the client of the folder; no client — nothing.
      expect(await ofClient(7)).toEqual([]);
      expect(await ofClient(404)).toEqual([]);
      // Without the right to see clients the page is empty, never the whole list.
      expect((await reads.list({ ...filter, clientId: 9 }, { ...all, clients: false })).total).toBe(0);
      expect((await reads.list({ ...filter, clientId: 9 }, false)).total).toBe(0);
      // «Клиент ERP: есть / нет» — the same client as the column; without the right to see clients it is not applied.
      const byClient = async (client: 'with' | 'without', scope: BazisSawReadScope = all) =>
        (await reads.list({ ...filter, client }, scope)).items.map((item) => item.folderName).sort();
      expect(await byClient('with')).toEqual(['БР-128-МДФ']);
      expect(await byClient('without')).toEqual(['128', 'БР-129-МДФ']);
      expect((await reads.list({ ...filter, client: 'without' }, { ...all, clients: false })).total).toBe(3);
      // A link taken back no longer ties the folder to the client.
      await q(`UPDATE bazis_saw_order_onec_links SET removed_at = now(), removed_reason = 'test' WHERE bazis_saw_order_id = $1`, [mdf.ack.erpOrderId]);
      expect(await ofClient(9)).toEqual([]);
      expect(await byClient('with')).toEqual([]);
      expect((await reads.list({ ...filter, client: 'without' }, all)).total).toBe(3);
    });

    it('the card carries materials, revisions and folder events; a merged copy answers with its original', async () => {
      const intake = await agent('bazis2');
      const workshop = await agent('bazis6-muka4', { newWorkshop: true });
      const copy = await put(workshop, '1774', 1, F1);
      const original = await put(intake, '1774', 1, F1);
      await put(intake, '1774', 2, F1, { salt: 'second' });
      await agents.transaction((tx) => agents.recordEvent(tx, {
        agentId: intake.agentId, rootId: 'main', orderKey: '1774', idempotencyKey: randomUUID(), eventId: randomUUID(),
        type: 'source_removed', occurredAt: new Date(), errorCode: null, payloadSha256: 'x', requestId: 'r',
      }));
      const card = (await reads.card(Number(original.ack.erpOrderId), false))! as Record<string, unknown>;
      expect((card.materials as unknown[]).length).toBe(1);
      expect((card.revisions as unknown[]).length).toBe(3);
      expect(card.events).toMatchObject([{ eventType: 'source_removed', applied: true, machineName: 'bazis2' }]);
      expect((card.sources as { role: string; folderState: string }[]).map((source) => [source.role, source.folderState]))
        .toEqual(expect.arrayContaining([['intake', 'removed'], ['workshop_copy', 'present']]));
      if (copy.ack.erpOrderId !== original.ack.erpOrderId) {
        expect(await reads.card(Number(copy.ack.erpOrderId), false)).toEqual({ mergedIntoOrderId: Number(original.ack.erpOrderId) });
      }
      expect(await reads.card(999_999, false)).toBeNull();
      // The whole document: the latest revision of the original, not of the copy.
      const whole = (await reads.document(Number(original.ack.erpOrderId)))! as Record<string, unknown>;
      expect(whole).toMatchObject({ role: 'intake', machineName: 'bazis2', revisionNo: 2 });
      expect((whole.document as { schema: string; orderKey: string })).toMatchObject({ schema: 'bazis-order/v1', orderKey: '1774' });
      expect(await reads.document(999_999)).toBeNull();
    });

    it('an order with a part without a GUID is never paired with a same-name folder (without an order number) by the set of parts', async () => {
      const intake = await agent('bazis2');
      const workshop = await agent('bazis6-muka4', { newWorkshop: true });
      const warned = { warnings: [{ code: 'PART_WITHOUT_GUID', materialKey: 'ЛДСП-16-Белый-3', label: '7' }] };
      const put2 = (who: BazisAgentContext) => {
        const json = Buffer.from(JSON.stringify({ schema: 'bazis-order/v1', orderKey: 'Шкаф-Е', header: { partFingerprint: F1 },
          materials: [{ materialKey: 'm' }], ...warned }));
        const body = gzipSync(json);
        return ingest.storeRevision(who, { rootId: 'main', orderKey: 'Шкаф-Е', revisionNo: 1, body, contentSha256: sha256Hex(body), revisionHash: sha256Hex(json) });
      };
      await put2(intake);
      await put2(workshop);
      expect(await liveOrders()).toBe(2);
      expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_order_revisions WHERE part_fingerprint IS NOT NULL`)).toBe(0);
    });

    it('a code issued by an administrator registers one computer; the agent can be marked, paused and revoked', async () => {
      await q(`INSERT INTO users VALUES (7, 'admin', 'Администратор') ON CONFLICT (user_id) DO UPDATE SET full_name = EXCLUDED.full_name`);
      const code = newRegistrationCode();
      expect(code).toMatch(/^([A-HJKMNP-Z2-9]{5}-){3}[A-HJKMNP-Z2-9]{5}$/);
      const issued = await admin.transaction((tx) => admin.insertCode(tx, { code, managerUserId: 7, isNewWorkshop: true, note: 'пробная установка', createdBy: 7 }));
      expect(Date.parse(issued.expiresAt) - Date.now()).toBeGreaterThan(23 * 3600_000);
      expect(await admin.pendingCodes()).toMatchObject([{ codeId: issued.codeId, note: 'пробная установка' }]);
      expect(JSON.stringify(await admin.pendingCodes())).not.toContain(code);

      const registered = (await agents.transaction((tx) => agents.register(tx, { code, machineName: 'COMP1', agentVersion: '1.0.0' })))!;
      expect(await admin.pendingCodes()).toEqual([]);
      const id = registered.agent.agentId;
      // The «новый цех» mark came with the code, before any folder could be sent.
      expect(registered.agent.isNewWorkshop).toBe(true);
      expect(await admin.transaction((tx) => admin.hasSources(tx, id))).toBe(false);
      const updated = await admin.transaction(async (tx) => {
        await admin.lockAgent(tx, id);
        return admin.update(tx, id, { mode: 'pause_delivery' });
      });
      expect(updated).toMatchObject({ mode: 'pause_delivery', isNewWorkshop: true, configVersion: 2, managerUserId: 7 });
      expect((await admin.transaction((tx) => admin.update(tx, id, { mode: 'pause_delivery' }))).configVersion).toBe(2);
      expect(await admin.list()).toMatchObject([{ agentId: id, machineName: 'COMP1', managerName: 'Администратор', revokedAt: null }]);

      await agents.transaction((tx) => agents.bindRoots(tx, id, [{ rootId: 'main', displayPath: 'D:\\Заказы', machineName: 'COMP1' }]));
      await admin.transaction((tx) => admin.revoke(tx, id, 7));
      expect(await agents.findBySecret(registered.secret)).toMatchObject({ revokedAt: expect.anything() });
      expect(await scalar(`SELECT count(*) AS n FROM bazis_agent_roots WHERE released_at IS NULL`)).toBe(0);
    });
  });
  describe('cutting files of a source (hashes of .xbir for the label print agent)', () => {
    const H = (digit: string) => digit.repeat(64);
    const files = (hash: string) => [
      { relativePath: 'ЛДСП-16-Белый-3/2000-ЛДСП.xbir', size: 10, sha256: hash },
      { relativePath: 'ЛДСП-16-Белый-3/2000-ЛДСП.xml', size: 10, sha256: H('9') }];
    const stored = async () => (await q<{ role: string; path: string; sha: string; key: string | null; mark: number | null }>(
      `SELECT s.role, f.relative_path AS path, f.sha256 AS sha, f.material_key AS key, s.files_revision_no AS mark
         FROM bazis_saw_order_sources s LEFT JOIN bazis_saw_order_source_files f USING (bazis_saw_order_source_id)
        ORDER BY s.bazis_saw_order_source_id, f.relative_path`)).rows;

    it('keeps the files of every source, the copy included, and replaces them with a new revision', async () => {
      const intake = await agent('bazis2');
      const workshop = await agent('bazis6-muka4', { newWorkshop: true });
      await put(intake, '2000', 1, F1, { sourceFiles: files(H('a')) });
      await put(workshop, '2000', 1, F1, { sourceFiles: files(H('b')) });
      expect(await liveOrders()).toBe(1);
      expect(await stored()).toEqual([
        { role: 'intake', path: 'ЛДСП-16-Белый-3/2000-ЛДСП.xbir', sha: H('a'), key: 'ЛДСП-16-Белый-3', mark: 1 },
        { role: 'workshop_copy', path: 'ЛДСП-16-Белый-3/2000-ЛДСП.xbir', sha: H('b'), key: 'ЛДСП-16-Белый-3', mark: 1 }]);
      // A new revision of the copy without the list: its files go, the original keeps its own.
      await put(workshop, '2000', 2, F1, { salt: 'r2' });
      expect(await stored()).toEqual([
        { role: 'intake', path: 'ЛДСП-16-Белый-3/2000-ЛДСП.xbir', sha: H('a'), key: 'ЛДСП-16-Белый-3', mark: 1 },
        { role: 'workshop_copy', path: null, sha: null, key: null, mark: 2 }]);
    });

    it('fills in the sources received before the files were kept, once', async () => {
      const intake = await agent('bazis2');
      await put(intake, '2001', 1, F1, { sourceFiles: files(H('c')) });
      await put(intake, '2002', 1, F2);
      await q(`DELETE FROM bazis_saw_order_source_files`);
      await q(`UPDATE bazis_saw_order_sources SET files_revision_no = NULL`);
      expect(await ingest.backfillSourceFiles(1)).toEqual({ seen: 1, failed: 0 });
      expect(await ingest.backfillSourceFiles()).toEqual({ seen: 1, failed: 0 });
      expect(await ingest.backfillSourceFiles()).toEqual({ seen: 0, failed: 0 });
      expect((await stored()).map((row) => [row.sha, row.mark])).toEqual([[H('c'), 1], [null, 1]]);
    });

    it('a revision that arrives while a stored document is unpacked is not overwritten by the older one', async () => {
      const intake = await agent('bazis2');
      const first = await put(intake, '2003', 1, F1, { sourceFiles: files(H('a')) });
      await q(`UPDATE bazis_saw_order_sources SET files_revision_no = NULL`);
      const sourceId = Number((await q<{ id: string }>(`SELECT bazis_saw_order_source_id AS id FROM bazis_saw_order_sources`)).rows[0]!.id);
      const lagging = (await orders.laggingSourceDocument(sourceId))!;
      expect(lagging.revisionNo).toBe(1);
      // The folder is sent again before the write of the old revision.
      await put(intake, '2003', 2, F1, { sourceFiles: files(H('d')), salt: 'r2' });
      expect(await orders.transaction((tx) => orders.writeLaggingSourceFiles(tx, sourceId, lagging.revisionNo, [
        { relativePath: 'x/old.xbir', sha256: H('a'), materialKey: null, partLabels: [] }]))).toBe(false);
      expect((await stored()).map((row) => [row.sha, row.mark])).toEqual([[H('d'), 2]]);
      expect(first.ack.erpOrderId).toBeTruthy();
    });

    it('the view gives the material of the ORDER for a hash, through the original when the copy names it otherwise', async () => {
      const intake = await agent('bazis2');
      const workshop = await agent('bazis6-muka4', { newWorkshop: true });
      const oak = { materialKey: 'Дуб', name: 'Дуб', thickness: 16, sheetsUsed: 4, partCount: 3, pieceCount: 5 };
      const one = [{ relativePath: 'Дуб/old.xbir', sha256: H('a') }];
      const stored1 = await put(intake, '2004', 1, F1, { materials: [oak], sourceFiles: one });
      await put(workshop, '2004', 1, F1, { materials: [oak], sourceFiles: one });
      const orderId = Number(stored1.ack.erpOrderId);
      const view = async () => (await q<{ sha: string; key: string; active: boolean; pieces: number }>(
        `SELECT sha256 AS sha, material_key AS key, is_active AS active, piece_count AS pieces
           FROM bazis_saw_order_cutting_files WHERE bazis_saw_order_id = $1 ORDER BY material_key`, [orderId])).rows;
      expect(await view()).toEqual([{ sha: H('a'), key: 'Дуб', active: true, pieces: 5 }]);
      // The original gets a second cutting: its keys change, the copy still names the folder «Дуб».
      const cutting = (key: string, at: string) => ({ ...oak, materialKey: `Дуб/${key}`,
        cuttingVariant: { folder: 'Дуб', sourceFile: `Дуб/${key}.xbir`, modifiedUtc: at } });
      await put(intake, '2004', 2, F1, {
        materials: [cutting('old', '2026-11-09T14:14:00Z'), cutting('new', '2026-11-09T14:47:00Z')], salt: 'r2',
        sourceFiles: [...one, { relativePath: 'Дуб/new.xbir', sha256: H('b') }] });
      // The file printed from the copy (hash a) is the earlier cutting of the order, which no longer counts.
      expect(await view()).toEqual([
        { sha: H('b'), key: 'Дуб/new', active: true, pieces: 5 }, { sha: H('a'), key: 'Дуб/old', active: false, pieces: 5 }]);
      // A file no source of the order holds is not in the view at all.
      expect((await q(`SELECT 1 FROM bazis_saw_order_cutting_files WHERE sha256 = $1`, [H('f')])).rows).toEqual([]);
    });
  });

  describe('label numbers of the parts of a cutting file', () => {
    const H = (digit: string) => digit.repeat(64);
    const oak = { materialKey: 'Дуб', name: 'Дуб', thickness: 16, sheetsUsed: 1, partCount: 2, pieceCount: 3 };
    const file = [{ relativePath: 'Дуб/a.xbir', sha256: H('a') }];
    // Labels 2 and 5 of the file are offcuts: the parts hold 1, 3 and 4.
    const parts = [{ materialKey: 'Дуб', placements: [{ label: 4 }, { label: 1 }] }, { materialKey: 'Дуб', placements: [{ label: 3 }] }];
    const view = async () => (await q<{ sha: string; pieces: number; labels: number[] | null }>(
      `SELECT sha256 AS sha, piece_count AS pieces, part_labels AS labels FROM bazis_saw_order_cutting_files ORDER BY sha256`)).rows;

    it('are kept on intake and given by the view; no labels in the document — NULL', async () => {
      const intake = await agent('bazis2');
      await put(intake, '2100', 1, F1, { materials: [oak], sourceFiles: file, parts });
      expect(await view()).toEqual([{ sha: H('a'), pieces: 3, labels: [1, 3, 4] }]);
      await put(intake, '2100', 2, F1, { materials: [oak], sourceFiles: file, salt: 'r2' });
      expect(await view()).toEqual([{ sha: H('a'), pieces: 3, labels: null }]);
      expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_order_source_files WHERE part_labels = '{}'`)).toBe(1);
    });

    it('a row written without the numbers (an older backend) is filled in from the stored document, once', async () => {
      const intake = await agent('bazis2');
      const workshop = await agent('bazis6-muka4', { newWorkshop: true });
      await put(intake, '2101', 1, F1, { materials: [oak], sourceFiles: file, parts });
      await put(workshop, '2101', 1, F1, { materials: [oak], sourceFiles: file, parts });
      await q(`UPDATE bazis_saw_order_source_files SET part_labels = NULL
                WHERE bazis_saw_order_source_id = (SELECT min(bazis_saw_order_source_id) FROM bazis_saw_order_sources)`);
      // The same file in the original and in the copy is still one row of the view while one of them lags.
      expect(await view()).toEqual([{ sha: H('a'), pieces: 3, labels: [1, 3, 4] }]);
      expect(await ingest.backfillSourceFiles()).toEqual({ seen: 1, failed: 0 });
      expect(await ingest.backfillSourceFiles()).toEqual({ seen: 0, failed: 0 });
      expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_order_source_files WHERE part_labels = '{1,3,4}'`)).toBe(2);
      expect(await view()).toEqual([{ sha: H('a'), pieces: 3, labels: [1, 3, 4] }]);
    });
  });

  describe('own names of workplaces', () => {
    const screen = () => new BazisSawOrdersController(reads, admin, orders, { get: () => ({ enabled: true }) } as never);
    const request = { requestId: 'req-name', user: { id: '7', username: 'admin', role: 'admin', roleId: 1,
      permissions: ['bazis_saw_orders.view', 'bazis_saw_orders.agents.manage'] } } as never;
    const filter = { q: null, page: 1, pageSize: 50, onec: null, workshopCopy: false, dateFrom: null, dateTo: null };

    it('a name given on the screen is shown instead of the technical one; blank takes it back; it survives a new registration', async () => {
      await q(`INSERT INTO users VALUES (7, 'admin', 'Администратор') ON CONFLICT (user_id) DO UPDATE SET full_name = EXCLUDED.full_name`);
      const pc = await agent('BAZIS6MUKA4');
      const stored = await put(pc, '1900', 1, F1);
      const orderId = Number(stored.ack.erpOrderId);
      const source = async () => ((await reads.list(filter, false)).items[0]!.sources as { machineName: string; technicalName: string }[])[0]!;
      expect(await source()).toMatchObject({ machineName: 'BAZIS6MUKA4', technicalName: 'BAZIS6MUKA4' });

      expect(await screen().update(pc.agentId, { displayName: '  Новый цех, пила  ' }, request)).toMatchObject({ machineName: 'BAZIS6MUKA4', displayName: 'Новый цех, пила' });
      expect(await source()).toMatchObject({ machineName: 'Новый цех, пила', technicalName: 'BAZIS6MUKA4' });
      const card = (await reads.card(orderId, false)) as { revisions: { machineName: string }[] };
      expect(card.revisions[0]!.machineName).toBe('Новый цех, пила');
      expect(await reads.document(orderId)).toMatchObject({ machineName: 'Новый цех, пила' });
      expect(await admin.list()).toMatchObject([{ machineName: 'BAZIS6MUKA4', displayName: 'Новый цех, пила' }]);
      const audit = await q<{ before_json: unknown; after_json: unknown }>(
        `SELECT before_json, after_json FROM audit_log WHERE event = 'bazis_saw.agent_updated' ORDER BY created_at DESC LIMIT 1`);
      expect(audit.rows[0]).toMatchObject({ before_json: { displayName: null }, after_json: { displayName: 'Новый цех, пила' } });
      // The same name again changes nothing and writes no audit row.
      await screen().update(pc.agentId, { displayName: 'Новый цех, пила' }, request);
      expect(await scalar(`SELECT count(*) AS n FROM audit_log WHERE event = 'bazis_saw.agent_updated'`)).toBe(1);
      // Another field leaves the name alone; the mode of the agent does not get a new configuration version for a name.
      expect(await screen().update(pc.agentId, { managerUserId: 7 }, request)).toMatchObject({ displayName: 'Новый цех, пила', configVersion: 1 });
      expect(await failure(screen().update(pc.agentId, { displayName: 'x'.repeat(101) }, request))).toBe('VALIDATION_ERROR');

      // The utility is installed again on the same computer: the new agent keeps the name.
      const code = newRegistrationCode();
      await admin.transaction((tx) => admin.insertCode(tx, { code, managerUserId: null, isNewWorkshop: false, note: null, createdBy: 7 }));
      const again = (await agents.transaction((tx) => agents.register(tx, { code, machineName: 'bazis6muka4', agentVersion: '0.1.3' })))!;
      expect((await admin.list()).find((row) => row.agentId === again.agent.agentId)).toMatchObject({ machineName: 'bazis6muka4', displayName: 'Новый цех, пила' });

      // The name is taken back on the new agent; a third registration must not bring the old name back.
      expect(await screen().update(again.agent.agentId, { displayName: '   ' }, request)).toMatchObject({ displayName: null });
      // The folders the first registration sent follow the computer: no name now, the technical one is shown.
      expect(await source()).toMatchObject({ machineName: 'BAZIS6MUKA4', technicalName: 'BAZIS6MUKA4' });
      const third = newRegistrationCode();
      await admin.transaction((tx) => admin.insertCode(tx, { code: third, managerUserId: null, isNewWorkshop: false, note: null, createdBy: 7 }));
      const last = (await agents.transaction((tx) => agents.register(tx, { code: third, machineName: 'BAZIS6MUKA4', agentVersion: '0.1.3' })))!;
      expect((await admin.list()).find((row) => row.agentId === last.agent.agentId)).toMatchObject({ displayName: null });
    });
  });
  describe('several cuttings in one material folder', () => {
    const cutting = (key: string, modifiedUtc: string, sheetsUsed: number) => ({
      materialKey: `Дуб/${key}`, name: 'Дуб', thickness: 16, sheetsUsed, partCount: 36, pieceCount: 40, partsAreaM2: 10,
      cuttingVariant: { folder: 'Дуб', sourceFile: `${key}.xbir`, modifiedUtc, guidPartCount: 36, overlaps: [] },
    });
    const plainMaterial = { materialKey: 'ХДФ', name: 'ХДФ', thickness: 3, sheetsUsed: 1, partCount: 5, pieceCount: 5, partsAreaM2: 2 };
    const two = [plainMaterial, cutting('old', '2026-11-09T14:14:00Z', 4), cutting('new', '2026-11-09T14:47:00Z', 3)];
    const marks = async (orderId: number) => Object.fromEntries((await q<{ key: string; active: boolean; basis: string | null }>(
      `SELECT material_key AS key, is_active AS active, active_basis AS basis FROM bazis_saw_order_materials
        WHERE bazis_saw_order_id = $1`, [orderId])).rows.map((row) => [row.key, `${row.active}:${row.basis}`]));
    const screen = () => new BazisSawOrdersController(reads, admin, orders, { get: () => ({ enabled: true }) } as never);
    const request = { requestId: 'req-screen', user: { id: '7', username: 'admin', role: 'admin', roleId: 1,
      permissions: ['bazis_saw_orders.view', 'bazis_saw_orders.manage'] } } as never;

    it('the latest cutting counts; a person can choose another one and take the choice back', async () => {
      await q(`INSERT INTO users VALUES (7, 'admin', 'Администратор') ON CONFLICT (user_id) DO UPDATE SET full_name = EXCLUDED.full_name`);
      const intake = await agent('bazis2');
      const stored = await put(intake, '1800', 1, F1, { materials: two });
      const orderId = Number(stored.ack.erpOrderId);
      expect(await marks(orderId)).toEqual({ 'ХДФ': 'true:null', 'Дуб/old': 'false:auto', 'Дуб/new': 'true:auto' });
      let card = (await reads.card(orderId, false))! as Record<string, unknown>;
      expect(card).toMatchObject({ materialCount: 2, activeTotals: { materialCount: 2, sheetCount: 4, partCount: 41, pieceCount: 45, partsAreaM2: 12 } });
      expect(await reads.document(orderId)).toMatchObject({ orderVersion: Number(card.version), inactiveMaterialKeys: ['Дуб/old'] });
      expect((card.materials as { materialKey: string; isActive: boolean; cuttingFolder: string | null }[])
        .map((material) => [material.materialKey, material.isActive, material.cuttingFolder]))
        .toEqual([['ХДФ', true, null], ['Дуб/old', false, 'Дуб'], ['Дуб/new', true, 'Дуб']]);

      const version = Number(card.version);
      const chosen = await screen().chooseCutting(String(orderId), { folder: 'Дуб', materialKey: 'Дуб/old', version }, request);
      expect(chosen).toMatchObject({ activeMaterialKey: 'Дуб/old', basis: 'manual', changed: true, version: version + 1 });
      expect(await marks(orderId)).toEqual({ 'ХДФ': 'true:null', 'Дуб/old': 'true:manual', 'Дуб/new': 'false:manual' });
      card = (await reads.card(orderId, false))! as Record<string, unknown>;
      expect(card.activeTotals).toMatchObject({ sheetCount: 5 });
      const audit = (await q<{ before_json: Record<string, unknown>; after_json: Record<string, unknown>; user_id: string; source: string; request_id: string }>(
        `SELECT before_json, after_json, user_id, source, request_id FROM audit_log WHERE event = 'bazis_saw_order.cutting_chosen'`)).rows;
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ before_json: { folder: 'Дуб', activeMaterialKey: 'Дуб/new', basis: 'auto' },
        after_json: { folder: 'Дуб', activeMaterialKey: 'Дуб/old', basis: 'manual' }, source: 'bazis_saw_orders_screen', request_id: 'req-screen' });
      expect(Number(audit[0]!.user_id)).toBe(7);
      expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_audit_links WHERE bazis_saw_order_id = $1 AND actor_kind = 'user'`, [orderId])).toBe(1);
      const event = (await q<{ payload_json: Record<string, unknown> }>(
        `SELECT payload_json FROM outbox_events WHERE event_type = 'bazis_saw_order.cutting_changed'`)).rows;
      expect(event).toHaveLength(1);
      expect(event[0]!.payload_json).toMatchObject({ folder: 'Дуб', activeMaterialKey: 'Дуб/old', previousMaterialKey: 'Дуб/new', basis: 'manual',
        actor: 'user', actorUserId: 7, requestId: 'req-screen', source: 'bazis_saw_orders_screen' });

      // A repeated request changes nothing and writes nothing; a stale version is refused.
      expect(await screen().chooseCutting(String(orderId), { folder: 'Дуб', materialKey: 'Дуб/old', version: version + 1 }, request))
        .toMatchObject({ changed: false, version: version + 1 });
      expect(await scalar(`SELECT count(*) AS n FROM outbox_events WHERE event_type = 'bazis_saw_order.cutting_changed'`)).toBe(1);
      expect(await failure(screen().chooseCutting(String(orderId), { folder: 'Дуб', materialKey: 'Дуб/new', version }, request))).toBe('BAZIS_SAW_ORDER_STALE');
      expect(await failure(screen().chooseCutting(String(orderId), { folder: 'Дуб', materialKey: 'Дуб/нет', version: version + 1 }, request))).toBe('BAZIS_SAW_CUTTING_UNKNOWN');
      expect(await failure(screen().chooseCutting(String(orderId), { folder: 'ХДФ', materialKey: 'ХДФ', version: version + 1 }, request))).toBe('BAZIS_SAW_CUTTING_UNKNOWN');
      // Asking for the automatic choice where nothing is chosen is already true: nothing happens.
      expect(await screen().chooseCutting(String(orderId), { folder: 'ХДФ', materialKey: null, version: version + 1 }, request)).toMatchObject({ changed: false });

      // The choice survives a new revision that still has the cutting.
      await put(intake, '1800', 2, F1, { materials: two, salt: 'r2' });
      expect(await marks(orderId)).toMatchObject({ 'Дуб/old': 'true:manual', 'Дуб/new': 'false:manual' });
      // The chosen cutting is gone: the choice is removed with it, and the revision audit shows that.
      await put(intake, '1800', 3, F1, { materials: [plainMaterial, cutting('new', '2026-11-09T14:47:00Z', 3), cutting('newest', '2026-11-10T09:00:00Z', 2)], salt: 'r3' });
      expect(await marks(orderId)).toEqual({ 'ХДФ': 'true:null', 'Дуб/new': 'false:auto', 'Дуб/newest': 'true:auto' });
      expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_order_cutting_choices`)).toBe(0);
      expect(await scalar(`SELECT count(*) AS n FROM audit_log
        WHERE before_json->'cuttingChoices' = '[{"folder": "Дуб", "materialKey": "Дуб/old"}]'::jsonb AND after_json->'cuttingChoices' = '[]'::jsonb`)).toBe(1);
      // It does not come back by itself when the old cutting returns.
      await put(intake, '1800', 4, F1, { materials: two, salt: 'r4' });
      expect(await marks(orderId)).toMatchObject({ 'Дуб/old': 'false:auto', 'Дуб/new': 'true:auto' });

      // A manual choice of the latest cutting changes the basis only, and is taken back to automatic.
      let current = Number(((await reads.card(orderId, false))! as Record<string, unknown>).version);
      expect(await screen().chooseCutting(String(orderId), { folder: 'Дуб', materialKey: 'Дуб/new', version: current }, request))
        .toMatchObject({ activeMaterialKey: 'Дуб/new', basis: 'manual', changed: true });
      current += 1;
      expect(await screen().chooseCutting(String(orderId), { folder: 'Дуб', materialKey: null, version: current }, request))
        .toMatchObject({ activeMaterialKey: 'Дуб/new', basis: 'auto', changed: true, version: current + 1 });
      expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_order_cutting_choices`)).toBe(0);
      expect(await scalar(`SELECT count(*) AS n FROM audit_log WHERE event = 'bazis_saw_order.cutting_chosen'`)).toBe(3);
    });

    it('the list confirms an applied client filter: a client card shows nothing a backend did not filter', async () => {
      const intake = await agent('bazis2');
      await put(intake, '1900', 1, F1);
      const reader = (permissions: string[]) => ({ requestId: 'req-list', user: { id: '7', username: 'admin', role: 'admin', roleId: 1, permissions } }) as never;
      const withClients = reader(['bazis_saw_orders.view', 'clients.view']);
      const filtered = await screen().index({ clientId: '9' }, withClients);
      expect(filtered).toMatchObject({ clientId: 9, total: 0, items: [] });
      // No filter asked: no confirmation, the whole list as before.
      const whole = await screen().index({}, withClients);
      expect(whole).not.toHaveProperty('clientId');
      expect(whole.total).toBeGreaterThan(0);
      // Without the right to see clients: the filter is confirmed and the page is empty, never the whole list.
      expect(await screen().index({ clientId: '9' }, reader(['bazis_saw_orders.view']))).toMatchObject({ clientId: 9, total: 0, items: [] });
      await expect(screen().index({ clientId: 'x' }, withClients)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    });

    it('a choice made on the copy goes with it when the copy joins its original', async () => {
      await q(`INSERT INTO users VALUES (7, 'admin', 'Администратор') ON CONFLICT (user_id) DO UPDATE SET full_name = EXCLUDED.full_name`);
      const workshop = await agent('bazis6-muka4', { newWorkshop: true });
      const intake = await agent('bazis2');
      const copy = await put(workshop, '1802', 1, F1, { materials: two });
      const copyId = Number(copy.ack.erpOrderId);
      const version = Number(((await reads.card(copyId, false))! as Record<string, unknown>).version);
      await screen().chooseCutting(String(copyId), { folder: 'Дуб', materialKey: 'Дуб/old', version }, request);
      const original = await put(intake, '1802', 1, F1, { materials: two });
      const orderId = Number(original.ack.erpOrderId);
      expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_orders WHERE merged_into_order_id IS NULL`)).toBe(1);
      expect(await marks(orderId)).toMatchObject({ 'Дуб/old': 'true:manual', 'Дуб/new': 'false:manual' });
      expect((await q<{ id: string; key: string }>(`SELECT bazis_saw_order_id AS id, material_key AS key FROM bazis_saw_order_cutting_choices`)).rows)
        .toEqual([{ id: String(orderId), key: 'Дуб/old' }]);
    });

    it('an order without several cuttings keeps the totals of the document', async () => {
      const intake = await agent('bazis2');
      const stored = await put(intake, '1801', 1, F1);
      const card = (await reads.card(Number(stored.ack.erpOrderId), false))! as Record<string, unknown>;
      expect(card).toMatchObject({ materialCount: 1, activeTotals: null });
    });
  });

  describe('matching with the 1C customer orders', () => {
    const user = { userId: 7, username: 'admin', role: 'admin', requestId: 'req-user' };
    const doc = async (number: string, date: string, options: { deleted?: boolean } = {}): Promise<string> => {
      const ref = randomUUID();
      await q(`INSERT INTO onec_documents VALUES (1, 'customer_order', $1, $2, $3, true, $4, 'ТОО Тест', 125000, 'KZT')`,
        [ref, number, date, options.deleted ?? false]);
      return ref;
    };
    const day = new Date().toISOString().slice(0, 10);
    const links = async (orderId: string | number) => (await q<{ kind: string; origin: string; ref: string | null; removed: string | null }>(
      `SELECT kind, origin, onec_ref_key::text AS ref, removed_reason AS removed FROM bazis_saw_order_onec_links
        WHERE bazis_saw_order_id = $1 ORDER BY bazis_saw_order_onec_link_id`, [orderId])).rows;
    const versionOf = async (orderId: string | number) => scalar(`SELECT version AS n FROM bazis_saw_orders WHERE bazis_saw_order_id = $1`, [orderId]);

    it('links an order to the only 1C order of its number and series, with audit and an event, and empties the queue', async () => {
      const pc = await agent('bazis2');
      const stored = await put(pc, '9799-Кашемир', 1, F1);
      const id = stored.ack.erpOrderId as string;
      const ref = await doc('Распил-9799', day);
      await doc('МДФ-9799', day);
      await doc('Распил-9798', day);
      expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_match_queue`)).toBe(1);
      const before = await versionOf(id);
      const pass = await matcher.runPass('test');
      expect(pass).toMatchObject({ checked: 1, changed: 1, skipped: false });
      expect(await links(id)).toEqual([{ kind: 'linked', origin: 'auto', ref, removed: null }]);
      expect(await versionOf(id)).toBe(before + 1);
      expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_match_queue`)).toBe(0);
      const audit = (await q<{ source: string; user_id: string; after_json: { onecNumber: string; amount?: unknown } }>(
        `SELECT source, user_id, after_json FROM audit_log WHERE event = 'bazis_saw.onec_link_created'`)).rows;
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ source: 'bazis_saw_matcher', user_id: '9', after_json: { onecNumber: 'Распил-9799' } });
      expect(audit[0]!.after_json.amount).toBeUndefined();
      expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_audit_links WHERE link_id IS NOT NULL AND onec_ref_key = $1`, [ref])).toBe(1);
      expect(await scalar(`SELECT count(*) AS n FROM outbox_events WHERE event_type = 'bazis_saw.onec_linked'`)).toBe(1);
      // A second pass finds nothing to do and writes nothing.
      expect(await matcher.runPass('test')).toMatchObject({ changed: 0 });
      expect(await scalar(`SELECT count(*) AS n FROM audit_log WHERE event LIKE 'bazis_saw.onec_%'`)).toBe(1);
    });

    it('waits when 1C has no order yet or has several, and links when the data arrives', async () => {
      const pc = await agent('bazis2');
      const none = (await put(pc, '500', 1, F1)).ack.erpOrderId as string;
      const two = (await put(pc, '9506', 1, F2)).ack.erpOrderId as string;
      await doc('Рас-9506', day);
      await doc('М Рас-9506', day);
      // Outside the window of dates, deleted in 1C, another series: none of them is a candidate.
      await doc('Распил-500', '2020-01-01');
      await doc('Распил-500', day, { deleted: true });
      await doc('Ф25-500', day);
      expect(await matcher.runPass('test')).toMatchObject({ changed: 0 });
      expect(await links(none)).toEqual([]);
      expect(await links(two)).toEqual([]);
      const late = await doc('распи 500', day);
      expect(await matcher.runPass('test')).toMatchObject({ changed: 1 });
      expect(await links(none)).toEqual([{ kind: 'linked', origin: 'auto', ref: late, removed: null }]);
    });

    it('follows 1C for its own link: another document, several, none', async () => {
      const pc = await agent('bazis2');
      const id = (await put(pc, '700', 1, F1)).ack.erpOrderId as string;
      const first = await doc('Распил-700', day);
      await matcher.runPass('test');
      await q(`UPDATE onec_documents SET deleted_in_onec = true WHERE onec_ref_key = $1`, [first]);
      const second = await doc('Рас-700', day);
      await matcher.runPass('test');
      expect(await links(id)).toEqual([
        { kind: 'linked', origin: 'auto', ref: first, removed: 'changed_in_onec' },
        { kind: 'linked', origin: 'auto', ref: second, removed: null }]);
      await doc('М Рас-700', day);
      await matcher.runPass('test');
      expect((await links(id)).at(-1)).toMatchObject({ ref: second, removed: 'ambiguous' });
      await q(`UPDATE onec_documents SET deleted_in_onec = true`);
      expect(await matcher.runPass('test')).toMatchObject({ changed: 0 });
      expect(await scalar(`SELECT count(*) AS n FROM bazis_saw_order_onec_links WHERE removed_at IS NULL`)).toBe(0);
      expect(await scalar(`SELECT count(*) AS n FROM outbox_events WHERE event_type = 'bazis_saw.onec_unlinked'`)).toBe(2);
    });

    it('two orders may share one 1C order; a «БР» folder takes only the «БР» series', async () => {
      const pc = await agent('bazis2');
      const a = (await put(pc, '800', 1, F1)).ack.erpOrderId as string;
      const b = (await put(pc, '800-1', 1, F2)).ack.erpOrderId as string;
      const br = (await put(pc, 'БР-800', 1, '3'.repeat(64))).ack.erpOrderId as string;
      const ref = await doc('Распил-800', day);
      await matcher.runPass('test');
      expect((await links(a))[0]).toMatchObject({ ref });
      expect((await links(b))[0]).toMatchObject({ ref });
      expect(await links(br)).toEqual([]);
      const brRef = await doc('БР-800', day);
      await matcher.runPass('test');
      expect((await links(br))[0]).toMatchObject({ ref: brRef });
    });

    it('a person links, marks «не заказ 1С» and takes it back; the automatic part never overrides a person', async () => {
      const pc = await agent('bazis2');
      const id = Number((await put(pc, '900', 1, F1)).ack.erpOrderId);
      const autoRef = await doc('Распил-900', day);
      const other = await doc('МДФ-900', day);
      await matcher.runPass('test');
      let version = await versionOf(id);
      expect(await failure(matcher.linkManually(id, { sourceId: 1, refKey: other, version: version - 1 }, user))).toBe('BAZIS_SAW_ORDER_STALE');
      expect(await failure(matcher.linkManually(id, { sourceId: 1, refKey: randomUUID(), version }, user))).toBe('BAZIS_SAW_ONEC_DOCUMENT_UNKNOWN');
      expect(await failure(matcher.unlink(id, { version }, user))).toBe('BAZIS_SAW_ONEC_LINK_AUTO');
      const linked = await matcher.linkManually(id, { sourceId: 1, refKey: other, version }, user);
      expect(linked).toMatchObject({ changed: true, version: version + 1 });
      expect(await links(id)).toEqual([
        { kind: 'linked', origin: 'auto', ref: autoRef, removed: 'replaced_manually' },
        { kind: 'linked', origin: 'manual', ref: other, removed: null }]);
      // The same request again changes nothing; the automatic pass leaves the manual link alone.
      expect(await matcher.linkManually(id, { sourceId: 1, refKey: other, version: linked.version }, user)).toMatchObject({ changed: false });
      expect(await matcher.runPass('test')).toMatchObject({ changed: 0 });
      const marked = await matcher.markNotInOnec(id, { version: linked.version, reason: 'образец' }, user);
      expect((await links(id)).at(-1)).toEqual({ kind: 'not_in_onec', origin: 'manual', ref: null, removed: null });
      expect(await matcher.runPass('test')).toMatchObject({ changed: 0 });
      // Taking the mark back returns the order to the automatic part, which links it at once.
      const back = await matcher.unlink(id, { version: marked.version }, user);
      expect(back).toMatchObject({ changed: true, version: marked.version + 1 });
      expect((await links(id)).at(-1)).toEqual({ kind: 'linked', origin: 'auto', ref: autoRef, removed: null });
      const events = (await q<{ event: string; user_id: string }>(
        `SELECT event, user_id FROM audit_log WHERE event LIKE 'bazis_saw.%onec%' ORDER BY created_at`)).rows.map((row) => `${row.event}:${row.user_id}`);
      expect(events).toEqual([
        'bazis_saw.onec_link_created:9', 'bazis_saw.onec_link_removed:7', 'bazis_saw.onec_link_created:7',
        'bazis_saw.onec_link_removed:7', 'bazis_saw.marked_not_in_onec:7', 'bazis_saw.onec_link_removed:7', 'bazis_saw.onec_link_created:9']);
      version = await versionOf(id);
      expect(version).toBe(back.version);
    });

    it('decides by the whole set of candidates, however many documents of other series share the number', async () => {
      const pc = await agent('bazis2');
      const id = (await put(pc, '600', 1, F1)).ack.erpOrderId as string;
      const ref = await doc('Рас-600', day);
      // Sixty newer documents of another series with the same number: the only fitting one is not cut off.
      await q(`INSERT INTO onec_documents SELECT 1, 'customer_order', gen_random_uuid(), 'МДФ-600', $1::date, true, false, 'ТОО Тест', 1, 'KZT' FROM generate_series(1, 60)`, [day]);
      await q(`UPDATE onec_documents SET doc_date = doc_date - 5 WHERE onec_ref_key = $1`, [ref]);
      expect(await matcher.runPass('test')).toMatchObject({ changed: 1 });
      expect(await links(id)).toEqual([{ kind: 'linked', origin: 'auto', ref, removed: null }]);
      expect(await onec.candidatesOf(600, day)).toHaveLength(50);
    });

    it('a person cannot link a 1C order that is no longer alive', async () => {
      const pc = await agent('bazis2');
      const id = Number((await put(pc, '610', 1, F1)).ack.erpOrderId);
      const version = await versionOf(id);
      for (const state of [`deleted_in_onec = true`, `missing_in_source_at = now()`, `load_conflict = '{}'::jsonb`]) {
        const ref = await doc('МДФ-610', day);
        await q(`UPDATE onec_documents SET ${state} WHERE onec_ref_key = $1`, [ref]);
        expect(await failure(matcher.linkManually(id, { sourceId: 1, refKey: ref, version }, user))).toBe('BAZIS_SAW_ONEC_DOCUMENT_UNKNOWN');
      }
      expect(await links(id)).toEqual([]);
      expect(await scalar(`SELECT count(*) AS n FROM audit_log WHERE event LIKE 'bazis_saw.%onec%'`)).toBe(0);
      expect(await versionOf(id)).toBe(version);
    });

    it('a pass asked for while one is running is followed by one more', async () => {
      const first = matcher.runPass('test');
      const joined = matcher.runPass('test');
      expect(joined).toBe(first);
      await first;
      expect((matcher as unknown as { followTimer: unknown }).followTimer).not.toBeNull();
      matcher.onModuleDestroy();
    });

    it('a merge that closes the automatic link of the copy says so in the audit and the outbox', async () => {
      const intake = await agent('bazis2');
      const workshop = await agent('bazis6-muka4', { newWorkshop: true });
      const copy = (await put(workshop, '620', 1, F1)).ack.erpOrderId as string;
      await doc('Распил-620', day);
      await matcher.runPass('test');
      expect((await links(copy))[0]).toMatchObject({ origin: 'auto', removed: null });
      const original = await put(intake, '620', 1, F1);
      if (String(original.ack.erpOrderId) !== copy) {
        expect((await links(copy))[0]).toMatchObject({ removed: 'merged' });
        expect(await scalar(`SELECT count(*) AS n FROM outbox_events WHERE event_type = 'bazis_saw.onec_unlinked' AND payload_json->>'reason' = 'merged'`)).toBe(1);
        expect(await scalar(`SELECT count(*) AS n FROM audit_log WHERE event = 'bazis_saw.onec_link_removed' AND metadata_json->>'reason' = 'merged'`)).toBe(1);
      } else {
        // The original joined the order of the copy: its link stays where it is.
        expect((await links(copy))[0]).toMatchObject({ removed: null });
      }
    });

    it('the card shows the linked 1C order, and the candidates of an order that waits', async () => {
      const pc = await agent('bazis2');
      const id = Number((await put(pc, '950', 1, F1)).ack.erpOrderId);
      await doc('Рас-950', day);
      await doc('М Рас-950', day);
      await doc('МДФ-950', day);
      const found = await onec.candidatesOf(950, day);
      expect(found.map((item) => item.number).sort()).toEqual(['М Рас-950', 'МДФ-950', 'Рас-950']);
      expect((await onec.search('рас-95')).map((item) => item.number).sort()).toEqual(['М Рас-950', 'Рас-950']);
      await q(`UPDATE onec_documents SET deleted_in_onec = true WHERE number = 'М Рас-950'`);
      await matcher.runPass('test');
      const card = (await reads.card(id, true))! as { onec: Record<string, unknown> };
      expect(card.onec).toMatchObject({ kind: 'linked', origin: 'auto', number: 'Рас-950', counterpartyName: 'ТОО Тест', numberChanged: false, linkedBy: 'Сопоставление с 1С' });
      expect((await reads.card(id, false) as { onec: Record<string, unknown> }).onec.amount).toBeUndefined();
    });
  });
});
