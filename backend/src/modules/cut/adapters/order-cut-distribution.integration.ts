import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseService } from '../../../database/database.service';
import type { CurrentUser } from '../../../permissions/current-user';
import { PgOrderRealtimeReader } from '../../order-realtime/adapters/pg-order-realtime-reader';
import { PgProfilePreferencesRepository } from '../../profile/pg-profile-preferences.repository';
import { PgCutRepository } from './pg-cut-repository';

const databaseUrl = process.env.CUT_INTEGRATION_DATABASE_URL ?? process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)('Раскрой in the order card (PostgreSQL)', () => {
  const schema = `order_cut_${randomUUID().replaceAll('-', '_')}`;
  const db = new Pool({ connectionString: databaseUrl, max: 2, options: `-c search_path=${schema} -c timezone=Asia/Almaty` });
  const database = db as unknown as DatabaseService;
  const prefs = new PgProfilePreferencesRepository(database);
  const cuts = new PgCutRepository(database, { optimize: async () => { throw new Error('read only'); } });
  const currentUser = { id: '1', username: 'Тест', role: 'operator', permissions: ['cut.view'] } as CurrentUser;
  const read = async () => (await cuts.listOrderCutDistribution({ currentUser, orderId: 7 })).placements;
  let created = false;

  beforeAll(async () => {
    await db.query(`CREATE SCHEMA ${schema}`);
    created = true;
    await db.query(`
      CREATE FUNCTION jsonb_object_length(jsonb) RETURNS int LANGUAGE SQL IMMUTABLE STRICT
        AS $$ SELECT count(*)::int FROM jsonb_object_keys($1) $$;
      CREATE TABLE user_preferences (
        user_id bigint PRIMARY KEY, theme_mode text, ui_size text, ui_variant text, tablet_mode boolean,
        sidebar_collapsed boolean, order_detail_columns jsonb NOT NULL DEFAULT '{}',
        recent_reference_entities jsonb, page_size_preferences jsonb, sidebar_menu_order jsonb, updated_at timestamptz
      );
      CREATE TABLE orders (order_id bigint PRIMARY KEY, order_name text, version int DEFAULT 1, delete_flag boolean DEFAULT false);
      CREATE TABLE order_realtime_stream (order_id bigint, commit_sequence bigint, detail_status_revision bigint, cut_refs_revision bigint);
      CREATE TABLE cut_param_profiles (cut_param_profile_id bigint, name text, is_active boolean, params jsonb);
      CREATE TABLE order_details (detail_id bigint PRIMARY KEY, order_id bigint, delete_flag boolean DEFAULT false,
        detail_number int DEFAULT 1, quantity int DEFAULT 4, height int, width int, sheet_material_type_id bigint, production_status_id bigint);
      CREATE TABLE cut_job (cut_job_id bigint PRIMARY KEY, current_cut_result_id bigint, name text,
        source_display_number text, created_at timestamp, status text DEFAULT 'ready', last_calc_basis text DEFAULT 'ok',
        last_calc_params jsonb DEFAULT '{}', param_profile_id bigint, params jsonb DEFAULT '{"layout_mode":"regular"}');
      CREATE TABLE cut_result (cut_result_id bigint PRIMARY KEY, cut_job_id bigint, result_no int,
        snapshot_job jsonb DEFAULT '{"groups":[{"summary":{"engine_used":"heuristic"}}]}');
      CREATE TABLE cut_result_archive_state (cut_job_id bigint, result_no int);
      CREATE TABLE cut_result_sheet_map (cut_result_sheet_map_id bigint PRIMARY KEY, cut_result_id bigint, is_effective boolean);
      CREATE TABLE cut_result_placement (cut_result_sheet_map_id bigint, cut_result_id bigint, cut_job_id bigint,
        order_id bigint, order_detail_id bigint, order_hdf_detail_id bigint);
      CREATE TABLE order_hdf_details (order_hdf_detail_id bigint PRIMARY KEY, order_id bigint, delete_flag boolean);
      CREATE TABLE cut_job_item (cut_job_id bigint, order_id bigint, order_detail_id bigint, is_active boolean, qty int, order_hdf_detail_id bigint);
      INSERT INTO order_hdf_details VALUES (1,7,false),(2,7,false),(3,7,true),(4,8,false);
      INSERT INTO orders VALUES (7,'Тест'), (8,'Тест другой');
      INSERT INTO order_details (detail_id,order_id,delete_flag) VALUES (1,7,false),(2,7,false),(3,7,true),(4,8,false);
      INSERT INTO cut_job (cut_job_id,current_cut_result_id,name,source_display_number,created_at) VALUES
        (11,111,'Тест один',' 03 ','2026-01-01 09:00:00.123'), (9,91,'Тест два',NULL,'2026-01-01 09:00:00.234'),
        (10,101,'Тест три','  ','2026-01-02'), (12,121,'Тест ванна','90','2026-01-03'),
        (13,131,'Тест архив','91','2026-01-04'), (14,141,'Тест черновик','92','2026-01-05'),
        (15,151,'Тест пересчёт','93','2026-01-06');
      UPDATE cut_job SET last_calc_params = '{"layout_mode":"vacuum_table"}' WHERE cut_job_id=11;
      UPDATE cut_job SET status='draft' WHERE cut_job_id=14;
      UPDATE cut_job SET last_calc_basis=NULL WHERE cut_job_id=15;
      INSERT INTO cut_result (cut_result_id,cut_job_id,result_no) SELECT current_cut_result_id,cut_job_id,1 FROM cut_job;
      INSERT INTO cut_result (cut_result_id,cut_job_id,result_no) VALUES (112,11,2),(113,11,3);
      -- Profile parameters changed in place. The number and its isVacuum flag describe a different mode.
      UPDATE cut_result SET snapshot_job='{"isVacuum":true,"groups":[{"summary":{"engine_used":"genetic"}}],
        "items":[{"orderId":7,"orderDetailId":1,"detail":{"quantity":3}}]}' WHERE cut_result_id=111;
      UPDATE cut_result SET snapshot_job='{"isVacuum":false,"groups":[{"summary":{"engine_used":"vacuum_table"}}],
        "items":[{"orderId":7,"orderDetailId":1,"detail":{"quantity":3}}]}' WHERE cut_result_id=112;
      UPDATE cut_result SET snapshot_job='{"isVacuum":"true","groups":[{"summary":{}}]}' WHERE cut_result_id=121;
      UPDATE cut_result SET snapshot_job='{}' WHERE cut_result_id=101;
      INSERT INTO cut_result_archive_state VALUES (13,1),(9,2);
      INSERT INTO cut_result_sheet_map SELECT cut_result_id,cut_result_id,true FROM cut_result;
      INSERT INTO cut_result_sheet_map VALUES (1000,111,false);
      INSERT INTO cut_result_placement SELECT cut_result_id,cut_result_id,cut_job_id,7,1 FROM cut_result WHERE cut_result_id<>113;
      INSERT INTO cut_result_placement VALUES
        (111,111,11,7,1),(111,111,11,7,2),(1000,111,11,7,1),(111,111,11,7,NULL),
        (111,111,11,7,3),(111,111,11,7,4),(111,111,11,8,4),(111,111,11,8,1);
      -- Same numeric keys for different kinds, including a job with only the ordinary item active.
      INSERT INTO cut_result_placement SELECT cut_result_id,cut_result_id,cut_job_id,7,NULL,1 FROM cut_result WHERE cut_job_id<>10;
      INSERT INTO cut_result_placement VALUES
        (91,91,9,7,NULL,1),(111,111,11,7,NULL,2),(1000,111,11,7,NULL,1),
        (111,111,11,7,NULL,3),(111,111,11,7,NULL,4),(111,111,11,8,NULL,4),(111,111,11,8,NULL,1);
      INSERT INTO cut_job_item VALUES (11,7,NULL,false,3,1),(11,7,NULL,true,1,2),(9,7,NULL,true,4,1);
      INSERT INTO cut_job_item VALUES (11,7,1,true,7),(11,7,1,false,9),(11,7,2,true,1),(9,7,1,true,1),(10,7,1,true,1);
    `);
  });

  afterAll(async () => {
    try {
      if (created) await db.query(`DROP SCHEMA ${schema} CASCADE`);
    } finally {
      await db.end();
    }
  });

  it('counts only effective current sheets, orders jobs chronologically and isolates orders and positions', async () => {
    expect(await read()).toEqual([
      { orderDetailId: 1, cutJobId: 11, resultNo: 1, cutNumber: '03', name: 'Тест один', quantity: 2, inBasket: true },
      { orderDetailId: 1, cutJobId: 9, resultNo: 1, cutNumber: null, name: 'Тест два', quantity: 1, inBasket: true },
      { orderDetailId: 1, cutJobId: 10, resultNo: 1, cutNumber: null, name: 'Тест три', quantity: 1, inBasket: true },
      { orderDetailId: 2, cutJobId: 11, resultNo: 1, cutNumber: '03', name: 'Тест один', quantity: 1, inBasket: true },
    ]);
  });

  it('keeps HDF placements and basket membership separate even when ordinary detail numbers overlap', async () => {
    const { hdfPlacements } = await cuts.listOrderCutDistribution({ currentUser, orderId: 7 });
    expect(hdfPlacements?.map((row) => row.createdAtMs)).toEqual([
      Date.parse('2026-01-01T04:00:00.123Z'), Date.parse('2026-01-01T04:00:00.234Z'), Date.parse('2026-01-01T04:00:00.123Z'),
    ]);
    expect(hdfPlacements?.map(({ createdAtMs, ...placement }) => placement)).toEqual([
      { orderHdfDetailId: 1, cutJobId: 11, resultNo: 1, cutNumber: '03', name: 'Тест один', quantity: 1, inBasket: false },
      { orderHdfDetailId: 1, cutJobId: 9, resultNo: 1, cutNumber: null, name: 'Тест два', quantity: 2, inBasket: true },
      { orderHdfDetailId: 2, cutJobId: 11, resultNo: 1, cutNumber: '03', name: 'Тест один', quantity: 1, inBasket: true },
    ]);
  });

  it('follows the selected snapshot across mode changes, basket edits and recalculation', async () => {
    const firstJob = async () => (await read()).filter((row) => row.cutJobId === 11);
    const issues = async () => (await cuts.listOrderCutIssues({ currentUser, orderId: 7 })).jobs;
    await db.query("UPDATE cut_job SET current_cut_result_id=112, last_calc_params='{}' WHERE cut_job_id=11");
    expect(await firstJob()).toEqual([]);
    expect(await issues()).toMatchObject([{ cutJobId: 11, isVacuum: true, issues: [{ kind: 'quantity_changed' }] }]);
    await db.query("UPDATE cut_job SET current_cut_result_id=111, last_calc_params='{\"layout_mode\":\"vacuum_table\"}' WHERE cut_job_id=11");
    await db.query('UPDATE cut_job_item SET is_active=false WHERE cut_job_id=11 AND order_detail_id=1');
    expect(await firstJob()).toMatchObject([{ quantity: 2, inBasket: false }, { quantity: 1, inBasket: true }]);
    expect(await issues()).toMatchObject([{ cutJobId: 11, isVacuum: false, cutNumber: '03', issues: [{ kind: 'quantity_changed' }] }]);
    await db.query('INSERT INTO cut_job_item VALUES (11,7,1,true,1)');
    expect(await firstJob()).toMatchObject([{ quantity: 2, inBasket: true }, { quantity: 1, inBasket: true }]);
    await db.query('UPDATE cut_job SET current_cut_result_id=113 WHERE cut_job_id=11');
    expect(await firstJob()).toEqual([]);
  });

  it('keeps realtime business numbers in sync, including missing numbers and a number equal to the job id', async () => {
    const reader = new PgOrderRealtimeReader(database);
    const detail = async () => (await reader.loadSnapshot(7, true)).details.find((row) => row.detailId === 1);
    expect(await detail()).toMatchObject({
      cutJob: { cutJobId: 10, cutNumber: '—' }, bathCutJob: { cutJobId: 11, cutNumber: 'В-03' },
    });
    await db.query("UPDATE cut_job SET source_display_number=CASE WHEN cut_job_id=10 THEN '10' END WHERE cut_job_id IN (10,11)");
    expect(await detail()).toMatchObject({
      cutJob: { cutJobId: 10, cutNumber: '10' }, bathCutJob: { cutJobId: 11, cutNumber: '—' },
    });
    expect((await read()).find((p) => p.cutJobId === 10)?.cutNumber).toBe('10');
    expect((await reader.loadSnapshot(7, false)).details[0]).not.toHaveProperty('cutJob');
  });

  it('keeps preferences personal and independent of simultaneous and legacy column saves', async () => {
    const orderDetailColumns = { orderShow: { order: ['height'], hidden: ['width'] } };
    await Promise.all([
      prefs.updateUserPreferences(1, { orderCutExpanded: true }),
      prefs.updateUserPreferences(1, { orderDetailColumns }),
    ]);
    expect(await prefs.getUserPreferences(1)).toMatchObject({ orderDetailColumns, orderCutExpanded: true });
    expect(await prefs.getUserPreferences(2)).toMatchObject({ orderDetailColumns: {}, orderCutExpanded: false });
    const legacy = { orderEdit: { order: ['width'], hidden: [] } };
    expect(await prefs.updateUserPreferences(1, { orderDetailColumns: legacy }))
      .toMatchObject({ orderDetailColumns: legacy, orderCutExpanded: true });
    expect(await prefs.updateUserPreferences(1, { orderCutExpanded: false }))
      .toMatchObject({ orderDetailColumns: legacy, orderCutExpanded: false });
    expect((await db.query('SELECT order_detail_columns FROM user_preferences WHERE user_id=1')).rows[0].order_detail_columns).toEqual(legacy);
    expect(await prefs.updateUserPreferences(1, { orderDetailColumns, orderCutExpanded: true }))
      .toMatchObject({ orderDetailColumns, orderCutExpanded: true });
    // A pre-feature server replacing the entire JSON during rollback can only reset this new display option.
    await db.query('UPDATE user_preferences SET order_detail_columns=$1 WHERE user_id=1', [legacy]);
    expect(await prefs.getUserPreferences(1)).toMatchObject({ orderDetailColumns: legacy, orderCutExpanded: false });
  });
});
