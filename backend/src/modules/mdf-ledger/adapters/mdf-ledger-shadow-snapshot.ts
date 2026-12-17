// Shadow reconstructor: the read phase (stage 3, plan rev 4: R2.4, R2.6, R3.1, R4.1, R4.2, R4.5).
// Runs inside ONE `REPEATABLE READ READ ONLY` transaction opened by the caller: every query below sees the same moment,
// and the legacy board inputs are read in the same transaction (comparison by one snapshot). Plain SELECTs only.
import type { DatabaseClient } from '../../../database/database.types';
import { mdfCutReadinessCtes } from '../../../shared/cnc-material/cut-readiness-sql';
import { mdfBazisRowSql, mdfDetailSql, mdfPacketSql } from '../domain/mdf-ledger-classification';
import { selectMdfBath, type MdfCutResultCandidate } from '../domain/mdf-ledger-bath-selection';
import type {
  ShadowBath, ShadowBazisSet, ShadowDetail, ShadowFact, ShadowManualMove, ShadowPacket, ShadowSnapshot,
} from '../domain/mdf-ledger-shadow-types';

/** Cards with no link to an open order are taken for this many days (user decision on seed, plan §3). */
export const SHADOW_UNLINKED_WINDOW_DAYS = 60;
/** Query budget of one read query (the DatabaseService default is 10 s). */
export const SHADOW_READ_TIMEOUT_MS = 30_000;

export interface ShadowReadScope {
  /** Facts are read after this server moment; null on the first run (full history of the cards in scope). */
  cursor: string | null;
  /** Cards and details already in the ledger: always in scope (a closing order must not drop out, R2.6). */
  ledgerPacketIds: readonly string[];
  ledgerSetIds: readonly string[];
  ledgerBathIds: readonly string[];
  ledgerDetailIds: readonly number[];
  /** Cards the reconstructor already has a source state for: a card first seen gets its full journal history, not only
   * the facts after the cursor (agy r1-10). Keys `packet:<id>`, `bazisCutSet:<id>`, `bath:<id>`. */
  knownCards?: ReadonlySet<string>;
}

const OPEN_ORDER = `o.delete_flag = false AND o.order_kind = 'production_order'
  AND COALESCE(os.sort_order < (SELECT MIN(sort_order) FROM order_statuses WHERE lower(trim(order_status_name)) = 'выдан'), true)
  AND lower(trim(COALESCE(os.order_status_name, ''))) NOT IN ('выдан', 'завершен', 'завершён')`;

const num = (v: unknown) => Number(v);
const iso = (v: unknown) => new Date(v as string).toISOString();

export async function loadShadowSnapshot(db: DatabaseClient, scope: ShadowReadScope): Promise<ShadowSnapshot> {
  const q = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    db.query<T>(sql, params, { timeoutMs: SHADOW_READ_TIMEOUT_MS }).then((r) => r.rows);
  const windowDays = `${SHADOW_UNLINKED_WINDOW_DAYS} days`;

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
    ORDER BY p.packet_id, i.detail_id`, [scope.ledgerPacketIds]);

  const packetIds = [...new Set(packetRows.map((r) => r.packet_id))];
  // Every evidence version (header), its matched items if any: a version without matched items is an empty version,
  // never replaced by an older one (codex r2-9).
  const versionRows = packetIds.length ? await q<{ packet_id: string; source_version: string; at: string; detail_id: string | null; quantity: string | null }>(`
    SELECT s.packet_id::text, s.source_version::text, s.created_at::text AS at, e.match_detail_id::text AS detail_id,
      SUM(e.quantity)::text AS quantity
    FROM cnc_telegram_packet_evidence_set s
    LEFT JOIN cnc_telegram_packet_item_evidence e
      ON e.packet_id = s.packet_id AND e.source_version = s.source_version AND e.match_detail_id IS NOT NULL
    WHERE s.packet_id::text = ANY($1::text[])
    GROUP BY s.packet_id, s.source_version, s.created_at, e.match_detail_id`, [packetIds]) : [];
  const wholeOrderRows = packetIds.length ? await q<{ packet_id: string; order_id: string }>(`
    WITH ${mdfCutReadinessCtes()}
    SELECT w.packet_id::text, k.order_id::text FROM cnc_telegram_packet_whole_order_keys w
    JOIN mdf_unique_order_keys k ON k.order_key = w.order_key WHERE w.packet_id::text = ANY($1::text[])`, [packetIds]) : [];

  const packets = new Map<string, ShadowPacket>();
  for (const r of packetRows) {
    let p = packets.get(r.packet_id);
    if (!p) {
      p = { packetId: r.packet_id, sourceVersion: num(r.source_version), createdAt: iso(r.created_at), rework: r.rework,
        items: [], unresolvedCount: 0, wholeOrderIds: [], completed: r.completed, returned: r.returned, versions: [] };
      packets.set(r.packet_id, p);
    }
    (p as { unresolvedCount: number }).unresolvedCount += num(r.unresolved);
    if (r.detail_id !== null && r.item_mdf !== false && num(r.quantity) > 0) {
      (p.items as Array<{ detailId: number; quantity: number }>).push({ detailId: num(r.detail_id), quantity: num(r.quantity) });
    }
  }
  for (const r of versionRows) {
    const p = packets.get(r.packet_id);
    if (!p) continue;
    const versions = p.versions as Array<{ sourceVersion: number; at: string; items: Array<{ detailId: number; quantity: number }> }>;
    let v = versions.find((x) => x.sourceVersion === num(r.source_version));
    if (!v) { v = { sourceVersion: num(r.source_version), at: iso(r.at), items: [] }; versions.push(v); }
    if (r.detail_id !== null) v.items.push({ detailId: num(r.detail_id), quantity: num(r.quantity) });
  }
  for (const r of wholeOrderRows) (packets.get(r.packet_id)?.wholeOrderIds as number[] | undefined)?.push(num(r.order_id));

  // Bazis sets: MDF rows (own material text, not typed HDF), cut_enabled, order detail rows, live owner.
  // Rows switched off («не кроить») are read too: their position stays and their work is revoked (R3.2).
  const setRows = await q<{ set_id: string; created_at: string; detail_id: string | null; quantity: string; resolved: boolean; enabled: boolean }>(`
    SELECT s.bazis_cut_set_id::text AS set_id, s.created_at::text, d.detail_id::text,
      COALESCE(SUM(i.quantity), 0)::text AS quantity, d.detail_id IS NOT NULL AS resolved, i.cut_enabled AS enabled
    FROM bazis_cut_sets s
    JOIN bazis_cut_set_details i ON i.bazis_cut_set_id = s.bazis_cut_set_id
    LEFT JOIN order_details d ON d.detail_id = i.source_order_detail_id AND d.delete_flag = false
    LEFT JOIN orders o ON o.order_id = d.order_id AND o.delete_flag = false AND o.order_kind = 'production_order'
    -- Sets made before source_type existed have it NULL; the legacy board reads them by source_order_detail_id.
    WHERE COALESCE(i.source_type, 'order_detail') = 'order_detail'
      AND ${mdfBazisRowSql('i.material_name', 'i.source_order_hdf_detail_id IS NOT NULL')}
      AND (s.created_at >= now() - interval '${windowDays}' OR s.bazis_cut_set_id::text = ANY($1::text[])
        OR EXISTS (SELECT 1 FROM bazis_cut_set_details si JOIN order_details sd ON sd.detail_id = si.source_order_detail_id
          JOIN orders o ON o.order_id = sd.order_id LEFT JOIN order_statuses os ON os.order_status_id = o.order_status_id
          WHERE si.bazis_cut_set_id = s.bazis_cut_set_id AND ${OPEN_ORDER}))
    GROUP BY s.bazis_cut_set_id, s.created_at, d.detail_id, i.cut_enabled
    ORDER BY s.bazis_cut_set_id, d.detail_id`, [scope.ledgerSetIds]);
  const sets = new Map<string, ShadowBazisSet>();
  for (const r of setRows) {
    let s = sets.get(r.set_id);
    if (!s) { s = { setId: r.set_id, createdAt: iso(r.created_at), items: [], unresolvedCount: 0, disabledDetailIds: [] }; sets.set(r.set_id, s); }
    if (!r.enabled) { if (r.resolved && r.detail_id !== null) (s.disabledDetailIds as number[]).push(num(r.detail_id)); continue; }
    if (r.resolved && r.detail_id !== null) (s.items as Array<{ detailId: number; quantity: number }>).push({ detailId: num(r.detail_id), quantity: num(r.quantity) });
    else (s as { unresolvedCount: number }).unresolvedCount += 1;
  }
  for (const s of sets.values()) {
    const enabled = new Set(s.items.map((i) => i.detailId));
    (s as unknown as { disabledDetailIds: number[] }).disabledDetailIds = (s.disabledDetailIds ?? []).filter((d) => !enabled.has(d));
  }

  // Baths: the current result of a non-archived cut job (R3.4 / R2.4), selected by the core (`selectMdfBath`).
  const bathRows = await q<{
    cut_job_id: string; cut_result_id: string; created_at: string; current: boolean; archived: boolean; is_vacuum: boolean | null;
    fresh: boolean; hidden: boolean; order_id: string | null; detail_id: string | null; quantity: string | null;
    effective: boolean | null; hdf: boolean | null; mdf: boolean | null;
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
      SELECT j.cut_job_id, r.cut_result_id, r.created_at, archive.archived_at IS NOT NULL AS archived, b.is_vacuum,
        COALESCE(b.snapshot_digest = r.snapshot_digest, false) AS fresh,
        EXISTS (SELECT 1 FROM cnc_telegram_packets seed WHERE seed.svg_cut_result_id = r.cut_result_id
          AND seed.mdf_board_card_kind = 'bath_seed' AND seed.mdf_board_hidden_at IS NOT NULL) AS hidden
      FROM jobs JOIN cut_job j USING (cut_job_id)
      JOIN cut_result r ON r.cut_result_id = j.current_cut_result_id
      LEFT JOIN cut_result_board_projection b ON b.cut_result_id = r.cut_result_id
      LEFT JOIN cut_result_archive_state archive ON archive.cut_job_id = r.cut_job_id AND archive.result_no = r.result_no
    )
    SELECT res.cut_job_id::text, res.cut_result_id::text, res.created_at::text, true AS current, res.archived, res.is_vacuum,
      res.fresh, res.hidden,
      d.order_id::text, d.detail_id::text AS detail_id, COUNT(pl.*)::text AS quantity, COALESCE(sheet.is_effective, false) AS effective,
      (pl.order_hdf_detail_id IS NOT NULL) AS hdf, BOOL_AND(${mdfDetailSql('smt.name', 'm.material_name')}) AS mdf
    FROM results res
    LEFT JOIN cut_result_placement pl ON pl.cut_result_id = res.cut_result_id
    LEFT JOIN cut_result_sheet_map sheet ON sheet.cut_result_sheet_map_id = pl.cut_result_sheet_map_id
    -- The owner is the live detail's order (a transfer moves the detail; the placement keeps its historical order, codex r1-7).
    LEFT JOIN order_details d ON d.detail_id = pl.order_detail_id AND d.delete_flag = false
    LEFT JOIN sheet_material_types smt ON smt.sheet_material_type_id = d.sheet_material_type_id
    LEFT JOIN materials m ON m.material_id = d.material_id
    WHERE res.archived = false AND COALESCE(res.is_vacuum, false) AND res.fresh AND NOT res.hidden
    GROUP BY res.cut_job_id, res.cut_result_id, res.created_at, res.archived, res.is_vacuum, res.fresh, res.hidden,
      d.order_id, d.detail_id, sheet.is_effective, (pl.order_hdf_detail_id IS NOT NULL)`, [scope.ledgerBathIds]);
  const candidates = new Map<string, MdfCutResultCandidate & { createdAt: string }>();
  for (const r of bathRows) {
    let c = candidates.get(r.cut_result_id);
    if (!c) {
      c = { cutResultId: num(r.cut_result_id), current: r.current, archived: r.archived, isVacuum: r.is_vacuum === true,
        projectionFresh: r.fresh === true, hiddenBySeed: r.hidden, placements: [], createdAt: iso(r.created_at) };
      candidates.set(r.cut_result_id, c);
    }
    if (r.quantity === '0') continue; // a result without placements
    (c.placements as MdfCutResultCandidate['placements'][number][]).push({
      orderId: r.order_id === null ? null : num(r.order_id), detailId: r.detail_id === null ? null : num(r.detail_id),
      quantity: num(r.quantity ?? 0), effectiveSheet: r.effective === true, hdf: r.hdf === true, technical: false, mdf: r.mdf !== false,
    });
  }
  const baths: ShadowBath[] = [];
  for (const c of candidates.values()) {
    const selection = selectMdfBath([c]);
    if (selection.bathId === null) continue;
    baths.push({ bathId: selection.bathId, createdAt: c.createdAt, complete: selection.complete, items: selection.items });
  }

  // Details of every card in scope and of the ledger, plus every live detail of the open orders they belong to and of the
  // orders named by «весь заказ» (agy r1-3 / codex r1-14): an order's demand includes positions not on any card yet.
  const detailIds = new Set<number>(scope.ledgerDetailIds);
  for (const p of packets.values()) for (const i of p.items) detailIds.add(i.detailId);
  for (const s of sets.values()) for (const i of [...s.items, ...(s.disabledDetailIds ?? []).map((detailId) => ({ detailId }))]) detailIds.add(i.detailId);
  for (const b of baths) for (const i of b.items) detailIds.add(i.detailId);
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
        ${mdfDetailSql('smt.name', 'm.material_name')}, d.film_id, d.milling_type_id)::text) AS fingerprint
    FROM order_details d JOIN orders o ON o.order_id = d.order_id
    LEFT JOIN order_statuses os ON os.order_status_id = o.order_status_id
    LEFT JOIN production_statuses ps ON ps.production_status_id = d.production_status_id
    LEFT JOIN sheet_material_types smt ON smt.sheet_material_type_id = d.sheet_material_type_id
    LEFT JOIN materials m ON m.material_id = d.material_id
    WHERE d.delete_flag = false AND (d.detail_id = ANY($1::bigint[]) OR (d.order_id = ANY($2::bigint[]) AND ${OPEN_ORDER}))`,
  [[...detailIds], [...orderIds]]) : [];
  const allDetailIds = detailRows.map((r) => num(r.detail_id));
  // R4.5: the latest transition of each detail INTO «Закатан» (codex r1-10 / agy r1-2): a single or batch change
  // (the batch writer links details through `changedDetailIds`, not related entities) or a database auto change.
  // An automation caused by an order status change, or an auto change, is a cascade; no transition found — unknown.
  const laminatedIds = meta.laminated === null ? [] : detailRows.filter((r) => r.stage !== null && num(r.stage) >= meta.laminated!)
    .map((r) => num(r.detail_id));
  const laminatedOrders = [...new Set(detailRows.filter((r) => laminatedIds.includes(num(r.detail_id))).map((r) => num(r.order_id)))];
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
  const details = new Map<number, ShadowDetail>();
  for (const r of detailRows) {
    const stage = r.stage === null ? null : num(r.stage);
    details.set(num(r.detail_id), {
      detailId: num(r.detail_id), orderId: num(r.order_id), orderOpen: r.open, quantity: num(r.quantity), stageRank: stage,
      laminatedBy: meta.laminated !== null && stage !== null && stage >= meta.laminated ? provenance.get(num(r.detail_id)) ?? 'unknown' : null,
      fingerprint: r.fingerprint, mdf: r.mdf,
      rounds: roundRows.filter((x) => x.detail_id === r.detail_id).map((x) => ({ roundId: num(x.round_id), addedAt: iso(x.added_at),
        closedAt: x.closed_at === null ? null : iso(x.closed_at), closeReason: x.close_reason })),
    });
  }

  const moveRows = await q<{ card_kind: string; card_id: string; target_column: string; audit_id: string | null; at: string }>(`
    SELECT m.card_kind, m.card_id, m.target_column,
      (SELECT a.audit_id::text FROM audit_log a WHERE a.entity_type = 'mdf_board_manual_move'
        AND a.entity_id = m.card_kind || ':' || m.card_id AND a.event IN ('mdf_board.manual_move.created', 'mdf_board.manual_move.updated')
        ORDER BY a.created_at DESC LIMIT 1) AS audit_id,
      m.updated_at::text AS at
    FROM mdf_board_manual_moves m WHERE m.card_kind IN ('packet', 'bazisCutSet', 'bath')`);
  const manualMoves: ShadowManualMove[] = moveRows.map((r) => ({
    cardKind: r.card_kind as ShadowManualMove['cardKind'], cardId: r.card_kind === 'bath' ? r.card_id.replace(/^cut-result:/, '') : r.card_id,
    target: r.target_column as ShadowManualMove['target'], auditId: r.audit_id ?? `move:${r.card_kind}:${r.card_id}:${r.at}`, at: iso(r.at),
  }));

  const known = scope.knownCards ?? new Set<string>();
  const facts = await loadShadowFacts(q, scope.cursor, packetIds, [...sets.keys()], {
    packets: packetIds.filter((id) => !known.has(`packet:${id}`)),
    sets: [...sets.keys()].filter((id) => !known.has(`bazisCutSet:${id}`)),
    baths: baths.map((b) => b.bathId).filter((id) => !known.has(`bath:${id}`)),
  });
  return {
    snapshotAt: iso(meta.now), details, packets: [...packets.values()], bazisSets: [...sets.values()], baths, manualMoves, facts,
    thresholds: { packed: meta.packed, laminated: meta.laminated, issued: meta.issued },
  };
}

const INCOMPATIBLE_BAZIS_FIELDS = ['cutEnabled', 'materialType', 'materialName', 'thicknessMm', 'cutLengthMm', 'cutWidthMm',
  'finishedLengthMm', 'finishedWidthMm', 'film', 'milling'];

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
      if (r.event !== 'bazis_cut_set.detail_updated') {
        // A removed row names its order details (the audit's `orderDetailIds` dimension of the removed row, codex r2-6).
        facts.push({ kind: 'bazis_composition_changed', factId: `audit:${r.id}`, setId: r.entity_id, at: iso(r.created_at),
          removedDetailIds: r.event === 'bazis_cut_set.detail_removed'
            ? (r.order_detail_ids ?? []).map((d) => Number(d)).filter((d) => Number.isSafeInteger(d) && d > 0) : [] });
        continue;
      }
      if (r.detail_id === null) continue;
      const changed = INCOMPATIBLE_BAZIS_FIELDS.some((key) => r.after && key in r.after
        && JSON.stringify(r.after[key]) !== JSON.stringify(r.before?.[key]));
      facts.push({ kind: 'bazis_detail_updated', factId: `audit:${r.id}`, setId: r.entity_id, detailId: num(r.detail_id), incompatible: changed, at: iso(r.created_at) });
    }
  }
  return facts;
}
