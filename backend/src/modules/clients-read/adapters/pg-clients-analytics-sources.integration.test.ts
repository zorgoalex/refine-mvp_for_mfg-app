import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activeElsewhere, cardSources, dashboardSources } from './pg-clients-analytics-sources';

const databaseUrl = process.env.TEST_DATABASE_URL;
const ALL = { onec: true, saw: true, ldsp: true };
const NOVEMBER = { dateFrom: '2026-11-01', dateTo: '2026-11-30' };

// Counterparties of 1C and their 1C customer orders.
const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const ORDER_A = '00000000-0000-0000-0000-0000000000a1';
const ORDER_B = '00000000-0000-0000-0000-0000000000b1';

describe.skipIf(!databaseUrl)('«+Клиенты»: other sources on PostgreSQL (isolated schema)', () => {
  const schema = `e2e_clients_sources_${randomUUID().replaceAll('-', '')}`;
  let pool: Pool;
  let client: PoolClient;
  const db = { query: (sql: string, params?: unknown[]) => client.query(sql, params as unknown[]) } as never;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 1 });
    client = await pool.connect();
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path = "${schema}"`);
    // Only the columns the analytics reads; nothing of a live schema is read or written.
    await client.query(`
      CREATE TABLE clients(client_id bigint PRIMARY KEY, client_name text, person_type text, ref_key_1c uuid UNIQUE);
      CREATE TABLE onec_documents(onec_document_id bigserial PRIMARY KEY, source_id bigint, doc_kind text, onec_ref_key uuid, doc_date date,
        posted boolean, deleted_in_onec boolean DEFAULT false, missing_in_source_at timestamptz, amount numeric(14,2), currency char(3),
        counterparty_ref_key uuid);
      CREATE TABLE bazis_saw_orders(bazis_saw_order_id bigint PRIMARY KEY, folder_name text, totals jsonb, order_date date,
        merged_into_order_id bigint, first_seen_at timestamptz);
      CREATE TABLE bazis_saw_order_materials(bazis_saw_order_id bigint, is_active boolean, sheets_used integer, part_count integer,
        piece_count integer, parts_area_m2 numeric);
      CREATE TABLE bazis_saw_order_onec_links(bazis_saw_order_id bigint, kind text, source_id bigint, onec_ref_key uuid, removed_at timestamptz);
      CREATE TABLE ldsp_board_cards(bazis_saw_order_id bigint PRIMARY KEY, stage text, version integer, confirmed_fingerprint text,
        confirmed_order_version integer, stage_changed_at timestamptz, stage_changed_by bigint);
      CREATE TABLE ldsp_board_moves(move_id bigserial PRIMARY KEY, bazis_saw_order_id bigint, kind text, to_stage text, moved_at timestamptz);
      CREATE TABLE orders(order_id bigint PRIMARY KEY, client_id bigint, delete_flag boolean, order_kind text);
      CREATE TABLE order_rework_reasons(order_rework_reason_id smallint PRIMARY KEY, code text, name text);
      CREATE TABLE order_production_rounds(order_id bigint, reason_id smallint, started_at timestamptz, close_reason text);

      INSERT INTO clients VALUES (1, 'ООО Альфа', 'legal', '${A}'), (2, 'Иван', 'individual', '${B}'), (3, 'ООО Без 1С', 'legal', NULL);

      INSERT INTO onec_documents(source_id, doc_kind, onec_ref_key, doc_date, posted, deleted_in_onec, amount, currency, counterparty_ref_key) VALUES
        (1, 'customer_order', '${ORDER_A}', '2026-11-05', true, false, 1000, 'KZT', '${A}'),
        (1, 'sales_shipment', gen_random_uuid(), '2026-11-10', true, false, 800, 'KZT', '${A}'),
        (1, 'bank_receipt', gen_random_uuid(), '2026-11-12', true, false, 700, 'KZT', '${A}'),
        (1, 'cash_refund', gen_random_uuid(), '2026-11-13', true, false, 50, 'KZT', '${A}'),
        (1, 'sales_shipment', gen_random_uuid(), '2026-11-14', false, false, 999, 'KZT', '${A}'),
        (1, 'sales_shipment', gen_random_uuid(), '2026-11-14', true, true, 500, 'KZT', '${A}'),
        (1, 'purchase_receipt', gen_random_uuid(), '2026-11-14', true, false, 9999, 'KZT', '${A}'),
        (1, 'sales_shipment', gen_random_uuid(), '2026-11-16', true, false, 10, 'USD', '${A}'),
        (1, 'customer_order', '${ORDER_B}', '2026-11-15', true, false, 400, 'KZT', '${B}'),
        (1, 'sales_shipment', gen_random_uuid(), '2026-11-15', true, false, 300, 'KZT', '${B}');
      UPDATE onec_documents SET missing_in_source_at = now() WHERE amount = 999;

      -- 1: client A, no board row of its own; 4: a copy of 1 merged into it, its row «Распилено» is the later one
      -- 2: client B, finished on 20.11, reopened and finished again, then a changed composition confirmed in December
      -- 3: no 1C order; 5: its link to the 1C order of A is removed; 6: client A, no board row
      INSERT INTO bazis_saw_orders VALUES
        (1, 'БР-1', '{"sheetCount": 4, "partsAreaM2": 10.5}', '2026-11-11', NULL, '2026-11-11'),
        (4, 'БР-1 копия', '{"sheetCount": 4}', '2026-11-11', 1, '2026-11-11'),
        (2, '7001', '{"sheetCount": 2, "partsAreaM2": 3}', '2026-11-10', NULL, '2026-11-10'),
        (3, '7002', '{"sheetCount": 1}', '2026-11-12', NULL, '2026-11-12'),
        (5, '7003', '{}', '2026-11-13', NULL, '2026-11-13'),
        (6, '7004', '{"sheetCount": "много"}', '2026-11-20', NULL, '2026-11-20');
      INSERT INTO bazis_saw_order_onec_links VALUES
        (1, 'linked', 1, '${ORDER_A}', NULL), (4, 'linked', 1, '${ORDER_A}', NULL), (2, 'linked', 1, '${ORDER_B}', NULL),
        (5, 'linked', 1, '${ORDER_A}', '2026-11-14'), (6, 'linked', 1, '${ORDER_A}', NULL);
      INSERT INTO ldsp_board_cards VALUES
        (4, 'sawn', 1, 'f', 1, '2026-11-12', NULL),
        (2, 'done', 4, 'f', 2, '2026-12-02', NULL);
      INSERT INTO ldsp_board_moves(bazis_saw_order_id, kind, to_stage, moved_at) VALUES
        (2, 'move', 'done', '2026-11-20'), (2, 'move', 'sawn', '2026-11-21'), (2, 'move', 'done', '2026-11-25'),
        (2, 'confirm_composition', 'done', '2026-12-02');

      INSERT INTO orders VALUES (10, 1, false, 'production_order'), (11, 1, true, 'production_order'), (12, 2, false, 'crm_request');
      INSERT INTO order_rework_reasons VALUES (1, 'defect', 'Брак'), (2, 'unclarified', 'Уточнить');
      INSERT INTO order_production_rounds VALUES
        (10, 1, '2026-11-10', NULL), (10, 1, '2026-11-11', 'false_positive'), (11, 1, '2026-11-12', NULL), (12, 1, '2026-11-12', NULL),
        (13, 2, '2026-11-18', NULL);
      INSERT INTO orders VALUES (13, 1, false, 'production_order');`);
  });

  afterAll(async () => {
    if (client) {
      await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      client.release();
    }
    await pool?.end();
  });

  it('dashboard of November: posted customer documents per currency, saw orders of clients, the board as it shows them', async () => {
    const result = await dashboardSources(db, NOVEMBER, ALL);

    // not posted, deleted, missing and purchase documents are not counted; currencies are never added
    expect(result.onec?.totals).toEqual([
      { currency: 'KZT', ordered: '1400.00', shipped: '1100.00', received: '700.00', refunded: '50.00' },
      { currency: 'USD', ordered: '0.00', shipped: '10.00', received: '0.00', refunded: '0.00' },
    ]);
    expect(result.onec).toMatchObject({ linkedClients: 2, buyers: 2 });
    expect(result.onec?.topClients.map((row) => [row.clientName, row.shipped])).toEqual([['ООО Альфа', '800.00'], ['Иван', '300.00']]);
    expect(result.onec?.byDay.find((day) => day.date === '2026-11-10')).toEqual({ date: '2026-11-10', shipped: '800.00', received: '0.00', shipments: 1 });

    // the merged copy is not an order of its own; 3 has no 1C order, the link of 5 is removed
    expect(result.saw).toMatchObject({ allOrders: 5, withoutClient: 2, orders: 3, clients: 2, sheets: 6, areaM2: '13.50' });
    expect(result.saw?.topClients.map((row) => [row.clientName, row.orders])).toEqual([['ООО Альфа', 2], ['Иван', 1]]);

    // 1 stands where its merged copy was moved, 6 has no row and stands in «К распилу», 2 is finished
    expect(result.ldsp?.byStage).toEqual([
      { stage: 'to_saw', cards: 1 }, { stage: 'sawn', cards: 1 }, { stage: 'edged', cards: 0 }, { stage: 'drilled', cards: 0 }, { stage: 'done', cards: 1 },
    ]);
    // finished first on 20.11, ten days after ERP received it; reopening and the December confirmation change nothing
    expect(result.ldsp).toMatchObject({ done: 1, averageDaysToDone: 10 });
    expect((await dashboardSources(db, { dateFrom: '2026-12-01', dateTo: '2026-12-07' }, ALL)).ldsp?.done).toBe(0);

    // a round of a real order; a false alarm, a deleted order and a CRM request are not counted
    // the system reason «Уточнить» is no reason yet
    expect(result.rework).toEqual({ rounds: 2, orders: 2, byReason: [{ reason: 'Брак', rounds: 1 }, { reason: null, rounds: 1 }] });
  });

  it('dashboard of companies only: the saw orders without a client stay the orders of no client at all', async () => {
    const result = await dashboardSources(db, { ...NOVEMBER, personType: 'legal' }, ALL);
    expect(result.saw).toMatchObject({ allOrders: 5, withoutClient: 2, orders: 2, clients: 1 });
    expect(result.onec).toMatchObject({ linkedClients: 1, buyers: 1 });
    expect(result.ldsp?.byStage.filter((row) => row.cards > 0)).toEqual([{ stage: 'to_saw', cards: 1 }, { stage: 'sawn', cards: 1 }]);
  });

  it('card of A: 1C balance, saw orders with their board stage, the latest activity', async () => {
    const card = await cardSources(db, 1, ALL, '2026-09-01');
    expect(card.onec).toMatchObject({
      linked: true,
      documents: { orders: 1, shipments: 2, receipts: 1, refunds: 1 },
      firstDate: '2026-11-05', lastDate: '2026-11-16',
    });
    expect(card.onec?.totals.find((row) => row.currency === 'KZT')).toMatchObject({ shipped: '800.00', balance: '150.00' });
    expect(card.saw).toMatchObject({ orders: 2, sheets: 4, lastOrderDate: '2026-11-20' });
    expect(card.saw?.latest.map((row) => [row.folderName, row.ldspStage, row.sheets])).toEqual([['7004', 'to_saw', null], ['БР-1', 'sawn', 4]]);
    expect(card.lastActivity).toEqual({ date: '2026-11-20', source: 'saw' });
    expect(card.rework).toEqual({ rounds: 2, orders: 2, lastStartedAt: '2026-11-18', byReason: [{ reason: 'Брак', rounds: 1 }, { reason: null, rounds: 1 }] });

    const unlinked = await cardSources(db, 3, ALL, null);
    expect(unlinked.onec).toMatchObject({ linked: false, totals: [], documents: { orders: 0, shipments: 0, receipts: 0, refunds: 0 } });
    expect(unlinked.saw).toMatchObject({ orders: 0, latest: [] });
    expect(unlinked.lastActivity).toEqual({ date: null, source: null });

    const finished = await cardSources(db, 2, ALL, null);
    expect(finished.ldsp).toEqual({ byStage: expect.arrayContaining([{ stage: 'done', cards: 1 }]), averageDaysToDone: 10 });
  });

  it('October of client D: sheets of the chosen cuttings; a copy finished before the merge counts from its own receipt', async () => {
    const D = '00000000-0000-0000-0000-00000000000d';
    const ORDER_D = '00000000-0000-0000-0000-0000000000d1';
    await client.query(`
      INSERT INTO clients VALUES (5, 'Дана', 'individual', '${D}');
      INSERT INTO onec_documents(source_id, doc_kind, onec_ref_key, doc_date, posted, amount, currency, counterparty_ref_key)
        VALUES (1, 'customer_order', '${ORDER_D}', '2026-10-01', true, 100, 'KZT', '${D}');
      -- 7: two cuttings of one material folder, the second one not chosen
      -- 8: a copy received on 01.10 and finished on 05.10, merged later into 9, received on 10.10
      INSERT INTO bazis_saw_orders VALUES
        (7, '8001', '{"sheetCount": 10, "partsAreaM2": 20}', '2026-10-02', NULL, '2026-10-02'),
        (8, '8002 копия', '{"sheetCount": 2}', '2026-10-01', 9, '2026-10-01'),
        (9, '8002', '{"sheetCount": 2}', '2026-10-10', NULL, '2026-10-10');
      INSERT INTO bazis_saw_order_materials VALUES (7, true, 3, 10, 12, 5), (7, false, 7, 20, 24, 15);
      INSERT INTO bazis_saw_order_onec_links VALUES (7, 'linked', 1, '${ORDER_D}', NULL), (9, 'linked', 1, '${ORDER_D}', NULL);
      INSERT INTO ldsp_board_cards VALUES (8, 'done', 1, 'f', 1, '2026-10-05', NULL);
      INSERT INTO ldsp_board_moves(bazis_saw_order_id, kind, to_stage, moved_at) VALUES (8, 'move', 'done', '2026-10-05');`);

    const october = await dashboardSources(db, { dateFrom: '2026-10-01', dateTo: '2026-10-31' }, ALL);
    // the merged copy is no order of its own; 7 counts its chosen cutting only (3 sheets, 5 m², not 10 and 20)
    expect(october.saw).toMatchObject({ allOrders: 2, withoutClient: 0, orders: 2, clients: 1, sheets: 5, areaM2: '5.00' });
    // finished on 05.10, four days after the copy was received — not minus five from the receipt of 9
    expect(october.ldsp).toMatchObject({ done: 1, averageDaysToDone: 4 });

    const card = await cardSources(db, 5, ALL, null);
    expect(card.saw).toMatchObject({ orders: 2, sheets: 5, areaM2: '5.00' });
    expect(card.saw?.latest.map((row) => [row.folderName, row.sheets, row.ldspStage])).toEqual([['8002', 2, 'done'], ['8001', 3, 'to_saw']]);
    expect(card.ldsp?.averageDaysToDone).toBe(4);
  });

  it('active elsewhere: the last ninety days only', async () => {
    const C = '00000000-0000-0000-0000-00000000000c';
    await client.query(`INSERT INTO clients VALUES (4, 'Давний', 'individual', '${C}')`);
    await client.query(`INSERT INTO onec_documents(source_id, doc_kind, onec_ref_key, doc_date, posted, amount, currency, counterparty_ref_key)
      VALUES (1, 'bank_receipt', gen_random_uuid(), CURRENT_DATE - 5, true, 1, 'KZT', '${B}'),
             (1, 'bank_receipt', gen_random_uuid(), CURRENT_DATE - 200, true, 1, 'KZT', '${C}')`);
    const result = await activeElsewhere(db, [2, 3, 4], { onec: true, saw: false, ldsp: false });
    expect([...result.keys()]).toEqual([2]);
  });
});
