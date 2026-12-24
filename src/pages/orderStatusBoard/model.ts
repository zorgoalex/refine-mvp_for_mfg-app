import type {
  CncHistoricalReadinessSource,
  CncTelegramBathCard,
  CncTelegramBazisCutSetCard,
  CncTelegramPacket,
  CncTelegramTodayColumn,
} from '../../api/types/cncTelegramApi.types';
import type {
  OrderStatusBoardCard,
  OrderStatusBoardColumn,
  OrderStatusBoardQuery,
  OrderStatusBoardResponse,
  OrderStatusBoardSortBy,
  OrderStatusBoardSortOrder,
  OrderStatusBoardType,
} from '../../api/types/orderStatusBoardApi.types';
import {
  cncMaterialNameIsMdf,
  cncMaterialNameIsOther,
  cncPacketCountsForMdfReadiness,
  cncPacketHasOtherMaterialMarker,
} from './cncDetailedMachine';
import { mdfBoardPeriodDays, mdfOpeningPeriod, parseMdfBoardPeriod } from '../../utils/mdfBoardDailyPeriod';

export type CncTelegramTodayDisplayColumnKey =
  | CncTelegramTodayColumn['key']
  | 'orders'
  | 'orders_ready'
  | 'orders_issued';

interface CncColumnRule {
  title: string;
  /** Which cards the column takes. */
  family: 'machine' | 'bath' | 'order';
  /** Cards here count as cut (machine) or rolled (bath). */
  done?: true;
  /** Finished cards: shown by a separate switch, and a card the server puts here ignores manual moves. */
  terminal?: true;
}

/**
 * The rules of every MDF board column, in the order of the board and of the move menu.
 * Read it with `?.`: a newer server may send a column that is not here yet.
 */
export const CNC_COLUMNS: Record<CncTelegramTodayDisplayColumnKey, CncColumnRule> = {
  parsed: { title: 'Файлы на станке', family: 'machine' },
  completed: { title: 'Распилено', family: 'machine', done: true },
  completed_laminated: { title: 'Распиленные файлы', family: 'machine', done: true, terminal: true },
  baths: { title: 'Карты ванн', family: 'bath' },
  baths_ready: { title: 'Готовы к закатке', family: 'bath' },
  baths_laminated: { title: 'Закатаны', family: 'bath', done: true },
  completed_baths: { title: 'Завершенные ванны', family: 'bath', done: true, terminal: true },
  orders: { title: 'Заказы', family: 'order' },
  orders_ready: { title: 'Готов к выдаче', family: 'order' },
  orders_issued: { title: 'Выдан', family: 'order' },
};

export const CNC_COLUMN_KEYS = Object.keys(CNC_COLUMNS) as CncTelegramTodayDisplayColumnKey[];

export function isCncBathColumnKey(key: CncTelegramTodayDisplayColumnKey): boolean {
  return CNC_COLUMNS[key]?.family === 'bath';
}

export function isCncOrderColumnKey(key: string): key is 'orders' | 'orders_ready' | 'orders_issued' {
  return CNC_COLUMNS[key as CncTelegramTodayDisplayColumnKey]?.family === 'order';
}

export function isCncTerminalColumnKey(key: CncTelegramTodayDisplayColumnKey): boolean {
  return CNC_COLUMNS[key]?.terminal === true;
}

const COMPLETED_ORDER_STATUS_NAMES = new Set<string>(['завершен', 'завершён']);
export interface MdfBoardHiddenStatusesSetting {
  productionStatusIds?: number[];
  orderStatusIds?: number[];
  cardRules?: MdfBoardHiddenCardRule[];
}

export type MdfBoardHiddenCardKind = 'packet' | 'bazisCutSet' | 'bath';

export interface MdfBoardHiddenCardRule {
  cardKind: MdfBoardHiddenCardKind;
  orderStatusIds: number[];
}

export const MDF_BOARD_HIDDEN_CARD_KINDS: readonly MdfBoardHiddenCardKind[] = [
  'bazisCutSet',
  'bath',
] as const;

// «Завершённые» is spelled in another way than in CNC_COLUMNS, whose title is the one on the screen.
const MDF_BOARD_HIDDEN_COLUMN_TITLES: Partial<
  Record<CncTelegramTodayColumn['key'], string>
> = {
  completed_laminated: 'Распиленные файлы',
  completed_baths: 'Завершённые ванны',
};

export const DEFAULT_MDF_BOARD_HIDDEN_PRODUCTION_STATUS_NAMES = [
  'закатан',
  'упакован',
  'выдан',
] as const;

const DEFAULT_MDF_BOARD_HIDDEN_ORDER_STATUS_NAMES = [
  'выдан',
  'завершен',
  'завершён',
] as const;
const MDF_HIDDEN_ORDER_STATUS_NAMES = new Set<string>(DEFAULT_MDF_BOARD_HIDDEN_ORDER_STATUS_NAMES);
export type OrderStatusBoardVisualFlow = OrderStatusBoardType | 'cnc_today';
export type CncOrderSearchPeriod = '1d' | '1w' | '2w' | '1m';
export type CncCardDisplayMode = 'standard' | 'compact' | 'minimal' | 'screenshot';
export const DEFAULT_CNC_ORDER_SEARCH_PERIOD: CncOrderSearchPeriod = '1w';
export const DEFAULT_ORDER_STATUS_BOARD_SORT = {
  sortBy: 'priority',
  sortOrder: 'asc',
} as const;

export interface OrderStatusBoardSortPreference {
  sortBy: OrderStatusBoardSortBy;
  sortOrder: OrderStatusBoardSortOrder;
}

export const DEFAULT_MDF_ORDER_CARD_SORT: OrderStatusBoardSortPreference = {
  sortBy: 'orderNumber',
  sortOrder: 'asc',
};

export interface CncOrderMissingDetail {
  detailId: number;
  detailNumber: number | null;
  requiredQuantity: number;
  presentQuantity: number;
  missingQuantity: number;
}

export interface OrderStatusBoardViewState {
  view: OrderStatusBoardVisualFlow;
  search: string;
  onlyMyOrders: boolean;
  overdueOnly: boolean;
  showDone: boolean;
  plannedFrom?: string;
  plannedTo?: string;
  cncWorkday?: string;
  cncOrderSearchPeriod?: CncOrderSearchPeriod;
  cncOrderFilters: string[];
  cncCutFilters: string[];
  cncPlannedTodayOnly: boolean;
  cncCardKind?: 'order' | 'packet' | 'bazisCutSet' | 'bath';
  cncCardId?: string;
  hideEmpty: boolean;
  sortBy: OrderStatusBoardSortBy;
  sortOrder: OrderStatusBoardSortOrder;
}

export interface OrderStatusBoardViewStateOptions {
  cncTelegram?: boolean;
  defaultCncOrderSearchPeriod?: CncOrderSearchPeriod;
  defaultSort?: OrderStatusBoardSortPreference;
  fixedView?: OrderStatusBoardVisualFlow;
}

export function toggleCncCardStandardOverride(
  current: ReadonlySet<string>,
  cardKey: string,
): Set<string> {
  const next = new Set(current);
  if (next.has(cardKey)) {
    next.delete(cardKey);
  } else {
    next.add(cardKey);
  }
  return next;
}

export function isCncCardSummaryOnly(
  displayMode: CncCardDisplayMode,
  standardOverrides: ReadonlySet<string>,
  cardKey: string,
  forceStandard = false,
): boolean {
  if (forceStandard) return false;
  if (displayMode === 'minimal') return true;
  return displayMode === 'compact' && !standardOverrides.has(cardKey);
}

export function filterBoardColumns(
  board: OrderStatusBoardType,
  columns: OrderStatusBoardColumn[],
  showDone = false,
): OrderStatusBoardColumn[] {
  if (board === 'production') {
    if (showDone) return columns;
    return columns.filter((column) => !isDoneProductionStatus(column));
  }
  return columns.filter(
    (column) =>
      !COMPLETED_ORDER_STATUS_NAMES.has(
        column.status.name.trim().toLocaleLowerCase('ru-RU'),
      ),
  );
}

export function parseOrderStatusBoardViewState(
  params: URLSearchParams,
  options: OrderStatusBoardViewStateOptions = {},
): OrderStatusBoardViewState {
  const board = params.get('board') === 'production' ? 'production' : 'order';
  const routeView = options.cncTelegram && params.get('flow') === 'cnc' ? 'cnc_today' : board;
  const view = options.fixedView ?? routeView;
  const plannedFrom = dateOnly(params.get('plannedFrom'));
  const plannedTo = dateOnly(params.get('plannedTo'));
  const cncWorkday = dateOnly(params.get('date'));
  const defaultCncOrderSearchPeriod =
    options.defaultCncOrderSearchPeriod ?? DEFAULT_CNC_ORDER_SEARCH_PERIOD;
  const cncOrderSearchPeriod = view === 'cnc_today'
    ? parseMdfBoardPeriod(params.get('period')) ?? defaultCncOrderSearchPeriod
    : undefined;
  const sortByRaw = params.get('sort');
  const sortOrderRaw = params.get('direction');
  const sortBy = sortByRaw === null
    ? options.defaultSort?.sortBy ?? DEFAULT_ORDER_STATUS_BOARD_SORT.sortBy
    : parseOrderStatusBoardSortBy(sortByRaw) ?? DEFAULT_ORDER_STATUS_BOARD_SORT.sortBy;
  const sortOrder = sortOrderRaw === null
    ? options.defaultSort?.sortOrder ?? DEFAULT_ORDER_STATUS_BOARD_SORT.sortOrder
    : parseOrderStatusBoardSortOrder(sortOrderRaw) ?? DEFAULT_ORDER_STATUS_BOARD_SORT.sortOrder;
  return {
    view,
    search: params.get('q')?.trim() ?? '',
    onlyMyOrders: params.get('mine') === '1',
    overdueOnly: params.get('overdue') === '1',
    showDone: params.get('showDone') === '1',
    ...(plannedFrom ? { plannedFrom } : {}),
    ...(plannedTo ? { plannedTo } : {}),
    ...(cncWorkday ? { cncWorkday } : {}),
    ...(view === 'cnc_today' && cncOrderSearchPeriod ? { cncOrderSearchPeriod } : {}),
    cncOrderFilters: normalizeCncOrderFilterValues(params.getAll('order')),
    cncCutFilters: normalizeCncOrderFilterValues(params.getAll('cut')),
    cncPlannedTodayOnly: view === 'cnc_today' && params.get('plannedToday') === '1',
    ...(view === 'cnc_today' && isCncBoardCardKind(params.get('cardKind'))
      && params.get('cardId')?.trim()
      ? {
          cncCardKind: params.get('cardKind') as 'order' | 'packet' | 'bazisCutSet' | 'bath',
          cncCardId: params.get('cardId')!.trim(),
        }
      : {}),
    hideEmpty: params.get('hideEmpty') === '1',
    sortBy,
    sortOrder,
  };
}

function isCncBoardCardKind(value: string | null): value is 'order' | 'packet' | 'bazisCutSet' | 'bath' {
  return value === 'order' || value === 'packet' || value === 'bazisCutSet' || value === 'bath';
}

export function serializeOrderStatusBoardViewState(
  state: OrderStatusBoardViewState,
): URLSearchParams {
  const params = new URLSearchParams();
  if (state.view === 'cnc_today') {
    params.set('flow', 'cnc');
  } else if (state.view !== 'order') {
    params.set('board', state.view);
  }
  if (state.view === 'cnc_today' && state.cncCardKind && state.cncCardId) {
    params.set('cardKind', state.cncCardKind);
    params.set('cardId', state.cncCardId);
  }
  if (state.search.trim()) params.set('q', state.search.trim());
  if (state.onlyMyOrders) params.set('mine', '1');
  if (state.overdueOnly) params.set('overdue', '1');
  if (state.showDone) params.set('showDone', '1');
  if (state.plannedFrom) params.set('plannedFrom', state.plannedFrom);
  if (state.plannedTo) params.set('plannedTo', state.plannedTo);
  if (state.view === 'cnc_today' && state.cncWorkday) params.set('date', state.cncWorkday);
  if (state.view === 'cnc_today' && state.cncOrderSearchPeriod) {
    params.set('period', state.cncOrderSearchPeriod);
  }
  if (state.view === 'cnc_today') {
    for (const orderName of normalizeCncOrderFilterValues(state.cncOrderFilters)) {
      params.append('order', orderName);
    }
    for (const cutNumber of normalizeCncOrderFilterValues(state.cncCutFilters)) {
      params.append('cut', cutNumber);
    }
  }
  if (state.view === 'cnc_today' && state.cncPlannedTodayOnly) {
    params.set('plannedToday', '1');
  }
  if (state.hideEmpty) params.set('hideEmpty', '1');
  params.set('sort', state.sortBy);
  params.set('direction', state.sortOrder);
  return params;
}

export function buildOrderStatusBoardDatasetKey(
  params: URLSearchParams,
  state: Pick<
    OrderStatusBoardViewState,
    'view' | 'cncWorkday' | 'cncOrderSearchPeriod'
  >,
  defaultCncWorkday: string,
  defaultCncOrderSearchPeriod: CncOrderSearchPeriod = DEFAULT_CNC_ORDER_SEARCH_PERIOD,
): string {
  if (state.view === 'cnc_today') {
    const key = new URLSearchParams();
    key.set('flow', 'cnc');
    key.set('date', state.cncWorkday ?? defaultCncWorkday);
    key.set('period', state.cncOrderSearchPeriod ?? defaultCncOrderSearchPeriod);
    return key.toString();
  }
  return params.toString();
}

export function toOrderStatusBoardQuery(
  state: OrderStatusBoardViewState,
  override: Partial<Pick<OrderStatusBoardQuery, 'column' | 'cursor'>> = {},
): OrderStatusBoardQuery {
  return {
    board: state.view === 'production' ? 'production' : 'order',
    limit: 24,
    ...(state.search.trim() ? { search: state.search.trim() } : {}),
    onlyMyOrders: state.onlyMyOrders,
    overdueOnly: state.overdueOnly,
    ...(state.view === 'production' && state.showDone
      ? { includeDone: true }
      : {}),
    ...(state.plannedFrom ? { plannedFrom: state.plannedFrom } : {}),
    ...(state.plannedTo ? { plannedTo: state.plannedTo } : {}),
    sortBy: state.sortBy,
    sortOrder: state.sortOrder,
    ...override,
  };
}

function parseOrderStatusBoardSortBy(value: string): OrderStatusBoardSortBy | undefined {
  if (
    value === 'priority'
    || value === 'orderNumber'
    || value === 'plannedDate'
    || value === 'updatedAt'
  ) {
    return value;
  }
  return undefined;
}

function parseOrderStatusBoardSortOrder(value: string): OrderStatusBoardSortOrder | undefined {
  return value === 'asc' || value === 'desc' ? value : undefined;
}

// Search suggestions: only order numbers whose details are linked to a card
// (an ERP order id), never file names or unrecognised text from machine files.
export function buildCncOrderFilterOptions(
  columns: CncTelegramTodayColumn[],
): string[] {
  const orderNamesByKey = new Map<string, string>();
  for (const column of columns) {
    for (const packet of column.packets ?? []) {
      for (const item of packet.items) {
        if (isPositiveInteger(item.orderId ?? item.matchOrderId) && !item.orderDeleted) {
          addCncOrderFilterOption(orderNamesByKey, item.orderName);
        }
      }
    }
    for (const bath of column.baths ?? []) {
      for (const item of bath.items) {
        if (isPositiveInteger(item.orderId)) addCncOrderFilterOption(orderNamesByKey, item.orderName);
      }
    }
    for (const bazisCutSet of column.bazisCutSets ?? []) {
      for (const item of bazisCutSet.items) {
        if (isPositiveInteger(item.orderId) && !item.orderDeleted) {
          addCncOrderFilterOption(orderNamesByKey, item.orderName);
        }
      }
    }
  }
  return Array.from(orderNamesByKey.values()).sort(compareCncOrderNames);
}

type CncCutCard = CncTelegramPacket | CncTelegramBathCard | CncTelegramBazisCutSetCard;

export function cncPacketDisplayCutJobNumber(packet: CncTelegramPacket): string | null {
  const svgDisplayNumber = packet.svgCutJobDisplayNumber?.trim();
  if (svgDisplayNumber) return svgDisplayNumber.replace(/^[№#]\s*/, '');
  return packet.cuttingSequenceNo != null ? String(packet.cuttingSequenceNo) : null;
}

/** The cut number people read on the card; null when the card has none. */
function cncCardCutNumber(card: CncCutCard): string | null {
  if ('bathCardId' in card) return card.displayCutNumber?.trim() || null;
  if ('bazisCutSetId' in card) return `БР-${card.bazisCutSetId}`;
  return cncPacketDisplayCutJobNumber(card);
}

export function buildCncCutFilterOptions(columns: CncTelegramTodayColumn[]): string[] {
  const cutNumbersByKey = new Map<string, string>();
  for (const column of columns) {
    for (const card of [
      ...(column.packets ?? []), ...(column.baths ?? []), ...(column.bazisCutSets ?? []),
    ]) {
      addCncOrderFilterOption(cutNumbersByKey, cncCardCutNumber(card));
    }
  }
  return Array.from(cutNumbersByKey.values()).sort(compareCncOrderNames);
}

/** A choice in the search field: the value keeps an order and a cut with the same number apart. */
export interface CncSearchChoice {
  value: string;
  label?: string;
}

export function toCncSearchChoices(
  kind: 'order' | 'cut',
  numbers: readonly string[],
): Array<Required<CncSearchChoice>> {
  return numbers.map((number) => ({ value: `${kind}:${number}`, label: number }));
}

export function fromCncSearchChoices(
  choices: readonly CncSearchChoice[],
): Pick<OrderStatusBoardViewState, 'cncOrderFilters' | 'cncCutFilters'> {
  const isCut = (choice: CncSearchChoice) => choice.value.startsWith('cut:');
  // A number typed on the hybrid board is an order and has no kind in its value; the field may drop the label of a
  // choice that is not among its options.
  const numbers = (picked: readonly CncSearchChoice[]) => picked.map((choice) => choice.value.replace(/^(order|cut):/, ''));
  return {
    cncOrderFilters: numbers(choices.filter((choice) => !isCut(choice))),
    cncCutFilters: numbers(choices.filter(isCut)),
  };
}

/** Compares the typed text with the numbers only: a matching group heading would list its whole group. */
export function matchesCncSearchChoice(
  text: string,
  option?: { label: string; options?: unknown },
): boolean {
  return option != null && !option.options && option.label.toUpperCase().includes(text.toUpperCase());
}

/** A searched order matches its own items of a card, a searched cut matches its card with every item. */
function cncSearchMatcher(orderFilters: readonly string[], cutFilters: readonly string[]) {
  const orderKeys = cncOrderFilterKeys(orderFilters);
  const cutKeys = cncOrderFilterKeys(cutFilters);
  const cutMatches = (card: CncCutCard) =>
    cutKeys.has(normalizeCncOrderKey(cncCardCutNumber(card)));
  const orderMatches = (item: { orderName: string }) =>
    orderKeys.has(normalizeCncOrderKey(item.orderName));
  return {
    empty: orderKeys.size === 0 && cutKeys.size === 0,
    cutMatches,
    itemMatcher: (card: CncCutCard) => (cutMatches(card) ? () => true : orderMatches),
  };
}

export function filterCncTodayColumnsByOrders(
  columns: CncTelegramTodayColumn[],
  orderFilters: readonly string[],
  cutFilters: readonly string[] = [],
): CncTelegramTodayColumn[] {
  const search = cncSearchMatcher(orderFilters, cutFilters);
  if (search.empty) return columns;

  return filterCncColumnCards(columns, (card) =>
    search.cutMatches(card) || card.items.some(search.itemMatcher(card)));
}

/** Keeps the matching cards and recounts the columns. */
function filterCncColumnCards(
  columns: CncTelegramTodayColumn[],
  matches: (card: CncCutCard) => boolean,
): CncTelegramTodayColumn[] {
  return columns.map((column) => {
    const baths = (column.baths ?? []).filter(matches);
    const packets = (column.packets ?? []).filter(matches);
    const bazisCutSets = (column.bazisCutSets ?? []).filter(matches);
    const total = isCncBathColumnKey(column.key)
      ? baths.length
      : packets.length + bazisCutSets.length;
    return { ...column, baths, packets, bazisCutSets, total };
  });
}

export interface CncSearchedOrderItem {
  widthMm: number | null;
  heightMm: number | null;
  quantity: number;
}

// Items of the searched orders and every item of the searched cuts, across all cards of
// the column; other orders sharing a bath or machine file with a searched order are left
// out. Split by material: non-MDF files (cream cards) and non-MDF Bazis-cut positions
// are shown on the board but are not MDF work.
export function splitCncSearchedOrderItems(
  column: { key: CncTelegramTodayDisplayColumnKey } & Pick<CncTelegramTodayColumn, 'packets' | 'baths' | 'bazisCutSets'>,
  orderFilters: readonly string[],
  cutFilters: readonly string[] = [],
): { mdf: CncSearchedOrderItem[]; other: CncSearchedOrderItem[] } {
  const search = cncSearchMatcher(orderFilters, cutFilters);
  const mdf: CncSearchedOrderItem[] = [];
  const other: CncSearchedOrderItem[] = [];
  if (search.empty) return { mdf, other };
  if (isCncBathColumnKey(column.key)) {
    for (const bath of column.baths ?? []) mdf.push(...bath.items.filter(search.itemMatcher(bath)));
    return { mdf, other };
  }
  for (const packet of column.packets ?? []) {
    (cncPacketHasOtherMaterialMarker(packet) ? other : mdf)
      .push(...packet.items.filter(search.itemMatcher(packet)));
  }
  for (const set of column.bazisCutSets ?? []) {
    for (const item of set.items.filter(search.itemMatcher(set))) {
      (cncMaterialNameIsOther(item.materialName) ? other : mdf).push(item);
    }
  }
  return { mdf, other };
}

// A bath or machine file mixes details of many orders, so the order columns
// keep only the searched orders themselves, not every order sharing their cards.
// The orders of a searched cut come in `searchedOrderIds`; a cut without a known order has none.
export function filterCncOrderCardsByOrders(
  cards: readonly OrderStatusBoardCard[],
  orderFilters: readonly string[],
  searchedOrderIds: ReadonlySet<number> = new Set(),
): OrderStatusBoardCard[] {
  const orderKeys = cncOrderFilterKeys(orderFilters);
  return cards.filter((card) =>
    searchedOrderIds.has(card.orderId)
    || orderKeys.has(normalizeCncOrderKey(card.orderName))
    || orderKeys.has(normalizeCncOrderKey(card.fullNumber)));
}

// Order ids of the items whose stored order name matches the search: a card keeps the
// order name it was made with, so a renamed order is still found by its id. Only the
// matching items count, never the other orders sharing a bath or machine file.
// A searched cut gives the orders of all its items.
export function collectCncSearchedOrderIds(
  columns: readonly Pick<CncTelegramTodayColumn, 'packets' | 'baths' | 'bazisCutSets'>[],
  orderFilters: readonly string[],
  cutFilters: readonly string[] = [],
): Set<number> {
  const search = cncSearchMatcher(orderFilters, cutFilters);
  const orderIds = new Set<number>();
  if (search.empty) return orderIds;
  for (const column of columns) {
    for (const packet of column.packets ?? []) {
      for (const item of packet.items.filter(search.itemMatcher(packet))) {
        addCncOrderId(orderIds, item.orderId ?? item.matchOrderId);
      }
    }
    for (const bath of column.baths ?? []) {
      for (const item of bath.items.filter(search.itemMatcher(bath))) addCncOrderId(orderIds, item.orderId);
    }
    for (const set of column.bazisCutSets ?? []) {
      for (const item of set.items.filter(search.itemMatcher(set))) addCncOrderId(orderIds, item.orderId);
    }
  }
  return orderIds;
}

export function filterCncOrderCardsByPlannedOrderDate(
  cards: readonly OrderStatusBoardCard[],
  plannedDate: string,
): OrderStatusBoardCard[] {
  const plannedDateOnly = dateOnlyPrefix(plannedDate);
  if (!plannedDateOnly) return [...cards];
  return cards.filter((card) =>
    dateOnlyPrefix(card.plannedCompletionDate) === plannedDateOnly);
}

export function filterCncTodayColumnsByPlannedOrderDate(
  columns: CncTelegramTodayColumn[],
  orderCards: readonly OrderStatusBoardCard[],
  plannedDate: string,
): CncTelegramTodayColumn[] {
  const plannedDateOnly = dateOnlyPrefix(plannedDate);
  if (!plannedDateOnly) return columns;
  const matcher = buildCncPlannedOrderMatcher(orderCards, plannedDateOnly);

  return filterCncColumnCards(columns, (card) =>
    card.items.some((item: { orderName: string; orderId: number | null; matchOrderId?: number | null }) =>
      cncItemMatchesPlannedOrder(matcher, item.orderName, item.orderId, item.matchOrderId)));
}

// `search`: a bath found by its cut number looks for its files on the whole board (the search leaves none in
// `columns`), a bath found by an order only among the files of the searched orders.
export function filterCncBathColumnsByMachineOrderMatches(
  columns: CncTelegramTodayColumn[],
  preservedBathCardId?: string,
  search?: { board: CncTelegramTodayColumn[]; orderFilters: readonly string[]; cutFilters: readonly string[] },
): CncTelegramTodayColumn[] {
  const orderSearchKeys = collectCncMachineOrderKeys(
    search ? filterCncTodayColumnsByOrders(columns, search.orderFilters) : columns,
  );
  const boardKeys = search?.cutFilters.length ? collectCncMachineOrderKeys(search.board) : orderSearchKeys;
  const { cutMatches } = cncSearchMatcher([], search?.cutFilters ?? []);

  return columns.map((column) => {
    if (!isCncBathColumnKey(column.key)) return column;
    const baths = (column.baths ?? []).filter((bath) =>
      bath.bathCardId === preservedBathCardId
      || bath.forced === true
      || bath.items.some((item) => (cutMatches(bath) ? boardKeys : orderSearchKeys)
        .has(normalizeCncOrderKey(item.orderName))),
    );
    return { ...column, baths, total: baths.length };
  });
}

function collectCncMachineOrderKeys(columns: CncTelegramTodayColumn[]): Set<string> {
  const machineOrderKeys = new Set<string>();
  for (const column of columns) {
    if (
      column.key !== 'parsed'
      && column.key !== 'completed'
      && column.key !== 'completed_laminated'
    ) continue;
    for (const packet of column.packets ?? []) {
      for (const item of packet.items) {
        const key = normalizeCncOrderKey(item.orderName);
        if (key) machineOrderKeys.add(key);
      }
    }
    for (const bazisCutSet of column.bazisCutSets ?? []) {
      for (const item of bazisCutSet.items) {
        const key = normalizeCncOrderKey(item.orderName);
        if (key) machineOrderKeys.add(key);
      }
    }
  }

  return machineOrderKeys;
}

/** Shared identity rules for progress, raw counters and allocation diagnostics. */
export function indexCncOrderComposition(card: OrderStatusBoardCard) {
  const byId = new Map<number, OrderStatusBoardCard['details'][number]>();
  const unidentified: OrderStatusBoardCard['details'] = [];
  for (const detail of card.details ?? []) {
    const id = positiveIntegerOrNull(detail.detailId);
    if (id === null) {
      unidentified.push(detail);
      continue;
    }
    const previous = byId.get(id);
    if (!previous || nonNegativeInteger(detail.quantity) > nonNegativeInteger(previous.quantity)) {
      byId.set(id, detail);
    }
  }
  const details = [...byId.values(), ...unidentified];
  const numberCounts = new Map<number, number>();
  for (const detail of details) {
    const number = positiveIntegerOrNull(detail.detailNumber);
    if (number !== null) numberCounts.set(number, (numberCounts.get(number) ?? 0) + 1);
  }
  return { details, numberCounts };
}

export function cncOrderDetailSourceKeys(
  detail: OrderStatusBoardCard['details'][number],
  numberCounts: ReadonlyMap<number, number>,
): string[] {
  const id = positiveIntegerOrNull(detail.detailId);
  if (id === null) return [];
  const keys = [`id:${id}`];
  const number = positiveIntegerOrNull(detail.detailNumber);
  if (number !== null && numberCounts.get(number) === 1) keys.push(`number:${number}`);
  return keys;
}

export function buildCncOrderMissingDetails(
  cards: readonly OrderStatusBoardCard[],
  columns: readonly CncTelegramTodayColumn[],
  historicalSources: readonly CncHistoricalReadinessSource[] = [],
): Map<number, CncOrderMissingDetail[]> {
  const orderIdByOrderKey = new Map<string, number>();
  const ambiguousOrderKeys = new Set<string>();
  for (const card of cards) {
    const orderKey = normalizeCncOrderKey(card.orderName);
    if (!orderKey || ambiguousOrderKeys.has(orderKey)) continue;
    if (orderIdByOrderKey.has(orderKey) && orderIdByOrderKey.get(orderKey) !== card.orderId) {
      orderIdByOrderKey.delete(orderKey);
      ambiguousOrderKeys.add(orderKey);
    } else {
      orderIdByOrderKey.set(orderKey, card.orderId);
    }
  }

  const cncQuantities = new Map<number, Map<string, number>>();
  const basisQuantities = new Map<number, Map<string, number>>();
  const addPresentQuantity = (
    quantities: Map<number, Map<string, number>>,
    orderId: number | null | undefined,
    orderName: string | null | undefined,
    detailId: number | null | undefined,
    detailNumber: number | null | undefined,
    quantity: number,
  ) => {
    const resolvedOrderId = resolveCncOrderId(orderId, orderName, orderIdByOrderKey);
    if (resolvedOrderId === null) return;
    const safeQuantity = nonNegativeInteger(quantity);
    if (safeQuantity <= 0) return;
    const safeDetailId = positiveIntegerOrNull(detailId);
    if (safeDetailId !== null) {
      addNestedQuantity(quantities, resolvedOrderId, `id:${safeDetailId}`, safeQuantity);
      return;
    }
    const safeDetailNumber = positiveIntegerOrNull(detailNumber);
    if (safeDetailNumber !== null) {
      addNestedQuantity(quantities, resolvedOrderId, `number:${safeDetailNumber}`, safeQuantity);
    }
  };

  for (const column of columns) {
    for (const packet of column.packets ?? []) {
      if (packet.rework || !cncPacketCountsForMdfReadiness(packet)) continue;
      for (const item of packet.items) {
        addPresentQuantity(
          cncQuantities,
          item.matchOrderId ?? item.orderId,
          item.orderName,
          item.matchDetailId,
          item.detailNumber,
          item.quantity,
        );
      }
    }
    for (const bazisCutSet of column.bazisCutSets ?? []) {
      for (const item of bazisCutSet.items) {
        if (!cncMaterialNameIsMdf(item.materialName)) continue;
        addPresentQuantity(
          basisQuantities,
          item.orderId,
          item.orderName,
          item.detailId,
          item.detailNumber,
          item.quantity,
        );
      }
    }
  }

  const seen = new Set(columns.flatMap(column => [
    ...column.packets.map(card => `packet:${card.packetId}`),
    ...(column.bazisCutSets ?? []).map(card => `bazisCutSet:${card.bazisCutSetId}`),
  ]));
  for (const source of historicalSources) {
    const key = `${source.kind}:${source.cardId}`;
    if (source.kind === 'bath' || seen.has(key)) continue;
    seen.add(key);
    for (const item of source.items) addPresentQuantity(
      source.kind === 'packet' ? cncQuantities : basisQuantities,
      item.orderId, null, item.detailId, item.detailNumber, item.quantity,
    );
  }

  const result = new Map<number, CncOrderMissingDetail[]>();
  for (const card of cards) {
    const cnc = cncQuantities.get(card.orderId);
    const basis = basisQuantities.get(card.orderId);
    const { details, numberCounts } = indexCncOrderComposition(card);
    const missing = details.flatMap((detail): CncOrderMissingDetail[] => {
      const requiredQuantity = nonNegativeInteger(detail.quantity);
      if (requiredQuantity <= 0) return [];
      // its production status already proves it cut (or later): not missing, even without a file on the board
      if (detail.statusCut === true || detail.statusRolled === true) return [];
      const keys = cncOrderDetailSourceKeys(detail, numberCounts);
      const allocated = keys.reduce(
        (sum, key) => sum + (cnc?.get(key) ?? 0) + (basis?.get(key) ?? 0),
        0,
      );
      const presentQuantity = Math.min(
        requiredQuantity,
        allocated,
      );
      const missingQuantity = requiredQuantity - presentQuantity;
      if (missingQuantity <= 0) return [];
      return [{
        detailId: detail.detailId,
        detailNumber: detail.detailNumber,
        requiredQuantity,
        presentQuantity,
        missingQuantity,
      }];
    }).sort(compareCncMissingDetails);

    if (missing.length > 0) result.set(card.orderId, missing);
  }
  return result;
}

export function isCncOrderHiddenFromMdfBoard(
  card: Pick<OrderStatusBoardCard, 'orderStatusId' | 'orderStatusName' | 'orderStatusIssuedOrLater'>,
  hiddenOrderStatusIds?: ReadonlySet<number>,
): boolean {
  return hiddenOrderStatusIds
    ? isPositiveInteger(card.orderStatusId) && hiddenOrderStatusIds.has(card.orderStatusId)
    : card.orderStatusIssuedOrLater === true
      || MDF_HIDDEN_ORDER_STATUS_NAMES.has(normalizeStatusName(card.orderStatusName));
}

export function resolveMdfBoardHiddenOrderStatusIds(
  setting: MdfBoardHiddenStatusesSetting | null | undefined,
): Set<number> | undefined {
  if (!setting || !Array.isArray(setting.orderStatusIds)) return undefined;
  return new Set(normalizePositiveIntegerArray(setting.orderStatusIds));
}

export function resolveDefaultMdfBoardHiddenOrderStatusIds(
  statuses: readonly {
    id: number;
    name: string;
    sortOrder?: number | null;
  }[],
): number[] {
  const issuedSortOrders = statuses
    .filter((status) => normalizeStatusName(status.name) === 'выдан')
    .map((status) => status.sortOrder)
    .filter((sortOrder): sortOrder is number =>
      typeof sortOrder === 'number' && Number.isFinite(sortOrder));
  const issuedSortOrder = issuedSortOrders.length > 0 ? Math.min(...issuedSortOrders) : null;

  return normalizePositiveIntegerArray(
    statuses
      .filter((status) => {
        if (
          issuedSortOrder !== null
          && typeof status.sortOrder === 'number'
          && Number.isFinite(status.sortOrder)
        ) {
          return status.sortOrder >= issuedSortOrder;
        }
        return MDF_HIDDEN_ORDER_STATUS_NAMES.has(normalizeStatusName(status.name));
      })
      .map((status) => status.id),
  );
}

export function normalizeMdfBoardHiddenCardRules(
  setting: MdfBoardHiddenStatusesSetting | null | undefined,
  fallbackOrderStatusIds: readonly unknown[] = [],
): MdfBoardHiddenCardRule[] {
  const rules = Array.isArray(setting?.cardRules) ? setting.cardRules : [];
  const fallback = normalizePositiveIntegerArray(fallbackOrderStatusIds);
  return MDF_BOARD_HIDDEN_CARD_KINDS.map((cardKind) => {
    const rule = rules.find((candidate) => candidate?.cardKind === cardKind);
    return {
      cardKind,
      orderStatusIds: normalizePositiveIntegerArray(rule?.orderStatusIds ?? fallback),
    };
  });
}

export function applyMdfBoardHiddenCardRulesToColumns(
  columns: CncTelegramTodayColumn[],
  orderCards: readonly OrderStatusBoardCard[],
  setting: MdfBoardHiddenStatusesSetting | null | undefined,
  legacyHiddenOrderStatusIds?: ReadonlySet<number>,
  resolvePacketSourceColumn?: (
    packet: CncTelegramPacket,
    sourceColumn: CncTelegramTodayColumn['key'],
  ) => CncTelegramTodayColumn['key'],
): CncTelegramTodayColumn[] {
  const isHidden = buildMdfHiddenOrderRule(setting, legacyHiddenOrderStatusIds);
  const orderCardById = new Map(orderCards.map((card) => [card.orderId, card]));
  const allOrdersHidden = (kind: MdfBoardHiddenCardKind, orderIds: readonly number[]) =>
    orderIds.length > 0 && orderIds.every((orderId) => {
      const card = orderCardById.get(orderId);
      return card !== undefined && isHidden(kind, card);
    });

  const byKey = new Map<CncTelegramTodayColumn['key'], CncTelegramTodayColumn>();
  const ensureColumn = (key: CncTelegramTodayColumn['key']): CncTelegramTodayColumn => {
    const existing = byKey.get(key);
    if (existing) return existing;
    const source = columns.find((column) => column.key === key);
    const next: CncTelegramTodayColumn = {
      key,
      title: source?.title ?? MDF_BOARD_HIDDEN_COLUMN_TITLES[key] ?? key,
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
      const target = resolvePacketSourceColumn?.(packet, column.key) ?? column.key;
      ensureColumn(target).packets.push(packet);
    }

    for (const bazisCutSet of column.bazisCutSets ?? []) {
      const target = allOrdersHidden('bazisCutSet', collectBazisCutSetOrderIds(bazisCutSet))
        ? 'completed_laminated'
        : column.key;
      ensureColumn(target).bazisCutSets?.push(bazisCutSet);
    }

    for (const bath of column.baths) {
      const target = allOrdersHidden('bath', collectBathOrderIds(bath))
        ? 'completed_baths'
        : column.key;
      ensureColumn(target).baths.push(bath);
    }
  }

  return Array.from(byKey.values()).map((column) => {
    const baths = column.baths ?? [];
    const packets = column.packets ?? [];
    const bazisCutSets = column.bazisCutSets ?? [];
    return {
      ...column,
      packets,
      baths,
      bazisCutSets,
      total: isCncBathColumnKey(column.key)
        ? baths.length
        : packets.length + bazisCutSets.length,
    };
  });
}

export function applyMdfHiddenRulesToReadinessSources(
  sources: readonly CncHistoricalReadinessSource[],
  cards: readonly OrderStatusBoardCard[],
  setting: MdfBoardHiddenStatusesSetting | null | undefined,
): CncHistoricalReadinessSource[] {
  const current = new Map(cards.map(card => [card.orderId, card]));
  const isHidden = buildMdfHiddenOrderRule(setting, resolveMdfBoardHiddenOrderStatusIds(setting));
  return sources.map((source) => {
    const { kind, linkedOrders } = source;
    if (kind === 'packet') return source;
    const allOrdersHidden = linkedOrders.length > 0 && linkedOrders.every((linked) =>
      isPositiveInteger(linked.orderId) && isHidden(kind, current.get(linked.orderId) ?? linked));
    return allOrdersHidden
      ? { ...source, column: kind === 'bath' ? 'completed_baths' : 'completed_laminated' }
      : source;
  });
}

/** Is one order hidden for this card kind: by the card rules when they are set, else by its order status. */
function buildMdfHiddenOrderRule(
  setting: MdfBoardHiddenStatusesSetting | null | undefined,
  hiddenOrderStatusIds: ReadonlySet<number> | undefined,
): (kind: MdfBoardHiddenCardKind, order: Parameters<typeof isCncOrderHiddenFromMdfBoard>[0]) => boolean {
  if (!Array.isArray(setting?.cardRules)) {
    return (_kind, order) => isCncOrderHiddenFromMdfBoard(order, hiddenOrderStatusIds);
  }
  const statusIdsByKind = new Map(
    normalizeMdfBoardHiddenCardRules(setting).map((rule) => [rule.cardKind, new Set(rule.orderStatusIds)]),
  );
  return (kind, order) =>
    isPositiveInteger(order.orderStatusId) && statusIdsByKind.get(kind)?.has(order.orderStatusId) === true;
}

function collectBazisCutSetOrderIds(bazisCutSet: CncTelegramBazisCutSetCard): number[] {
  const orderIds = bazisCutSet.items.map((item) => item.orderId);
  return orderIds.every(isPositiveInteger) ? normalizePositiveIntegerArray(orderIds) : [];
}

function collectBathOrderIds(bath: CncTelegramBathCard): number[] {
  if (bath.compositionComplete === false) return [];
  const orderIds = bath.items.map((item) => item.orderId);
  return orderIds.every(isPositiveInteger) ? normalizePositiveIntegerArray(orderIds) : [];
}

export function collectCncOrderIds(columns: CncTelegramTodayColumn[]): number[] {
  const orderIds = new Set<number>();
  for (const column of columns) {
    for (const packet of column.packets ?? []) {
      for (const item of packet.items) {
        addCncOrderId(orderIds, item.orderId ?? item.matchOrderId);
      }
    }
    for (const bath of column.baths ?? []) {
      for (const item of bath.items) {
        addCncOrderId(orderIds, item.orderId);
      }
    }
    for (const bazisCutSet of column.bazisCutSets ?? []) {
      for (const item of bazisCutSet.items) {
        addCncOrderId(orderIds, item.orderId);
      }
    }
  }
  return Array.from(orderIds).sort((left, right) => left - right);
}

/** Orders with MDF work on the board, or work not proven non-MDF (a rework file, an unknown material, any bath).
 * An order on the board outside this set reaches it only through proven non-MDF work (a cream file, non-MDF Базис
 * rows): its card shows «Без МДФ» instead of MDF counters. */
export function collectCncMdfOrderIds(columns: CncTelegramTodayColumn[]): number[] {
  return collectCncOrderIds(columns.map((column) => ({
    ...column,
    packets: (column.packets ?? []).filter((packet) => !cncPacketHasOtherMaterialMarker(packet)),
    bazisCutSets: (column.bazisCutSets ?? []).map((set) => ({
      ...set,
      items: set.items.filter((item) => !cncMaterialNameIsOther(item.materialName)),
    })),
  })));
}

export function buildCncOrderSearchDateRange(
  workday: string,
  period: CncOrderSearchPeriod | undefined,
): { dateFrom: string; dateTo: string; days: number } {
  const days = mdfBoardPeriodDays(period ?? DEFAULT_CNC_ORDER_SEARCH_PERIOD);
  return {
    dateFrom: subtractDateOnlyDays(workday, days - 1),
    dateTo: workday,
    days,
  };
}

/** The period the engine snapshot is read for. On the MDF board route (`fixedView === 'cnc_today'`), while it is
 * hidden or shown before its opening sync has put the period into the URL (and no card link pins the URL), the period
 * it opens with (the one App's warm-up read); otherwise — and always on other routes, which have no opening sync —
 * the URL's. */
export function mdfBoardQueryPeriod(input: {
  mdfBoardRoute: boolean;
  shownAndSynced: boolean;
  cardLink: boolean;
  stored: CncOrderSearchPeriod | null;
  current: CncOrderSearchPeriod | undefined;
  plannedTodayOnly: boolean;
}): CncOrderSearchPeriod | undefined {
  return input.mdfBoardRoute && !input.shownAndSynced && !input.cardLink
    ? mdfOpeningPeriod(input.stored, input.current, input.plannedTodayOnly)
    : input.current;
}

function addCncOrderId(target: Set<number>, value: number | null | undefined): void {
  if (isPositiveInteger(value)) target.add(value);
}

function isDoneProductionStatus(column: OrderStatusBoardColumn): boolean {
  const name = column.status.name.trim().toLocaleLowerCase('en-US');
  const code = column.status.code?.trim().toLocaleLowerCase('en-US') ?? '';
  return (
    name === 'done'
    || name === 'завершено'
    || /^(?:done|zaversheno)(?:_|$)/.test(code)
  );
}

export type MergeColumnPageResult =
  | { kind: 'applied'; board: OrderStatusBoardResponse }
  | { kind: 'discarded'; board: OrderStatusBoardResponse }
  | { kind: 'anomaly'; board: OrderStatusBoardResponse };

export function mergeOrderStatusBoardColumnPage(
  current: OrderStatusBoardResponse,
  incoming: OrderStatusBoardResponse,
  expectedFilterKey: string,
): MergeColumnPageResult {
  if (
    current.board !== incoming.board ||
    current.filterKey !== expectedFilterKey ||
    incoming.filterKey !== expectedFilterKey
  ) {
    return { kind: 'discarded', board: current };
  }
  if (incoming.columns.length !== 1) {
    return { kind: 'anomaly', board: current };
  }

  const page = incoming.columns[0]!;
  const target = current.columns.find((column) => column.key === page.key);
  if (!target) {
    return { kind: 'anomaly', board: current };
  }

  const incomingIds = new Set(page.cards.map((card) => card.orderId));
  const columns = current.columns.map((column) => {
    if (column.key !== page.key) {
      return {
        ...column,
        cards: column.cards.filter((card) => !incomingIds.has(card.orderId)),
      };
    }

    const cards = new Map(column.cards.map((card) => [card.orderId, card]));
    for (const card of page.cards) cards.set(card.orderId, card);
    const mergedCards = Array.from(cards.values());
    if (page.total < mergedCards.length) {
      return null;
    }
    return {
      ...column,
      status: page.status,
      total: page.total,
      cards: mergedCards,
      nextCursor: page.nextCursor,
    };
  });

  if (columns.some((column) => column === null)) {
    return { kind: 'anomaly', board: current };
  }

  const seen = new Set<number>();
  for (const column of columns) {
    for (const card of column!.cards) {
      if (seen.has(card.orderId)) {
        return { kind: 'anomaly', board: current };
      }
      seen.add(card.orderId);
    }
  }

  return {
    kind: 'applied',
    board: {
      ...current,
      generatedAt: incoming.generatedAt,
      columns: columns as OrderStatusBoardResponse['columns'],
    },
  };
}

function dateOnly(value: string | null): string | undefined {
  if (
    !value ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    value.startsWith('0000-')
  ) {
    return undefined;
  }
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(timestamp) &&
    new Date(timestamp).toISOString().slice(0, 10) === value
    ? value
    : undefined;
}

function subtractDateOnlyDays(value: string, days: number): string {
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

function dateOnlyPrefix(value: string | null | undefined): string | undefined {
  const match = value?.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? dateOnly(match[1] ?? null) : undefined;
}

interface CncPlannedOrderMatcher {
  orderIds: Set<number>;
  orderKeys: Set<string>;
}

function buildCncPlannedOrderMatcher(
  cards: readonly OrderStatusBoardCard[],
  plannedDate: string,
): CncPlannedOrderMatcher {
  const orderIds = new Set<number>();
  const orderKeys = new Set<string>();
  for (const card of cards) {
    if (dateOnlyPrefix(card.plannedCompletionDate) !== plannedDate) continue;
    if (isPositiveInteger(card.orderId)) orderIds.add(card.orderId);
    addCncPlannedOrderKey(orderKeys, card.orderName);
    addCncPlannedOrderKey(orderKeys, card.fullNumber);
  }
  return { orderIds, orderKeys };
}

function cncItemMatchesPlannedOrder(
  matcher: CncPlannedOrderMatcher,
  orderName: string | null | undefined,
  ...orderIds: Array<number | null | undefined>
): boolean {
  for (const orderId of orderIds) {
    if (isPositiveInteger(orderId) && matcher.orderIds.has(orderId)) return true;
  }
  const orderKey = normalizeCncOrderKey(orderName);
  return Boolean(orderKey && matcher.orderKeys.has(orderKey));
}

function addCncPlannedOrderKey(target: Set<string>, value: string | null | undefined): void {
  const orderKey = normalizeCncOrderKey(value);
  if (orderKey) target.add(orderKey);
}

function normalizeCncOrderKey(value: string | null | undefined): string {
  return (value ?? '').trim().toLocaleLowerCase('ru-RU');
}

function normalizeStatusName(value: string | null | undefined): string {
  return (value ?? '').trim().toLocaleLowerCase('ru-RU');
}

function normalizePositiveIntegerArray(value: readonly unknown[]): number[] {
  const ids = new Set<number>();
  for (const item of value) {
    const numeric = typeof item === 'number' ? item : Number(item);
    if (Number.isInteger(numeric) && numeric > 0) ids.add(numeric);
  }
  return Array.from(ids).sort((left, right) => left - right);
}

function isPositiveInteger(value: number | null | undefined): value is number {
  return Number.isInteger(value) && Number(value) > 0;
}

export function positiveIntegerOrNull(value: number | null | undefined): number | null {
  return isPositiveInteger(value) ? value : null;
}

export function nonNegativeInteger(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

function resolveCncOrderId(
  orderId: number | null | undefined,
  orderName: string | null | undefined,
  orderIdByOrderKey: ReadonlyMap<string, number>,
): number | null {
  const safeOrderId = positiveIntegerOrNull(orderId);
  if (safeOrderId !== null) return safeOrderId;
  const orderKey = normalizeCncOrderKey(orderName);
  return orderKey ? orderIdByOrderKey.get(orderKey) ?? null : null;
}

function addNestedQuantity(
  map: Map<number, Map<string, number>>,
  orderId: number,
  itemKey: string,
  quantity: number,
): void {
  let orderMap = map.get(orderId);
  if (!orderMap) {
    orderMap = new Map();
    map.set(orderId, orderMap);
  }
  orderMap.set(itemKey, (orderMap.get(itemKey) ?? 0) + quantity);
}

function compareCncMissingDetails(
  left: CncOrderMissingDetail,
  right: CncOrderMissingDetail,
): number {
  if (left.detailNumber !== null && right.detailNumber !== null) {
    return left.detailNumber - right.detailNumber || left.detailId - right.detailId;
  }
  if (left.detailNumber !== null) return -1;
  if (right.detailNumber !== null) return 1;
  return left.detailId - right.detailId;
}

function cncOrderFilterKeys(orderFilters: readonly string[]): Set<string> {
  return new Set(normalizeCncOrderFilterValues(orderFilters).map(normalizeCncOrderKey));
}

function normalizeCncOrderFilterValues(values: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const rawValue of values) {
    for (const part of rawValue.split(',')) {
      const value = part.trim();
      const key = normalizeCncOrderKey(value);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      result.push(value);
    }
  }
  return result;
}

function addCncOrderFilterOption(
  orderNamesByKey: Map<string, string>,
  value: string | null | undefined,
) {
  const orderName = (value ?? '').trim();
  const orderKey = normalizeCncOrderKey(orderName);
  if (!orderKey || orderNamesByKey.has(orderKey)) return;
  orderNamesByKey.set(orderKey, orderName);
}

function compareCncOrderNames(a: string, b: string): number {
  return a.localeCompare(b, 'ru-RU', {
    numeric: true,
    sensitivity: 'base',
  });
}
