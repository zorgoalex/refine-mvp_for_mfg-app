import { promisify } from 'node:util';
import { gunzip, gunzipSync } from 'node:zlib';
import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../database/database.service';
import { BAZIS_REVISION_MAX_UNCOMPRESSED_BYTES } from '../bazis-saw-runtime-config.service';

const gunzipAsync = promisify(gunzip);
const FILES_MODIFIED = { min: 'sourceFilesModifiedMinUtc', max: 'sourceFilesModifiedMaxUtc' } as const;

/**
 * When the files of a folder were made on its computer: the earliest modification time of the source files the
 * agent sent with the first revision of that source (`header.sourceFilesModifiedMinUtc`); with `max` — when they
 * were last changed (`header.sourceFilesModifiedMaxUtc`). Unpacked off the main thread; the field is read from the
 * header itself (a field of that name elsewhere in the document does not count). Null when it is not there or the
 * stored document cannot be read.
 */
export async function filesModifiedAtOfBody(body: Buffer, which: 'min' | 'max' = 'min'): Promise<string | null> {
  try {
    const text = (await gunzipAsync(body, { maxOutputLength: BAZIS_REVISION_MAX_UNCOMPRESSED_BYTES })).toString('utf8');
    const header = (JSON.parse(text) as { header?: Record<string, unknown> } | null)?.header;
    const value = header?.[FILES_MODIFIED[which]];
    if (typeof value !== 'string' || !value) return null;
    const time = new Date(value);
    return Number.isNaN(time.getTime()) ? null : time.toISOString();
  } catch {
    return null;
  }
}

export interface BazisSawListQuery {
  q: string | null;
  page: number;
  pageSize: number;
  /** `linked` | `unlinked`: has a working link to a 1C order or a «не заказ 1С» mark, or has none. */
  onec: 'linked' | 'unlinked' | null;
  /** `linked` | `unlinked`: a «Базис-раскрой» set of the same name exists, or does not. */
  cutSet?: 'linked' | 'unlinked' | null;
  /** Only orders whose folder was copied to the new-workshop computer. */
  workshopCopy: boolean;
  dateFrom: string | null;
  dateTo: string | null;
  /** Minutes the reader's clock is ahead of UTC: the days of the date filter are the reader's days. Default 0. */
  tzOffsetMinutes?: number;
  /**
   * Only orders of this ERP client: the client linked to the 1C counterparty of the 1C order the saw order is linked
   * to (the same join as the client shown in a row). Works only for a reader of clients; for anyone else the page is
   * empty, never the whole list.
   */
  clientId?: number | null;
  /**
   * `with` | `without`: the order has an ERP client in the «Клиент» column (the client of the 1C counterparty of its
   * linked 1C order), or has none. Works only for a reader of clients, like the column itself.
   */
  client?: 'with' | 'without' | null;
}

/** The order has the ERP client of its linked 1C order; `client` narrows it to one client. Same join as the column. */
const ORDER_CLIENT_EXISTS = (client = ''): string => `EXISTS (SELECT 1 FROM bazis_saw_order_onec_links l
          JOIN onec_documents d ON d.source_id = l.source_id AND d.onec_ref_key = l.onec_ref_key AND d.doc_kind = 'customer_order'
          JOIN clients c ON c.ref_key_1c = d.counterparty_ref_key
         WHERE l.bazis_saw_order_id = o.bazis_saw_order_id AND l.removed_at IS NULL AND l.kind = 'linked'${client})`;

/**
 * What the reader may see on the screen besides the saw orders themselves. Data of other screens is read only with
 * the right of that screen: a client needs `clients.view`, a «Базис-раскрой» set `cut.view`, an ERP order
 * `orders.view` within the reader's order visibility.
 */
export interface BazisSawReadScope {
  financials: boolean;
  clients: boolean;
  cutSets: boolean;
  /** Adds the reader's order visibility to the parameters and returns its predicate; `null` without `orders.view`. */
  orderVisibility: ((params: unknown[], orderAlias: string) => string) | null;
}
export const BAZIS_SAW_NO_EXTRAS = (financials: boolean): BazisSawReadScope =>
  ({ financials, clients: false, cutSets: false, orderVisibility: null });
const toScope = (scope: boolean | BazisSawReadScope): BazisSawReadScope => (typeof scope === 'boolean' ? BAZIS_SAW_NO_EXTRAS(scope) : scope);

const USER_NAME = (column: string): string =>
  `(SELECT COALESCE(NULLIF(btrim(u.full_name), ''), u.username::text) FROM users u WHERE u.user_id = ${column})`;

/**
 * The name of a workplace on the screen: the one a person gave the computer, else its technical name. The name
 * belongs to the computer, not to one registration of the utility: it is read from the latest agent of that computer,
 * so the folders an earlier registration sent are shown under the current name (or without one, once it is taken back).
 */
const SHOWN_NAME = `COALESCE((SELECT p.display_name FROM bazis_agents p WHERE lower(p.machine_name) = lower(a.machine_name)
    ORDER BY p.registered_at DESC, p.agent_id DESC LIMIT 1), a.machine_name)`;

/**
 * The 1C order a saw order is linked to. The sum is read only for a user with the financial right: the column is
 * not selected at all otherwise, so it cannot leak through a careless mapper.
 */
const onecLinkJson = ({ financials, clients }: BazisSawReadScope): string => `
  (SELECT jsonb_build_object(
      'linkId', l.bazis_saw_order_onec_link_id, 'kind', l.kind, 'origin', l.origin, 'linkedAt', l.created_at,
      'number', d.number, 'date', to_char(d.doc_date, 'YYYY-MM-DD'), 'counterpartyName', d.counterparty_name,
      'posted', d.posted, 'deletedInOnec', d.deleted_in_onec,
      'documentId', d.onec_document_id, 'sourceId', l.source_id, 'refKey', l.onec_ref_key, 'reason', l.reason,
      'linkedBy', ${USER_NAME('l.actor_user_id')},
      'stateName', co.state_name, 'shipmentDate', to_char(co.shipment_date, 'YYYY-MM-DD'),
${clients ? `
      -- The ERP client linked to the 1C counterparty of the order (\`clients.ref_key_1c\`, the link itself and not its
      -- copy made by the sync of contacts); read on every request, so a link made later shows up at once.
      'clients', COALESCE((SELECT jsonb_agg(jsonb_build_object('clientId', c.client_id, 'name', c.client_name) ORDER BY c.client_id)
          FROM clients c WHERE c.ref_key_1c = d.counterparty_ref_key), '[]'::jsonb),` : ''}
      -- The folder number changed after a person made the link: the link stays, the screen asks to check it.
      'numberChanged', l.kind = 'linked' AND l.origin = 'manual' AND l.order_number_value IS DISTINCT FROM o.number_value${
        financials ? `, 'amount', d.amount, 'currency', d.currency, 'paymentStatus', co.payment_status` : ''})
     FROM bazis_saw_order_onec_links l
     LEFT JOIN onec_documents d ON d.source_id = l.source_id AND d.onec_ref_key = l.onec_ref_key
                               AND d.doc_kind = 'customer_order'
     LEFT JOIN onec_customer_orders co ON co.onec_document_id = d.onec_document_id
    WHERE l.bazis_saw_order_id = o.bazis_saw_order_id AND l.removed_at IS NULL)`;

/** The «Базис-раскрой» sets of the same name as a folder of the series «БР»: «БР-128» for «БР-128-МДФ» and «БР-128-18мм». */
const CUT_SET_MATCH = `o.number_value IS NOT NULL AND o.number_prefix LIKE '%бр' AND upper(btrim(cs.name)) = 'БР-' || o.number_value::text`;
/** A set is the set of the folder only when it is the only one of that name (a set can be renamed into a twin). */
const CUT_SET_UNIQUE = `(SELECT count(*) FROM bazis_cut_sets cs WHERE ${CUT_SET_MATCH}) = 1`;

/**
 * The set of the folder with the ERP orders its details came from. The name is compared on every read: nothing is
 * stored, so a renamed or deleted set leaves no stale link. Several sets of one name are reported as ambiguous.
 * `orders` is present only for a reader with \`orders.view\` and holds only the orders that reader may see; the
 * client of an order only with \`clients.view\`.
 */
const cutSetJson = (scope: BazisSawReadScope, params: unknown[]): string => {
  if (!scope.cutSets) return 'NULL::jsonb';
  const orders = scope.orderVisibility ? `, 'orders', COALESCE((SELECT jsonb_agg(jsonb_build_object('orderId', eo.order_id, 'name', eo.order_name${
    scope.clients ? `, 'clientId', c.client_id, 'clientName', c.client_name` : ''}) ORDER BY eo.order_id)
          FROM orders eo LEFT JOIN clients c ON c.client_id = eo.client_id
         WHERE eo.deleted_at IS NULL AND ${scope.orderVisibility(params, 'eo')} AND eo.order_id IN (
           SELECT sd.source_order_id FROM bazis_cut_set_details sd WHERE sd.bazis_cut_set_id = m.id)), '[]'::jsonb)` : '';
  return `
  (SELECT CASE WHEN m.n = 1 THEN jsonb_build_object('cutSetId', m.id, 'name', m.name${orders})
               ELSE jsonb_build_object('ambiguous', true, 'count', m.n) END
     FROM (SELECT count(*) AS n, min(cs.bazis_cut_set_id) AS id, min(cs.name) AS name
             FROM bazis_cut_sets cs WHERE ${CUT_SET_MATCH}) m
    WHERE m.n > 0)`;
};

/** A source with the computer it lives on and the state of its folder. */
const SOURCES_JSON = `
  COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'sourceId', s.bazis_saw_order_source_id, 'role', s.role, 'primary', s.bazis_saw_order_source_id = o.primary_source_id,
      'machineName', ${SHOWN_NAME}, 'technicalName', a.machine_name, 'managerName', ${USER_NAME('a.manager_user_id')},
      'rootId', s.root_id, 'folderName', s.order_key,
      'rootPath', (SELECT r.display_path FROM bazis_agent_roots r WHERE r.agent_id = s.agent_id AND r.root_id = s.root_id),
      'copyState', s.copy_state, 'attachBasis', s.attach_basis, 'pairingBasis', s.pairing_basis,
      'pairingState', s.pairing_state, 'latestRevisionNo', s.latest_revision_no,
      'firstSeenAt', s.first_seen_at, 'lastSeenAt', s.last_seen_at,
      'folderState', COALESCE(st.state, 'present'), 'folderStateAt', st.state_occurred_at,
      'agentRevoked', a.revoked_at IS NOT NULL) ORDER BY s.bazis_saw_order_source_id)
     FROM bazis_saw_order_sources s
     JOIN bazis_agents a USING (agent_id)
     LEFT JOIN bazis_saw_source_states st ON st.agent_id = s.agent_id AND st.root_id = s.root_id AND st.order_key = s.order_key
    WHERE s.bazis_saw_order_id = o.bazis_saw_order_id AND s.replaced_by_source_id IS NULL), '[]'::jsonb)`;

/**
 * Totals over the cuttings that count, for an order where a material folder holds several cuttings; NULL otherwise
 * (the totals of the document hold then). Computed from the material rows on every read, so it cannot go stale.
 * `order` is the alias of the saw order; the clients analytics reads it too.
 */
export const activeTotalsSql = (order = 'o'): string => `
  (SELECT CASE WHEN bool_or(NOT m.is_active) THEN jsonb_build_object(
      'materialCount', count(*) FILTER (WHERE m.is_active),
      'sheetCount', COALESCE(sum(m.sheets_used) FILTER (WHERE m.is_active), 0),
      'partCount', COALESCE(sum(m.part_count) FILTER (WHERE m.is_active), 0),
      'pieceCount', COALESCE(sum(m.piece_count) FILTER (WHERE m.is_active), 0),
      'partsAreaM2', COALESCE(sum(m.parts_area_m2) FILTER (WHERE m.is_active), 0)) END
     FROM bazis_saw_order_materials m WHERE m.bazis_saw_order_id = ${order}.bazis_saw_order_id)`;
const ACTIVE_TOTALS = activeTotalsSql();

const orderColumns = (scope: BazisSawReadScope, params: unknown[]): string => `
  o.bazis_saw_order_id AS "orderId", o.folder_name AS "folderName", o.bazis_order_number AS "bazisOrderNumber",
  o.number_prefix AS "numberPrefix", o.number_value AS "numberValue", to_char(o.order_date, 'YYYY-MM-DD') AS "orderDate",
  o.order_date_source AS "orderDateSource", o.order_created_at AS "orderCreatedAt", o.material_count AS "materialCount", o.totals,
  ${ACTIVE_TOTALS} AS "activeTotals",
  o.first_seen_at AS "firstSeenAt", o.last_seen_at AS "lastSeenAt", o.version,
  ${SOURCES_JSON} AS sources, ${onecLinkJson(scope)} AS onec, ${cutSetJson(scope, params)} AS "cutSet"`;

function mapOrder(row: Record<string, unknown>): Record<string, unknown> {
  return { ...row, orderId: Number(row.orderId), numberValue: row.numberValue === null ? null : Number(row.numberValue),
    version: Number(row.version) };
}

/** Reads of the «Заказы Базис-распила» screen. Merged orders are never listed; a card of one answers with a redirect. */
@Injectable()
export class PgBazisSawReadRepository {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  async list(query: BazisSawListQuery, readScope: boolean | BazisSawReadScope): Promise<{ items: Record<string, unknown>[]; total: number }> {
    const scope = toScope(readScope);
    const where: string[] = ['o.merged_into_order_id IS NULL'];
    const params: unknown[] = [];
    const add = (value: unknown): string => `$${params.push(value)}`;
    if (query.q) {
      const like = add(`%${query.q.replace(/[\\%_]/g, '\\$&')}%`);
      where.push(`(o.folder_name ILIKE ${like} OR o.bazis_order_number ILIKE ${like} OR EXISTS (
        SELECT 1 FROM bazis_saw_order_materials m WHERE m.bazis_saw_order_id = o.bazis_saw_order_id AND m.name ILIKE ${like}))`);
    }
    // The screen shows the day of an order from its creation time in the reader's time zone, so the filter counts
    // the same days. An order without a creation time (written before the field) has only its date.
    const zone = query.dateFrom || query.dateTo ? add(query.tzOffsetMinutes ?? 0) : null;
    if (query.dateFrom) {
      const day = add(query.dateFrom);
      where.push(`CASE WHEN o.order_created_at IS NULL THEN o.order_date >= ${day}::date
        ELSE o.order_created_at >= (${day}::date::timestamp - make_interval(mins => ${zone}::int)) AT TIME ZONE 'UTC' END`);
    }
    if (query.dateTo) {
      const day = add(query.dateTo);
      where.push(`CASE WHEN o.order_created_at IS NULL THEN o.order_date <= ${day}::date
        ELSE o.order_created_at < (${day}::date::timestamp + interval '1 day' - make_interval(mins => ${zone}::int)) AT TIME ZONE 'UTC' END`);
    }
    if (query.onec) {
      where.push(`${query.onec === 'linked' ? '' : 'NOT '}EXISTS (SELECT 1 FROM bazis_saw_order_onec_links l
        WHERE l.bazis_saw_order_id = o.bazis_saw_order_id AND l.removed_at IS NULL)`);
    }
    // The filter tells whether a set exists, so it works only for a reader of the sets.
    if (query.cutSet && scope.cutSets) where.push(`${query.cutSet === 'linked' ? '' : 'NOT '}${CUT_SET_UNIQUE}`);
    if (query.workshopCopy) {
      where.push(`EXISTS (SELECT 1 FROM bazis_saw_order_sources s WHERE s.bazis_saw_order_id = o.bazis_saw_order_id
        AND s.replaced_by_source_id IS NULL AND s.role = 'workshop_copy')`);
    }
    if (query.clientId !== undefined && query.clientId !== null) {
      if (!scope.clients) {
        where.push('false');
      } else {
        // The same join as `clients` of the 1C link in a row, so the client card and the «Клиент» column agree.
        where.push(ORDER_CLIENT_EXISTS(`
           AND c.client_id = ${add(query.clientId)}`));
      }
    }
    // Whether the «Клиент» column has a client: it tells about clients, so it works only for a reader of clients.
    if (query.client && scope.clients) where.push(`${query.client === 'with' ? '' : 'NOT '}${ORDER_CLIENT_EXISTS()}`);
    const condition = where.join(' AND ');
    const total = await this.db.query<{ total: string }>(
      `SELECT count(*) AS total FROM bazis_saw_orders o WHERE ${condition}`, params);
    const limit = add(query.pageSize);
    const offset = add((query.page - 1) * query.pageSize);
    // After the count: the order visibility may add a parameter only the rows query uses.
    const columns = orderColumns(scope, params);
    const rows = await this.db.query(
      `SELECT ${columns} FROM bazis_saw_orders o WHERE ${condition}
        ORDER BY COALESCE(o.order_created_at, o.order_date::timestamp AT TIME ZONE 'UTC') DESC, o.bazis_saw_order_id DESC LIMIT ${limit} OFFSET ${offset}`, params);
    return { items: rows.rows.map(mapOrder), total: Number(total.rows[0]?.total ?? 0) };
  }

  /** The series of a live order's number (the manual 1C search needs only it); null when there is no such live order. */
  async numberPrefix(orderId: number): Promise<string | null> {
    const result = await this.db.query<{ prefix: string }>(
      `SELECT number_prefix AS prefix FROM bazis_saw_orders WHERE bazis_saw_order_id = $1 AND merged_into_order_id IS NULL`, [orderId]);
    return result.rows[0] ? result.rows[0].prefix : null;
  }

  /** `{ mergedIntoOrderId }` for an order that was joined to another one; `null` when there is no such order. */
  async card(orderId: number, readScope: boolean | BazisSawReadScope): Promise<Record<string, unknown> | { mergedIntoOrderId: number } | null> {
    const head = await this.db.query<{ mergedIntoOrderId: string | null }>(
      `SELECT merged_into_order_id AS "mergedIntoOrderId" FROM bazis_saw_orders WHERE bazis_saw_order_id = $1`, [orderId]);
    if (!head.rows[0]) return null;
    if (head.rows[0].mergedIntoOrderId !== null) return { mergedIntoOrderId: Number(head.rows[0].mergedIntoOrderId) };
    const params: unknown[] = [orderId];
    const columns = orderColumns(toScope(readScope), params);
    const order = await this.db.query(
      `SELECT ${columns}, o.order_number_base AS "orderNumberBase", o.order_number_suffix AS "orderNumberSuffix"
         FROM bazis_saw_orders o WHERE o.bazis_saw_order_id = $1`, params);
    if (!order.rows[0]) return null;
    const materials = await this.db.query(
      `SELECT m.position, m.material_key AS "materialKey", m.name, m.article, m.thickness::float8 AS thickness,
              m.sheet_length::float8 AS "sheetLength", m.sheet_width::float8 AS "sheetWidth", m.sheets_used AS "sheetsUsed",
              m.sheets_area_m2::float8 AS "sheetsAreaM2", m.parts_area_m2::float8 AS "partsAreaM2",
              m.waste_percent::float8 AS "wastePercent", m.cut_length_m::float8 AS "cutLengthM",
              m.part_count AS "partCount", m.piece_count AS "pieceCount",
              m.cutting_folder AS "cuttingFolder", m.cutting_source_file AS "cuttingSourceFile",
              m.cutting_modified_at AS "cuttingModifiedAt", m.is_active AS "isActive", m.active_basis AS "activeBasis"
         FROM bazis_saw_order_materials m WHERE m.bazis_saw_order_id = $1 ORDER BY m.position`, [orderId]);
    // Every source the order ever had, replaced ones too: the history of a reinstalled computer stays readable.
    const revisions = await this.db.query(
      `SELECT r.bazis_saw_order_source_id AS "sourceId", r.revision_no AS "revisionNo", r.received_at AS "receivedAt",
              r.uncompressed_size AS "sizeBytes", ${SHOWN_NAME} AS "machineName", s.role
         FROM bazis_saw_order_revisions r
         JOIN bazis_saw_order_sources s USING (bazis_saw_order_source_id)
         JOIN bazis_agents a USING (agent_id)
        WHERE s.bazis_saw_order_id = $1
           OR s.bazis_saw_order_id IN (SELECT m.bazis_saw_order_id FROM bazis_saw_orders m WHERE m.merged_into_order_id = $1)
        ORDER BY r.received_at DESC, r.bazis_saw_order_revision_id DESC LIMIT 200`, [orderId]);
    const events = await this.db.query(
      `SELECT e.event_type AS "eventType", e.occurred_at AS "occurredAt", e.received_at AS "receivedAt",
              e.error_code AS "errorCode", e.applied, ${SHOWN_NAME} AS "machineName", s.bazis_saw_order_source_id AS "sourceId"
         FROM bazis_saw_order_sources s
         JOIN bazis_saw_order_events e ON e.agent_id = s.agent_id AND e.root_id = s.root_id AND e.order_key = s.order_key
         JOIN bazis_agents a ON a.agent_id = s.agent_id
        WHERE s.bazis_saw_order_id = $1
           OR s.bazis_saw_order_id IN (SELECT m.bazis_saw_order_id FROM bazis_saw_orders m WHERE m.merged_into_order_id = $1)
        ORDER BY e.occurred_at DESC, e.bazis_saw_order_event_id DESC LIMIT 200`, [orderId]);
    // Every working source with the time its files were made on its computer (from its first revision).
    const firstBodies = await this.db.query<{ sourceId: string; body: Buffer }>(
      `SELECT DISTINCT ON (s.bazis_saw_order_source_id) s.bazis_saw_order_source_id AS "sourceId", r.body_gzip AS body
         FROM bazis_saw_order_sources s
         JOIN bazis_saw_order_revisions r USING (bazis_saw_order_source_id)
        WHERE s.bazis_saw_order_id = $1 AND s.replaced_by_source_id IS NULL
        ORDER BY s.bazis_saw_order_source_id, r.revision_no`, [orderId]);
    const madeAt = new Map<number, string | null>();
    for (const row of firstBodies.rows) madeAt.set(Number(row.sourceId), await filesModifiedAtOfBody(row.body));
    const base = mapOrder(order.rows[0]);
    const sources = (Array.isArray(base.sources) ? base.sources as Record<string, unknown>[] : [])
      .map((source) => ({ ...source, filesModifiedAt: madeAt.get(Number(source.sourceId)) ?? null }));
    return { ...base, sources, materials: materials.rows,
      revisions: revisions.rows.map((row) => ({ ...row, sourceId: Number(row.sourceId) })),
      events: events.rows.map((row) => ({ ...row, sourceId: Number(row.sourceId) })) };
  }

  /**
   * The whole `bazis-order/v1` document of the order as the agent sent it: the latest revision of the main source
   * (the original when there is one, else the new-workshop copy). `{ mergedIntoOrderId }` for a joined order.
   */
  async document(orderId: number): Promise<Record<string, unknown> | { mergedIntoOrderId: number } | null> {
    const head = await this.db.query<{ mergedIntoOrderId: string | null }>(
      `SELECT merged_into_order_id AS "mergedIntoOrderId" FROM bazis_saw_orders WHERE bazis_saw_order_id = $1`, [orderId]);
    if (!head.rows[0]) return null;
    if (head.rows[0].mergedIntoOrderId !== null) return { mergedIntoOrderId: Number(head.rows[0].mergedIntoOrderId) };
    // One statement, one snapshot: the document, the order version and the marks of the cuttings belong together.
    const result = await this.db.query<{ body: Buffer; sourceId: string; revisionNo: number; receivedAt: Date; machineName: string; role: string;
      orderVersion: string; inactiveMaterialKeys: string[] }>(
      `SELECT r.body_gzip AS body, s.bazis_saw_order_source_id AS "sourceId", r.revision_no AS "revisionNo",
              r.received_at AS "receivedAt", ${SHOWN_NAME} AS "machineName", s.role, o.version AS "orderVersion",
              COALESCE((SELECT jsonb_agg(m.material_key) FROM bazis_saw_order_materials m
                         WHERE m.bazis_saw_order_id = o.bazis_saw_order_id AND NOT m.is_active), '[]'::jsonb) AS "inactiveMaterialKeys"
         FROM bazis_saw_orders o
         JOIN bazis_saw_order_sources s ON s.bazis_saw_order_id = o.bazis_saw_order_id AND s.replaced_by_source_id IS NULL
         JOIN bazis_saw_order_revisions r ON r.bazis_saw_order_source_id = s.bazis_saw_order_source_id
                                          AND r.revision_no = s.latest_revision_no
         JOIN bazis_agents a ON a.agent_id = s.agent_id
        WHERE o.bazis_saw_order_id = $1
        ORDER BY (s.bazis_saw_order_source_id = o.primary_source_id) DESC, (s.role = 'intake') DESC, s.bazis_saw_order_source_id
        LIMIT 1`, [orderId]);
    const row = result.rows[0];
    if (!row) return { orderId, sourceId: null, document: null, orderVersion: null, inactiveMaterialKeys: [] };
    return { orderId, sourceId: Number(row.sourceId), role: row.role, machineName: row.machineName, revisionNo: row.revisionNo,
      receivedAt: row.receivedAt, orderVersion: Number(row.orderVersion), inactiveMaterialKeys: row.inactiveMaterialKeys,
      document: JSON.parse(gunzipSync(row.body).toString('utf8')) as unknown };
  }
}
