// Shadow reconstructor: the legacy board's own server model, read in the SAME read-only snapshot as the ledger inputs:
// card columns through `loadMdfReturnSources` (the server path the board and the production return use), order cards for
// the browser-logic port. Read-only.
import type { DatabaseClient } from '../../../database/database.types';
import { loadMdfReturnSources } from '../../cnc-telegram/adapters/pg-cnc-telegram-repository';
import type { CncTelegramTodayColumnDto } from '../../cnc-telegram/dto/cnc-telegram.dto';
import { flattenReturnCards, type ReturnCard } from '../../orders/adapters/mdf-return-snapshot';
import { mdfBazisRowSql, mdfDetailSql, mdfPacketSql } from '../domain/mdf-ledger-classification';
import {
  resolveLegacyManualTarget, type LegacyCardColumnKey, type LegacyColumn, type LegacyManualMoveState, type LegacyOrderCard,
} from '../legacy/legacy-order-readiness';

export interface ShadowLegacyOrder {
  card: LegacyOrderCard;
  /** The order has live details that are not MDF (the legacy order card counts them, the ledger does not). */
  hasNonMdfDetails: boolean;
}
/** A legacy card; `superseded`: a bath of a cut result that is no longer the current result of its job (the legacy
 * board keeps old revisions, the ledger's bath is the current result only). */
export type ShadowLegacyCard = ReturnCard & { superseded?: boolean; mdf?: boolean };
export interface ShadowLegacyModel {
  cards: ShadowLegacyCard[];
  columns: LegacyColumn[];
  orders: ShadowLegacyOrder[];
  manualMoves: LegacyManualMoveState;
  /** Bath readiness on the legacy board by decimal cut result id. */
  bathReady: Map<string, boolean>;
}

export async function loadShadowLegacy(db: DatabaseClient, orderIds: readonly number[]): Promise<ShadowLegacyModel> {
  const [window] = (await db.query<{ date_from: string; date_to: string }>(`SELECT (current_date - interval '2 months')::date::text AS date_from,
    current_date::text AS date_to`)).rows;
  const ids = [...new Set(orderIds)].sort((a, b) => a - b);
  // One call for every order: the cost of the legacy readiness SQL does not depend on the number of orders.
  const columns: CncTelegramTodayColumnDto[] = ids.length
    ? await loadMdfReturnSources(db, ids, { dateFrom: window!.date_from, dateTo: window!.date_to }) : [];

  const orderRows = (await db.query<{ order_id: string; name: string; status: string | null; parts_count: string | null;
    priority: number | null; planned: string | null; updated_at: string | null }>(`
    SELECT o.order_id::text, o.order_name AS name, s.order_status_name AS status, o.parts_count::text, o.priority,
      o.planned_completion_date::text AS planned, o.updated_at::text
    FROM orders o LEFT JOIN order_statuses s ON s.order_status_id = o.order_status_id
    WHERE o.order_id = ANY($1::bigint[]) AND o.delete_flag = false`, [ids])).rows;
  const detailRows = (await db.query<{ order_id: string; detail_id: string; number: number | null; quantity: number; mdf: boolean }>(`
    SELECT d.order_id::text, d.detail_id::text, d.detail_number AS number, COALESCE(d.quantity, 0) AS quantity,
      ${mdfDetailSql('smt.name', 'm.material_name')} AS mdf
    FROM order_details d LEFT JOIN sheet_material_types smt ON smt.sheet_material_type_id = d.sheet_material_type_id
    LEFT JOIN materials m ON m.material_id = d.material_id
    WHERE d.order_id = ANY($1::bigint[]) AND d.delete_flag = false ORDER BY d.detail_id`, [ids])).rows;
  const detailsByOrder = new Map<string, typeof detailRows>(orderRows.map((o) => [o.order_id, []]));
  for (const d of detailRows) detailsByOrder.get(d.order_id)?.push(d);
  const orders: ShadowLegacyOrder[] = orderRows.map((o) => {
    const details = detailsByOrder.get(o.order_id)!;
    return {
      card: { orderId: Number(o.order_id), orderName: o.name, orderStatusName: o.status ?? '', priority: o.priority ?? 0,
        plannedCompletionDate: o.planned, updatedAt: o.updated_at ?? '', partsCount: Number(o.parts_count ?? 0),
        details: details.map((d) => ({ detailId: Number(d.detail_id), detailNumber: d.number, quantity: d.quantity })) },
      hasNonMdfDetails: details.some((d) => !d.mdf),
    };
  });
  const manualMoves: LegacyManualMoveState = {};
  for (const m of (await db.query<{ card_kind: string; card_id: string; target_column: string }>(
    'SELECT card_kind, card_id, target_column FROM mdf_board_manual_moves')).rows) {
    manualMoves[`${m.card_kind}:${m.card_id}`] = m.target_column as LegacyManualMoveState[string];
  }
  // The server returns source columns before manual moves; the browser applies them (what the user sees).
  const bathIds = flattenReturnCards(columns).filter((c) => c.kind === 'bath').map((c) => c.id.replace(/^cut-result:/, ''));
  const superseded = new Set(bathIds.length ? (await db.query<{ id: string }>(`SELECT r.cut_result_id::text AS id FROM cut_result r
    JOIN cut_job j ON j.cut_job_id = r.cut_job_id WHERE r.cut_result_id::text = ANY($1::text[])
      AND j.current_cut_result_id IS DISTINCT FROM r.cut_result_id`, [bathIds])).rows.map((r) => `cut-result:${r.id}`) : []);
  // MDF classification of the legacy source cards (the ledger keeps MDF cards only).
  const flat = flattenReturnCards(columns);
  const cardIdsOf = (kind: string) => flat.filter((c) => c.kind === kind).map((c) => c.id);
  const mdfPackets = new Set((await db.query<{ id: string }>(`SELECT p.packet_id::text AS id FROM cnc_telegram_packets p
    WHERE p.packet_id::text = ANY($1::text[]) AND ${mdfPacketSql('p.material_name', 'p.program_name', 'p.external_packet_key', 'p.comments_json')}`,
  [cardIdsOf('packet')])).rows.map((r) => r.id));
  const mdfSets = new Set((await db.query<{ id: string }>(`SELECT DISTINCT i.bazis_cut_set_id::text AS id FROM bazis_cut_set_details i
    WHERE i.bazis_cut_set_id::text = ANY($1::text[]) AND i.cut_enabled
      AND ${mdfBazisRowSql('i.material_name', 'i.source_order_hdf_detail_id IS NOT NULL')}`, [cardIdsOf('bazisCutSet')])).rows.map((r) => r.id));
  const cards: ShadowLegacyCard[] = flat.map((card) => ({ ...card,
    column: resolveLegacyManualTarget(card.kind, card.id, card.column as LegacyCardColumnKey, manualMoves),
    ...(card.kind === 'bath' && superseded.has(card.id) ? { superseded: true } : {}),
    ...(card.kind === 'packet' ? { mdf: mdfPackets.has(card.id) } : card.kind === 'bazisCutSet' ? { mdf: mdfSets.has(card.id) } : {}) }));
  const bathReady = new Map(columns.flatMap((c) => c.baths.map((b) => [b.bathCardId.replace(/^cut-result:/, ''), b.ready === true] as const)));
  return { cards, columns: columns as unknown as LegacyColumn[], orders, manualMoves, bathReady };
}
