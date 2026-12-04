// Filters and search of «Базис-проекты». The list is loaded whole (a few hundred rows, see list.tsx), so the filters
// of the shared «Фильтры» bar are applied here, on the loaded rows: the search looks in the Bazis project, the order
// and the client at once (one text, several columns), and the select options are the values present in the list.
import type { ReferenceFilterConfig, RefineFilter } from '../../components/referenceFilters/referenceFilterModel';
import { boolFromFilter } from '../../components/referenceFilters/referenceFilterModel';
import { applyLocalFilters, presentOptions } from '../../components/referenceFilters/localReferenceFilters';

export type DowelingRow = Record<string, unknown>;

/** Pseudo-field of the search: the Bazis project, the order and the client. */
export const SEARCH_FIELD = 'q';
const SEARCH_COLUMNS = ['doweling_order_name', 'order_name', 'client_name'] as const;
/** Pseudo-field «XML Базиса есть / нет» (bazis_xml_count > 0). */
export const HAS_XML_FIELD = 'has_xml';

const SELECT_FIELDS: ReadonlyArray<{ field: string; label: string; financial?: boolean }> = [
  { field: 'design_engineer', label: 'Конструктор' },
  { field: 'operator', label: 'Оператор' },
  { field: 'production_status_name', label: 'Статус производства' },
  { field: 'payment_status_name', label: 'Статус оплаты', financial: true },
  { field: 'material_name', label: 'Материал' },
  { field: 'milling_type_name', label: 'Фрезеровка' },
  { field: 'edge_type_name', label: 'Обкат' },
];

const text = (value: unknown) => (value === null || value === undefined ? '' : String(value));

/** The values present in the rows, in the natural order (the options of a select). */
function presentValues(rows: readonly DowelingRow[], field: string) {
  return presentOptions(rows, (row) => row[field]);
}

export function dowelingFilterConfig(rows: readonly DowelingRow[], canViewFinancials: boolean): ReferenceFilterConfig {
  return {
    search: { field: SEARCH_FIELD, placeholder: 'Поиск: Базис-проект, заказ, клиент' },
    activeField: true,
    fields: [
      { kind: 'text', field: 'client_name', label: 'Клиент' },
      { kind: 'text', field: 'order_name', label: 'Заказ' },
      ...SELECT_FIELDS.filter((item) => canViewFinancials || !item.financial).map((item) => ({
        kind: 'select' as const, field: item.field, label: item.label, options: presentValues(rows, item.field),
      })),
      { kind: 'boolean', field: HAS_XML_FIELD, label: 'XML Базиса', yes: 'есть', no: 'нет' },
      { kind: 'range', field: 'parts_count', label: 'Кол-во деталей' },
    ],
  };
}

/**
 * The rows the filters let through (the shared local filters). «Показывать неактивные» is the shared `is_active`
 * filter: without it only active cards (delete_flag false) are shown.
 */
export function applyDowelingFilters(rows: readonly DowelingRow[], filters: readonly RefineFilter[] | undefined): DowelingRow[] {
  return applyLocalFilters(rows, filters, {
    search: { field: SEARCH_FIELD, columns: SEARCH_COLUMNS },
    isActive: (row) => row.delete_flag !== true,
    custom: {
      [HAS_XML_FIELD]: (row, value) => {
        const wanted = boolFromFilter(value);
        return wanted === undefined || (Number(row.bazis_xml_count ?? 0) > 0) === wanted;
      },
    },
  });
}
