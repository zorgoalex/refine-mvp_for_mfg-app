import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { auditService } from '../../../common/audit/audit.service';
import { DatabaseService } from '../../../database/database.service';
import type { DatabaseClient, TransactionClient } from '../../../database/database.types';
import { LDSP_STAGES, ldspStageNeeds, type LdspStage } from '../domain/ldsp-stage';

export const LDSP_BOARD_SCREEN_SOURCE = 'ldsp_board_screen';
export const LDSP_BOARD_COLUMN_LIMIT = 300;

export interface LdspBoardQuery {
  q: string | null;
  dateFrom: string | null;
  dateTo: string | null;
  workshopCopy: boolean;
  /** Days a card stays in «Готово» after it got there. */
  doneDays: number;
}

export interface LdspBoardActor { userId: number; username: string; role: string | null; requestId: string }

/** The state of a card as it counts: the row of the order itself or of an order merged into it, whichever is later. */
export interface LdspCardState {
  stage: LdspStage;
  /** 0 — the order has no row yet and stands in «К распилу». */
  version: number;
  confirmedFingerprint: string | null;
  confirmedOrderVersion: number | null;
  stageChangedAt: string | null;
}

export interface LdspLockedOrder {
  orderId: number;
  mergedIntoOrderId: number | null;
  orderVersion: number;
  /** Hash of the production composition of the order as it is now. */
  fingerprint: string;
  folderName: string;
  totals: unknown;
  card: LdspCardState;
}

/**
 * The row of the order or of an order merged into it, the later one: a stage set on a copy before it was merged
 * into its original is not lost. `o` is the saw order. Also read by the clients analytics (the stage of a client order).
 */
export const EFFECTIVE_CARD = `
  LEFT JOIN LATERAL (
    SELECT c.stage, c.version, c.confirmed_fingerprint, c.confirmed_order_version, c.stage_changed_at, c.stage_changed_by
      FROM ldsp_board_cards c
     WHERE c.bazis_saw_order_id = o.bazis_saw_order_id
        OR c.bazis_saw_order_id IN (SELECT merged.bazis_saw_order_id FROM bazis_saw_orders merged
                                     WHERE merged.merged_into_order_id = o.bazis_saw_order_id)
     ORDER BY c.stage_changed_at DESC, (c.bazis_saw_order_id = o.bazis_saw_order_id) DESC, c.bazis_saw_order_id
     LIMIT 1) c ON true`;

/**
 * What the production of an order consists of, as one hash: the set of its parts, the totals of the folder (pieces,
 * area, edge length, holes — so a change of sizes, edges or drilling shows even when the parts keep their GUIDs)
 * and its materials with the cuttings that count. `jsonb::text` is canonical, so the hash is stable.
 */
const COMPOSITION_HASH = `md5(COALESCE(o.part_fingerprint, '') || '|' || o.totals::text || '|' || COALESCE((
    SELECT string_agg(m.material_key || ':' || COALESCE(m.piece_count, 0) || ':' || COALESCE(m.sheets_used, 0) || ':' || m.is_active,
                      ',' ORDER BY m.material_key)
      FROM bazis_saw_order_materials m WHERE m.bazis_saw_order_id = o.bazis_saw_order_id), ''))`;

/** The composition changed after the stage was confirmed for it. */
const COMPOSITION_CHANGED = `(c.stage IS NOT NULL AND c.confirmed_fingerprint IS DISTINCT FROM ${COMPOSITION_HASH})`;

const USER_NAME = (column: string): string =>
  `(SELECT COALESCE(NULLIF(btrim(u.full_name), ''), u.username::text) FROM users u WHERE u.user_id = ${column})`;

/** The main source of the order: the original when there is one, else the copy of the new workshop. */
const PRIMARY_SOURCE = `
  LEFT JOIN LATERAL (
    SELECT COALESCE((SELECT p.display_name FROM bazis_agents p WHERE lower(p.machine_name) = lower(a.machine_name)
                      ORDER BY p.registered_at DESC, p.agent_id DESC LIMIT 1), a.machine_name) AS machine,
           COALESCE(st.state, 'present') AS folder_state
      FROM bazis_saw_order_sources s
      JOIN bazis_agents a USING (agent_id)
      LEFT JOIN bazis_saw_source_states st ON st.agent_id = s.agent_id AND st.root_id = s.root_id AND st.order_key = s.order_key
     WHERE s.bazis_saw_order_id = o.bazis_saw_order_id AND s.replaced_by_source_id IS NULL
     ORDER BY (s.bazis_saw_order_source_id = o.primary_source_id) DESC, (s.role = 'intake') DESC, s.bazis_saw_order_source_id
     LIMIT 1) ps ON true`;

const number = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

function mapCard(row: Record<string, unknown>): Record<string, unknown> {
  const totals = (row.totals ?? {}) as Record<string, unknown>;
  const needs = ldspStageNeeds(totals);
  return {
    orderId: Number(row.orderId), folderName: row.folderName, orderDate: row.orderDate, orderCreatedAt: row.orderCreatedAt,
    stage: row.stage, version: Number(row.version), orderVersion: Number(row.orderVersion),
    compositionChanged: row.compositionChanged === true, folderRemoved: row.folderState === 'removed',
    needsEdging: needs.edging, needsDrilling: needs.drilling,
    materialCount: Number(row.materialCount), sheets: number(totals.sheetCount), pieceCount: number(totals.pieceCount),
    machine: row.machine ?? null, workshopCopy: row.workshopCopy === true,
    onecNumber: row.onecNumber ?? null, clientName: row.clientName ?? null,
    stageChangedAt: row.stageChangedAt ?? null, stageChangedBy: row.stageChangedBy ?? null,
  };
}

/** Reads and writes of the «ЛДСП-работы» board. The tables of the saw orders are only read. */
@Injectable()
export class PgLdspBoardRepository {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  transaction<T>(handler: (tx: TransactionClient) => Promise<T>): Promise<T> {
    return this.db.transaction(handler);
  }

  /** The board: per stage its newest cards (up to the limit) and the exact number of all of them. */
  async board(query: LdspBoardQuery): Promise<{ stage: LdspStage; total: number; cards: Record<string, unknown>[] }[]> {
    const where: string[] = ['o.merged_into_order_id IS NULL'];
    const params: unknown[] = [];
    const add = (value: unknown): string => `$${params.push(value)}`;
    if (query.q) {
      const like = add(`%${query.q.replace(/[\\%_]/g, '\\$&')}%`);
      where.push(`(o.folder_name ILIKE ${like} OR o.bazis_order_number ILIKE ${like})`);
    }
    if (query.dateFrom) where.push(`o.order_date >= ${add(query.dateFrom)}::date`);
    if (query.dateTo) where.push(`o.order_date <= ${add(query.dateTo)}::date`);
    if (query.workshopCopy) {
      where.push(`EXISTS (SELECT 1 FROM bazis_saw_order_sources w WHERE w.bazis_saw_order_id = o.bazis_saw_order_id
        AND w.replaced_by_source_id IS NULL AND w.role = 'workshop_copy')`);
    }
    const doneDays = add(query.doneDays);
    const limit = add(LDSP_BOARD_COLUMN_LIMIT);
    const result = await this.db.query(
      `WITH cards AS (
         SELECT o.bazis_saw_order_id AS "orderId", o.folder_name AS "folderName", to_char(o.order_date, 'YYYY-MM-DD') AS "orderDate",
                o.order_created_at AS "orderCreatedAt", o.totals, o.material_count AS "materialCount", o.version AS "orderVersion",
                COALESCE(c.stage, 'to_saw') AS stage, COALESCE(c.version, 0) AS version,
                ${COMPOSITION_CHANGED} AS "compositionChanged",
                c.stage_changed_at AS "stageChangedAt", ${USER_NAME('c.stage_changed_by')} AS "stageChangedBy",
                ps.machine, ps.folder_state AS "folderState",
                EXISTS (SELECT 1 FROM bazis_saw_order_sources w WHERE w.bazis_saw_order_id = o.bazis_saw_order_id
                         AND w.replaced_by_source_id IS NULL AND w.role = 'workshop_copy') AS "workshopCopy",
                d.number AS "onecNumber", d.counterparty_name AS "clientName",
                COALESCE(o.order_created_at, o.order_date::timestamp AT TIME ZONE 'UTC') AS sort_at
           FROM bazis_saw_orders o
           ${EFFECTIVE_CARD}
           ${PRIMARY_SOURCE}
           LEFT JOIN bazis_saw_order_onec_links l ON l.bazis_saw_order_id = o.bazis_saw_order_id AND l.removed_at IS NULL
                                                 AND l.kind = 'linked'
           LEFT JOIN onec_documents d ON d.source_id = l.source_id AND d.onec_ref_key = l.onec_ref_key
                                     AND d.doc_kind = 'customer_order'
          WHERE ${where.join(' AND ')}
            -- A finished order leaves the board after its days — unless its composition changed since: that one
            -- comes back with its warning, or nobody would see it.
            AND NOT (COALESCE(c.stage, 'to_saw') = 'done' AND c.stage_changed_at < now() - make_interval(days => ${doneDays}::int)
                     AND NOT ${COMPOSITION_CHANGED})
       ), ranked AS (
         SELECT cards.*, count(*) OVER (PARTITION BY stage) AS stage_total,
                row_number() OVER (PARTITION BY stage ORDER BY sort_at DESC, "orderId" DESC) AS stage_row
           FROM cards)
       SELECT * FROM ranked WHERE stage_row <= ${limit} ORDER BY stage, stage_row`, params);
    return LDSP_STAGES.map((stage) => {
      const rows = result.rows.filter((row) => row.stage === stage);
      return { stage, total: Number(rows[0]?.stage_total ?? 0), cards: rows.map(mapCard) };
    });
  }

  /** One card as the board shows it; null when there is no such live order. */
  async card(client: DatabaseClient, orderId: number): Promise<Record<string, unknown> | null> {
    const result = await client.query(
      `SELECT o.bazis_saw_order_id AS "orderId", o.folder_name AS "folderName", to_char(o.order_date, 'YYYY-MM-DD') AS "orderDate",
              o.order_created_at AS "orderCreatedAt", o.totals, o.material_count AS "materialCount", o.version AS "orderVersion",
              COALESCE(c.stage, 'to_saw') AS stage, COALESCE(c.version, 0) AS version,
              ${COMPOSITION_CHANGED} AS "compositionChanged",
              c.stage_changed_at AS "stageChangedAt", ${USER_NAME('c.stage_changed_by')} AS "stageChangedBy",
              ps.machine, ps.folder_state AS "folderState",
              EXISTS (SELECT 1 FROM bazis_saw_order_sources w WHERE w.bazis_saw_order_id = o.bazis_saw_order_id
                       AND w.replaced_by_source_id IS NULL AND w.role = 'workshop_copy') AS "workshopCopy",
              d.number AS "onecNumber", d.counterparty_name AS "clientName"
         FROM bazis_saw_orders o
         ${EFFECTIVE_CARD}
         ${PRIMARY_SOURCE}
         LEFT JOIN bazis_saw_order_onec_links l ON l.bazis_saw_order_id = o.bazis_saw_order_id AND l.removed_at IS NULL
                                               AND l.kind = 'linked'
         LEFT JOIN onec_documents d ON d.source_id = l.source_id AND d.onec_ref_key = l.onec_ref_key
                                   AND d.doc_kind = 'customer_order'
        WHERE o.bazis_saw_order_id = $1 AND o.merged_into_order_id IS NULL`, [orderId]);
    return result.rows[0] ? mapCard(result.rows[0]) : null;
  }

  /**
   * Locks the saw order (the lock the intake of folders takes too, so a move and a merge of orders never
   * interleave) and reads, after the lock, whether it was merged and the state of its card.
   */
  async lockOrder(tx: DatabaseClient, orderId: number): Promise<LdspLockedOrder | null> {
    const locked = await tx.query(`SELECT 1 FROM bazis_saw_orders WHERE bazis_saw_order_id = $1 FOR UPDATE`, [orderId]);
    if (!locked.rows[0]) return null;
    const result = await tx.query<Record<string, unknown>>(
      `SELECT o.merged_into_order_id AS "mergedIntoOrderId", o.version AS "orderVersion", ${COMPOSITION_HASH} AS fingerprint,
              o.folder_name AS "folderName", o.totals,
              c.stage, c.version, c.confirmed_fingerprint AS "confirmedFingerprint",
              c.confirmed_order_version AS "confirmedOrderVersion", c.stage_changed_at AS "stageChangedAt"
         FROM bazis_saw_orders o
         ${EFFECTIVE_CARD}
        WHERE o.bazis_saw_order_id = $1`, [orderId]);
    const row = result.rows[0]!;
    return {
      orderId, mergedIntoOrderId: row.mergedIntoOrderId === null ? null : Number(row.mergedIntoOrderId),
      orderVersion: Number(row.orderVersion), fingerprint: String(row.fingerprint),
      folderName: String(row.folderName), totals: row.totals,
      card: {
        stage: (row.stage as LdspStage | null) ?? 'to_saw', version: Number(row.version ?? 0),
        confirmedFingerprint: (row.confirmedFingerprint as string | null) ?? null,
        confirmedOrderVersion: row.confirmedOrderVersion === null || row.confirmedOrderVersion === undefined ? null : Number(row.confirmedOrderVersion),
        stageChangedAt: row.stageChangedAt ? new Date(row.stageChangedAt as string).toISOString() : null,
      },
    };
  }

  /**
   * Writes the stage of the order (its own row, created from the state that counted), the journal row, the audit
   * record and — for a move — the outbox event. All in the caller's transaction, under the lock of the order.
   */
  async writeMove(
    tx: DatabaseClient, order: LdspLockedOrder,
    input: { kind: 'move' | 'confirm_composition'; toStage: LdspStage; actor: LdspBoardActor },
  ): Promise<number> {
    const { actor } = input;
    const nextVersion = order.card.version + 1;
    await tx.query(
      `INSERT INTO ldsp_board_cards (bazis_saw_order_id, stage, stage_changed_at, stage_changed_by, version,
                                     confirmed_fingerprint, confirmed_order_version)
       VALUES ($1, $2, now(), $3, $4, $5, $6)
       ON CONFLICT (bazis_saw_order_id) DO UPDATE SET
         stage = EXCLUDED.stage, stage_changed_at = EXCLUDED.stage_changed_at, stage_changed_by = EXCLUDED.stage_changed_by,
         version = EXCLUDED.version, confirmed_fingerprint = EXCLUDED.confirmed_fingerprint,
         confirmed_order_version = EXCLUDED.confirmed_order_version`,
      [order.orderId, input.toStage, actor.userId, nextVersion, order.fingerprint, order.orderVersion]);
    const move = await tx.query<{ moveId: string; movedAt: Date }>(
      `INSERT INTO ldsp_board_moves (bazis_saw_order_id, kind, from_stage, to_stage, origin, moved_by, request_id)
       VALUES ($1, $2, $3, $4, 'manual', $5, $6) RETURNING move_id AS "moveId", moved_at AS "movedAt"`,
      [order.orderId, input.kind, order.card.stage, input.toStage, actor.userId, actor.requestId]);
    const moveId = Number(move.rows[0]!.moveId);
    await auditService.record(tx, {
      event: input.kind === 'move' ? 'ldsp_board.card_moved' : 'ldsp_board.composition_confirmed',
      entityType: 'bazis_saw_order', entityId: String(order.orderId),
      actorUserId: actor.userId, actorUsername: actor.username, actorRole: actor.role,
      requestId: actor.requestId, source: LDSP_BOARD_SCREEN_SOURCE, statusField: 'ldsp_stage', stageCode: input.toStage,
      before: { stage: order.card.stage, version: order.card.version },
      after: { stage: input.toStage, version: nextVersion },
      diff: order.card.stage === input.toStage ? {} : { stage: { from: order.card.stage, to: input.toStage } },
      metadata: { correlationId: actor.requestId, moveId, folderName: order.folderName, kind: input.kind,
        orderVersion: order.orderVersion },
    });
    if (input.kind === 'move') {
      await tx.query(
        `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload_json, idempotency_key)
         VALUES ('ldsp_board.card_moved', 'bazis_saw_order', $1, $2::jsonb, $3) ON CONFLICT DO NOTHING`,
        [String(order.orderId), JSON.stringify({
          eventId: randomUUID(), eventType: 'ldsp_board.card_moved', moveId, bazisSawOrderId: order.orderId,
          folderName: order.folderName, fromStage: order.card.stage, toStage: input.toStage, origin: 'manual',
          actor: { userId: actor.userId, username: actor.username }, requestId: actor.requestId,
          correlationId: actor.requestId, source: LDSP_BOARD_SCREEN_SOURCE,
          occurredAt: new Date(move.rows[0]!.movedAt).toISOString(),
        }), `ldsp_board:move:${moveId}`]);
    }
    return moveId;
  }

  /** The journal of the order and of the orders merged into it, newest first. */
  async moves(orderId: number): Promise<Record<string, unknown>[] | null> {
    const order = await this.db.query(
      `SELECT 1 FROM bazis_saw_orders WHERE bazis_saw_order_id = $1 AND merged_into_order_id IS NULL`, [orderId]);
    if (!order.rows[0]) return null;
    const result = await this.db.query(
      `SELECT m.move_id AS "moveId", m.kind, m.from_stage AS "fromStage", m.to_stage AS "toStage", m.origin,
              m.moved_at AS "movedAt", ${USER_NAME('m.moved_by')} AS "movedBy"
         FROM ldsp_board_moves m
        WHERE m.bazis_saw_order_id = $1
           OR m.bazis_saw_order_id IN (SELECT merged.bazis_saw_order_id FROM bazis_saw_orders merged WHERE merged.merged_into_order_id = $1)
        ORDER BY m.moved_at DESC, m.move_id DESC LIMIT 200`, [orderId]);
    return result.rows.map((row) => ({ ...row, moveId: Number(row.moveId) }));
  }
}
