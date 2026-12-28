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
      (1, 'E2E-A', 'production_order', false, $1), (2, 'E2E-B', 'production_order', false, $1),
      (3, 'E2E-C', 'production_order', true, $1), (4, 'E2E-C', 'production_order', false, $1), (5, 'E2E-D', 'production_order', false, $1)`, [open]);
    // Detail 10 was transferred from order 1 to order 2; 11, 12, 13 belong to order 2. All at «Закатан».
    await admin.query(`INSERT INTO ${S}.order_details (detail_id, order_id, quantity, delete_flag, sheet_material_type_id, production_status_id,
      width, height) VALUES (10, 2, 1, false, 1, $1, 100, 200), (11, 2, 1, false, 1, $1, 100, 200), (12, 2, 1, false, 1, $1, 100, 200),
      (13, 2, 1, false, 1, $1, 100, 200), (14, 2, 1, true, 1, $1, 100, 200)`, [lam]);
    // Order 3 was deleted; order 4 took over its name and has a detail of the same number and size.
    await admin.query(`INSERT INTO ${S}.order_details (detail_id, order_id, detail_number, quantity, delete_flag, sheet_material_type_id, width, height)
      VALUES (30, 3, 1, 2, false, 1, 300, 400), (40, 4, 1, 2, false, 1, 300, 400), (50, 5, 1, 1, false, 1, 500, 600)`);
    // The current vacuum result of a live cut job; its placements keep the HISTORICAL order 1 (append-only).
    // Detail 14 was deleted after the calculation. Job 2 has a placement whose detail does not exist.
    await admin.query(`INSERT INTO ${S}.cut_job (cut_job_id, status, current_cut_result_id, created_at) VALUES (1, 'ready', 100, '2026-12-01 10:00:00'),
      (2, 'ready', 200, '2026-12-01 11:00:00')`);
    await admin.query(`INSERT INTO ${S}.cut_result (cut_result_id, cut_job_id, result_no, created_at, snapshot_digest) VALUES (100, 1, 1, now(), 'd'), (200, 2, 1, now(), 'd')`);
    await admin.query(`INSERT INTO ${S}.cut_result_board_projection (cut_result_id, is_vacuum, snapshot_digest) VALUES (100, true, 'd'), (200, true, 'd')`);
    await admin.query(`INSERT INTO ${S}.cut_result_sheet_map (cut_result_sheet_map_id, cut_result_id, is_effective) VALUES (1, 100, true), (2, 200, true)`);
    await admin.query(`INSERT INTO ${S}.cut_result_placement (cut_result_placement_id, cut_result_id, cut_result_sheet_map_id, order_id, order_detail_id)
      VALUES (1, 100, 1, 1, 10), (2, 100, 1, 2, 11), (3, 100, 1, 2, 12), (4, 100, 1, 2, 13), (5, 100, 1, 2, 14),
        (6, 200, 2, 2, 11), (7, 200, 2, 2, 998)`);
    // Provenance of «Закатан»: 10 — manual batch (no related entity) followed by an unrelated later packing change;
    // 11 — automation caused by an order status change; 12 — database auto change; 13 — no transition recorded.
    await admin.query(`INSERT INTO ${S}.audit_log (audit_id, event, entity_type, entity_id, status_code, related_order_id, diff_json, metadata_json, created_at) VALUES
      (gen_random_uuid(), 'orders.detail_production_status_batch_change', 'order', '2', 'laminated', 2, '{"changedDetailIds":[10]}', '{"changedDetailIds":[10]}', now() - interval '3 hours'),
      (gen_random_uuid(), 'orders.detail_production_status_change', 'order_detail', '10', 'packed', 2, '{}', '{}', now() - interval '1 hour'),
      (gen_random_uuid(), 'orders.detail_production_status_batch_change', 'order', '2', 'laminated', 2, '{"changedDetailIds":[11]}',
        '{"origin":"automation","eventType":"order.status_changed"}', now() - interval '2 hours'),
      (gen_random_uuid(), 'orders.detail_production_status_auto_change', 'order', '2', NULL, 2,
        '{"transitions":[{"detailId":12,"from":"stocked","to":"laminated"}]}', '{}', now() - interval '2 hours')`);
    // Files: 1 — manual upload; 2 — the same with an item matched by name only; 3 — the current version has its own
    // evidence; 4 — evidence of version 1 only, the items were written again by version 2; 5 — manual, its order was deleted.
    const packet = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    for (const [n, chat, version] of [[1, 'erp-manual-svg-upload', 1], [2, 'erp-manual-svg-upload', 1], [3, 'chat', 1], [4, 'chat', 2]] as const) {
      await admin.query(`INSERT INTO ${S}.cnc_telegram_packets (packet_id, source_chat_id, source_message_id, external_packet_key, source_version,
        material_name, program_name, created_at) VALUES ($1::uuid, $2, $3, $4::text, $5, 'МДФ 16мм', $4::text, now() - interval '5 days')`, [packet(n), chat, n, `e2e-${n}`, version]);
      if (chat !== 'chat') await admin.query(`INSERT INTO ${S}.outbox_events (outbox_event_id, idempotency_key)
        VALUES (gen_random_uuid(), 'cnc-manual-svg:' || $1::text || ':source-1:mdf-card-created')`, [packet(n)]);
      await admin.query(`INSERT INTO ${S}.cnc_telegram_packet_items (packet_item_id, packet_id, source_item_key, order_name, quantity, match_order_id, match_detail_id, created_at)
        VALUES (gen_random_uuid(), $1::uuid, 'a', 'E2E-B', 1, 2, 11, '2026-12-02T10:00:00Z'), (gen_random_uuid(), $1::uuid, 'b', 'E2E-B', 2, $2::bigint, $3::bigint, '2026-12-02T10:00:00Z')`,
      [packet(n), n === 2 ? null : 2, n === 2 ? null : 12]);
      if (chat === 'chat') await admin.query(`INSERT INTO ${S}.cnc_telegram_packet_evidence_set (packet_id, source_version, created_at)
        VALUES ($1::uuid, 1, '2026-12-01T10:00:00Z')`, [packet(n)]);
    }
    await admin.query(`INSERT INTO ${S}.cnc_telegram_packets (packet_id, source_chat_id, source_message_id, external_packet_key, source_version,
      material_name, program_name, created_at) VALUES ($1::uuid, 'erp-manual-svg-upload', 5, 'e2e-5', 1, 'МДФ 16мм', 'e2e-5', now() - interval '5 days')`, [packet(5)]);
    await admin.query(`INSERT INTO ${S}.outbox_events (outbox_event_id, idempotency_key)
      VALUES (gen_random_uuid(), 'cnc-manual-svg:' || $1::text || ':source-1:mdf-card-created')`, [packet(5)]);
    await admin.query(`INSERT INTO ${S}.cnc_telegram_packet_items (packet_item_id, packet_id, source_item_key, source, order_name, detail_number, width_mm, height_mm,
      quantity, match_order_id, match_detail_id, created_at) VALUES (gen_random_uuid(), $1::uuid, 'a', 'vector', 'E2E-C', 1, 300, 400, 2, 3, 30, '2026-12-02T10:00:00Z')`, [packet(5)]);
    // Bazis sets: 1 — one position switched off («не кроить»); 2 — every position switched off, its order on no other card; 3 — a position without a detail.
    await admin.query(`INSERT INTO ${S}.bazis_cut_sets (bazis_cut_set_id, created_at) SELECT n, now() - interval '5 days' FROM generate_series(1, 3) n`);
    await admin.query(`INSERT INTO ${S}.bazis_cut_set_details (bazis_cut_set_detail_id, bazis_cut_set_id, source_type, source_order_detail_id,
      material_name, quantity, cut_enabled) VALUES (1, 1, 'order_detail', 11, 'МДФ 16мм', 3, true), (2, 1, 'order_detail', 10, 'МДФ 16мм', 2, true),
      (3, 1, 'order_detail', 12, 'МДФ 16мм', 1, false), (4, 2, 'order_detail', 50, 'МДФ 16мм', 1, false), (5, 3, 'order_detail', 999, 'МДФ 16мм', 1, true)`);
    await admin.query(`INSERT INTO ${S}.audit_log (audit_id, event, entity_type, entity_id, diff_json, metadata_json, created_at) VALUES
      (gen_random_uuid(), 'bazis_cut_set.detail_removed', 'bazis_cut_set', '1', '{}', '{}', now() - interval '2 days')`);
    await admin.query(`INSERT INTO ${S}.audit_log (audit_id, event, entity_type, entity_id, diff_json, metadata_json, before_json, after_json, created_at) VALUES
      (gen_random_uuid(), 'bazis_cut_set.details_added', 'bazis_cut_set', '2', '{}', '{"addedDetailIds": [50], "orderDetailIds": [50]}', NULL, '{}', now() - interval '3 days'),
      (gen_random_uuid(), 'bazis_cut_set.detail_updated', 'bazis_cut_set', '2', '{}', '{"updatedDetailId": 4}', '{"quantity": 3, "film": null}',
        '{"quantity": 1, "film": null}', now() - interval '2 days'),
      (gen_random_uuid(), 'bazis_cut_set.detail_updated', 'bazis_cut_set', '2', '{}', '{"updatedDetailId": 4}', '{"quantity": 1, "film": null}',
        '{"quantity": 1, "film": "Дуб"}', now() - interval '1 day'),
      (gen_random_uuid(), 'bazis_cut_set.detail_updated', 'bazis_cut_set', '2', '{}', '{"updatedDetailId": 9001}', '{"quantity": 1, "film": null}',
        '{"quantity": 1, "film": "Дуб"}', now() - interval '12 hours'),
      (gen_random_uuid(), 'bazis_cut_set.detail_updated', 'bazis_cut_set', '2', '{}', '{"updatedDetailId": 9001}', '{"quantity": 1, "film": "Дуб"}',
        '{"quantity": 4, "film": "Дуб"}', now() - interval '6 hours')`);
  }, 120_000);

  afterAll(async () => {
    await client.end();
    try {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      expect((await admin.query('SELECT 1 FROM pg_namespace WHERE nspname=$1', [schema])).rows).toHaveLength(0);
    } finally { await admin.end(); }
  }, 120_000);

  it('a transferred detail belongs to its live order in the bath, a deleted one leaves it; lamination provenance follows the real writers', async () => {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
      const s = await loadShadowSnapshot({ query: (t: string, p: unknown) => client.query(t, p as unknown[]) } as never,
        { cursor: null, knownCards: new Set(), absentCards: new Set(), ledgerDetailIds: [] });
      const bath = (id: string) => s.baths.find((b) => b.bathId === id)!;
      expect(s.baths).toHaveLength(2);
      expect(bath('100').items.find((i) => i.detailId === 10)?.orderId).toBe(2);
      expect(bath('100')).toMatchObject({ complete: true, createdAt: '2026-12-01T10:00:00.000Z' });
      expect(bath('100').items.map((i) => i.detailId)).toEqual([10, 11, 12, 13]);
      expect(bath('200')).toMatchObject({ complete: false, items: [{ detailId: 11, quantity: 1 }] });
      expect([10, 11, 12, 13].map((d) => s.details.get(d)?.laminatedBy)).toEqual(['manual', 'cascade', 'cascade', 'unknown']);
      expect(s.details.get(10)?.mdf).toBe(true);
    } finally { await client.query('ROLLBACK'); }
  });

  it('another milling makes a detail another piece, another film does not', async () => {
    const fingerprint = async () => (await loadShadowSnapshot({ query: (t: string, p: unknown) => client.query(t, p as unknown[]) } as never,
      { cursor: null, knownCards: new Set(), absentCards: new Set(), ledgerDetailIds: [] })).details.get(50)!.fingerprint;
    const set = (fields: string) => admin.query(`UPDATE ${schema}.order_details SET ${fields} WHERE detail_id = 50`);
    const before = await fingerprint();
    try {
      await set('film_id = 1');
      expect(await fingerprint()).toBe(before);
      await set('milling_type_id = 1');
      expect(await fingerprint()).not.toBe(before);
    } finally { await set('film_id = NULL, milling_type_id = NULL'); }
  });

  it('a file without evidence of its current version takes the composition from the write time of its items', async () => {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
      const s = await loadShadowSnapshot({ query: (t: string, p: unknown) => client.query(t, p as unknown[]) } as never,
        { cursor: null, knownCards: new Set(), absentCards: new Set(), ledgerDetailIds: [] });
      const versions = (n: number) => s.packets.find((p) => p.packetId.endsWith(String(n)))?.versions;
      const items = [{ detailId: 11, quantity: 1 }, { detailId: 12, quantity: 2 }];
      expect(versions(1)).toEqual([{ sourceVersion: 1, at: '2026-12-02T10:00:00.000Z', items }]);
      expect(versions(2)).toEqual([]);
      expect(versions(3)).toEqual([{ sourceVersion: 1, at: '2026-12-01T10:00:00.000Z', items: [] }]);
      expect(versions(4)).toEqual([{ sourceVersion: 1, at: '2026-12-01T10:00:00.000Z', items: [] },
        { sourceVersion: 2, at: '2026-12-02T10:00:00.000Z', items }]);
      expect(s.packets.find((p) => p.packetId.endsWith('5'))?.items).toEqual([{ detailId: 40, quantity: 2 }]);
      expect(versions(5)).toEqual([]);
    } finally { await client.query('ROLLBACK'); }
  });

  it('a Bazis position switched off is not in the composition; a set with every position off stays on the board', async () => {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
      const s = await loadShadowSnapshot({ query: (t: string, p: unknown) => client.query(t, p as unknown[]) } as never,
        { cursor: null, knownCards: new Set(), absentCards: new Set(), ledgerDetailIds: [] });
      expect(s.bazisSets.map((b) => [b.setId, b.items, b.disabledDetailIds, b.unresolvedCount])).toEqual([
        ['1', [{ detailId: 10, quantity: 2 }, { detailId: 11, quantity: 3 }], [12], 0], ['2', [], [50], 0], ['3', [], [], 1]]);
      // The board credits a switched off position: its detail is compared, though it is on no other card.
      expect(s.details.get(50)).toMatchObject({ orderId: 5, orderOpen: true });
    } finally { await client.query('ROLLBACK'); }
  });

  // Position 9001 has no order detail (an HDF position): its film edit is no fact, its quantity edit is a change of the composition.
  it('the edits of a Bazis set are read: rows added, a quantity changed, a film changed', async () => {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
      const s = await loadShadowSnapshot({ query: (t: string, p: unknown) => client.query(t, p as unknown[]) } as never,
        { cursor: null, knownCards: new Set(), absentCards: new Set(), ledgerDetailIds: [] });
      const facts = s.facts.filter((f) => 'setId' in f && f.setId === '2').sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      expect(facts).toMatchObject([{ kind: 'bazis_composition_changed', removedDetailIds: [] },
        { kind: 'bazis_detail_updated', detailId: 50, incompatible: false, quantityChanged: true },
        { kind: 'bazis_detail_updated', detailId: 50, incompatible: false, quantityChanged: false },
        { kind: 'bazis_composition_changed', removedDetailIds: [] }]);
    } finally { await client.query('ROLLBACK'); }
  });

  it('a known card gets the facts after the cursor; one the last run did not find gets its whole history', async () => {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
      const removals = async (absentCards: ReadonlySet<string>) => (await loadShadowSnapshot({ query: (t: string, p: unknown) => client.query(t, p as unknown[]) } as never,
        { cursor: new Date(Date.now() - 86_400_000).toISOString(), knownCards: new Set(['bazisCutSet:1']), absentCards, ledgerDetailIds: [] }))
        .facts.filter((f) => f.kind === 'bazis_composition_changed' && f.setId === '1').length;
      expect(await removals(new Set())).toBe(0);
      expect(await removals(new Set(['bazisCutSet:1']))).toBe(1);
    } finally { await client.query('ROLLBACK'); }
  });
});
