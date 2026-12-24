import dayjs from 'dayjs';
import type {
  MdfBoardManualMove,
  OrderStatusBoardCard,
  OrderStatusBoardSortBy,
  OrderStatusBoardSortOrder,
} from '../../api/types/orderStatusBoardApi.types';
import type {
  CncTelegramBathCard,
  CncHistoricalReadinessSource,
  CncTelegramBazisCutSetCard,
  CncTelegramPacket,
  CncTelegramTodayColumn,
} from '../../api/types/cncTelegramApi.types';
import {
  indexCncOrderComposition,
  cncOrderDetailSourceKeys,
  CNC_COLUMN_KEYS,
  CNC_COLUMNS,
  DEFAULT_MDF_ORDER_CARD_SORT,
  splitCncSearchedOrderItems,
  isCncBathColumnKey,
  isCncOrderColumnKey,
  isCncTerminalColumnKey,
  nonNegativeInteger,
  positiveIntegerOrNull,
  type CncOrderMissingDetail,
  type CncSearchedOrderItem,
  type CncTelegramTodayDisplayColumnKey,
} from './model';
import {
  cncMaterialNameIsMdf,
  cncPacketCountsForMdfReadiness,
  cncPacketHasOtherMaterialMarker,
  cncMaterialNameIsOther,
} from './cncDetailedMachine';

export const CNC_ORDER_DETAILS_SEPARATOR = '\u00A0\u00A0-\u00A0\u00A0';
export type CncManualCardKind = 'packet' | 'bazisCutSet' | 'bath' | 'order';
export type CncRelationTarget =
  | { kind: 'packet'; id: string }
  | { kind: 'bazisCutSet'; id: number }
  | { kind: 'bath'; id: string }
  | { kind: 'order'; id: number };
export type CncDetailedDetailTarget = { bathId: string; detailId: number };
export type CncRelationCardState =
  | 'normal'
  | 'active'
  | 'related'
  | 'order-mentioned'
  | 'dimmed';

export type CncOrderDisplayColumnKey = Extract<
  CncTelegramTodayDisplayColumnKey,
  'orders' | 'orders_ready' | 'orders_issued'
>;

export const CNC_ORDER_DISPLAY_COLUMN_KEYS: CncOrderDisplayColumnKey[] = [
  'orders',
  'orders_ready',
  'orders_issued',
];

export type CncBoardManualMoveState = Partial<Record<string, CncTelegramTodayDisplayColumnKey>>;

export interface CncOrderReadiness {
  totalDetails: number;
  cutDetails: number;
  rolledDetails: number;
  remainingDetails: number;
  // Source facts retain position identity until matched to the order composition.
  positionQuantities?: ReadonlyMap<string, CncPositionQuantities>;
  // Capped per-position credit is separate from fact totals, which may exceed demand.
  creditedQuantities?: CncPositionQuantities;
  /** Hybrid MDF board: the order composition and the engine's positions disagree (two reads) — no progress, never
   * auto-placed as ready, until the next read. */
  unknown?: boolean;
  // Facts beyond the order (a piece in several files/baths after a re-cut, a repeated file, unmatched rows): shown
  // apart from the counters, which never exceed the order.
  excessQuantities?: CncPositionQuantities;
  // The order reaches the board only through non-MDF work (a cream machine file, non-MDF Базис rows): no MDF counters.
  withoutMdfWork?: boolean;
}

interface CncPositionQuantities {
  cut: number;
  rolled: number;
}

export interface CncOrderBoardCard {
  card: OrderStatusBoardCard;
  readiness: CncOrderReadiness;
  missingDetails: CncOrderMissingDetail[];
}

export interface CncTelegramTodayDisplayColumn {
  key: CncTelegramTodayDisplayColumnKey;
  title: string;
  total: number;
  packets: CncTelegramPacket[];
  baths: CncTelegramBathCard[];
  bazisCutSets?: CncTelegramBazisCutSetCard[];
  orderCards?: CncOrderBoardCard[];
}

export function createCncPlaceholderColumn(
  key: CncTelegramTodayColumn['key'],
  title: string,
): CncTelegramTodayColumn {
  return {
    key,
    title,
    total: 0,
    packets: [],
    baths: [],
    bazisCutSets: [],
  };
}

export function formatCncBathCardCutNumber(bath: Pick<CncTelegramBathCard, 'cutJobId' | 'displayCutNumber'>): string {
  const displayCutNumber = bath.displayCutNumber?.trim();
  if (displayCutNumber) return displayCutNumber;
  return `В-${bath.cutJobId}`;
}

export function formatStatusBoardOrderNumber(
  card: Pick<OrderStatusBoardCard, 'orderId'> & Partial<Pick<OrderStatusBoardCard, 'orderName'>>,
): string {
  return trimmedText(card.orderName) || String(card.orderId);
}

export function formatDateTime(value: string): string {
  const parsed = dayjs(value);
  return parsed.isValid() ? parsed.format('DD.MM.YYYY HH:mm') : '—';
}

export function formatArea(value: number): string {
  return `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(value)} м²`;
}

export function cncManualMoveStorageKey(kind: CncManualCardKind, cardId: string): string {
  return `${kind}:${cardId}`;
}

export function mapMdfBoardManualMovesResponse(
  moves: readonly MdfBoardManualMove[],
): CncBoardManualMoveState {
  const state: CncBoardManualMoveState = {};
  for (const move of moves) {
    if (
      move.cardKind !== 'order'
      &&
      isCncManualCardKind(move.cardKind)
      && isCncManualColumnKey(move.targetColumn)
      && isCncManualMoveAllowed(move.cardKind, move.targetColumn)
    ) {
      state[cncManualMoveStorageKey(move.cardKind, move.cardId)] = move.targetColumn;
    }
  }
  return state;
}

export function resolveCncManualTarget(
  kind: CncManualCardKind,
  cardId: string,
  autoColumn: CncTelegramTodayDisplayColumnKey,
  manualMoves: CncBoardManualMoveState,
): CncTelegramTodayDisplayColumnKey {
  if (kind === 'order' || isCncTerminalColumnKey(autoColumn)) return autoColumn;
  const target = manualMoves[cncManualMoveStorageKey(kind, cardId)];
  return target && isCncManualMoveAllowed(kind, target) ? target : autoColumn;
}

const CNC_CARD_COLUMN_FAMILY = {
  packet: 'machine',
  bazisCutSet: 'machine',
  bath: 'bath',
  order: 'order',
} as const;

export function cncManualMoveDestinations(
  kind: CncManualCardKind,
  sourceColumn: CncTelegramTodayDisplayColumnKey,
): Array<{ key: CncTelegramTodayDisplayColumnKey; title: string }> {
  if (!isCncManualMoveAllowed(kind, sourceColumn)) return [];
  return CNC_COLUMN_KEYS
    .filter((key) => key !== sourceColumn && isCncManualMoveAllowed(kind, key))
    .map((key) => ({ key, title: CNC_COLUMNS[key].title }));
}

export function isCncManualMoveAllowed(
  kind: CncManualCardKind,
  targetColumn: CncTelegramTodayDisplayColumnKey,
): boolean {
  return CNC_COLUMNS[targetColumn]?.family === CNC_CARD_COLUMN_FAMILY[kind];
}

export function isCncManualColumnKey(value: string): value is CncTelegramTodayDisplayColumnKey {
  return (CNC_COLUMN_KEYS as string[]).includes(value);
}

function isCncManualCardKind(value: string): value is CncManualCardKind {
  return value === 'packet'
    || value === 'bazisCutSet'
    || value === 'bath'
    || value === 'order';
}

// Called after search/date visibility filters, never on the readiness sources.
// Project manual locations before hiding columns: a match can live in a hidden
// source column but have a terminal manual destination. Preferences stay intact.
export function buildCncTerminalSearchVisibility(
  columns: CncTelegramTodayColumn[],
  manualMoves: CncBoardManualMoveState,
  options: { searchActive: boolean; terminalColumnsVisible: boolean },
): { columns: CncTelegramTodayColumn[]; revealedColumnKeys: string[] } {
  const projected = options.searchActive
    ? applyCncManualMovesToColumns(columns, manualMoves)
    : columns;
  const revealedColumnKeys = options.searchActive
    ? projected
        .filter((column) => isCncTerminalColumnKey(column.key) && column.total > 0)
        .map((column) => column.key)
    : [];
  return {
    columns: projected.filter((column) =>
      !isCncTerminalColumnKey(column.key)
      || options.terminalColumnsVisible
      || revealedColumnKeys.includes(column.key)),
    revealedColumnKeys,
  };
}

export function applyCncManualMovesToColumns(
  columns: CncTelegramTodayColumn[],
  manualMoves: CncBoardManualMoveState,
  options: { includeTerminalManualMoves?: boolean } = {},
): CncTelegramTodayColumn[] {
  const byKey = new Map<CncTelegramTodayColumn['key'], CncTelegramTodayColumn>();
  const ensureColumn = (key: CncTelegramTodayColumn['key']): CncTelegramTodayColumn => {
    const current = byKey.get(key);
    if (current) return current;
    const source = columns.find((column) => column.key === key);
    const next: CncTelegramTodayColumn = {
      key,
      title: cncColumnTitleByKey(key, source?.title ?? ''),
      total: 0,
      packets: [],
      baths: [],
      bazisCutSets: [],
    };
    byKey.set(key, next);
    return next;
  };

  for (const column of columns) {
    ensureColumn(column.key);
  }

  for (const column of columns) {
    for (const packet of column.packets) {
      const target = resolveCncManualTarget(
        'packet',
        packet.packetId,
        column.key,
        manualMoves,
      ) as CncTelegramTodayColumn['key'];
      if (!shouldProjectCncManualTarget(target, options)) continue;
      ensureColumn(target).packets.push(packet);
    }
    for (const bazisCutSet of column.bazisCutSets ?? []) {
      const target = resolveCncManualTarget(
        'bazisCutSet',
        String(bazisCutSet.bazisCutSetId),
        column.key,
        manualMoves,
      ) as CncTelegramTodayColumn['key'];
      if (!shouldProjectCncManualTarget(target, options)) continue;
      ensureColumn(target).bazisCutSets?.push(bazisCutSet);
    }
    for (const bath of column.baths) {
      const target = resolveCncManualTarget(
        'bath',
        bath.bathCardId,
        column.key,
        manualMoves,
      ) as CncTelegramTodayColumn['key'];
      if (!shouldProjectCncManualTarget(target, options)) continue;
      ensureColumn(target).baths.push(bath);
    }
  }

  return Array.from(byKey.values()).map((column) => ({
    ...column,
    total:
      column.packets.length +
      column.baths.length +
      (column.bazisCutSets?.length ?? 0),
  }));
}

function shouldProjectCncManualTarget(
  target: CncTelegramTodayColumn['key'],
  options: { includeTerminalManualMoves?: boolean },
): boolean {
  return options.includeTerminalManualMoves !== false || !isCncTerminalColumnKey(target);
}

export function buildCncOrderReadiness(
  columns: CncTelegramTodayColumn[],
  manualMoves: CncBoardManualMoveState,
  historicalSources: readonly CncHistoricalReadinessSource[] = [],
): Map<number, CncOrderReadiness> {
  const orders = new Map<number, Map<string, CncReadinessDetailTotals>>();
  const seenBathIds = new Set<string>();
  // Every source adds its items here. CNC files and BASIS sets contain independent portions of a position.
  const addItem = (
    kind: CncHistoricalReadinessSource['kind'],
    column: CncTelegramTodayDisplayColumnKey,
    item: {
      orderId: number | null;
      detailId: number | null;
      detailNumber: number | null;
      quantity: number;
    },
    fallbackKey: string,
  ) => {
    const orderId = positiveIntegerOrNull(item.orderId);
    if (orderId === null) return;
    const details = orders.get(orderId) ?? new Map<string, CncReadinessDetailTotals>();
    orders.set(orderId, details);
    const detailKey = cncReadinessDetailKey(item.detailId, item.detailNumber, fallbackKey);
    const totals = details.get(detailKey) ?? { source: 0, cut: 0, bath: 0, rolled: 0 };
    details.set(detailKey, totals);
    const quantity = nonNegativeInteger(item.quantity);
    const doneQuantity = CNC_COLUMNS[column]?.done ? quantity : 0;
    if (kind === 'bath') {
      totals.bath += quantity;
      totals.rolled += doneQuantity;
    } else {
      totals.source += quantity;
      totals.cut += doneQuantity;
    }
  };

  for (const column of columns) {
    for (const packet of column.packets) {
      if (packet.rework) continue;
      if (!cncPacketCountsForMdfReadiness(packet)) continue;
      const target = resolveCncManualTarget('packet', packet.packetId, column.key, manualMoves);
      for (const [index, item] of packet.items.entries()) {
        addItem('packet', target, {
          orderId: item.matchOrderId ?? item.orderId,
          detailId: item.matchDetailId,
          detailNumber: item.detailNumber,
          quantity: item.quantity,
        }, `packet:${packet.packetId}:${item.packetItemId}:${index}`);
      }
    }

    for (const bazisCutSet of column.bazisCutSets ?? []) {
      const setId = String(bazisCutSet.bazisCutSetId);
      const target = resolveCncManualTarget('bazisCutSet', setId, column.key, manualMoves);
      for (const [index, item] of bazisCutSet.items.entries()) {
        if (!cncMaterialNameIsMdf(item.materialName)) continue;
        addItem('bazisCutSet', target, item, `bazis:${setId}:${index}`);
      }
    }

    for (const bath of column.baths) {
      if (seenBathIds.has(bath.bathCardId)) continue;
      seenBathIds.add(bath.bathCardId);
      const target = resolveCncManualTarget('bath', bath.bathCardId, column.key, manualMoves);
      for (const [index, item] of bath.items.entries()) {
        addItem('bath', target, item, `bath:${bath.bathCardId}:${item.bathItemId}:${index}`);
      }
    }
  }

  const seenSources = new Set(columns.flatMap(column => [
    ...column.packets.map(card => `packet:${card.packetId}`),
    ...(column.bazisCutSets ?? []).map(card => `bazisCutSet:${card.bazisCutSetId}`),
    ...column.baths.map(card => `bath:${card.bathCardId}`),
  ]));
  for (const source of historicalSources) {
    const key = `${source.kind}:${source.cardId}`;
    if (seenSources.has(key)) continue;
    seenSources.add(key);
    const target = resolveCncManualTarget(source.kind, source.cardId, source.column, manualMoves);
    for (const [index, item] of source.items.entries()) {
      addItem(source.kind, target, item, `history:${key}:${index}`);
    }
  }

  const result = new Map<number, CncOrderReadiness>();
  for (const [orderId, details] of orders) {
    let totalDetails = 0;
    let cutDetails = 0;
    let rolledDetails = 0;
    for (const { source, cut, bath, rolled } of details.values()) {
      totalDetails += Math.max(source, bath);
      cutDetails += Math.max(0, cut - rolled);
      rolledDetails += rolled;
    }
    result.set(orderId, {
      totalDetails,
      cutDetails,
      rolledDetails,
      remainingDetails: Math.max(0, totalDetails - cutDetails - rolledDetails),
      positionQuantities: new Map(Array.from(details, ([key, { cut, rolled }]) => [key, { cut, rolled }])),
    });
  }
  return result;
}

interface CncReadinessDetailTotals {
  /** Details in CNC files and BASIS sets, and how many of them are cut. */
  source: number;
  cut: number;
  /** Details in baths, and how many of them are rolled. */
  bath: number;
  rolled: number;
}

function cncReadinessDetailKey(
  detailId: number | null | undefined,
  detailNumber: number | null | undefined,
  fallbackKey: string,
): string {
  const safeDetailId = positiveIntegerOrNull(detailId);
  if (safeDetailId !== null) return `id:${safeDetailId}`;
  const safeDetailNumber = positiveIntegerOrNull(detailNumber);
  if (safeDetailNumber !== null) return `number:${safeDetailNumber}`;
  return `fallback:${fallbackKey}`;
}

export function splitCncOrderCardsByManualColumn(
  cards: OrderStatusBoardCard[],
  readinessByOrderId: ReadonlyMap<number, CncOrderReadiness>,
  sortPreference = DEFAULT_MDF_ORDER_CARD_SORT,
  missingDetailsByOrderId: ReadonlyMap<number, CncOrderMissingDetail[]> = new Map(),
  /** Orders with MDF (or not proven non-MDF) work on the board; the others are marked «Без МДФ». Absent: none. */
  mdfWorkOrderIds?: ReadonlySet<number>,
): Record<'orders' | 'orders_ready' | 'orders_issued', CncOrderBoardCard[]> {
  const result: Record<'orders' | 'orders_ready' | 'orders_issued', CncOrderBoardCard[]> = {
    orders: [],
    orders_ready: [],
    orders_issued: [],
  };
  for (const card of cards) {
    const withoutMdfWork = mdfWorkOrderIds !== undefined && !mdfWorkOrderIds.has(card.orderId);
    const normalized = normalizeCncOrderReadiness(card, readinessByOrderId.get(card.orderId));
    const readiness = withoutMdfWork ? { ...normalized, withoutMdfWork: true } : normalized;
    const orderColumn = resolveCncOrderStatusColumn(card)
      ?? (!readiness.unknown && readiness.totalDetails > 0 && readiness.remainingDetails === 0
        ? 'orders_ready' : 'orders');
    result[orderColumn].push({
      card,
      readiness,
      // the missing-detail check is about MDF sources: not for an order without MDF work
      missingDetails: withoutMdfWork ? [] : missingDetailsByOrderId.get(card.orderId) ?? [],
    });
  }
  for (const columnCards of Object.values(result)) {
    columnCards.sort((left, right) => compareCncOrderBoardCards(left, right, sortPreference));
  }
  return result;
}

const CNC_ORDER_COLUMN_BY_STATUS_NAME = new Map<string, CncOrderDisplayColumnKey>([
  ['в производстве', 'orders'],
  ['готов', 'orders_ready'],
  ['готов к выдаче', 'orders_ready'],
  ['выдан', 'orders_issued'],
]);

export function resolveCncOrderStatusColumn(
  card: Pick<OrderStatusBoardCard, 'orderStatusName'>,
): CncOrderDisplayColumnKey | null {
  return CNC_ORDER_COLUMN_BY_STATUS_NAME.get(normalizeCncOrderStatusName(card.orderStatusName)) ?? null;
}

export function resolveCncOrderTargetStatus(
  statuses: ReadonlyArray<{ id: number; name: string }>,
  targetColumn: CncTelegramTodayDisplayColumnKey,
): { id: number; name: string } | null {
  const matches = statuses.filter((status) =>
    Number.isSafeInteger(status.id)
    && status.id > 0
    && CNC_ORDER_COLUMN_BY_STATUS_NAME.get(normalizeCncOrderStatusName(status.name)) === targetColumn,
  );
  return matches.length === 1 ? matches[0] : null;
}

function normalizeCncOrderStatusName(value: string | null | undefined): string {
  return (value ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('ru-RU');
}

function compareCncOrderBoardCards(
  left: CncOrderBoardCard,
  right: CncOrderBoardCard,
  sortPreference: {
    sortBy: OrderStatusBoardSortBy;
    sortOrder: OrderStatusBoardSortOrder;
  },
): number {
  if (sortPreference.sortBy === 'plannedDate') {
    const primary = compareNullableDate(
      left.card.plannedCompletionDate,
      right.card.plannedCompletionDate,
      sortPreference.sortOrder,
    );
    if (primary !== 0) return primary;
    return right.card.orderId - left.card.orderId;
  }
  if (sortPreference.sortBy === 'updatedAt') {
    const primary = compareNullableDate(
      left.card.updatedAt,
      right.card.updatedAt,
      sortPreference.sortOrder,
    );
    if (primary !== 0) return primary;
    return right.card.orderId - left.card.orderId;
  }
  const direction = sortPreference.sortOrder === 'desc' ? -1 : 1;
  const primary = compareCncOrderBoardCardsByField(left, right, sortPreference.sortBy);
  if (primary !== 0) return primary * direction;
  return compareStatusBoardOrderNumber(left.card, right.card) ||
    right.card.orderId - left.card.orderId;
}

function compareCncOrderBoardCardsByField(
  left: CncOrderBoardCard,
  right: CncOrderBoardCard,
  sortBy: OrderStatusBoardSortBy,
): number {
  if (sortBy === 'orderNumber') {
    return compareStatusBoardOrderNumber(left.card, right.card);
  }
  return left.card.priority - right.card.priority;
}

function compareStatusBoardOrderNumber(
  left: OrderStatusBoardCard,
  right: OrderStatusBoardCard,
): number {
  return formatStatusBoardOrderNumber(left).localeCompare(
    formatStatusBoardOrderNumber(right),
    'ru-RU',
    { numeric: true, sensitivity: 'base' },
  );
}

function compareNullableDate(
  leftValue: string | null,
  rightValue: string | null,
  sortOrder: OrderStatusBoardSortOrder,
): number {
  const leftTimestamp = parseSortTimestamp(leftValue);
  const rightTimestamp = parseSortTimestamp(rightValue);
  if (leftTimestamp === null && rightTimestamp === null) return 0;
  if (leftTimestamp === null) return 1;
  if (rightTimestamp === null) return -1;
  const direction = sortOrder === 'desc' ? -1 : 1;
  return (leftTimestamp - rightTimestamp) * direction;
}

function parseSortTimestamp(value: string | null): number | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function normalizeCncOrderReadiness(
  card: OrderStatusBoardCard,
  readiness: CncOrderReadiness | undefined,
): CncOrderReadiness {
  const fallbackTotal = nonNegativeInteger(card.partsCount);
  const source: CncOrderReadiness = readiness ?? {
    totalDetails: 0,
    cutDetails: 0,
    rolledDetails: 0,
    remainingDetails: 0,
  };
  // Match the complete order composition, not its aggregate quantity. A source
  // with a known but conflicting ID must never fall back to its detail number.
  const { details, numberCounts } = indexCncOrderComposition(card);
  const creditedQuantities: CncPositionQuantities = { cut: 0, rolled: 0 };
  const consumedKeys = new Set<string>();
  let cutDetails = 0;
  let rolledDetails = 0;
  let requiredTotal = 0;
  const excessQuantities: CncPositionQuantities = { cut: 0, rolled: 0 };
  for (const detail of details) {
    const required = nonNegativeInteger(detail.quantity);
    requiredTotal += required;
    // ID-based and ID-less number-based rows are independent source portions.
    let cut = 0;
    let rolled = 0;
    for (const key of cncOrderDetailSourceKeys(detail, numberCounts)) {
      consumedKeys.add(key);
      const quantities = source.positionQuantities?.get(key);
      cut += nonNegativeInteger(quantities?.cut ?? 0);
      rolled += nonNegativeInteger(quantities?.rolled ?? 0);
    }
    cutDetails += Math.max(0, cut - rolled);
    rolledDetails += rolled;
    // Board facts beyond the order: rolled over the ordered quantity, cut over both the order and what is rolled.
    excessQuantities.rolled += Math.max(0, rolled - required);
    excessQuantities.cut += Math.max(0, cut - Math.max(required, rolled));
    // The detail's own production status is evidence too («Распилен» / «Закатан» or later): with no production
    // signal from the machines, a detail packed without a bath is still done. A piece counts once: the stronger of
    // the board facts and the status, within the ordered quantity.
    const statusRolled = detail.statusRolled === true ? required : 0;
    const statusCut = detail.statusCut === true || detail.statusRolled === true ? required : 0;
    const rolledEvidence = Math.max(rolled, statusRolled);
    const cutEvidence = Math.max(cut, statusCut, rolledEvidence);
    const rolledCredit = Math.min(required, rolledEvidence);
    creditedQuantities.rolled += rolledCredit;
    creditedQuantities.cut += Math.min(required - rolledCredit, Math.max(0, cutEvidence - rolledEvidence));
  }
  // Missing composition/identity never becomes ready by aggregate arithmetic.
  // A partsCount larger than the known composition leaves an uncovered remainder.
  const totalDetails = Math.max(fallbackTotal, requiredTotal)
    || nonNegativeInteger(source.totalDetails);
  // Unmatched source positions remain visible facts but grant no readiness.
  for (const [key, quantities] of source.positionQuantities ?? []) {
    if (consumedKeys.has(key)) continue;
    const cut = nonNegativeInteger(quantities.cut);
    const rolled = nonNegativeInteger(quantities.rolled);
    cutDetails += Math.max(0, cut - rolled);
    rolledDetails += rolled;
    // rows matching no detail of the order are all beyond it
    excessQuantities.cut += Math.max(0, cut - rolled);
    excessQuantities.rolled += rolled;
  }
  if (!source.positionQuantities) {
    cutDetails = nonNegativeInteger(source.cutDetails);
    rolledDetails = nonNegativeInteger(source.rolledDetails);
  }
  if (source.unknown) {
    return { totalDetails, cutDetails: 0, rolledDetails: 0, remainingDetails: totalDetails,
      creditedQuantities: { cut: 0, rolled: 0 }, unknown: true };
  }
  // A piece is shown once, however many machine files, Базис sets or baths carry it (re-cut, a repeated file): with
  // a known composition the counters are the credited quantities, each detail capped at its ordered quantity, so
  // «Распилено» + «Закатано» + «Осталось» is the order's total. Without one, the raw facts capped by the total.
  const shownRolled = details.length > 0 ? creditedQuantities.rolled : Math.min(rolledDetails, totalDetails);
  const shownCut = details.length > 0
    ? creditedQuantities.cut
    : Math.min(cutDetails, Math.max(0, totalDetails - shownRolled));
  return {
    totalDetails,
    cutDetails: shownCut,
    rolledDetails: shownRolled,
    remainingDetails: Math.max(0, totalDetails - creditedQuantities.cut - creditedQuantities.rolled),
    creditedQuantities,
    excessQuantities: details.length > 0 ? excessQuantities : {
      cut: Math.max(0, cutDetails - shownCut),
      rolled: Math.max(0, rolledDetails - shownRolled),
    },
  };
}

/** «Переделка ·N: распилено X из M · закатано Y» for the latest open «Переделка» round of the order's MDF details:
 * the details of round N and their current status (which describes round N), else null. */
export function cncOrderReworkText(card: Pick<OrderStatusBoardCard, 'details'>): string | null {
  const reworked = (card.details ?? []).filter((detail) =>
    (detail.productionRound ?? 1) > 1 && detail.mdfEligible !== false);
  if (!reworked.length) return null;
  const round = Math.max(...reworked.map((detail) => detail.productionRound ?? 1));
  let required = 0;
  let cut = 0;
  let rolled = 0;
  for (const detail of reworked) {
    if ((detail.productionRound ?? 1) !== round) continue;
    const quantity = nonNegativeInteger(detail.quantity);
    required += quantity;
    if (detail.statusRolled === true) rolled += quantity;
    else if (detail.statusCut === true) cut += quantity;
  }
  if (required === 0) return null;
  return `Переделка ·${round}: распилено ${cut + rolled} из ${required} · закатано ${rolled}`;
}

/** «Излишек: распил +N · закатка +M» when the board holds more than the order, else null. */
export function cncReadinessExcessText(readiness: CncOrderReadiness): string | null {
  const excess = readiness.excessQuantities;
  if (!excess) return null;
  const parts = [
    excess.cut > 0 ? `распил +${excess.cut}` : null,
    excess.rolled > 0 ? `закатка +${excess.rolled}` : null,
  ].filter(Boolean);
  return parts.length ? `Излишек: ${parts.join(' · ')}` : null;
}

export function cncOrderReadinessProgress(readiness: CncOrderReadiness): {
  cutPercent: number;
  rolledPercent: number;
} {
  const total = Math.max(readiness.totalDetails, 1);
  const credited = readiness.creditedQuantities ?? { cut: 0, rolled: 0 };
  const cutPercent = Math.max(0, Math.min(100, (credited.cut / total) * 100));
  const rolledPercent = Math.max(
    0,
    Math.min(100 - cutPercent, (credited.rolled / total) * 100),
  );
  return { cutPercent, rolledPercent };
}

export function cncRelationTargetEquals(
  left: CncRelationTarget | null,
  right: CncRelationTarget,
): boolean {
  return left !== null && left.kind === right.kind && left.id === right.id;
}

export function cncColumnDisplayTitle(column: CncTelegramTodayDisplayColumn): string {
  return cncColumnTitleByKey(column.key, column.title);
}

export function cncColumnTitleByKey(
  columnKey: CncTelegramTodayDisplayColumnKey,
  fallback = '',
): string {
  return CNC_COLUMNS[columnKey]?.title ?? fallback;
}

export interface CncColumnTotals {
  details: number;
  areaM2: number;
  /** Details of non-MDF files (cream cards): shown on the board, never part of the MDF totals. */
  otherDetails?: number;
  /** Area of those non-MDF details; shown only in the searched-order totals. */
  otherAreaM2?: number;
}

export function buildCncColumnTotals(
  column: CncTelegramTodayDisplayColumn,
  relationContext: CncRelationContext | null,
  detailedContext: CncDetailedContext | null = null,
): CncColumnTotals {
  const detailedPacketHighlightEnabled = cncDetailedContextHasActiveDetail(detailedContext);
  if (isCncOrderColumnKey(column.key)) {
    return (column.orderCards ?? [])
      .filter((entry) =>
        !relationContext || getCncOrderRelationState(entry.card, relationContext) !== 'dimmed',
      )
      .reduce<CncColumnTotals>(
        (totals, entry) => {
          totals.details += Math.max(
            0,
            Number.isFinite(entry.readiness.totalDetails) ? entry.readiness.totalDetails : 0,
          );
          totals.areaM2 += Math.max(
            0,
            Number.isFinite(entry.card.totalArea) ? entry.card.totalArea : 0,
          );
          return totals;
        },
        { details: 0, areaM2: 0 },
      );
  }
  const otherItems: CncSearchedOrderItem[] = [];
  const items: CncSearchedOrderItem[] =
    isCncBathColumnKey(column.key)
      ? column.baths
        .filter((bath) =>
          !relationContext || getCncBathRelationState(bath, relationContext) !== 'dimmed',
        )
        .flatMap((bath) => bath.items)
      : [
          ...column.packets
            .filter((packet) =>
              (!relationContext && !detailedPacketHighlightEnabled) ||
              getCncPacketDisplayState(packet, relationContext, detailedContext) !== 'dimmed',
            )
            .flatMap((packet) => {
              if (!cncPacketHasOtherMaterialMarker(packet)) return packet.items;
              otherItems.push(...packet.items);
              return [];
            }),
          ...(column.bazisCutSets ?? [])
            .filter((card) =>
              (!relationContext && !detailedPacketHighlightEnabled) ||
              getCncBazisCutSetDisplayState(card, relationContext, detailedContext) !== 'dimmed',
            )
            .flatMap((card) => card.items.filter((item) => {
              if (!cncMaterialNameIsOther(item.materialName)) return true;
              otherItems.push(item);
              return false;
            })),
        ];

  return sumCncMaterialTotals(items, otherItems);
}

// Header totals of the searched orders; null only when nothing is searched. While
// searching, the header shows these instead of the column totals (zero when the
// column has no card of the searched orders). Order columns hold only them already.
export function buildCncSearchedOrderTotals(
  column: CncTelegramTodayDisplayColumn,
  searchOrderFilters: readonly string[],
): CncColumnTotals | null {
  if (searchOrderFilters.length === 0) return null;
  if (isCncOrderColumnKey(column.key)) return buildCncColumnTotals(column, null);
  const { mdf, other } = splitCncSearchedOrderItems(column, searchOrderFilters);
  return sumCncMaterialTotals(mdf, other);
}

function sumCncMaterialTotals(
  items: readonly CncSearchedOrderItem[],
  otherItems: readonly CncSearchedOrderItem[],
): CncColumnTotals {
  const totals = sumCncTotalItems(items);
  const other = sumCncTotalItems(otherItems);
  return other.details > 0
    ? { ...totals, otherDetails: other.details, otherAreaM2: other.areaM2 }
    : totals;
}

function sumCncTotalItems(items: readonly CncSearchedOrderItem[]): { details: number; areaM2: number } {
  return items.reduce(
    (totals, item) => {
      const quantity = Math.max(0, Number.isFinite(item.quantity) ? item.quantity : 0);
      totals.details += quantity;
      totals.areaM2 += cncItemAreaM2(item, quantity);
      return totals;
    },
    { details: 0, areaM2: 0 },
  );
}

function cncItemAreaM2(item: CncSearchedOrderItem, quantity: number): number {
  const width = item.widthMm ?? 0;
  const height = item.heightMm ?? 0;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return 0;
  }
  return (width * height * quantity) / 1_000_000;
}

interface CncSummaryItem {
  orderName: string;
  orderId?: number | null;
  matchOrderId?: number | null;
  orderDeleted?: boolean;
  quantity: number;
}

export interface CncOrderSummary {
  orderName: string;
  orderId: number | null;
  orderDeleted?: boolean;
  details: number;
}

interface CncRelationFingerprint {
  detailIds: Set<number>;
  fallbackKeys: Set<string>;
  orderKeys: Set<string>;
  mentionedOrderKeys: Set<string>;
}

export interface CncRelationContext {
  active: CncRelationTarget;
  activeOrderKeys: ReadonlySet<string> | null;
  fingerprint: CncRelationFingerprint;
}

export interface CncDetailedContext {
  activeBathId: string;
  activeBath: CncTelegramBathCard;
  activeDetail: CncDetailedDetailTarget | null;
  fingerprint: CncRelationFingerprint | null;
}

export function buildCncOrderSummaries(items: CncSummaryItem[]): CncOrderSummary[] {
  const summaries = new Map<
    string,
    { orderId: number | null; orderDeleted: boolean; details: number }
  >();
  for (const item of items) {
    const orderName = trimmedText(item.orderName) || 'Без заказа';
    const summary = summaries.get(orderName) ?? {
      orderId: null,
      orderDeleted: false,
      details: 0,
    };
    summary.orderId ??= item.orderId ?? item.matchOrderId ?? null;
    summary.orderDeleted ||= item.orderDeleted === true;
    summary.details += item.quantity;
    summaries.set(orderName, summary);
  }

  return Array.from(summaries.entries())
    .sort(([left], [right]) => left.localeCompare(right, 'ru', { numeric: true }))
    .map(([orderName, summary]) => ({
      orderName,
      orderId: summary.orderId,
      ...(summary.orderDeleted ? { orderDeleted: true } : {}),
      details: summary.details,
    }));
}

export function buildCncRelationContext(
  columns: CncTelegramTodayColumn[],
  orderCards: OrderStatusBoardCard[],
  active: CncRelationTarget | null,
): CncRelationContext | null {
  if (!active) return null;

  if (active.kind === 'order') {
    const card = orderCards.find((item) => item.orderId === active.id);
    const fingerprint = card
      ? buildCncOrderCardFingerprint(card)
      : buildCncOrderIdFingerprint(active.id);
    return {
      active,
      activeOrderKeys: fingerprint.orderKeys,
      fingerprint,
    };
  }

  for (const column of columns) {
    if (active.kind === 'packet') {
      const packet = column.packets.find((item) => item.packetId === active.id);
      if (packet) {
        return {
          active,
          activeOrderKeys: null,
          fingerprint: buildCncPacketFingerprint(packet),
        };
      }
    } else if (active.kind === 'bazisCutSet') {
      const bazisCutSet = column.bazisCutSets?.find(
        (item) => item.bazisCutSetId === active.id,
      );
      if (bazisCutSet) {
        return {
          active,
          activeOrderKeys: null,
          fingerprint: buildCncBazisCutSetFingerprint(bazisCutSet),
        };
      }
    } else {
      const bath = column.baths.find((item) => item.bathCardId === active.id);
      if (bath) {
        return {
          active,
          activeOrderKeys: null,
          fingerprint: buildCncBathFingerprint(bath),
        };
      }
    }
  }

  return null;
}

export function buildCncDetailedContext(
  columns: CncTelegramTodayDisplayColumn[],
  activeBathId: string | null,
  activeDetail: CncDetailedDetailTarget | null,
): CncDetailedContext | null {
  if (!activeBathId) return null;
  const activeBath = columns
    .flatMap((column) => column.baths)
    .find((bath) => bath.bathCardId === activeBathId);
  if (!activeBath) return null;
  if (!activeDetail || activeDetail.bathId !== activeBathId) {
    return { activeBathId, activeBath, activeDetail: null, fingerprint: null };
  }

  const fingerprint = emptyCncRelationFingerprint();
  const selectedItems = activeBath.items.filter(
    (item) => item.detailId === activeDetail.detailId,
  );
  if (selectedItems.length === 0) {
    fingerprint.detailIds.add(activeDetail.detailId);
  } else {
    for (const item of selectedItems) {
      fingerprint.detailIds.add(item.detailId);
      addCncOrderRelationKeys(fingerprint, item.orderName, item.orderId);
      for (const fallbackKey of cncItemFallbackKeys(item, item.orderId)) {
        fingerprint.fallbackKeys.add(fallbackKey);
      }
    }
  }

  return { activeBathId, activeBath, activeDetail, fingerprint };
}

export function cncDetailedContextHasActiveDetail(
  context: CncDetailedContext | null,
): context is CncDetailedContext & {
  activeDetail: CncDetailedDetailTarget;
  fingerprint: CncRelationFingerprint;
} {
  return context !== null && context.activeDetail !== null && context.fingerprint !== null;
}

export function sortCncRelationCards<T>(
  cards: T[],
  getState: (card: T) => CncRelationCardState,
): T[] {
  return cards
    .map((card, index) => ({ card, index, state: getState(card) }))
    .sort((left, right) => {
      const priorityDiff =
        cncRelationStatePriority(left.state) - cncRelationStatePriority(right.state);
      return priorityDiff || left.index - right.index;
    })
    .map(({ card }) => card);
}

export function cncRelationStatePriority(state: CncRelationCardState): number {
  if (state === 'active') return 0;
  if (state === 'related' || state === 'order-mentioned') return 1;
  if (state === 'normal') return 2;
  return 3;
}

type CncMachineColumnCard =
  | {
    kind: 'bazisCutSet';
    card: CncTelegramBazisCutSetCard;
    state: CncRelationCardState;
  }
  | {
    kind: 'packet';
    card: CncTelegramPacket;
    state: CncRelationCardState;
  };

export function buildCncMachineColumnCards(
  bazisCutSets: CncTelegramBazisCutSetCard[],
  packets: CncTelegramPacket[],
  getBazisCutSetState: (card: CncTelegramBazisCutSetCard) => CncRelationCardState,
  getPacketState: (packet: CncTelegramPacket) => CncRelationCardState,
  prioritizeRelations: boolean,
): CncMachineColumnCard[] {
  const cards: CncMachineColumnCard[] = [
    ...bazisCutSets.map((card) => ({
      kind: 'bazisCutSet' as const,
      card,
      state: getBazisCutSetState(card),
    })),
    ...packets.map((card) => ({
      kind: 'packet' as const,
      card,
      state: getPacketState(card),
    })),
  ];

  return prioritizeRelations
    ? sortCncRelationCards(cards, (card) => card.state)
    : cards;
}

function getCncPacketRelationState(
  packet: CncTelegramPacket,
  context: CncRelationContext | null,
): CncRelationCardState {
  if (!context) return 'normal';
  if (context.active.kind === 'packet') {
    return packet.packetId === context.active.id ? 'active' : 'dimmed';
  }
  const packetFingerprint = buildCncPacketFingerprint(packet);
  const packetMentionedOrderMatch = cncMentionedOrderKeysIntersect(
    packetFingerprint,
    context.fingerprint,
  );
  if (packetMentionedOrderMatch && cncPacketHasOtherMaterialMarker(packet)) {
    return 'order-mentioned';
  }
  return cncFingerprintsIntersect(packetFingerprint, context.fingerprint) || packetMentionedOrderMatch
    ? 'related'
    : 'dimmed';
}

export function getCncPacketDisplayState(
  packet: CncTelegramPacket,
  relationContext: CncRelationContext | null,
  detailedContext: CncDetailedContext | null,
): CncRelationCardState {
  const detailedState = getCncDetailedPacketState(packet, detailedContext);
  return detailedState !== 'normal'
    ? detailedState
    : getCncPacketRelationState(packet, relationContext);
}

export function getCncBazisCutSetDisplayState(
  card: CncTelegramBazisCutSetCard,
  relationContext: CncRelationContext | null,
  detailedContext: CncDetailedContext | null,
): CncRelationCardState {
  const fingerprint = buildCncBazisCutSetFingerprint(card);
  if (cncDetailedContextHasActiveDetail(detailedContext)) {
    return cncDetailFingerprintsIntersect(fingerprint, detailedContext.fingerprint)
      ? 'related'
      : 'dimmed';
  }
  if (!relationContext) return 'normal';
  if (relationContext.active.kind === 'bazisCutSet') {
    return card.bazisCutSetId === relationContext.active.id ? 'active' : 'dimmed';
  }
  return cncFingerprintsIntersect(fingerprint, relationContext.fingerprint) ||
    cncMentionedOrderKeysIntersect(fingerprint, relationContext.fingerprint)
    ? 'related'
    : 'dimmed';
}

function getCncDetailedPacketState(
  packet: CncTelegramPacket,
  context: CncDetailedContext | null,
): CncRelationCardState {
  if (!cncDetailedContextHasActiveDetail(context)) return 'normal';
  const packetFingerprint = buildCncPacketFingerprint(packet);
  return cncDetailFingerprintsIntersect(packetFingerprint, context.fingerprint) ||
    cncPacketWholeOrderIntersects(packet, context.fingerprint)
    ? 'related'
    : 'dimmed';
}

export function getCncBathRelationState(
  bath: CncTelegramBathCard,
  context: CncRelationContext | null,
): CncRelationCardState {
  if (!context) return 'normal';
  if (context.active.kind === 'bath') {
    return bath.bathCardId === context.active.id ? 'active' : 'dimmed';
  }
  const bathFingerprint = buildCncBathFingerprint(bath);
  return cncFingerprintsIntersect(bathFingerprint, context.fingerprint) ||
    cncMentionedOrderKeysIntersect(context.fingerprint, bathFingerprint)
    ? 'related'
    : 'dimmed';
}

export function getCncOrderRelationState(
  card: OrderStatusBoardCard,
  context: CncRelationContext | null,
): CncRelationCardState {
  if (!context) return 'normal';
  if (context.active.kind === 'order') {
    return card.orderId === context.active.id ? 'active' : 'dimmed';
  }
  const orderFingerprint = buildCncOrderCardFingerprint(card);
  return cncFingerprintsIntersect(orderFingerprint, context.fingerprint) ||
    cncMentionedOrderKeysIntersect(orderFingerprint, context.fingerprint)
    ? 'related'
    : 'dimmed';
}

function buildCncPacketFingerprint(packet: CncTelegramPacket): CncRelationFingerprint {
  const fingerprint = emptyCncRelationFingerprint();
  for (const item of packet.items) {
    if (item.matchDetailId != null) fingerprint.detailIds.add(item.matchDetailId);
    addCncOrderRelationKeys(fingerprint, item.orderName, item.orderId, item.matchOrderId);
    for (const fallbackKey of cncItemFallbackKeys(item, item.orderId, item.matchOrderId)) {
      fingerprint.fallbackKeys.add(fallbackKey);
    }
  }
  for (const comment of packet.comments) {
    for (const orderKey of cncWholeOrderCommentOrderKeys(comment)) {
      fingerprint.orderKeys.add(orderKey);
    }
  }
  for (const orderKey of cncPacketTitleCommentOrderKeys(packet)) {
    fingerprint.mentionedOrderKeys.add(orderKey);
  }
  return fingerprint;
}

function buildCncBazisCutSetFingerprint(
  card: CncTelegramBazisCutSetCard,
): CncRelationFingerprint {
  const fingerprint = emptyCncRelationFingerprint();
  for (const item of card.items) {
    if (item.detailId !== null) fingerprint.detailIds.add(item.detailId);
    addCncOrderRelationKeys(fingerprint, item.orderName, item.orderId);
    for (const fallbackKey of cncItemFallbackKeys(item, item.orderId)) {
      fingerprint.fallbackKeys.add(fallbackKey);
    }
  }
  return fingerprint;
}

function buildCncOrderCardFingerprint(card: OrderStatusBoardCard): CncRelationFingerprint {
  const fingerprint = buildCncOrderIdFingerprint(card.orderId);
  addCncOrderRelationKeys(fingerprint, card.orderName, card.orderId);
  return fingerprint;
}

function buildCncOrderIdFingerprint(orderId: number): CncRelationFingerprint {
  const fingerprint = emptyCncRelationFingerprint();
  if (Number.isInteger(orderId) && orderId > 0) {
    fingerprint.orderKeys.add(`id:${orderId}`);
    fingerprint.orderKeys.add(cncOrderNameFallbackKey(String(orderId)));
  }
  return fingerprint;
}

function buildCncBathFingerprint(bath: CncTelegramBathCard): CncRelationFingerprint {
  const fingerprint = emptyCncRelationFingerprint();
  for (const item of bath.items) {
    fingerprint.detailIds.add(item.detailId);
    addCncOrderRelationKeys(fingerprint, item.orderName, item.orderId);
    for (const fallbackKey of cncItemFallbackKeys(item, item.orderId)) {
      fingerprint.fallbackKeys.add(fallbackKey);
    }
  }
  return fingerprint;
}

function emptyCncRelationFingerprint(): CncRelationFingerprint {
  return {
    detailIds: new Set<number>(),
    fallbackKeys: new Set<string>(),
    orderKeys: new Set<string>(),
    mentionedOrderKeys: new Set<string>(),
  };
}

function cncItemFallbackKeys(
  item: Pick<CncTelegramPacket['items'][number], 'orderName' | 'detailNumber' | 'widthMm' | 'heightMm'>,
  ...orderIds: Array<number | null | undefined>
): string[] {
  return cncRelationOrderKeys(item.orderName, ...orderIds)
    .map((orderKey) =>
      cncRelationFallbackKey(orderKey, item.detailNumber, item.widthMm, item.heightMm),
    )
    .filter((key): key is string => key !== null);
}

function addCncOrderRelationKeys(
  fingerprint: CncRelationFingerprint,
  orderName: string,
  ...orderIds: Array<number | null | undefined>
): void {
  for (const orderKey of cncRelationOrderKeys(orderName, ...orderIds)) {
    fingerprint.orderKeys.add(orderKey);
  }
}

export function cncRelationOrderKeys(
  orderName: string,
  ...orderIds: Array<number | null | undefined>
): string[] {
  const keys = new Set<string>();
  for (const orderId of orderIds) {
    if (Number.isInteger(orderId) && Number(orderId) > 0) {
      keys.add(`id:${orderId}`);
    }
  }
  const normalizedOrderName = trimmedText(orderName);
  if (normalizedOrderName) {
    keys.add(cncOrderNameFallbackKey(normalizedOrderName));
  }
  return Array.from(keys);
}

function cncWholeOrderCommentOrderKeys(comment: string): string[] {
  if (!comment.toLocaleLowerCase('ru-RU').includes('весь')) return [];
  return cncOrderMentionKeysFromText(comment);
}

function cncPacketTitleCommentOrderKeys(packet: CncTelegramPacket): string[] {
  const keys = new Set<string>();
  for (const text of [packet.programName, packet.externalPacketKey, ...packet.comments]) {
    for (const orderKey of cncOrderMentionKeysFromText(text ?? '')) {
      keys.add(orderKey);
    }
  }
  return Array.from(keys);
}

function cncOrderMentionKeysFromText(text: string): string[] {
  return Array.from(text.matchAll(/(^|[^0-9])([0-9]{4,})(?=[^0-9]|$)/g))
    .map((match) => match[2])
    .filter((orderName): orderName is string => Boolean(orderName))
    .map((orderName) => cncOrderNameFallbackKey(orderName));
}

function cncRelationFallbackKey(
  orderKey: string,
  detailNumber: number | null,
  widthMm: number | null,
  heightMm: number | null,
): string | null {
  if (detailNumber == null && widthMm == null && heightMm == null) return null;
  return [
    orderKey,
    `detail:${detailNumber ?? '-'}`,
    `size:${widthMm ?? '-'}x${heightMm ?? '-'}`,
  ].join('|');
}

function cncOrderNameFallbackKey(orderName: string): string {
  return `name:${trimmedText(orderName).toLocaleLowerCase('ru-RU') || 'без заказа'}`;
}

function trimmedText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

// A fallback key contains an order key that is in orderKeys too, so it needs no check of its own here.
function cncFingerprintsIntersect(
  left: CncRelationFingerprint,
  right: CncRelationFingerprint,
): boolean {
  for (const detailId of left.detailIds) {
    if (right.detailIds.has(detailId)) return true;
  }
  for (const orderKey of left.orderKeys) {
    if (right.orderKeys.has(orderKey)) return true;
  }
  return false;
}

function cncDetailFingerprintsIntersect(
  left: CncRelationFingerprint,
  right: CncRelationFingerprint,
): boolean {
  for (const detailId of left.detailIds) {
    if (right.detailIds.has(detailId)) return true;
  }
  for (const fallbackKey of left.fallbackKeys) {
    if (right.fallbackKeys.has(fallbackKey)) return true;
  }
  return false;
}

function cncPacketWholeOrderIntersects(
  packet: CncTelegramPacket,
  detailFingerprint: CncRelationFingerprint,
): boolean {
  for (const comment of packet.comments) {
    for (const orderKey of cncWholeOrderCommentOrderKeys(comment)) {
      if (detailFingerprint.orderKeys.has(orderKey)) return true;
    }
  }
  return false;
}

function cncMentionedOrderKeysIntersect(
  left: CncRelationFingerprint,
  right: CncRelationFingerprint,
): boolean {
  for (const orderKey of left.mentionedOrderKeys) {
    if (right.orderKeys.has(orderKey)) return true;
  }
  for (const orderKey of right.mentionedOrderKeys) {
    if (left.orderKeys.has(orderKey)) return true;
  }
  return false;
}

export function cncRelationCardClassName(
  baseClassName: string,
  state: CncRelationCardState,
  enabled: boolean,
): string {
  return [
    baseClassName,
    enabled ? 'cnc-relation-card' : null,
    enabled && state !== 'normal' ? `cnc-relation-card--${state}` : null,
  ]
    .filter((item): item is string => Boolean(item))
    .join(' ');
}

export function formatCncPacketCompactNumber(packet: CncTelegramPacket): string {
  return cncPacketDisplayCutJobNumber(packet) ?? '—';
}

export function cncPacketDisplayCutJobNumber(packet: CncTelegramPacket): string | null {
  const svgDisplayNumber = packet.svgCutJobDisplayNumber?.trim();
  if (svgDisplayNumber) return svgDisplayNumber.replace(/^[№#]\s*/, '');
  return packet.cuttingSequenceNo != null ? String(packet.cuttingSequenceNo) : null;
}
