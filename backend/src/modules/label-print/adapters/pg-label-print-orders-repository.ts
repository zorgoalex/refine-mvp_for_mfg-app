import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../database/database.service';
import type { DatabaseClient } from '../../../database/database.types';
import type { FolderFacts, MapFacts } from '../domain/label-print-orders';

export type FolderFilter =
  | { from: Date; to: Date; stationId: number | null; q: string | null }
  | { stationId: number; orderFolder: string };

export interface OrderFolder extends FolderFacts {
  stationId: number;
  stationTitle: string;
  orderFolder: string;
}

/** A folder with the maps of its snapshot in force; `labels` null — the utility found no sheet in the map. */
interface FolderHead {
  stationId: number;
  stationTitle: string;
  orderFolder: string;
  snapshotAt: Date | null;
  ambiguous: boolean;
  sheets: { mapFolder: string; sha256: string | null; labels: number[] | null }[];
}

export interface PrintedLabel {
  mapFolder: string;
  labelNo: number;
  prints: number;
  firstPrintAt: Date;
  lastPrintAt: Date;
  partName: string | null;
  position: string | null;
  length: unknown;
  width: unknown;
  thickness: unknown;
}

export interface MapSheet { mapFolder: string; fileName: string | null; labelNos: number[] }
export interface BazisEstimate { mapFolder: string; labels: number; printed: number }

const escapeLike = (value: string): string => value.replace(/[\\%_]/g, (char) => `\\${char}`);
const date = (value: unknown): Date | null => (value === null || value === undefined ? null : new Date(value as string));

/** The events of labels, in the words of the partial indexes of migration 328. */
const LABEL_EVENTS = `e.event_type IN ('label_printed', 'label_opened_not_printed') AND e.order_folder IS NOT NULL`;

/** The latest snapshot of every folder of `f(station_id, order_folder)`: by the utility's time, never by the delivery. */
const SNAPSHOTS = `s AS MATERIALIZED (
  SELECT f.station_id, f.order_folder, r.occurred_at, r.event_id, r.maps, r.ambiguous
    FROM f JOIN LATERAL (
      SELECT x.occurred_at, x.event_id, x.maps, x.ambiguous FROM label_print_xbir_reads x
       WHERE x.station_id = f.station_id AND x.order_folder = f.order_folder
       ORDER BY x.occurred_at DESC, x.event_id DESC LIMIT 1) r ON true
)`;

/**
 * The last sheet of a map that is gone from the latest snapshot, and the first snapshot without it. Older snapshots
 * are opened only for the maps of `g(station_id, order_folder, map_folder)`. Nothing from before the machine had two
 * folders of the name: which of them the sheet was of is not known.
 */
const REMOVED_SHEETS = `h AS MATERIALIZED (
  SELECT g.station_id, g.order_folder, g.map_folder, had.sheet, had.occurred_at AS had_at, gone.occurred_at AS gone_at
    FROM g
    JOIN LATERAL (
      SELECT x.occurred_at, x.event_id, m.item->'xbir' AS sheet
        FROM label_print_xbir_reads x CROSS JOIN LATERAL jsonb_array_elements(x.maps) AS m(item)
       WHERE x.station_id = g.station_id AND x.order_folder = g.order_folder
         AND m.item->>'mapFolder' = g.map_folder AND jsonb_typeof(m.item->'xbir') = 'object'
       ORDER BY x.occurred_at DESC, x.event_id DESC LIMIT 1) had ON true
    JOIN LATERAL (
      SELECT x.occurred_at FROM label_print_xbir_reads x
       WHERE x.station_id = g.station_id AND x.order_folder = g.order_folder
         AND (x.occurred_at, x.event_id) > (had.occurred_at, had.event_id)
       ORDER BY x.occurred_at, x.event_id LIMIT 1) gone ON true
   WHERE NOT EXISTS (SELECT 1 FROM label_print_xbir_reads x
                      WHERE x.station_id = g.station_id AND x.order_folder = g.order_folder AND x.ambiguous
                        AND (x.occurred_at, x.event_id) > (had.occurred_at, had.event_id))
)`;

/** What the tab «Заказы» is counted from. Reads only the tables of this module and the contract view of the saw orders. */
@Injectable()
export class PgLabelPrintOrdersRepository {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  /** One snapshot of the database for the numbers of a folder and its list of labels. */
  snapshot<T>(handler: (tx: DatabaseClient) => Promise<T>): Promise<T> {
    return this.db.transaction(handler, { isolation: 'repeatable read' });
  }

  /**
   * Folders with a print (or a label opened and not printed) in the period, or one folder by its name. The period only
   * chooses the folders: the facts are counted over the whole history of each. The names are read from
   * `idx_label_print_events_label_time` and the prints from `idx_label_print_events_labels`, folder by folder; the label
   * numbers are compared with the sheets here — in SQL it took seconds.
   */
  async folders(filter: FolderFilter, tx?: DatabaseClient): Promise<OrderFolder[]> {
    if (!tx) return this.snapshot((own) => this.folders(filter, own));
    const heads = await this.folderHeads(filter, tx);
    if (heads.length === 0) return [];
    const stationIds = heads.map((head) => head.stationId);
    const orderFolders = heads.map((head) => head.orderFolder);
    const printed = await tx.query(
      `SELECT f.n::int AS "folder", m.*
         FROM unnest($1::bigint[], $2::text[]) WITH ORDINALITY AS f(station_id, order_folder, n)
        CROSS JOIN LATERAL (
          SELECT e.map_folder AS "mapFolder", array_agg(DISTINCT e.label_no) FILTER (WHERE e.event_type = 'label_printed') AS "labelNos",
                 (count(*) FILTER (WHERE e.event_type = 'label_printed'))::int AS "prints",
                 (count(*) FILTER (WHERE e.event_type = 'label_printed' AND e.reprint_no > 0))::int AS "reprints",
                 (count(*) FILTER (WHERE e.event_type = 'label_opened_not_printed'))::int AS "opened",
                 min(e.occurred_at) FILTER (WHERE e.event_type = 'label_printed') AS "firstPrintAt",
                 max(e.occurred_at) FILTER (WHERE e.event_type = 'label_printed') AS "lastPrintAt"
            FROM label_print_events e
           WHERE e.station_id = f.station_id AND e.order_folder = f.order_folder AND ${LABEL_EVENTS}
           GROUP BY e.map_folder) m`, [stationIds, orderFolders]);

    const folders = heads.map((head): OrderFolder & { byMap: Map<string, MapFacts> } => {
      const byMap = new Map<string, MapFacts>();
      for (const { mapFolder, labels } of head.sheets) byMap.set(mapFolder, { ...noPrints(mapFolder), inSnapshot: true, sheet: labels && { labels: labels.length, printed: 0 } });
      return { stationId: head.stationId, stationTitle: head.stationTitle, orderFolder: head.orderFolder, snapshotAt: head.snapshotAt, ambiguous: head.ambiguous, openedNotPrinted: 0, maps: [], byMap };
    });
    /** Printed maps the snapshot in force has no sheet of: only for them the earlier snapshots and the hashes are read. */
    const unknown: { folder: number; mapFolder: string; labelNos: Set<number> }[] = [];
    for (const row of printed.rows) {
      const index = Number(row.folder) - 1;
      const folder = folders[index]!;
      folder.openedNotPrinted += Number(row.opened);
      if (Number(row.prints) === 0) continue;
      const mapFolder = String(row.mapFolder);
      const labelNos = new Set(row.labelNos as number[]);
      const known = folder.byMap.get(mapFolder) ?? noPrints(mapFolder);
      const sheet = heads[index]!.sheets.find((item) => item.mapFolder === mapFolder)?.labels ?? null;
      folder.byMap.set(mapFolder, { ...known, sheet: sheet && { labels: sheet.length, printed: sheet.filter((no) => labelNos.has(no)).length },
        labelsPrinted: labelNos.size, prints: Number(row.prints), reprints: Number(row.reprints),
        firstPrintAt: date(row.firstPrintAt), lastPrintAt: date(row.lastPrintAt) });
      if (!sheet && folder.snapshotAt) unknown.push({ folder: index, mapFolder, labelNos });
    }
    // Prints from other files than the sheets in force: only those the snapshot could not know of are read.
    const later = await tx.query(
      `SELECT f.n::int AS "folder", p.*
         FROM unnest($1::bigint[], $2::text[], $3::timestamptz[]) WITH ORDINALITY AS f(station_id, order_folder, at, n)
        CROSS JOIN LATERAL (
          SELECT DISTINCT e.map_folder AS "mapFolder", e.xbir_sha256 AS "sha256" FROM label_print_events e
           WHERE e.station_id = f.station_id AND e.order_folder = f.order_folder AND ${LABEL_EVENTS} AND e.event_type = 'label_printed'
             AND e.xbir_sha256 IS NOT NULL AND e.occurred_at > f.at) p`, [stationIds, orderFolders, heads.map((head) => head.snapshotAt)]);
    for (const row of later.rows) {
      const index = Number(row.folder) - 1;
      const mapFolder = String(row.mapFolder);
      const sha256 = heads[index]!.sheets.find((item) => item.mapFolder === mapFolder)?.sha256 ?? null;
      if (sha256 === null || sha256.toLowerCase() === row.sha256) continue;
      const { byMap } = folders[index]!;
      byMap.set(mapFolder, { ...byMap.get(mapFolder)!, sheetReplaced: true });
    }
    // Printed while the machine had two folders of the name: whose labels these are will never be known.
    const doubtful = await tx.query(
      `SELECT DISTINCT f.n::int AS "folder", e.map_folder AS "mapFolder"
         FROM unnest($1::bigint[], $2::text[]) WITH ORDINALITY AS f(station_id, order_folder, n)
         JOIN label_print_xbir_reads a ON a.station_id = f.station_id AND a.order_folder = f.order_folder AND a.ambiguous
        CROSS JOIN LATERAL (
          SELECT min(x.occurred_at) AS until FROM label_print_xbir_reads x
           WHERE x.station_id = a.station_id AND x.order_folder = a.order_folder AND x.occurred_at > a.occurred_at) next
         JOIN label_print_events e ON e.station_id = a.station_id AND e.order_folder = a.order_folder AND e.event_type = 'label_printed'
                                  AND e.occurred_at >= a.occurred_at AND (next.until IS NULL OR e.occurred_at <= next.until)`,
      [stationIds, orderFolders]);
    for (const row of doubtful.rows) {
      const { byMap } = folders[Number(row.folder) - 1]!;
      const mapFolder = String(row.mapFolder);
      byMap.set(mapFolder, { ...byMap.get(mapFolder)!, sheetReplaced: true });
    }
    if (unknown.length > 0) {
      const rows = await tx.query(
        `WITH g AS MATERIALIZED (
           SELECT * FROM unnest($1::bigint[], $2::text[], $3::text[], $4::boolean[]) WITH ORDINALITY AS g(station_id, order_folder, map_folder, named, n)
         ), ${REMOVED_SHEETS}
         SELECT g.n::int AS "n", h.gone_at AS "goneAt", h.sheet->'labelNos' AS "labelNos",
                EXISTS (SELECT 1 FROM label_print_events e
                         WHERE e.station_id = g.station_id AND e.order_folder = g.order_folder AND e.map_folder = g.map_folder
                           AND ${LABEL_EVENTS} AND e.event_type = 'label_printed' AND e.xbir_sha256 IS NOT NULL
                           AND e.occurred_at > h.had_at AND e.xbir_sha256 <> lower(h.sheet->>'sha256')) AS "replaced",
                CASE WHEN g.named THEN (
                  SELECT max(e.occurred_at) FROM label_print_events e
                   WHERE e.station_id = g.station_id AND e.order_folder = g.order_folder AND e.map_folder = g.map_folder
                     AND ${LABEL_EVENTS} AND e.event_type = 'label_printed' AND e.xbir_sha256 IS NOT NULL) END AS "lastHashedPrintAt"
           FROM g LEFT JOIN h USING (station_id, order_folder, map_folder)`,
        [unknown.map((item) => stationIds[item.folder]), unknown.map((item) => orderFolders[item.folder]), unknown.map((item) => item.mapFolder),
          unknown.map((item) => folders[item.folder]!.byMap.get(item.mapFolder)!.inSnapshot)]);
      for (const row of rows.rows) {
        const { folder, mapFolder, labelNos } = unknown[Number(row.n) - 1]!;
        const { byMap } = folders[folder]!;
        const last = row.labelNos as number[] | null;
        byMap.set(mapFolder, { ...byMap.get(mapFolder)!, lastHashedPrintAt: date(row.lastHashedPrintAt),
          removed: last === null || row.replaced === true ? null
            : { labels: last.length, printed: last.filter((no) => labelNos.has(no)).length, goneAt: date(row.goneAt)! } });
      }
    }
    return folders.map(({ byMap, ...folder }) => ({ ...folder, maps: [...byMap.values()].sort((a, b) => (a.mapFolder < b.mapFolder ? -1 : 1)) }));
  }

  /** The folders themselves, each with its snapshot in force: the maps it names and the label numbers of their sheets. */
  private async folderHeads(filter: FolderFilter, tx: DatabaseClient): Promise<FolderHead[]> {
    const params: unknown[] = [];
    let source: string;
    if ('orderFolder' in filter) {
      source = `f AS MATERIALIZED (
         SELECT f.* FROM (SELECT $${params.push(filter.stationId)}::bigint AS station_id, $${params.push(filter.orderFolder)}::text AS order_folder) f
          WHERE EXISTS (SELECT 1 FROM label_print_events e
                         WHERE e.station_id = f.station_id AND e.order_folder = f.order_folder AND ${LABEL_EVENTS})
       )`;
    } else {
      const conditions = [LABEL_EVENTS, `e.occurred_at >= $${params.push(filter.from)}`, `e.occurred_at < $${params.push(filter.to)}`];
      if (filter.stationId !== null) conditions.push(`e.station_id = $${params.push(filter.stationId)}`);
      if (filter.q) conditions.push(`e.order_folder ILIKE $${params.push(`%${escapeLike(filter.q)}%`)} ESCAPE '\\'`);
      source = `f AS MATERIALIZED (
         SELECT DISTINCT e.station_id, e.order_folder FROM label_print_events e WHERE ${conditions.join(' AND ')}
       )`;
    }
    const result = await tx.query(
      `WITH ${source}, ${SNAPSHOTS}
       SELECT f.station_id AS "stationId", st.title AS "stationTitle", f.order_folder AS "orderFolder",
              s.occurred_at AS "snapshotAt", s.maps AS "maps", COALESCE(s.ambiguous, false) AS "ambiguous"
         FROM f JOIN label_print_stations st USING (station_id) LEFT JOIN s USING (station_id, order_folder)
        ORDER BY f.station_id, f.order_folder`, params);
    return result.rows.map((row) => ({
      stationId: Number(row.stationId), stationTitle: String(row.stationTitle), orderFolder: String(row.orderFolder), snapshotAt: date(row.snapshotAt), ambiguous: row.ambiguous === true,
      sheets: ((row.maps ?? []) as { mapFolder: string; xbir: { sha256: string; labelNos: number[] } | null }[])
        .map((map) => ({ mapFolder: map.mapFolder, sha256: map.xbir?.sha256 ?? null, labels: map.xbir?.labelNos ?? null })),
    }));
  }

  /** Every label printed in the folder once, with its last part data. */
  async printedLabels(stationId: number, orderFolder: string, tx: DatabaseClient): Promise<PrintedLabel[]> {
    const result = await tx.query(
      `SELECT DISTINCT ON (e.map_folder, e.label_no) e.map_folder AS "mapFolder", e.label_no AS "labelNo",
              (count(*) OVER w)::int AS "prints", min(e.occurred_at) OVER w AS "firstPrintAt", e.occurred_at AS "lastPrintAt",
              e.payload->'part'->>'partName' AS "partName", e.payload->'part'->>'position' AS "position",
              e.payload->'part'->'length' AS "length", e.payload->'part'->'width' AS "width", e.payload->'part'->'thickness' AS "thickness"
         FROM label_print_events e
        WHERE e.station_id = $1 AND e.order_folder = $2 AND e.event_type = 'label_printed'
       WINDOW w AS (PARTITION BY e.map_folder, e.label_no)
        ORDER BY e.map_folder, e.label_no, e.occurred_at DESC, e.event_id`, [stationId, orderFolder]);
    return result.rows.map((row) => ({ ...row, labelNo: Number(row.labelNo), firstPrintAt: date(row.firstPrintAt)!, lastPrintAt: date(row.lastPrintAt)! }) as PrintedLabel);
  }

  /** The sheets of the folder: of the latest snapshot, and for a map without one — the last sheet it had. */
  async sheets(stationId: number, orderFolder: string, tx: DatabaseClient): Promise<MapSheet[]> {
    const result = await tx.query(
      `WITH f AS (SELECT $1::bigint AS station_id, $2::text AS order_folder), ${SNAPSHOTS}, sm AS (
         SELECT m.item->>'mapFolder' AS map_folder, m.item->'xbir' AS sheet
           FROM s CROSS JOIN LATERAL jsonb_array_elements(s.maps) AS m(item) WHERE jsonb_typeof(m.item->'xbir') = 'object'
       ), g AS (
         SELECT DISTINCT e.station_id, e.order_folder, e.map_folder FROM label_print_events e
          WHERE e.station_id = $1 AND e.order_folder = $2 AND e.event_type = 'label_printed'
            AND NOT EXISTS (SELECT 1 FROM sm WHERE sm.map_folder = e.map_folder)
       ), ${REMOVED_SHEETS}
       SELECT map_folder AS "mapFolder", sheet FROM sm UNION ALL SELECT map_folder, sheet FROM h`, [stationId, orderFolder]);
    return result.rows.map((row) => {
      const sheet = row.sheet as { fileName: string | null; labelNos: number[] };
      return { mapFolder: String(row.mapFolder), fileName: sheet.fileName, labelNos: sheet.labelNos };
    });
  }

  /**
   * «≈ X из N деталей по данным Базиса» for maps no snapshot has told about. Only when every print of the map carries
   * one and the same hash and every row of the saw orders with it gives one and the same full set of part labels
   * (complete by the rule of `marks()`). Offcut labels are in neither number.
   */
  async bazisEstimates(stationId: number, orderFolder: string, mapFolders: string[], tx: DatabaseClient): Promise<BazisEstimate[]> {
    if (mapFolders.length === 0) return [];
    const result = await tx.query(
      `WITH ev AS (
         SELECT e.map_folder, e.label_no, e.xbir_sha256 FROM label_print_events e
          WHERE e.station_id = $1 AND e.order_folder = $2 AND e.event_type = 'label_printed' AND e.map_folder = ANY($3::text[])
       ), one AS (
         SELECT map_folder, min(xbir_sha256) AS sha FROM ev GROUP BY map_folder
         HAVING bool_and(xbir_sha256 IS NOT NULL) AND count(DISTINCT xbir_sha256) = 1
       ), matched AS (
         SELECT one.map_folder, (SELECT array_agg(DISTINCT n ORDER BY n) FROM unnest(v.part_labels) AS n) AS labels,
                COALESCE(v.piece_count > 0 AND cardinality(v.part_labels) >= v.piece_count, false) AS complete
           FROM one JOIN bazis_saw_order_cutting_files v ON v.sha256 = one.sha
       ), known AS (
         SELECT map_folder, min(labels) AS labels FROM matched GROUP BY map_folder HAVING bool_and(complete) AND count(DISTINCT labels) = 1
       )
       SELECT k.map_folder AS "mapFolder", cardinality(k.labels) AS "labels",
              (SELECT count(DISTINCT ev.label_no) FROM ev WHERE ev.map_folder = k.map_folder AND ev.label_no = ANY(k.labels))::int AS "printed"
         FROM known k`, [stationId, orderFolder, mapFolders]);
    return result.rows.map((row) => ({ mapFolder: String(row.mapFolder), labels: Number(row.labels), printed: Number(row.printed) }));
  }
}

const noPrints = (mapFolder: string): MapFacts => ({
  mapFolder, inSnapshot: false, sheet: null, sheetReplaced: false, removed: null, labelsPrinted: 0, prints: 0, reprints: 0,
  firstPrintAt: null, lastPrintAt: null, lastHashedPrintAt: null,
});
