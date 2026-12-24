// Behaviour of the rendered board page (real page logic, mocked API client, fake timers).
// The layout, focus and the drop of a dragged card need a browser and are not checked here.
import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/apiError';
import type {
  CncTelegramBathCard, CncTelegramBazisCutSetCard, CncTelegramPacket, CncTelegramTodayColumn, CncTelegramTodayResponse,
} from '../../api/types/cncTelegramApi.types';
import type { OrderStatusBoardCard, OrderStatusBoardResponse } from '../../api/types/orderStatusBoardApi.types';
import { subscribeReworkStart, type ReworkStartRequest } from '../orders/components/rework/reworkStartRequests';
import { mdfPrint } from './mdfPrint/mdfPrintStore';
import { MdfWorkBoardPage, OrderStatusBoardPage, prefetchMdfOrderStatusBoard } from './OrderStatusBoardPage';

const auth = vi.hoisted(() => ({ generation: 1, listeners: new Set<() => void>(), permissions: [] as string[] }));
const api = vi.hoisted(() => ({
  today: vi.fn(),
  moves: vi.fn(),
  upsertMove: vi.fn(),
  engineMode: vi.fn(),
  mdfOrders: vi.fn(),
  prefetchMdfOrders: vi.fn(),
  hasPrefetchedOrders: vi.fn(),
  orderBoard: vi.fn(),
  changeOrderStatus: vi.fn(),
  dropToday: vi.fn(),
  dropOrders: vi.fn(),
  http: vi.fn(),
}));
const columnPreferences = vi.hoisted(() => ({
  settings: { hidden: [] as string[], order: [] as string[] }, saveSettings: async () => undefined,
}));
const flags = vi.hoisted(() => ({ cncTelegram: true, useBackendProductionActions: true, mdfBathDuplicates: false }));
const rework = vi.hoisted(() => ({ ready: true, ids: new Set<number>(), explainNotReady: vi.fn() }));
const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() }));

vi.mock('../../api/authSession', () => ({
  authSession: {
    getUser: () => ({ id: 7, role: 'admin', permissions: auth.permissions }),
    getSessionGeneration: () => auth.generation,
    subscribe: (listener: () => void) => {
      auth.listeners.add(listener);
      return () => auth.listeners.delete(listener);
    },
    subscribeBeforeClear: () => () => undefined,
  },
}));
vi.mock('../../api/httpClient', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/httpClient')>();
  return { ...original, httpClient: { ...original.httpClient, get: api.http } };
});
vi.mock('../../api/cncTelegramApi', () => ({
  cncTelegramApi: { consumePrefetchedToday: api.today, dropPrefetchedToday: api.dropToday },
}));
// the MDF engine is switched off: the board shows the legacy cards
vi.mock('../../api/mdfCorrectionApi', async (importOriginal) => ({
  ...await importOriginal<object>(),
  mdfCorrectionApi: { getEngineMode: api.engineMode },
}));
vi.mock('../../api/mdfPublishedApi', () => ({
  mdfPublishedApi: { get: async () => { throw new Error('the engine is off'); } },
}));
vi.mock('../../api/orderStatusBoardApi', () => ({
  orderStatusBoardApi: {
    get: api.orderBoard,
    hasPrefetchedGet: api.hasPrefetchedOrders,
    prefetchGet: api.prefetchMdfOrders,
    consumePrefetchedGet: api.mdfOrders,
    dropPrefetched: api.dropOrders,
    listMdfManualMoves: api.moves,
    upsertMdfManualMove: api.upsertMove,
  },
}));
vi.mock('../../api/productionActionsApi', async (importOriginal) => ({
  ...await importOriginal<object>(),
  createProductionActionIdempotencyKey: (prefix: string) => `${prefix}:key`,
  productionActionsApi: { changeOrderStatus: api.changeOrderStatus },
}));
vi.mock('../../config/featureFlags', () => ({ featureFlags: flags }));
vi.mock('../../hooks/useAppSettings', async (importOriginal) => {
  const settings = { getSetting: () => undefined, refetch: async () => undefined, isLoading: false };
  return { ...await importOriginal<object>(), useAppSettings: () => settings };
});
vi.mock('../../hooks/useOrderFinancialVisibility', () => ({ useOrderFinancialVisibility: () => false }));
vi.mock('../../hooks/useDeviceTier', () => ({ useCoarsePointer: () => false }));
vi.mock('../calendar/hooks/useOrderStatuses', () => {
  const statuses = {
    orderStatuses: [{ id: 1, name: 'Новый' }, { id: 2, name: 'В производстве' }, { id: 3, name: 'Готов к выдаче' }],
    isLoading: false,
  };
  return { useOrderStatuses: () => statuses };
});
vi.mock('../orders/components/rework/useReworkOrderStatusIds', () => ({ useReworkOrderStatusIds: () => rework }));
vi.mock('../orders/components/tables/OrderDetailColumnSettings', () => ({
  useOrderDetailColumnPreferences: () => columnPreferences,
}));
vi.mock('../../ui-variant/UiVariantProvider', () => ({ useOptionalUiVariant: () => ({ variant: 'workbench' }) }));
vi.mock('../../ui-operational/OperationalPrimitives', () => ({
  useOperationalUi: () => false,
  OperationalPageHeader: 'header',
}));
vi.mock('./MdfProductionReturnDialog', async (importOriginal) => ({
  ...await importOriginal<object>(),
  MdfProductionReturnDialog: 'mock-return-dialog',
}));
vi.mock('./MdfBathDuplicatesDialog', async (importOriginal) => ({
  ...await importOriginal<object>(),
  MdfBathDuplicatesDialog: 'mock-duplicates-dialog',
}));
vi.mock('./mdfPrint/MdfPrintDialog', () => ({ MdfPrintDialog: () => null }));
vi.mock('./MdfBoardHistoryPanel', async () => {
  const { createElement, useState } = await vi.importActual<typeof React>('react');
  let mounts = 0;
  return { MdfBoardHistoryPanel: (props: object) => {
    const [mount] = useState(() => { mounts += 1; return mounts; }); // the search and the history live in the panel
    return createElement('mock-history-panel', { ...props, mount });
  } };
});
vi.mock('./StatusBoardColumnSettings', () => ({
  StatusBoardColumnSettingsButton: ({ extraContent }: { extraContent?: React.ReactNode }) => extraContent ?? null,
}));
vi.mock('../../ui/tooltipDelay', () => ({
  Tooltip: ({ children }: React.PropsWithChildren) => children,
  Popover: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock('../../ui/Segmented', () => ({ Segmented: () => null }));
// the hidden print sheet of the compact views goes to the document body
vi.mock('react-dom', async (importOriginal) => ({ ...await importOriginal<object>(), createPortal: () => null }));
vi.mock('react-dnd', () => ({
  DndProvider: ({ children }: React.PropsWithChildren) => children,
  useDrag: () => [{ isDragging: false }, () => undefined, () => undefined],
  useDrop: () => [{ isOver: false, canDrop: false }, () => undefined],
  useDragLayer: () => ({ isDragging: false, item: null, itemType: null, offset: null }),
}));
vi.mock('react-dnd-touch-backend', () => ({ TouchBackend: {} }));
vi.mock('antd', () => ({
  Alert: 'mock-alert', Badge: 'span', Button: 'button', Checkbox: 'mock-checkbox', Collapse: Object.assign(() => null, { Panel: () => null }),
  DatePicker: Object.assign(() => null, { RangePicker: () => null }),
  Dropdown: 'mock-dropdown', Empty: 'mock-empty', Input: Object.assign(() => null, { Search: () => null }),
  Modal: ({ open, children }: React.PropsWithChildren<{ open?: boolean }>) => (open ? children : null),
  Select: 'mock-select', Skeleton: Object.assign(() => null, { Input: () => null, Button: () => null, Node: () => null }), Space: 'div', Spin: 'mock-spin', Switch: 'mock-switch',
  Tabs: 'mock-tabs', Tag: 'span', Typography: { Text: 'span', Title: 'h1', Paragraph: 'p', Link: 'a' }, message: toast,
}));
vi.mock('@ant-design/icons', async (importOriginal) => (
  Object.fromEntries(Object.keys(await importOriginal<object>()).map((name) => [name, () => null]))
));

const TODAY = '2026-06-10';
const at = (time: string, day = TODAY) => new Date(`${day}T${time}`);
const BATH_ORDER_ID = 501;

/** A request the test answers when it wants to. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

function bath(bathCardId: string, orderId = BATH_ORDER_ID): CncTelegramBathCard {
  return {
    bathCardId, cutJobId: 1, cutResultId: 1, resultNo: 1, revisionNo: 1, cutNumber: bathCardId,
    displayCutNumber: bathCardId, cutJobName: `Раскрой ${bathCardId}`, createdAt: '2026-06-09T08:00:00.000Z',
    ready: false, orderCount: 1, positionCount: 1, itemQuantityTotal: 1, sheets: [],
    items: [{
      bathItemId: `${bathCardId}-1`, orderId, orderName: `Т-${orderId}`, detailId: orderId * 10, detailNumber: 1,
      widthMm: 400, heightMm: 700, quantity: 1, completedQuantity: 0,
      ready: false, laminatedOrLater: false, packedOrLater: false,
    } as CncTelegramBathCard['items'][number]],
  };
}

function today(baths: CncTelegramBathCard[], key: 'baths' | 'baths_laminated' = 'baths'): CncTelegramTodayResponse {
  return {
    workday: TODAY, generatedAt: '2026-06-10T06:00:00.000Z', historicalReadinessSources: [],
    columns: [{ key, title: 'Ванны', total: baths.length, packets: [], baths }],
  };
}

function packet(packetId: string): CncTelegramPacket {
  return {
    packetId, externalPacketKey: packetId, cuttingSequenceNo: null, sourceChatId: 'test', sourceMessageId: null,
    sourceThreadId: null, sourceVersion: 1, sourceCreatedAt: null, sourceUpdatedAt: null, workday: TODAY, machine: null,
    programName: packetId, materialName: 'МДФ 16 мм', sheetImageUrl: null, sheetImageContentType: null,
    sheetImageSizeBytes: null, parseStatus: 'parsed', completionStatus: 'pending', thumbsUp: false, completedAt: null,
    rework: false, comments: [], tools: [], dowelingLinks: [], analysisWarnings: [], ocrEngine: null, parserVersion: '1',
    cutLayout: null, allLinkedOrderDetailsPackedOrLater: false, allLinkedOrderDetailsIssuedOrLater: false,
    itemCount: 1, itemQuantityTotal: 1, updatedAt: '2026-06-09T08:00:00.000Z',
    items: [{
      packetItemId: `${packetId}-1`, sourceItemKey: '1', orderName: `Т-${BATH_ORDER_ID}`, orderId: BATH_ORDER_ID,
      detailNumber: 1, widthMm: 400, heightMm: 700, quantity: 1, source: 'vector', confidence: 1,
      matchOrderId: BATH_ORDER_ID, matchDetailId: BATH_ORDER_ID * 10, matchDetailQuantity: 1, matchStatus: 'matched',
      reviewNote: null, laminatedOrLater: false,
    }],
  };
}

function bazisCutSet(bazisCutSetId: number): CncTelegramBazisCutSetCard {
  return {
    bazisCutSetId, name: `БР-${bazisCutSetId}`, createdAt: '2026-06-09T08:00:00.000Z',
    orderCount: 1, positionCount: 1, itemQuantityTotal: 1,
    items: [{
      orderId: BATH_ORDER_ID, orderName: `Т-${BATH_ORDER_ID}`, orderDeleted: false, detailId: BATH_ORDER_ID * 10,
      detailNumber: 1, widthMm: 400, heightMm: 700, materialName: 'МДФ 16 мм', quantity: 1, packedOrLater: false,
    }],
  };
}

/** An answer with every column, as the server sends it: without manual moves of baths and Bazis sets. */
function fullToday(cards: Partial<Record<CncTelegramTodayColumn['key'], Partial<CncTelegramTodayColumn>>>) {
  const keys = ['parsed', 'completed', 'baths', 'baths_ready', 'completed_laminated', 'baths_laminated',
    'completed_baths'] as const;
  return {
    ...today([]),
    columns: keys.map((key): CncTelegramTodayColumn => {
      const column = { key, title: key, total: 0, packets: [], baths: [], bazisCutSets: [], ...cards[key] };
      return { ...column, total: column.packets.length + column.baths.length + column.bazisCutSets.length };
    }),
  };
}

function orderCard(orderId: number, statusId = 1, statusName = 'Новый'): OrderStatusBoardCard {
  return {
    orderId, orderName: `Т-${orderId}`, fullNumber: `Т-${orderId}`, clientId: 1, clientName: 'Тест Клиент',
    priority: 1, plannedCompletionDate: null, pastPlannedDate: false,
    orderStatusId: statusId, orderStatusName: statusName, orderStatusIssuedOrLater: false,
    productionStatusId: null, productionStatusName: null, productionStatusFromDetailsEnabled: false,
    paymentStatusId: null, paymentStatusName: null, finalAmount: null, paidAmount: null, debtAmount: null,
    partsCount: 1, totalArea: 1, managerId: null, managerName: null, updatedAt: '2026-06-09T08:00:00.000Z', version: 4,
    details: [{ detailId: orderId * 10, detailNumber: 1, quantity: 1, bazisCutQuantity: 0 }],
    canChangeOrderStatus: true, canChangeProductionStatus: true,
  };
}

function orderBoard(cards: OrderStatusBoardCard[]): OrderStatusBoardResponse {
  const column = (id: number, name: string) => {
    const own = cards.filter((card) => card.orderStatusId === id);
    return {
      key: String(id), total: own.length, cards: own, nextCursor: null,
      status: { id, code: null, name, color: null, sortOrder: id, isActive: true },
    };
  };
  return {
    board: 'order', generatedAt: '2026-06-10T06:00:00.000Z', filterKey: 'test', financialsVisible: false,
    columns: [column(1, 'Новый'), column(2, 'В производстве'), column(3, 'Готов к выдаче')],
  };
}

const manualMove = (cardId: string, targetColumn: string, cardKind = 'bath') => ({
  cardKind, cardId, targetColumn, version: 1, createdAt: '', createdByUserId: 7, updatedAt: '', updatedByUserId: 7,
});
const movesResponse = (...moves: ReturnType<typeof manualMove>[]) => ({ generatedAt: '', moves });

let renderer: ReactTestRenderer | null = null;

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const step = async (action: () => void) => { await act(async () => { action(); }); await flush(); };

const mdfPage = (active = true, url = '/mdf') => <MemoryRouter initialEntries={[url]}><MdfWorkBoardPage active={active} /></MemoryRouter>;
let go: (url: string) => void = () => undefined;
const Navigation = () => {
  const navigate = useNavigate();
  go = (url) => navigate(url);
  return null;
};
const orderPage = () => <MemoryRouter initialEntries={['/order-board']}><OrderStatusBoardPage /></MemoryRouter>;

const nodeMock = () => ({
  style: { setProperty: () => undefined, removeProperty: () => undefined },
  classList: { add: () => undefined, remove: () => undefined, toggle: () => undefined },
  getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }),
  scrollWidth: 0, clientWidth: 0, scrollHeight: 0, clientHeight: 0, scrollLeft: 0, scrollTop: 0, children: [],
  firstElementChild: null, isConnected: true, closest: () => null, querySelector: () => null, querySelectorAll: () => [],
  scrollTo: () => undefined, scrollIntoView: () => undefined, focus: () => undefined, contains: () => false,
  addEventListener: () => undefined, removeEventListener: () => undefined,
});

async function open(page: React.ReactElement, createNodeMock: (element: React.ReactElement) => unknown = nodeMock) {
  await act(async () => { renderer = create(page, { createNodeMock }); });
  await flush();
}
const show = (page: React.ReactElement) => step(() => renderer!.update(page));
async function close() {
  await act(async () => { renderer?.unmount(); });
  renderer = null;
}

const root = () => renderer!.root;
const host = (match: (props: Record<string, unknown>) => boolean) => (
  root().findAll((node) => typeof node.type === 'string' && match(node.props))
);
const mdfShells = (match: (props: Record<string, unknown>) => boolean) => (
  host((props) => String(props.className).startsWith('cnc-board-card-shell') && match(props))
);
const textOf = (node: ReactTestInstance): string => (
  node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('')
);
/** Ids of the MDF cards on the board, by column key. */
function mdfCards(kind = 'bath'): Record<string, string[]> {
  const shown: Record<string, string[]> = {};
  for (const card of mdfShells((props) => props['data-cnc-card-kind'] === kind)) {
    let column = card.parent;
    while (column && !column.props['data-status-board-column-key']) column = column.parent;
    const key = String(column?.props['data-status-board-column-key']);
    (shown[key] ??= []).push(String(card.props['data-cnc-card-id']));
  }
  return shown;
}
const mdfColumn = (key: string) => host((props) => props['data-status-board-column-key'] === key)[0];
const mdfSearch = () => host((props) => (
  props['aria-label'] === 'Фильтр МДФ-работ по номеру заказа или раскроя'
))[0].props;
const choice = (kind: 'order' | 'cut', label: string) => ({ value: `${kind}:${label}`, label });
const hideColumns = (...hidden: string[]) => { columnPreferences.settings = { hidden, order: [] }; };
function menuOf(card: ReactTestInstance): ReactTestInstance {
  let menu: ReactTestInstance | null = card;
  while (menu && menu.type !== ('mock-dropdown' as never)) menu = menu.parent;
  return menu!;
}
/** Chooses a destination in the context menu of a card, as a user does. */
async function chooseInMenu(card: ReactTestInstance, key: string) {
  const menu = menuOf(card);
  expect(menu.props.disabled).not.toBe(true);
  type Item = { key?: string; children?: Item[] };
  const offered = (menu.props.menu.items as Item[]).flatMap((item) => [item, ...(item.children ?? [])]);
  expect(offered.map((item) => String(item.key))).toContain(key);
  await step(() => menu.props.menu.onClick({ key, domEvent: { stopPropagation: () => undefined } }));
}
const mdfCard = (id: string) => mdfShells((props) => props['data-cnc-card-id'] === id)[0];
const boardCard = (id: number) => host((props) => props['data-status-board-order-id'] === id)[0];
const moveMdfCard = (id: string, column: string) => chooseInMenu(mdfCard(id), `move:${column}`);
const choosePeriod = (label: string) => step(() => {
  host((props) => String(props.className).includes('cnc-period-chip')).find((node) => textOf(node) === label)!.props.onClick();
});
/** The reads sent so far, in their order. */
const reads = () => Object.entries({ today: api.today, moves: api.moves, orders: api.mdfOrders, board: api.orderBoard })
  .flatMap(([name, mock]) => mock.mock.invocationCallOrder.map((order) => ({ name, order })))
  .sort((left, right) => left.order - right.order)
  .map(({ name }) => name);
const forgetReads = () => [api.today, api.moves, api.mdfOrders, api.orderBoard].forEach((mock) => mock.mockClear());
const failedToLoad = () => host((props) => props.message === 'Не удалось загрузить доску').length > 0;
const todayRanges = () => api.today.mock.calls.map(([query]) => `${query.dateFrom}..${query.dateTo}`);

function changeSession() {
  auth.generation += 1;
  auth.listeners.forEach((listener) => listener());
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(at('12:00:00'));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const storage = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  };
  const events = { addEventListener: () => undefined, removeEventListener: () => undefined };
  const requestAnimationFrame = (run: () => void) => setTimeout(run, 16);
  const cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id);
  vi.stubGlobal('window', {
    ...events, localStorage, setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame,
    cancelAnimationFrame, innerWidth: 1600, innerHeight: 900, matchMedia: () => ({ matches: false, ...events }),
  });
  vi.stubGlobal('document', {
    ...events, visibilityState: 'visible', body: nodeMock(), documentElement: nodeMock(),
    querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
  });
  class Observer { observe() { /* no layout */ } unobserve() { /* no layout */ } disconnect() { /* no layout */ } }
  vi.stubGlobal('ResizeObserver', Observer);
  vi.stubGlobal('MutationObserver', Observer);
  vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('requestAnimationFrame', requestAnimationFrame);
  vi.stubGlobal('cancelAnimationFrame', cancelAnimationFrame);

  auth.permissions = ['production.tasks.update', 'orders.change_production_status'];
  auth.generation += 1; // a start snapshot left by another test belongs to another session
  [...Object.values(api), ...Object.values(toast), rework.explainNotReady].forEach((mock) => mock.mockReset());
  rework.ready = true;
  rework.ids.clear();
  flags.mdfBathDuplicates = false;
  hideColumns();
  api.today.mockImplementation(async () => today([bath('A')]));
  api.moves.mockImplementation(async () => movesResponse());
  api.engineMode.mockImplementation(async () => ({ mode: 'legacy', publishedReads: false }));
  const ordersOf = async ({ orderIds }: { orderIds: number[] }) => orderBoard(orderIds.map((id) => orderCard(id)));
  api.mdfOrders.mockImplementation(ordersOf);
  api.prefetchMdfOrders.mockImplementation(ordersOf);
});

afterEach(async () => {
  await close();
  mdfPrint.close();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('MDF board: what it shows belongs to one session and one period', () => {
  it('a session change drops the cards and the print; a late answer of the former session is ignored', async () => {
    await open(mdfPage());
    expect(mdfCards()).toEqual({ baths: ['A'] });
    await step(() => mdfPrint.open());
    expect(mdfPrint.get().open).toBe(true);

    const former = deferred<CncTelegramTodayResponse>();
    const current = deferred<CncTelegramTodayResponse>();
    api.today.mockReturnValueOnce(former.promise).mockReturnValueOnce(current.promise);
    await show(mdfPage(false));
    await show(mdfPage());
    expect(mdfCards()).toEqual({ baths: ['A'] });

    await step(changeSession);
    expect(mdfCards()).toEqual({});
    expect(mdfPrint.get().open).toBe(false);

    await step(() => former.resolve(today([bath('FORMER')])));
    expect(mdfCards()).toEqual({});
    await step(() => current.resolve(today([bath('CURRENT')])));
    expect(mdfCards()).toEqual({ baths: ['CURRENT'] });
    await wait(60_000);
    expect(mdfCards()).toEqual({ baths: ['CURRENT'] });
  });

  it('a failed read after a session change does not bring back the cards of the former session', async () => {
    await open(mdfPage());
    api.today.mockRejectedValueOnce(new Error('Нет связи'));
    await step(changeSession);
    expect(api.today).toHaveBeenCalledTimes(2);
    expect(host((props) => props.message === 'Не удалось загрузить доску')).toHaveLength(1);
    expect(mdfCards()).toEqual({});
  });

  it('a session change closes the return dialog: it shows orders of the former scope', async () => {
    api.today.mockImplementation(async () => today([bath('A')], 'baths_laminated'));
    await open(mdfPage());
    await moveMdfCard('A', 'baths_ready');
    const dialog = () => root().findAllByType('mock-return-dialog' as never);
    expect(dialog()[0].props.intent).toMatchObject({ source: { kind: 'bath', id: 'A' }, targetColumn: 'baths_ready' });
    expect(api.upsertMove).not.toHaveBeenCalled();

    const { onReturned } = dialog()[0].props;
    await step(changeSession);
    expect(dialog()).toHaveLength(0);

    // the answer to a return confirmed before the change does not close the dialog opened after it
    await moveMdfCard('A', 'baths_ready');
    await step(() => { void onReturned(); });
    expect(dialog()).toHaveLength(1);
  });

  it('a session change closes the dialog of bath duplicates', async () => {
    flags.mdfBathDuplicates = true;
    const duplicate = {
      otherBathCardId: 'B', otherJobLabel: 'В-2', sharedCount: 1, coveredBy: false, archivable: false, blockedReason: null,
      digest: 'd', resolvedAction: null, shared: [{ orderId: BATH_ORDER_ID, detailId: 1, detailNumber: 1, here: 1, there: 1 }],
    };
    api.today.mockImplementation(async () => today([{ ...bath('A'), duplicates: [duplicate] }, bath('B')]));
    await open(mdfPage());
    const dialog = () => root().findAllByType('mock-duplicates-dialog' as never);
    await step(() => host((props) => String(props['aria-label']).startsWith('Разобрать дубль ванны'))[0].props
      .onClick({ stopPropagation: () => undefined }));
    expect(dialog()).toHaveLength(1);
    await step(changeSession);
    expect(mdfCards()).toEqual({ baths: ['A', 'B'] });
    expect(dialog()).toHaveLength(0);
  });

  it('a late answer for the period left behind is ignored', async () => {
    const month = deferred<CncTelegramTodayResponse>();
    const week = deferred<CncTelegramTodayResponse>();
    api.today.mockReturnValueOnce(month.promise).mockReturnValueOnce(week.promise);
    await open(mdfPage());
    await choosePeriod('1нед');
    expect(todayRanges()).toEqual(['2026-05-11..2026-06-10', '2026-06-04..2026-06-10']);

    await step(() => week.resolve(today([bath('WEEK')])));
    await step(() => month.resolve(today([bath('MONTH')])));
    expect(mdfCards()).toEqual({ baths: ['WEEK'] });
  });

  it('late order cards for the period left behind are ignored', async () => {
    const monthOrders = deferred<OrderStatusBoardResponse>();
    api.mdfOrders.mockReturnValueOnce(monthOrders.promise);
    api.today.mockResolvedValueOnce(today([bath('MONTH', 601)])).mockResolvedValue(today([bath('WEEK', 602)]));
    await open(mdfPage());
    await choosePeriod('1нед');
    expect(mdfCards('order')).toEqual({ orders: ['602'] });

    await step(() => monthOrders.resolve(orderBoard([orderCard(601)])));
    expect(mdfCards('order')).toEqual({ orders: ['602'] });
  });
});

describe('MDF board: start snapshot', () => {
  it('opens from the snapshot without a read, and the next opening reads again', async () => {
    await prefetchMdfOrderStatusBoard(today([bath('SNAPSHOT')]), '2026-05-11');
    api.moves.mockClear();
    await open(mdfPage());
    expect(mdfCards()).toEqual({ baths: ['SNAPSHOT'] });
    expect(mdfCards('order')).toEqual({ orders: [String(BATH_ORDER_ID)] });
    expect([api.today, api.moves, api.mdfOrders].map((mock) => mock.mock.calls.length)).toEqual([0, 0, 0]);

    await close();
    await open(mdfPage());
    expect(api.today).toHaveBeenCalledTimes(1);
    expect(mdfCards()).toEqual({ baths: ['A'] });
  });

  it('is left aside once another period is chosen, on the open page and on the next opening', async () => {
    await prefetchMdfOrderStatusBoard(today([bath('SNAPSHOT')]), '2026-05-11');
    await open(mdfPage());
    await choosePeriod('1нед');
    expect(todayRanges()).toEqual(['2026-06-04..2026-06-10']);
    expect(mdfCards()).toEqual({ baths: ['A'] });

    // the shell read a month again, but the user's remembered period is a week
    await close();
    await prefetchMdfOrderStatusBoard(today([bath('SNAPSHOT')]), '2026-05-11');
    await open(mdfPage());
    expect(todayRanges()).toEqual(['2026-06-04..2026-06-10', '2026-06-04..2026-06-10']);
    expect(mdfCards()).toEqual({ baths: ['A'] });
  });
});

describe('MDF board: the early reads of the shell serve one opening', () => {
  const PLANNED = '/mdf?flow=cnc&sort=plannedDate&direction=desc';
  const NUMBER = '/mdf?flow=cnc&sort=orderNumber&direction=asc';
  // a search left in the address: the board opens with a full read, not from the start snapshot
  const SEARCH = `order=${encodeURIComponent(`Т-${BATH_ORDER_ID}`)}`;
  const range = { dateFrom: '2026-05-11', dateTo: TODAY, operationalWindow: 'two_months' } as const;
  let serverOrder = orderCard(BATH_ORDER_ID);
  const page = (url = '/mdf') => (
    <MemoryRouter initialEntries={[url]}><Navigation /><MdfWorkBoardPage active /></MemoryRouter>
  );
  const requests = () => api.http.mock.calls.map(([url]) => (String(url).includes('/cnc-telegram/today') ? 'today' : 'orders'));
  const sentVersions = () => api.changeOrderStatus.mock.calls.map(([, command]) => command.version);

  // the real caches of both API modules, filled as the shell does before the board opens
  beforeEach(async () => {
    const { cncTelegramApi } = await vi.importActual<typeof import('../../api/cncTelegramApi')>('../../api/cncTelegramApi');
    const { orderStatusBoardApi } = await vi.importActual<typeof import('../../api/orderStatusBoardApi')>('../../api/orderStatusBoardApi');
    api.today.mockImplementation(cncTelegramApi.consumePrefetchedToday);
    api.dropToday.mockImplementation(cncTelegramApi.dropPrefetchedToday);
    api.mdfOrders.mockImplementation(orderStatusBoardApi.consumePrefetchedGet);
    api.prefetchMdfOrders.mockImplementation(orderStatusBoardApi.prefetchGet);
    api.hasPrefetchedOrders.mockImplementation(orderStatusBoardApi.hasPrefetchedGet);
    api.dropOrders.mockImplementation(orderStatusBoardApi.dropPrefetched);
    serverOrder = orderCard(BATH_ORDER_ID);
    api.http.mockImplementation(async (url: string) => (url.includes('/cnc-telegram/today')
      ? { ...today([bath('A')]), operationalWindow: { dateFrom: range.dateFrom, dateTo: range.dateTo } }
      : orderBoard([serverOrder])));
    await prefetchMdfOrderStatusBoard(await cncTelegramApi.prefetchToday(range), range.dateFrom);
    expect(requests()).toEqual(['today', 'orders']);
    api.http.mockClear();
  });

  it('a sort chosen after the opening reads the orders again', async () => {
    await open(page());
    expect(requests()).toEqual([]);
    serverOrder = { ...serverOrder, version: 5 };
    await step(() => go(PLANNED));
    expect(requests()).toEqual(['orders']);
    await step(() => go(NUMBER));
    expect(requests()).toEqual(['orders', 'orders']);
    await moveMdfCard(String(BATH_ORDER_ID), 'orders_ready');
    expect(sentVersions()).toEqual([5]);
  });

  it('so does the default sort chosen after an opening in another one', async () => {
    await open(page(PLANNED));
    expect(requests()).toEqual(['orders']);
    serverOrder = { ...serverOrder, version: 5 };
    await step(() => go(NUMBER));
    expect(requests()).toEqual(['orders', 'orders']);
    await moveMdfCard(String(BATH_ORDER_ID), 'orders_ready');
    expect(sentVersions()).toEqual([5]);
  });

  it('a full read leaves no early orders of another sort behind', async () => {
    await open(page(`${PLANNED}&${SEARCH}`));
    expect(requests()).toEqual(['orders']);
    await step(() => go(NUMBER));
    expect(requests()).toEqual(['orders', 'orders']);
  });

  it('a command after the opening shows the state after the command', async () => {
    api.changeOrderStatus.mockImplementation(async () => {
      serverOrder = { ...orderCard(BATH_ORDER_ID, 3, 'Готов к выдаче'), version: 5 };
      return {};
    });
    await open(page());
    expect(mdfCards('order')).toEqual({ orders: [String(BATH_ORDER_ID)] });
    await moveMdfCard(String(BATH_ORDER_ID), 'orders_ready');
    expect(requests()).toEqual(['today', 'orders']);
    expect(mdfCards('order')).toEqual({ orders_ready: [String(BATH_ORDER_ID)] });
    await moveMdfCard(String(BATH_ORDER_ID), 'orders');
    expect(sentVersions()).toEqual([4, 5]);
  });

  it('a command during a delayed reopening does not take the orders read before it', async () => {
    api.changeOrderStatus.mockImplementation(async () => {
      serverOrder = { ...orderCard(BATH_ORDER_ID, 3, 'Готов к выдаче'), version: 5 };
      return {};
    });
    const board = (active: boolean) => <MemoryRouter initialEntries={['/mdf']}><MdfWorkBoardPage active={active} /></MemoryRouter>;
    await open(board(true));
    await show(board(false));
    const { cncTelegramApi } = await vi.importActual<typeof import('../../api/cncTelegramApi')>('../../api/cncTelegramApi');
    await prefetchMdfOrderStatusBoard(await cncTelegramApi.prefetchToday(range), range.dateFrom);
    const moves = deferred<unknown>();
    api.moves.mockReturnValueOnce(moves.promise);
    await show(board(true));
    await moveMdfCard(String(BATH_ORDER_ID), 'orders_ready');
    expect(mdfCards('order')).toEqual({ orders_ready: [String(BATH_ORDER_ID)] });
    await step(() => moves.resolve(movesResponse()));
    await moveMdfCard(String(BATH_ORDER_ID), 'orders');
    expect(sentVersions()).toEqual([4, 5]);
  });

  it('a failed opening leaves no early orders for the next read', async () => {
    api.moves.mockRejectedValueOnce(new Error('Нет связи'));
    await open(page(`/mdf?${SEARCH}`));
    expect(requests()).toEqual([]);
    expect(mdfCards()).toEqual({});
    serverOrder = { ...serverOrder, version: 5 };
    await step(() => root().findAll((node) => node.props.message === 'Не удалось загрузить доску')[0].props.action.props.onClick());
    expect(requests()).toEqual(['today', 'orders']);
    await moveMdfCard(String(BATH_ORDER_ID), 'orders_ready');
    expect(sentVersions()).toEqual([5]);
  });
});

describe('MDF board: opening, hiding, midnight', () => {
  it('every read of an opening and of a later refresh skips the browser cache', async () => {
    await open(mdfPage());
    await show(mdfPage(false));
    await show(mdfPage());
    for (const [read, optionsAt] of [[api.today, 1], [api.moves, 0], [api.mdfOrders, 1]] as const) {
      expect(read.mock.calls.length).toBeGreaterThan(1);
      read.mock.calls.forEach((call) => expect(call[optionsAt]).toEqual({ cache: 'no-store' }));
    }
    // the all-period Bazis total is not needed: the answer of `today` carries the history
    api.today.mock.calls.forEach(([query]) => expect(query).toMatchObject({ operationalWindow: 'two_months' }));
    api.mdfOrders.mock.calls.forEach(([query]) => expect(query).toMatchObject({ includeBazisAllocation: false }));
  });

  it('hide then show reads once and keeps the cards meanwhile', async () => {
    const reads = () => [api.today, api.moves, api.mdfOrders].map((mock) => mock.mock.calls.length);
    await open(mdfPage());
    expect(api.today).toHaveBeenCalledTimes(1);
    await show(mdfPage(false));
    [api.today, api.moves, api.mdfOrders].forEach((mock) => mock.mockClear());
    await wait(120_000);
    expect(reads()).toEqual([0, 0, 0]);

    const again = deferred<CncTelegramTodayResponse>();
    api.today.mockReturnValueOnce(again.promise);
    await show(mdfPage());
    expect(mdfCards()).toEqual({ baths: ['A'] });
    await step(() => again.resolve(today([bath('B')])));
    expect(mdfCards()).toEqual({ baths: ['B'] });
    expect(reads()).toEqual([1, 1, 1]);
  });

  it('goes to the new day once at midnight', async () => {
    vi.setSystemTime(at('23:57:30'));
    await open(mdfPage());
    await wait(120_000);
    expect(todayRanges()).toEqual(['2026-05-11..2026-06-10']);

    api.today.mockImplementation(async () => today([bath('NEW-DAY')]));
    // the renders right after midnight come from polls that changed nothing; the new day must not get lost in them
    await wait(5 * 60_000);
    expect(todayRanges()).toEqual(['2026-05-11..2026-06-10', '2026-05-12..2026-06-11']);
    expect(mdfCards()).toEqual({ baths: ['NEW-DAY'] });
  });

  it('a board mounted hidden shows its start snapshot at once and refreshes an older one', async () => {
    await prefetchMdfOrderStatusBoard(today([bath('SNAPSHOT')]), '2026-05-11');
    await open(mdfPage(false));
    forgetReads();
    await wait(21_000);
    expect(reads()).toEqual([]);
    const again = deferred<CncTelegramTodayResponse>();
    api.today.mockReturnValueOnce(again.promise);
    await show(mdfPage());
    expect(mdfCards()).toEqual({ baths: ['SNAPSHOT'] });
    await step(() => again.resolve(today([bath('A')])));
    expect(reads()).toEqual(['today', 'moves', 'orders']);
    expect(mdfCards()).toEqual({ baths: ['A'] });
  });

  it('a board mounted hidden before midnight reads the new day when shown', async () => {
    vi.setSystemTime(at('23:59:50'));
    await prefetchMdfOrderStatusBoard(today([bath('SNAPSHOT')]), '2026-05-11');
    await open(mdfPage(false));
    forgetReads();
    await wait(60_000);
    api.today.mockImplementation(async () => today([bath('NEW-DAY')]));
    await show(mdfPage());
    expect(todayRanges()).toEqual(['2026-05-12..2026-06-11']);
    expect(mdfCards()).toEqual({ baths: ['NEW-DAY'] });
  });

  it('so does one shown seconds after midnight, while its snapshot is still fresh', async () => {
    vi.setSystemTime(at('23:59:55'));
    await prefetchMdfOrderStatusBoard(today([bath('SNAPSHOT')]), '2026-05-11');
    await open(mdfPage(false));
    await wait(10_000);
    api.today.mockImplementation(async () => today([bath('NEW-DAY')]));
    await show(mdfPage());
    expect(todayRanges()).toEqual(['2026-05-12..2026-06-11']);
    expect(mdfCards()).toEqual({ baths: ['NEW-DAY'] });
  });

  it('a render after midnight goes to the new day at once, and the minute timer does not repeat it', async () => {
    vi.setSystemTime(at('23:59:50'));
    await open(mdfPage());
    const days = ['2026-05-11..2026-06-10', '2026-05-12..2026-06-11'];
    await wait(16_000); // the order cards were read again at 00:00:05; the minute timer fires at 00:00:50
    expect(todayRanges()).toEqual(days);
    await wait(5 * 60_000);
    expect(todayRanges()).toEqual(days);
  });

  it('a return to the browser tab reads once when data is shown, and not after a failed opening', async () => {
    const listeners = new Set<() => void>();
    Object.assign(document, {
      addEventListener: (type: string, listener: () => void) => { if (type === 'visibilitychange') listeners.add(listener); },
      removeEventListener: (_type: string, listener: () => void) => { listeners.delete(listener); },
    });
    const returnToTab = () => step(() => [...listeners].forEach((listener) => listener()));
    api.today.mockRejectedValueOnce(new Error('Нет связи'));
    await open(mdfPage());
    await returnToTab();
    expect(api.today).toHaveBeenCalledTimes(1);

    await show(mdfPage(false));
    await show(mdfPage());
    expect(mdfCards()).toEqual({ baths: ['A'] });
    const sources = [api.today, api.moves, api.mdfOrders];
    sources.forEach((mock) => mock.mockClear());
    await returnToTab();
    expect(sources.map((mock) => mock.mock.calls.length)).toEqual([1, 1, 1]);
  });
});

describe('MDF board: order of its reads', () => {
  it('an opening reads today and the moves once, then the orders; the timers repeat the moves and the orders', async () => {
    await open(mdfPage());
    expect(reads()).toEqual(['today', 'moves', 'orders']);
    await wait(14_000);
    expect(reads()).toHaveLength(3);
    await wait(1_000);
    expect(reads().slice(3).sort()).toEqual(['moves', 'orders']);
  });

  it('an opening from the start snapshot reads nothing until the timers', async () => {
    await prefetchMdfOrderStatusBoard(today([bath('SNAPSHOT')]), '2026-05-11');
    forgetReads();
    api.moves.mockImplementation(async () => movesResponse(manualMove('SNAPSHOT', 'baths_ready')));
    await open(mdfPage());
    await wait(14_000);
    expect(reads()).toEqual([]);
    expect(mdfCards()).toEqual({ baths: ['SNAPSHOT'] });
    await wait(1_000);
    expect(reads().sort()).toEqual(['moves', 'orders']);
    expect(mdfCards()).toEqual({ baths_ready: ['SNAPSHOT'] });
  });

  it('an opening from the start snapshot with another order sort reads only the orders, in that sort', async () => {
    await prefetchMdfOrderStatusBoard(today([bath('SNAPSHOT')]), '2026-05-11');
    forgetReads();
    await open(mdfPage(true, '/mdf?flow=cnc&sort=plannedDate&direction=desc'));
    expect(reads()).toEqual(['orders']);
    expect(api.mdfOrders.mock.calls[0][0]).toMatchObject({ sortBy: 'plannedDate' });
    expect(mdfCards()).toEqual({ baths: ['SNAPSHOT'] });
    expect(mdfCards('order')).toEqual({ orders: [String(BATH_ORDER_ID)] });
  });

  it('orders the shell has read already appear in one render with their cards', async () => {
    api.hasPrefetchedOrders.mockReturnValue(true);
    const orders = deferred<OrderStatusBoardResponse>();
    api.mdfOrders.mockReturnValueOnce(orders.promise);
    const renders: string[] = [];
    const record = () => {
      if (renderer) renders.push(`${Object.keys(mdfCards()).length}/${Object.keys(mdfCards('order')).length}`);
    };
    await open(<React.Profiler id="board" onRender={() => queueMicrotask(record)}>{mdfPage()}</React.Profiler>);
    expect(reads().filter((name) => name === 'orders')).toHaveLength(1);
    expect(mdfCards()).toEqual({});
    await step(() => orders.resolve(orderBoard([orderCard(BATH_ORDER_ID)])));
    expect([...new Set(renders)]).toEqual(['0/0', '1/1']);
    expect(reads().filter((name) => name === 'orders')).toHaveLength(1);
  });

  it('a failed first read shows the error, and a repeated one loads the whole board', async () => {
    api.moves.mockRejectedValue(new Error('Нет связи'));
    await open(mdfPage());
    expect(failedToLoad()).toBe(true);
    expect(mdfCards()).toEqual({});

    api.moves.mockImplementation(async () => movesResponse(manualMove('A', 'baths_ready')));
    forgetReads();
    const alert = host((props) => props.message === 'Не удалось загрузить доску')[0];
    await step(() => alert.props.action.props.onClick());
    expect(reads()).toEqual(['today', 'moves', 'orders']);
    expect(failedToLoad()).toBe(false);
    expect(mdfCards()).toEqual({ baths_ready: ['A'] });
    expect(mdfCards('order')).toEqual({ orders: [String(BATH_ORDER_ID)] });
  });

  it('a failed read of the orders is repeated by the timer', async () => {
    api.mdfOrders.mockRejectedValueOnce(new Error('Нет связи'));
    await open(mdfPage());
    expect(failedToLoad()).toBe(true);
    expect(mdfCards()).toEqual({ baths: ['A'] });
    expect(mdfCards('order')).toEqual({});
    expect(textOf(mdfColumn('orders'))).toContain('Заказы не найдены'); // not the placeholders of a running read
    await wait(15_000);
    expect(mdfCards('order')).toEqual({ orders: [String(BATH_ORDER_ID)] });
  });

  it('the timers read nothing while a full read runs, also once an overtaken one has ended', async () => {
    await open(mdfPage());
    const former = deferred<CncTelegramTodayResponse>();
    const current = deferred<CncTelegramTodayResponse>();
    api.today.mockReturnValueOnce(former.promise).mockReturnValueOnce(current.promise);
    for (const active of [false, true, false, true]) await show(mdfPage(active));
    await step(() => former.resolve(today([bath('FORMER')])));
    forgetReads();
    await wait(30_000);
    expect(reads()).toEqual([]);
    await step(() => current.resolve(today([bath('CURRENT')])));
    expect(mdfCards()).toEqual({ baths: ['CURRENT'] });
    forgetReads();
    await wait(15_000);
    expect(reads().sort()).toEqual(['moves', 'orders']);
  });

  it('an opening by the link of a bath asks today for that bath', async () => {
    await open(mdfPage(true, '/mdf?flow=cnc&cardKind=bath&cardId=77'));
    expect(api.today.mock.calls.map(([query]) => query.focusBathCardId)).toEqual(['77']);
  });

  describe('an order read that a refresh overtook', () => {
    let former = deferred<OrderStatusBoardResponse>();
    let current = deferred<OrderStatusBoardResponse>();
    const ordersColumn = () => textOf(mdfColumn('orders'));
    const orders = () => orderBoard([orderCard(BATH_ORDER_ID)]);
    beforeEach(async () => {
      former = deferred();
      current = deferred();
      await prefetchMdfOrderStatusBoard(today([bath('SNAPSHOT')]), '2026-05-11');
      forgetReads();
      api.today.mockImplementation(async () => today([bath('SNAPSHOT')]));
      api.mdfOrders.mockReturnValueOnce(former.promise).mockReturnValueOnce(current.promise);
      await open(mdfPage(true, '/mdf?flow=cnc&sort=plannedDate&direction=desc'));
      await step(() => host((props) => props['aria-label'] === 'Обновить доску')[0].props.onClick());
      expect(api.mdfOrders).toHaveBeenCalledTimes(2);
      expect(ordersColumn()).not.toContain('Заказы не найдены');
    });

    it('does not end the loading of the current one', async () => {
      await step(() => former.resolve(orders()));
      expect(ordersColumn()).not.toContain('Заказы не найдены');
      expect(mdfCards('order')).toEqual({});
      await step(() => current.resolve(orders()));
      expect(mdfCards('order')).toEqual({ orders: [String(BATH_ORDER_ID)] });
    });

    it('fails without a warning', async () => {
      await step(() => former.reject(new Error('Нет связи')));
      expect(toast.warning).not.toHaveBeenCalled();
      expect(ordersColumn()).not.toContain('Заказы не найдены');
      await step(() => current.resolve(orders()));
      expect(mdfCards('order')).toEqual({ orders: [String(BATH_ORDER_ID)] });
    });
  });

  it('a read of the moves that a full read overtook does not bring the former moves back', async () => {
    await open(mdfPage());
    const former = deferred<ReturnType<typeof movesResponse>>();
    api.moves.mockReturnValueOnce(former.promise);
    await wait(15_000);
    api.moves.mockImplementation(async () => movesResponse(manualMove('A', 'baths_ready')));
    await show(mdfPage(false));
    await show(mdfPage());
    expect(mdfCards()).toEqual({ baths_ready: ['A'] });
    await step(() => former.resolve(movesResponse()));
    expect(mdfCards()).toEqual({ baths_ready: ['A'] });
  });
});

describe('MDF board: session change while it reads or is hidden', () => {
  it('a hidden board mounted with a start snapshot drops it and loads in full when shown', async () => {
    await prefetchMdfOrderStatusBoard(today([bath('SNAPSHOT')]), '2026-05-11');
    await open(mdfPage(false));
    forgetReads();
    await step(changeSession);
    expect(reads()).toEqual([]);
    expect(mdfCards()).toEqual({});
    await show(mdfPage());
    expect(reads()).toEqual(['today', 'moves', 'orders']);
    expect(mdfCards()).toEqual({ baths: ['A'] });
  });

  it('a hidden board ignores the answer of the former session and reads only when shown', async () => {
    await open(mdfPage());
    const former = deferred<CncTelegramTodayResponse>();
    api.today.mockReturnValueOnce(former.promise);
    await show(mdfPage(false));
    await show(mdfPage());
    await show(mdfPage(false));
    forgetReads();
    await step(changeSession);
    await step(() => former.resolve(today([bath('FORMER')])));
    await wait(60_000);
    expect(reads()).toEqual([]);
    expect(mdfCards()).toEqual({});

    await show(mdfPage());
    expect(mdfCards()).toEqual({ baths: ['A'] });
    expect(mdfCards('order')).toEqual({ orders: [String(BATH_ORDER_ID)] });
    forgetReads();
    await wait(15_000); // the overtaken read does not hold the timers
    expect(reads().sort()).toEqual(['moves', 'orders']);
  });

  it('late order cards of the former session are ignored', async () => {
    const former = deferred<OrderStatusBoardResponse>();
    api.mdfOrders.mockReturnValueOnce(former.promise);
    await open(mdfPage());
    expect(mdfCards('order')).toEqual({});
    api.today.mockImplementation(async () => today([bath('CURRENT', 602)]));
    await step(changeSession);
    await step(() => former.resolve(orderBoard([orderCard(BATH_ORDER_ID), orderCard(603)])));
    expect(mdfCards()).toEqual({ baths: ['CURRENT'] });
    expect(mdfCards('order')).toEqual({ orders: ['602'] });
  });
});

describe('MDF board: order history and the session', () => {
  it('a session change that keeps orders.view empties the order history, one without the right closes it', async () => {
    auth.permissions = ['orders.view'];
    await open(mdfPage());
    const history = () => root().findAllByType('mock-history-panel' as never);
    const historySwitch = () => host((props) => props['aria-label'] === 'Настройки отображения МДФ-доски')[0]
      .findAllByType('mock-switch' as never)[0];
    await step(() => historySwitch().props.onChange(true));
    await step(() => history()[0].props.onSelectedOrderChange(BATH_ORDER_ID, `Т-${BATH_ORDER_ID}`));
    const { mount } = history()[0].props;
    await wait(15_000);
    expect(history().map((panel) => panel.props)).toMatchObject([{ selectedOrderId: BATH_ORDER_ID, mount }]);
    await step(changeSession);
    expect(history().map((panel) => panel.props)).toMatchObject([{ selectedOrderId: null, selectedOrderNumber: null }]);
    expect(history()[0].props.mount).not.toBe(mount);

    auth.permissions = [];
    api.today.mockRejectedValue(new ApiError({ code: 'FORBIDDEN', message: 'forbidden', status: 403 }));
    await step(changeSession);
    expect(mdfCards()).toEqual({});
    expect(history()).toHaveLength(0);
    expect(historySwitch().props).toMatchObject({ checked: false, disabled: true });
    await step(() => historySwitch().props.onChange(true));
    expect(history()).toHaveLength(0);
  });
});

describe('one page switched between the order board and the MDF board', () => {
  const page = (url: string) => (
    <MemoryRouter initialEntries={[url]}><Navigation /><OrderStatusBoardPage /></MemoryRouter>
  );
  const MDF = '/order-board?flow=cnc';
  beforeEach(() => { api.orderBoard.mockImplementation(async () => orderBoard([orderCard(700)])); });

  it('each board shows only its own data, and an MDF read left behind holds nothing', async () => {
    const left = deferred<CncTelegramTodayResponse>();
    api.today.mockReturnValueOnce(left.promise);
    await open(page(MDF));
    await step(() => go('/order-board'));
    expect(boardCard(700)).toBeDefined();
    await step(() => left.resolve(today([bath('LEFT')])));
    expect(mdfCards()).toEqual({});
    expect(boardCard(700)).toBeDefined();
    forgetReads();
    await wait(30_000);
    expect(reads()).toEqual([]);

    await step(() => go(MDF));
    expect(boardCard(700)).toBeUndefined();
    expect(mdfCards()).toEqual({ baths: ['A'] });
    expect(mdfCards('order')).toEqual({ orders: [String(BATH_ORDER_ID)] });
    forgetReads();
    await wait(15_000);
    expect(reads().sort()).toEqual(['moves', 'orders']);
  });

  it('an order board read left behind does not come up on the MDF board, orders in flight neither on the order board', async () => {
    const left = deferred<OrderStatusBoardResponse>();
    api.orderBoard.mockReturnValueOnce(left.promise);
    await open(page('/order-board'));
    const mdfOrders = deferred<OrderStatusBoardResponse>();
    api.mdfOrders.mockReturnValueOnce(mdfOrders.promise);
    await step(() => go(MDF));
    await step(() => left.resolve(orderBoard([orderCard(701)])));
    expect(mdfCards()).toEqual({ baths: ['A'] });
    expect(boardCard(701)).toBeUndefined();

    await step(() => go('/order-board'));
    await step(() => mdfOrders.resolve(orderBoard([orderCard(BATH_ORDER_ID)])));
    expect(boardCard(700)).toBeDefined();
    expect(mdfCards('order')).toEqual({});
    await step(() => go(MDF));
    expect(mdfCards('order')).toEqual({ orders: [String(BATH_ORDER_ID)] });
  });
});

describe('MDF board: selected cards', () => {
  it('another period clears the selected relation and the opened detailed bath', async () => {
    await open(mdfPage());
    const bathView = () => root().findAll((node) => node.props.onOpenDetailed && node.props.detailed === false)[0];
    const relation = () => bathView().props.relationState;
    const detailedView = () => host((props) => String(props['aria-label']).startsWith('Подробный раскрой'));
    await step(() => host((props) => props['aria-label'] === 'Включить подробный режим')[0].props.onClick());
    await step(() => bathView().props.onSelect());
    await step(() => bathView().props.onOpenDetailed());
    expect(relation()).toBe('active');
    expect(detailedView()).toHaveLength(1);

    await choosePeriod('1нед');
    expect(mdfCards()).toEqual({ baths: ['A'] });
    expect(relation()).toBe('normal');
    expect(detailedView()).toHaveLength(0);
  });
});

describe('MDF board: an order card', () => {
  let path = '';
  const Location = () => { path = useLocation().pathname; return null; };
  const page = () => (
    <MemoryRouter initialEntries={['/mdf']}><Location /><MdfWorkBoardPage active /></MemoryRouter>
  );
  const card = () => boardCard(BATH_ORDER_ID);
  const click = (node: ReactTestInstance) => {
    const event = { stopPropagation: vi.fn(), preventDefault: () => undefined, target: 1, currentTarget: 1 };
    return step(() => node.props.onClick(event)).then(() => event);
  };
  const press = (key: string, target = 1) => step(() => card().props.onKeyDown({
    key, target, currentTarget: 1, preventDefault: () => undefined, stopPropagation: () => undefined,
  }));
  const relation = () => card().props['data-cnc-relation-state'];

  const flip = (setting: string) => {
    const label = root().findAllByType('label').find((node) => textOf(node).trim() === setting)!;
    const { checked, onChange } = label.findByType('mock-switch' as never).props;
    return step(() => onChange(!checked));
  };

  it('with the relations off and the history closed only the number is a button: it opens the order', async () => {
    await open(page());
    await flip('Связи');
    expect(card().props).toMatchObject({ role: undefined, tabIndex: -1, onClick: undefined });
    expect(relation()).toBeUndefined();
    const number = card().find((node) => node.props['aria-label'] === `Открыть заказ Т-${BATH_ORDER_ID}`);
    const event = await click(number);
    expect(event.stopPropagation).toHaveBeenCalled();
    expect(path).toBe(`/orders/show/${BATH_ORDER_ID}`);
  });

  it('a click, Enter or Space on the card selects its relations and drops the selection', async () => {
    await open(page());
    expect(card().props).toMatchObject({ role: 'button', tabIndex: 0 });
    expect(relation()).toBe('normal');
    await click(card());
    expect(relation()).toBe('active');
    await press('Enter');
    expect(relation()).toBe('normal');
    await press(' ');
    expect(relation()).toBe('active');
    await press('Enter', 2); // the key belongs to a button inside the card
    expect(relation()).toBe('active');
    expect(path).toBe('/mdf');
  });

  it('the full and the summary view have their own name element: antd measures its tooltip only on mount', async () => {
    await open(page());
    const name = () => card().find((node) => node.props.ellipsis);
    const bathView = () => root().findAll((node) => node.props.onOpenDetailed && node.props.detailed === false)[0];
    const full = name();
    expect(full.props.className).toBe('cnc-order-card__client');
    await step(() => host((props) => props['aria-label'] === 'Включить подробный режим')[0].props.onClick());
    expect(name() === full).toBe(true);
    await step(() => bathView().props.onOpenDetailed());
    expect(name().props.className).toBe('cnc-order-card__compact-client');
    expect(name() === full).toBe(false);
  });

  it('a finished order without a column of its own is shown grey, with the finished cards only', async () => {
    api.mdfOrders.mockImplementation(async () => orderBoard([{ ...orderCard(BATH_ORDER_ID), orderStatusIssuedOrLater: true }]));
    await open(page());
    expect(card()).toBeUndefined();
    await step(() => root().findAllByType('mock-checkbox' as never)
      .find((node) => textOf(node).trim() === 'Завершенные файлы и ванны')!.props.onChange({ target: { checked: true } }));
    expect(card().props.className).toContain('cnc-terminal-card--muted');
  });

  it('with the history open a click shows the history of the order', async () => {
    auth.permissions = ['orders.view'];
    await open(page());
    await flip('История');
    expect(card().props['aria-label']).toBe(`Показать историю заказа Т-${BATH_ORDER_ID}`);
    await click(card());
    expect(root().findByType('mock-history-panel' as never).props).toMatchObject({
      selectedOrderId: BATH_ORDER_ID, selectedOrderNumber: `Т-${BATH_ORDER_ID}`,
    });
    expect(path).toBe('/mdf');
  });
});

describe('MDF board: every kind of card', () => {
  const kinds = ['bath', 'bazisCutSet', 'order', 'packet'];
  /** An attribute of the four cards, by kind. */
  const shown = (attribute: string) => Object.fromEntries(kinds.map((kind) => [
    kind, mdfShells((props) => props['data-cnc-card-kind'] === kind)[0].findAll((node) => (
      typeof node.type === 'string' && node.props['data-cnc-card-view']))[0].props[attribute],
  ]));
  const all = (value: string) => Object.fromEntries(kinds.map((kind) => [kind, value]));
  const cardOf = (kind: string) => mdfShells((props) => props['data-cnc-card-kind'] === kind)[0];
  const event = { stopPropagation: () => undefined, target: 1, currentTarget: 1 };
  const deleted = <Item extends object>(card: { items: Item[] }) => (
    { ...card, items: card.items.map((item) => ({ ...item, orderDeleted: true })) });

  beforeEach(() => {
    api.today.mockImplementation(async () => fullToday({
      parsed: { packets: [packet('P')], bazisCutSets: [bazisCutSet(9001)] }, baths: { baths: [bath('A')] },
    }));
  });

  it.each(kinds)('compact view: the button of one card (%s) opens only that card', async (kind) => {
    window.localStorage.setItem('erp.status-board.cnc-card-display.7', 'compact');
    await open(mdfPage());
    expect(shown('data-cnc-card-view')).toEqual(all('compact'));
    await step(() => cardOf(kind).find((node) => node.props['aria-label'] === 'Показать стандартный вид карточки'
      && typeof node.type === 'string').props.onClick(event));
    expect(shown('data-cnc-card-view')).toEqual({ ...all('compact'), [kind]: 'standard' });
  });

  it.each(kinds)('a click on one card (%s) marks the others of its order as related', async (kind) => {
    await open(mdfPage());
    expect(shown('data-cnc-relation-state')).toEqual(all('normal'));
    await step(() => cardOf(kind).find((node) => node.props['data-cnc-card-view']).props.onClick(event));
    expect(shown('data-cnc-relation-state')).toEqual({ ...all('related'), [kind]: 'active' });
  });

  it('without the right to move production cards only the order card can be moved', async () => {
    const closed = () => Object.fromEntries(kinds.map((kind) => [kind, menuOf(cardOf(kind)).props.disabled === true]));
    await open(mdfPage());
    expect(closed()).toEqual({ bath: false, bazisCutSet: false, order: false, packet: false });
    const { menu } = menuOf(cardOf('bath')).props;
    auth.permissions = [];
    await step(changeSession);
    expect(closed()).toEqual({ bath: true, bazisCutSet: true, order: false, packet: true });
    // a menu opened before the right was taken away
    await step(() => menu.onClick({ key: 'move:baths_ready', domEvent: event }));
    expect(api.upsertMove).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Недостаточно прав для перемещения карточки.');
  });

  it('without the right to change stages a card moves forward but does not return', async () => {
    api.moves.mockImplementation(async () => movesResponse(manualMove('A', 'baths_ready')));
    auth.permissions = ['production.tasks.update'];
    await open(mdfPage());
    await moveMdfCard('A', 'baths');
    expect(toast.error).toHaveBeenCalledWith('Недостаточно прав для возврата карточки.');
    expect(root().findAllByType('mock-return-dialog' as never)).toHaveLength(0);
    api.upsertMove.mockResolvedValueOnce({ generatedAt: '', changed: true, move: manualMove('A', 'baths_laminated') });
    await moveMdfCard('A', 'baths_laminated');
    expect(mdfCards()).toEqual({ baths_laminated: ['A'] });
  });

  it('a bath without a cut number shows a dash, not the id of its cut job', async () => {
    api.today.mockImplementation(async () => today([{ ...bath('A'), displayCutNumber: null, cutJobId: 8421 }]));
    await open(mdfPage());
    expect(textOf(mdfCard('A'))).toContain('—');
    expect(textOf(mdfCard('A'))).not.toContain('8421');
  });

  it('the item table marks a deleted order and links to it, by the match when the item has no order', async () => {
    const own = packet('P');
    api.today.mockImplementation(async () => fullToday({ parsed: {
      packets: [deleted({ ...own, items: [{ ...own.items[0], orderId: null }] })], bazisCutSets: [deleted(bazisCutSet(9001))],
    } }) as CncTelegramTodayResponse);
    await open(mdfPage());
    for (const kind of ['packet', 'bazisCutSet']) {
      await step(() => cardOf(kind).find((node) => node.type === 'button' && node.props['aria-expanded'] === false
        && textOf(node).trim() === '1 дет.').props.onClick(event));
      const row = cardOf(kind).findAll((node) => node.props.role === 'row')[1];
      expect(row.props.className).toContain('order-deleted-reference-line');
      expect(textOf(row)).toContain('удалён');
      expect(textOf(row.findByType('button'))).toBe(`Т-${BATH_ORDER_ID}`);
    }
  });
});

describe('MDF board: a read by the timer renders only what changed', () => {
  // An element that was not rendered again keeps its props object.
  const rendered = () => new Map(mdfShells(() => true).map((shell) => [
    `${shell.props['data-cnc-card-kind']}:${shell.props['data-cnc-card-id']}`,
    shell.findAll((node) => typeof node.type === 'string').map((node) => node.props),
  ]));
  const renderedAgain = (before: ReturnType<typeof rendered>) => [...rendered()]
    .filter(([key, props]) => props.length !== before.get(key)?.length
      || props.some((own, index) => own !== before.get(key)![index]))
    .map(([key]) => key);

  it('equal data renders no card again, a changed order renders its own card', async () => {
    api.today.mockImplementation(async () => fullToday({
      parsed: { packets: [packet('P')], bazisCutSets: [bazisCutSet(9001)] }, baths: { baths: [bath('A'), bath('B', 502)] },
    }));
    await open(mdfPage());
    const before = rendered();
    expect([...before.keys()].sort()).toEqual(['bath:A', 'bath:B', 'bazisCutSet:9001', 'order:501', 'order:502', 'packet:P']);
    forgetReads();
    await wait(15_000);
    expect(reads().sort()).toEqual(['moves', 'orders']);
    expect(renderedAgain(before)).toEqual([]);

    api.mdfOrders.mockImplementation(async ({ orderIds }) => orderBoard(orderIds.map((id: number) => (
      id === 502 ? { ...orderCard(id), clientName: 'Тест Новое имя', version: 5 } : orderCard(id)
    ))));
    await wait(15_000);
    expect(renderedAgain(before)).toEqual(['order:502']);
  });
});

describe('MDF board: manual moves', () => {
  it('two moves in flight, the first fails late: only its card returns', async () => {
    api.today.mockImplementation(async () => today([bath('A'), bath('B')]));
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    api.upsertMove.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await open(mdfPage());

    await moveMdfCard('A', 'baths_ready');
    await moveMdfCard('B', 'baths_ready');
    expect(api.upsertMove.mock.calls).toEqual([['bath', 'A', 'baths_ready'], ['bath', 'B', 'baths_ready']]);
    expect(mdfCards().baths_ready.sort()).toEqual(['A', 'B']);

    await step(() => second.resolve({ generatedAt: '', changed: true, move: manualMove('B', 'baths_ready') }));
    // the control read after the failure stays open: the rollback alone must be right
    const control = deferred<unknown>();
    api.moves.mockReturnValueOnce(control.promise);
    await step(() => first.reject(new Error('Перемещение не сохранено')));
    expect(mdfCards()).toEqual({ baths: ['A'], baths_ready: ['B'] });
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledTimes(1);

    // then the board follows the server: a colleague has moved the second card on
    await step(() => control.resolve(movesResponse(manualMove('B', 'baths_laminated'))));
    expect(mdfCards()).toEqual({ baths: ['A'], baths_laminated: ['B'] });
  });

  it('a confirmed return is shown while the move of another card is still being saved', async () => {
    api.today.mockImplementation(async () => today([bath('A'), bath('B')]));
    api.moves.mockImplementation(async () => movesResponse(manualMove('A', 'baths_laminated')));
    const command = deferred<unknown>();
    api.upsertMove.mockReturnValueOnce(command.promise);
    await open(mdfPage());
    await moveMdfCard('B', 'baths_ready');
    await moveMdfCard('A', 'baths_ready');
    api.moves.mockImplementation(async () => movesResponse(manualMove('A', 'baths_ready')));
    await step(() => { void root().findAllByType('mock-return-dialog' as never)[0].props.onReturned(); });
    expect(mdfCards()).toEqual({ baths_ready: ['A', 'B'] });
    await step(() => command.reject(new Error('Перемещение не сохранено')));
    expect(mdfCards()).toEqual({ baths: ['B'], baths_ready: ['A'] });
  });

  it('a move saved while the session changed stays where the server put it', async () => {
    const command = deferred<unknown>();
    api.upsertMove.mockReturnValueOnce(command.promise);
    await open(mdfPage());
    await moveMdfCard('A', 'baths_ready');
    await step(changeSession);
    expect(mdfCards()).toEqual({ baths: ['A'] });
    // a colleague has moved the card on since: the answer of the former session does not know it
    api.moves.mockImplementation(async () => movesResponse(manualMove('A', 'baths_laminated')));
    await step(() => command.resolve({ generatedAt: '', changed: true, move: manualMove('A', 'baths_ready') }));
    expect(mdfCards()).toEqual({ baths_laminated: ['A'] });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('a card is neither moved on nor returned while its move is being saved', async () => {
    const command = deferred<unknown>();
    api.upsertMove.mockReturnValueOnce(command.promise);
    await open(mdfPage());
    await moveMdfCard('A', 'baths_ready');
    for (const column of ['baths_laminated', 'baths']) {
      await moveMdfCard('A', column);
      expect(toast.info).toHaveBeenLastCalledWith(
        'Предыдущее перемещение этой карточки ещё сохраняется. Повторите через несколько секунд.');
    }
    expect(mdfCards()).toEqual({ baths_ready: ['A'] });
    expect(api.upsertMove).toHaveBeenCalledTimes(1);
    expect(root().findAllByType('mock-return-dialog' as never)).toHaveLength(0);

    await step(() => command.resolve({ generatedAt: '', changed: true, move: manualMove('A', 'baths_ready') }));
    await moveMdfCard('A', 'baths');
    expect(root().findAllByType('mock-return-dialog' as never)).toHaveLength(1);
  });

  it('a card moved on while its return is being prepared is not returned', async () => {
    api.moves.mockImplementation(async () => movesResponse(manualMove('A', 'baths_ready')));
    await open(mdfPage());
    const mode = deferred<unknown>();
    api.engineMode.mockReturnValueOnce(mode.promise);
    await moveMdfCard('A', 'baths');
    const command = deferred<unknown>();
    api.upsertMove.mockReturnValueOnce(command.promise);
    await moveMdfCard('A', 'baths_laminated');
    await step(() => mode.resolve({ mode: 'legacy', publishedReads: false }));
    expect(root().findAllByType('mock-return-dialog' as never)).toHaveLength(0);
    expect(toast.info).toHaveBeenLastCalledWith(
      'Предыдущее перемещение этой карточки ещё сохраняется. Повторите через несколько секунд.');
    await step(() => command.resolve({ generatedAt: '', changed: true, move: manualMove('A', 'baths_laminated') }));
    expect(mdfCards()).toEqual({ baths_laminated: ['A'] });
  });

  it('a card dropped after its return dialog opened stays where it is', async () => {
    api.moves.mockImplementation(async () => movesResponse(manualMove('A', 'baths_ready')));
    await open(mdfPage());
    await moveMdfCard('A', 'baths');
    expect(root().findAllByType('mock-return-dialog' as never)).toHaveLength(1);
    await moveMdfCard('A', 'baths_laminated');
    expect(api.upsertMove).not.toHaveBeenCalled();
    expect(mdfCards()).toEqual({ baths_ready: ['A'] });
  });

  it('a card whose move was refused can be moved again', async () => {
    await open(mdfPage());
    api.upsertMove.mockRejectedValueOnce(new Error('Перемещение не сохранено'));
    await moveMdfCard('A', 'baths_ready');
    expect(mdfCards()).toEqual({ baths: ['A'] });
    api.upsertMove.mockResolvedValueOnce({ generatedAt: '', changed: true, move: manualMove('A', 'baths_ready') });
    await moveMdfCard('A', 'baths_ready');
    expect(mdfCards()).toEqual({ baths_ready: ['A'] });
  });

  it('a read by the timer does not cancel the full read that a refused move still owes', async () => {
    api.today.mockImplementation(async () => today([bath('A'), bath('B')]));
    const other = deferred<unknown>();
    await open(mdfPage());
    api.upsertMove.mockReturnValueOnce(other.promise).mockRejectedValueOnce(new Error('Нет связи'));
    await moveMdfCard('B', 'baths_ready');
    await moveMdfCard('A', 'baths_ready');
    await wait(15_000);
    const readsBefore = api.today.mock.calls.length;
    await step(() => other.resolve({ generatedAt: '', changed: true, move: manualMove('B', 'baths_ready') }));
    expect(api.today).toHaveBeenCalledTimes(readsBefore + 1);
  });

  it.each(['before the move is saved', 'after it'])('a refresh sent before a move and answered %s does not undo it', async (when) => {
    const command = deferred<unknown>();
    const refresh = deferred<unknown>();
    const save = () => step(() => command.resolve({ generatedAt: '', changed: true, move: manualMove('A', 'baths_ready') }));
    api.upsertMove.mockReturnValueOnce(command.promise);
    await open(mdfPage());
    api.moves.mockReturnValueOnce(refresh.promise);
    await wait(15_000);
    await moveMdfCard('A', 'baths_ready');
    if (when === 'after it') await save();
    await step(() => refresh.resolve(movesResponse()));
    expect(mdfCards()).toEqual({ baths_ready: ['A'] });
  });

  it('a move saved while a full read still waits for the cards stays in its place', async () => {
    const cards = deferred<CncTelegramTodayResponse>();
    await open(mdfPage());
    await show(mdfPage(false));
    api.today.mockReturnValueOnce(cards.promise);
    await show(mdfPage());
    api.upsertMove.mockResolvedValueOnce({ generatedAt: '', changed: true, move: manualMove('A', 'baths_ready') });
    await moveMdfCard('A', 'baths_ready');
    await step(() => cards.resolve(today([bath('A')])));
    expect(mdfCards()).toEqual({ baths_ready: ['A'] });
  });

  it('a move refused after a full read returns the card', async () => {
    const command = deferred<unknown>();
    api.upsertMove.mockReturnValueOnce(command.promise);
    await open(mdfPage());
    await moveMdfCard('A', 'baths_ready');
    await show(mdfPage(false));
    await show(mdfPage());
    expect(mdfCards()).toEqual({ baths_ready: ['A'] });
    const control = deferred<unknown>();
    api.moves.mockReturnValueOnce(control.promise);
    await step(() => command.reject(new Error('Перемещение не сохранено')));
    expect(mdfCards()).toEqual({ baths: ['A'] });
  });

  it('a move refused after a session change leaves the places of the new session', async () => {
    const command = deferred<unknown>();
    api.upsertMove.mockReturnValueOnce(command.promise);
    await open(mdfPage());
    await moveMdfCard('A', 'baths_ready');
    api.moves.mockImplementation(async () => movesResponse(manualMove('A', 'baths_laminated')));
    await step(changeSession);
    api.moves.mockReturnValueOnce(deferred<unknown>().promise);
    await step(() => command.reject(new Error('Перемещение не сохранено')));
    expect(mdfCards()).toEqual({ baths_laminated: ['A'] });
  });

  it.each([
    ['packet', 'P', { packets: [packet('P')] }],
    ['bazisCutSet', '9001', { bazisCutSets: [bazisCutSet(9001)] }],
  ] as const)('a saved move of a %s brings the new readiness of its bath, also when its answer was lost', async (kind, id, cards) => {
    for (const lost of [false, true]) {
      let saved = false;
      api.today.mockImplementation(async () => fullToday({
        parsed: cards, [saved ? 'baths_ready' : 'baths']: { baths: [{ ...bath('A'), ready: saved }] },
      }));
      api.moves.mockImplementation(async () => (saved ? movesResponse(manualMove(id, 'completed', kind)) : movesResponse()));
      api.upsertMove.mockImplementationOnce(async () => {
        saved = true;
        if (lost) throw new Error('Нет связи');
        return { generatedAt: '', changed: true, move: manualMove(id, 'completed', kind) };
      });
      await open(mdfPage());
      expect(mdfCards()).toEqual({ baths: ['A'] });
      const readsBefore = api.today.mock.calls.length;
      await moveMdfCard(id, 'completed');
      expect(mdfCards(kind)).toEqual({ completed: [id] });
      expect(mdfCards()).toEqual({ baths_ready: ['A'] });
      expect(api.today).toHaveBeenCalledTimes(readsBefore + 1);
      await close();
    }
  });

  it('a failed move whose result could not be read closes the moves', async () => {
    await open(mdfPage());
    api.upsertMove.mockRejectedValueOnce(new Error('Нет связи'));
    api.today.mockRejectedValueOnce(new Error('Нет связи'));
    await moveMdfCard('A', 'baths_ready');
    expect(root().findAll((node) => node.props.message === 'Актуальность доски не подтверждена').length).toBeGreaterThan(0);
    expect(menuOf(mdfCard('A')).props.disabled).toBe(true);
  });
});

describe('MDF board: manual moves and hidden columns', () => {
  const cases = [
    { kind: 'bath', id: 'A', own: 'baths', target: 'baths_ready', cards: { baths: [bath('A')] } },
    { kind: 'bazisCutSet', id: '9001', own: 'parsed', target: 'completed', cards: { bazisCutSets: [bazisCutSet(9001)] } },
    { kind: 'packet', id: 'P', own: 'parsed', target: 'completed', cards: { packets: [packet('P')] } },
  ] as const;

  it.each(cases)('the board could not be read again after a move: no $kind moves until it is', async ({ kind, id, own, cards }) => {
    const move = () => mdfShells((props) => props['data-cnc-card-id'] === id && props['data-cnc-card-kind'] === kind)[0];
    api.today.mockImplementation(async () => fullToday({ completed: { packets: [packet('Q')] }, [own]: cards }));
    api.upsertMove.mockResolvedValueOnce({ generatedAt: '', changed: true, move: manualMove('Q', 'completed_laminated', 'packet') });
    await open(mdfPage());
    api.today.mockRejectedValueOnce(new Error('Нет связи'));
    const openMenu = menuOf(move()).props.menu;
    await moveMdfCard('Q', 'completed_laminated');
    expect(menuOf(move()).props.disabled).toBe(true);
    await step(() => openMenu.onClick({ key: openMenu.items[0].children[0].key }));
    expect(api.upsertMove).toHaveBeenCalledTimes(1);
    await step(() => root().findAll((node) => node.props.message === 'Актуальность доски не подтверждена')[0].props.action.props.onClick());
    expect(menuOf(move()).props.disabled).toBe(false);
  });

  it('a failed refresh that overtook the read after a move closes the moves', async () => {
    api.today.mockImplementation(async () => fullToday({ completed: { packets: [packet('Q')] } }));
    api.upsertMove.mockResolvedValueOnce({ generatedAt: '', changed: true, move: manualMove('Q', 'completed_laminated', 'packet') });
    await open(mdfPage());
    api.today.mockReturnValueOnce(deferred<CncTelegramTodayResponse>().promise).mockRejectedValueOnce(new Error('Нет связи'));
    await moveMdfCard('Q', 'completed_laminated');
    await show(mdfPage(false));
    await show(mdfPage());
    expect(root().findAll((node) => node.props.message === 'Актуальность доски не подтверждена').length).toBeGreaterThan(0);
  });

  it('an opening that read the cards but not the orders leaves the moves closed', async () => {
    const blocked = () => root().findAll((node) => node.props.message === 'Актуальность доски не подтверждена').length > 0;
    api.today.mockImplementation(async () => fullToday({ completed: { packets: [packet('Q')] } }));
    api.upsertMove.mockResolvedValueOnce({ generatedAt: '', changed: true, move: manualMove('Q', 'completed_laminated', 'packet') });
    await open(mdfPage());
    api.today.mockRejectedValueOnce(new Error('Нет связи'));
    await moveMdfCard('Q', 'completed_laminated');
    await show(mdfPage(false));
    api.mdfOrders.mockRejectedValueOnce(new Error('Нет связи'));
    await show(mdfPage());
    expect(blocked()).toBe(true);
    await show(mdfPage(false));
    await show(mdfPage());
    expect(blocked()).toBe(false);
  });

  it.each(cases)('$kind moved from a hidden column is shown and counted where it was moved', async (
    { kind, id, own, target, cards },
  ) => {
    api.today.mockImplementation(async () => fullToday({ [own]: cards }));
    api.moves.mockImplementation(async () => movesResponse(manualMove(id, target, kind)));
    await open(mdfPage());
    const shown = { cards: mdfCards(kind), orders: mdfCards('order'), header: textOf(mdfColumn(target).findByType('header')) };
    expect(shown.cards).toEqual({ [target]: [id] });
    await close();

    hideColumns(own);
    await open(mdfPage());
    expect(mdfColumn(own)).toBeUndefined();
    expect(mdfColumn(target).props['aria-label']).toContain(': 1 ');
    expect({
      cards: mdfCards(kind), orders: mdfCards('order'), header: textOf(mdfColumn(target).findByType('header')),
    }).toEqual(shown);

    await close();
    await open(mdfPage(true, '/mdf?hideEmpty=1'));
    expect(mdfCards(kind)).toEqual({ [target]: [id] });
  });

  it.each(cases)('$kind stays hidden when its column is hidden and it was not moved, or was moved into a hidden one', async (
    { kind, id, own, target, cards },
  ) => {
    api.today.mockImplementation(async () => fullToday({ [own]: cards }));
    hideColumns(own);
    await open(mdfPage());
    expect(mdfCards(kind)).toEqual({});
    await close();

    api.moves.mockImplementation(async () => movesResponse(manualMove(id, target, kind)));
    hideColumns(target);
    await open(mdfPage());
    expect(mdfCards(kind)).toEqual({});
    expect(mdfColumn(own)).toBeDefined();
    expect(mdfColumn(target)).toBeUndefined();
  });

  it.each(cases)('$kind in a finished column appears only in a search, whatever its manual move', async (
    { kind, id, own, target, cards },
  ) => {
    const terminal = kind === 'bath' ? 'completed_baths' : 'completed_laminated';
    for (const [column, move] of [[own, terminal], [terminal, target]]) {
      api.today.mockImplementation(async () => fullToday({ [column]: cards }));
      api.moves.mockImplementation(async () => movesResponse(manualMove(id, move, kind)));
      hideColumns(own);
      await open(mdfPage());
      expect(mdfCards(kind)).toEqual({});
      expect(mdfColumn(terminal)).toBeUndefined();

      await step(() => { mdfSearch().onChange([choice('order', `Т-${BATH_ORDER_ID}`)]); });
      expect(mdfCards(kind)).toEqual({ [terminal]: [id] });
      await close();
    }
  });
});

describe('MDF board: a recalculated bath with another number of sheets', () => {
  const recalculated = { ...bath('A'), previousSheetCount: 5, sheets: Array.from({ length: 7 }, (_, index) => ({
    cutGroupId: 1, variant: 'auto' as const, sheetIndex: index, sheetNumber: index + 1, sheetWidthMm: 100, sheetHeightMm: 200,
  })) };
  const notes = () => host((props) => props.className === 'cnc-bath-card__sheet-change').map(textOf);

  it.each([
    ['baths', ['Листов было 5, стало 7']],
    ['baths_laminated', []],
  ] as const)('column %s shows %j', async (column, expected) => {
    api.today.mockImplementation(async () => today([recalculated, bath('B')], column));
    await open(mdfPage());
    expect(notes()).toEqual(expected);
  });
});

describe('MDF board: search by the cut number', () => {
  const numbered = (id: string, displayCutNumber: string, orderId: number) => (
    { ...bath(id, orderId), displayCutNumber }
  );

  beforeEach(() => {
    api.today.mockImplementation(async () => fullToday({
      parsed: { packets: [{ ...packet('P'), cuttingSequenceNo: 77 }] },
      baths: { baths: [numbered('A', 'В-1265', 601), numbered('B', 'В-1266', 602)] },
    }));
  });

  it('offers orders and cuts in two groups; a chosen cut keeps its card and its orders', async () => {
    await open(mdfPage());
    expect(mdfSearch().options).toEqual([
      { label: 'Заказы', options: ['Т-501', 'Т-601', 'Т-602'].map((name) => choice('order', name)) },
      { label: 'Раскрои', options: ['77', 'В-1265', 'В-1266'].map((number) => choice('cut', number)) },
    ]);
    expect(mdfSearch().value).toEqual([]);

    await step(() => { mdfSearch().onChange([choice('cut', 'В-1265')]); });
    expect(mdfSearch().value).toEqual([choice('cut', 'В-1265')]);
    expect(mdfCards()).toEqual({ baths: ['A'] });
    expect(mdfCards('packet')).toEqual({});
    expect(mdfCards('order')).toEqual({ orders: ['601'] });

    await step(() => { mdfSearch().onChange([...mdfSearch().value, choice('order', 'Т-602')]); });
    expect(mdfSearch().value).toEqual([choice('order', 'Т-602'), choice('cut', 'В-1265')]);
    expect(mdfCards()).toEqual({ baths: ['A', 'B'] });
    expect(mdfCards('order')).toEqual({ orders: ['601', '602'] });
  });

  it('with only baths with machine files shown, a cut is found by a file of any of its orders, an order by its own', async () => {
    api.today.mockImplementation(async () => fullToday({
      parsed: { packets: [packet('P')] },
      baths: { baths: [{ ...numbered('A', 'В-1265', 601), items: [...bath('A', 601).items, ...bath('A2').items] }] },
    }));
    await open(mdfPage());
    const bathsWithoutFiles = host((props) => (
      props['aria-label'] === 'Отображать карточки ванн без связанных файлов станка'
    ))[0];
    await step(() => { bathsWithoutFiles.props.onChange(false); });
    expect(mdfCards()).toEqual({ baths: ['A'] });

    await step(() => { mdfSearch().onChange([choice('cut', 'В-1265')]); });
    expect(mdfCards()).toEqual({ baths: ['A'] });
    await step(() => { mdfSearch().onChange([choice('order', 'Т-601')]); });
    expect(mdfCards()).toEqual({});
    // another cut in the search does not bring back the bath found by its order
    await step(() => { mdfSearch().onChange([choice('order', 'Т-601'), choice('cut', 'В-1300')]); });
    expect(mdfCards()).toEqual({});
  });

  it('is reset by the one-day period, by another date and by an opening of the board, as the order search is', async () => {
    const searchCut = () => step(() => { mdfSearch().onChange([choice('cut', 'В-1265')]); });
    await open(mdfPage());
    await searchCut();
    await choosePeriod('1 день');
    expect(mdfSearch().value).toEqual([]);

    await searchCut();
    expect(mdfSearch().value).toEqual([choice('cut', 'В-1265')]);
    await step(() => { host((props) => props['aria-label'] === 'Предыдущий день')[0].props.onClick(); });
    expect(mdfSearch().value).toEqual([]);

    await close();
    await open(mdfPage(true, `/mdf?flow=cnc&date=${TODAY}&cut=В-1265`));
    expect(mdfSearch().value).toEqual([]);
  });
});

const conflict = () => new ApiError({ code: 'ORDER_VERSION_CONFLICT', message: 'conflict', status: 409 });

// The same command from both boards: one request, a pending mark until the board is read again, a message.
describe.each([
  {
    board: 'order board', page: orderPage, keyPrefix: 'status-board-order', reads: api.orderBoard,
    move: () => chooseInMenu(boardCard(BATH_ORDER_ID), '3'),
    isPending: () => boardCard(BATH_ORDER_ID).props['aria-busy'] === true
      && String(boardCard(BATH_ORDER_ID).props.className).includes('status-board-card--pending'),
    failures: {
      denied: { error: ['Недостаточно прав для изменения статуса этого заказа.'] },
      unavailable: { warning: ['Статус больше недоступен. Каталог доски обновляется.'] },
      other: {
        warning: ['Результат команды не подтверждён. Загружается актуальное состояние заказа.'],
        info: ['Актуальное состояние заказа загружено с сервера.'],
      },
    },
  },
  {
    board: 'MDF board', page: mdfPage, keyPrefix: 'mdf-board-order-status', reads: api.today,
    move: () => moveMdfCard(String(BATH_ORDER_ID), 'orders_ready'),
    // present behaviour: this board has no visible mark, the card only cannot be moved again
    isPending: () => menuOf(mdfCard(String(BATH_ORDER_ID))).props.disabled === true,
    failures: {
      denied: { error: ['Недостаточно прав для изменения статуса этого заказа.'] },
      unavailable: { warning: ['Целевой статус больше недоступен. Доска обновляется.'] },
      other: { error: ['Нет связи'] },
    },
  },
])('order status move from the $board', ({ page, keyPrefix, reads, move, isPending, failures }) => {
  beforeEach(() => { api.orderBoard.mockImplementation(async () => orderBoard([orderCard(BATH_ORDER_ID)])); });

  it('success', async () => {
    const command = deferred<unknown>();
    api.changeOrderStatus.mockReturnValueOnce(command.promise);
    await open(page());
    expect(isPending()).toBe(false);

    await move();
    expect(api.changeOrderStatus.mock.calls).toEqual([
      [BATH_ORDER_ID, { orderStatusId: 3, version: 4, idempotencyKey: `${keyPrefix}:key` }],
    ]);
    expect(isPending()).toBe(true);
    expect(toast.success).not.toHaveBeenCalled();

    const readsBefore = reads.mock.calls.length;
    await step(() => command.resolve({}));
    expect(reads).toHaveBeenCalledTimes(readsBefore + 1);
    expect(isPending()).toBe(false);
    expect(toast.success.mock.calls).toEqual([[`Заказ Т-${BATH_ORDER_ID}: статус «Готов к выдаче» применён.`]]);
  });

  it('failure', async () => {
    const command = deferred<unknown>();
    api.changeOrderStatus.mockReturnValueOnce(command.promise);
    await open(page());
    await move();
    expect(isPending()).toBe(true);

    const readsBefore = reads.mock.calls.length;
    await step(() => command.reject(conflict()));
    expect(reads).toHaveBeenCalledTimes(readsBefore + 1);
    expect(isPending()).toBe(false);
    expect(toast.warning.mock.calls).toEqual([['Заказ уже изменён другим пользователем. Доска обновляется.']]);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('a session change while the command runs: its outcome is not reported', async () => {
    const command = deferred<unknown>();
    api.changeOrderStatus.mockReturnValueOnce(command.promise);
    await open(page());
    await move();
    await step(changeSession);
    await step(() => command.resolve({}));
    expect(toast.success).not.toHaveBeenCalled();
    expect(isPending()).toBe(false);
  });

  it('a session change while the command runs: its failure is not reported either', async () => {
    const command = deferred<unknown>();
    api.changeOrderStatus.mockReturnValueOnce(command.promise);
    await open(page());
    await move();
    await step(changeSession);
    await step(() => command.reject(conflict()));
    Object.values(toast).forEach((mock) => expect(mock).not.toHaveBeenCalled());
    expect(isPending()).toBe(false);
  });

  it('a full read while the command runs keeps the mark', async () => {
    api.changeOrderStatus.mockReturnValueOnce(deferred<unknown>().promise);
    await open(page());
    await move();
    await step(changeSession);
    expect(isPending()).toBe(true);
  });

  it('the board could not be read again after the move: no further move until it is', async () => {
    const menu = () => menuOf(mdfCard(String(BATH_ORDER_ID)) ?? boardCard(BATH_ORDER_ID));
    const blocked = () => root().findAll((node) => node.props.message === 'Актуальность доски не подтверждена')[0];
    await open(page());
    reads.mockRejectedValueOnce(new Error('Нет связи'));
    await move();
    expect(menu().props.disabled).toBe(true);
    await step(() => blocked().props.action.props.onClick());
    expect(blocked()).toBeUndefined();
    expect(menu().props.disabled).toBe(false);
  });

  it.each([
    ['denied', new ApiError({ code: 'PERMISSION_DENIED', message: 'denied', status: 403 })],
    ['unavailable', new ApiError({ code: 'STATUS_NOT_FOUND', message: 'gone', status: 404 })],
    ['other', new Error('Нет связи')],
  ] as const)('failure: %s', async (kind, failure) => {
    api.changeOrderStatus.mockRejectedValueOnce(failure);
    await open(page());
    const readsBefore = reads.mock.calls.length;
    // the mark stays until the board is read again
    const answer = deferred<never>();
    const usual = reads.getMockImplementation()!;
    reads.mockImplementationOnce(async (...args: unknown[]) => { await answer.promise.catch(() => undefined); return usual(...args); });
    await move();
    expect(reads).toHaveBeenCalledTimes(readsBefore + 1);
    expect(isPending()).toBe(true);
    await step(() => answer.reject(undefined));
    expect(isPending()).toBe(false);
    expect(Object.fromEntries(Object.entries(toast)
      .filter(([, mock]) => mock.mock.calls.length > 0)
      .map(([level, mock]) => [level, mock.mock.calls.flat()]))).toEqual(failures[kind]);
  });
});

it('an order moved on the MDF board can be moved again only with its new version, no other order moves until then', async () => {
  api.today.mockImplementation(async () => today([bath('A'), bath('B', 502)]));
  await open(mdfPage());
  const card = () => menuOf(mdfCard(String(BATH_ORDER_ID)));
  const other = () => menuOf(mdfCard('502'));
  expect(other().props.disabled).toBe(false);
  const orders = deferred<OrderStatusBoardResponse>();
  api.mdfOrders.mockReturnValueOnce(orders.promise);
  await moveMdfCard(String(BATH_ORDER_ID), 'orders_ready');
  expect([card(), other()].map((menu) => menu.props.disabled)).toEqual([true, true]);
  await step(() => orders.resolve(orderBoard([{ ...orderCard(BATH_ORDER_ID), version: 5 }, orderCard(502)])));
  expect([card(), other()].map((menu) => menu.props.disabled)).toEqual([false, false]);
  await moveMdfCard(String(BATH_ORDER_ID), 'orders_ready');
  expect(api.changeOrderStatus.mock.calls.map(([, command]) => command.version)).toEqual([4, 5]);
});

describe('MDF board: scrolling', () => {
  const rect = (left: number, top: number, width: number, height: number) => (
    { left, top, width, height, right: left + width, bottom: top + height }
  );
  const scroller = (area: ReturnType<typeof rect>, scrollWidth: number, scrollHeight: number) => ({
    ...nodeMock(), getBoundingClientRect: () => area, scrollTo: vi.fn(),
    clientWidth: area.width, clientHeight: area.height, scrollWidth, scrollHeight,
  });
  const scrollers = () => ({
    viewport: scroller(rect(100, 100, 1000, 700), 3000, 2000),
    topScrollbar: scroller(rect(100, 80, 1000, 16), 3000, 16),
    cards: scroller(rect(200, 200, 300, 500), 300, 1500),
    ordersColumn: { ...nodeMock(), getBoundingClientRect: () => rect(200, 100, 300, 600) },
  });
  let nodes: ReturnType<typeof scrollers>;
  const openBoard = () => {
    nodes = scrollers();
    return open(mdfPage(), ({ props }) => {
      if (props.id === 'status-board-viewport') return nodes.viewport;
      if (props.className === 'status-board-scrollbar') return nodes.topScrollbar;
      if (props['data-status-board-column-key'] === 'orders') return nodes.ordersColumn;
      // only the columns of orders listen to their own scroll
      if (props.className === 'status-board-column__cards' && props.onScroll) return nodes.cards;
      return nodeMock();
    });
  };
  const button = (name: string) => host((props) => String(props['aria-label']).startsWith('Прокрутить')
    && String(props['aria-label']).endsWith(name))[0];
  const shown = () => ({ left: Boolean(button('влево')), right: Boolean(button('вправо')) });
  const scrollBoard = (position: { scrollLeft?: number; scrollTop?: number }) => {
    Object.assign(nodes.viewport, position);
    return step(() => host((props) => props.id === 'status-board-viewport')[0].props.onScroll({ currentTarget: nodes.viewport }));
  };
  const scrollTopScrollbar = (scrollLeft: number) => {
    nodes.topScrollbar.scrollLeft = scrollLeft;
    return step(() => host((props) => props.className === 'status-board-scrollbar')[0]
      .props.onScroll({ currentTarget: nodes.topScrollbar }));
  };

  it('a button scrolls most of a screen; until it arrives the buttons follow the target and the top scrollbar is not heard', async () => {
    await openBoard();
    expect(shown()).toEqual({ left: false, right: true });

    await step(() => button('вправо').props.onClick());
    expect(shown()).toEqual({ left: true, right: true });
    // the board has not moved yet, so there is nothing to scroll back
    await step(() => button('влево').props.onClick());
    expect(nodes.viewport.scrollTo.mock.calls).toEqual([[{ left: 820, behavior: 'smooth' }]]);
    expect(shown()).toEqual({ left: true, right: true });

    await scrollBoard({ scrollLeft: 1 });
    expect(shown()).toEqual({ left: true, right: true });
    expect(nodes.topScrollbar.scrollLeft).toBe(1);
    await scrollTopScrollbar(0);
    expect(nodes.viewport.scrollLeft).toBe(1);

    await scrollBoard({ scrollLeft: 819 });
    await scrollTopScrollbar(0);
    expect(nodes.viewport.scrollLeft).toBe(0);
    expect(shown()).toEqual({ left: false, right: true });
  });

  it('a button stops at the end of the board and hides at once', async () => {
    await openBoard();
    await scrollBoard({ scrollLeft: 1500 });
    await step(() => button('вправо').props.onClick());
    expect(nodes.viewport.scrollTo.mock.calls).toEqual([[{ left: 2000, behavior: 'smooth' }]]);
    expect(shown()).toEqual({ left: true, right: false });

    await scrollBoard({ scrollLeft: 2000 });
    await step(() => button('влево').props.onClick());
    expect(nodes.viewport.scrollTo.mock.calls[1]).toEqual([{ left: 1180, behavior: 'smooth' }]);
  });

  it('the board goes back to its top', async () => {
    await openBoard();
    expect(button('МДФ-доску наверх')).toBeUndefined();
    await scrollBoard({ scrollTop: 50 });
    expect(button('МДФ-доску наверх').props.style).toEqual({ left: 600 });
    await step(() => button('МДФ-доску наверх').props.onClick());
    expect(nodes.viewport.scrollTo.mock.calls).toEqual([[{ top: 0, behavior: 'smooth' }]]);
    expect(button('МДФ-доску наверх')).toBeUndefined();
  });

  it('a column of orders goes back to its top; its button is shown only while the column is on the screen', async () => {
    const columnButtons = () => host((props) => props.className === 'cnc-order-column-scroll-top');
    const scrollCards = () => step(() => mdfColumn('orders')
      .findAll((node) => node.type === 'div' && node.props.className === 'status-board-column__cards')[0]
      .props.onScroll({ currentTarget: nodes.cards }));
    await openBoard();
    await wait(16);
    expect(columnButtons()).toHaveLength(0);

    nodes.cards.scrollTop = 40;
    await scrollCards();
    expect(columnButtons().map((node) => node.props.style)).toEqual([{ left: 350 }]);

    for (const outside of [rect(-300, 100, 300, 600), rect(1590, 100, 300, 600), rect(200, -600, 300, 600), rect(200, 850, 300, 600)]) {
      nodes.ordersColumn.getBoundingClientRect = () => outside;
      await scrollCards();
      expect(columnButtons()).toHaveLength(0);
    }

    nodes.ordersColumn.getBoundingClientRect = () => rect(0, 100, 60, 600);
    await scrollCards();
    expect(columnButtons().map((node) => node.props.style)).toEqual([{ left: 58 }]);
    await step(() => columnButtons()[0].props.onClick({ currentTarget: nodeMock() }));
    expect(nodes.cards.scrollTo.mock.calls).toEqual([[{ top: 0, behavior: 'smooth' }]]);
    expect(columnButtons()).toHaveLength(0);
  });

  it('a card held by a finger at the edge scrolls the board and the column under it until it is released', async () => {
    await openBoard();
    vi.stubGlobal('Element', class {});
    const underFinger = { ...nodeMock(), closest: () => ({ ...nodeMock(), querySelector: () => nodes.cards }) };
    Object.assign(document, { elementFromPoint: () => underFinger });
    const touch = (x: number, y: number) => ({
      target: nodeMock(), currentTarget: { ...nodeMock(), closest: () => nodes.viewport },
      touches: [{ clientX: x, clientY: y }], cancelable: true, preventDefault: vi.fn(),
    });
    const held = () => String(mdfCard('A').props.className).includes('--touch-ready');

    // moved further than the slop before the long press: this is a scroll of the page
    await step(() => mdfCard('A').props.onTouchStartCapture(touch(600, 400)));
    await step(() => mdfCard('A').props.onTouchMoveCapture(touch(613, 400)));
    await wait(500);
    expect(held()).toBe(false);

    await step(() => mdfCard('A').props.onTouchStartCapture(touch(600, 400)));
    await wait(419);
    expect(held()).toBe(false);
    await wait(1);
    expect(held()).toBe(true);
    await wait(32);
    expect([nodes.viewport.scrollLeft, nodes.cards.scrollTop]).toEqual([0, 0]);

    const moved = touch(1100, 700);
    await step(() => mdfCard('A').props.onTouchMoveCapture(moved));
    expect(moved.preventDefault).toHaveBeenCalledTimes(1);
    await wait(16);
    expect([nodes.viewport.scrollLeft, nodes.cards.scrollTop]).toEqual([18, 18]);

    await step(() => mdfCard('A').props.onTouchEndCapture());
    await wait(100);
    expect(held()).toBe(false);
    expect([nodes.viewport.scrollLeft, nodes.cards.scrollTop]).toEqual([18, 18]);
  });
});

// «Переделка» is set only by the rework command: the board opens its form and sends no status command.
describe('status «Переделка» chosen on the order board', () => {
  const requests: ReworkStartRequest[] = [];
  let unsubscribe: () => void = () => undefined;
  beforeEach(() => {
    requests.length = 0;
    unsubscribe = subscribeReworkStart((request) => { requests.push(request); });
    rework.ids.add(4);
    api.orderBoard.mockImplementation(async () => {
      const response = orderBoard([orderCard(BATH_ORDER_ID)]);
      const [first] = response.columns;
      const status = { ...first.status, id: 4, name: 'Переделка', sortOrder: 4 };
      return { ...response, columns: [...response.columns, { ...first, key: '4', total: 0, cards: [], status }] };
    });
  });
  afterEach(() => unsubscribe());

  it('opens the rework form; the board is read again when the rework is started', async () => {
    await open(orderPage());
    await chooseInMenu(boardCard(BATH_ORDER_ID), '4');
    expect(requests.map((request) => request.orderId)).toEqual([BATH_ORDER_ID]);
    expect(api.changeOrderStatus).not.toHaveBeenCalled();
    expect(boardCard(BATH_ORDER_ID).props['aria-busy']).toBe(false);

    const readsBefore = api.orderBoard.mock.calls.length;
    await step(() => requests[0].onDone!({ version: 5 }));
    expect(api.orderBoard).toHaveBeenCalledTimes(readsBefore + 1);
  });

  it('explains itself and sends nothing while the rework statuses are not known', async () => {
    rework.ready = false;
    await open(orderPage());
    await chooseInMenu(boardCard(BATH_ORDER_ID), '4');
    expect(rework.explainNotReady).toHaveBeenCalledTimes(1);
    expect(requests).toEqual([]);
    expect(api.changeOrderStatus).not.toHaveBeenCalled();
  });
});
