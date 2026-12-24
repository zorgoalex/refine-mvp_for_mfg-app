import type {
  CncHistoricalBathReadiness,
  CncHistoricalReadinessSource,
  CncTelegramTodayColumn,
} from '../../api/types/cncTelegramApi.types';
import type {
  MdfBoardManualMoveTargetColumn,
  OrderStatusBoardCard,
} from '../../api/types/orderStatusBoardApi.types';
import type { MdfBoardHiddenStatusesSetting, OrderStatusBoardSortPreference } from './model';

/** Everything the MDF board reads to place an order card. Only the fields the calculation uses are filled in. */
export interface ReadinessBoard {
  columns: CncTelegramTodayColumn[];
  manualMoves: Partial<Record<string, MdfBoardManualMoveTargetColumn>>;
  historicalBathReadiness: CncHistoricalBathReadiness[];
  historicalSources: CncHistoricalReadinessSource[];
  cards: OrderStatusBoardCard[];
  hiddenSetting: MdfBoardHiddenStatusesSetting | null;
  sortPreference: OrderStatusBoardSortPreference;
}

// The order the server sends the columns in.
const COLUMN_KEYS = [
  'parsed', 'completed', 'baths', 'baths_ready', 'completed_laminated', 'baths_laminated', 'completed_baths',
] as const;
const FILE_COLUMNS = ['parsed', 'completed', 'completed_laminated'] as const;
const BATH_COLUMNS = ['baths', 'baths_ready', 'baths_laminated', 'completed_baths'] as const;

const ORDER_IDS = [1, 2, 3];
const STATUSES = [
  { orderStatusId: 1, orderStatusName: 'Новый', orderStatusIssuedOrLater: false },
  { orderStatusId: 2, orderStatusName: 'В производстве', orderStatusIssuedOrLater: false },
  { orderStatusId: 3, orderStatusName: 'Готов к выдаче', orderStatusIssuedOrLater: false },
  { orderStatusId: 4, orderStatusName: 'Выдан', orderStatusIssuedOrLater: true },
  { orderStatusId: 5, orderStatusName: 'Завершён', orderStatusIssuedOrLater: true },
];
const HIDDEN_SETTINGS: Array<MdfBoardHiddenStatusesSetting | null> = [
  null,
  { orderStatusIds: [4, 5] },
  { cardRules: [{ cardKind: 'bath', orderStatusIds: [1, 4, 5] }, { cardKind: 'bazisCutSet', orderStatusIds: [1, 4, 5] }] },
  { cardRules: [{ cardKind: 'bath', orderStatusIds: [1, 5] }] },
];
const OTHER_MATERIALS = ['ЛДСП 16 мм', 'МДФ + ЛДСП', 'Белый глянец', 'не определено', '—', ''];

/** mulberry32: the same seed gives the same board on every machine. */
function createRandom(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  return {
    int,
    chance: (probability: number) => next() < probability,
    pick: <T>(values: readonly T[]): T => values[int(0, values.length - 1)],
    list: <T>(min: number, max: number, create: (index: number) => T): T[] =>
      Array.from({ length: int(min, max) }, (_, index) => create(index)),
  };
}

/**
 * One small random board. Three orders with two positions each keep it dense, so files, BASIS sets, baths
 * and history meet on the same position, and the rare branches of the readiness calculation are really taken.
 */
export function generateReadinessBoard(seed: number): ReadinessBoard {
  const { int, chance, pick, list } = createRandom(seed);

  const position = () => {
    const orderId = chance(0.93) ? pick(ORDER_IDS) : pick([0, -1]);
    return {
      orderId,
      detailId: chance(0.75) ? orderId * 10 + int(1, 2) : pick([null, 0]),
      detailNumber: chance(0.6) ? int(1, 2) : pick([null, 0]),
      quantity: chance(0.93) ? int(1, 4) : pick([0, -2, 1.5]),
    };
  };
  // Half of the cards belong to one order, as only such cards are regularly hidden by an order status.
  // A stray item without a real order must keep the card from being hidden.
  const positions = () => {
    const items = list(chance(0.1) ? 0 : 1, 3, position);
    const kept = chance(0.5) ? items.filter((item) => item.orderId === items[0].orderId) : items;
    return chance(0.15) ? [...kept, { ...position(), orderId: 0 }] : kept;
  };

  const packet = (packetId: string) => ({
    packetId,
    externalPacketKey: chance(0.04) ? 'ldsp-1' : 'key-1',
    programName: chance(0.04) ? 'osb 1.nc' : pick(['1.nc', null]),
    materialName: chance(0.85) ? 'МДФ 16 мм' : pick(OTHER_MATERIALS),
    comments: chance(0.04) ? ['весь заказ', 'фанера 18'] : [],
    rework: chance(0.12),
    items: positions().map(({ orderId, detailId, ...item }, index) => ({
      ...item,
      packetItemId: `${packetId}-${index}`,
      orderId: chance(0.3) ? pick([null, ...ORDER_IDS]) : orderId,
      matchOrderId: chance(0.2) ? null : orderId,
      matchDetailId: detailId,
    })),
  });
  const bazisCutSet = (bazisCutSetId: number) => ({
    bazisCutSetId,
    items: positions().map((item) => ({
      ...item,
      orderId: chance(0.05) ? null : item.orderId,
      materialName: chance(0.85) ? 'МДФ 16 мм' : pick(OTHER_MATERIALS),
    })),
  });
  const bath = (bathCardId: string) => ({
    bathCardId,
    ...(chance(0.3) ? { compositionComplete: chance(0.5) } : {}),
    items: positions().map((item, index) => ({ ...item, bathItemId: `${bathCardId}-${index}` })),
  });

  const columns = COLUMN_KEYS.map((key) => ({
    key, title: key, total: 0, packets: [], baths: [], bazisCutSets: [],
  })) as CncTelegramTodayColumn[];
  const column = (key: CncTelegramTodayColumn['key']) => columns.find((candidate) => candidate.key === key);
  list(1, 3, (index) => column(pick(FILE_COLUMNS)).packets.push(packet(`P${index + 1}`) as never));
  list(0, 2, (index) => column(pick(FILE_COLUMNS)).bazisCutSets.push(bazisCutSet(index + 1) as never));
  list(1, 3, (index) => column(pick(BATH_COLUMNS)).baths.push(bath(`V${index + 1}`) as never));
  // The same bath twice, with another composition: only the first one counts.
  if (chance(0.15)) column(pick(BATH_COLUMNS)).baths.push(bath('V1') as never);
  // An older backend sends no BASIS sets at all.
  if (chance(0.1)) columns.forEach((candidate) => { delete candidate.bazisCutSets; });

  const cards = ORDER_IDS.filter(() => chance(0.9)).map((orderId) => {
    const details = list(chance(0.1) ? 0 : 1, 2, (index) => ({
      detailId: chance(0.95) ? orderId * 10 + index + 1 : 0,
      detailNumber: chance(0.8) ? index + 1 : pick([null, 1]),
      quantity: int(1, 4),
      bazisCutQuantity: 0,
    }));
    return {
      orderId,
      orderName: pick(['Т-2', 'Т-10', `Т-${orderId}`]),
      ...pick(STATUSES),
      priority: int(1, 2),
      plannedCompletionDate: pick([null, '2026-12-01', '2026-12-02']),
      updatedAt: pick(['2026-12-01T10:00:00Z', '2026-12-02T10:00:00Z']),
      partsCount: details.reduce((sum, detail) => sum + detail.quantity, 0) + (chance(0.15) ? 1 : 0),
      details,
    };
  }) as OrderStatusBoardCard[];

  // History takes its ids from the same small range as the visible cards, so it repeats them and itself.
  const historicalSources = list(0, 4, () => {
    const kind = pick(['packet', 'bazisCutSet', 'bath'] as const);
    const items = positions().filter((item) => item.orderId > 0);
    const owners = items.map((item) => item.orderId as number | null);
    if (chance(0.35)) owners.push(pick([null, 0, ...ORDER_IDS]));
    return {
      kind,
      cardId: `${{ packet: 'P', bazisCutSet: '', bath: 'V' }[kind]}${int(1, 5)}`,
      column: kind === 'bath' ? pick(BATH_COLUMNS) : pick(FILE_COLUMNS),
      linkedOrders: owners.map((orderId) => ({ orderId, ...pick(STATUSES) })),
      items,
    };
  });
  const historicalBathReadiness = list(0, chance(0.4) ? 2 : 0, () => ({
    bathCardId: `V${int(1, 5)}`,
    forced: false,
    items: positions(),
  })) as CncHistoricalBathReadiness[];

  const manualMoves: ReadinessBoard['manualMoves'] = {};
  for (const id of [1, 2, 3, 4, 5]) {
    // A few moves aim at a column of another card kind and must be ignored.
    if (chance(0.3)) manualMoves[`packet:P${id}`] = pick(chance(0.9) ? FILE_COLUMNS : BATH_COLUMNS);
    if (chance(0.3)) manualMoves[`bazisCutSet:${id}`] = pick(chance(0.9) ? FILE_COLUMNS : BATH_COLUMNS);
    if (chance(0.3)) manualMoves[`bath:V${id}`] = pick(chance(0.9) ? BATH_COLUMNS : FILE_COLUMNS);
    // Order cards are never moved by hand.
    if (chance(0.1)) manualMoves[`order:${id}`] = pick(['orders', 'orders_ready', 'orders_issued'] as const);
  }

  return {
    columns,
    manualMoves,
    historicalBathReadiness,
    historicalSources,
    cards,
    hiddenSetting: pick(HIDDEN_SETTINGS),
    sortPreference: {
      sortBy: pick(['priority', 'orderNumber', 'plannedDate', 'updatedAt'] as const),
      sortOrder: pick(['asc', 'desc'] as const),
    },
  };
}
