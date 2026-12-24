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
 *   - indexCncOrderComposition, cncOrderDetailSourceKeys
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

export interface LegacyHistoricalBathReadiness {
  bathCardId: string;
  items: Array<{
    orderId: number;
    detailId: number | null;
    detailNumber: number | null;
    quantity: number;
  }>;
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

function isOrderColumnKey(columnKey: string): columnKey is LegacyOrderColumnKey {
  return columnKey === 'orders' || columnKey === 'orders_ready' || columnKey === 'orders_issued';
}

function isBathColumnKey(columnKey: LegacyDisplayColumnKey): boolean {
  return columnKey === 'baths'
    || columnKey === 'baths_ready'
    || columnKey === 'baths_laminated'
    || columnKey === 'completed_baths';
}

function isTerminalColumnKey(columnKey: LegacyDisplayColumnKey): boolean {
  return columnKey === 'completed_laminated' || columnKey === 'completed_baths';
}

export function isLegacyManualMoveAllowed(
  kind: LegacyManualCardKind,
  targetColumn: LegacyDisplayColumnKey,
): boolean {
  if (kind === 'packet' || kind === 'bazisCutSet') {
    return targetColumn === 'parsed'
      || targetColumn === 'completed'
      || targetColumn === 'completed_laminated';
  }
  if (kind === 'bath') return isBathColumnKey(targetColumn);
  return isOrderColumnKey(targetColumn);
}

/** Browser `resolveCncManualTarget`: the column a source card is shown in after its manual move. */
export function resolveLegacyManualTarget(
  kind: LegacyManualCardKind,
  cardId: string,
  autoColumn: LegacyDisplayColumnKey,
  manualMoves: LegacyManualMoveState,
): LegacyDisplayColumnKey {
  if (kind === 'order' || isTerminalColumnKey(autoColumn)) return autoColumn;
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
  bathTotal: number;
  packetTotal: number;
  packetCut: number;
  bazisCutTotal: number;
  bazisCutReady: number;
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
  historicalBathReadiness: readonly LegacyHistoricalBathReadiness[] = [],
  historicalSources: readonly LegacyHistoricalReadinessSource[] = [],
): Map<number, LegacyOrderReadiness> {
  const orders = new Map<number, Map<string, ReadinessDetailTotals>>();
  const seenBathIds = new Set<string>();
  const getDetail = (
    orderId: number | null | undefined,
    detailId: number | null | undefined,
    detailNumber: number | null | undefined,
    fallbackKey: string,
  ) => {
    if (!Number.isInteger(orderId) || (orderId ?? 0) <= 0) return null;
    const key = orderId as number;
    let orderDetails = orders.get(key);
    if (!orderDetails) {
      orderDetails = new Map();
      orders.set(key, orderDetails);
    }
    const detailKey = legacyReadinessDetailKey(detailId, detailNumber, fallbackKey);
    let current = orderDetails.get(detailKey);
    if (current) return current;
    current = {
      bathTotal: 0,
      packetTotal: 0,
      packetCut: 0,
      bazisCutTotal: 0,
      bazisCutReady: 0,
      rolled: 0,
    };
    orderDetails.set(detailKey, current);
    return current;
  };

  for (const column of columns) {
    for (const packet of column.packets) {
      if (packet.rework) continue;
      if (!legacyPacketCountsForMdfReadiness(packet)) continue;
      const packetTarget = resolveLegacyManualTarget(
        'packet',
        packet.packetId,
        column.key,
        manualMoves,
      );
      for (const [index, item] of packet.items.entries()) {
        const detail = getDetail(
          item.matchOrderId ?? item.orderId,
          item.matchDetailId,
          item.detailNumber,
          `packet:${packet.packetId}:${item.packetItemId}:${index}`,
        );
        if (!detail) continue;
        const quantity = nonNegativeInteger(item.quantity);
        detail.packetTotal += quantity;
        if (packetTarget === 'completed' || packetTarget === 'completed_laminated') {
          detail.packetCut += quantity;
        }
      }
    }

    for (const bazisCutSet of column.bazisCutSets ?? []) {
      const packetTarget = resolveLegacyManualTarget(
        'bazisCutSet',
        String(bazisCutSet.bazisCutSetId),
        column.key,
        manualMoves,
      );
      for (const [index, item] of bazisCutSet.items.entries()) {
        if (!legacyMaterialNameIsMdf(item.materialName)) continue;
        const detail = getDetail(
          item.orderId,
          item.detailId,
          item.detailNumber,
          `bazis:${bazisCutSet.bazisCutSetId}:${index}`,
        );
        if (!detail) continue;
        const quantity = nonNegativeInteger(item.quantity);
        detail.bazisCutTotal += quantity;
        if (packetTarget === 'completed' || packetTarget === 'completed_laminated') {
          detail.bazisCutReady += quantity;
        }
      }
    }

    for (const bath of column.baths) {
      if (seenBathIds.has(bath.bathCardId)) continue;
      seenBathIds.add(bath.bathCardId);
      const bathTarget = resolveLegacyManualTarget(
        'bath',
        bath.bathCardId,
        column.key,
        manualMoves,
      );
      for (const [index, item] of bath.items.entries()) {
        const detail = getDetail(
          item.orderId,
          item.detailId,
          item.detailNumber,
          `bath:${bath.bathCardId}:${item.bathItemId}:${index}`,
        );
        if (!detail) continue;
        const quantity = nonNegativeInteger(item.quantity);
        detail.bathTotal += quantity;
        if (bathTarget === 'baths_laminated' || bathTarget === 'completed_baths') {
          detail.rolled += quantity;
        }
      }
    }
  }

  // These sources are physically packed: terminal automatic placement wins over
  // every manual override. Preserve volume without recreating visible cards.
  for (const bath of historicalBathReadiness) {
    if (seenBathIds.has(bath.bathCardId)) continue;
    seenBathIds.add(bath.bathCardId);
    for (const [index, item] of bath.items.entries()) {
      const detail = getDetail(item.orderId, item.detailId, item.detailNumber,
        `historical-bath:${bath.bathCardId}:${index}`);
      if (!detail) continue;
      const quantity = nonNegativeInteger(item.quantity);
      detail.bathTotal += quantity;
      detail.rolled += quantity;
    }
  }

  const seenSources = new Set(columns.flatMap(column => [
    ...column.packets.map(card => `packet:${card.packetId}`),
    ...(column.bazisCutSets ?? []).map(card => `bazisCutSet:${card.bazisCutSetId}`),
    ...column.baths.map(card => `bath:${card.bathCardId}`),
  ]));
  for (const bathId of seenBathIds) seenSources.add(`bath:${bathId}`);
  for (const source of historicalSources) {
    const key = `${source.kind}:${source.cardId}`;
    if (seenSources.has(key)) continue;
    seenSources.add(key);
    const target = resolveLegacyManualTarget(source.kind, source.cardId, source.column, manualMoves);
    for (const [index, item] of source.items.entries()) {
      const detail = getDetail(item.orderId, item.detailId, item.detailNumber, `history:${key}:${index}`);
      if (!detail) continue;
      const quantity = nonNegativeInteger(item.quantity);
      if (source.kind === 'bath') {
        detail.bathTotal += quantity;
        if (target === 'baths_laminated' || target === 'completed_baths') detail.rolled += quantity;
      } else if (source.kind === 'packet') {
        detail.packetTotal += quantity;
        if (target === 'completed' || target === 'completed_laminated') detail.packetCut += quantity;
      } else {
        detail.bazisCutTotal += quantity;
        if (target === 'completed' || target === 'completed_laminated') detail.bazisCutReady += quantity;
      }
    }
  }

  const result = new Map<number, LegacyOrderReadiness>();
  for (const [orderId, details] of orders) {
    const order = Array.from(details.values()).reduce(
      (accumulator, detail) => {
        // CNC files and BASIS sets contain independent portions of a position.
        const sourceTotal = detail.packetTotal + detail.bazisCutTotal;
        const sourceCut = Math.min(
          detail.packetCut + detail.bazisCutReady,
          sourceTotal,
        );
        accumulator.total += Math.max(sourceTotal, detail.bathTotal);
        accumulator.cut += Math.max(0, sourceCut - detail.rolled);
        accumulator.rolled += detail.rolled;
        return accumulator;
      },
      { total: 0, cut: 0, rolled: 0 },
    );
    const totalDetails = order.total;
    const rolledDetails = order.rolled;
    const cutDetails = order.cut;
    result.set(orderId, {
      totalDetails,
      cutDetails,
      rolledDetails,
      remainingDetails: Math.max(0, totalDetails - cutDetails - rolledDetails),
      positionQuantities: new Map(Array.from(details, ([key, detail]) => [key, {
        cut: detail.packetCut + detail.bazisCutReady,
        rolled: detail.rolled,
      }])),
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

export function resolveLegacyOrderStatusColumn(
  card: Pick<LegacyOrderCard, 'orderStatusName'>,
): LegacyOrderColumnKey | null {
  const statusName = normalizeLegacyOrderStatusName(card.orderStatusName);
  if (statusName === 'выдан') return 'orders_issued';
  if (statusName === 'готов к выдаче' || statusName === 'готов') return 'orders_ready';
  if (statusName === 'в производстве') return 'orders';
  return null;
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

export interface LegacySplitOptions {
  forceOriginal?: boolean;
  sourceCreatedAtByOrderId?: ReadonlyMap<number, string>;
}

export function splitLegacyOrderColumn(
  cards: readonly LegacyOrderCard[],
  readinessByOrderId: ReadonlyMap<number, LegacyOrderReadiness>,
  manualMoves: LegacyManualMoveState,
  sortPreference: LegacySortPreference = DEFAULT_LEGACY_ORDER_CARD_SORT,
  options: LegacySplitOptions = {},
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
    const statusColumn = resolveLegacyOrderStatusColumn(card);
    const readinessColumn: LegacyDisplayColumnKey =
      readiness.totalDetails > 0 && readiness.remainingDetails === 0
        ? 'orders_ready'
        : 'orders';
    const autoColumn = statusColumn ?? readinessColumn;
    const targetColumn = statusColumn ?? resolveLegacyManualTarget(
      'order',
      String(card.orderId),
      autoColumn,
      manualMoves,
    );
    const orderColumn = options.forceOriginal
      ? 'orders'
      : isOrderColumnKey(targetColumn) ? targetColumn : autoColumn;
    result[orderColumn as LegacyOrderColumnKey].push({ card, readiness });
  }
  for (const columnCards of Object.values(result)) {
    columnCards.sort((left, right) => options.forceOriginal
      ? (options.sourceCreatedAtByOrderId?.get(right.card.orderId) ?? '')
          .localeCompare(options.sourceCreatedAtByOrderId?.get(left.card.orderId) ?? '')
        || left.card.orderName.localeCompare(right.card.orderName, 'ru', { numeric: true })
      : compareOrderBoardCards(left, right, sortPreference));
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
  historicalBathReadiness?: LegacyHistoricalBathReadiness[];
  historicalSources?: LegacyHistoricalReadinessSource[];
  cards: LegacyOrderCard[];
  sortPreference?: LegacySortPreference;
  options?: {
    forceOriginal?: boolean;
    sourceCreatedAtByOrderId?: Record<string, string>;
  };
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
    input.historicalBathReadiness ?? [],
    input.historicalSources ?? [],
  );
  const sourceCreatedAt = input.options?.sourceCreatedAtByOrderId;
  const columns = splitLegacyOrderColumn(
    input.cards,
    readiness,
    input.manualMoves,
    input.sortPreference ?? DEFAULT_LEGACY_ORDER_CARD_SORT,
    {
      forceOriginal: input.options?.forceOriginal,
      sourceCreatedAtByOrderId: sourceCreatedAt
        ? new Map(Object.entries(sourceCreatedAt).map(([id, value]) => [Number(id), value]))
        : undefined,
    },
  );
  return serializeLegacyReadiness(readiness, columns);
}
