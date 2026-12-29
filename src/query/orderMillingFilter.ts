/** List filter of the orders screen: orders with at least one detail of the chosen milling types. */
export const ORDER_MILLING_FILTER_FIELD = 'milling_type_ids';

/** Same by the material and by the film of a detail; every filter may be met by its own detail of the order. */
export const ORDER_MATERIAL_FILTER_FIELD = 'sheet_material_type_ids';
export const ORDER_FILM_FILTER_FIELD = 'film_ids';

/** List filters by a property of a detail → the column of `order_details` and the parameter of GET /api/v1/orders. */
export const ORDER_DETAIL_FILTERS = [
  { field: ORDER_MILLING_FILTER_FIELD, column: 'milling_type_id', param: 'millingTypeIds' },
  { field: ORDER_MATERIAL_FILTER_FIELD, column: 'sheet_material_type_id', param: 'sheetMaterialTypeIds' },
  { field: ORDER_FILM_FILTER_FIELD, column: 'film_id', param: 'filmIds' },
] as const;

/** «Мои заказы»: the orders managed by whoever opens the list (a shared link shows each user their own). */
export const ORDER_MY_ORDERS_FILTER_FIELD = 'only_my_orders';

/** Items of a list filter; a long list comes back from the URL as an object with index keys (qs array limit). */
export function filterListOf(value: unknown): string[] {
  const items = Array.isArray(value)
    ? value
    : value !== null && typeof value === 'object'
      ? Object.values(value)
      : String(value ?? '').split(',');
  return items
    .filter((item) => item !== null && item !== undefined)
    .map((item) => String(item).trim())
    .filter((item) => item !== '');
}

export function filterIdsOf(value: unknown): number[] {
  const ids = filterListOf(value)
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0);
  return [...new Set(ids)];
}

interface NamedOption { value: number; label: string }

/**
 * Options of a filter by numeric id. A chosen record without a name (the reference is loading, failed or has no such row)
 * gets the «—» option: otherwise the select shows and announces the raw id.
 */
export function optionsWithChosen(
  loaded: ReadonlyArray<{ value?: unknown; label?: unknown }> | undefined,
  chosen: unknown,
  names?: ReadonlyMap<number, string>,
): NamedOption[] {
  const options = (loaded ?? []).map((option) => ({
    value: Number(option.value),
    label: typeof option.label === 'string' && option.label.trim() !== '' ? option.label : '—',
  }));
  const known = new Set(options.map((option) => option.value));
  return [...options, ...filterIdsOf(chosen).filter((id) => !known.has(id)).map((value) => ({ value, label: names?.get(value) ?? '—' }))];
}
