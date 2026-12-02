import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../database/database.service';
import type { DatabaseClient } from '../../../database/database.types';
import { ONEC_MATCH_WINDOW_DAYS, type ActiveLink, type OnecCandidate } from '../domain/bazis-onec-match';

/** A 1C customer order that can be the order of a folder, with what the screen shows about it. */
export interface OnecOrderDocument extends OnecCandidate {
  documentId: number;
  docDate: string | null;
  counterpartyName: string | null;
  posted: boolean | null;
  amount: string | null;
  currency: string | null;
}

export interface MatchSnapshotRow {
  orderId: number;
  numberPrefix: string;
  link: ActiveLink | null;
  candidates: OnecCandidate[];
}

export interface QueueRow { kind: string; key: string; generation: string }

/** A document the matcher may look at: a customer order that is alive in 1C and was loaded without a conflict. */
const LIVE_ORDER = `d.doc_kind = 'customer_order' AND NOT d.deleted_in_onec AND d.missing_in_source_at IS NULL AND d.load_conflict IS NULL`;
/** The digits at the end of a 1C number, as the folder number is compared with them. */
const TAIL = `substring(d.number from '(\\d{1,15})\\s*$')::bigint`;
const DOCUMENT_COLUMNS = `d.onec_document_id AS "documentId", d.source_id AS "sourceId", d.onec_ref_key::text AS "refKey", d.number,
  to_char(d.doc_date, 'YYYY-MM-DD') AS "docDate", d.counterparty_name AS "counterpartyName", d.posted,
  d.amount::text AS amount, d.currency`;

const mapDocument = (row: Record<string, unknown>): OnecOrderDocument => ({
  ...(row as unknown as OnecOrderDocument), documentId: Number(row.documentId), sourceId: Number(row.sourceId),
});

/**
 * SQL of the matching with 1C. The `onec_*` tables are only read here and never locked: a document changed by the
 * 1C loader after the read is caught by the next pass, which the loader signals.
 */
@Injectable()
export class PgBazisSawOnecRepository {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  /**
   * 1C orders with the number of the folder within the date window, of any series. The whole set: the decision is
   * taken by all of them, so nothing is cut off here.
   */
  async candidates(tx: DatabaseClient, numberValue: number | null, orderDate: string): Promise<OnecOrderDocument[]> {
    if (numberValue === null) return [];
    const result = await tx.query(
      `SELECT ${DOCUMENT_COLUMNS} FROM onec_documents d
        WHERE ${LIVE_ORDER} AND d.number ~ '\\d\\s*$' AND ${TAIL} = $1
          AND d.doc_date BETWEEN $2::date - ${ONEC_MATCH_WINDOW_DAYS} AND $2::date + ${ONEC_MATCH_WINDOW_DAYS}
        ORDER BY d.doc_date DESC, d.onec_document_id DESC`, [numberValue, orderDate]);
    return result.rows.map(mapDocument);
  }

  /** The same outside a transaction: the candidates the card shows. */
  candidatesOf(numberValue: number | null, orderDate: string): Promise<OnecOrderDocument[]> {
    return this.candidates(this.db, numberValue, orderDate).then((rows) => rows.slice(0, 50));
  }

  /** A 1C customer order by its key, only while it is alive in 1C: what a person links by hand. */
  async document(tx: DatabaseClient, sourceId: number, refKey: string): Promise<OnecOrderDocument | null> {
    const result = await tx.query(
      `SELECT ${DOCUMENT_COLUMNS} FROM onec_documents d
        WHERE ${LIVE_ORDER} AND d.source_id = $1 AND d.onec_ref_key = $2::uuid`, [sourceId, refKey]);
    return result.rows[0] ? mapDocument(result.rows[0]) : null;
  }

  /** 1C customer orders found by a piece of the number: the manual choice when the automatic candidates do not fit. */
  async search(text: string): Promise<OnecOrderDocument[]> {
    const result = await this.db.query(
      `SELECT ${DOCUMENT_COLUMNS} FROM onec_documents d
        WHERE ${LIVE_ORDER} AND d.number ILIKE $1 ORDER BY d.doc_date DESC, d.onec_document_id DESC LIMIT 30`,
      [`%${text.replace(/[\\%_]/g, '\\$&')}%`]);
    return result.rows.map(mapDocument);
  }

  async activeLink(tx: DatabaseClient, orderId: number): Promise<ActiveLink | null> {
    const result = await tx.query(
      `SELECT bazis_saw_order_onec_link_id AS "linkId", kind, origin, source_id AS "sourceId", onec_ref_key::text AS "refKey"
         FROM bazis_saw_order_onec_links WHERE bazis_saw_order_id = $1 AND removed_at IS NULL`, [orderId]);
    const row = result.rows[0];
    return row ? { ...(row as ActiveLink), linkId: Number(row.linkId), sourceId: row.sourceId === null ? null : Number(row.sourceId) } : null;
  }

  async createLink(tx: DatabaseClient, link: {
    orderId: number; kind: 'linked' | 'not_in_onec'; origin: 'auto' | 'manual'; document: OnecOrderDocument | null;
    orderNumberValue: number | null; actorUserId: number | null; reason: string | null;
  }): Promise<number> {
    const document = link.document;
    const result = await tx.query<{ id: string }>(
      `INSERT INTO bazis_saw_order_onec_links (bazis_saw_order_id, kind, origin, source_id, onec_ref_key, snapshot,
                                              order_number_value, actor_user_id, reason)
       VALUES ($1, $2, $3, $4, $5::uuid, $6::jsonb, $7, $8, $9) RETURNING bazis_saw_order_onec_link_id AS id`,
      [link.orderId, link.kind, link.origin, document?.sourceId ?? null, document?.refKey ?? null,
        JSON.stringify(document ? { number: document.number, docDate: document.docDate, counterpartyName: document.counterpartyName,
          posted: document.posted, amount: document.amount, currency: document.currency } : {}),
        link.orderNumberValue, link.actorUserId, link.reason]);
    return Number(result.rows[0]!.id);
  }

  async closeLink(tx: DatabaseClient, linkId: number, reason: string, userId: number | null): Promise<void> {
    await tx.query(
      `UPDATE bazis_saw_order_onec_links SET removed_at = now(), removed_reason = $2, removed_by = $3
        WHERE bazis_saw_order_onec_link_id = $1 AND removed_at IS NULL`, [linkId, reason, userId]);
  }

  /** Every live order with its active link and its candidates, in one read: the pass decides from it what to look at. */
  async snapshot(): Promise<MatchSnapshotRow[]> {
    const result = await this.db.query(
      `WITH docs AS (
         SELECT d.source_id, d.onec_ref_key, d.number, d.doc_date, ${TAIL} AS tail
           FROM onec_documents d WHERE ${LIVE_ORDER} AND d.number ~ '\\d\\s*$')
       SELECT o.bazis_saw_order_id AS "orderId", o.number_prefix AS "numberPrefix",
              l.bazis_saw_order_onec_link_id AS "linkId", l.kind, l.origin, l.source_id AS "sourceId", l.onec_ref_key::text AS "refKey",
              COALESCE(jsonb_agg(jsonb_build_object('sourceId', c.source_id, 'refKey', c.onec_ref_key, 'number', c.number))
                       FILTER (WHERE c.onec_ref_key IS NOT NULL), '[]'::jsonb) AS candidates
         FROM bazis_saw_orders o
         LEFT JOIN bazis_saw_order_onec_links l ON l.bazis_saw_order_id = o.bazis_saw_order_id AND l.removed_at IS NULL
         LEFT JOIN docs c ON c.tail = o.number_value
                         AND c.doc_date BETWEEN o.order_date - ${ONEC_MATCH_WINDOW_DAYS} AND o.order_date + ${ONEC_MATCH_WINDOW_DAYS}
        WHERE o.merged_into_order_id IS NULL
        GROUP BY o.bazis_saw_order_id, l.bazis_saw_order_onec_link_id
        ORDER BY o.bazis_saw_order_id`);
    return result.rows.map((row) => ({
      orderId: Number(row.orderId),
      numberPrefix: String(row.numberPrefix ?? ''),
      link: row.linkId === null ? null : {
        linkId: Number(row.linkId), kind: row.kind as ActiveLink['kind'], origin: row.origin as ActiveLink['origin'],
        sourceId: row.sourceId === null ? null : Number(row.sourceId), refKey: (row.refKey as string | null) ?? null,
      },
      candidates: (row.candidates as { sourceId: number; refKey: string; number: string | null }[])
        .map((item) => ({ sourceId: Number(item.sourceId), refKey: String(item.refKey), number: item.number })),
    }));
  }

  async queue(): Promise<QueueRow[]> {
    const result = await this.db.query<QueueRow>(
      `SELECT kind, key, generation::text AS generation FROM bazis_saw_match_queue ORDER BY enqueued_at LIMIT 5000`);
    return result.rows;
  }

  async queueHasRows(): Promise<boolean> {
    return (await this.db.query(`SELECT 1 FROM bazis_saw_match_queue LIMIT 1`)).rows.length > 0;
  }

  /** Removes what the pass has read; a row signalled again meanwhile has a newer generation and stays. */
  async dropQueue(rows: readonly QueueRow[]): Promise<void> {
    if (!rows.length) return;
    await this.db.query(
      `DELETE FROM bazis_saw_match_queue q USING unnest($1::text[], $2::text[], $3::bigint[]) AS r(kind, key, generation)
        WHERE q.kind = r.kind AND q.key = r.key AND q.generation = r.generation`,
      [rows.map((row) => row.kind), rows.map((row) => row.key), rows.map((row) => row.generation)]);
  }
}
