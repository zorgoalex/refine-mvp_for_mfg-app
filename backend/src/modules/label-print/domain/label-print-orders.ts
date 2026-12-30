/**
 * The tab «Заказы» of «Печать бирок»: how far the labels of an order folder of the saw centre are printed. Everything
 * is worked out when it is read, from the prints and the latest snapshot of the folder (`xbir_read`).
 */
export const LABEL_PRINT_ORDER_STATES = ['not_printed', 'no_xbir', 'done', 'active', 'incomplete', 'short', 'idle'] as const;
export type LabelPrintOrderState = (typeof LABEL_PRINT_ORDER_STATES)[number];

/**
 * - `current`: the latest snapshot has the sheet of the map;
 * - `finished_removed`: the sheet is gone, but every label of it had been printed before that and nothing since;
 * - `no_file`: printed, and the utility looked into the folder and found no sheet;
 * - `no_summary`: printed, and no snapshot has told about the sheet yet, or about the one it was replaced with;
 * - `two_folders`: printed in a folder whose name two folders of the machine once had: whose labels these are is not known.
 */
export type LabelPrintMapKind = 'current' | 'finished_removed' | 'no_file' | 'no_summary' | 'two_folders';

const ACTIVE_WITHIN_MS = 24 * 3_600_000;
/** An order that stopped at this share of its labels or above is short of a few, below it stands still. */
const SHORT_FROM_PERCENT = 85;

/** One map of a folder as the queries give it. */
export interface MapFacts {
  mapFolder: string;
  /** The latest snapshot names the map, with its sheet or without. */
  inSnapshot: boolean;
  /** Labels of the sheet in the latest snapshot and how many of them are printed; null — no sheet there. */
  sheet: { labels: number; printed: number } | null;
  /** Some print after the latest snapshot came from another file: what that file has is not known. */
  sheetReplaced: boolean;
  /**
   * The last sheet the map had in an earlier snapshot, the labels of it printed, and the first snapshot without it. Null
   * also when a print after that sheet came from another file.
   */
  removed: { labels: number; printed: number; goneAt: Date } | null;
  /** Different labels printed, whatever the sheet says. */
  labelsPrinted: number;
  prints: number;
  reprints: number;
  firstPrintAt: Date | null;
  lastPrintAt: Date | null;
  /** The last print that carried the hash of a sheet: there was a file at that moment. Read only for a map the latest snapshot names without a sheet. */
  lastHashedPrintAt: Date | null;
}

export interface FolderFacts {
  /** Time of the latest snapshot; null — the utility has sent none. */
  snapshotAt: Date | null;
  /**
   * Some snapshot, whichever, said that the machine had two folders of this name. It is never lifted: the prints do not
   * tell the folders apart, before that snapshot or after, so such an order is never finished by itself.
   */
  ambiguous: boolean;
  openedNotPrinted: number;
  maps: MapFacts[];
}

export interface MapProgress {
  mapFolder: string;
  kind: LabelPrintMapKind;
  /** Labels of the sheet; null — not known. */
  labels: number | null;
  printed: number;
}

export interface OrderProgress {
  state: LabelPrintOrderState;
  /** The machine has or once had two folders of this name: the printed maps are not known and the order is never `done`. */
  ambiguous: boolean;
  labels: number;
  printed: number;
  /** Null when some map has no known sheet: a share of a part of the order would mislead. */
  percent: number | null;
  /** Different labels printed, the maps that are not known included. */
  labelsPrinted: number;
  mapsTotal: number;
  mapsDone: number;
  mapsStarted: number;
  mapsNotStarted: number;
  mapsWithoutFile: number;
  mapsWithoutSummary: number;
  reprints: number;
  openedNotPrinted: number;
  firstPrintAt: Date | null;
  lastPrintAt: Date | null;
  maps: MapProgress[];
}

/** Null: the map is not shown — it has no sheet now and nothing of it was printed. */
export function mapKind(map: MapFacts, snapshotAt: Date | null): LabelPrintMapKind | null {
  // A print from another file since the snapshot: the sheet is old, and the map must not look finished by it.
  if (map.sheet) return map.sheetReplaced ? 'no_summary' : 'current';
  if (map.lastPrintAt === null) return null;
  if (map.removed && !map.sheetReplaced && map.removed.printed >= map.removed.labels && map.lastPrintAt < map.removed.goneAt) return 'finished_removed';
  if (snapshotAt !== null) {
    if (map.lastPrintAt <= snapshotAt) return 'no_file';
    // Nothing on the disk changed, so no newer snapshot comes: a print without a sheet after it proves nothing new.
    if (map.inSnapshot && (map.lastHashedPrintAt === null || map.lastHashedPrintAt <= snapshotAt)) return 'no_file';
  }
  return 'no_summary';
}

function mapProgress(map: MapFacts, { snapshotAt, ambiguous }: FolderFacts): MapProgress | null {
  const kind = ambiguous && map.lastPrintAt !== null ? 'two_folders' : mapKind(map, snapshotAt);
  if (kind === null) return null;
  const known = kind === 'current' ? map.sheet : kind === 'finished_removed' ? map.removed : null;
  return { mapFolder: map.mapFolder, kind, labels: known?.labels ?? null, printed: known?.printed ?? map.labelsPrinted };
}

const earliest = (dates: (Date | null)[]): Date | null =>
  dates.reduce<Date | null>((best, date) => (date !== null && (best === null || date < best) ? date : best), null);
const latest = (dates: (Date | null)[]): Date | null =>
  dates.reduce<Date | null>((best, date) => (date !== null && (best === null || date > best) ? date : best), null);

export function orderProgress(folder: FolderFacts, now: Date): OrderProgress {
  const maps = folder.maps.map((map) => mapProgress(map, folder)).filter((map): map is MapProgress => map !== null);
  const known = maps.filter((map): map is MapProgress & { labels: number } => map.labels !== null);
  const labels = known.reduce((sum, map) => sum + map.labels, 0);
  const printed = known.reduce((sum, map) => sum + map.printed, 0);
  const mapsWithoutFile = maps.filter((map) => map.kind === 'no_file').length;
  const mapsWithoutSummary = maps.filter((map) => map.kind === 'no_summary').length;
  const mixed = maps.some((map) => map.kind === 'two_folders');
  const partial = mixed || mapsWithoutFile + mapsWithoutSummary > 0;
  const lastPrintAt = latest(folder.maps.map((map) => map.lastPrintAt));

  let state: LabelPrintOrderState;
  if (lastPrintAt === null) state = 'not_printed';
  else if (folder.snapshotAt !== null && labels === 0 && mapsWithoutSummary === 0 && !mixed) state = 'no_xbir';
  else if (labels > 0 && printed === labels && !partial) state = 'done';
  else if (now.getTime() - lastPrintAt.getTime() < ACTIVE_WITHIN_MS) state = 'active';
  else if (partial || labels === 0) state = 'incomplete';
  else state = printed * 100 >= labels * SHORT_FROM_PERCENT ? 'short' : 'idle';

  return {
    state, ambiguous: folder.ambiguous, labels, printed,
    percent: partial || labels === 0 ? null : Math.floor((printed * 100) / labels),
    labelsPrinted: folder.maps.reduce((sum, map) => sum + map.labelsPrinted, 0),
    mapsTotal: maps.length,
    mapsDone: known.filter((map) => map.printed === map.labels).length,
    mapsStarted: known.filter((map) => map.printed > 0 && map.printed < map.labels).length,
    mapsNotStarted: known.filter((map) => map.printed === 0).length,
    mapsWithoutFile, mapsWithoutSummary,
    reprints: folder.maps.reduce((sum, map) => sum + map.reprints, 0),
    openedNotPrinted: folder.openedNotPrinted,
    firstPrintAt: earliest(folder.maps.map((map) => map.firstPrintAt)), lastPrintAt, maps,
  };
}

const DAY_MS = 86_400_000;
export const LABEL_PRINT_ORDERS_PERIOD_DAYS = 30;
export const LABEL_PRINT_ORDERS_PERIOD_MAX_DAYS = 31;

/**
 * The reader's days as an interval of moments [from, to): the condition stays usable by the index on the time. A bound
 * that is not given is worked out from the other one; null — the dates are wrong or the period is too long.
 */
export function ordersPeriod(input: { dateFrom?: string; dateTo?: string; tzOffset: number }, now: Date): { from: Date; to: Date } | null {
  const day = (value: string): number | null => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const at = Date.parse(`${value}T00:00:00Z`);
    return Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== value ? null : at;
  };
  const shift = input.tzOffset * 60_000;
  const today = Math.floor((now.getTime() + shift) / DAY_MS) * DAY_MS;
  const last = input.dateTo ? day(input.dateTo) : today;
  if (last === null) return null;
  const first = input.dateFrom ? day(input.dateFrom) : last - (LABEL_PRINT_ORDERS_PERIOD_DAYS - 1) * DAY_MS;
  if (first === null || first > last || (last - first) / DAY_MS + 1 > LABEL_PRINT_ORDERS_PERIOD_MAX_DAYS) return null;
  return { from: new Date(first - shift), to: new Date(last + DAY_MS - shift) };
}
