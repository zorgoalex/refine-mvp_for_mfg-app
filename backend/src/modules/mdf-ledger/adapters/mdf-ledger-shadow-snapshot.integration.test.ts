import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadShadowSnapshot } from './mdf-ledger-shadow-snapshot';

/**
 * The read-phase SQL on real PostgreSQL against a fixture world: every table the snapshot reads is copied (structure only,
 * NOT NULL dropped) into a disposable schema that is the whole search path, so nothing of `public` is read or written.
 * Audit rows have the exact shapes of the real writers (checked on the test database): a manual batch stage change
 * links details through `diff_json.changedDetailIds` only; an automation batch carries `metadata.origin/eventType`; a
 * database auto change lists `diff_json.transitions[{detailId,to}]`.
 */
const enabled = process.env.MDF_ENGINE_INTEGRATION === '1';
const TABLES = ['production_statuses', 'order_statuses', 'orders', 'order_details', 'sheet_material_types', 'materials',
  'cnc_telegram_packets', 'cnc_telegram_packet_items', 'cnc_telegram_packet_whole_order_keys', 'cnc_telegram_packet_evidence_set',
  'cnc_telegram_packet_item_evidence', 'outbox_events', 'app_settings', 'bazis_cut_sets', 'bazis_cut_set_details', 'cut_job', 'cut_result',
  'cut_result_board_projection', 'cut_result_archive_state', 'cut_result_placement', 'cut_result_sheet_map', 'audit_log',
  'audit_log_related_entity', 'order_production_rounds', 'order_production_round_details', 'mdf_board_manual_moves',
  'cnc_chat_sawn_packet_signals'];

describe.skipIf(!enabled)('MDF ledger shadow read phase SQL on real PostgreSQL', { timeout: 120_000 }, () => {
  const schema = `e2e_mdf_ledger_snapshot_${randomUUID().replaceAll('-', '')}`;
  const connection = { host: process.env.PG_TAILSCALE_BIND_IP || process.env.PG_BIND_IP || '127.0.0.1', database: process.env.PG_DB,
    user: process.env.PG_USER, password: process.env.PG_PASSWORD, connectionTimeoutMillis: 5000 };
  const admin = new Client({ ...connection, options: '-c statement_timeout=30000' });
  const client = new Client({ ...connection, options: `-c search_path=${schema},pg_catalog -c statement_timeout=30000` });

  beforeAll(async () => {
    await admin.connect(); await client.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    for (const table of TABLES) {
      // Indexes keep the primary keys (the SQL relies on their functional dependency in GROUP BY).
      await admin.query(`CREATE TABLE ${schema}.${table} (LIKE public.${table} INCLUDING DEFAULTS INCLUDING INDEXES)`);
      const columns = (await admin.query(`SELECT c.column_name FROM information_schema.columns c
        WHERE c.table_schema = $1 AND c.table_name = $2 AND c.is_nullable = 'NO' AND NOT EXISTS (
          SELECT 1 FROM information_schema.key_column_usage k JOIN information_schema.table_constraints t USING (constraint_schema, constraint_name)
          WHERE t.constraint_type = 'PRIMARY KEY' AND k.table_schema = c.table_schema AND k.table_name = c.table_name AND k.column_name = c.column_name)`,
      [schema, table])).rows;
      for (const c of columns) await admin.query(`ALTER TABLE ${schema}.${table} ALTER COLUMN ${c.column_name} DROP NOT NULL`);
    }
    await admin.query(`INSERT INTO ${schema}.production_statuses SELECT * FROM public.production_statuses`);
    await admin.query(`INSERT INTO ${schema}.order_statuses SELECT * FROM public.order_statuses`);
    const S = schema;
    const lam = (await admin.query(`SELECT production_status_id FROM ${S}.production_statuses WHERE production_status_code = 'laminated'`)).rows[0].production_status_id;
    const open = (await admin.query(`SELECT order_status_id FROM ${S}.order_statuses WHERE lower(order_status_name) = 'в производстве'`)).rows[0].order_status_id;
    await admin.query(`INSERT INTO ${S}.sheet_material_types (sheet_material_type_id, name, thickness_mm) VALUES (1, 'МДФ 16мм', 16)`);
    await admin.query(`INSERT INTO ${S}.orders (order_id, order_name, order_kind, delete_flag, order_status_id) VALUES
      (1, 'E2E-A', 'production_order', false, $1), (2, 'E2E-B', 'production_order', false, $1)`, [open]);
    // Detail 10 was transferred from order 1 to order 2; 11, 12, 13 belong to order 2. All at «Закатан».
    await admin.query(`INSERT INTO ${S}.order_details (detail_id, order_id, quantity, delete_flag, sheet_material_type_id, production_status_id,
      width, height) VALUES (10, 2, 1, false, 1, $1, 100, 200), (11, 2, 1, false, 1, $1, 100, 200), (12, 2, 1, false, 1, $1, 100, 200),
      (13, 2, 1, false, 1, $1, 100, 200)`, [lam]);
    // The current vacuum result of a live cut job; its placements keep the HISTORICAL order 1 (append-only).
    await admin.query(`INSERT INTO ${S}.cut_job (cut_job_id, status, current_cut_result_id) VALUES (1, 'ready', 100)`);
    await admin.query(`INSERT INTO ${S}.cut_result (cut_result_id, cut_job_id, result_no, created_at, snapshot_digest) VALUES (100, 1, 1, now(), 'd')`);
    await admin.query(`INSERT INTO ${S}.cut_result_board_projection (cut_result_id, is_vacuum, snapshot_digest) VALUES (100, true, 'd')`);
    await admin.query(`INSERT INTO ${S}.cut_result_sheet_map (cut_result_sheet_map_id, cut_result_id, is_effective) VALUES (1, 100, true)`);
    await admin.query(`INSERT INTO ${S}.cut_result_placement (cut_result_placement_id, cut_result_id, cut_result_sheet_map_id, order_id, order_detail_id)
      VALUES (1, 100, 1, 1, 10), (2, 100, 1, 2, 11), (3, 100, 1, 2, 12), (4, 100, 1, 2, 13)`);
    // Provenance of «Закатан»: 10 — manual batch (no related entity) followed by an unrelated later packing change;
    // 11 — automation caused by an order status change; 12 — database auto change; 13 — no transition recorded.
    await admin.query(`INSERT INTO ${S}.audit_log (audit_id, event, entity_type, entity_id, status_code, related_order_id, diff_json, metadata_json, created_at) VALUES
      (gen_random_uuid(), 'orders.detail_production_status_batch_change', 'order', '2', 'laminated', 2, '{"changedDetailIds":[10]}', '{"changedDetailIds":[10]}', now() - interval '3 hours'),
      (gen_random_uuid(), 'orders.detail_production_status_change', 'order_detail', '10', 'packed', 2, '{}', '{}', now() - interval '1 hour'),
      (gen_random_uuid(), 'orders.detail_production_status_batch_change', 'order', '2', 'laminated', 2, '{"changedDetailIds":[11]}',
        '{"origin":"automation","eventType":"order.status_changed"}', now() - interval '2 hours'),
      (gen_random_uuid(), 'orders.detail_production_status_auto_change', 'order', '2', NULL, 2,
        '{"transitions":[{"detailId":12,"from":"stocked","to":"laminated"}]}', '{}', now() - interval '2 hours')`);
  }, 120_000);

  afterAll(async () => {
    await client.end();
    try {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      expect((await admin.query('SELECT 1 FROM pg_namespace WHERE nspname=$1', [schema])).rows).toHaveLength(0);
    } finally { await admin.end(); }
  }, 120_000);

  it('a transferred detail belongs to its live order in the bath; lamination provenance follows the real writers', async () => {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
      const s = await loadShadowSnapshot({ query: (t, p) => client.query(t, p as unknown[]) } as never,
        { cursor: null, ledgerPacketIds: [], ledgerSetIds: [], ledgerBathIds: [], ledgerDetailIds: [] });
      expect(s.baths).toHaveLength(1);
      expect(s.baths[0]!.items.find((i) => i.detailId === 10)?.orderId).toBe(2);
      expect(s.baths[0]!.complete).toBe(true);
      expect([10, 11, 12, 13].map((d) => s.details.get(d)?.laminatedBy)).toEqual(['manual', 'cascade', 'cascade', 'unknown']);
      expect(s.details.get(10)?.mdf).toBe(true);
    } finally { await client.query('ROLLBACK'); }
  });
});
