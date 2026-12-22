import dayjs from 'dayjs';
import type { SawOrderPrint, SawOrderPrintKind, SawOrderPrintMark, SawOrderPrints } from '../../api/labelPrintApi';

/** Why a print that belongs to the order is not counted as a sawn piece. */
export const SAW_PRINT_KIND_LABELS: Record<Exclude<SawOrderPrintKind, 'counted'>, string> = {
  other_cutting: 'другой раскрой',
  other_version: 'другая версия файла .xbir',
  unconfirmed: 'не подтверждено',
};

export const SAW_PRINT_KIND_HINTS: Record<Exclude<SawOrderPrintKind, 'counted'>, string> = {
  other_cutting: 'Бирка напечатана из раскроя, который в заказе не действует',
  other_version: 'Бирка напечатана из папки этого заказа, но файл раскроя на станке отличается от файлов заказа',
  unconfirmed: 'Утилита не передала отпечаток файла раскроя: принадлежность бирки заказу проверить нельзя',
};

/** «12 из 40»; an order without pieces has nothing to saw. */
export function sawnText(mark: Pick<SawOrderPrintMark, 'printedCount' | 'pieceCount'> | undefined): string {
  if (!mark) return '';
  if (!mark.pieceCount) return mark.printedCount ? String(mark.printedCount) : '—';
  return `${mark.printedCount} из ${mark.pieceCount}`;
}

export type SawnState = 'none' | 'part' | 'all';

export function sawnState(mark: Pick<SawOrderPrintMark, 'printedCount' | 'pieceCount'> | undefined): SawnState {
  if (!mark || !mark.printedCount) return 'none';
  return mark.pieceCount > 0 && mark.printedCount >= mark.pieceCount ? 'all' : 'part';
}

/**
 * May the prints be laid over the parts of the card?
 * - `ready` — the prints, the card and the document are of one order at one version, and every print is there;
 * - `loading` — no answer yet; `error` — the request failed;
 * - `stale` — the versions differ (a new cutting sheet arrived between the requests): labels of one version must
 *   not mark parts of another;
 * - `partial` — the order has more prints than an answer carries: a part could look not sawn only because its
 *   print was cut off.
 * Anything but `ready` is shown as unknown, never as «0 из N».
 */
export type SawnReadiness = 'ready' | 'loading' | 'error' | 'stale' | 'partial';

export function sawnReadiness(input: {
  orderId: number; cardVersion: number | null | undefined; documentVersion: number | null | undefined;
  prints: Pick<SawOrderPrints, 'orderId' | 'orderVersion' | 'truncated'> | null; loading: boolean; error: string | null;
}): SawnReadiness {
  const { prints } = input;
  if (input.error) return 'error';
  if (!prints || prints.orderId !== input.orderId) return 'loading';
  if (typeof input.cardVersion !== 'number' || typeof input.documentVersion !== 'number') return input.loading ? 'loading' : 'stale';
  if (prints.orderVersion !== input.cardVersion || input.documentVersion !== input.cardVersion) return input.loading ? 'loading' : 'stale';
  return prints.truncated ? 'partial' : 'ready';
}

export const SAWN_UNKNOWN_HINTS: Record<Exclude<SawnReadiness, 'ready'>, string> = {
  loading: 'Отметки распила загружаются',
  error: 'Отметки распила не загружены. Нажмите «Обновить»',
  stale: 'Заказ изменился, пока читались отметки распила. Нажмите «Обновить»',
  partial: 'У заказа слишком много бирок, чтобы разложить их по деталям; итог — на вкладке «Распил»',
};

/** A piece of the order: the material of its cutting and the number of its label. */
export const pieceKey = (materialKey: string, labelNo: number): string => `${materialKey}\u0000${labelNo}`;

/**
 * Label numbers of the parts of every material, from the document of the order. The labels of a cutting file are
 * numbered in one row for parts and offcuts: a printed label outside these numbers is an offcut, not a sawn piece.
 */
export type PartLabels = Map<string, Set<number> | null>;

export interface LabelledPart { materialKey: string | null; quantity: number | null; placements: { label: number | null }[] }

/** Label numbers of one part, and whether every piece of it has one (a document may carry no placements at all). */
export function partPieceLabels(part: Pick<LabelledPart, 'quantity' | 'placements'>): { labels: Set<number>; complete: boolean } {
  const labels = new Set<number>();
  for (const placement of part.placements) if (placement.label !== null) labels.add(placement.label);
  return { labels, complete: labels.size > 0 && labels.size >= (part.quantity ?? 1) };
}

/**
 * The value of a material is null when the numbers of its parts are not all known (a part without placements, or
 * with fewer labels than pieces): a printed label outside an incomplete set may well be a part, not an offcut.
 */
export function partLabelsOf(parts: LabelledPart[]): PartLabels {
  const labels: PartLabels = new Map();
  for (const part of parts) {
    if (part.materialKey === null) continue;
    const own = partPieceLabels(part);
    const known = labels.get(part.materialKey);
    if (known === null) continue;
    if (!own.complete) { labels.set(part.materialKey, null); continue; }
    if (known === undefined) labels.set(part.materialKey, own.labels);
    else for (const label of own.labels) known.add(label);
  }
  return labels;
}

/**
 * A counted print whose label is not a label of a part: an offcut. Without the document, or for a material whose
 * numbers are not all known, nothing is called an offcut.
 */
export function isOffcut(print: Pick<SawOrderPrint, 'kind' | 'materialKey' | 'labelNo'>, partLabels: PartLabels | null): boolean {
  if (!partLabels || print.kind !== 'counted' || print.materialKey === null || print.labelNo === null) return false;
  const known = partLabels.get(print.materialKey);
  return known ? !known.has(print.labelNo) : false;
}

export interface CardSawn {
  printedCount: number;
  pieceCount: number;
  /**
   * True: `printedCount` is the number of sawn parts. False: it is the number of labels printed (the number of
   * pieces at most) — offcut labels could not be told apart, so the true number may be lower.
   */
  exact: boolean;
}

/**
 * What a card shows as «распилено». Exact only with the part labels of the same version of the order, every print
 * in the answer, and complete numbers for every material that has a counted print; otherwise the number counted on
 * the server over all prints, marked as approximate.
 */
export function cardSawn(data: Pick<SawOrderPrints, 'pieceCount' | 'printedCount' | 'truncated' | 'prints'>, partLabels: PartLabels | null): CardSawn {
  const approximate: CardSawn = { pieceCount: data.pieceCount, printedCount: data.printedCount, exact: false };
  if (!partLabels || data.truncated) return approximate;
  for (const print of data.prints) {
    if (print.kind === 'counted' && print.materialKey !== null && !partLabels.get(print.materialKey)) return approximate;
  }
  return { pieceCount: data.pieceCount, printedCount: sawnPieces(data.prints, partLabels).size, exact: true };
}

/** «12 из 40», or «≈ 12 из 40» when offcut labels could not be left out. */
export function cardSawnText(sawn: CardSawn): string {
  return `${sawn.exact ? '' : '≈ '}${sawnText(sawn)}`;
}

/** The time the label of every sawn piece was printed first. */
export function sawnPieces(prints: SawOrderPrint[], partLabels: PartLabels | null = null): Map<string, string> {
  const pieces = new Map<string, string>();
  for (const print of prints) {
    if (print.kind !== 'counted' || print.materialKey === null || print.labelNo === null || isOffcut(print, partLabels)) continue;
    const key = pieceKey(print.materialKey, print.labelNo);
    const known = pieces.get(key);
    if (known === undefined || print.occurredAt < known) pieces.set(key, print.occurredAt);
  }
  return pieces;
}

export interface SawPrintRow extends SawOrderPrint {
  /** The label of this piece had been printed before (or the utility itself says it is a reprint). */
  repeat: boolean;
  /** A label of an offcut of the sheet, not of a part. */
  offcut: boolean;
}

export interface SawPrintDay {
  /** Day of the reader, `YYYY-MM-DD`. */
  day: string;
  rows: SawPrintRow[];
  /** Pieces sawn on this day: counted prints that are not repeats. */
  pieces: number;
  repeats: number;
  /** Labels of offcuts printed on this day. */
  offcuts: number;
  /** Prints that belong to the order but are not counted. */
  uncounted: number;
  firstAt: string;
  lastAt: string;
}

/** Prints by the reader's day, oldest day first, every row in the order of its time. */
export function printsByDay(prints: SawOrderPrint[], partLabels: PartLabels | null = null): SawPrintDay[] {
  const ordered = [...prints].sort((a, b) => (a.occurredAt < b.occurredAt ? -1 : a.occurredAt > b.occurredAt ? 1 : a.eventId.localeCompare(b.eventId)));
  const seen = new Set<string>();
  const days = new Map<string, SawPrintDay>();
  for (const print of ordered) {
    let repeat = (print.reprintNo ?? 0) > 0;
    const offcut = isOffcut(print, partLabels);
    if (print.kind === 'counted' && print.materialKey !== null && print.labelNo !== null) {
      const key = pieceKey(print.materialKey, print.labelNo);
      if (seen.has(key)) repeat = true;
      // A reprint whose first print never reached ERP still makes the piece sawn — once.
      else { seen.add(key); repeat = false; }
    }
    const day = dayjs(print.occurredAt).format('YYYY-MM-DD');
    let bucket = days.get(day);
    if (!bucket) { bucket = { day, rows: [], pieces: 0, repeats: 0, offcuts: 0, uncounted: 0, firstAt: print.occurredAt, lastAt: print.occurredAt }; days.set(day, bucket); }
    bucket.rows.push({ ...print, repeat, offcut });
    bucket.lastAt = print.occurredAt;
    if (print.kind !== 'counted') bucket.uncounted += 1;
    else if (repeat) bucket.repeats += 1;
    else if (offcut) bucket.offcuts += 1;
    else bucket.pieces += 1;
  }
  return [...days.values()];
}

/**
 * The first fact of a day's header. «распилено кусков» is said only of a confirmed count: every print is in the
 * answer and offcut labels are told apart. Otherwise the day counts labels («бирок»), and with prints cut off — only
 * of the part of the journal that is shown.
 */
export function dayPiecesText(day: Pick<SawPrintDay, 'pieces'>, sawn: Pick<CardSawn, 'exact'>, truncated: boolean): string {
  if (sawn.exact && !truncated) return `распилено кусков: ${day.pieces}`;
  return truncated ? `бирок (в показанной части журнала): ${day.pieces}` : `бирок (с остатками): ${day.pieces}`;
}

const numberText = (value: unknown): string | null => (typeof value === 'number' && Number.isFinite(value) ? String(value) : null);

/** «716 × 560 × 16» of the part on the label, with only the dimensions the utility sent. */
export function printSize(print: Pick<SawOrderPrint, 'length' | 'width' | 'thickness'>): string {
  return [numberText(print.length), numberText(print.width), numberText(print.thickness)].filter((part): part is string => part !== null).join(' × ');
}

/** «лист 2, карта 1» of the label. */
export function printSheet(print: Pick<SawOrderPrint, 'sheetNo' | 'mapNo'>): string {
  return [numberText(print.sheetNo) ? `лист ${numberText(print.sheetNo)}` : null, numberText(print.mapNo) ? `карта ${numberText(print.mapNo)}` : null]
    .filter(Boolean).join(', ');
}

/** How many of the given label numbers of a material are sawn, and when the last of them was. */
export function sawnOfLabels(pieces: Map<string, string>, materialKey: string | null, labels: Iterable<number | null>): { sawn: number; lastAt: string | null } {
  let sawn = 0;
  let lastAt: string | null = null;
  if (materialKey === null) return { sawn, lastAt };
  for (const label of new Set(labels)) {
    if (label === null) continue;
    const at = pieces.get(pieceKey(materialKey, label));
    if (at === undefined) continue;
    sawn += 1;
    if (lastAt === null || at > lastAt) lastAt = at;
  }
  return { sawn, lastAt };
}

/** The status a position takes when the label of every piece of it was printed on the saw centre. */
export const SAWN_STATUS_TEXT = 'Распилено';

/** Pieces of one position and how many of them are sawn. */
export interface PiecesSawn { pieces: number; sawn: number; lastAt: string | null }

/** Null when the document does not give every piece of the part a label number: which labels are its pieces is not known. */
export function partSawn(part: LabelledPart, pieces: Map<string, string>): PiecesSawn | null {
  const own = partPieceLabels(part);
  if (!own.complete) return null;
  const { sawn, lastAt } = sawnOfLabels(pieces, part.materialKey, own.labels);
  return { pieces: own.labels.size, sawn, lastAt };
}

/** «Распилено»: every piece of the position has its label printed. */
export const isSawn = (value: PiecesSawn | null | undefined): boolean => Boolean(value && value.pieces > 0 && value.sawn >= value.pieces);

/** One saw order of a «Базис-раскрой» set: the parts that count and the pieces sawn (`sawnPieces`). */
export interface SawOrderPieces {
  parts: (LabelledPart & { position: string | null; thickness: number | null })[];
  pieces: Map<string, string>;
  /** Every part of the document, of the cuttings not in force too: a position one of them is never sawn by labels. */
  known?: { position: string | null; thickness: number | null }[];
}

/**
 * The positions of a «Базис-раскрой» set against the saw orders of its folders («БР-137-МДФ», «БР-137-ХДФ»). The set
 * goes to Bazis with its QR code as the position of each part, so a part of a saw order is the position of the set
 * whose QR code is the part's position, of the same thickness. A set exported twice has the part in two folders:
 * the folder where more of it is sawn wins (the set is sawn once, from one of them). A position with no such part,
 * or whose part has no label numbers, is left out — its status is not known.
 */
export function cutSetDetailsSawn(
  details: { id: number; key: string; thickness: number | null; quantity?: number | null }[],
  orders: SawOrderPieces[],
  labels: SetPrintedLabel[] = [],
): Map<number, PiecesSawn> {
  const byPosition = new Map<string, { part: SawOrderPieces['parts'][number]; pieces: Map<string, string> }[]>();
  for (const order of orders) {
    for (const part of order.parts) {
      const position = part.position?.trim();
      if (!position) continue;
      const list = byPosition.get(position) ?? [];
      list.push({ part, pieces: order.pieces });
      byPosition.set(position, list);
    }
  }
  const sameThickness = (a: number | null, b: number | null) => a === null || b === null || Math.abs(a - b) < 0.01;
  const result = new Map<number, PiecesSawn>();
  for (const detail of details) {
    const key = detail.key.trim();
    if (!key) continue;
    let best: PiecesSawn | null = null;
    for (const candidate of byPosition.get(key) ?? []) {
      if (!sameThickness(candidate.part.thickness, detail.thickness)) continue;
      const sawn = partSawn(candidate.part, candidate.pieces);
      if (sawn === null) continue;
      const share = (value: PiecesSawn) => (value.pieces ? value.sawn / value.pieces : 0);
      if (best === null || share(sawn) > share(best) || (share(sawn) === share(best) && sawn.sawn > best.sawn)) best = sawn;
    }
    if (best !== null) result.set(detail.id, best);
  }
  // A position no saw order tells about: the labels printed for it in the folders of the set that have no saw order.
  // A label goes to the only position of the set of its QR code and thickness, and counts only when no part of a saw
  // order is that position (whether its progress is known or not); a label that fits two positions counts for neither,
  // and so does a label (folder, map, number) whose prints name different positions.
  const ofOrders = (detail: { key: string; thickness: number | null }) => orders.some((order) =>
    [...order.parts, ...(order.known ?? [])].some((part) => part.position?.trim() === detail.key.trim() && sameThickness(part.thickness, detail.thickness)));
  const all = new Map<string, { id: number; thickness: number | null; pieces: number | null }[]>();
  for (const detail of details) {
    const key = detail.key.trim();
    if (!key) continue;
    const pieces = typeof detail.quantity === 'number' && Number.isInteger(detail.quantity) && detail.quantity > 0 && !result.has(detail.id)
      && !ofOrders(detail) ? detail.quantity : null;
    const list = all.get(key) ?? [];
    list.push({ id: detail.id, thickness: detail.thickness, pieces });
    all.set(key, list);
  }
  const byLabel = new Map<string, { position: string; thickness: number | null; at: string; conflict: boolean }>();
  for (const label of labels) {
    const position = label.position?.trim();
    if (!position || label.labelNo === null) continue;
    const id = `${label.orderFolder ?? ''}\u0000${label.mapFolder ?? ''}\u0000${label.labelNo}`;
    const known = byLabel.get(id);
    if (!known) { byLabel.set(id, { position, thickness: label.thickness, at: label.occurredAt, conflict: false }); continue; }
    if (known.position !== position || !sameThickness(known.thickness, label.thickness)) known.conflict = true;
    if (label.occurredAt > known.at) known.at = label.occurredAt;
    if (known.thickness === null) known.thickness = label.thickness;
  }
  const printed = new Map<number, Map<string, string>>();
  for (const [id, label] of byLabel) {
    if (label.conflict) continue;
    const candidates = (all.get(label.position) ?? []).filter((detail) => sameThickness(label.thickness, detail.thickness));
    if (candidates.length !== 1 || candidates[0].pieces === null) continue;
    const own = printed.get(candidates[0].id) ?? new Map<string, string>();
    own.set(id, label.at);
    printed.set(candidates[0].id, own);
  }
  for (const list of all.values()) {
    for (const detail of list) {
      const own = printed.get(detail.id);
      if (!own?.size || detail.pieces === null) continue;
      let lastAt: string | null = null;
      for (const at of own.values()) if (lastAt === null || at > lastAt) lastAt = at;
      result.set(detail.id, { pieces: detail.pieces, sawn: Math.min(own.size, detail.pieces), lastAt });
    }
  }
  return result;
}

/**
 * A label printed in a folder of a «Базис-раскрой» set («БР-146-ХДФ» of «БР-146») that has no saw order (the server
 * picks them). A position of the set no saw order tells about is sawn when as many different labels (folder, map,
 * label number) of its QR code and thickness were printed as the position has pieces; a reprint is the same label.
 */
export interface SetPrintedLabel {
  orderFolder: string | null;
  mapFolder: string | null;
  labelNo: number | null;
  position: string | null;
  thickness: number | null;
  occurredAt: string;
}

/** «Распилено» of a whole set: pieces of its positions and how many of them are sawn. */
export interface SetSawnSummary { pieces: number; sawn: number; lastAt: string | null }

/**
 * Sums the positions of a set: every position counts its quantity in the set; a sawn one counts all of it, a part
 * sawn counts the sawn pieces (no more than its quantity), a position with no sawn label counts none.
 */
export function cutSetSawnSummary(
  details: { id: number; quantity?: number | null }[],
  byDetail: Map<number, PiecesSawn>,
): SetSawnSummary {
  let pieces = 0;
  let sawn = 0;
  let lastAt: string | null = null;
  for (const detail of details) {
    const quantity = typeof detail.quantity === 'number' && Number.isInteger(detail.quantity) && detail.quantity > 0 ? detail.quantity : 0;
    if (!quantity) continue;
    pieces += quantity;
    const value = byDetail.get(detail.id);
    if (!value) continue;
    sawn += isSawn(value) ? quantity : Math.min(Math.max(value.sawn, 0), quantity);
    if (value.lastAt && (lastAt === null || value.lastAt > lastAt)) lastAt = value.lastAt;
  }
  return { pieces, sawn, lastAt };
}
