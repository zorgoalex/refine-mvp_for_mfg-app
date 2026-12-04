// «Фильтры» for lists that are loaded whole (a backend list, a few hundred rows): the same bar and the same Refine
// filter shape as the server-side references, but applied here, to the loaded rows. One search text may look in
// several columns; select options are the values present in the list; «Показывать неактивные» is the shared
// `is_active` filter.
import { useCallback, useState } from 'react';
import { ACTIVE_FIELD, type RefineFilter } from './referenceFilterModel';
import { compareNatural } from '../../utils/naturalSort';

export type LocalRow = Record<string, unknown>;

export interface LocalFilterOptions<Row> {
  /** Field of the search (the bar's `search.field`) and the columns it looks in. */
  search?: { field: string; columns: ReadonlyArray<string> | ((row: Row) => ReadonlyArray<unknown>) };
  /** Whether the row is active; without «Показывать неактивные» inactive rows are hidden. Omit — no such notion. */
  isActive?: (row: Row) => boolean;
  /** Value of a field for the generic operators (default: `row[field]`). */
  value?: (row: Row, field: string) => unknown;
  /** Own rules of pseudo-fields: true — the row passes. */
  custom?: Record<string, (row: Row, value: unknown) => boolean>;
}

const text = (value: unknown) => (value === null || value === undefined ? '' : String(value));
const lower = (value: unknown) => text(value).toLocaleLowerCase('ru').replace(/ё/g, 'е');
const asNumber = (value: unknown) => (value === null || value === undefined || value === '' ? undefined : Number(value));
const asBoolean = (value: unknown) =>
  (value === true || value === 'true' ? true : value === false || value === 'false' ? false : undefined);

/** The values present in the rows, in the natural order — the options of a select. */
export function presentOptions<Row>(rows: readonly Row[], read: (row: Row) => unknown): Array<{ value: string; label: string }> {
  const values = [...new Set(rows.map((row) => text(read(row)).trim()).filter(Boolean))].sort(compareNatural);
  return values.map((value) => ({ value, label: value }));
}

export function showsInactiveLocal(filters: readonly RefineFilter[]): boolean {
  return filters.some((filter) => filter.field === ACTIVE_FIELD
    && (Array.isArray(filter.value) ? filter.value : [filter.value]).some((value) => value === false || value === 'false'));
}

function matches<Row>(row: Row, filter: RefineFilter, options: LocalFilterOptions<Row>): boolean {
  const field = String(filter.field ?? '');
  const { operator, value } = filter;
  if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)) return true;
  const own = options.custom?.[field];
  if (own) return own(row, value);
  if (options.search && field === options.search.field) {
    const needle = lower(value).trim();
    if (!needle) return true;
    const { columns } = options.search;
    const cells = typeof columns === 'function' ? columns(row) : columns.map((column) => (row as LocalRow)[column]);
    return cells.some((cell) => lower(cell).includes(needle));
  }
  const cell = options.value ? options.value(row, field) : (row as LocalRow)[field];
  switch (operator) {
    case 'contains':
      return lower(cell).includes(lower(value).trim());
    case 'eq': {
      const wanted = asBoolean(value);
      if (wanted !== undefined && typeof cell === 'boolean') return cell === wanted;
      return text(cell) === text(value);
    }
    case 'in':
      return (Array.isArray(value) ? value : [value]).some((item) => text(item) === text(cell));
    case 'gte':
    case 'lte': {
      const bound = asNumber(value);
      if (bound === undefined || !Number.isFinite(bound)) return true;
      const number = asNumber(cell);
      if (number === undefined || !Number.isFinite(number)) return false;
      return operator === 'gte' ? number >= bound : number <= bound;
    }
    default:
      return true;
  }
}

/** The rows the filters let through. */
export function applyLocalFilters<Row>(
  rows: readonly Row[],
  filters: readonly RefineFilter[] | undefined,
  options: LocalFilterOptions<Row> = {},
): Row[] {
  const list = filters ?? [];
  const showInactive = showsInactiveLocal(list);
  const own = list.filter((filter) => filter.field !== ACTIVE_FIELD);
  return rows.filter((row) => (showInactive || !options.isActive || options.isActive(row))
    && own.every((filter) => matches(row, filter, options)));
}

/** Filters kept in the screen (the bar's `filters` / `setFilters`) for a list that is not a Refine table. */
export function useLocalFilters(initial: RefineFilter[] = []) {
  const [filters, setFiltersState] = useState<RefineFilter[]>(initial);
  const setFilters = useCallback((next: RefineFilter[]) => setFiltersState(next), []);
  return { filters, setFilters };
}
