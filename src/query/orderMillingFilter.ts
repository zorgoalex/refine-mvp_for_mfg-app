/** List filter of the orders screen: orders with at least one detail of the chosen milling types. */
export const ORDER_MILLING_FILTER_FIELD = 'milling_type_ids';

/** Ids of the filter value; a long list comes back from the URL as an object with index keys (qs array limit). */
export function millingTypeIdsOf(value: unknown): number[] {
  const items = Array.isArray(value)
    ? value
    : value !== null && typeof value === 'object'
      ? Object.values(value)
      : String(value ?? '').split(',');
  const ids = items
    .filter((item) => item !== null && item !== undefined && String(item).trim() !== '')
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0);
  return [...new Set(ids)];
}

interface MillingTypeOption { value: number; label: string }

/**
 * Options of the milling filter. A chosen type without a name (the reference is loading, failed or has no such row)
 * gets the «—» option: otherwise the select shows and announces the raw id.
 */
export function millingTypeOptions(
  loaded: ReadonlyArray<{ value?: unknown; label?: unknown }> | undefined,
  chosen: unknown,
): MillingTypeOption[] {
  const options = (loaded ?? []).map((option) => ({
    value: Number(option.value),
    label: typeof option.label === 'string' && option.label.trim() !== '' ? option.label : '—',
  }));
  const known = new Set(options.map((option) => option.value));
  return [...options, ...millingTypeIdsOf(chosen).filter((id) => !known.has(id)).map((value) => ({ value, label: '—' }))];
}
