import type { CalendarFilterOption, CalendarFilters, CalendarMillingKind, CalendarOrder, ProductionWorkflowDisplay } from '../types/calendar';
import { getMillingDisplayValue, isDefaultMdf16Material } from './statusColors';

type CalendarListFilterKey = 'orderStatusNames' | 'millingKinds' | 'productionStageCodes';
type CalendarTextFilterKey = Exclude<keyof CalendarFilters, CalendarListFilterKey>;

const TEXT_FILTER_KEYS: CalendarTextFilterKey[] = [
  'quickSearch',
  'orderQuery',
  'clientQuery',
  'materialName',
  'millingTypeName',
  'paymentStatusName',
];

const LIST_FILTER_KEYS: CalendarListFilterKey[] = ['orderStatusNames', 'millingKinds', 'productionStageCodes'];

/** The milling captions of the calendar card, in the order of the filter. */
export const CALENDAR_MILLING_KINDS: readonly CalendarMillingKind[] = ['Модерн', 'Фрезеровка', 'Выборка', 'Неоклассика'];

const normalize = (value: unknown) => String(value ?? '').trim().toLowerCase();

const hasValue = (value: unknown): boolean => (Array.isArray(value) ? value.some((item) => normalize(item).length > 0) : normalize(value).length > 0);

const includesNormalized = (value: unknown, query: unknown): boolean => {
  const normalizedQuery = normalize(query);
  if (!normalizedQuery) return true;
  return normalize(value).includes(normalizedQuery);
};

const equalsNormalized = (value: unknown, query: unknown): boolean => {
  const normalizedQuery = normalize(query);
  if (!normalizedQuery) return true;
  return normalize(value) === normalizedQuery;
};

const orderTextFields = (order: CalendarOrder) => [
  order.order_name,
  order.order_id,
  order.doweling_order_name,
];

const detailMaterialNames = (order: CalendarOrder) =>
  (order.order_details ?? [])
    .map((detail) => detail.material?.material_name)
    .filter((name): name is string => !!name);

const hasVisibleMaterialBadge = (materialNames: string[]): boolean =>
  materialNames.some((name) => !isDefaultMdf16Material(name));

const detailMillingNames = (order: CalendarOrder) =>
  (order.order_details ?? [])
    .map((detail) => detail.milling_type?.milling_type_name)
    .filter(Boolean);

/** What the card shows as its milling, as filter options: «Выборка, неоклассика» is both. */
export const calendarMillingKinds = (order: CalendarOrder): CalendarMillingKind[] => {
  const shown = getMillingDisplayValue(order.order_details).split(',').map(normalize);
  return CALENDAR_MILLING_KINDS.filter((kind) => shown.includes(normalize(kind)));
};

/** The production stages of the card's bottom strip as filter options, in its order: «О — Отрисован». */
export const calendarStageOptions = (display: ProductionWorkflowDisplay | undefined): CalendarFilterOption[] =>
  [...new Set([...(display?.displayOrderCodes ?? []), ...Object.keys(display?.codeToName ?? {})])]
    .filter((code) => display?.codeToName?.[code])
    .map((code) => ({ value: code, label: `${display?.codeToLetter?.[code] ?? '?'} — ${display?.codeToName?.[code]}` }));

export const getCalendarActiveFilterCount = (filters: CalendarFilters): number =>
  [...TEXT_FILTER_KEYS, ...LIST_FILTER_KEYS].reduce((count, key) => count + (hasValue(filters[key]) ? 1 : 0), 0);

export const hasCalendarActiveFilters = (filters: CalendarFilters): boolean =>
  getCalendarActiveFilterCount(filters) > 0;

export const cleanCalendarFilters = (filters: CalendarFilters): CalendarFilters => {
  const next: CalendarFilters = {};
  for (const key of TEXT_FILTER_KEYS) {
    const value = String(filters[key] ?? '').trim();
    if (value) next[key] = value;
  }
  const statuses = (filters.orderStatusNames ?? []).map((name) => name.trim()).filter(Boolean);
  if (statuses.length > 0) next.orderStatusNames = [...new Set(statuses)];
  const kinds = CALENDAR_MILLING_KINDS.filter((kind) => filters.millingKinds?.includes(kind));
  if (kinds.length > 0) next.millingKinds = kinds;
  const stages = (filters.productionStageCodes ?? []).map((code) => code.trim()).filter(Boolean);
  if (stages.length > 0) next.productionStageCodes = [...new Set(stages)];
  return next;
};

export const matchesCalendarFilters = (
  order: CalendarOrder,
  filters: CalendarFilters,
): boolean => {
  if (hasValue(filters.quickSearch)) {
    const quickMatches = [
      ...orderTextFields(order),
      order.client_name,
    ].some((value) => includesNormalized(value, filters.quickSearch));
    if (!quickMatches) return false;
  }

  if (hasValue(filters.orderQuery)) {
    const orderMatches = orderTextFields(order).some((value) =>
      includesNormalized(value, filters.orderQuery),
    );
    if (!orderMatches) return false;
  }

  if (hasValue(filters.clientQuery) && !includesNormalized(order.client_name, filters.clientQuery)) {
    return false;
  }

  if (hasValue(filters.materialName)) {
    const materialQuery = filters.materialName;
    const materialNames = detailMaterialNames(order);

    if (isDefaultMdf16Material(materialQuery ?? '')) {
      if (hasVisibleMaterialBadge(materialNames)) return false;
    } else {
      const materialMatches = materialNames.some((name) =>
        includesNormalized(name, filters.materialName),
      );
      if (!materialMatches) return false;
    }
  }

  if (hasValue(filters.millingTypeName)) {
    const millingMatches = detailMillingNames(order).some((name) =>
      includesNormalized(name, filters.millingTypeName),
    );
    if (!millingMatches) return false;
  }

  if (hasValue(filters.paymentStatusName) && !equalsNormalized(order.payment_status_name, filters.paymentStatusName)) {
    return false;
  }

  if (hasValue(filters.orderStatusNames)
    && !filters.orderStatusNames?.some((name) => hasValue(name) && equalsNormalized(order.order_status_name, name))) {
    return false;
  }

  if (hasValue(filters.millingKinds)) {
    const kinds = calendarMillingKinds(order);
    if (!filters.millingKinds?.some((kind) => kinds.includes(kind))) return false;
  }

  if (hasValue(filters.productionStageCodes)
    && !filters.productionStageCodes?.some((code) => order.passedProductionCodes?.includes(code))) {
    return false;
  }

  return true;
};

export const applyCalendarFilters = (
  orders: CalendarOrder[],
  filters: CalendarFilters,
): CalendarOrder[] => {
  if (!hasCalendarActiveFilters(filters)) return orders;
  return orders.filter((order) => matchesCalendarFilters(order, filters));
};
