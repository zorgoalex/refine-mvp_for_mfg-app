// Shadow reconstructor: the read phase.
// Runs inside ONE `REPEATABLE READ READ ONLY` transaction opened by the caller: every query below sees the same moment,
// and the legacy board inputs are read in the same transaction (comparison by one snapshot). Plain SELECTs only.
import type { DatabaseClient } from '../../../database/database.types';
import { mdfCutReadinessCtes } from '../../../shared/cnc-material/cut-readiness-sql';
import { mdfBazisRowSql, mdfDetailSql, mdfPacketSql } from '../domain/mdf-ledger-classification';
import { selectMdfBath, type MdfBathPlacement } from '../domain/mdf-ledger-bath-selection';
import type {
  ShadowBath, ShadowBazisSet, ShadowCardItem, ShadowDetail, ShadowFact, ShadowManualMove, ShadowPacket, ShadowSnapshot,
} from '../domain/mdf-ledger-shadow-types';

/** Cards with no link to an open order are taken for this many days (user decision). */
export const SHADOW_UNLINKED_WINDOW_DAYS = 60;

export interface ShadowReadScope {
  /** Facts are read after this server moment; null on the first run (full history of the cards in scope). */
  cursor: string | null;
  /** Cards the reconstructor has a source state for, keys `packet:<id>`, `bazisCutSet:<id>`, `bath:<id>`: always in scope
   * (a closing order must not drop out). A card not among them gets its full journal history, not only the facts after
   * the cursor. */
  knownCards: ReadonlySet<string>;
  /** Those of them the last run did not find (a Bazis set without positions, a hidden file): their facts since then were
   * never read, so they get the full history too. */
  absentCards: ReadonlySet<string>;
  /** Details with ledger rows: always in scope. */
  ledgerDetailIds: readonly number[];
}

const OPEN_ORDER = `o.delete_flag = false AND o.order_kind = 'production_order'
  AND COALESCE(os.sort_order < (SELECT MIN(sort_order) FROM order_statuses WHERE lower(trim(order_status_name)) = 'выдан'), true)
  AND lower(trim(COALESCE(os.order_status_name, ''))) NOT IN ('выдан', 'завершен', 'завершён')`;

/** The snapshot types are read-only for the core; here the lists are being filled. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] extends ReadonlyArray<infer E> ? E[] : T[K] };

const num = (v: unknown) => Number(v);
const iso = (v: unknown) => new Date(v as string).toISOString();

export async function loadShadowSnapshot(db: DatabaseClient, scope: ShadowReadScope): Promise<ShadowSnapshot> {
  const q = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    db.query<T>(sql, params).then((r) => r.rows);
  const windowDays = `${SHADOW_UNLINKED_WINDOW_DAYS} days`;
  const knownIds = (kind: string) => [...scope.knownCards].filter((key) => key.startsWith(`${kind}:`)).map((key) => key.slice(kind.length + 1));

  const [meta] = await q<{ now: string; packed: number | null; laminated: number | null; issued: number | null }>(`
    WITH ${mdfCutReadinessCtes()}
    SELECT now()::text AS now, t.packed, t.issued,
      (SELECT COALESCE(MIN(sort_order) FILTER (WHERE lower(trim(COALESCE(production_status_code, ''))) = 'laminated'),
        MIN(sort_order) FILTER (WHERE lower(trim(production_status_name)) = 'закатан')) FROM production_statuses) AS laminated
    FROM mdf_cut_thresholds t`);

  // Packets: the legacy publication predicate + window + already in the ledger. Items resolved by the legacy CTE
  // (direct and inferred matches), summed per detail; live owner from the resolved detail.
  const packetRows = await q<{
    packet_id: string; source_version: string; created_at: string; rework: boolean; completed: boolean; returned: boolean;
    detail_id: string | null; order_id: string | null; quantity: string; item_mdf: boolean | null; unresolved: string;
  }>(`
    WITH ${mdfCutReadinessCtes({ packetPredicate: `p.mdf_board_hidden_at IS NULL
      AND COALESCE(p.mdf_board_card_kind, 'machine_file') = 'machine_file'
      AND (p.source_chat_id IS DISTINCT FROM 'erp-manual-svg-upload' OR EXISTS (
        SELECT 1 FROM outbox_events e WHERE e.idempotency_key = 'cnc-manual-svg:' || p.packet_id::text
          || ':source-' || p.source_version::text || ':mdf-card-created'))
      AND ${mdfPacketSql('p.material_name', 'p.program_name', 'p.external_packet_key', 'p.comments_json')}
      AND (COALESCE(p.source_created_at, p.created_at) >= now() - interval '${windowDays}'
        OR p.packet_id::text = ANY($1::text[])
        -- Linked to an open order as the legacy board links it: matched order, order name, «весь заказ» key.
        OR EXISTS (SELECT 1 FROM cnc_telegram_packet_items si JOIN orders o
            ON o.order_id = si.match_order_id OR (si.match_order_id IS NULL AND lower(trim(o.order_name)) = lower(trim(si.order_name)))
          LEFT JOIN order_statuses os ON os.order_status_id = o.order_status_id
          WHERE si.packet_id = p.packet_id AND ${OPEN_ORDER})
        OR EXISTS (SELECT 1 FROM cnc_telegram_packet_whole_order_keys w JOIN orders o ON lower(trim(o.order_name)) = w.order_key
          LEFT JOIN order_statuses os ON os.order_status_id = o.order_status_id
          WHERE w.packet_id = p.packet_id AND ${OPEN_ORDER}))` })}
    SELECT p.packet_id::text, p.source_version::text, COALESCE(p.source_created_at, p.created_at)::text AS created_at,
      COALESCE(p.rework, false) AS rework,
      (p.completion_status = 'completed' OR COALESCE(p.thumbs_up, false)) AS completed,
      COALESCE(p.mdf_completion_returned, false) AS returned,
      i.detail_id::text, i.order_id::text, COALESCE(SUM(i.quantity), 0)::text AS quantity,
      BOOL_AND(${mdfDetailSql('smt.name', 'm.material_name')}) AS item_mdf,
      COUNT(*) FILTER (WHERE i.has_item AND i.detail_id IS NULL)::text AS unresolved
    FROM mdf_source_packets s JOIN cnc_telegram_packets p ON p.packet_id = s.packet_id
    LEFT JOIN mdf_resolved_packet_items i ON i.packet_id = p.packet_id
    LEFT JOIN order_details d ON d.detail_id = i.detail_id
    LEFT JOIN sheet_material_types smt ON smt.sheet_material_type_id = d.sheet_material_type_id
    LEFT JOIN materials m ON m.material_id = d.material_id
    GROUP BY p.packet_id, i.detail_id, i.order_id
    ORDER BY p.packet_id, i.detail_id`, [knownIds('packet')]);

  const packetIds = [...new Set(packetRows.map((r) => r.packet_id))];
  // Every evidence version (header), its matched items if any: a version without matched items is an empty version,
  // never replaced by an older one.
  const versionRows = packetIds.length ? await q<{ packet_id: string; source_version: string; at: string; detail_id: string | null; quantity: string | null }>(`
    SELECT s.packet_id::text, s.source_version::text, s.created_at::text AS at, e.match_detail_id::text AS detail_id,
      SUM(e.quantity)::text AS quantity
    FROM cnc_telegram_packet_evidence_set s
    LEFT JOIN cnc_telegram_packet_item_evidence e
      ON e.packet_id = s.packet_id AND e.source_version = s.source_version AND e.match_detail_id IS NOT NULL
    WHERE s.packet_id::text = ANY($1::text[])
    GROUP BY s.packet_id, s.source_version, s.created_at, e.match_detail_id`, [packetIds]) : [];
  // Manual uploads have no evidence version. Item rows are only deleted and inserted, never changed in place (a detail
  // transfer changes the order link alone), so their write time is the time of the current composition. Only a match to
  // a live detail counts: an inferred one, also in place of a deleted detail, proves nothing about the past.
  const itemTimeRows = packetIds.length ? await q<{ packet_id: string; at: string }>(`
    SELECT i.packet_id::text, MAX(i.created_at)::text AS at
    FROM cnc_telegram_packet_items i JOIN cnc_telegram_packets p ON p.packet_id = i.packet_id
    LEFT JOIN order_details d ON d.detail_id = i.match_detail_id AND d.delete_flag = false
    LEFT JOIN orders o ON o.order_id = d.order_id AND o.order_id = i.match_order_id AND o.delete_flag = false
    WHERE p.packet_id::text = ANY($1::text[]) AND NOT EXISTS (SELECT 1 FROM cnc_telegram_packet_evidence_set s
      WHERE s.packet_id = p.packet_id AND s.source_version = p.source_version)
    GROUP BY i.packet_id HAVING BOOL_AND(o.order_id IS NOT NULL)`, [packetIds]) : [];
  const wholeOrderRows = packetIds.length ? await q<{ packet_id: string; order_id: string }>(`
    WITH ${mdfCutReadinessCtes()}
    SELECT w.packet_id::text, k.order_id::text FROM cnc_telegram_packet_whole_order_keys w
    JOIN mdf_unique_order_keys k ON k.order_key = w.order_key WHERE w.packet_id::text = ANY($1::text[])`, [packetIds]) : [];

  const packets = new Map<string, Mutable<ShadowPacket>>();
  for (const r of packetRows) {
    let p = packets.get(r.packet_id);
    if (!p) {
      p = { packetId: r.packet_id, sourceVersion: num(r.source_version), createdAt: iso(r.created_at), rework: r.rework,
        items: [], unresolvedCount: 0, wholeOrderIds: [], completed: r.completed, returned: r.returned, versions: [] };
      packets.set(r.packet_id, p);
    }
    p.unresolvedCount += num(r.unresolved);
    if (r.detail_id !== null && r.item_mdf !== false && num(r.quantity) > 0) p.items.push({ detailId: num(r.detail_id), quantity: num(r.quantity) });
  }
  const versionItems = new Map<string, ShadowCardItem[]>();
  for (const r of versionRows) {
    const key = `${r.packet_id}:${r.source_version}`;
    let items = versionItems.get(key);
    if (!items) {
      versionItems.set(key, items = []);
      packets.get(r.packet_id)!.versions.push({ sourceVersion: num(r.source_version), at: iso(r.at), items });
    }
    if (r.detail_id !== null) items.push({ detailId: num(r.detail_id), quantity: num(r.quantity) });
  }
  for (const r of itemTimeRows) {
    const p = packets.get(r.packet_id)!;
    p.versions.push({ sourceVersion: p.sourceVersion, at: iso(r.at), items: [...p.items] });
  }
  for (const r of wholeOrderRows) packets.get(r.packet_id)!.wholeOrderIds.push(num(r.order_id));

  // Bazis sets: MDF rows (own material text, not typed HDF), cut_enabled, order detail rows, live owner.
  // Rows switched off («не кроить») keep the set itself, also with every position off, and explain a difference with the
  // legacy board.
  const setRows = await q<{ set_id: string; created_at: string; detail_id: string | null; quantity: string; enabled: boolean }>(`
    SELECT s.bazis_cut_set_id::text AS set_id, s.created_at::text, d.detail_id::text,
      COALESCE(SUM(i.quantity), 0)::text AS quantity, i.cut_enabled AS enabled
    FROM bazis_cut_sets s
    JOIN bazis_cut_set_details i ON i.bazis_cut_set_id = s.bazis_cut_set_id
    LEFT JOIN order_details d ON d.detail_id = i.source_order_detail_id AND d.delete_flag = false
    -- Sets made before source_type existed have it NULL; the legacy board reads them by source_order_detail_id.
    WHERE COALESCE(i.source_type, 'order_detail') = 'order_detail'
      AND ${mdfBazisRowSql('i.material_name', 'i.source_order_hdf_detail_id IS NOT NULL')}
      AND (s.created_at >= now() - interval '${windowDays}' OR s.bazis_cut_set_id::text = ANY($1::text[])
        OR EXISTS (SELECT 1 FROM bazis_cut_set_details si JOIN order_details sd ON sd.detail_id = si.source_order_detail_id
          JOIN orders o ON o.order_id = sd.order_id LEFT JOIN order_statuses os ON os.order_status_id = o.order_status_id
          WHERE si.bazis_cut_set_id = s.bazis_cut_set_id AND ${OPEN_ORDER}))
    GROUP BY s.bazis_cut_set_id, s.created_at, d.detail_id, i.cut_enabled
    ORDER BY s.bazis_cut_set_id, d.detail_id`, [knownIds('bazisCutSet')]);
  const sets = new Map<string, Mutable<ShadowBazisSet>>();
  for (const r of setRows) {
    let s = sets.get(r.set_id);
    if (!s) { s = { setId: r.set_id, createdAt: iso(r.created_at), items: [], disabledDetailIds: [], unresolvedCount: 0 }; sets.set(r.set_id, s); }
    if (!r.enabled) {
      if (r.detail_id !== null) s.disabledDetailIds.push(num(r.detail_id));
      continue;
    }
    if (r.detail_id !== null) s.items.push({ detailId: num(r.detail_id), quantity: num(r.quantity) });
    else s.unresolvedCount += 1;
  }

  // Baths: the current result of a non-archived cut job, with a fresh vacuum projection and not hidden from the board; the
  // core (`selectMdfBath`) reads its composition.
  const bathRows = await q<{
    cut_result_id: string; created_at: string; order_id: string | null; detail_id: string | null; quantity: string;
    effective: boolean; hdf: boolean; mdf: boolean | null; deleted: boolean;
  }>(`
    WITH jobs AS (
      SELECT j.cut_job_id FROM cut_job j
      WHERE j.status <> 'archived' AND j.current_cut_result_id IS NOT NULL
        AND (j.current_cut_result_id::text = ANY($1::text[]) OR EXISTS (
          SELECT 1 FROM cut_result_placement pl JOIN order_details pd ON pd.detail_id = pl.order_detail_id
          JOIN orders o ON o.order_id IN (pl.order_id, pd.order_id)
          LEFT JOIN order_statuses os ON os.order_status_id = o.order_status_id
          WHERE pl.cut_result_id = j.current_cut_result_id AND ${OPEN_ORDER})
          OR EXISTS (SELECT 1 FROM cut_result r WHERE r.cut_result_id = j.current_cut_result_id
            AND r.created_at >= now() - interval '${windowDays}'))
    ), results AS MATERIALIZED (
      -- The date of the job: a recalculated bath keeps its place in the queue.
      SELECT r.cut_result_id, j.created_at AT TIME ZONE 'UTC' AS created_at
      FROM jobs JOIN cut_job j USING (cut_job_id)
      JOIN cut_result r ON r.cut_result_id = j.current_cut_result_id
      JOIN cut_result_board_projection b ON b.cut_result_id = r.cut_result_id AND b.is_vacuum AND b.snapshot_digest = r.snapshot_digest
      LEFT JOIN cut_result_archive_state archive ON archive.cut_job_id = r.cut_job_id AND archive.result_no = r.result_no
      WHERE archive.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM cnc_telegram_packets seed WHERE seed.svg_cut_result_id = r.cut_result_id
        AND seed.mdf_board_card_kind = 'bath_seed' AND seed.mdf_board_hidden_at IS NOT NULL)
    )
    SELECT res.cut_result_id::text, res.created_at::text, d.order_id::text, d.detail_id::text AS detail_id, COUNT(pl.*)::text AS quantity,
      COALESCE(sheet.is_effective, false) AS effective, (pl.order_hdf_detail_id IS NOT NULL) AS hdf,
      BOOL_AND(${mdfDetailSql('smt.name', 'm.material_name')}) AS mdf,
      COALESCE(d.delete_flag, false) AS deleted
    FROM results res
    LEFT JOIN cut_result_placement pl ON pl.cut_result_id = res.cut_result_id
    LEFT JOIN cut_result_sheet_map sheet ON sheet.cut_result_sheet_map_id = pl.cut_result_sheet_map_id
    -- The owner is the live detail's order (a transfer moves the detail; the placement keeps its historical order).
    LEFT JOIN order_details d ON d.detail_id = pl.order_detail_id
    LEFT JOIN sheet_material_types smt ON smt.sheet_material_type_id = d.sheet_material_type_id
    LEFT JOIN materials m ON m.material_id = d.material_id
    GROUP BY res.cut_result_id, res.created_at, d.order_id, d.detail_id, d.delete_flag, sheet.is_effective, (pl.order_hdf_detail_id IS NOT NULL)`,
  [knownIds('bath')]);
  const results = new Map<string, { createdAt: string; placements: MdfBathPlacement[] }>();
  for (const r of bathRows) {
    if (r.quantity === '0') continue; // a result without placements
    let result = results.get(r.cut_result_id);
    if (!result) { result = { createdAt: iso(r.created_at), placements: [] }; results.set(r.cut_result_id, result); }
    result.placements.push({ orderId: r.order_id === null ? null : num(r.order_id), detailId: r.detail_id === null ? null : num(r.detail_id),
      quantity: num(r.quantity), effectiveSheet: r.effective, hdf: r.hdf, mdf: r.mdf !== false, deleted: r.deleted });
  }
  const baths: ShadowBath[] = [];
  for (const [bathId, { createdAt, placements }] of results) {
    const composition = selectMdfBath(placements);
    if (composition) baths.push({ bathId, createdAt, ...composition });
  }

  // Details of every card in scope and of the ledger, plus every live detail of the open orders they belong to and of the
  // orders named by «весь заказ»: an order's demand includes positions not on any card yet.
  const detailIds = new Set<number>(scope.ledgerDetailIds);
  for (const card of [...packets.values(), ...sets.values(), ...baths]) for (const i of card.items) detailIds.add(i.detailId);
  // The legacy board credits a switched off position, so its order is compared too.
  for (const s of sets.values()) for (const detailId of s.disabledDetailIds) detailIds.add(detailId);
  const orderIds = new Set<number>();
  for (const p of packets.values()) for (const o of p.wholeOrderIds) orderIds.add(o);
  if (detailIds.size) {
    for (const r of await q<{ order_id: string }>('SELECT DISTINCT order_id::text FROM order_details WHERE detail_id = ANY($1::bigint[])',
      [[...detailIds]])) orderIds.add(num(r.order_id));
  }
  const detailRows = detailIds.size || orderIds.size ? await q<{
    detail_id: string; order_id: string; open: boolean; quantity: string; stage: number | null; fingerprint: string; mdf: boolean;
  }>(`
    SELECT d.detail_id::text, d.order_id::text, (${OPEN_ORDER}) AS open, COALESCE(d.quantity, 0)::text AS quantity,
      ps.sort_order AS stage, ${mdfDetailSql('smt.name', 'm.material_name')} AS mdf,
      md5(jsonb_build_array(d.width, d.height, d.sheet_material_type_id, smt.thickness_mm,
        ${mdfDetailSql('smt.name', 'm.material_name')}, d.milling_type_id)::text) AS fingerprint
    FROM order_details d JOIN orders o ON o.order_id = d.order_id
    LEFT JOIN order_statuses os ON os.order_status_id = o.order_status_id
    LEFT JOIN production_statuses ps ON ps.production_status_id = d.production_status_id
    LEFT JOIN sheet_material_types smt ON smt.sheet_material_type_id = d.sheet_material_type_id
    LEFT JOIN materials m ON m.material_id = d.material_id
    WHERE d.delete_flag = false AND (d.detail_id = ANY($1::bigint[]) OR (d.order_id = ANY($2::bigint[]) AND ${OPEN_ORDER}))`,
  [[...detailIds], [...orderIds]]) : [];
  const allDetailIds = detailRows.map((r) => num(r.detail_id));
  // The latest transition of each detail INTO «Закатан»: a single or batch change
  // (the batch writer links details through `changedDetailIds`, not related entities) or a database auto change.
  // An automation caused by an order status change, or an auto change, is a cascade; no transition found — unknown.
  const laminatedRows = detailRows.filter((r) => meta.laminated !== null && r.stage !== null && r.stage >= meta.laminated);
  const laminatedIds = laminatedRows.map((r) => num(r.detail_id));
  const laminatedOrders = [...new Set(laminatedRows.map((r) => num(r.order_id)))];
  const provenance = new Map((laminatedIds.length ? await q<{ detail_id: string; kind: string }>(`
    WITH transitions AS (
      SELECT re.entity_id AS detail_id, a.created_at, a.audit_id,
        CASE WHEN a.metadata_json->>'origin' = 'automation' AND a.metadata_json->>'eventType' = 'order.status_changed'
          THEN 'cascade' ELSE 'manual' END AS kind
      FROM audit_log a JOIN audit_log_related_entity re ON re.audit_id = a.audit_id AND re.entity_type = 'order_detail'
      WHERE a.event IN ('orders.detail_production_status_change', 'orders.detail_production_status_batch_change')
        AND a.status_code = 'laminated' AND re.entity_id = ANY($1::bigint[])
      UNION ALL
      SELECT x.value::bigint, a.created_at, a.audit_id,
        CASE WHEN a.metadata_json->>'origin' = 'automation' AND a.metadata_json->>'eventType' = 'order.status_changed'
          THEN 'cascade' ELSE 'manual' END
      FROM audit_log a CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(a.diff_json->'changedDetailIds', '[]'::jsonb)) x(value)
      WHERE a.event = 'orders.detail_production_status_batch_change' AND a.status_code = 'laminated'
        AND a.related_order_id = ANY($2::bigint[]) AND x.value::bigint = ANY($1::bigint[])
      UNION ALL
      SELECT (t->>'detailId')::bigint, a.created_at, a.audit_id, 'cascade'
      FROM audit_log a CROSS JOIN LATERAL jsonb_array_elements(COALESCE(a.diff_json->'transitions', '[]'::jsonb)) t
      WHERE a.event = 'orders.detail_production_status_auto_change' AND t->>'to' = 'laminated'
        AND (t->>'detailId')::bigint = ANY($1::bigint[])
    )
    SELECT DISTINCT ON (detail_id) detail_id::text, kind FROM transitions ORDER BY detail_id, created_at DESC, audit_id DESC`,
  [laminatedIds, laminatedOrders]) : []).map((r) => [num(r.detail_id), r.kind as 'manual' | 'cascade']));
  const roundRows = allDetailIds.length ? await q<{ detail_id: string; round_id: string; added_at: string; closed_at: string | null; close_reason: string | null }>(`
    SELECT rd.detail_id::text, r.order_production_round_id::text AS round_id, rd.added_at::text,
      r.closed_at::text, r.close_reason
    FROM order_production_round_details rd JOIN order_production_rounds r USING (order_production_round_id)
    WHERE rd.detail_id = ANY($1::bigint[])`, [allDetailIds]) : [];
  const details = new Map<number, Mutable<ShadowDetail>>();
  for (const r of detailRows) {
    details.set(num(r.detail_id), { detailId: num(r.detail_id), orderId: num(r.order_id), orderOpen: r.open, quantity: num(r.quantity),
      stageRank: r.stage, laminatedBy: null, fingerprint: r.fingerprint, mdf: r.mdf, rounds: [] });
  }
  for (const id of laminatedIds) details.get(id)!.laminatedBy = provenance.get(id) ?? 'unknown';
  for (const r of roundRows) {
    details.get(num(r.detail_id))!.rounds.push({ roundId: num(r.round_id), addedAt: iso(r.added_at),
      closedAt: r.closed_at === null ? null : iso(r.closed_at), closeReason: r.close_reason });
  }

  const moveRows = await q<{ card_kind: string; card_id: string; target_column: string; at: string }>(`
    SELECT m.card_kind, m.card_id, m.target_column, m.updated_at::text AS at
    FROM mdf_board_manual_moves m WHERE m.card_kind IN ('packet', 'bazisCutSet', 'bath')`);
  const manualMoves: ShadowManualMove[] = moveRows.map((r) => ({
    cardKind: r.card_kind as ShadowManualMove['cardKind'], cardId: r.card_kind === 'bath' ? r.card_id.replace(/^cut-result:/, '') : r.card_id,
    target: r.target_column as ShadowManualMove['target'], at: iso(r.at),
  }));

  const withoutFacts = (key: string) => !scope.knownCards.has(key) || scope.absentCards.has(key);
  const facts = await loadShadowFacts(q, scope.cursor, packetIds, [...sets.keys()], {
    packets: packetIds.filter((id) => withoutFacts(`packet:${id}`)),
    sets: [...sets.keys()].filter((id) => withoutFacts(`bazisCutSet:${id}`)),
    baths: baths.map((b) => b.bathId).filter((id) => withoutFacts(`bath:${id}`)),
  });
  return {
    snapshotAt: iso(meta.now), details, packets: [...packets.values()], bazisSets: [...sets.values()], baths, manualMoves, facts,
    thresholds: { packed: meta.packed, laminated: meta.laminated, issued: meta.issued },
  };
}

const INCOMPATIBLE_BAZIS_FIELDS = ['cutEnabled', 'materialType', 'materialName', 'thicknessMm', 'cutLengthMm', 'cutWidthMm',
  'finishedLengthMm', 'finishedWidthMm', 'milling'];

async function loadShadowFacts(
  q: <T extends Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>,
  cursor: string | null, packetIds: readonly string[], setIds: readonly string[],
  fresh: { packets: readonly string[]; sets: readonly string[]; baths: readonly string[] },
): Promise<ShadowFact[]> {
  const since = cursor ?? '1970-01-01T00:00:00Z';
  const facts: ShadowFact[] = [];
  for (const r of await q<{ id: string; packet_id: string; created_at: string; applied_at: string }>(`
    SELECT packet_signal_id::text AS id, packet_id::text, created_at::text, applied_at::text
    FROM cnc_chat_sawn_packet_signals
    WHERE apply_state = 'applied' AND packet_id::text = ANY($2::text[])
      AND (applied_at > $1::timestamptz OR packet_id::text = ANY($3::text[]))`, [since, packetIds, fresh.packets])) {
    facts.push({ kind: 'signal_applied', factId: `signal:${r.id}`, packetId: r.packet_id, registeredAt: iso(r.created_at), at: iso(r.applied_at) });
  }
  for (const r of await q<{ id: string; entity_id: string; version: string | null; completed: boolean; created_at: string }>(`
    SELECT audit_id::text AS id, entity_id, after_json->>'sourceVersion' AS version,
      (after_json->>'completionStatus' = 'completed' OR (after_json->>'thumbsUp')::boolean IS TRUE) AS completed, created_at::text
    FROM audit_log WHERE event = 'cnc.telegram_packet.ingested' AND entity_type = 'cnc_telegram_packet'
      AND entity_id = ANY($2::text[]) AND (created_at > $1::timestamptz OR entity_id = ANY($3::text[]))`,
  [since, packetIds, fresh.packets])) {
    if (r.version === null) continue;
    facts.push({ kind: 'ingest', factId: `audit:${r.id}`, packetId: r.entity_id, sourceVersion: num(r.version), completed: r.completed, at: iso(r.created_at) });
  }
  const freshCards = [...fresh.packets.map((id) => `packet:${id}`), ...fresh.sets.map((id) => `bazisCutSet:${id}`),
    ...fresh.baths.map((id) => `bath:cut-result:${id}`)];
  for (const r of await q<{ id: string; event: string; entity_id: string; status_code: string | null; created_at: string }>(`
    SELECT audit_id::text AS id, event, entity_id, status_code, created_at::text FROM audit_log
    WHERE ((entity_type = 'mdf_board_manual_move' AND event IN ('mdf_board.manual_move.created', 'mdf_board.manual_move.updated', 'mdf_board.manual_move.deleted'))
      OR (entity_type = 'mdf_board_card' AND event = 'mdf_board.production_returned'))
      AND (created_at > $1::timestamptz OR entity_id = ANY($2::text[]))`, [since, freshCards])) {
    const [kind, ...rest] = r.entity_id.split(':');
    if (kind !== 'packet' && kind !== 'bazisCutSet' && kind !== 'bath') continue;
    const cardKind = kind as ShadowManualMove['cardKind'];
    const cardId = rest.join(':').replace(/^cut-result:/, '');
    const factId = `audit:${r.id}`;
    if (r.event === 'mdf_board.production_returned') facts.push({ kind: 'production_return', factId, cardKind, cardId, target: r.status_code ?? '', at: iso(r.created_at) });
    else if (r.event === 'mdf_board.manual_move.deleted') facts.push({ kind: 'manual_move_deleted', factId, cardKind, cardId, at: iso(r.created_at) });
    else facts.push({ kind: 'manual_move', factId, cardKind, cardId, target: r.status_code ?? '', at: iso(r.created_at) });
  }
  if (setIds.length) {
    for (const r of await q<{ id: string; event: string; entity_id: string; detail_id: string | null; before: Record<string, unknown> | null;
      after: Record<string, unknown> | null; created_at: string; order_detail_ids: unknown[] }>(`
      SELECT a.audit_id::text AS id, a.event, a.entity_id,
        COALESCE(d.source_order_detail_id, (a.metadata_json->'orderDetailIds'->>0)::bigint)::text AS detail_id,
        COALESCE(a.metadata_json->'orderDetailIds', '[]'::jsonb) AS order_detail_ids,
        a.before_json AS before, a.after_json AS after, a.created_at::text
      FROM audit_log a LEFT JOIN bazis_cut_set_details d
        ON a.event = 'bazis_cut_set.detail_updated' AND d.bazis_cut_set_detail_id::text = a.metadata_json->>'updatedDetailId'
      WHERE a.event IN ('bazis_cut_set.detail_updated', 'bazis_cut_set.details_added', 'bazis_cut_set.detail_removed')
        AND a.entity_type = 'bazis_cut_set' AND a.entity_id = ANY($2::text[])
        AND (a.created_at > $1::timestamptz OR a.entity_id = ANY($3::text[]))`, [since, setIds, fresh.sets])) {
      const differs = (key: string) => !!r.after && key in r.after && JSON.stringify(r.after[key]) !== JSON.stringify(r.before?.[key]);
      const incompatible = INCOMPATIBLE_BAZIS_FIELDS.some(differs);
      const quantityChanged = differs('quantity');
      // A position without an order detail (HDF): an edit of its film or comment changes nothing the set holds.
      if (r.event === 'bazis_cut_set.detail_updated' && r.detail_id === null && !incompatible && !quantityChanged) continue;
      if (r.event !== 'bazis_cut_set.detail_updated' || r.detail_id === null) {
        // A removed row names its order details (the audit's `orderDetailIds` dimension of the removed row).
        facts.push({ kind: 'bazis_composition_changed', factId: `audit:${r.id}`, setId: r.entity_id, at: iso(r.created_at),
          removedDetailIds: r.event === 'bazis_cut_set.detail_removed'
            ? (r.order_detail_ids ?? []).map((d) => Number(d)).filter((d) => Number.isSafeInteger(d) && d > 0) : [] });
        continue;
      }
      facts.push({ kind: 'bazis_detail_updated', factId: `audit:${r.id}`, setId: r.entity_id, detailId: num(r.detail_id),
        incompatible, quantityChanged, at: iso(r.created_at) });
    }
  }
  return facts;
}
