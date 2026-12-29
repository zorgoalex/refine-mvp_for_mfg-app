import type { OrderDetail, OrderHdfDetail } from '../../types/orders';
import type { OrderCatalogLine } from '../../utils/orderCatalogLines';
import { resolveHeaderMaterialName } from '../../utils/materialDisplayName';
import { formatNumber } from '../../utils/numberFormat';
import { calculateOrderTotalArea } from '../../utils/orderArea';
import type { ClientScreenOrderSource, ClientScreenValue, DetailField } from './buildClientScreenSnapshot';
import type { ClientScreenTabKey } from './clientScreenSnapshotSchema';
import { formatCutJobGroupLabel } from '../orders/detailGrouping';
import { orderDetailMirrorRows } from './orderDetailTableMirror';
import {
  clientScreenDate, clientScreenExtraMoney, clientScreenHeaderFromDetails, clientScreenHeaderPeople, clientScreenMoney, clientScreenServiceRows, GROUPING_FIELDS,
  orderDetailDisplayValues,
  type ClientScreenClientContacts,
} from './orderEditSnapshotSource';

/**
 * Turns what the order VIEW page has loaded into the same display source the edit form gives: names
 * instead of ids, the page's own formats. Pure. The view page shows the detail table all the time
 * and the finance panel on demand, so the customer gets those two tabs. Its «Услуги/товары» card
 * stands above the detail table, and that is where the customer sees it.
 */
type Names = ReadonlyMap<number, string>;

export interface OrderShowSourceInput {
  /** The order record of the view page (names are already in it). */
  record: Readonly<Record<string, unknown>>;
  clientName: string | null | undefined;
  /** Contact data of the client, already formatted; undefined values are not loaded and not sent. */
  clientContacts?: ClientScreenClientContacts | null;
  /** Details in the order on screen (the page's own sorting). */
  details: ReadonlyArray<Readonly<Record<string, unknown>>>;
  /** Full order while the details table is filtered. */
  summaryDetails?: OrderShowSourceInput['details'];
  /** The page's grouped data source while grouping is on (separators and details), otherwise null. */
  groupedRows: ReadonlyArray<unknown> | null;
  groupField: string | null;
  /** The page's title of a group, by one of its details (for a first group drawn without a separator). */
  groupLabelOf?: (detail: Readonly<Record<string, unknown>>) => string;
  /** Keys of the visible detail table columns, left to right (the view page's column keys). */
  columnKeys: readonly string[];
  payments: ReadonlyArray<Readonly<Record<string, unknown>>>;
  /** Rows of the page's «Услуги/товары» card; the page draws the card only when there are any. */
  catalogLines?: readonly OrderCatalogLine[] | null;
  /** The text of the page's HDF cell for a detail (calculated size or its state). */
  hdfTextOf?: (detail: Readonly<Record<string, unknown>>) => string | null;
  /** The last ready cut jobs the page shows per detail id (plain and bath); the maps are the authority. */
  cutJobByDetailId?: ReadonlyMap<number, unknown>;
  bathCutJobByDetailId?: ReadonlyMap<number, unknown>;
  /** Doweling links of the order and employee names: the header's basis project and designer lines. */
  dowelingLinks?: ReadonlyArray<Readonly<Record<string, unknown>>>;
  employeeName?: (id: number) => string | undefined;
  /** The project line of the page header, when the page shows one. */
  projectLabel?: string | null;
  /** HDF details of the order, for the header's material line. */
  hdfDetails?: readonly OrderHdfDetail[];
  names: {
    millingType: Names; edgeType: Names; film: Names; paymentType: Names;
    productionStatus: (id: number) => string | undefined;
    /** The material name the page shows for a detail. */
    materialOf: (detail: Readonly<Record<string, unknown>>) => string | null | undefined;
  };
  /**
   * Production status of a detail as the page shows it right now (live updates), by detail id; a
   * detail the map does not have keeps the status of its own record.
   */
  liveProductionStatusByDetailId?: ReadonlyMap<number, unknown>;
  /** Without it the page shows no money at all: nothing of it is passed on. */
  canViewFinancials: boolean;
}

/** View page column key → registry field. Columns without an entry are never shown to the customer. */
export const SHOW_DETAIL_COLUMN_FIELDS: Readonly<Record<string, DetailField>> = {
  detail_number: 'n', detail_name: 'name', height: 'height', width: 'width', quantity: 'quantity', area: 'area',
  material: 'material', milling_type: 'milling_type', edge_type: 'edge_type', film: 'film',
  milling_cost_per_sqm: 'price_per_sqm', detail_cost: 'cost', note: 'note', production_status_id: 'production_status',
  hdf_parameter_override_mm: 'hdf_parameter', doweling: 'doweling', cut_job: 'cut_job', bath_cut_job: 'bath_cut_job', basis_project: 'basis_project',
  bazis_cut_sets: 'bazis_cut_sets',
};

const SHOW_TABS: ReadonlyArray<{ key: ClientScreenTabKey; label: string }> = [
  { key: 'details', label: 'Детали заказа' },
  { key: 'finance', label: 'Финансы' },
];

/** The view page's panel as a customer tab: the finance panel, otherwise the detail table. */
export function orderShowMirroredTab(activeInfoPanel: string | null | undefined, canViewFinancials: boolean): ClientScreenTabKey {
  return activeInfoPanel === 'finance' && canViewFinancials ? 'finance' : 'details';
}

const numberOrNull = (value: unknown): number | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};
const textOrNull = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const idOf = (value: unknown): number | null => {
  const number = Number(value);
  return value === null || value === undefined || value === '' || !Number.isFinite(number) ? null : number;
};
export const orderShowDetailKey = (detail: Readonly<Record<string, unknown>>): string => String(detail.temp_id ?? detail.detail_id ?? 0);

export function buildOrderShowSource(input: OrderShowSourceInput): ClientScreenOrderSource {
  const { record, names } = input;
  const money = (value: unknown): ClientScreenValue => (input.canViewFinancials ? clientScreenMoney(numberOrNull(value)) : undefined);
  // The name the page itself falls back to when its reference list has no entry for the id.
  const nameOf = (map: Names, idKey: string, nameKey: string) => {
    const extra = new Map<number, string>();
    for (const detail of input.summaryDetails ?? input.details) {
      const id = idOf(detail[idKey]);
      const text = textOrNull(detail[nameKey]);
      if (id !== null && text) extra.set(id, text);
    }
    return (id: number | null | undefined) => (id === null || id === undefined ? undefined : map.get(Number(id)) ?? extra.get(Number(id)));
  };
  const detailNames = {
    sheetMaterial: () => undefined,
    millingType: nameOf(names.millingType, 'milling_type_id', 'milling_type_name'),
    edgeType: nameOf(names.edgeType, 'edge_type_id', 'edge_type_name'),
    film: nameOf(names.film, 'film_id', 'film_name'),
    productionStatus: (id: number | null | undefined) => (id === null || id === undefined ? undefined : names.productionStatus(Number(id))),
  };
  const liveStatus = (detail: Readonly<Record<string, unknown>>): unknown => {
    const id = idOf(detail.detail_id);
    return id !== null && input.liveProductionStatusByDetailId?.has(id) ? input.liveProductionStatusByDetailId.get(id) : detail.production_status_id;
  };
  const asDetail = (detail: Readonly<Record<string, unknown>>): OrderDetail => ({
    ...detail,
    // The material is whatever name the page resolved; ids of the material never matter here.
    sheet_material_type_id: null,
    material_name_resolved: names.materialOf(detail) ?? null,
    milling_type_id: idOf(detail.milling_type_id), edge_type_id: idOf(detail.edge_type_id), film_id: idOf(detail.film_id),
    production_status_id: idOf(liveStatus(detail)),
    milling_cost_per_sqm: input.canViewFinancials ? numberOrNull(detail.milling_cost_per_sqm) : undefined,
    detail_cost: input.canViewFinancials ? numberOrNull(detail.detail_cost) : undefined,
  }) as unknown as OrderDetail;

  // Rows in the order on screen: a grouped page draws its groups one after another, whether or not
  // the customer may see the group titles.
  const onScreen = input.groupedRows && input.groupField
    ? orderDetailMirrorRows<Readonly<Record<string, unknown>>>(input.groupedRows as never[], {
      groupField: input.groupField, keyOf: orderShowDetailKey, labelOf: (detail) => input.groupLabelOf?.(detail) ?? '',
    })
    : null;
  const position = new Map<string, number>((onScreen?.rowKeys ?? []).map((key, index) => [key, index]));
  const sourceDetails = onScreen
    ? input.details
      .map((detail, index) => ({ detail, index, at: position.get(orderShowDetailKey(detail)) ?? Number.POSITIVE_INFINITY }))
      .sort((left, right) => (left.at === right.at ? left.index - right.index : left.at < right.at ? -1 : 1))
      .map((item) => item.detail)
    : input.details;
  const details = sourceDetails.map(asDetail);
  const summary = input.summaryDetails?.map(asDetail) ?? details;
  const partsCount = summary.reduce((sum, detail) => sum + (Number(detail.quantity) || 0), 0);
  const finalAmount = Number(record.final_amount) || Number(record.total_amount) || 0;
  const paidAmount = Number(record.paid_amount) || 0;
  const totalKnown = input.canViewFinancials && (record.final_amount !== undefined || record.total_amount !== undefined);

  // Titles of groups by a money field are money: without the right to see it they are not passed on.
  const groupedField = onScreen?.grouping ? GROUPING_FIELDS[onScreen.grouping.field] ?? null : null;
  const moneyGrouping = groupedField === 'price_per_sqm' || groupedField === 'cost';
  const grouped = onScreen?.grouping && (input.canViewFinancials || !moneyGrouping) ? onScreen.grouping : null;

  const columnOrder = input.columnKeys.map((key) => SHOW_DETAIL_COLUMN_FIELDS[key]).filter((field): field is DetailField => Boolean(field));
  const client = textOrNull(input.clientName) ?? textOrNull(record.client_name);

  const cutLabel = (map: ReadonlyMap<number, unknown> | undefined, detail: Readonly<Record<string, unknown>>, own: unknown): string | null => {
    const id = idOf(detail.detail_id);
    // A job that left the page's map is not shown, whatever the detail record still carries.
    const label = formatCutJobGroupLabel((map ? (id !== null ? map.get(id) : undefined) : own ?? undefined) as never);
    return label === '—' ? null : label;
  };
  const detailRows = details.map((detail, index) => {
    const raw = sourceDetails[index];
    return {
      key: orderShowDetailKey(raw),
      values: orderDetailDisplayValues(detail, detailNames, {
        cut_job: cutLabel(input.cutJobByDetailId, raw, raw.cut_job), bath_cut_job: cutLabel(input.bathCutJobByDetailId, raw, raw.bath_cut_job),
        ...(input.hdfTextOf ? { hdf_parameter: input.hdfTextOf(raw) } : {}),
      }),
    };
  });
  return {
    tabs: SHOW_TABS.filter((tab) => tab.key !== 'finance' || input.canViewFinancials),
    summary: {
      // The view page has no full order number; the name is its own field with its own tick.
      number: null,
      order_name: textOrNull(record.order_name),
      client,
      client_phone: input.clientContacts?.phone,
      client_phones: input.clientContacts?.otherPhones,
      deadline: clientScreenDate(record.planned_completion_date as string | null | undefined),
      ...clientScreenHeaderFromDetails(
        input.summaryDetails ? summary.map((detail) => orderDetailDisplayValues(detail, detailNames)) : detailRows.map((row) => row.values),
        input.hdfDetails, resolveHeaderMaterialName(record as never),
      ),
      parts: formatNumber(partsCount, 0),
      area: `${formatNumber(calculateOrderTotalArea(summary), 2)} м²`,
      final: totalKnown ? money(finalAmount) : undefined,
      discount: clientScreenExtraMoney(record.discount, totalKnown),
      surcharge: clientScreenExtraMoney(record.surcharge, totalKnown),
      paid: totalKnown ? money(paidAmount) : undefined,
      debt: totalKnown ? money(Math.max(0, finalAmount - paidAmount)) : undefined,
      order_status: textOrNull(record.order_status_name),
      payment_status: textOrNull(record.payment_status_name),
      production_status: textOrNull(record.production_status_name),
      priority: record.priority === null || record.priority === undefined ? null : formatNumber(Number(record.priority) || 0, 0),
      ...clientScreenHeaderPeople({
        details: input.summaryDetails ?? sourceDetails, dowelingLinks: (input.dowelingLinks ?? []) as never, header: record as never,
        employeeName: (id) => input.employeeName?.(id),
      }),
      // A project line only when the page has one; who created the order as the page names them.
      project: input.projectLabel === undefined ? undefined : textOrNull(input.projectLabel),
      created_by: textOrNull(record.created_by_label),
    },
    // The view page has no such tabs; nothing of them is sent.
    basic: {},
    dates: {},
    finance: {
      total: money(record.total_amount),
      discount: money(record.discount),
      surcharge: money(record.surcharge),
      final: money(record.final_amount),
      paid: money(record.paid_amount),
      debt: !input.canViewFinancials || record.final_amount === undefined || record.paid_amount === undefined
        ? undefined
        : money(Math.max(0, (Number(record.final_amount) || 0) - (Number(record.paid_amount) || 0))),
    },
    payments: input.canViewFinancials
      ? input.payments.map((payment) => ({
        key: String(payment.temp_id ?? payment.payment_id ?? 0),
        values: {
          date: clientScreenDate(payment.payment_date as string | null | undefined),
          type: idOf(payment.type_paid_id) === null ? null : names.paymentType.get(idOf(payment.type_paid_id) as number) ?? null,
          amount: money(payment.amount),
          note: textOrNull(payment.notes),
        },
      }))
      : [],
    details: {
      columnOrder,
      rows: detailRows,
      grouping: grouped
        ? {
          field: GROUPING_FIELDS[grouped.field] ?? null,
          groups: grouped.groups.map((group) => ({ key: group.key, title: group.label, rowKeys: [...group.rowKeys] })),
        }
        : null,
    },
    // Prices are in the page's table only with the right to see money.
    services: clientScreenServiceRows(input.catalogLines ?? [], input.canViewFinancials),
    servicesWithDetails: true,
  };
}
