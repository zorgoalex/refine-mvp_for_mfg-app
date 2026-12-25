import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DatabaseService } from '../../database/database.service';
import { ClientCounterpartyAutolinkRepository, type AutolinkCandidate } from './client-counterparty-autolink.repository';

const databaseUrl = process.env.TEST_DATABASE_URL;
const ROBOT = 50;
let robotPermissions: string[] = ['clients.update', 'clients.onec_data.view'];
let robotActive = true;
let robotService = true;
// The snapshot of the service account on its service role (migration 310): the backend maps no login role to it.
const permissionsService = {
  loadUserAuthorization: async () => ({
    userId: String(ROBOT), username: 'client_autolink_service', isActive: robotActive, isServiceAccount: robotService,
    role: null, roleId: 33, roleCode: 'client_autolink_service', roleIsActive: true, permissions: robotPermissions,
    scopes: {}, scopeSets: {}, version: 1,
  }),
};
const REF = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SERIES = 'Ф25';

/** Automatic client ↔ 1C counterparty links (plan spec_erp/plans/client-onec-autolink/2026-12-06-…). */
describe.skipIf(!databaseUrl)('automatic client ↔ 1C counterparty links (PostgreSQL, isolated schema)', () => {
  const schema = `e2e_client_autolink_${randomUUID().replaceAll('-', '')}`;
  let pool: Pool;
  let client: PoolClient;
  let repo: ClientCounterpartyAutolinkRepository;
  const q = <T extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []) => client.query<T>(text, params);
  const counterparty = (ref: string, name: string) =>
    q(`INSERT INTO onec_etl_mirror_rows(source_id, entity_code, source_key, data) VALUES (1, 'counterparties', $1, $2)`,
      [ref, JSON.stringify({ Ref_Key: ref, Description: name })]);
  const cpPhone = (ref: string, value: string, line = 1) =>
    q(`INSERT INTO onec_etl_mirror_rows(source_id, entity_code, source_key, data) VALUES (1, 'counterparty_phones', $1, $2)`,
      [`${ref}:${line}`, JSON.stringify({ Ref_Key: ref, LineNumber: String(line), 'Представление': value })]);
  const erpClient = async (id: number, name: string, phone?: string) => {
    await q('INSERT INTO clients(client_id, client_name) VALUES ($1, $2)', [id, name]);
    if (phone) await q('INSERT INTO client_phones(client_id, phone_number) VALUES ($1, $2)', [id, phone]);
  };
  const order = (id: number, clientId: number, name: string, amount: number, area: number) =>
    q(`INSERT INTO orders(order_id, client_id, order_name, order_date, final_amount, total_area) VALUES ($1, $2, $3, current_date, $4, $5)`,
      [id, clientId, name, amount, area]);
  const onecOrder = async (id: number, ref: string, number: string, amount: number, lines: Array<{ unit: string | null; name: string; qty: number }>) => {
    await q(`INSERT INTO onec_documents(onec_document_id, source_id, doc_kind, onec_ref_key, number, doc_date, counterparty_ref_key, amount)
             VALUES ($1, 1, 'customer_order', gen_random_uuid(), $2, current_date, $3::uuid, $4)`, [id, number, ref, amount]);
    let n = 1;
    for (const line of lines) {
      await q(`INSERT INTO onec_document_lines(onec_document_id, line_no, line_section, unit_code, unit_name, quantity) VALUES ($1, $2, 'goods', $3, $4, $5)`,
        [id, n, line.unit, line.name, line.qty]);
      n += 1;
    }
  };
  const run = async () => repo.candidates(SERIES);
  const find = (list: AutolinkCandidate[], clientId: number) => list.find((pair) => pair.clientId === clientId);

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    pool.on('connect', (connection) => { void connection.query(`SET search_path="${schema}",public`); });
    client = await pool.connect();
    await q(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await q(`SET search_path="${schema}",public`);
    await q(`CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public; CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA public`);
    await q(`CREATE TABLE permissions_state(id boolean PRIMARY KEY, version integer NOT NULL, updated_at timestamptz);
      INSERT INTO permissions_state VALUES (true, 1, now());
      CREATE TABLE users(user_id bigint PRIMARY KEY, username citext);
      INSERT INTO users VALUES (50, 'autolink-service'), (11, 'person');
      CREATE TABLE audit_log(audit_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),event text NOT NULL,entity_type text,entity_id text,
        user_id bigint, username text,role_code text,role text,request_id text NOT NULL,source text,related_order_id bigint,related_client_id bigint,
        related_payment_id bigint, related_production_event_id bigint,related_deadline_id bigint,related_user_id bigint,status_field text,status_id bigint,
        status_name text,status_code text, stage_code text,before_json jsonb,after_json jsonb,diff_json jsonb,metadata_json jsonb,
        created_at timestamptz DEFAULT clock_timestamp());
      CREATE TABLE audit_log_related_entity(audit_id uuid NOT NULL,entity_type text NOT NULL,entity_id bigint NOT NULL,PRIMARY KEY(audit_id,entity_type,entity_id));
      -- ERP → 1C writes hold a client (plan 1c-agent R8 §6): only the columns the reservation reads.
      CREATE TABLE onec_write_intents(intent_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), entity_type text NOT NULL, entity_id bigint NOT NULL, state text NOT NULL);
      CREATE TABLE clients(client_id bigint PRIMARY KEY, client_name citext NOT NULL UNIQUE, ref_key_1c uuid, edited_by bigint, is_active boolean NOT NULL DEFAULT true);
      CREATE UNIQUE INDEX idx_clients__ref_key_1c ON clients(ref_key_1c) WHERE ref_key_1c IS NOT NULL;
      CREATE TABLE client_phones(phone_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, client_id bigint NOT NULL, phone_number text NOT NULL);
      CREATE TABLE onec_etl_mirror_rows(source_id bigint, entity_code text, source_key text, deleted boolean NOT NULL DEFAULT false,
        data jsonb NOT NULL, missing_in_source_at timestamptz);
      CREATE TABLE onec_etl_entity_state(source_id bigint NOT NULL, entity_code text NOT NULL, revoked_at timestamptz, snapshot_version timestamptz,
        PRIMARY KEY(source_id, entity_code));
      CREATE TABLE client_contacts(contact_id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, client_id bigint NOT NULL, kind text NOT NULL,
        value_normalized text NOT NULL, origin text NOT NULL DEFAULT 'erp', onec_source_id bigint);
      CREATE TABLE party_contact_versions(party_kind text, party_id bigint, version integer NOT NULL, updated_at timestamptz DEFAULT now(), PRIMARY KEY (party_kind, party_id));
      CREATE TABLE party_onec_profiles(party_kind text, party_id bigint, source_id bigint NOT NULL, ref_key_1c uuid NOT NULL, PRIMARY KEY (party_kind, party_id));
      CREATE TABLE outbox_events(outbox_event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_type text NOT NULL, aggregate_type text NOT NULL,
        aggregate_id text NOT NULL, payload_json jsonb NOT NULL, idempotency_key text UNIQUE);
      CREATE TABLE orders(order_id bigint PRIMARY KEY, client_id bigint, order_name text NOT NULL, order_date date NOT NULL,
        delete_flag boolean NOT NULL DEFAULT false, order_kind text NOT NULL DEFAULT 'production_order',
        legacy_duplicate_name_exempt boolean NOT NULL DEFAULT false, final_amount numeric(14,2), total_area numeric(12,3));
      CREATE TABLE onec_documents(onec_document_id bigint PRIMARY KEY, source_id bigint NOT NULL, doc_kind text NOT NULL, onec_ref_key uuid NOT NULL,
        number text NOT NULL, doc_date date NOT NULL, counterparty_ref_key uuid, amount numeric(14,2), deleted_in_onec boolean NOT NULL DEFAULT false);
      CREATE TABLE onec_document_lines(onec_document_line_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, onec_document_id bigint NOT NULL,
        line_no integer NOT NULL, line_section text NOT NULL, unit_code text, unit_name text, quantity numeric, removed_in_onec_at timestamptz);
      CREATE TABLE order_onec_order_links(link_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, source_id bigint NOT NULL, onec_order_ref_key uuid NOT NULL,
        order_id bigint, removed_at timestamptz);
      CREATE OR REPLACE FUNCTION normalize_order_name(value text) RETURNS text LANGUAGE sql IMMUTABLE AS $f$ SELECT lower(btrim(value)) $f$;`);
    const database = {
      isConfigured: true,
      query: <T extends QueryResultRow = QueryResultRow>(text: string, params: readonly unknown[] = []) => pool.query<T>(text, [...params]),
      transaction: async <T>(handler: (tx: unknown) => Promise<T>, options: { isolation?: string } = {}) => {
        const connection = await pool.connect();
        try {
          await connection.query(`SET search_path="${schema}",public`);
          await connection.query(options.isolation === 'serializable' ? 'BEGIN ISOLATION LEVEL SERIALIZABLE' : 'BEGIN');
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
    repo = new ClientCounterpartyAutolinkRepository(database, permissionsService as never);
  }, 60_000);

  afterAll(async () => {
    if (client) {
      try { await q(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { client.release(); }
    }
    await pool?.end();
  });

  beforeEach(async () => {
    robotPermissions = ['clients.update', 'clients.onec_data.view'];
    robotActive = true;
    robotService = true;
    await q(`DELETE FROM onec_etl_entity_state; INSERT INTO onec_etl_entity_state VALUES (1, 'counterparties', NULL, now()), (1, 'counterparty_phones', NULL, now());
      DELETE FROM audit_log_related_entity; DELETE FROM audit_log; DELETE FROM outbox_events; DELETE FROM onec_etl_mirror_rows;
      DELETE FROM onec_document_lines; DELETE FROM onec_documents; DELETE FROM order_onec_order_links; DELETE FROM orders;
      DELETE FROM client_phones; DELETE FROM clients`);
  });

  it('name and phone together link; name alone or phone alone does not; the link is audited as automatic with an outbox event', async () => {
    await erpClient(1, 'Тест Айдын Адилов', '+7 (701) 555-01-01');
    await erpClient(2, 'Тест Только Имя');
    await counterparty(REF(1), 'Тест Айдын Адилов');
    await cpPhone(REF(1), '8 701 555 01 01');
    await counterparty(REF(2), 'Тест Только Имя');
    const list = await run();
    expect(list.map((pair) => pair.clientId)).toEqual([1]);
    expect(find(list, 1)!.reasons).toEqual(['name', 'phone']);
    expect(await repo.autoLink(find(list, 1)!, SERIES, ROBOT, 'pass-1')).toBe('linked');
    expect((await q<{ ref: string }>('SELECT lower(ref_key_1c::text) AS ref FROM clients WHERE client_id = 1')).rows[0].ref).toBe(REF(1));
    const audit = (await q<{ event: string; metadata_json: Record<string, unknown>; request_id: string }>('SELECT event, metadata_json, request_id FROM audit_log')).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ event: 'client.counterparty_linked', request_id: 'client-autolink:pass-1:1' });
    expect(audit[0].metadata_json).toMatchObject({ via: 'auto', reasons: ['name', 'phone'], passId: 'pass-1', orderEvidence: [] });
    expect(JSON.stringify(audit[0].metadata_json)).not.toContain('5550101');
    const outbox = (await q<{ event_type: string }>('SELECT event_type FROM outbox_events')).rows;
    expect(outbox).toEqual([{ event_type: 'client.counterparty_auto_linked' }]);
    // A repeat finds nothing: the client is linked.
    expect(await run()).toEqual([]);
  });

  it('a write of the client into 1C holds it: the pass leaves the pair (stale), nothing is linked or audited', async () => {
    await erpClient(1, 'Тест Айдын Адилов', '+7 (701) 555-01-01');
    await counterparty(REF(1), 'Тест Айдын Адилов');
    await cpPhone(REF(1), '8 701 555 01 01');
    const pair = find(await run(), 1)!;
    for (const state of ['in_flight', 'outcome_unknown', 'needs_reconciliation']) {
      await q(`DELETE FROM onec_write_intents; INSERT INTO onec_write_intents (entity_type, entity_id, state) VALUES ('client', 1, '${state}')`);
      expect(await repo.autoLink(pair, SERIES, ROBOT, 'pass-held')).toBe('stale');
    }
    await q(`DELETE FROM onec_write_intents; INSERT INTO onec_write_intents (entity_type, entity_id, state) VALUES ('client', 1, 'failed_final')`);
    expect((await q<{ ref: string | null }>('SELECT ref_key_1c AS ref FROM clients WHERE client_id = 1')).rows[0].ref).toBeNull();
    expect((await q('SELECT 1 FROM audit_log')).rows).toHaveLength(0);
    // a finished write does not hold
    expect(await repo.autoLink(pair, SERIES, ROBOT, 'pass-free')).toBe('linked');
    await q('DELETE FROM onec_write_intents');
  });

  it('the order signal needs the series rule, the exact amount and the exact m² area; it counts as a second signal', async () => {
    await erpClient(1, 'Тест Заказчик');
    await counterparty(REF(1), 'Тест Заказчик');
    await order(101, 1, '3160', 100000, 2.5);
    await onecOrder(201, REF(1), `${SERIES}-3160`, 100000, [{ unit: 'm2', name: 'м2', qty: 2.5 }]);
    const list = await run();
    expect(find(list, 1)!.reasons).toEqual(['name', 'order']);
    expect(find(list, 1)!.orderIds).toEqual([101]);
    expect(await repo.autoLink(find(list, 1)!, SERIES, ROBOT, 'pass-2')).toBe('linked');
    const related = (await q<{ entity_type: string; entity_id: string }>('SELECT entity_type, entity_id FROM audit_log_related_entity ORDER BY entity_type')).rows;
    expect(related.map((row) => `${row.entity_type}:${row.entity_id}`)).toEqual(['client:1', 'onec_document:201', 'order:101']);
    const metadata = (await q<{ metadata_json: { orderEvidence: unknown[] } }>('SELECT metadata_json FROM audit_log')).rows[0].metadata_json;
    expect(metadata.orderEvidence).toEqual([{ orderId: 101, onecDocumentId: 201, amount: 100000, area: 2.5 }]);
  });

  it('the order signal fails on a different amount, a different area, an ERP area without m² lines, an unrecognised metre unit, another series', async () => {
    const cases: Array<[string, number, number, string, number, Array<{ unit: string | null; name: string; qty: number }>]> = [
      ['amount', 100000, 2.5, `${SERIES}-1`, 100001, [{ unit: 'm2', name: 'м2', qty: 2.5 }]],
      ['area', 100000, 2.5, `${SERIES}-2`, 100000, [{ unit: 'm2', name: 'м2', qty: 2.51 }]],
      ['no m2 lines', 100000, 2.5, `${SERIES}-3`, 100000, [{ unit: 'pcs', name: 'шт', qty: 3 }]],
      ['unsure unit', 100000, 2.5, `${SERIES}-4`, 100000, [{ unit: 'm2', name: 'м2', qty: 2.5 }, { unit: null, name: 'м²', qty: 1 }]],
      ['series', 100000, 2.5, 'Распил-5', 100000, [{ unit: 'm2', name: 'м2', qty: 2.5 }]],
      ['blank unit', 100000, 2.5, `${SERIES}-6`, 100000, [{ unit: 'm2', name: 'м2', qty: 2.5 }, { unit: null, name: '', qty: 3 }]],
    ];
    let n = 1;
    for (const [label, amount, area, number, onecAmount, lines] of cases) {
      await erpClient(n, `Тест ${label}`);
      await counterparty(REF(n), `Тест ${label}`);
      await order(100 + n, n, String(n), amount, area);
      await onecOrder(200 + n, REF(n), number, onecAmount, lines);
      n += 1;
    }
    expect(await run()).toEqual([]);
  });

  it('ambiguity both ways stops the link: a second client with the same phone, a second counterparty with the same name', async () => {
    await erpClient(1, 'Тест Один', '87015550101');
    await erpClient(2, 'Тест Другой', '87015550101');
    await counterparty(REF(1), 'Тест Один');
    await cpPhone(REF(1), '87015550101');
    expect(await run()).toEqual([]);
    await q('DELETE FROM client_phones WHERE client_id = 2');
    await counterparty(REF(2), 'Тест Один');
    expect(await run()).toEqual([]);
  });

  it('never against a person: a client a person unlinked, and a counterparty a person replaced on another client, stay out', async () => {
    await erpClient(1, 'Тест Снятый', '87015550101');
    await counterparty(REF(1), 'Тест Снятый');
    await cpPhone(REF(1), '87015550101');
    await q(`INSERT INTO audit_log(event, entity_type, entity_id, request_id, before_json, after_json, metadata_json)
             VALUES ('client.counterparty_unlinked', 'client', '1', 'r', '{"refKey1c":"${REF(9)}"}', '{"refKey1c":null}', '{"via":"card"}')`);
    expect(await run()).toEqual([]);
    await q('DELETE FROM audit_log');
    await q(`INSERT INTO audit_log(event, entity_type, entity_id, request_id, before_json, after_json, metadata_json)
             VALUES ('client.counterparty_linked', 'client', '7', 'r', '{"refKey1c":"${REF(1)}"}', '{"refKey1c":"${REF(8)}"}', '{"via":"card"}')`);
    expect(await run()).toEqual([]);
    // An automatic link that a person did not touch blocks nothing.
    await q(`UPDATE audit_log SET metadata_json = '{"via":"auto"}'`);
    expect((await run()).map((pair) => pair.clientId)).toEqual([1]);
  });

  it('a revoked phone snapshot is not evidence', async () => {
    await erpClient(1, 'Тест Телефон', '87015550101');
    await counterparty(REF(1), 'Тест Телефон');
    await cpPhone(REF(1), '87015550101');
    expect(await run()).toHaveLength(1);
    await q(`UPDATE onec_etl_entity_state SET revoked_at = now() WHERE entity_code = 'counterparty_phones'`);
    expect(await run()).toEqual([]);
  });

  it('the write decides again: a pair that changed after the read is stale (person linked, second candidate, busy document row)', async () => {
    await erpClient(1, 'Тест Перепроверка', '87015550101');
    await counterparty(REF(1), 'Тест Перепроверка');
    await cpPhone(REF(1), '87015550101');
    let [pair] = await run();
    await q(`UPDATE clients SET ref_key_1c = '${REF(5)}' WHERE client_id = 1`);
    expect(await repo.autoLink(pair, SERIES, ROBOT, 'p')).toBe('stale');
    await q('UPDATE clients SET ref_key_1c = NULL WHERE client_id = 1');

    [pair] = await run();
    await erpClient(2, 'Тест Соперник', '87015550101');
    expect(await repo.autoLink(pair, SERIES, ROBOT, 'p')).toBe('stale');
    await q('DELETE FROM client_phones WHERE client_id = 2; DELETE FROM clients WHERE client_id = 2');

    await order(101, 1, '77', 5000, 0);
    await onecOrder(201, REF(1), `${SERIES}-77`, 5000, [{ unit: 'pcs', name: 'шт', qty: 1 }]);
    [pair] = await run();
    expect(pair.reasons).toEqual(['name', 'order', 'phone']);
    const holder = await pool.connect();
    try {
      await holder.query(`SET search_path="${schema}",public`);
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM onec_documents WHERE onec_document_id = 201 FOR UPDATE');
      expect(await repo.autoLink(pair, SERIES, ROBOT, 'p')).toBe('stale');
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    expect(await repo.autoLink(pair, SERIES, ROBOT, 'p')).toBe('linked');
  }, 30_000);

  it('a writer of a decision input in progress makes the pair stale (no ambiguity can appear before the commit)', async () => {
    await erpClient(1, 'Тест Замороженный', '87015550101');
    await counterparty(REF(1), 'Тест Замороженный');
    await cpPhone(REF(1), '87015550101');
    const [pair] = await run();
    await erpClient(2, 'Тест Конкурент');
    const writer = await pool.connect();
    try {
      await writer.query(`SET search_path="${schema}",public`);
      await writer.query('BEGIN');
      // The competitor gets the phone of the counterparty in a transaction still running.
      await writer.query("INSERT INTO client_phones(client_id, phone_number) VALUES (2, '87015550101')");
      expect(await repo.autoLink(pair, SERIES, ROBOT, 'p')).toBe('stale');
      await writer.query('COMMIT');
    } finally {
      writer.release();
    }
    // After the competitor's commit the pair is ambiguous: nothing to link.
    expect(await run()).toEqual([]);
    expect((await q('SELECT 1 FROM clients WHERE ref_key_1c IS NOT NULL')).rows).toHaveLength(0);
  }, 30_000);

  it('a manual link command holding the counterparty key is never blocked by the autolink: the autolink yields', async () => {
    await erpClient(1, 'Тест Ручной', '87015550101');
    await counterparty(REF(1), 'Тест Ручной');
    await cpPhone(REF(1), '87015550101');
    const [pair] = await run();
    const manual = await pool.connect();
    try {
      await manual.query(`SET search_path="${schema}",public`);
      await manual.query('BEGIN');
      // setLink order: the counterparty key first, then the client row.
      await manual.query("SELECT pg_advisory_xact_lock(hashtextextended('client-counterparty:' || $1, 0))", [REF(1)]);
      expect(await repo.autoLink(pair, SERIES, ROBOT, 'p')).toBe('stale');
      // The manual command goes on and commits without waiting for anything left by the autolink.
      await manual.query("UPDATE clients SET ref_key_1c = $1::uuid WHERE client_id = 1", [REF(1)]);
      await manual.query('COMMIT');
    } finally {
      manual.release();
    }
    expect((await q<{ ref: string }>('SELECT lower(ref_key_1c::text) AS ref FROM clients WHERE client_id = 1')).rows[0].ref).toBe(REF(1));
  }, 30_000);

  it('a writer of several inputs (a merge: orders, then phones) is never caught in a cycle: the autolink yields at once', async () => {
    await erpClient(1, 'Тест Слияние', '87015550101');
    await counterparty(REF(1), 'Тест Слияние');
    await cpPhone(REF(1), '87015550101');
    await order(101, 1, '90', 1000, 0);
    const [pair] = await run();
    const merge = await pool.connect();
    try {
      await merge.query(`SET search_path="${schema}",public`);
      await merge.query('BEGIN');
      await merge.query('UPDATE orders SET final_amount = final_amount WHERE order_id = 101');
      const started = Date.now();
      expect(await repo.autoLink(pair, SERIES, ROBOT, 'p')).toBe('stale');
      expect(Date.now() - started).toBeLessThan(2_000);
      // The merge goes on to the phones and commits without waiting for the autolink.
      await merge.query("INSERT INTO client_phones(client_id, phone_number) VALUES (1, '87770000000')");
      await merge.query('COMMIT');
    } finally {
      merge.release();
    }
  }, 30_000);

  it('the rights are read inside the command: an inactive account, a lost right or a person\'s account writes nothing', async () => {
    await erpClient(1, 'Тест Права', '87015550101');
    await counterparty(REF(1), 'Тест Права');
    await cpPhone(REF(1), '87015550101');
    const [pair] = await run();
    robotPermissions = ['clients.update'];
    expect(await repo.autoLink(pair, SERIES, ROBOT, 'p')).toBe('forbidden');
    robotPermissions = ['clients.update', 'clients.onec_data.view'];
    robotActive = false;
    expect(await repo.autoLink(pair, SERIES, ROBOT, 'p')).toBe('forbidden');
    robotActive = true;
    robotService = false;
    expect(await repo.autoLink(pair, SERIES, ROBOT, 'p')).toBe('forbidden');
    expect((await q('SELECT 1 FROM clients WHERE ref_key_1c IS NOT NULL')).rows).toHaveLength(0);
  });
});
