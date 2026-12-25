import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DatabaseService } from '../../database/database.service';
import { ClientFromCounterpartyRepository, visibleTo, type CreationCandidate } from './client-counterparty-creation.repository';

const databaseUrl = process.env.TEST_DATABASE_URL;
const REF = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SERIES = 'Ф25';
const WINDOW = ['clients.view', 'clients.create', 'clients.update', 'clients.onec_data.view', 'bazis_saw_orders.view', 'orders.view'];
const allOrders = { scopes: { orders: { view: 'all' } }, scopeSets: { orders: { view: ['all'] } } };
const PERSON = { userId: '11', username: 'person', isActive: true, isServiceAccount: false, role: 'manager', roleId: 10, roleCode: 'manager', roleIsActive: true,
  permissions: WINDOW, ...allOrders, version: 1 };
const ROBOT = { ...PERSON, userId: '50', username: 'client_autolink_service', isServiceAccount: true, role: null, roleId: 33, roleCode: 'client_autolink_service',
  permissions: ['clients.view', 'clients.create', 'clients.update', 'clients.onec_data.view'], scopes: {}, scopeSets: {} };
let person: Record<string, unknown> = PERSON;
let robot: Record<string, unknown> = ROBOT;
const permissionsService = { loadUserAuthorization: async (id: string | number) => (Number(id) === 50 ? robot : person) };

/** Clients of ERP from 1C counterparties (plan spec_erp/plans/client-onec-autocreate/2026-12-23-…): the list, its groups and the commands. */
describe.skipIf(!databaseUrl)('clients from 1C counterparties (PostgreSQL, isolated schema)', () => {
  const schema = `e2e_client_creation_${randomUUID().replaceAll('-', '')}`;
  let pool: Pool;
  let client: PoolClient;
  let repo: ClientFromCounterpartyRepository;
  let nextId = 1;
  /** What another process does between two statements of a transaction. */
  let afterQuery: ((text: string) => Promise<void>) | null = null;
  const q = <T extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []) => client.query<T>(text, params);

  const catalogue = (ref: string, name: string, extra: Record<string, unknown> = {}) =>
    q(`INSERT INTO onec_etl_mirror_rows(source_id, entity_code, source_key, data) VALUES (1, 'counterparties', $1, $2)`,
      [ref, JSON.stringify({ Ref_Key: ref, Description: name, 'Покупатель': 'true', 'ВидКонтрагента': 'ФизическоеЛицо', ...extra })]);
  /** A saw order linked to a 1C order of the counterparty. */
  const sawOrder = async (ref: string, number = '777', saw: { merged?: number; removed?: boolean } = {}) => {
    const id = nextId; nextId += 1;
    await q(`INSERT INTO onec_documents(onec_document_id, source_id, doc_kind, onec_ref_key, number, doc_date, counterparty_ref_key)
             VALUES ($1, 1, 'customer_order', $2::uuid, $3, current_date, $4::uuid)`, [id, REF(100_000 + id), number, ref]);
    await q('INSERT INTO bazis_saw_orders(bazis_saw_order_id, order_date, merged_into_order_id) VALUES ($1, current_date, $2)', [id, saw.merged ?? null]);
    await q(`INSERT INTO bazis_saw_order_onec_links(bazis_saw_order_id, kind, source_id, onec_ref_key, removed_at) VALUES ($1, 'linked', 1, $2::uuid, $3)`,
      [id, REF(100_000 + id), saw.removed ? new Date() : null]);
    return id;
  };
  /** A counterparty of the catalogue with one saw order. */
  const counterparty = async (n: number, name: string, extra: Record<string, unknown> = {}) => { await catalogue(REF(n), name, extra); await sawOrder(REF(n)); };
  const onecPhone = (ref: string, value: string, set: 'counterparty_phones' | 'counterparty_contacts' = 'counterparty_phones') =>
    q(`INSERT INTO onec_etl_mirror_rows(source_id, entity_code, source_key, data) VALUES (1, $1, $2, $3)`,
      [set, `${ref}:${randomUUID()}`, JSON.stringify(set === 'counterparty_phones'
        ? { Ref_Key: ref, 'Представление': value } : { Ref_Key: ref, 'Тип': 'Телефон', 'НомерТелефона': value })]);
  const erpClient = async (id: number, name: string, options: { phone?: string; ref?: string; active?: boolean } = {}) => {
    await q('INSERT INTO clients(client_id, client_name, ref_key_1c, is_active) VALUES ($1, $2, $3, $4)', [id, name, options.ref ?? null, options.active ?? true]);
    if (options.phone) await q('INSERT INTO client_phones(client_id, phone_number) VALUES ($1, $2)', [id, options.phone]);
  };
  const audit = (event: string, before: string | null, after: string | null, via: string, clientId = 0) =>
    q(`INSERT INTO audit_log(entity_id, event, before_json, after_json, metadata_json) VALUES ($1, $2, $3, $4, $5)`,
      [String(clientId), event, JSON.stringify({ refKey1c: before }), JSON.stringify({ refKey1c: after }), JSON.stringify({ via })]);
  const list = async () => (await repo.list(SERIES)).candidates;
  const one = async (n: number): Promise<CreationCandidate> => {
    const found = (await list()).find((row) => row.refKey1c === REF(n));
    if (!found) throw new Error(`counterparty ${n} is not in the list`);
    return found;
  };
  const reasons = (row: CreationCandidate) => row.clients.map((item) => [item.clientId, item.reasons]);

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 5 });
    pool.on('connect', (connection) => { void connection.query(`SET search_path="${schema}",public`); });
    client = await pool.connect();
    await q(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await q(`SET search_path="${schema}",public`);
    await q(`CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA public; CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public`);
    await q(`
      CREATE TABLE permissions_state(id boolean PRIMARY KEY, version integer NOT NULL, updated_at timestamptz);
      INSERT INTO permissions_state VALUES (true, 1, now());
      CREATE TABLE users(user_id bigint PRIMARY KEY, username citext);
      INSERT INTO users VALUES (50, 'client_autolink_service'), (11, 'person');
      CREATE TABLE audit_log(audit_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event text NOT NULL, entity_type text, entity_id text,
        user_id bigint, username text, role_code text, role text, request_id text, source text, related_order_id bigint, related_client_id bigint,
        related_payment_id bigint, related_production_event_id bigint, related_deadline_id bigint, related_user_id bigint, status_field text, status_id bigint,
        status_name text, status_code text, stage_code text, before_json jsonb, after_json jsonb, diff_json jsonb, metadata_json jsonb,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp());
      CREATE TABLE audit_log_related_entity(audit_id uuid NOT NULL, entity_type text NOT NULL, entity_id bigint NOT NULL, PRIMARY KEY(audit_id, entity_type, entity_id));
      CREATE TABLE outbox_events(outbox_event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_type text NOT NULL, aggregate_type text NOT NULL,
        aggregate_id text NOT NULL, payload_json jsonb NOT NULL, idempotency_key text UNIQUE);
      CREATE TABLE client_contacts(contact_id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, client_id bigint NOT NULL, kind text NOT NULL,
        value_normalized text NOT NULL, origin text NOT NULL DEFAULT 'erp', onec_source_id bigint);
      CREATE TABLE party_contact_versions(party_kind text, party_id bigint, version integer NOT NULL, updated_at timestamptz DEFAULT now(), PRIMARY KEY (party_kind, party_id));
      CREATE TABLE party_onec_profiles(party_kind text, party_id bigint, source_id bigint NOT NULL, ref_key_1c uuid NOT NULL, PRIMARY KEY (party_kind, party_id));
      CREATE TABLE clients(client_id bigint GENERATED BY DEFAULT AS IDENTITY (START WITH 1000) PRIMARY KEY, client_name citext NOT NULL, ref_key_1c uuid,
        is_active boolean NOT NULL DEFAULT true, person_type text, created_by bigint, edited_by bigint, CONSTRAINT uq_clients_client_name UNIQUE (client_name));
      CREATE UNIQUE INDEX idx_clients__ref_key_1c ON clients(ref_key_1c) WHERE ref_key_1c IS NOT NULL;
      CREATE TABLE client_merge_redirects(merged_client_id bigint PRIMARY KEY, survivor_id bigint NOT NULL);
      CREATE TABLE client_phones(phone_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, client_id bigint NOT NULL, phone_number text NOT NULL);
      CREATE TABLE onec_write_intents(intent_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), entity_type text NOT NULL, entity_id bigint NOT NULL, state text NOT NULL,
        source_id bigint NOT NULL DEFAULT 1, approved_payload jsonb NOT NULL DEFAULT '{}', result_code text, result_ref uuid, result_facts jsonb);
      CREATE TABLE onec_etl_mirror_rows(source_id bigint, entity_code text, source_key text, deleted boolean NOT NULL DEFAULT false,
        data jsonb NOT NULL, missing_in_source_at timestamptz);
      CREATE TABLE onec_etl_entity_state(source_id bigint NOT NULL, entity_code text NOT NULL, revoked_at timestamptz, snapshot_version timestamptz,
        last_status text DEFAULT 'done', last_completeness text DEFAULT 'verified', last_snapshot_at timestamptz DEFAULT now(), snapshot_rejected_reason text,
        last_run_id uuid DEFAULT '00000000-0000-4000-8000-000000000001', last_full_run_id uuid DEFAULT '00000000-0000-4000-8000-000000000001',
        PRIMARY KEY(source_id, entity_code));
      CREATE TABLE orders(order_id bigint PRIMARY KEY, client_id bigint, order_name text NOT NULL, order_date date NOT NULL DEFAULT current_date,
        delete_flag boolean NOT NULL DEFAULT false, order_kind text NOT NULL DEFAULT 'production_order', legacy_duplicate_name_exempt boolean NOT NULL DEFAULT false);
      CREATE TABLE onec_documents(onec_document_id bigint PRIMARY KEY, source_id bigint NOT NULL, doc_kind text NOT NULL, onec_ref_key uuid NOT NULL,
        number text NOT NULL, doc_date date NOT NULL, counterparty_ref_key uuid, deleted_in_onec boolean NOT NULL DEFAULT false,
        missing_in_source_at timestamptz, load_conflict text);
      CREATE TABLE order_onec_order_links(link_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, source_id bigint NOT NULL, onec_order_ref_key uuid NOT NULL,
        order_id bigint, removed_at timestamptz);
      CREATE TABLE bazis_saw_orders(bazis_saw_order_id bigint PRIMARY KEY, order_date date, merged_into_order_id bigint);
      CREATE TABLE bazis_saw_order_onec_links(bazis_saw_order_id bigint NOT NULL, kind text NOT NULL, source_id bigint, onec_ref_key uuid, removed_at timestamptz);
      CREATE OR REPLACE FUNCTION normalize_order_name(value text) RETURNS text LANGUAGE sql IMMUTABLE AS $f$ SELECT lower(btrim(value)) $f$;`);
    const database = {
      isConfigured: true,
      query: <T extends QueryResultRow = QueryResultRow>(text: string, params: readonly unknown[] = []) => pool.query<T>(text, [...params]),
      transaction: async <T>(handler: (tx: unknown) => Promise<T>, options: { isolation?: string } = {}) => {
        const connection = await pool.connect();
        try {
          await connection.query(`SET search_path="${schema}",public`);
          await connection.query(`BEGIN${options.isolation ? ` ISOLATION LEVEL ${options.isolation.toUpperCase()}` : ''}`);
          try {
            const value = await handler({ query: async <R extends QueryResultRow = QueryResultRow>(text: string, params: readonly unknown[] = []) => {
              const answer = await connection.query<R>(text, [...params]);
              await afterQuery?.(text);
              return answer;
            } });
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
    repo = new ClientFromCounterpartyRepository(database, permissionsService as never);
  }, 60_000);

  afterAll(async () => {
    if (client) {
      try { await q(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { client.release(); }
    }
    await pool?.end();
  });

  beforeEach(async () => {
    person = { ...PERSON };
    robot = { ...ROBOT };
    afterQuery = null;
    await q(`TRUNCATE audit_log_related_entity, outbox_events, client_contacts, party_contact_versions, party_onec_profiles, onec_write_intents, audit_log, clients, client_merge_redirects, client_phones, onec_etl_mirror_rows, onec_etl_entity_state, orders, onec_documents,
      order_onec_order_links, bazis_saw_orders, bazis_saw_order_onec_links`);
    await q(`INSERT INTO onec_etl_entity_state VALUES (1, 'counterparties', NULL, NULL), (1, 'counterparty_phones', NULL, now()), (1, 'counterparty_contacts', NULL, now()), (1, 'erp_keys', NULL, NULL)`);
  });

  it('only free counterparties of live saw orders that are in the catalogue', async () => {
    await counterparty(1, 'Тест Обычный Заказчик');
    await sawOrder(REF(1));
    await catalogue(REF(2), 'Тест Без Распила');
    await catalogue(REF(3), 'Тест Уже Клиент'); await sawOrder(REF(3)); await erpClient(3, 'Совсем иначе', { ref: REF(3), active: false });
    await catalogue(REF(4), 'Тест Слитый Заказ'); await sawOrder(REF(4), '1', { merged: 1 });
    await catalogue(REF(5), 'Тест Снятая Связь'); await sawOrder(REF(5), '1', { removed: true });
    await counterparty(6, 'Тест Папка', { IsFolder: 'true' });
    await counterparty(7, 'Тест Удалён', { DeletionMark: 'true' });
    await sawOrder(REF(8)); // not in the catalogue
    // a manual link outlives a 1C order that left the export or was loaded with a conflict
    for (const [n, change] of [[9, 'missing_in_source_at = now()'], [10, `load_conflict = 'x'`]] as const) {
      await catalogue(REF(n), `Тест Заказ Пропал ${n}`);
      await q(`UPDATE onec_documents SET ${change} WHERE onec_document_id = $1`, [await sawOrder(REF(n))]);
    }
    const rows = await list();
    expect(rows.map((row) => row.refKey1c)).toEqual([REF(1)]);
    expect(rows[0]).toMatchObject({ name: 'Тест Обычный Заказчик', sawOrders: 2, group: 'new', autoEligible: true, personType: 'individual', clients: [] });
  });

  it('match: name, phone of either set, BIN/IIN of a linked counterparty, an ERP order — inactive and linked clients too', async () => {
    await counterparty(1, 'ТОО «Тест Мебель»'); await erpClient(1, 'Тест Мебель', { active: false });
    await counterparty(2, 'Альфа Первая'); await onecPhone(REF(2), '8 (701) 555-01-02', 'counterparty_contacts'); await erpClient(2, 'Гамма', { phone: '+77015550102' });
    await counterparty(3, 'Бета Вторая', { 'ИдентификационныйНомер': '900101300123' });
    await catalogue(REF(30), 'Дельта', { 'ИдентификационныйНомер': '900101 300123' }); await erpClient(30, 'Омега', { ref: REF(30) });
    await catalogue(REF(4), 'Каппа Третья'); await sawOrder(REF(4), 'Ф25-1234'); await erpClient(4, 'Лямбда'); await q(`INSERT INTO orders(order_id, client_id, order_name) VALUES (1, 4, '1234')`);
    // the phone of a client's linked counterparty is the client's phone
    await counterparty(5, 'Сигма Пятая'); await onecPhone(REF(5), '77015550105');
    await catalogue(REF(50), 'Тета'); await onecPhone(REF(50), '87015550105'); await erpClient(50, 'Йота', { ref: REF(50) });
    expect(reasons(await one(1))).toEqual([[1, ['name']]]);
    expect(reasons(await one(2))).toEqual([[2, ['phone']]]);
    expect(reasons(await one(3))).toEqual([[30, ['bin']]]);
    expect(reasons(await one(4))).toEqual([[4, ['order']]]);
    expect(reasons(await one(5))).toEqual([[50, ['phone']]]);
    for (const row of await list()) expect(row).toMatchObject({ group: 'match', autoEligible: false });
    expect((await one(1)).clients[0]).toMatchObject({ isActive: false, linked: false });
    expect((await one(3)).clients[0]).toMatchObject({ linked: true });
  });

  it('a phone of a revoked snapshot is neither shown nor compared', async () => {
    await counterparty(1, 'Альфа Первая'); await onecPhone(REF(1), '87015550102'); await erpClient(2, 'Гамма', { phone: '+77015550102' });
    expect((await one(1)).group).toBe('match');
    await q(`UPDATE onec_etl_entity_state SET revoked_at = now() WHERE entity_code = 'counterparty_phones'`);
    expect(await one(1)).toMatchObject({ group: 'new', phones: [] });
  });

  it('similar: a close name, one name inside the other by whole words, other word order; Kazakh letters are letters', async () => {
    await counterparty(1, 'Ержан'); await erpClient(1, 'Ержан Мебель Астана Цех Большой');
    await counterparty(2, 'Адилов Айдын'); await erpClient(2, 'Айдын Адилов');
    await counterparty(3, 'Кухни Сарыарка'); await erpClient(3, 'Кухни Сарыарки');
    await counterparty(4, 'Ан'); await erpClient(4, 'Ан Валерий Петрович Караганда');
    await counterparty(5, 'Қанат'); await erpClient(5, 'Ғанат');
    expect((await one(1)).group).toBe('similar');
    expect(reasons(await one(2))).toEqual([[2, ['similar']]]);
    expect(reasons(await one(3))).toEqual([[3, ['similar']]]);
    expect((await one(4)).group).toBe('new'); // two letters are not searched for inside other names
    expect(reasons(await one(5)).flatMap(([, why]) => why)).not.toContain('name');
  });

  it('the ERP key: a counterparty ERP created from a client is a match; without that client only a person decides', async () => {
    const key = (sourceId: number, clientId: number, ref: string, type = 'counterparty') =>
      q(`INSERT INTO onec_etl_mirror_rows(source_id, entity_code, source_key, data) VALUES ($1, 'erp_keys', $2, $3)`,
        [sourceId, `client:${clientId}`, JSON.stringify({ ErpKey: `client:${clientId}`, ObjectType: type, Ref: ref.toUpperCase() })]);
    await counterparty(1, 'Переименован Совсем Иначе'); await key(1, 1, REF(1)); await erpClient(1, 'Гамма');
    await counterparty(2, 'Клиента Нет Больше'); await key(1, 999, REF(2));
    await counterparty(3, 'Объединённый Потом Клиент'); await key(1, 31, REF(3)); await erpClient(31, 'Дельта', { active: false }); await erpClient(32, 'Омега');
    await q('INSERT INTO client_merge_redirects VALUES (31, 32)');
    await counterparty(4, 'Ключ Другой Базы'); await key(2, 1, REF(4));
    expect(await one(1)).toMatchObject({ group: 'match', madeByErp: true, autoEligible: false });
    expect(reasons(await one(1))).toEqual([[1, ['erp_key']]]);
    expect(await one(2)).toMatchObject({ group: 'new', madeByErp: true, autoEligible: false, clients: [] });
    expect(reasons(await one(3))).toEqual([[32, ['erp_key']]]);
    expect(await one(4)).toMatchObject({ group: 'new', madeByErp: false, autoEligible: true });
  });

  it('a write of ERP into 1C that named the counterparty is the ERP key too, in any state; an unfinished one holds the row', async () => {
    const write = (clientId: number, state: string, ref: string | null, other: string | null = null) =>
      q(`INSERT INTO onec_write_intents(entity_type, entity_id, state, result_ref, result_facts) VALUES ('client', $1, $2, $3, $4)`,
        [clientId, state, ref, other ? JSON.stringify({ otherRef: other }) : null]);
    await counterparty(1, 'Имя В Учёте'); await erpClient(1, 'Гамма'); await write(1, 'needs_reconciliation', REF(1));
    await counterparty(2, 'Второй Ответ'); await erpClient(2, 'Дельта'); await write(2, 'needs_reconciliation', REF(200), REF(2).toUpperCase());
    await counterparty(3, 'Связь Снята'); await erpClient(3, 'Омега'); await write(3, 'succeeded', REF(3));
    await counterparty(4, 'Тест Равное Имя'); await erpClient(4, 'Тест Равное Имя'); await write(4, 'in_flight', null);
    await counterparty(5, 'Сам По Себе');
    expect(reasons(await one(1))).toEqual([[1, ['erp_key']]]);
    expect(await one(1)).toMatchObject({ group: 'match', heldByOnecWrite: true, autoEligible: false });
    expect(await one(2)).toMatchObject({ group: 'match', heldByOnecWrite: true });
    expect(await one(3)).toMatchObject({ group: 'match', madeByErp: true, sentByErp: false, heldByOnecWrite: false });
    expect(await one(4)).toMatchObject({ group: 'match', heldByOnecWrite: true });
    expect(await one(5)).toMatchObject({ group: 'new', heldByOnecWrite: false, autoEligible: true });
  });

  it('a match by an order is hidden from who does not see every order, and does not become «no matches»', async () => {
    await catalogue(REF(1), 'Каппа Третья'); await sawOrder(REF(1), 'Ф25-1234');
    await erpClient(1, 'Лямбда'); await erpClient(2, 'Каппа Третьяк');
    await q(`INSERT INTO orders(order_id, client_id, order_name) VALUES (1, 1, '1234')`);
    const row = await one(1);
    const user = (permissions: string[], scope: string) => ({ id: '7', username: 'u', role: 'manager', permissions,
      policyScopes: { orders: { view: scope } }, policyScopeSets: { orders: { view: [scope] } } }) as never;
    expect(visibleTo(user(['orders.view'], 'all'), row)).toEqual(row);
    for (const reader of [user([], 'all'), user(['orders.view'], 'own')]) {
      const seen = visibleTo(reader, row);
      expect(seen).toMatchObject({ group: 'match', hiddenMatch: true });
      expect(reasons(seen)).toEqual([[2, ['similar']]]);
      expect(JSON.stringify(seen)).not.toContain('Лямбда');
    }
    // another client matches by phone and is visible: something is hidden all the same
    await onecPhone(REF(1), '87015550101'); await q(`INSERT INTO client_phones(client_id, phone_number) VALUES (2, '87015550101')`);
    expect(visibleTo(user(['orders.view'], 'own'), await one(1))).toMatchObject({ hiddenMatch: true, clients: [{ clientId: 2 }] });
  });

  it('a client merged into another stands for the survivor', async () => {
    await counterparty(1, 'Тест Двойник'); await erpClient(1, 'Тест Двойник', { active: false }); await erpClient(2, 'Главный');
    await q('INSERT INTO client_merge_redirects VALUES (1, 2)');
    expect((await one(1)).clients).toMatchObject([{ clientId: 2, clientName: 'Главный', reasons: ['name'] }]);
  });

  it('automatic only: a full name or a company, a buyer, one of its kind in 1C, nobody decided', async () => {
    await counterparty(1, 'Вадим');
    await counterparty(2, 'Стройсервис', { 'ВидКонтрагента': 'ЮридическоеЛицо' });
    await counterparty(3, 'Не Покупатель', { 'Покупатель': 'false' });
    await counterparty(4, 'Парный Контрагент'); await catalogue(REF(40), 'ИП Парный Контрагент');
    await counterparty(5, 'Снят Человеком'); await audit('client.counterparty_unlinked', REF(5), null, 'card');
    await counterparty(6, 'Снят Автоматом'); await audit('client.counterparty_linked', REF(6), REF(60), 'auto');
    await counterparty(7, 'Общий Телефон'); await onecPhone(REF(7), '87015550107'); await catalogue(REF(70), 'Кто Угодно'); await onecPhone(REF(70), '87015550107');
    await counterparty(8, '');
    await counterparty(9, 'Неизвестный', { 'ВидКонтрагента': '' });
    await counterparty(10, 'А', { 'ВидКонтрагента': 'ЮридическоеЛицо' });
    await counterparty(11, `Компания ${'щ'.repeat(250)}`, { 'ВидКонтрагента': 'ЮридическоеЛицо' });
    await counterparty(12, 'Без Вида', { 'ВидКонтрагента': '' });
    const eligible = Object.fromEntries((await list()).map((row) => [Number(row.refKey1c.slice(-12)), row.autoEligible]));
    expect(eligible).toEqual({ 1: false, 2: true, 3: false, 4: false, 5: false, 6: true, 7: false, 8: false, 9: false, 10: false, 11: false, 12: false });
    expect(await one(8)).toMatchObject({ name: null, group: 'new' });
    expect(await one(4)).toMatchObject({ twinInOnec: true });
  });

  it('the decision version changes with what the person saw and only with it', async () => {
    await counterparty(1, 'Тест Обычный Заказчик');
    const before = (await one(1)).decisionVersion;
    await erpClient(9, 'Никак не связан');
    await sawOrder(REF(1));
    expect((await one(1)).decisionVersion).toBe(before);
    await erpClient(1, 'Обычный Заказчик Тест');
    const similar = (await one(1)).decisionVersion;
    expect(similar).not.toBe(before);
    // linked and unlinked meanwhile: everything looks as before, but a person decided in between
    await audit('client.counterparty_linked', null, REF(2), 'card', 1);
    expect((await one(1)).decisionVersion).not.toBe(similar);
    await q(`DELETE FROM clients WHERE client_id = 1`);
    await audit('client.counterparty_unlinked', REF(1), null, 'card');
    expect((await one(1)).decisionVersion).not.toBe(before);
  });

  it('what ERP sent to 1C counts after a rename of the client; the same key in two bases is never automatic', async () => {
    const sent = (clientId: number, state: string, payload: Record<string, unknown>, source = 1) =>
      q(`INSERT INTO onec_write_intents(entity_type, entity_id, state, approved_payload, source_id) VALUES ('client', $1, $2, $3, $4)`, [clientId, state, JSON.stringify(payload), source]);
    await counterparty(1, 'Прежнее Имя Клиента'); await erpClient(1, 'Гамма'); await sent(1, 'needs_reconciliation', { name: 'Прежнее Имя Клиента' });
    await counterparty(2, 'Совсем Другой'); await onecPhone(REF(2), '87015550102'); await erpClient(2, 'Дельта'); await sent(2, 'succeeded', { name: 'Икс', phone: '+77015550102' });
    await counterparty(3, 'Отказ Записи'); await erpClient(3, 'Омега'); await sent(3, 'failed_final', { name: 'Отказ Записи' });
    await counterparty(4, 'Чужая База'); await erpClient(4, 'Каппа'); await sent(4, 'succeeded', { name: 'Чужая База' }, 2);
    expect(await one(1)).toMatchObject({ group: 'match', heldByOnecWrite: true });
    expect(await one(2)).toMatchObject({ group: 'match', heldByOnecWrite: false, autoEligible: false, madeByErp: false, sentByErp: true });
    // an equal phone does not prove that ERP created it
    expect(reasons(await one(2))).toEqual([[2, ['erp_sent']]]);
    // «Разрешить»: a person chose a counterparty that was there before
    await counterparty(6, 'Выбран Человеком'); await erpClient(6, 'Йота');
    await q(`INSERT INTO onec_write_intents(entity_type, entity_id, state, result_code, result_ref) VALUES ('client', 6, 'succeeded', 'RESOLVED_LINKED', $1)`, [REF(6)]);
    expect(await one(6)).toMatchObject({ group: 'match', madeByErp: false, sentByErp: true, autoEligible: false });
    expect(reasons(await one(6))).toEqual([[6, ['erp_sent']]]);
    await counterparty(5, 'Клиент Удалён'); await sent(999, 'succeeded', { name: 'Клиент Удалён' });
    expect(await one(5)).toMatchObject({ group: 'new', madeByErp: false, sentByErp: true, autoEligible: false, clients: [] });
    expect(await one(3)).toMatchObject({ group: 'new', autoEligible: true });
    expect(await one(4)).toMatchObject({ group: 'new', autoEligible: true });
    await q(`INSERT INTO onec_etl_entity_state VALUES (2, 'counterparties', NULL, NULL)`);
    await q(`INSERT INTO onec_etl_mirror_rows(source_id, entity_code, source_key, data) SELECT 2, entity_code, source_key, data FROM onec_etl_mirror_rows WHERE source_key = $1`, [REF(4)]);
    expect((await list()).filter((row) => row.refKey1c === REF(4))).toMatchObject([{ keyInTwoBases: true, autoEligible: false }]);
  });

  const create = async (n: number, clientName: string | null = null) =>
    repo.create({ refKey1c: REF(n), decisionVersion: (await one(n)).decisionVersion, clientName, bulk: false }, 11, 'req-1', SERIES);
  const auto = (n: number, maxTotal = 5) => repo.autoCreate(REF(n), { passId: 'pass-1', actorUserId: 50, maxTotal }, SERIES);
  const count = async (table: string) => Number((await q<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0].n);

  it('window: creates the client with its key, audits, announces; phones of 1C stay out of the client, the audit and the event', async () => {
    await counterparty(1, 'Тест Обычный Заказчик', { 'ИдентификационныйНомер': '900101300123' }); await onecPhone(REF(1), '87015550101');
    const result = await create(1);
    expect(result).toMatchObject({ status: 'created', clientName: 'Тест Обычный Заказчик' });
    expect((await q('SELECT client_name::text, person_type, lower(ref_key_1c::text) AS ref, created_by FROM clients')).rows)
      .toEqual([{ client_name: 'Тест Обычный Заказчик', person_type: 'individual', ref: REF(1), created_by: '11' }]);
    expect(await count('client_phones')).toBe(0);
    const audits = (await q('SELECT event, user_id, request_id, related_client_id, diff_json, metadata_json FROM audit_log ORDER BY created_at')).rows;
    expect(audits.map((row) => row.event)).toEqual(['client.created_from_counterparty', 'client.counterparty_linked']);
    expect(audits[0]).toMatchObject({ user_id: '11', request_id: 'req-1', related_client_id: String(result.clientId),
      diff_json: { refKey1c: { from: null, to: REF(1) } }, metadata_json: { via: 'window', group: 'new', sawOrders: 1 } });
    const events = (await q('SELECT event_type, aggregate_id, payload_json FROM outbox_events')).rows;
    expect(events).toMatchObject([{ event_type: 'client.created_from_counterparty', aggregate_id: String(result.clientId), payload_json: { requestId: 'req-1', actorUserId: 11 } }]);
    expect(JSON.stringify([audits, events])).not.toMatch(/7015550101|900101300123/);
    expect(await list()).toEqual([]);
    // a repeat creates nothing and names the client
    expect(await repo.create({ refKey1c: REF(1), decisionVersion: 'x', clientName: null, bulk: false }, 11, 'req-2', SERIES)).toMatchObject({ status: 'already', clientId: result.clientId });
  });

  it('an order exported from 1C but not loaded yet: neither automatic nor bulk, what was shown before does not hold', async () => {
    await counterparty(1, 'Тест Новый Заказчик'); await counterparty(2, 'Другой Новый Заказчик');
    const before = await one(1);
    expect(before).toMatchObject({ group: 'new', ordersLoading: false, autoEligible: true });
    // the export has published a second order; its document is not there yet
    const today = (await q<{ day: string }>(`SELECT to_char(current_date, 'YYYY-MM-DD') AS day`)).rows[0].day;
    await q(`INSERT INTO onec_etl_mirror_rows(source_id, entity_code, source_key, data) VALUES (1, 'doc_customer_orders', $1, $2)`,
      [REF(900), JSON.stringify({ Ref_Key: REF(900), Number: '900', Date: `${today}T10:00:00`, 'Контрагент_Key': REF(1).toUpperCase() })]);
    const waiting = await one(1);
    expect(waiting).toMatchObject({ group: 'new', ordersLoading: true, autoEligible: false });
    expect(await one(2)).toMatchObject({ ordersLoading: false, autoEligible: true });
    const send = (decisionVersion: string, bulk: boolean) => repo.create({ refKey1c: REF(1), decisionVersion, clientName: null, bulk }, 11, 'r', SERIES);
    expect(await auto(1)).toMatchObject({ status: 'not_eligible' });
    expect(await send(before.decisionVersion, false)).toMatchObject({ status: 'changed' });
    expect(await send(waiting.decisionVersion, true)).toMatchObject({ status: 'bulk_refused' });
    expect(await count('clients')).toBe(0);
    // loaded for another counterparty: this order was given to ours since, still waiting; then loaded for ours
    await q(`INSERT INTO onec_documents(onec_document_id, source_id, doc_kind, onec_ref_key, number, doc_date, counterparty_ref_key)
             VALUES (900, 1, 'customer_order', $1::uuid, '900', current_date, $2::uuid)`, [REF(900), REF(2)]);
    expect(await one(1)).toMatchObject({ ordersLoading: true });
    await q('UPDATE onec_documents SET counterparty_ref_key = $1::uuid WHERE onec_document_id = 900', [REF(1)]);
    expect(await one(1)).toMatchObject({ ordersLoading: false, autoEligible: true });
    // the loaded document is older than the export: another number, another date, a mark of deletion taken off
    for (const [stale, back] of [["number = '899'", "number = '900'"], ['doc_date = doc_date - 90', 'doc_date = doc_date + 90'], ['deleted_in_onec = true', 'deleted_in_onec = false']]) {
      await q(`UPDATE onec_documents SET ${stale} WHERE onec_document_id = 900`);
      expect((await one(1)).ordersLoading, stale).toBe(true);
      await q(`UPDATE onec_documents SET ${back} WHERE onec_document_id = 900`);
      expect((await one(1)).ordersLoading, back).toBe(false);
    }
    // an order marked for deletion proves nothing and is not waited for
    await q('DELETE FROM onec_documents WHERE onec_document_id = 900');
    await q(`UPDATE onec_etl_mirror_rows SET data = data || '{"DeletionMark": true}' WHERE source_key = $1`, [REF(900)]);
    expect(await one(1)).toMatchObject({ ordersLoading: false });
  });

  it('the export of the orders failed or is of another run: the 1C data are not complete', async () => {
    expect(await repo.sourcesComplete()).toBe(true);
    await q(`INSERT INTO onec_etl_entity_state(source_id, entity_code) VALUES (1, 'doc_customer_orders')`);
    expect(await repo.sourcesComplete()).toBe(true);
    for (const [bad, good] of [["last_status = 'failed'", "last_status = 'done'"], ['last_run_id = gen_random_uuid()', 'last_run_id = last_full_run_id'],
      ["last_snapshot_at = now() - interval '3 hours'", 'last_snapshot_at = now()'], ['last_snapshot_at = NULL', 'last_snapshot_at = now()']]) {
      await q(`UPDATE onec_etl_entity_state SET ${bad} WHERE entity_code = 'doc_customer_orders'`);
      expect(await repo.sourcesComplete(), bad).toBe(false);
      await q(`UPDATE onec_etl_entity_state SET ${good} WHERE entity_code = 'doc_customer_orders'`);
      expect(await repo.sourcesComplete(), good).toBe(true);
    }
  });

  it('a name the client card would refuse is not written; the code of 1C is a part of the decision', async () => {
    await counterparty(1, 'Айдын\tАдилов');
    const row = await one(1);
    expect(row.autoEligible).toBe(false);
    const send = (clientName: string | null) => repo.create({ refKey1c: REF(1), decisionVersion: row.decisionVersion, clientName, bulk: false }, 11, 'r', SERIES);
    for (const name of [null, 'Айдын\nАдилов']) expect(await send(name)).toMatchObject({ status: 'name_required' });
    await q(`UPDATE onec_etl_mirror_rows SET data = data || '{"Code": "000777"}' WHERE source_key = $1`, [REF(1)]);
    expect(await send('Айдын Адилов')).toMatchObject({ status: 'changed' });
    expect(await count('clients')).toBe(0);
  });

  it('a phone typed into the 1C name: neither automatic nor bulk, a person gives the name, the audit has no number', async () => {
    await counterparty(1, 'Иван 8 (701) 555-01-02'); await onecPhone(REF(1), '87015550102');
    const { decisionVersion } = await one(1);
    expect(await one(1)).toMatchObject({ group: 'new', numberInName: true, autoEligible: false });
    const send = (clientName: string | null, bulk: boolean) => repo.create({ refKey1c: REF(1), decisionVersion, clientName, bulk }, 11, 'r', SERIES);
    expect(await auto(1)).toMatchObject({ status: 'not_eligible' });
    expect(await send(null, true)).toMatchObject({ status: 'bulk_refused' });
    for (const name of ['Иван 8 (701) 555-01-02', 'Иван Заказчик']) expect(await send(name, true)).toMatchObject({ status: 'bulk_refused' });
    expect(await send(null, false)).toMatchObject({ status: 'name_required' });
    expect([await count('clients'), await count('audit_log')]).toEqual([0, 0]);
    expect(await send('Иван Заказчик', false)).toMatchObject({ status: 'created' });
    const stored = JSON.stringify([(await q('SELECT * FROM clients')).rows, (await q('SELECT * FROM audit_log')).rows, (await q('SELECT * FROM outbox_events')).rows]);
    expect(stored).toContain('Иван …');
    expect(stored).not.toMatch(/555-01-02|5550102/);
  });

  it('window: stale decision, taken name, no name, unknown key, lost right, hidden match — nothing is written', async () => {
    await counterparty(1, 'Тест Обычный Заказчик');
    const { decisionVersion } = await one(1);
    await erpClient(1, 'Тест Обычный Заказчик');
    expect(await repo.create({ refKey1c: REF(1), decisionVersion, clientName: null, bulk: false }, 11, 'r', SERIES)).toMatchObject({ status: 'changed' });
    expect(await create(1)).toMatchObject({ status: 'name_taken' });
    await counterparty(2, '');
    expect(await create(2)).toMatchObject({ status: 'name_required' });
    await counterparty(4, `Компания ${'щ'.repeat(250)}`);
    expect(await create(4)).toMatchObject({ status: 'name_required' }); // not shortened behind the person's back
    expect(await repo.create({ refKey1c: REF(9), decisionVersion, clientName: null, bulk: false }, 11, 'r', SERIES)).toMatchObject({ status: 'unknown' });
    await catalogue(REF(3), 'Каппа Третья'); await sawOrder(REF(3), 'Ф25-1234'); await erpClient(3, 'Лямбда');
    await q(`INSERT INTO orders(order_id, client_id, order_name) VALUES (1, 3, '1234')`);
    person = { ...PERSON, scopes: { orders: { view: 'own' } }, scopeSets: { orders: { view: ['own'] } } };
    expect(await create(3)).toMatchObject({ status: 'hidden_match' });
    for (const missing of ['clients.create', 'clients.onec_data.view', 'bazis_saw_orders.view']) {
      person = { ...PERSON, permissions: WINDOW.filter((permission) => permission !== missing) };
      expect(await create(1, 'Другое имя')).toMatchObject({ status: 'forbidden' });
    }
    expect([await count('clients'), await count('audit_log'), await count('outbox_events')]).toEqual([2, 0, 0]);
  });

  it('a writer of any input makes the command busy; an unfinished write into 1C too', async () => {
    await counterparty(1, 'Тест Обычный Заказчик');
    const other = await pool.connect();
    try {
      await other.query(`SET search_path="${schema}",public; BEGIN; INSERT INTO clients(client_name) VALUES ('Тест Обычный Заказчик')`);
      expect(await create(1)).toMatchObject({ status: 'busy' });
      expect(await auto(1)).toMatchObject({ status: 'busy' });
      await other.query('ROLLBACK');
    } finally { other.release(); }
    await erpClient(5, 'Гамма');
    await q(`INSERT INTO onec_write_intents(entity_type, entity_id, state, result_ref) VALUES ('client', 5, 'in_flight', $1)`, [REF(1)]);
    expect(await create(1)).toMatchObject({ status: 'busy' });
    expect(await count('clients')).toBe(1);
  });

  it('two at once: one client', async () => {
    await counterparty(1, 'Тест Обычный Заказчик');
    const { decisionVersion } = await one(1);
    const results = await Promise.all([1, 2, 3].map((n) => repo.create({ refKey1c: REF(1), decisionVersion, clientName: null, bulk: false }, 11, `r${n}`, SERIES)));
    expect(results.filter((result) => result.status === 'created')).toHaveLength(1);
    expect(results.every((result) => ['created', 'already', 'busy'].includes(result.status))).toBe(true);
    expect(await count('clients')).toBe(1);
  });

  it('automatic: only the eligible, only by the service account with every right, within the limits', async () => {
    await counterparty(1, 'Тест Обычный Заказчик'); await counterparty(2, 'Вадим'); await counterparty(3, 'Алмаз Сериков');
    expect(await auto(2)).toMatchObject({ status: 'not_eligible' });
    for (const change of [{ isServiceAccount: false }, { isActive: false }, { roleIsActive: false }, { permissions: ['clients.view', 'clients.update', 'clients.onec_data.view'] }]) {
      robot = { ...ROBOT, ...change };
      expect(await auto(1)).toMatchObject({ status: 'forbidden' });
    }
    robot = ROBOT;
    expect(await auto(1, 0)).toMatchObject({ status: 'limit' });
    expect(await auto(1, 1)).toMatchObject({ status: 'created' });
    expect(await auto(3, 1)).toMatchObject({ status: 'limit' });
    expect((await q(`SELECT user_id, metadata_json->>'via' AS via, metadata_json->>'passId' AS pass FROM audit_log WHERE event = 'client.created_from_counterparty'`)).rows)
      .toEqual([{ user_id: '50', via: 'auto', pass: 'pass-1' }]);
    await q(`INSERT INTO audit_log(event, metadata_json) SELECT 'client.created_from_counterparty', '{"via":"auto"}' FROM generate_series(1, 19)`);
    expect(await repo.autoAllowance(1000)).toBe(0);
    await q(`UPDATE audit_log SET created_at = now() - interval '3 hours'`);
    expect(await repo.autoAllowance(1000)).toBe(20);
    expect(await repo.autoAllowance(22)).toBe(2);
  });

  it('automatic: only from complete, fresh 1C data', async () => {
    await counterparty(1, 'Тест Обычный Заказчик');
    const phones = `WHERE entity_code = 'counterparty_phones'`; const catalog = `WHERE entity_code = 'counterparties'`;
    const spoiled = [
      `SET last_run_id = gen_random_uuid() ${catalog}`, // reported as done, but its rows did not come
      `SET last_run_id = gen_random_uuid() ${phones}`, // of an earlier run than the catalogue, whose time may be the previous one
      `SET last_status = 'failed' ${catalog}`, `SET last_completeness = 'partial' ${catalog}`, `SET last_snapshot_at = now() - interval '3 hours' ${catalog}`,
      `SET snapshot_rejected_reason = 'shrink' ${phones}`, `SET revoked_at = now() ${phones}`, `SET snapshot_version = NULL ${phones}`,
      `SET snapshot_version = now() - interval '1 hour' ${phones}`, `SET last_status = 'running' WHERE entity_code = 'counterparty_contacts'`,
    ];
    const fresh = `UPDATE onec_etl_entity_state SET last_status = 'done', last_completeness = 'verified', last_run_id = last_full_run_id, last_snapshot_at = now(), snapshot_version = now(), revoked_at = NULL, snapshot_rejected_reason = NULL`;
    for (const change of spoiled) {
      await q(`UPDATE onec_etl_entity_state ${change}`);
      expect(await repo.sourcesComplete(), change).toBe(false);
      expect(await auto(1), change).toMatchObject({ status: 'onec_incomplete' });
      await q(fresh);
    }
    await q(`DELETE FROM onec_etl_entity_state ${phones}`);
    expect(await auto(1)).toMatchObject({ status: 'onec_incomplete' });
    await q(`INSERT INTO onec_etl_entity_state VALUES (1, 'counterparty_phones', NULL, now())`); await q(fresh);
    // ERP has written into this base: the keys it gave must be loaded
    await q(`DELETE FROM onec_etl_entity_state WHERE entity_code = 'erp_keys'`);
    await q(`INSERT INTO onec_write_intents(entity_type, entity_id, state) VALUES ('client', 77, 'succeeded')`);
    expect(await auto(1)).toMatchObject({ status: 'onec_incomplete' });
    await q(`INSERT INTO onec_etl_entity_state VALUES (1, 'erp_keys', NULL, NULL)`); await q(fresh);
    await q(`UPDATE onec_etl_entity_state SET last_run_id = gen_random_uuid() WHERE entity_code = 'erp_keys'`);
    expect(await auto(1)).toMatchObject({ status: 'onec_incomplete' });
    await q(fresh);
    expect(await auto(1)).toMatchObject({ status: 'created' });
  });

  it('automatic: a second base whose completeness is unknown stops it, with nothing written', async () => {
    await counterparty(1, 'Тест Обычный Заказчик');
    await q(`INSERT INTO onec_etl_entity_state(source_id, entity_code, snapshot_version, last_completeness) VALUES (2, 'counterparties', NULL, NULL), (2, 'counterparty_phones', now(), 'verified')`);
    expect(await repo.sourcesComplete()).toBe(false);
    expect(await repo.list(SERIES)).toMatchObject({ available: true, complete: false });
    expect(await auto(1)).toMatchObject({ status: 'onec_incomplete' });
    expect([await count('clients'), await count('audit_log'), await count('outbox_events')]).toEqual([0, 0, 0]);
    await q(`UPDATE onec_etl_entity_state SET last_completeness = 'verified', last_snapshot_at = now(), snapshot_version = now()`);
    expect(await auto(1)).toMatchObject({ status: 'created' });
  });

  it('the same key in two bases, even deleted in the other one: nobody creates or links it', async () => {
    await counterparty(1, 'Тест Обычный Заказчик'); await erpClient(1, 'Тест Обычный Заказчик');
    const before = (await one(1)).decisionVersion;
    await q(`INSERT INTO onec_etl_entity_state VALUES (2, 'counterparties', NULL, NULL)`);
    await q(`INSERT INTO onec_etl_mirror_rows(source_id, entity_code, source_key, deleted, data) VALUES (2, 'counterparties', $1, true, $2)`,
      [REF(1), JSON.stringify({ Ref_Key: REF(1), Description: 'Другой Человек' })]);
    const { decisionVersion } = await one(1);
    expect(decisionVersion).not.toBe(before);
    expect(await one(1)).toMatchObject({ name: 'Тест Обычный Заказчик', keyInTwoBases: true });
    expect(await create(1, 'Другое имя')).toMatchObject({ status: 'key_in_two_bases' });
    expect(await repo.link({ refKey1c: REF(1), clientId: 1, decisionVersion }, 11, 'r', SERIES)).toMatchObject({ status: 'key_in_two_bases' });
    expect(await auto(1)).toMatchObject({ status: 'key_in_two_bases' });
    expect([await count('clients'), await count('audit_log'), await count('outbox_events')]).toEqual([1, 0, 0]);
  });

  it('the key in the documents, phones or any contacts of another base counts as well, without its catalogue', async () => {
    await counterparty(1, 'Тест Обычный Заказчик'); await erpClient(1, 'Лямбда'); await q(`INSERT INTO orders(order_id, client_id, order_name) VALUES (1, 1, '1234')`);
    await q(`INSERT INTO onec_documents(onec_document_id, source_id, doc_kind, onec_ref_key, number, doc_date, counterparty_ref_key)
             VALUES (900001, 2, 'customer_order', $1::uuid, 'Ф25-1234', current_date, $2::uuid)`, [REF(900_001), REF(1)]);
    // the order of the other base makes nobody a match here
    expect(await one(1)).toMatchObject({ group: 'new', keyInTwoBases: true, autoEligible: false, clients: [] });
    expect(await create(1)).toMatchObject({ status: 'key_in_two_bases' });
    expect(await auto(1)).toMatchObject({ status: 'key_in_two_bases' });
    await counterparty(2, 'Телефон Другой Базы');
    await q(`INSERT INTO onec_etl_entity_state VALUES (2, 'counterparty_phones', NULL, now())`);
    await q(`INSERT INTO onec_etl_mirror_rows(source_id, entity_code, source_key, data) VALUES (2, 'counterparty_phones', 'x', $1)`, [JSON.stringify({ Ref_Key: REF(2), 'Представление': '87015550102' })]);
    expect(await one(2)).toMatchObject({ keyInTwoBases: true });
    // only an address there: the copy of the contacts would bring it to the client
    await counterparty(3, 'Адрес Другой Базы'); await erpClient(3, 'Адрес Другой Базы');
    await q(`INSERT INTO onec_etl_entity_state VALUES (2, 'counterparty_contacts', NULL, now())`);
    await q(`INSERT INTO onec_etl_mirror_rows(source_id, entity_code, source_key, data) VALUES (2, 'counterparty_contacts', 'y', $1)`, [JSON.stringify({ Ref_Key: REF(3).toUpperCase(), 'Тип': 'Адрес', 'Представление': 'Тестовая улица, 1' })]);
    const third = await one(3);
    expect(third).toMatchObject({ keyInTwoBases: true, autoEligible: false });
    expect(await create(3, 'Другое имя')).toMatchObject({ status: 'key_in_two_bases' });
    expect(await auto(3)).toMatchObject({ status: 'key_in_two_bases' });
    expect(await repo.link({ refKey1c: REF(3), clientId: 3, decisionVersion: third.decisionVersion }, 11, 'r', SERIES)).toMatchObject({ status: 'key_in_two_bases' });
    expect([await count('clients'), await count('audit_log')]).toEqual([2, 0]);
    // revoked or expired rows are not read even to compare; what cannot be checked is not complete
    for (const change of [`revoked_at = now()`, `revoked_at = NULL, snapshot_version = now() - interval '400 days'`]) {
      await q(`UPDATE onec_etl_entity_state SET ${change} WHERE source_id = 2`);
      expect(await one(3)).toMatchObject({ keyInTwoBases: false, autoEligible: false });
      expect(await repo.sourcesComplete()).toBe(false);
      expect(await auto(3)).toMatchObject({ status: 'onec_incomplete' });
    }
    // orders of both bases, the catalogue of the second one only: the row stays, with its warning
    await sawOrder(REF(4));
    await q(`INSERT INTO onec_documents(onec_document_id, source_id, doc_kind, onec_ref_key, number, doc_date, counterparty_ref_key)
             VALUES (900002, 2, 'customer_order', $1::uuid, '5', current_date, $2::uuid)`, [REF(900_002), REF(4)]);
    await q('INSERT INTO bazis_saw_orders(bazis_saw_order_id, order_date) VALUES (900002, current_date)');
    await q(`INSERT INTO bazis_saw_order_onec_links(bazis_saw_order_id, kind, source_id, onec_ref_key) VALUES (900002, 'linked', 2, $1::uuid)`, [REF(900_002)]);
    await q(`INSERT INTO onec_etl_entity_state VALUES (2, 'counterparties', NULL, NULL)`);
    await q(`INSERT INTO onec_etl_mirror_rows(source_id, entity_code, source_key, data) VALUES (2, 'counterparties', $1, $2)`, [REF(4), JSON.stringify({ Ref_Key: REF(4), Description: 'Только Вторая База' })]);
    expect(await one(4)).toMatchObject({ name: 'Только Вторая База', keyInTwoBases: true });
  });

  it('several at once: only without matches and only while the 1C data shown as complete still are', async () => {
    await counterparty(1, 'Тест Обычный Заказчик'); await counterparty(2, 'Алмаз Сериков'); await counterparty(3, 'Айдын Адилов'); await erpClient(3, 'Адилов Айдын');
    const send = (n: number, decisionVersion: string, bulk: boolean) => repo.create({ refKey1c: REF(n), decisionVersion, clientName: null, bulk }, 11, 'r', SERIES);
    const [first, second, similar] = [await one(1), await one(2), await one(3)];
    expect(await send(3, similar.decisionVersion, true)).toMatchObject({ status: 'bulk_refused' });
    expect(await send(1, first.decisionVersion, true)).toMatchObject({ status: 'created' });
    // between two items of the request a snapshot is rejected: the rows look the same
    await q(`UPDATE onec_etl_entity_state SET snapshot_rejected_reason = 'shrink' WHERE entity_code = 'counterparty_phones'`);
    for (const bulk of [true, false]) expect(await send(2, second.decisionVersion, bulk)).toMatchObject({ status: 'changed' });
    const warned = await one(2);
    expect(warned).toMatchObject({ group: 'new', autoEligible: false });
    expect(await send(2, warned.decisionVersion, true)).toMatchObject({ status: 'bulk_refused' });
    expect(await count('clients')).toBe(2);
    expect(await send(2, warned.decisionVersion, false)).toMatchObject({ status: 'created' });
  });

  it('the rows of the list and its completeness are of one snapshot', async () => {
    await counterparty(1, 'Тест Обычный Заказчик');
    await q(`UPDATE onec_etl_entity_state SET snapshot_rejected_reason = 'shrink' WHERE entity_code = 'counterparty_phones'`);
    afterQuery = async (text) => {
      if (!text.includes('pop_doc')) return;
      afterQuery = null;
      await q(`UPDATE onec_etl_entity_state SET snapshot_rejected_reason = NULL`); // published between the two reads
    };
    expect(await repo.list(SERIES)).toMatchObject({ complete: false, candidates: [{ autoEligible: false }] });
    expect(afterQuery).toBeNull();
    expect(await repo.list(SERIES)).toMatchObject({ complete: true, candidates: [{ autoEligible: true }] });
  });

  it('a hidden order does not show in the order of the clients', async () => {
    await catalogue(REF(1), 'Каппа Третья'); await sawOrder(REF(1), 'Ф25-1234'); await onecPhone(REF(1), '87015550101');
    await erpClient(1, 'Альфа', { phone: '87015550101' }); await erpClient(2, 'Омега', { phone: '87015550101' });
    const reader = { id: '7', username: 'u', role: 'manager', permissions: ['orders.view'], policyScopes: { orders: { view: 'own' } }, policyScopeSets: { orders: { view: ['own'] } } } as never;
    const before = visibleTo(reader, await one(1)).clients;
    await q(`INSERT INTO orders(order_id, client_id, order_name) VALUES (1, 2, '1234')`);
    expect((await one(1)).clients.map((item) => item.clientId)).toEqual([2, 1]);
    expect(visibleTo(reader, await one(1)).clients).toEqual(before);
  });

  it('link: a shown client without a link; audited and announced; never replaces a link, never an unshown client', async () => {
    await counterparty(1, 'Тест Обычный Заказчик'); await erpClient(1, 'Тест Обычный Заказчик'); await erpClient(2, 'Посторонний');
    await counterparty(2, 'Гамма Первая'); await erpClient(3, 'Гамма Первая', { ref: REF(50) });
    const link = async (n: number, clientId: number) => repo.link({ refKey1c: REF(n), clientId, decisionVersion: (await one(n)).decisionVersion }, 11, 'req-l', SERIES);
    expect(await link(1, 2)).toMatchObject({ status: 'changed' });
    expect(await link(2, 3)).toMatchObject({ status: 'client_linked' });
    expect(await repo.link({ refKey1c: REF(1), clientId: 1, decisionVersion: 'old' }, 11, 'r', SERIES)).toMatchObject({ status: 'changed' });
    await q(`INSERT INTO onec_write_intents(entity_type, entity_id, state) VALUES ('client', 1, 'in_flight')`);
    expect(await link(1, 1)).toMatchObject({ status: 'busy' });
    await q('TRUNCATE onec_write_intents');
    expect([await count('audit_log'), await count('outbox_events')]).toEqual([0, 0]);
    expect(await link(1, 1)).toEqual({ refKey1c: REF(1), status: 'linked', clientId: 1, clientName: 'Тест Обычный Заказчик' });
    expect((await q('SELECT lower(ref_key_1c::text) AS ref FROM clients WHERE client_id = 1')).rows).toEqual([{ ref: REF(1) }]);
    const [audited] = (await q('SELECT audit_id, event, metadata_json FROM audit_log')).rows;
    expect(audited).toMatchObject({ event: 'client.counterparty_linked', metadata_json: { via: 'creation_window', reasons: ['name'] } });
    expect((await q('SELECT event_type, payload_json FROM outbox_events')).rows)
      .toMatchObject([{ event_type: 'client.counterparty_linked', payload_json: { auditId: audited.audit_id, requestId: 'req-l', actorUserId: 11 } }]);
  });

  it('link: a card holding the client row makes it busy, nothing waits', async () => {
    await counterparty(1, 'Тест Обычный Заказчик'); await erpClient(1, 'Тест Обычный Заказчик');
    const { decisionVersion } = await one(1);
    const card = await pool.connect();
    try {
      await card.query(`SET search_path="${schema}",public; BEGIN; SELECT 1 FROM clients WHERE client_id = 1 FOR UPDATE`);
      expect(await repo.link({ refKey1c: REF(1), clientId: 1, decisionVersion }, 11, 'r', SERIES)).toMatchObject({ status: 'busy' });
      await card.query('ROLLBACK');
    } finally { card.release(); }
    // one client, two counterparties at once: one link
    await counterparty(2, 'Заказчик Обычный Тест');
    const second = (await one(2)).decisionVersion; const first = (await one(1)).decisionVersion;
    const results = await Promise.all([
      repo.link({ refKey1c: REF(1), clientId: 1, decisionVersion: first }, 11, 'a', SERIES),
      repo.link({ refKey1c: REF(2), clientId: 1, decisionVersion: second }, 11, 'b', SERIES)]);
    expect(results.filter((result) => result.status === 'linked')).toHaveLength(1);
    expect(await count('outbox_events')).toBe(1);
  });

  it('a failed event takes the client and its audit with it', async () => {
    await counterparty(1, 'Тест Обычный Заказчик');
    await q('ALTER TABLE outbox_events RENAME TO outbox_events_away');
    try { expect(await create(1)).toMatchObject({ status: 'uncertain' }); } finally { await q('ALTER TABLE outbox_events_away RENAME TO outbox_events'); }
    expect([await count('clients'), await count('audit_log')]).toEqual([0, 0]);
  });

  it('without the counterparties of 1C there is nothing to offer', async () => {
    await sawOrder(REF(1));
    expect(await repo.list(SERIES)).toEqual({ available: false, complete: false, candidates: [] });
  });
});
