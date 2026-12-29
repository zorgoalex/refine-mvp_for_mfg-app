import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../database/database.service';
import type { DatabaseClient } from '../../../database/database.types';

/** How many label prints of one saw order a card shows at most; the totals are counted over all of them. */
export const LABEL_PRINT_SAW_ORDER_PRINTS_MAX = 5000;

/**
 * Why a label print belongs to a saw order and whether it counts as a sawn piece:
 * - `counted` — the cutting file of the label (its SHA-256) is a file of the order and its material is the one in
 *   force;
 * - `other_cutting` — the file is of the order, but of a cutting that is not in force;
 * - `other_version` — the folder is the order's, the file is of another version of the cutting sheet;
 * - `unconfirmed` — the folder is the order's, the event carries no hash of the cutting file.
 * Only `counted` goes to «распилено».
 *
 * The labels of a cutting file are numbered in one row for parts and offcuts. The contract view carries the label
 * numbers of the parts of a file (`part_labels`, migration 309): with them a printed label outside the numbers is an
 * offcut and is not counted. The saw orders give a material its numbers only when every part of it has as many
 * numbers as pieces (a partial list would make real parts look like offcuts) — otherwise the view answers NULL. As a
 * second guard a list shorter than the number of pieces of the material is not trusted here either. A
 * file whose numbers are not known (NULL: stored before the migration and not refilled yet, or the document has none)
 * or not all known is counted as before — every label, the number of pieces at most — and the mark says the number
 * is not exact. The card of an order has the document and tells offcuts apart itself.
 */
export type SawOrderPrintKind = 'counted' | 'other_cutting' | 'other_version' | 'unconfirmed';

export interface SawOrderMark {
  orderId: number;
  /** Version of the saw order the numbers were counted at (the card compares it with its own). */
  orderVersion: number;
  /** Pieces of the materials in force. */
  pieceCount: number;
  /** Different labels (material, label number) of parts printed, the number of pieces at most: see the note on offcuts. */
  printedCount: number;
  /** False when a printed file of the order has no label numbers of its parts: offcut labels may be counted in. */
  exact: boolean;
  lastPrintedAt: string | null;
}

/**
 * «Распилено» of «Заказы Базис-распила»: a piece is sawn when its label was printed on the saw centre. Read-only over
 * the tables of the saw orders through their contract view `bazis_saw_order_cutting_files` (hash of a cutting file →
 * material of the order); nothing is stored — every answer is counted from the events when it is asked for.
 */
/** Where the folder of a journal event leads: a saw order and a «Базис-раскрой» set, each only when it is one. */
export interface LabelPrintEventLinks {
  stationId: number;
  eventId: string;
  sawOrderId: number | null;
  cutSet: { cutSetId: number; name: string } | null;
  /** What the cutting file of a printed label is against Bazis; null for the other events. */
  xbirCheck: LabelPrintXbirCheck | null;
}

/**
 * - `no_file`: the utility sent no hash — it found no `.xbir` file;
 * - `matched`: the file is a cutting file of a saw order (`orders` — of how many; `active` — of the cutting in force of
 *   at least one of them, the one that counts in the progress of the order);
 * - `mismatch`: the folder has a saw order, but none of its files is this one;
 * - `cut_set`: no saw order of the folder, the folder is of the «Базис-раскрой» set `setName` («БР-146-ХДФ» → «БР-146»);
 * - `no_order`: neither.
 */
export type LabelPrintXbirCheck =
  | { state: 'no_file' | 'mismatch' | 'no_order' }
  | { state: 'matched'; orders: number; active: boolean }
  | { state: 'cut_set'; setName: string };

/**
 * The series and number of a folder name, as the saw orders cut them (`parseOrderNumber`): the non-digits before the
 * first run of digits, without spaces, «-», «_» and «.», in lower case, and that run as a number (15 digits at most).
 */
const FOLDER_SERIES = `regexp_replace(lower(substring(ev.order_folder from '^[^0-9]*')), '[[:space:]_.-]+', '', 'g')`;
const FOLDER_NUMBER = `(SELECT CASE WHEN length(d) <= 15 THEN d::bigint END FROM (SELECT substring(ev.order_folder from '[0-9]+') AS d) n)`;

/** `f` — the only saw order with a source folder of the name in force, `c` — the only set of the folder; of `ev.order_folder`. */
const FOLDER_TARGETS = `
         LEFT JOIN LATERAL (
           SELECT count(DISTINCT t.id) AS n, CASE WHEN count(DISTINCT t.id) = 1 THEN min(t.id) END AS id
             FROM (SELECT COALESCE(o.merged_into_order_id, o.bazis_saw_order_id) AS id
                     FROM bazis_saw_order_sources s JOIN bazis_saw_orders o USING (bazis_saw_order_id)
                    WHERE s.order_key = ev.order_folder AND s.replaced_by_source_id IS NULL) t) f ON true
         LEFT JOIN LATERAL (
           SELECT CASE WHEN count(*) = 1 THEN min(cs.bazis_cut_set_id) END AS id,
                  CASE WHEN count(*) = 1 THEN min(cs.name) END AS name
             FROM bazis_cut_sets cs
            WHERE ${FOLDER_SERIES} LIKE '%бр' AND upper(btrim(cs.name)) = 'БР-' || ${FOLDER_NUMBER}::text) c ON true`;

/** Where an order folder of the tab «Заказы» leads. */
export interface LabelPrintFolderLinks {
  stationId: number;
  orderFolder: string;
  sawOrderId: number | null;
  cutSet: { cutSetId: number; name: string } | null;
}

@Injectable()
export class PgLabelPrintSawOrdersRepository {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  /** One snapshot for the numbers and the rows of a card. */
  snapshot<T>(handler: (tx: DatabaseClient) => Promise<T>): Promise<T> {
    return this.db.transaction(handler, { isolation: 'repeatable read' });
  }

  /** «X из Y» for the given orders; merged (hidden) orders and unknown ids are left out. */
  async marks(orderIds: number[], tx: DatabaseClient = this.db): Promise<SawOrderMark[]> {
    if (!orderIds.length) return [];
    const result = await tx.query(
      `WITH o AS (
         SELECT bazis_saw_order_id, version FROM bazis_saw_orders
          WHERE bazis_saw_order_id = ANY($1::bigint[]) AND merged_into_order_id IS NULL
       ), y AS (
         SELECT m.bazis_saw_order_id, COALESCE(sum(m.piece_count), 0)::int AS total
           FROM bazis_saw_order_materials m JOIN o USING (bazis_saw_order_id)
          WHERE m.is_active GROUP BY m.bazis_saw_order_id
       ), x AS (
         SELECT v.bazis_saw_order_id,
                count(DISTINCT (v.material_key, e.label_no))
                  FILTER (WHERE NOT k.known OR e.label_no = ANY (v.part_labels))::int AS labels,
                bool_or(NOT k.known) AS approximate, max(e.occurred_at) AS last_at
           FROM bazis_saw_order_cutting_files v JOIN o USING (bazis_saw_order_id)
          CROSS JOIN LATERAL (SELECT COALESCE(cardinality(v.part_labels) >= v.piece_count AND v.piece_count > 0, false) AS known) k
           JOIN label_print_events e ON e.xbir_sha256 = v.sha256 AND e.event_type = 'label_printed'
          WHERE v.is_active AND e.label_no IS NOT NULL
          GROUP BY v.bazis_saw_order_id
       )
       SELECT o.bazis_saw_order_id AS "orderId", o.version AS "orderVersion", COALESCE(y.total, 0) AS "pieceCount",
              LEAST(COALESCE(x.labels, 0), COALESCE(y.total, 0)) AS "printedCount",
              NOT COALESCE(x.approximate, false) AS "exact", x.last_at AS "lastPrintedAt"
         FROM o LEFT JOIN y USING (bazis_saw_order_id) LEFT JOIN x USING (bazis_saw_order_id)
        ORDER BY o.bazis_saw_order_id`, [orderIds]);
    return result.rows.map((row) => ({
      orderId: Number(row.orderId), orderVersion: Number(row.orderVersion), pieceCount: Number(row.pieceCount),
      printedCount: Number(row.printedCount), exact: row.exact === true, lastPrintedAt: row.lastPrintedAt === null ? null : new Date(row.lastPrintedAt as string).toISOString(),
    }));
  }

  /**
   * Links of the journal rows shown, read when the journal is read (nothing is stored):
   * - the saw order — of the cutting file of a printed label when that file is a file of exactly one order; when the
   *   file is a file of no order (or there is no file), of the folder name when exactly one order has a source folder
   *   of that name in force. A file of several orders gives no link, whatever the folder says. A merged order leads to
   *   the order it was merged into. Several candidates — no link: a wrong order is worse than none;
   * - the «Базис-раскрой» set — for a folder of the series «БР» («БР-137-МДФ»), the only set named «БР-137», the
   *   way the list of saw orders finds it.
   * Each link is given only to a reader with the right of the screen it leads to.
   * - the check of the cutting file of a printed label (`LabelPrintXbirCheck`), for every reader of the journal.
   */
  async journalLinks(keys: { stationId: number; eventId: string }[], scope: { sawOrders: boolean; cutSets: boolean }): Promise<LabelPrintEventLinks[]> {
    if (!keys.length) return [];
    const result = await this.db.query(
      `WITH ev AS (
         SELECT e.station_id, e.event_id, e.event_type, e.order_folder, e.xbir_sha256
           FROM unnest($1::bigint[], $2::uuid[]) AS k(station_id, event_id)
           JOIN label_print_events e USING (station_id, event_id)
       )
       SELECT ev.station_id AS "stationId", ev.event_id AS "eventId", ev.event_type AS "eventType",
              ev.xbir_sha256 IS NOT NULL AS "hasHash", h.n AS "byHash", h.active AS "activeFile", f.n AS "byFolder",
              CASE WHEN h.n = 0 THEN f.id ELSE h.id END AS "sawOrderId", c.id AS "cutSetId", c.name AS "cutSetName"
         FROM ev
         LEFT JOIN LATERAL (
           SELECT count(DISTINCT t.id) AS n, CASE WHEN count(DISTINCT t.id) = 1 THEN min(t.id) END AS id,
                  COALESCE(bool_or(t.is_active), false) AS active
             FROM (SELECT COALESCE(o.merged_into_order_id, o.bazis_saw_order_id) AS id, v.is_active
                     FROM bazis_saw_order_cutting_files v JOIN bazis_saw_orders o USING (bazis_saw_order_id)
                    WHERE ev.event_type = 'label_printed' AND v.sha256 = ev.xbir_sha256) t) h ON true
${FOLDER_TARGETS}`,
      [keys.map((key) => key.stationId), keys.map((key) => key.eventId)]);
    return result.rows.map((row) => {
      const byHash = Number(row.byHash ?? 0);
      const byFolder = Number(row.byFolder ?? 0);
      const setName = row.cutSetName === null ? null : String(row.cutSetName).trim();
      const xbirCheck: LabelPrintXbirCheck | null = row.eventType !== 'label_printed' ? null
        : row.hasHash !== true ? { state: 'no_file' }
          : byHash > 0 ? { state: 'matched', orders: byHash, active: row.activeFile === true }
            : byFolder > 0 ? { state: 'mismatch' }
              : setName ? { state: 'cut_set', setName }
                : { state: 'no_order' };
      return {
        stationId: Number(row.stationId), eventId: String(row.eventId),
        // Each link only for a reader with the right of the screen it leads to.
        sawOrderId: !scope.sawOrders || row.sawOrderId === null ? null : Number(row.sawOrderId),
        cutSet: !scope.cutSets || row.cutSetId === null ? null : { cutSetId: Number(row.cutSetId), name: String(row.cutSetName) },
        xbirCheck,
      };
    });
  }

  /**
   * Links of whole order folders, by the rules of `journalLinks`: the cutting files of all its labels and of all its
   * snapshots (a cleaned map still counts in the order) that saw orders know lead to one order — that order; none of them is known — the folder name; several
   * orders — no link.
   */
  async folderLinks(folders: { stationId: number; orderFolder: string }[], scope: { sawOrders: boolean; cutSets: boolean },
    tx: Pick<DatabaseService, 'query'> = this.db): Promise<LabelPrintFolderLinks[]> {
    if (!folders.length || (!scope.sawOrders && !scope.cutSets)) return [];
    const result = await tx.query(
// The view of the files in force is read once for the page: joined folder by folder it was built anew for each (20 ms a row).
      `WITH ev AS (
         SELECT k.station_id, k.order_folder FROM unnest($1::bigint[], $2::text[]) AS k(station_id, order_folder)
       ), files AS MATERIALIZED (
         SELECT e.station_id, e.order_folder, e.xbir_sha256 AS sha FROM ev JOIN label_print_events e USING (station_id, order_folder)
          WHERE e.event_type = 'label_printed' AND e.xbir_sha256 IS NOT NULL
         UNION
         SELECT x.station_id, x.order_folder, m.item->'xbir'->>'sha256'
           FROM ev JOIN label_print_xbir_reads x USING (station_id, order_folder) CROSS JOIN LATERAL jsonb_array_elements(x.maps) AS m(item)
          WHERE m.item->'xbir'->>'sha256' IS NOT NULL
       ), v AS MATERIALIZED (
         SELECT DISTINCT sha256, bazis_saw_order_id FROM bazis_saw_order_cutting_files
       ), h AS MATERIALIZED (
         SELECT files.station_id, files.order_folder, count(DISTINCT t.id) AS n, CASE WHEN count(DISTINCT t.id) = 1 THEN min(t.id) END AS id
           FROM files JOIN v ON v.sha256 = files.sha JOIN bazis_saw_orders o USING (bazis_saw_order_id)
          CROSS JOIN LATERAL (SELECT COALESCE(o.merged_into_order_id, o.bazis_saw_order_id) AS id) t
          GROUP BY files.station_id, files.order_folder
       )
       SELECT ev.station_id AS "stationId", ev.order_folder AS "orderFolder",
              CASE WHEN h.n IS NULL THEN f.id ELSE h.id END AS "sawOrderId", c.id AS "cutSetId", c.name AS "cutSetName"
         FROM ev LEFT JOIN h USING (station_id, order_folder)${FOLDER_TARGETS}`,
      [folders.map((folder) => folder.stationId), folders.map((folder) => folder.orderFolder)]);
    return result.rows.map((row) => ({
      stationId: Number(row.stationId), orderFolder: String(row.orderFolder),
      sawOrderId: !scope.sawOrders || row.sawOrderId === null ? null : Number(row.sawOrderId),
      cutSet: !scope.cutSets || row.cutSetId === null ? null : { cutSetId: Number(row.cutSetId), name: String(row.cutSetName) },
    }));
  }

  /**
   * Labels printed in the folders of a «Базис-раскрой» set that has no saw order at all: a folder of the series «БР»
   * with the number of the set («БР-146-ХДФ», «бр 0146» of «БР-146», the rule of `journalLinks`), the set being the
   * only one of that name. None when any saw order is of the set: its number, a folder of the set as a source (in
   * force or not), a label of the set printed from a file of an order — then the set counts through the saw orders
   * only and never mixes the two.
   * Each label once (reprints are one label), with the time of its last print. Null when there is no such set;
   * `limit + 1` labels at most: the caller tells when more were cut off.
   */
  async cutSetLabels(setId: number, limit: number): Promise<Record<string, unknown>[] | null> {
    const set = await this.db.query(`SELECT upper(btrim(name)) AS name FROM bazis_cut_sets WHERE bazis_cut_set_id = $1`, [setId]);
    if (!set.rows.length) return null;
    // Only a set named «БР-N» has folders; any other is not read through the labels at all.
    const name = String(set.rows[0].name ?? '');
    if (!/^БР-[1-9]\d{0,14}$/.test(name)) return [];
    // Any saw order of the set — by its number or by a source folder of the set's series and number (in force or
    // replaced, printed or not) — and the labels do not count: the set counts through its saw orders only.
    const srcSeries = FOLDER_SERIES.replaceAll('ev.order_folder', 'src.order_key');
    const srcNumber = FOLDER_NUMBER.replaceAll('ev.order_folder', 'src.order_key');
    const orders = await this.db.query(
      `SELECT EXISTS (SELECT 1 FROM bazis_saw_orders o
                       WHERE o.number_value IS NOT NULL AND o.number_prefix LIKE '%бр' AND 'БР-' || o.number_value::text = $1)
           OR EXISTS (SELECT 1 FROM bazis_saw_order_sources src
                       WHERE strpos(src.order_key, substring($1 from '[0-9]+$')) > 0
                         AND ${srcSeries} LIKE '%бр' AND 'БР-' || ${srcNumber}::text = $1) AS yes`, [name]);
    if (orders.rows[0]?.yes === true) return [];
    const result = await this.db.query(
      `WITH s AS (
         SELECT upper(btrim(cs.name)) AS name FROM bazis_cut_sets cs
          WHERE cs.bazis_cut_set_id = $1
            AND (SELECT count(*) FROM bazis_cut_sets o WHERE upper(btrim(o.name)) = upper(btrim(cs.name))) = 1
       ), ev AS (
         -- A cheap test first: the folder has the digits of the number (its first run of digits is the number).
         SELECT e.* FROM label_print_events e CROSS JOIN s
          WHERE e.event_type = 'label_printed' AND e.label_no IS NOT NULL
            AND strpos(e.order_folder, substring(s.name from '[0-9]+$')) > 0
            AND ${FOLDER_SERIES.replaceAll('ev.', 'e.')} LIKE '%бр' AND 'БР-' || ${FOLDER_NUMBER.replaceAll('ev.', 'e.')}::text = s.name
       ), blocked AS (
         -- And no folder of the set printed in is a source of an order, no label of it printed from a file of an order.
         SELECT EXISTS (SELECT 1 FROM ev JOIN bazis_saw_order_sources src ON src.order_key = ev.order_folder)
             OR EXISTS (SELECT 1 FROM ev JOIN bazis_saw_order_cutting_files v ON v.sha256 = ev.xbir_sha256) AS yes
       )
       -- A label once, however often reprinted: the time of its last print.
       SELECT ev.order_folder AS "orderFolder", ev.map_folder AS "mapFolder", ev.label_no AS "labelNo",
              ev.payload->'part'->>'position' AS "position", ev.payload->'part'->'thickness' AS "thickness",
              max(ev.occurred_at) AS "occurredAt"
         FROM ev CROSS JOIN blocked
        WHERE NOT blocked.yes
        GROUP BY 1, 2, 3, 4, 5
        ORDER BY 6, 1, 2, 3
        LIMIT $2`,
      [setId, limit + 1]);
    return result.rows.map((row) => ({ ...row, labelNo: Number(row.labelNo), occurredAt: new Date(row.occurredAt as string).toISOString() }));
  }

  /**
   * Label prints of one order, oldest first: those whose cutting file is a file of the order, and those that only
   * name the order's folder (another version of the sheet, or no hash at all) and are not a file of any order.
   */
  async prints(orderId: number, tx: DatabaseClient = this.db): Promise<Record<string, unknown>[]> {
    const result = await tx.query(
      `WITH by_hash AS (
         -- One file can only be of one material; if two rows ever come, the one in force wins.
         SELECT DISTINCT ON (e.station_id, e.event_id) e.station_id, e.event_id, v.material_key, v.is_active
           FROM bazis_saw_order_cutting_files v
           JOIN label_print_events e ON e.xbir_sha256 = v.sha256 AND e.event_type = 'label_printed'
          WHERE v.bazis_saw_order_id = $1
          ORDER BY e.station_id, e.event_id, v.is_active DESC, v.material_key
       ), by_folder AS (
         SELECT e.station_id, e.event_id
           FROM label_print_events e
          WHERE e.event_type = 'label_printed'
            AND e.order_folder IN (SELECT s.order_key FROM bazis_saw_order_sources s
                                    WHERE s.bazis_saw_order_id = $1 AND s.replaced_by_source_id IS NULL)
            AND NOT EXISTS (SELECT 1 FROM bazis_saw_order_cutting_files known WHERE known.sha256 = e.xbir_sha256)
       ), ids AS (
         SELECT station_id, event_id FROM by_hash UNION SELECT station_id, event_id FROM by_folder
       )
       SELECT e.event_id AS "eventId", st.code AS "stationCode", e.occurred_at AS "occurredAt", e.label_no AS "labelNo",
              e.reprint_no AS "reprintNo", e.part_guid AS "partGuid", e.order_folder AS "orderFolder", e.map_folder AS "mapFolder",
              h.material_key AS "materialKey", m.name AS "materialName",
              CASE WHEN h.event_id IS NULL THEN (CASE WHEN e.xbir_sha256 IS NULL THEN 'unconfirmed' ELSE 'other_version' END)
                   WHEN h.is_active THEN 'counted' ELSE 'other_cutting' END AS kind,
              e.payload->'part'->>'partName' AS "partName", e.payload->'part'->>'position' AS "position",
              e.payload->'part'->>'product' AS "product", e.payload->'part'->>'material' AS "material",
              e.payload->'part'->'length' AS "length", e.payload->'part'->'width' AS "width",
              e.payload->'part'->'thickness' AS "thickness", e.payload->'part'->'sheetNo' AS "sheetNo",
              e.payload->'part'->'mapNo' AS "mapNo"
         FROM ids
         JOIN label_print_events e USING (station_id, event_id)
         JOIN label_print_stations st USING (station_id)
         LEFT JOIN by_hash h USING (station_id, event_id)
         LEFT JOIN bazis_saw_order_materials m ON m.bazis_saw_order_id = $1 AND m.material_key = h.material_key
        ORDER BY e.occurred_at, e.event_id
        LIMIT $2`, [orderId, LABEL_PRINT_SAW_ORDER_PRINTS_MAX + 1]);
    return result.rows.map((row) => ({ ...row, occurredAt: new Date(row.occurredAt as string).toISOString() }));
  }
}
