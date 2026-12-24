/**
 * Backend PORT of the MDF board's browser-side ORDER readiness.
 *
 * Source: `src/pages/orderStatusBoard/OrderStatusBoardPage.tsx`
 *   - buildCncOrderReadiness            -> buildLegacyOrderReadiness
 *   - cncReadinessDetailKey             -> legacyReadinessDetailKey
 *   - normalizeCncOrderReadiness        -> normalizeLegacyOrderReadiness
 *   - splitCncOrderCardsByManualColumn  -> splitLegacyOrderColumn
 *   - resolveCncOrderStatusColumn, normalizeCncOrderStatusName,
 *     compareCncOrderBoardCards (+ helpers), resolveCncManualTarget,
 *     isCncManualMoveAllowed, cncManualMoveStorageKey
 * and from `src/pages/orderStatusBoard/model.ts`:
 *   - CNC_COLUMNS, indexCncOrderComposition, cncOrderDetailSourceKeys
 * and from `src/pages/orderStatusBoard/cncDetailedMachine.ts`:
 *   - cncMaterialNameIsMdf, cncPacketCountsForMdfReadiness
 *
 * The comparison job must reproduce the browser byte for byte, so this file
 * must stay IDENTICAL in behaviour to those functions. Drift is caught by the
 * shared fixtures `legacy-order-readiness.fixtures.json`, run against the
 * browser functions (`src/pages/orderStatusBoard/legacyReadinessParity.test.ts`)
 * and against this port (`legacy-order-readiness.test.ts`). Change the browser
 * code and this file together, then regenerate the fixtures.
 *
 * Pure TypeScript: no I/O, no browser or framework imports.
 */
import {
  CNC_MDF_MATERIAL_MARKER_PATTERN_SOURCE,
  CNC_OTHER_MATERIAL_MARKER_PATTERN_SOURCE,
} from '../../../shared/cnc-material';

// ---------------------------------------------------------------------------
// Input types (plain data; the subset of the browser DTOs the logic reads)
// ---------------------------------------------------------------------------

export type LegacyCardColumnKey =
  | 'parsed'
  | 'completed'
  | 'baths'
  | 'baths_ready'
  | 'completed_laminated'
  | 'baths_laminated'
  | 'completed_baths';

export type LegacyOrderColumnKey = 'orders' | 'orders_ready' | 'orders_issued';
export type LegacyDisplayColumnKey = LegacyCardColumnKey | LegacyOrderColumnKey;
export type LegacyManualCardKind = 'packet' | 'bazisCutSet' | 'bath' | 'order';

/** `${kind}:${cardId}` -> target column. */
export type LegacyManualMoveState = Partial<Record<string, LegacyDisplayColumnKey>>;

export interface LegacyPacketItem {
  packetItemId: string;
  orderId: number | null;
  detailNumber: number | null;
  quantity: number;
  matchOrderId: number | null;
  matchDetailId: number | null;
}

export interface LegacyPacket {
  packetId: string;
  externalPacketKey: string;
  programName: string | null;
  materialName: string;
  comments: string[];
  rework: boolean;
  items: LegacyPacketItem[];
}

export interface LegacyBazisCutSetItem {
  orderId: number | null;
  detailId: number | null;
  detailNumber: number | null;
  materialName: string;
  quantity: number;
}

export interface LegacyBazisCutSet {
  bazisCutSetId: number;
  items: LegacyBazisCutSetItem[];
}

export interface LegacyBathItem {
  bathItemId: string;
  orderId: number;
  detailId: number;
  detailNumber: number | null;
  quantity: number;
}

export interface LegacyBath {
  bathCardId: string;
  items: LegacyBathItem[];
}

export interface LegacyColumn {
  key: LegacyCardColumnKey;
  packets: LegacyPacket[];
  baths: LegacyBath[];
  bazisCutSets?: LegacyBazisCutSet[];
}

export interface LegacyHistoricalReadinessSource {
  kind: 'packet' | 'bazisCutSet' | 'bath';
  cardId: string;
  column: LegacyCardColumnKey;
  items: Array<{
    orderId: number;
    detailId: number | null;
    detailNumber: number | null;
    quantity: number;
  }>;
}

export interface LegacyOrderCardDetail {
  detailId: number;
  detailNumber: number | null;
  quantity: number;
  bazisCutQuantity?: number;
}

export interface LegacyOrderCard {
  orderId: number;
  orderName: string;
  orderStatusName: string;
  priority: number;
  plannedCompletionDate: string | null;
  updatedAt: string;
  partsCount: number;
  details: LegacyOrderCardDetail[];
}

export interface LegacyPositionQuantities {
  cut: number;
  rolled: number;
}

export interface LegacyOrderReadiness {
  totalDetails: number;
  cutDetails: number;
  rolledDetails: number;
  remainingDetails: number;
  positionQuantities?: ReadonlyMap<string, LegacyPositionQuantities>;
  creditedQuantities?: LegacyPositionQuantities;
}

export interface LegacyOrderBoardCard {
  card: LegacyOrderCard;
  readiness: LegacyOrderReadiness;
}

export type LegacySortBy = 'priority' | 'orderNumber' | 'plannedDate' | 'updatedAt';
export type LegacySortOrder = 'asc' | 'desc';

export interface LegacySortPreference {
  sortBy: LegacySortBy;
  sortOrder: LegacySortOrder;
}

/** Same as `DEFAULT_MDF_ORDER_CARD_SORT` in model.ts. */
export const DEFAULT_LEGACY_ORDER_CARD_SORT: LegacySortPreference = {
  sortBy: 'orderNumber',
  sortOrder: 'asc',
};

// ---------------------------------------------------------------------------
// Material classification (cncDetailedMachine.ts)
// ---------------------------------------------------------------------------

const OTHER_MATERIAL_MARKER_PATTERN = new RegExp(CNC_OTHER_MATERIAL_MARKER_PATTERN_SOURCE, 'i');
const MDF_MATERIAL_PATTERN = new RegExp(CNC_MDF_MATERIAL_MARKER_PATTERN_SOURCE, 'i');
const UNKNOWN_MATERIAL_PATTERN =
  /^(?:не\s*(?:определ[её]н(?:о)?|распознан(?:о)?)|неизвестн(?:ый|о)?|unknown|[-—])$/i;

export function legacyMaterialNameIsMdf(materialName: string | null | undefined): boolean {
  const normalized = materialName?.trim() ?? '';
  if (!normalized || UNKNOWN_MATERIAL_PATTERN.test(normalized)) return false;
  if (OTHER_MATERIAL_MARKER_PATTERN.test(normalized)) return false;
  return MDF_MATERIAL_PATTERN.test(normalized);
}

export function legacyPacketCountsForMdfReadiness(
  packet: Pick<LegacyPacket, 'materialName' | 'programName' | 'externalPacketKey' | 'comments'>,
): boolean {
  const metadata = [
    packet.materialName,
    packet.programName ?? '',
    packet.externalPacketKey,
    ...packet.comments,
  ];
  if (metadata.some((text) => OTHER_MATERIAL_MARKER_PATTERN.test(text))) return false;
  return legacyMaterialNameIsMdf(packet.materialName);
}

// ---------------------------------------------------------------------------
// Small helpers (OrderStatusBoardPage.tsx / model.ts)
// ---------------------------------------------------------------------------

function nonNegativeInteger(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

function positiveIntegerOrNull(value: number | null | undefined): number | null {
  return Number.isInteger(value) && (value ?? 0) > 0 ? value as number : null;
}

function trimmedText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function legacyManualMoveStorageKey(kind: LegacyManualCardKind, cardId: string): string {
  return `${kind}:${cardId}`;
}

/** model.ts `CNC_COLUMNS` without the titles. */
const LEGACY_COLUMNS: Record<LegacyDisplayColumnKey, {
  family: 'machine' | 'bath' | 'order';
  done?: true;
  terminal?: true;
}> = {
  parsed: { family: 'machine' },
  completed: { family: 'machine', done: true },
  completed_laminated: { family: 'machine', done: true, terminal: true },
  baths: { family: 'bath' },
  baths_ready: { family: 'bath' },
  baths_laminated: { family: 'bath', done: true },
  completed_baths: { family: 'bath', done: true, terminal: true },
  orders: { family: 'order' },
  orders_ready: { family: 'order' },
  orders_issued: { family: 'order' },
};

const LEGACY_CARD_COLUMN_FAMILY = {
  packet: 'machine',
  bazisCutSet: 'machine',
  bath: 'bath',
  order: 'order',
} as const;

export function isLegacyManualMoveAllowed(
  kind: LegacyManualCardKind,
  targetColumn: LegacyDisplayColumnKey,
): boolean {
  return LEGACY_COLUMNS[targetColumn]?.family === LEGACY_CARD_COLUMN_FAMILY[kind];
}

/** Browser `resolveCncManualTarget`: the column a source card is shown in after its manual move. */
export function resolveLegacyManualTarget(
  kind: LegacyManualCardKind,
  cardId: string,
  autoColumn: LegacyDisplayColumnKey,
  manualMoves: LegacyManualMoveState,
): LegacyDisplayColumnKey {
  if (kind === 'order' || LEGACY_COLUMNS[autoColumn]?.terminal) return autoColumn;
  const target = manualMoves[legacyManualMoveStorageKey(kind, cardId)];
  return target && isLegacyManualMoveAllowed(kind, target) ? target : autoColumn;
}

/** model.ts `indexCncOrderComposition`. */
export function indexLegacyOrderComposition(card: Pick<LegacyOrderCard, 'details'>) {
  const byId = new Map<number, LegacyOrderCardDetail>();
  const unidentified: LegacyOrderCardDetail[] = [];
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

/** model.ts `cncOrderDetailSourceKeys`. */
export function legacyOrderDetailSourceKeys(
  detail: LegacyOrderCardDetail,
  numberCounts: ReadonlyMap<number, number>,
): string[] {
  const id = positiveIntegerOrNull(detail.detailId);
  if (id === null) return [];
  const keys = [`id:${id}`];
  const number = positiveIntegerOrNull(detail.detailNumber);
  if (number !== null && numberCounts.get(number) === 1) keys.push(`number:${number}`);
  return keys;
}

// ---------------------------------------------------------------------------
// buildCncOrderReadiness
// ---------------------------------------------------------------------------

interface ReadinessDetailTotals {
  /** Details in CNC files and BASIS sets, and how many of them are cut. */
  source: number;
  cut: number;
  /** Details in baths, and how many of them are rolled. */
  bath: number;
  rolled: number;
}

function legacyReadinessDetailKey(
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

export function buildLegacyOrderReadiness(
  columns: readonly LegacyColumn[],
  manualMoves: LegacyManualMoveState,
  historicalSources: readonly LegacyHistoricalReadinessSource[] = [],
): Map<number, LegacyOrderReadiness> {
  const orders = new Map<number, Map<string, ReadinessDetailTotals>>();
  const seenBathIds = new Set<string>();
  // Every source adds its items here. CNC files and BASIS sets contain independent portions of a position.
  const addItem = (
    kind: LegacyHistoricalReadinessSource['kind'],
    column: LegacyDisplayColumnKey,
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
    const details = orders.get(orderId) ?? new Map<string, ReadinessDetailTotals>();
    orders.set(orderId, details);
    const detailKey = legacyReadinessDetailKey(item.detailId, item.detailNumber, fallbackKey);
    const totals = details.get(detailKey) ?? { source: 0, cut: 0, bath: 0, rolled: 0 };
    details.set(detailKey, totals);
    const quantity = nonNegativeInteger(item.quantity);
    const doneQuantity = LEGACY_COLUMNS[column]?.done ? quantity : 0;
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
      if (!legacyPacketCountsForMdfReadiness(packet)) continue;
      const target = resolveLegacyManualTarget('packet', packet.packetId, column.key, manualMoves);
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
      const target = resolveLegacyManualTarget('bazisCutSet', setId, column.key, manualMoves);
      for (const [index, item] of bazisCutSet.items.entries()) {
        if (!legacyMaterialNameIsMdf(item.materialName)) continue;
        addItem('bazisCutSet', target, item, `bazis:${setId}:${index}`);
      }
    }

    for (const bath of column.baths) {
      if (seenBathIds.has(bath.bathCardId)) continue;
      seenBathIds.add(bath.bathCardId);
      const target = resolveLegacyManualTarget('bath', bath.bathCardId, column.key, manualMoves);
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
    const target = resolveLegacyManualTarget(source.kind, source.cardId, source.column, manualMoves);
    for (const [index, item] of source.items.entries()) {
      addItem(source.kind, target, item, `history:${key}:${index}`);
    }
  }

  const result = new Map<number, LegacyOrderReadiness>();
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

// ---------------------------------------------------------------------------
// normalizeCncOrderReadiness
// ---------------------------------------------------------------------------

export function normalizeLegacyOrderReadiness(
  card: Pick<LegacyOrderCard, 'partsCount' | 'details'>,
  readiness: LegacyOrderReadiness | undefined,
): LegacyOrderReadiness {
  const fallbackTotal = nonNegativeInteger(card.partsCount);
  const source: LegacyOrderReadiness = readiness ?? {
    totalDetails: 0,
    cutDetails: 0,
    rolledDetails: 0,
    remainingDetails: 0,
  };
  // Match the complete order composition, not its aggregate quantity. A source
  // with a known but conflicting ID must never fall back to its detail number.
  const { details, numberCounts } = indexLegacyOrderComposition(card);
  const creditedQuantities: LegacyPositionQuantities = { cut: 0, rolled: 0 };
  const consumedKeys = new Set<string>();
  let cutDetails = 0;
  let rolledDetails = 0;
  let requiredTotal = 0;
  for (const detail of details) {
    const required = nonNegativeInteger(detail.quantity);
    requiredTotal += required;
    // ID-based and ID-less number-based rows are independent source portions.
    let cut = 0;
    let rolled = 0;
    for (const key of legacyOrderDetailSourceKeys(detail, numberCounts)) {
      consumedKeys.add(key);
      const quantities = source.positionQuantities?.get(key);
      cut += nonNegativeInteger(quantities?.cut ?? 0);
      rolled += nonNegativeInteger(quantities?.rolled ?? 0);
    }
    cutDetails += Math.max(0, cut - rolled);
    rolledDetails += rolled;
    const rolledCredit = Math.min(required, rolled);
    creditedQuantities.rolled += rolledCredit;
    creditedQuantities.cut += Math.min(required - rolledCredit, Math.max(0, cut - rolled));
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
  }
  if (!source.positionQuantities) {
    cutDetails = nonNegativeInteger(source.cutDetails);
    rolledDetails = nonNegativeInteger(source.rolledDetails);
  }
  // Same as the browser: a piece is shown once, each detail capped at its ordered quantity;
  // without a known composition the raw facts are capped by the total.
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
  };
}

// ---------------------------------------------------------------------------
// splitCncOrderCardsByManualColumn
// ---------------------------------------------------------------------------

export function normalizeLegacyOrderStatusName(value: string | null | undefined): string {
  return (value ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('ru-RU');
}

const LEGACY_ORDER_COLUMN_BY_STATUS_NAME = new Map<string, LegacyOrderColumnKey>([
  ['в производстве', 'orders'],
  ['готов', 'orders_ready'],
  ['готов к выдаче', 'orders_ready'],
  ['выдан', 'orders_issued'],
]);

export function resolveLegacyOrderStatusColumn(
  card: Pick<LegacyOrderCard, 'orderStatusName'>,
): LegacyOrderColumnKey | null {
  return LEGACY_ORDER_COLUMN_BY_STATUS_NAME.get(normalizeLegacyOrderStatusName(card.orderStatusName)) ?? null;
}

function formatOrderNumber(card: Pick<LegacyOrderCard, 'orderId'> & Partial<Pick<LegacyOrderCard, 'orderName'>>): string {
  return trimmedText(card.orderName) || String(card.orderId);
}

function compareOrderNumber(left: LegacyOrderCard, right: LegacyOrderCard): number {
  return formatOrderNumber(left).localeCompare(
    formatOrderNumber(right),
    'ru-RU',
    { numeric: true, sensitivity: 'base' },
  );
}

function parseSortTimestamp(value: string | null): number | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function compareNullableDate(
  leftValue: string | null,
  rightValue: string | null,
  sortOrder: LegacySortOrder,
): number {
  const leftTimestamp = parseSortTimestamp(leftValue);
  const rightTimestamp = parseSortTimestamp(rightValue);
  if (leftTimestamp === null && rightTimestamp === null) return 0;
  if (leftTimestamp === null) return 1;
  if (rightTimestamp === null) return -1;
  const direction = sortOrder === 'desc' ? -1 : 1;
  return (leftTimestamp - rightTimestamp) * direction;
}

function compareOrderBoardCardsByField(
  left: LegacyOrderBoardCard,
  right: LegacyOrderBoardCard,
  sortBy: LegacySortBy,
): number {
  if (sortBy === 'orderNumber') {
    return compareOrderNumber(left.card, right.card);
  }
  return left.card.priority - right.card.priority;
}

function compareOrderBoardCards(
  left: LegacyOrderBoardCard,
  right: LegacyOrderBoardCard,
  sortPreference: LegacySortPreference,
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
  const primary = compareOrderBoardCardsByField(left, right, sortPreference.sortBy);
  if (primary !== 0) return primary * direction;
  return compareOrderNumber(left.card, right.card) ||
    right.card.orderId - left.card.orderId;
}

export function splitLegacyOrderColumn(
  cards: readonly LegacyOrderCard[],
  readinessByOrderId: ReadonlyMap<number, LegacyOrderReadiness>,
  sortPreference: LegacySortPreference = DEFAULT_LEGACY_ORDER_CARD_SORT,
): Record<LegacyOrderColumnKey, LegacyOrderBoardCard[]> {
  const result: Record<LegacyOrderColumnKey, LegacyOrderBoardCard[]> = {
    orders: [],
    orders_ready: [],
    orders_issued: [],
  };
  for (const card of cards) {
    const readiness = normalizeLegacyOrderReadiness(
      card,
      readinessByOrderId.get(card.orderId),
    );
    const orderColumn = resolveLegacyOrderStatusColumn(card)
      ?? (readiness.totalDetails > 0 && readiness.remainingDetails === 0 ? 'orders_ready' : 'orders');
    result[orderColumn].push({ card, readiness });
  }
  for (const columnCards of Object.values(result)) {
    columnCards.sort((left, right) => compareOrderBoardCards(left, right, sortPreference));
  }
  return result;
}

// ---------------------------------------------------------------------------
// Fixture adapter: JSON input shape shared with the browser parity test
// ---------------------------------------------------------------------------

/** JSON-serialisable input; Maps of the browser API become plain records. */
export interface LegacyReadinessFixtureInput {
  columns: LegacyColumn[];
  manualMoves: LegacyManualMoveState;
  historicalSources?: LegacyHistoricalReadinessSource[];
  cards: LegacyOrderCard[];
  sortPreference?: LegacySortPreference;
}

export interface LegacyReadinessFixtureOutput {
  /** buildCncOrderReadiness: [orderId, readiness] in insertion order. */
  readiness: Array<[number, {
    totalDetails: number;
    cutDetails: number;
    rolledDetails: number;
    remainingDetails: number;
    positionQuantities: Array<[string, LegacyPositionQuantities]>;
  }]>;
  /** splitCncOrderCardsByManualColumn: per column, cards in sorted order. */
  columns: Record<LegacyOrderColumnKey, Array<{
    orderId: number;
    readiness: {
      totalDetails: number;
      cutDetails: number;
      rolledDetails: number;
      remainingDetails: number;
      creditedQuantities: LegacyPositionQuantities;
    };
  }>>;
}

/** Serialises the outputs of the two functions into the fixture `expected` shape. */
export function serializeLegacyReadiness(
  readiness: ReadonlyMap<number, LegacyOrderReadiness>,
  columns: Record<LegacyOrderColumnKey, LegacyOrderBoardCard[]>,
): LegacyReadinessFixtureOutput {
  return {
    readiness: Array.from(readiness, ([orderId, value]) => [orderId, {
      totalDetails: value.totalDetails,
      cutDetails: value.cutDetails,
      rolledDetails: value.rolledDetails,
      remainingDetails: value.remainingDetails,
      positionQuantities: Array.from(
        value.positionQuantities ?? [],
        ([key, quantities]) => [key, { cut: quantities.cut, rolled: quantities.rolled }] as [string, LegacyPositionQuantities],
      ),
    }] as LegacyReadinessFixtureOutput['readiness'][number]),
    columns: Object.fromEntries((['orders', 'orders_ready', 'orders_issued'] as const).map((key) => [
      key,
      columns[key].map((entry) => ({
        orderId: entry.card.orderId,
        readiness: {
          totalDetails: entry.readiness.totalDetails,
          cutDetails: entry.readiness.cutDetails,
          rolledDetails: entry.readiness.rolledDetails,
          remainingDetails: entry.readiness.remainingDetails,
          creditedQuantities: {
            cut: entry.readiness.creditedQuantities?.cut ?? 0,
            rolled: entry.readiness.creditedQuantities?.rolled ?? 0,
          },
        },
      })),
    ])) as LegacyReadinessFixtureOutput['columns'],
  };
}

/** Runs the port on a fixture input and returns the fixture `expected` shape. */
export function evaluateLegacyReadinessFixture(input: LegacyReadinessFixtureInput): LegacyReadinessFixtureOutput {
  const readiness = buildLegacyOrderReadiness(
    input.columns,
    input.manualMoves,
    input.historicalSources ?? [],
  );
  const columns = splitLegacyOrderColumn(
    input.cards,
    readiness,
    input.sortPreference ?? DEFAULT_LEGACY_ORDER_CARD_SORT,
  );
  return serializeLegacyReadiness(readiness, columns);
}
