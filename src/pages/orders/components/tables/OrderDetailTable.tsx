import { withRoundSuffix } from '../../../../api/orderReworkApi';
import { resolveOrderBasisProject } from '../../../../utils/orderBasisProject';
import { useFilmNamesWithInactive } from '../../../../hooks/useFilmNamesWithInactive';
import { nameRule } from '../../../../utils/nameRules';
import { Table, Tooltip } from '../../../../ui/tooltipDelay';
// Order Details Table
// Displays list of order details with inline editing capabilities
//
// FIX: InputNumber стрелки теперь работают корректно при быстрых кликах
// Проблема: race condition между внутренним состоянием InputNumber и Form.Item
// Решение: используем useRef для синхронного хранения значений полей

import React, { useMemo, useState, useEffect, useLayoutEffect, useRef, forwardRef, useImperativeHandle, useCallback, useContext, useSyncExternalStore } from 'react';
import { Button, Tag, Space, Form, InputNumber, Input, Select, Dropdown, Divider, Checkbox, notification } from 'antd';
import type { MenuProps } from 'antd';
import { EditOutlined, DeleteOutlined, CheckOutlined, CloseOutlined, ExclamationCircleOutlined, PlusOutlined, CopyOutlined, SwapOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { useDragSelection } from '../../../../hooks/useDragSelection';
import { FilmQuickCreate } from '../modals/FilmQuickCreate';
import type { ColumnsType } from 'antd/es/table';
import { getTableColumnDataIndex } from '../../utils/tableCompatibility';
import { useOrderDraftStoreApi, useOrderFormStore } from '../../../../stores/orderFormStore';
import {
  clearOrderDetailTableMirror,
  orderDetailMirrorRows,
  orderDetailRowsAsSorted,
  publishOrderDetailTableMirror,
} from '../../../clientScreen/orderDetailTableMirror';
import { OrderLifecycleReadSurface, useList, useSelect } from '../../../../query/orderLifecycleQueries';
import type { OrderDetail } from '../../../../types/orders';
import { buildOrderHdfRows, hdfCellText } from '../../hdfDetailRows';
import { HdfBodyRow, HdfCell, HdfHeader, OrderHdfRows, useHdfOnly } from '../../OrderHdfRows';
import { TableTopScroll } from '../../../../components/TableTopScroll';
import { PAGE_SIZE_OPTIONS, usePageSizePreference } from '../../../../hooks/usePageSizePreference';
import { formatNumber } from '../../../../utils/numberFormat';
import { CurrencyInput } from '../../../../components/CurrencyInput';
import { getMaterialColor, getMillingBgColor } from '../../../../config/displayColors';
import { createBackendSelectProps, useOrderFormData } from '../../../../hooks/useOrderFormData';
import {
  getDefaultSheetMaterialTypeId,
  useSheetMaterialOptions,
  toSheetSelectOptions,
  filterCuttableOptions,
} from '../../../../hooks/useSheetMaterialOptions';
import { buildNameByIdMap, resolveReferenceLabel } from './referenceNameMaps';
import {
  buildGroupedRows,
  cutJobGroupRef,
  extractCutJobGroupValue,
  formatBazisCutSetsGroupLabel,
  formatCutJobGroupLabel,
  GROUP_TINT_COUNT,
  productionStatusGroupKey,
  type GroupField,
} from '../../detailGrouping';
import { groupCheckboxState, toggleGroupSelection } from '../../groupSelection';
import {
  applyOrderDetailColumnSettings,
  OrderDetailColumnSettingsButton,
  useOrderDetailColumnPreferences,
  type OrderDetailColumnDefinition,
} from './OrderDetailColumnSettings';
import { calculateOrderDetailArea, calculateOrderTotalArea } from '../../../../utils/orderArea';
import { validateSheetDimensions } from '../../../../utils/materialDimensionValidation';
import {
  clearOrderDetailTailRowValues,
  countOrderDetailsWithRequiredEntryValues,
  MIN_ORDER_DETAIL_GRID_ROWS,
  orderDetailIdentityKey,
  promoteOrderDetailOptions,
  prepareOrderDetailsForSave,
  recentOrderDetailReferenceIds,
  isOrderDetailPlaceholder,
  isPristineOrderDetailPlaceholder,
  canLeaveOpenRowUnchecked,
  readOpenedRowValues,
} from '../../../../utils/orderDetailRows';
import {
  noteOpenRowRuleMaterial,
  openRowDefaults,
  reconcileOpenRowDefaults,
  rowDefaultFormValues,
  type DetailDefaults,
  type OpenRowDefaults,
} from '../../detailDefaults';
import { OrderDetailsToolbar } from '../OrderDetailsToolbar';
import type { CutDetailLastReadyJobRef } from '../../../../api/types/cutApi.types';
import { CutJobVersionLines } from '../../CutJobVersionLines';
import { OrderCutCell, OrderCutColumn, OrderCutColumnHeader } from '../../OrderCutColumn';
import { useEditorHdfLinks, useOrderCutColumn } from '../../useOrderCutColumn';
import { cutJobDeepLink } from '../../cutColumnHelpers';
import { featureFlags } from '../../../../config/featureFlags';
import { can } from '../../../../utils/permissions';
import { canQuickCreateReference } from '../../../../utils/resourcePermissions';
import {
  OrderSaveValidationContext,
  orderValidationDetailKey,
} from '../../../../hooks/orderSaveValidation';
import {
  findOrderDetailInlineEditor,
  finishOrderDetailInlineTab,
  focusOrderDetailInlineEditorAtEnd,
  mergeOrderDetailLiveNumericValues,
  nextOrderDetailInlineTabField,
  orderDetailInlineTabFields,
} from './orderDetailInlineNavigation';
import {
  moveOrderDetailSpreadsheetCell,
  orderDetailSpreadsheetColumnKeys,
  orderDetailSpreadsheetPastedValue,
  orderDetailSpreadsheetTypedValue,
  type OrderDetailSpreadsheetCell,
  type OrderDetailSpreadsheetDirection,
} from './orderDetailSpreadsheetNavigation';
import { calculateLiveOrderDetailCostTotal } from './orderDetailSummary';
import { BasisProjectLink } from '../BasisProjectLink';
import { useKeepAlive } from '../../../../components/workspace/KeepAliveContext';
import { useWorkspaceCheckpointAdapter } from '../../../../workspace/workspaceCheckpointReact';
import { readWorkspaceCheckpointAdapterState } from '../../../../workspace/workspaceCheckpointRegistry';
import {
  captureAntFormCheckpoint,
  restoreAntFormCheckpoint,
} from '../../../../workspace/workspaceFormCheckpoint';
import { useDeferredWorkspaceEditingKey } from '../../../../workspace/useDeferredWorkspaceEditingKey';
import { millingTypeDimensionWarning } from '../../../../utils/millingTypeDimensions';
import { newDetailMaterialDefault } from '../../newDetailMaterialDefault';
import { useQuery } from '@tanstack/react-query';
import { inventoryApi } from '../../../../api/inventoryApi';
import { filmStockBadgeFor, ORDER_FILM_STOCK_REFRESH, orderFilmStockKey } from '../../../inventory/filmStock';

interface OrderDetailTableProps {
  onEdit: (detail: OrderDetail) => void;
  onDelete: (tempId: number, detailId?: number) => void;
  onQuickAdd?: (skipCurrentSave?: boolean) => boolean | Promise<boolean>;
  /** «Параметры деталей по умолчанию»: put into an untouched prepared row when it is opened for editing */
  newRowDefaults?: DetailDefaults;
  onInsertAfter?: (detail: OrderDetail) => void;
  onCopyRow?: (detail: OrderDetail) => void;
  onTransferRows?: (rowKeys: React.Key[]) => void;
  getTransferRowsDisabledReason?: (rowKeys: React.Key[]) => string | null;
  selectedRowKeys?: React.Key[];
  onSelectChange?: (selectedRowKeys: React.Key[]) => void;
  highlightedRowKey?: React.Key | null;
  /** Callback when drag selection has pending items to confirm */
  onDragSelectionPending?: (pendingKeys: React.Key[], confirm: () => void, cancel: () => void) => void;
  groupField?: GroupField | null;
  showSeparation?: boolean;
  cutSelectable?: boolean;
  cutJobByDetailId?: ReadonlyMap<number, CutDetailLastReadyJobRef>;
  cutRefsPending?: boolean;
  bathCutJobByDetailId?: ReadonlyMap<number, CutDetailLastReadyJobRef>;
  /** Grouping controls rendered inline on the same right-aligned row as the column-settings gear. */
  groupingControls?: React.ReactNode;
  /** All order-detail actions rendered in the same adaptive row as table controls. */
  toolbarActions?: React.ReactNode;
}

// Exposed methods via ref
export interface OrderDetailTableRef {
  startEditRow: (detail: OrderDetail) => void;
  startInitialHeightEdit: (detail: OrderDetail) => void;
  saveCurrentAndStartNew: (newDetail: OrderDetail) => Promise<boolean>;
  isEditing: () => boolean;
  applyCurrentEdits: () => Promise<boolean>;
  /** Leave the open row before adding another (quick add): an untouched empty row closes, anything entered is
   * checked and kept — never the empty-tail clearing of the order save. */
  leaveCurrentEdits: () => Promise<boolean>;
  prepareFileImport: () => Promise<boolean>;
}

// ============================================================================
// FIX: Интерфейс для хранения значений полей в useRef
// Это позволяет избежать race condition при быстрых кликах на стрелки InputNumber
// ============================================================================
interface FieldValues {
  height: number | null;
  width: number | null;
  quantity: number | null;
  area: number | null;
  milling_cost_per_sqm: number | null;
  detail_cost: number | null;
}

interface InlineFormValidationError {
  errorFields?: Array<{ errors?: unknown[] }>;
}

export function orderDetailInlineErrorMessages(error: unknown): string[] {
  const errorFields = typeof error === 'object' && error !== null
    ? (error as InlineFormValidationError).errorFields
    : undefined;
  const messages = (errorFields ?? []).flatMap((field) =>
    (field.errors ?? []).filter((message): message is string => typeof message === 'string'),
  );
  return messages.length > 0
    ? [...new Set(messages)]
    : ['Проверьте обязательные числовые поля позиции'];
}

type DetailSortOrder = 'ascend' | 'descend';
interface DetailSorterState {
  key: React.Key;
  order: DetailSortOrder;
}

type OrderDetailEditorField =
  | 'height'
  | 'width'
  | 'quantity'
  | 'area'
  | 'milling_type_id'
  | 'edge_type_id'
  | 'sheet_material_type_id'
  | 'note'
  | 'doweling'
  | 'milling_cost_per_sqm'
  | 'detail_cost'
  | 'film_id'
  | 'priority'
  | 'production_status_id'
  | 'basis_project'
  | 'basis_product'
  | 'basis_data'
  | 'basis_designation'
  | 'detail_name';

const orderDetailEditorFieldClassName = (field: OrderDetailEditorField) =>
  `order-detail-editor-field order-detail-editor-field-${field}`;

const orderDetailRowKey = (detail: OrderDetail): number | undefined =>
  detail.temp_id ?? detail.detail_id;

const isOrderDetailSelectDropdownNavigation = (e: React.KeyboardEvent): boolean => {
  const target = e.target;
  if (!(target instanceof HTMLElement)) return false;

  return target.closest('.ant-select') !== null ||
    target.closest('[role="combobox"]') !== null ||
    target.getAttribute('aria-expanded') === 'true';
};

function readDetailCheckpointKey(value: unknown): string | number | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return null;
}

function readPositiveCheckpointInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? value
    : null;
}

function readDetailSorterCheckpoint(value: unknown): DetailSorterState {
  const fallback: DetailSorterState = { key: 'detail_number', order: 'ascend' };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fallback;
  const candidate = value as Record<string, unknown>;
  const key = readDetailCheckpointKey(candidate.key);
  const order = candidate.order;
  return key !== null && (order === 'ascend' || order === 'descend')
    ? { key, order }
    : fallback;
}

function readSpreadsheetCellCheckpoint(value: unknown): OrderDetailSpreadsheetCell | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.rowKey === 'string' && typeof candidate.columnKey === 'string'
    ? { rowKey: candidate.rowKey, columnKey: candidate.columnKey }
    : null;
}

export const isOrderDetailSelectVerticalNavigationKey = (key: string): boolean =>
  key === 'ArrowDown' || key === 'ArrowUp';

export function sortOrderDetailsForPagination(
  details: readonly OrderDetail[],
  compare: ((left: OrderDetail, right: OrderDetail) => number) | undefined,
  order: DetailSortOrder,
): OrderDetail[] {
  const direction = order === 'descend' ? -1 : 1;
  return details
    .map((detail, index) => ({ detail, index }))
    .sort((left, right) => {
      const compared = compare?.(left.detail, right.detail) ?? 0;
      if (compared !== 0) return compared * direction;
      const leftKey = Number(left.detail.temp_id ?? left.detail.detail_id ?? left.index);
      const rightKey = Number(right.detail.temp_id ?? right.detail.detail_id ?? right.index);
      return leftKey - rightKey;
    })
    .map(({ detail }) => detail);
}

export function pageContainingOrderDetail(
  details: readonly OrderDetail[],
  target: OrderDetail,
  pageSize: number,
): number {
  const targetKey = target.temp_id ?? target.detail_id;
  const index = details.findIndex((detail) =>
    (detail.temp_id ?? detail.detail_id) === targetKey,
  );
  return index < 0 ? 1 : Math.floor(index / Math.max(1, pageSize)) + 1;
}

export function isLastOrderDetailRow(
  details: readonly OrderDetail[],
  target: OrderDetail,
): boolean {
  const targetKey = orderDetailRowKey(target);
  if (targetKey == null || details.length === 0) return false;

  return orderDetailRowKey(details[details.length - 1]) === targetKey;
}

export function orderDetailSpreadsheetNavigationRows(
  details: readonly OrderDetail[],
  placeholders: readonly OrderDetail[],
): OrderDetail[] {
  return [...details, ...placeholders];
}

/** columns an untouched empty grid row still shows */
const BLANK_PLACEHOLDER_KEPT_COLUMNS = new Set(['detail_number', 'actions']);

const ORDER_DETAIL_EDIT_COLUMN_DEFINITIONS: OrderDetailColumnDefinition[] = [
  { key: 'detail_number', label: '№', lockVisible: true },
  { key: 'height', label: 'Высота' },
  { key: 'width', label: 'Ширина' },
  { key: 'quantity', label: 'Кол-во' },
  { key: 'area', label: 'Площадь' },
  { key: 'milling_type_id', label: 'Фрезеровка' },
  { key: 'hdf_parameter_override_mm', label: 'ХДФ параметр', lockVisible: true, defaultAfter: 'milling_type_id' },
  { key: 'edge_type_id', label: 'Обкат' },
  { key: 'sheet_material_type_id', label: 'Материал' },
  { key: 'note', label: 'Примечание' },
  { key: 'doweling', label: 'Присадка' },
  { key: 'milling_cost_per_sqm', label: 'Цена за кв.м.' },
  { key: 'detail_cost', label: 'Сумма' },
  { key: 'film_id', label: 'Пленка' },
  { key: 'cut_job', label: 'Раскрой' },
  { key: 'bath_cut_job', label: 'Расчет ванны' },
  { key: 'bazis_cut_sets', label: 'Базис-раскрой' },
  { key: 'priority', label: 'Пр-т' },
  { key: 'production_status_id', label: 'Статус' },
  { key: 'basis_project', label: 'Базис проект' },
  { key: 'basis_product', label: 'Базис обозн. изделия' },
  { key: 'basis_data', label: 'Базис данные' },
  { key: 'basis_designation', label: 'Базис обозн. детали' },
  { key: 'detail_name', label: 'Название детали' },
  { key: 'actions', label: 'Действия', lockVisible: true, lockPosition: 'end' },
];

const ORDER_DETAIL_EDIT_DEFAULT_ORDER = ORDER_DETAIL_EDIT_COLUMN_DEFINITIONS.map((definition) => definition.key);

const ORDER_DETAIL_COLUMN_WIDTHS = {
  detailNumber: 44,
  height: 67,
  width: 67,
  quantity: 54,
  area: 90,
  millingType: 119,
  hdfParameter: 136,
  edgeType: 73,
  sheetMaterial: 126,
  millingCostPerSqm: 78,
  detailCost: 105,
} as const;

const ORDER_DETAIL_TABLE_MAX_SCROLL_Y = 560;
const ORDER_DETAIL_TABLE_SCROLL_ROW_HEIGHT = 39;
const ORDER_DETAIL_TABLE_SCROLL_SAFETY_ROWS = 1;

export { hdfCellText as orderDetailHdfCellText } from '../../hdfDetailRows';

const ORDER_DETAIL_EDITABLE_CELL_KEYS = new Set<React.Key>([
  'height',
  'width',
  'quantity',
  'milling_type_id',
  'hdf_parameter_override_mm',
  'edge_type_id',
  'sheet_material_type_id',
  'note',
  'doweling',
  'milling_cost_per_sqm',
  'detail_cost',
  'film_id',
  'priority',
  'production_status_id',
  'basis_project',
  'basis_product',
  'basis_data',
  'basis_designation',
  'detail_name',
]);

export function calculateOrderDetailTableBodyScrollY(
  filledDetailRowsCount: number,
  detailRowsCount: number,
): number {
  const minimumRows = detailRowsCount > 0 ? 1 : 0;
  const visibleDetailRows = Math.max(
    minimumRows,
    filledDetailRowsCount,
    Math.min(detailRowsCount, MIN_ORDER_DETAIL_GRID_ROWS),
  );
  const safetyRows = visibleDetailRows > 0 ? ORDER_DETAIL_TABLE_SCROLL_SAFETY_ROWS : 0;
  const bodyRows = Math.max(1, visibleDetailRows + safetyRows);
  const desiredScrollY = bodyRows * ORDER_DETAIL_TABLE_SCROLL_ROW_HEIGHT;

  return detailRowsCount <= MIN_ORDER_DETAIL_GRID_ROWS
    ? desiredScrollY
    : Math.min(ORDER_DETAIL_TABLE_MAX_SCROLL_Y, desiredScrollY);
}

const SUMMARY_TEXT_BASE_STYLE: React.CSSProperties = {
  display: 'block',
  width: 'max-content',
  maxWidth: 'none',
  whiteSpace: 'nowrap',
  fontSize: 13.2,
  lineHeight: 1.2,
  fontVariantNumeric: 'tabular-nums',
  letterSpacing: 0,
};

const OrderDetailBodyCell = React.forwardRef<
  HTMLTableCellElement,
  React.TdHTMLAttributes<HTMLTableCellElement>
>(({ onMouseEnter: _onMouseEnter, onMouseLeave: _onMouseLeave, ...props }, ref) => (
  <td ref={ref} {...props} />
));
OrderDetailBodyCell.displayName = 'OrderDetailBodyCell';

type OrderDetailCellRenderer = (value: any, row: any, index: number) => React.ReactNode;

interface OrderDetailCellRuntime {
  renderByKey: Map<React.Key, OrderDetailCellRenderer | undefined>;
  onCellByKey: Map<React.Key, ((row: any, index: number) => any) | undefined>;
  sorterByKey: Map<React.Key, ((left: any, right: any) => number) | undefined>;
  rowVersions: Map<string, number>;
  listenersByRow: Map<string, Set<() => void>>;
  cellVersions: Map<string, number>;
  listenersByCell: Map<string, Set<() => void>>;
  editingKey: React.Key | null;
  editingField: React.Key | null;
  subscribeRow: (rowKey: React.Key, listener: () => void) => () => void;
  subscribeCell: (
    rowKey: React.Key,
    columnKey: React.Key,
    listener: () => void,
  ) => () => void;
  notifyRowState: (rowKey: React.Key | null) => void;
  notifyCell: (rowKey: React.Key | null, columnKey: React.Key | null) => void;
  notifyRow: (rowKey: React.Key | null) => void;
}

function createOrderDetailCellRuntime(): OrderDetailCellRuntime {
  const cellKey = (rowKey: React.Key, columnKey: React.Key) =>
    `${String(rowKey)}\u0000${String(columnKey)}`;
  const runtime: OrderDetailCellRuntime = {
    renderByKey: new Map(),
    onCellByKey: new Map(),
    sorterByKey: new Map(),
    rowVersions: new Map(),
    listenersByRow: new Map(),
    cellVersions: new Map(),
    listenersByCell: new Map(),
    editingKey: null,
    editingField: null,
    subscribeRow: (rowKey, listener) => {
      const normalizedRowKey = String(rowKey);
      const listeners = runtime.listenersByRow.get(normalizedRowKey) ?? new Set<() => void>();
      listeners.add(listener);
      runtime.listenersByRow.set(normalizedRowKey, listeners);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) runtime.listenersByRow.delete(normalizedRowKey);
      };
    },
    subscribeCell: (rowKey, columnKey, listener) => {
      const normalizedCellKey = cellKey(rowKey, columnKey);
      const listeners = runtime.listenersByCell.get(normalizedCellKey) ?? new Set<() => void>();
      listeners.add(listener);
      runtime.listenersByCell.set(normalizedCellKey, listeners);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) runtime.listenersByCell.delete(normalizedCellKey);
      };
    },
    notifyRowState: (rowKey) => {
      if (rowKey === null) return;
      const normalizedRowKey = String(rowKey);
      runtime.rowVersions.set(
        normalizedRowKey,
        (runtime.rowVersions.get(normalizedRowKey) ?? 0) + 1,
      );
      runtime.listenersByRow.get(normalizedRowKey)?.forEach((listener) => listener());
    },
    notifyCell: (rowKey, columnKey) => {
      if (rowKey === null || columnKey === null) return;
      const normalizedCellKey = cellKey(rowKey, columnKey);
      runtime.cellVersions.set(
        normalizedCellKey,
        (runtime.cellVersions.get(normalizedCellKey) ?? 0) + 1,
      );
      runtime.listenersByCell.get(normalizedCellKey)?.forEach((listener) => listener());
    },
    notifyRow: (rowKey) => {
      if (rowKey === null) return;
      runtime.notifyRowState(rowKey);
      const prefix = `${String(rowKey)}\u0000`;
      runtime.listenersByCell.forEach((_listeners, normalizedCellKey) => {
        if (!normalizedCellKey.startsWith(prefix)) return;
        const columnKey = normalizedCellKey.slice(prefix.length);
        runtime.notifyCell(rowKey, columnKey);
      });
    },
  };
  return runtime;
}

const OrderDetailCellRuntimeContext = React.createContext<OrderDetailCellRuntime | null>(null);

const LiveOrderDetailCell: React.FC<{
  columnKey: React.Key;
  value: any;
  row: any;
  index: number;
}> = React.memo(({ columnKey, value, row, index }) => {
  const runtime = useContext(OrderDetailCellRuntimeContext);
  const detail = row?.kind === 'detail' ? row.detail : row;
  const rowKey = String(detail?.temp_id ?? detail?.detail_id ?? row?.key ?? index);
  const normalizedCellKey = `${rowKey}\u0000${String(columnKey)}`;
  const subscribe = useCallback(
    (listener: () => void) =>
      runtime?.subscribeCell(rowKey, columnKey, listener) ?? (() => undefined),
    [columnKey, rowKey, runtime],
  );
  const getSnapshot = useCallback(
    () => runtime?.cellVersions.get(normalizedCellKey) ?? 0,
    [normalizedCellKey, runtime],
  );
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const renderer = runtime?.renderByKey.get(columnKey);
  return <>{renderer ? renderer(value, row, index) : value}</>;
});
LiveOrderDetailCell.displayName = 'LiveOrderDetailCell';

const OrderDetailBodyRow = React.forwardRef<
  HTMLTableRowElement,
  React.HTMLAttributes<HTMLTableRowElement> & { 'data-row-key'?: React.Key }
>(({ className, ...props }, ref) => {
  const runtime = useContext(OrderDetailCellRuntimeContext);
  const rowKey = String(props['data-row-key'] ?? '');
  const subscribe = useCallback(
    (listener: () => void) => runtime?.subscribeRow(rowKey, listener) ?? (() => undefined),
    [rowKey, runtime],
  );
  const getSnapshot = useCallback(
    () => runtime?.rowVersions.get(rowKey) ?? 0,
    [rowKey, runtime],
  );
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const editing = runtime?.editingKey !== null
    && String(runtime?.editingKey) === rowKey;
  const rowClassName = [
    className,
    editing ? 'order-detail-row-editing dg-editing' : '',
  ].filter(Boolean).join(' ');
  return <HdfBodyRow ref={ref} className={rowClassName} {...props} />;
});
OrderDetailBodyRow.displayName = 'OrderDetailBodyRow';

const ORDER_DETAIL_TABLE_COMPONENTS = {
  body: { cell: OrderDetailBodyCell, row: OrderDetailBodyRow },
} as const;

const EMPTY_ORDER_DETAIL_TABLE_ROWS: any[] = [];

interface MemoizedOrderDetailTableProps extends React.ComponentProps<typeof Table> {
  renderVersion: string;
  role?: React.AriaRole;
}

const MemoizedOrderDetailTable = React.memo(
  ({ renderVersion: _renderVersion, ...props }: MemoizedOrderDetailTableProps) => (
    <Table {...props} />
  ),
  (previous, current) => (
    previous.renderVersion === current.renderVersion
    && previous.dataSource === current.dataSource
    && previous.columns === current.columns
    && previous.rowSelection === current.rowSelection
    && previous.components === current.components
    && previous.className === current.className
    && previous.scroll?.x === current.scroll?.x
    && previous.scroll?.y === current.scroll?.y
  ),
);
MemoizedOrderDetailTable.displayName = 'MemoizedOrderDetailTable';

function useStableOrderDetailColumns(
  columns: ColumnsType<any>,
  runtime: OrderDetailCellRuntime,
): ColumnsType<any> {
  runtime.renderByKey = new Map(columns.map((column: any) => [
    column.key ?? String(column.dataIndex),
    column.render,
  ]));
  runtime.onCellByKey = new Map(columns.map((column: any) => [
    column.key ?? String(column.dataIndex),
    column.onCell,
  ]));
  runtime.sorterByKey = new Map(columns.map((column: any) => [
    column.key ?? String(column.dataIndex),
    typeof column.sorter === 'function' ? column.sorter : undefined,
  ]));

  const structureKey = columns.map((column: any) => [
    String(column.key ?? ''),
    String(column.dataIndex ?? ''),
    String(column.width ?? ''),
    String(column.fixed ?? ''),
    String(column.align ?? ''),
    String(column.sortOrder ?? ''),
    column.sorter ? 'sorter' : '',
    column.shouldCellUpdate ? 'guarded' : '',
  ].join(':')).join('|');

  return useMemo(() => columns.map((column: any) => {
    const key = column.key ?? String(column.dataIndex);
    return {
      ...column,
      render: (value: any, row: any, index: number) => (
        <LiveOrderDetailCell columnKey={key} value={value} row={row} index={index} />
      ),
      onCell: (row: any, index: number) => {
        const currentProps = runtime.onCellByKey.get(key)?.(row, index) ?? {};
        const latestProps = () => runtime.onCellByKey.get(key)?.(row, index) ?? {};
        return {
          ...currentProps,
          'data-order-detail-column-key': String(key),
          onClick: (event: React.MouseEvent<HTMLElement>) => {
            latestProps().onClick?.(event);
          },
          onDoubleClick: (event: React.MouseEvent<HTMLElement>) => {
            latestProps().onDoubleClick?.(event);
          },
          onFocus: (event: React.FocusEvent<HTMLElement>) => {
            latestProps().onFocus?.(event);
          },
          onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
            latestProps().onKeyDown?.(event);
          },
          onCopy: (event: React.ClipboardEvent<HTMLElement>) => {
            latestProps().onCopy?.(event);
          },
          onPaste: (event: React.ClipboardEvent<HTMLElement>) => {
            latestProps().onPaste?.(event);
          },
        };
      },
      ...(typeof column.sorter === 'function'
        ? {
            sorter: (left: any, right: any) =>
              runtime.sorterByKey.get(key)?.(left, right) ?? 0,
          }
        : {}),
      shouldCellUpdate: (row: any, previousRow: any) => row !== previousRow,
    };
  }), [runtime, structureKey]);
}

const FitSummaryText: React.FC<{
  children: React.ReactNode;
  align?: 'left' | 'center' | 'right';
  style?: React.CSSProperties;
}> = ({ children, align = 'right', style }) => {
  return (
    <span
      style={{
        ...SUMMARY_TEXT_BASE_STYLE,
        ...style,
        marginLeft: align === 'right' || align === 'center' ? 'auto' : undefined,
        marginRight: align === 'center' ? 'auto' : undefined,
      }}
    >
      {children}
    </span>
  );
};

const LiveOrderDetailCostSummary: React.FC<{
  details: readonly OrderDetail[];
  editingKey: number | string | null;
  form: ReturnType<typeof Form.useForm>[0];
}> = ({ details, editingKey, form }) => {
  const editingValue = Form.useWatch('detail_cost', form);
  const total = calculateLiveOrderDetailCostTotal(details, editingKey, editingValue);
  const formattedTotal = formatNumber(total, 2);

  return (
    <FitSummaryText align="right" style={{ color: '#52c41a' }}>
      <span title={`Итого по сумме: ${formattedTotal}`}>{formattedTotal}</span>
    </FitSummaryText>
  );
};

export const OrderDetailTable = forwardRef<OrderDetailTableRef, OrderDetailTableProps>(({
  onEdit,
  onDelete,
  onQuickAdd,
  newRowDefaults,
  onInsertAfter,
  onCopyRow,
  onTransferRows,
  getTransferRowsDisabledReason,
  selectedRowKeys = [],
  onSelectChange,
  highlightedRowKey = null,
  onDragSelectionPending,
  groupField = null,
  showSeparation = true,
  cutSelectable = false,
  cutJobByDetailId,
  cutRefsPending = false,
  bathCutJobByDetailId,
  groupingControls,
  toolbarActions,
}, ref) => {
  const { header, details, hdfDetails: savedHdfDetails, isDirty, originalHeader, version, updateDetail, deleteDetail, setDetailEditing } = useOrderFormStore();
  // read when a row opens: cell handlers are memoized and would otherwise see the defaults of an earlier render
  const newRowDefaultsRef = useRef(newRowDefaults);
  newRowDefaultsRef.current = newRowDefaults;
  const latestDetailsRef = useRef(details);
  latestDetailsRef.current = details;
  // what the defaults put into the form of the open untouched row (the form opens row 1 by itself on load)
  const appliedRowDefaultsRef = useRef<OpenRowDefaults | null>(null);
  // the form values an untouched grid row opened with (kept in step with the defaults and the material rule)
  const openedRowValuesRef = useRef<{ key: React.Key; values: Record<string, unknown> } | null>(null);
  const { tabKey } = useKeepAlive();
  const workspaceKey = tabKey || `/orders/edit/${header?.order_id ?? 'new'}`;
  const restored = useRef(
    readWorkspaceCheckpointAdapterState(workspaceKey, 'detail-inline-editor'),
  ).current;
  const saveValidation = useContext(OrderSaveValidationContext);
  const [inlineInvalidDetailKey, setInlineInvalidDetailKey] = useState<string | null>(null);
  const [validationScrollTargetKey, setValidationScrollTargetKey] = useState<React.Key | null>(null);
  const invalidDetailKeys = useMemo(
    () => new Set(saveValidation?.invalidDetailKeys ?? []),
    [saveValidation],
  );
  const isValidationInvalid = useCallback(
    (detail: OrderDetail) => {
      const key = orderValidationDetailKey(detail);
      return invalidDetailKeys.has(key) || inlineInvalidDetailKey === key;
    },
    [inlineInvalidDetailKey, invalidDetailKeys],
  );
  const shownValidationRef = useRef<typeof saveValidation>(null);
  const orderFormData = useOrderFormData();
  const useBackendReferences = orderFormData.enabled;
  const bazisCutLinkEnabled = featureFlags.bazisCut && can('cut.view');
  const { settings: columnSettings, ready: columnsReady, loadSettings: loadColumnSettings, saveSettings: saveColumnSettings } = useOrderDetailColumnPreferences(
    'orderEdit',
    ORDER_DETAIL_EDIT_DEFAULT_ORDER,
    ORDER_DETAIL_EDIT_COLUMN_DEFINITIONS,
  );
  const bazisProjectLinkEnabled = featureFlags.useBackendBazis && can('bazis.view');
  const inventoryViewAllowed = featureFlags.inventory && can('inventory.view');
  const filmStockQuery = useQuery({
    queryKey: orderFilmStockKey(header?.order_id),
    queryFn: () => inventoryApi.orderFilmStock(header.order_id!),
    enabled: inventoryViewAllowed && Number.isInteger(header?.order_id) && (header?.order_id ?? 0) > 0,
    ...ORDER_FILM_STOCK_REFRESH,
  });
  const stockByFilmId = useMemo(
    () => new Map((filmStockQuery.data?.items ?? []).map((item) => [item.filmId, item.stockLm])),
    [filmStockQuery.data],
  );

  // SP3: sheet picker gating (backend write + sheet_materials.view) + order-era
  // eligibility (create OR loaded order's sheet_eligible !== false).
  const sheetMaterials = useSheetMaterialOptions();
  const defaultSheetMaterialTypeId = useMemo(
    () => getDefaultSheetMaterialTypeId(sheetMaterials.catalogOptions),
    [sheetMaterials.catalogOptions],
  );

  // Ref for table scroll container (for auto-scroll)
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const scrollToEditingRowRef = useRef(false);
  const pendingQuickAddFocusFieldRef = useRef<React.Key | null>(null);
  const arrowDownQuickAddInFlightRef = useRef(false);

  // Find actual scroll container (.ant-table-body) after mount
  useEffect(() => {
    if (tableContainerRef.current) {
      const scrollBody = tableContainerRef.current.querySelector('.ant-table-body');
      scrollContainerRef.current = scrollBody as HTMLElement | null;
    }
  }, []);

  const allSortedDetails = useMemo(
    () => [...details].sort((a, b) => (a.detail_number || 0) - (b.detail_number || 0)),
    [details]
  );
  const allRealDetails = useMemo(
    () => allSortedDetails.filter((detail) => !isOrderDetailPlaceholder(detail)),
    [allSortedDetails],
  );
  // Drag selection hook
  const getRowKey = useCallback((detail: OrderDetail) => detail.temp_id || detail.detail_id || 0, []);

  const handleDragSelectionChange = useCallback((keys: React.Key[]) => {
    onSelectChange?.(keys);
  }, [onSelectChange]);

  const groupingActive = !!groupField && showSeparation;

  const asDetail = useCallback(
    (row: any): OrderDetail | null =>
      row?.kind === 'detail'
        ? row.detail
        : row?.kind === 'separator' || row?.kind === 'summary'
          ? null
          : row,
    [],
  );

  const [form] = Form.useForm();
  const defaultMaterialAppliedKeyRef = useRef<React.Key | null>(null);
  const restoredEditingKey = useRef(readDetailCheckpointKey(restored?.editingKey)).current;
  // Programmatic defaults are not user edits. Restored editors fail closed.
  const importHasPendingEdits = useRef(restoredEditingKey !== null);
  const {
    editingKey,
    setEditingKey,
    restorePending: inlineRestorePending,
    restoredActive: restoredInlineEditActive,
    canApplyCurrentEdit,
  } = useDeferredWorkspaceEditingKey({
    restoredKey: restoredEditingKey,
    entities: details,
    getKey: (detail: OrderDetail) => detail.temp_id ?? detail.detail_id ?? null,
  });
  const [editingField, setEditingField] = useState<React.Key | null>(
    () => readDetailCheckpointKey(restored?.editingField),
  );
  const inlineTabFieldsRef = useRef<string[]>(['height']);
  const [currentFilmId, setCurrentFilmId] = useState<number | null>(
    () => readPositiveCheckpointInteger(restored?.currentFilmId),
  );
  const [isSumEditable, setIsSumEditable] = useState(() => restored?.isSumEditable === true);
  const [sumContextMenu, setSumContextMenu] = useState<{ x: number; y: number } | null>(null);
  const [dimensionValidationError, setDimensionValidationError] = useState<string | null>(
    () => typeof restored?.dimensionValidationError === 'string'
      ? restored.dimensionValidationError
      : null,
  );
  const { pageSize, setPageSize } = usePageSizePreference('orders:details-edit', 50);
  const [orderPage, setOrderPage] = useState(
    () => readPositiveCheckpointInteger(restored?.currentPage) ?? 1,
  );
  const [activeSorter, setActiveSorter] = useState<DetailSorterState>(() => (
    readDetailSorterCheckpoint(restored?.activeSorter)
  ));
  const canQuickCreateReferences = canQuickCreateReference();
  const [filmQuickCreateOpen, setFilmQuickCreateOpen] = useState(
    () => restored?.filmQuickCreateOpen === true,
  );
  const [rowContextMenu, setRowContextMenu] = useState<{
    x: number;
    y: number;
    record: OrderDetail;
  } | null>(null);
  const pendingFocusFieldRef = useRef<OrderDetailEditorField | null>(null);
  const isEditing = (record: OrderDetail) => (record.temp_id || record.detail_id) === editingKey;
  const isEditingField = (record: OrderDetail, field: React.Key) =>
    isEditing(record) && editingField === field;
  function getDisplayedField<K extends keyof OrderDetail>(record: OrderDetail, field: K): OrderDetail[K] {
    return isEditing(record) ? form.getFieldValue(field) : record[field];
  }
  const activeSpreadsheetCellRef = useRef<OrderDetailSpreadsheetCell | null>(
    readSpreadsheetCellCheckpoint(restored?.activeCell),
  );
  useWorkspaceCheckpointAdapter(workspaceKey, 'detail-inline-editor', {
    capture: () => ({
      editingKey: inlineRestorePending ? restoredEditingKey : editingKey,
      editingField: typeof editingField === 'string' || typeof editingField === 'number'
        ? editingField
        : null,
      currentFilmId,
      isSumEditable,
      dimensionValidationError,
      currentPage: orderPage,
      activeSorter,
      filmQuickCreateOpen,
      activeCell: activeSpreadsheetCellRef.current,
      // the values an untouched empty row opened with: a restored tab still lets that row be left untouched
      openedRowValues: inlineRestorePending ? restored?.openedRowValues ?? null : openedRowValuesRef.current,
      form: inlineRestorePending && restored?.form
        ? restored.form
        : captureAntFormCheckpoint(form),
    }),
  });
  useLayoutEffect(() => {
    if (editingKey === null || !restoredInlineEditActive) return;
    setDetailEditing?.(true);
    restoreAntFormCheckpoint(form, restored?.form);
    openedRowValuesRef.current = readOpenedRowValues(restored?.openedRowValues, editingKey);
  }, [editingKey, form, restored, restoredInlineEditActive, setDetailEditing]);
  const spreadsheetFocusFramesRef = useRef<number[]>([]);
  const focusSpreadsheetCell = useCallback((cell: OrderDetailSpreadsheetCell) => {
    activeSpreadsheetCellRef.current = cell;
    spreadsheetFocusFramesRef.current.forEach((frame) => cancelAnimationFrame(frame));
    spreadsheetFocusFramesRef.current = [];
    const firstFrame = requestAnimationFrame(() => {
      const rows = tableContainerRef.current?.querySelectorAll<HTMLTableRowElement>(
        'tr[data-row-key]',
      );
      const row = Array.from(rows ?? []).find(
        (candidate) => candidate.dataset.rowKey === cell.rowKey,
      );
      const cells = row?.querySelectorAll<HTMLTableCellElement>(
        '[data-order-detail-spreadsheet-cell="true"]',
      );
      const target = Array.from(cells ?? []).find(
        (candidate) => candidate.dataset.orderDetailColumnKey === cell.columnKey,
      );
      target?.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'nearest' });
      const secondFrame = requestAnimationFrame(() => {
        target?.focus({ preventScroll: true });
      });
      spreadsheetFocusFramesRef.current = [secondFrame];
    });
    spreadsheetFocusFramesRef.current = [firstFrame];
  }, []);
  useEffect(() => () => {
    spreadsheetFocusFramesRef.current.forEach((frame) => cancelAnimationFrame(frame));
  }, []);
  const cellRuntimeRef = useRef<OrderDetailCellRuntime | null>(null);
  if (!cellRuntimeRef.current) cellRuntimeRef.current = createOrderDetailCellRuntime();
  const cellRuntime = cellRuntimeRef.current;
  useLayoutEffect(() => {
    const previousEditingKey = cellRuntime.editingKey;
    const previousEditingField = cellRuntime.editingField;
    cellRuntime.editingKey = editingKey;
    cellRuntime.editingField = editingField;
    cellRuntime.notifyCell(previousEditingKey, previousEditingField);
    cellRuntime.notifyRowState(previousEditingKey);
    if (editingKey !== previousEditingKey || editingField !== previousEditingField) {
      cellRuntime.notifyCell(editingKey, editingField);
      if (editingKey !== previousEditingKey) {
        cellRuntime.notifyCell(previousEditingKey, 'actions');
        cellRuntime.notifyCell(editingKey, 'actions');
        cellRuntime.notifyCell(previousEditingKey, 'cut_job');
        cellRuntime.notifyCell(editingKey, 'cut_job');
        cellRuntime.notifyRowState(editingKey);
        // an empty grid row shows its values only while open: every cell of the opened/closed placeholder redraws
        const isPlaceholderKey = (key: React.Key | null) => key !== null
          && latestDetailsRef.current.some((detail) =>
            String(detail.temp_id || detail.detail_id) === String(key) && isOrderDetailPlaceholder(detail));
        if (isPlaceholderKey(previousEditingKey)) cellRuntime.notifyRow(previousEditingKey);
        if (isPlaceholderKey(editingKey)) cellRuntime.notifyRow(editingKey);
      }
    }
  }, [cellRuntime, editingField, editingKey]);

  useLayoutEffect(() => {
    cellRuntime.notifyCell(editingKey, 'detail_cost');
  }, [cellRuntime, editingKey, isSumEditable]);

  useLayoutEffect(() => {
    cellRuntime.notifyCell(editingKey, 'actions');
  }, [cellRuntime, dimensionValidationError, editingKey]);

  const showInlineValidationErrors = useCallback((record: OrderDetail, error: unknown) => {
    const rowKey = record.temp_id ?? record.detail_id ?? record.detail_number;
    const messages = orderDetailInlineErrorMessages(error);
    setInlineInvalidDetailKey(orderValidationDetailKey(record));
    setValidationScrollTargetKey(rowKey);
    notification.error({
      key: `order-detail-inline-validation:${rowKey}`,
      message: `Позиция №${record.detail_number}: исправьте данные`,
      description: (
        <ul style={{ margin: 0, paddingLeft: 20 }}>
          {messages.map((message) => <li key={message}>{message}</li>)}
        </ul>
      ),
      duration: 0,
    });
  }, []);

  const validateInlineForm = useCallback(async (): Promise<Record<string, any>> => {
    form.setFieldsValue(mergeOrderDetailLiveNumericValues(
      form.getFieldsValue(true),
      fieldValuesRef.current,
    ));
    await form.validateFields();
    const values = form.getFieldsValue(true);
    const errors: string[] = [];
    if (!(Number(values.height) > 0)) errors.push('Укажите высоту детали');
    if (!(Number(values.width) > 0)) errors.push('Укажите ширину детали');
    if (!(Number(values.quantity) >= 1)) errors.push('Укажите количество деталей');
    if (!(Number(values.milling_type_id) > 0)) errors.push('Укажите тип фрезеровки');
    if (
      values.hdf_parameter_override_mm !== null
      && values.hdf_parameter_override_mm !== undefined
      && values.hdf_parameter_override_mm !== ''
      && !(Number(values.hdf_parameter_override_mm) > 0)
    ) {
      errors.push('Параметр ХДФ должен быть больше 0');
    }
    if (!(Number(values.edge_type_id) > 0)) errors.push('Укажите тип кромки');
    if (!(Number(values.sheet_material_type_id) > 0)) errors.push('Укажите материал');
    if (!(Number(values.milling_cost_per_sqm) > 0)) errors.push('Укажите цену за кв.м.');
    if (!(Number(values.detail_cost) > 0)) errors.push('Укажите сумму детали');
    if (!(Number(values.priority) >= 1)) errors.push('Укажите приоритет');
    if (errors.length > 0) {
      throw { errorFields: [{ errors }] };
    }
    return values;
  }, [form]);

  // ============================================================================
  // FIX: useRef для синхронного хранения значений полей
  // Решает проблему race condition при быстрых кликах на стрелки InputNumber
  // ============================================================================
  const fieldValuesRef = useRef<FieldValues>({
    height: null,
    width: null,
    quantity: null,
    area: null,
    milling_cost_per_sqm: null,
    detail_cost: null,
  });

  // Watch required fields to show visual indication for empty fields
  const watchedHeight = Form.useWatch('height', form);
  const watchedWidth = Form.useWatch('width', form);
  const watchedMillingTypeId = Form.useWatch('milling_type_id', form);
  const watchedEdgeTypeId = Form.useWatch('edge_type_id', form);
  const watchedSheetId = Form.useWatch('sheet_material_type_id', form) as
    | number
    | null
    | undefined;
  const hasSheetSelected =
    typeof watchedSheetId === 'number' && watchedSheetId > 0;

  // Style for empty required fields - red bottom border
  const getRequiredFieldStyle = (value: any): React.CSSProperties => {
    const isEmpty = value === null || value === undefined || value === '';
    return isEmpty && editingKey !== null
      ? { borderBottomColor: '#ff4d4f', borderBottomWidth: '2px' }
      : {};
  };
  const highlightedRowRef = useRef<HTMLElement | null>(null);

  // Scroll to highlighted row when it changes
  useEffect(() => {
    if (highlightedRowKey !== null && highlightedRowRef.current) {
      highlightedRowRef.current.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }
  }, [highlightedRowKey]);

  // Reference selects (enabled only while editing)
  // Prefetch reference data (variant A) so context-menu labels appear instantly.
  const selectsEnabled = true;
  const { selectProps: millingTypeSelectProps, queryResult: millingTypeQueryResult } = useSelect<any>({
    resource: 'milling_types',
    optionLabel: 'milling_type_name',
    optionValue: 'milling_type_id',
    filters: [{ field: 'is_active', operator: 'eq', value: true }],
    sorters: [{ field: 'sort_order', order: 'asc' }, { field: 'milling_type_id', order: 'asc' }],
    pagination: { mode: 'off' },
    queryOptions: { enabled: selectsEnabled && !useBackendReferences },
  });
  const millings = useBackendReferences ? orderFormData.data?.millingTypes : millingTypeQueryResult.data?.data;
  // Existing orders can refer to an inactive milling that the picker must
  // never offer. Resolve only missing references, without changing its options.
  const missingMillings = useMemo(() => {
    if (!millings) return [];
    const known = new Set(millings.map((row) => Number('milling_type_id' in row ? row.milling_type_id : row.id)));
    return [...new Set(allRealDetails.map((d) => Number(d.milling_type_id))
      .filter((id) => id > 0 && !known.has(id)))];
  }, [millings, allRealDetails]);
  const { data: archivedMillings } = useList<{ milling_type_id: number; milling_type_name: string; hdf_enabled: boolean; hdf_edge_mm?: number | null }>({
    resource: 'milling_types',
    filters: [
      { field: 'milling_type_id', operator: 'in', value: missingMillings },
      { field: 'is_active', operator: 'eq', value: false },
    ],
    pagination: { mode: 'off' },
    queryOptions: { enabled: missingMillings.length > 0 && (!featureFlags.useBackendPermissions || can('references.view')) },
  });
  const millingReferences = useMemo(
    () => [...(archivedMillings?.data ?? []), ...(millings ?? [])],
    [millings, archivedMillings?.data],
  );
  // Session drafts omit both originalHeader and saved HDF. Recover only the
  // display data, leaving the unsaved detail fields and dirty flags alone.
  const restoreHdf = useMemo(() => isDirty && !originalHeader.order_id && !savedHdfDetails.length
    && buildOrderHdfRows(allRealDetails, [], millingReferences, true).size > 0,
  [isDirty, originalHeader.order_id, savedHdfDetails.length, allRealDetails, millingReferences]);
  const hdfDetails = useEditorHdfLinks(
    savedHdfDetails, header?.order_id, version,
    columnsReady && ((bazisCutLinkEnabled && (!!cutJobByDetailId || !columnSettings.hidden.includes('bazis_cut_sets')))
      || (restoreHdf && !!cutJobByDetailId && !columnSettings.hidden.includes('cut_job'))),
    restoreHdf,
  );
  const savedHdfRows = useMemo(
    () => buildOrderHdfRows(allRealDetails, hdfDetails, millingReferences, true),
    [allRealDetails, hdfDetails, millingReferences],
  );
  const watchedQuantity = Form.useWatch('quantity', form);
  const watchedHdfParameter = Form.useWatch('hdf_parameter_override_mm', form);
  // Only the active editor is mounted. Read preserved values as well, so Tab
  // keeps the preview, Escape restores the saved part and typing never sorts.
  const hdfRows = useMemo(() => {
    if (editingKey == null) return savedHdfRows;
    const source = allSortedDetails.find((d) => String(getRowKey(d)) === String(editingKey));
    if (!source) return savedHdfRows;
    // Quick add keeps the placeholder flag until confirmation. Preview only
    // the active, changed row without turning it into a saved position.
    if (source.is_placeholder) {
      const opened = openedRowValuesRef.current;
      if (opened && String(opened.key) === String(editingKey)
        && canLeaveOpenRowUnchecked(source, opened.values, form.getFieldsValue(true))) {
        return savedHdfRows;
      }
    }
    const draft = { ...source, is_placeholder: false, ...form.getFieldsValue([
      'milling_type_id', 'height', 'width', 'quantity', 'hdf_parameter_override_mm',
    ]) };
    const key = String(editingKey);
    const preview = buildOrderHdfRows([draft], hdfDetails, millingReferences, true).get(key);
    const rows = new Map(savedHdfRows);
    if (preview) rows.set(key, preview);
    else rows.delete(key);
    return rows;
  }, [
    savedHdfRows, form, allSortedDetails, getRowKey, hdfDetails, millingReferences, editingKey, editingField,
    watchedHeight, watchedWidth, watchedQuantity, watchedMillingTypeId, watchedHdfParameter,
  ]);
  const hdfFilter = useHdfOnly(header?.order_id, savedHdfRows.size > 0,
    (editingKey != null && !savedHdfRows.has(String(editingKey)))
    || selectedRowKeys.some((key) => !savedHdfRows.has(String(key)))
    || (saveValidation != null && allRealDetails.some((row) =>
      isValidationInvalid(row) && !savedHdfRows.has(String(getRowKey(row))))));
  const [hdfPage, setHdfPage] = useState(1);
  useEffect(() => { if (!hdfFilter.only) setHdfPage(1); }, [hdfFilter.only]);
  const currentPage = hdfFilter.only ? hdfPage : orderPage;
  const setCurrentPage = hdfFilter.only ? setHdfPage : setOrderPage;
  const realSortedDetails = useMemo(() => hdfFilter.only
    ? allRealDetails.filter((row) => savedHdfRows.has(String(getRowKey(row))))
    : allRealDetails, [hdfFilter.only, allRealDetails, savedHdfRows, getRowKey]);
  const sortedDetails = hdfFilter.only ? realSortedDetails : allSortedDetails;
  const summaryDetails = hdfFilter.only ? realSortedDetails : details;
  const placeholderDetails = useMemo(
    () => sortedDetails.filter(isOrderDetailPlaceholder),
    [sortedDetails],
  );
  // Calculate totals for summary row (updates in real-time)
  const totals = useMemo(() => {
    return {
      quantity: summaryDetails.reduce((sum, d) => sum + (d.quantity || 0), 0),
      area: calculateOrderTotalArea(summaryDetails),
    };
  }, [summaryDetails]);
  const filledDetailRowsCount = useMemo(
    () => countOrderDetailsWithRequiredEntryValues(summaryDetails),
    [summaryDetails],
  );

  const fieldApplies = (field: React.Key, rowKey: React.Key | null) =>
    field !== 'hdf_parameter_override_mm' || hdfRows.has(String(rowKey));
  const compareHdf = useCallback((a: OrderDetail, b: OrderDetail) =>
    (savedHdfRows.get(String(getRowKey(a)))?.areaM2 ?? 0) - (savedHdfRows.get(String(getRowKey(b)))?.areaM2 ?? 0),
  [getRowKey, savedHdfRows]);
  const legacyMillingDimensionsById = useMemo(() => new Map(
    (millingTypeQueryResult.data?.data ?? []).map((record: any) => [
      Number(record.milling_type_id),
      {
        minWidthMm: record.min_width_mm == null ? null : Number(record.min_width_mm),
        minHeightMm: record.min_height_mm == null ? null : Number(record.min_height_mm),
      },
    ]),
  ), [millingTypeQueryResult.data?.data]);
  const legacyMillingOptions = useMemo(
    () => (millingTypeSelectProps.options ?? []).map((option: any) => ({
      ...option,
      ...(legacyMillingDimensionsById.get(Number(option.value)) ?? {
        minWidthMm: null,
        minHeightMm: null,
      }),
    })),
    [legacyMillingDimensionsById, millingTypeSelectProps.options],
  );
  const resolvedMillingTypeSelectProps = useBackendReferences
    ? createBackendSelectProps(orderFormData.references.millingTypes, orderFormData.isLoading)
    : { ...millingTypeSelectProps, options: legacyMillingOptions };
  const { selectProps: edgeTypeSelectProps } = useSelect({
    resource: 'edge_types',
    optionLabel: 'edge_type_name',
    optionValue: 'edge_type_id',
    filters: [{ field: 'is_active', operator: 'eq', value: true }],
    sorters: [{ field: 'sort_order', order: 'asc' }, { field: 'edge_type_id', order: 'asc' }],
    pagination: { mode: 'off' },
    queryOptions: { enabled: selectsEnabled && !useBackendReferences },
  });
  const resolvedEdgeTypeSelectProps = useBackendReferences
    ? createBackendSelectProps(orderFormData.references.edgeTypes, orderFormData.isLoading)
    : edgeTypeSelectProps;
  const { selectProps: filmSelectProps, queryResult: filmQueryResult } = useSelect({
    resource: 'films',
    optionLabel: 'film_name',
    optionValue: 'film_id',
    filters: [{ field: 'is_active', operator: 'eq', value: true }],
    pagination: { mode: 'off' },
    queryOptions: { enabled: selectsEnabled && !useBackendReferences },
    defaultValue: currentFilmId ?? undefined,
  });
  const resolvedFilmSelectProps = useBackendReferences
    ? createBackendSelectProps(orderFormData.references.films, orderFormData.isLoading)
    : filmSelectProps;

  // Debug: log film select props when editing
  React.useEffect(() => {
    if (editingKey !== null && filmSelectProps.options) {
      // console.log('Film Select Props:', filmSelectProps);
      // console.log('Film Options:', filmSelectProps.options);
      // console.log('Current film_id:', form.getFieldValue('film_id'));
    }
  }, [editingKey, filmSelectProps.options]);
  const { selectProps: productionStatusSelectProps } = useSelect({
    resource: 'production_statuses',
    optionLabel: 'production_status_name',
    optionValue: 'production_status_id',
    filters: [{ field: 'is_active', operator: 'eq', value: true }],
    sorters: [{ field: 'sort_order', order: 'asc' }, { field: 'production_status_id', order: 'asc' }],
    pagination: { mode: 'off' },
    queryOptions: { enabled: selectsEnabled && !useBackendReferences },
  });
  const resolvedProductionStatusSelectProps = useBackendReferences
    ? createBackendSelectProps(orderFormData.references.productionStatuses, orderFormData.isLoading)
    : productionStatusSelectProps;
  const selectedMillingTypeDimensionWarning = useMemo(() => millingTypeDimensionWarning(
    ((resolvedMillingTypeSelectProps.options ?? []) as any[]).find(
      (option) => String(option.value) === String(watchedMillingTypeId),
    ),
    watchedWidth,
    watchedHeight,
  ), [
    resolvedMillingTypeSelectProps.options,
    watchedHeight,
    watchedMillingTypeId,
    watchedWidth,
  ]);

  const editingDetailForOptions = useMemo(
    () => allSortedDetails.find((detail) => orderDetailRowKey(detail) === editingKey),
    [editingKey, allSortedDetails],
  );
  useEffect(() => {
    if (editingKey == null) return;
    if (defaultMaterialAppliedKeyRef.current === editingKey) return;

    const record = allSortedDetails.find((detail) => orderDetailRowKey(detail) === editingKey);
    if (!record || record.detail_id != null) {
      defaultMaterialAppliedKeyRef.current = editingKey;
      return;
    }
    if (form.getFieldValue('sheet_material_type_id') != null) {
      defaultMaterialAppliedKeyRef.current = editingKey;
      return;
    }

    const materialDefault = newDetailMaterialDefault(
      allSortedDetails,
      defaultSheetMaterialTypeId,
      record.detail_number ?? Number.POSITIVE_INFINITY,
    );
    if (materialDefault == null) return;

    form.setFieldValue('sheet_material_type_id', materialDefault);
    defaultMaterialAppliedKeyRef.current = editingKey;
    // the rule filled the material of an open row after it opened: still the defaults' value, not the user's
    const applied = appliedRowDefaultsRef.current;
    if (applied && String(applied.key) === String(editingKey)) noteOpenRowRuleMaterial(applied, materialDefault);
    const opened = openedRowValuesRef.current;
    if (opened && String(opened.key) === String(editingKey)) opened.values.sheet_material_type_id = materialDefault;
  }, [defaultSheetMaterialTypeId, editingKey, form, allSortedDetails]);
  const localRecentIds = useMemo(() => {
    if (!editingDetailForOptions) {
      return { milling: [], edge: [], material: [], film: [], status: [] };
    }
    return {
      milling: recentOrderDetailReferenceIds(allSortedDetails, editingDetailForOptions, 'milling_type_id'),
      edge: recentOrderDetailReferenceIds(allSortedDetails, editingDetailForOptions, 'edge_type_id'),
      material: recentOrderDetailReferenceIds(allSortedDetails, editingDetailForOptions, 'sheet_material_type_id'),
      film: recentOrderDetailReferenceIds(allSortedDetails, editingDetailForOptions, 'film_id'),
      status: recentOrderDetailReferenceIds(allSortedDetails, editingDetailForOptions, 'production_status_id'),
    };
  }, [editingDetailForOptions, allSortedDetails]);
  const orderedMillingOptions = useMemo(() => {
    const active = promoteOrderDetailOptions((resolvedMillingTypeSelectProps.options ?? []) as any[], localRecentIds.milling);
    const value = editingDetailForOptions?.milling_type_id;
    if (value == null || active.some((option) => Number(option.value) === Number(value))) return active;
    // rc-select displays the raw value without an option. Keep the saved
    // label available for this editor without offering it as a new choice.
    const archived = archivedMillings?.data.find((row) => Number(row.milling_type_id) === Number(value));
    return [...active, { value, label: archived?.milling_type_name?.trim() || '—', disabled: true }];
  }, [archivedMillings?.data, editingDetailForOptions, localRecentIds.milling, resolvedMillingTypeSelectProps.options]);
  const orderedEdgeOptions = useMemo(
    () => promoteOrderDetailOptions((resolvedEdgeTypeSelectProps.options ?? []) as any[], localRecentIds.edge),
    [localRecentIds.edge, resolvedEdgeTypeSelectProps.options],
  );
  const catalogSheetOptions = useMemo(
    () => toSheetSelectOptions(
      filterCuttableOptions(sheetMaterials.catalogOptions)
        .filter((option) => option.isActive !== false || option.value === watchedSheetId),
      watchedSheetId,
    ),
    [sheetMaterials.catalogOptions, watchedSheetId],
  );
  const orderedSheetOptions = useMemo(
    () => promoteOrderDetailOptions(catalogSheetOptions, localRecentIds.material),
    [catalogSheetOptions, localRecentIds.material],
  );
  const orderedFilmOptions = useMemo(
    () => promoteOrderDetailOptions((resolvedFilmSelectProps.options ?? []) as any[], localRecentIds.film),
    [localRecentIds.film, resolvedFilmSelectProps.options],
  );
  const orderedProductionStatusOptions = useMemo(
    () => promoteOrderDetailOptions(
      (resolvedProductionStatusSelectProps.options ?? []) as any[],
      localRecentIds.status,
    ),
    [localRecentIds.status, resolvedProductionStatusSelectProps.options],
  );
  const referenceCellVersion = [
    orderFormData.isLoading ? 'loading' : 'ready',
    sheetMaterials.options.length,
    resolvedMillingTypeSelectProps.options?.length ?? 0,
    resolvedEdgeTypeSelectProps.options?.length ?? 0,
    resolvedFilmSelectProps.options?.length ?? 0,
    resolvedProductionStatusSelectProps.options?.length ?? 0,
    cutJobByDetailId?.size ?? 0,
    bathCutJobByDetailId?.size ?? 0,
  ].join(':');
  const previousReferenceCellVersionRef = useRef(referenceCellVersion);
  useLayoutEffect(() => {
    if (previousReferenceCellVersionRef.current === referenceCellVersion) return;
    previousReferenceCellVersionRef.current = referenceCellVersion;
    sortedDetails.forEach((detail) => cellRuntime.notifyRow(getRowKey(detail)));
  }, [cellRuntime, getRowKey, referenceCellVersion, sortedDetails]);

  // Validate against the selected sheet's actual dimensions. Read dimensions from
  // the synchronous ref so a fast click after typing cannot validate stale values.
  const validateDimensions = useCallback((sheetIdOverride?: number | null): string | null => {
    const height = fieldValuesRef.current.height ?? form.getFieldValue('height');
    const width = fieldValuesRef.current.width ?? form.getFieldValue('width');
    const sheetId = sheetIdOverride ?? form.getFieldValue('sheet_material_type_id');
    const sheetOption = typeof sheetId === 'number' && sheetId > 0
      ? sheetMaterials.byId.get(sheetId)
      : undefined;
    const result = validateSheetDimensions(
      height,
      width,
      sheetOption
        ? { name: sheetOption.label, widthMm: sheetOption.widthMm, heightMm: sheetOption.heightMm }
        : null,
    );
    const error = result.isValid ? null : result.errorMessage ?? 'Размер детали превышает размер листа';
    setDimensionValidationError(error);
    return error;
  }, [form, sheetMaterials.byId]);

  const showDimensionValidationError = useCallback((record: OrderDetail, message: string) => {
    const errorFields = [
      { name: ['height'], errors: [message] },
      { name: ['width'], errors: [message] },
    ];
    form.setFields(errorFields);
    showInlineValidationErrors(record, { errorFields });
  }, [form, showInlineValidationErrors]);

  useEffect(() => {
    if (editingKey !== null) validateDimensions();
  }, [editingKey, validateDimensions]);

  // ============================================================================
  // FIX: Обновлённая функция recalcSum с использованием useRef
  // ============================================================================
  const recalcSum = useCallback((changedField?: keyof FieldValues, newValue?: number | null) => {
    // Only auto-calculate if sum is not in manual edit mode
    if (!isSumEditable) {
      // FIX: Обновляем ref синхронно
      if (changedField && (changedField === 'area' || changedField === 'milling_cost_per_sqm')) {
        fieldValuesRef.current[changedField] = newValue ?? null;
      }

      // FIX: Читаем значения из ref
      const area = fieldValuesRef.current.area;
      const pricePerSqm = fieldValuesRef.current.milling_cost_per_sqm;

      if (area && pricePerSqm && area > 0 && pricePerSqm > 0) {
        const sum = area * pricePerSqm;
        const roundedSum = Number(sum.toFixed(2));

        // FIX: Сохраняем в ref
        fieldValuesRef.current.detail_cost = roundedSum;

        // FIX: Отложенное обновление формы
        queueMicrotask(() => {
          form.setFieldsValue({ detail_cost: roundedSum });
          cellRuntime.notifyCell(editingKey, 'detail_cost');
        });
      }
    }
  }, [cellRuntime, editingKey, form, isSumEditable]);

  // ============================================================================
  // FIX: Обновлённая функция recalcArea с использованием useRef
  // Теперь значения читаются синхронно из ref, а не из формы
  // ============================================================================
  const recalcArea = useCallback((changedField?: keyof FieldValues, newValue?: number | null) => {
    // FIX: Обновляем ref синхронно ПЕРЕД расчётом
    if (changedField && (changedField === 'height' || changedField === 'width' || changedField === 'quantity')) {
      fieldValuesRef.current[changedField] = newValue ?? null;
    }

    // FIX: Читаем значения из ref (синхронно) вместо form (асинхронно)
    const height = fieldValuesRef.current.height;
    const width = fieldValuesRef.current.width;
    const quantity = fieldValuesRef.current.quantity;

    if (height && width && quantity && height > 0 && width > 0 && quantity > 0) {
      // Calculate area using INTEGER MATH to avoid floating point errors
      // height and width are in mm (integers), so we calculate in mm² first
      // Example: 550mm * 200mm * 2 = 220000 mm²
      // Then: round((220000 / 1_000_000) * 100) / 100 = 0.22 m²
      const area = calculateOrderDetailArea(height, width, quantity);

      // FIX: Сохраняем area в ref
      fieldValuesRef.current.area = area;

      // FIX: Используем queueMicrotask для отложенного обновления формы
      // Это позволяет InputNumber завершить свой цикл обновления
      queueMicrotask(() => {
        form.setFieldsValue({ area });
        cellRuntime.notifyCell(editingKey, 'area');
      });

      // Pass calculated area to recalcSum to avoid reading stale value
      recalcSum('area', area);
    }

    // Validate dimensions against material limits
    validateDimensions();
  }, [cellRuntime, editingKey, form, validateDimensions, recalcSum]);

  const startEdit = (
    record: OrderDetail,
    scrollToRow = false,
    requestedField?: React.Key,
    initialValue?: string | number,
    markDirty = true,
  ) => {
    importHasPendingEdits.current = initialValue !== undefined;
    if (!groupingActive) {
      setCurrentPage(pageContainingOrderDetail(spreadsheetNavigationDetails, record, pageSize));
    }
    const rowKey = record.temp_id || record.detail_id || null;
    const nextEditingField = requestedField && ORDER_DETAIL_EDITABLE_CELL_KEYS.has(requestedField)
      && fieldApplies(requestedField, rowKey)
      ? requestedField
      : inlineTabFieldsRef.current.find((field) => fieldApplies(field, rowKey)) ?? 'height';
    scrollToEditingRowRef.current = scrollToRow;
    setEditingKey(rowKey);
    setEditingField(nextEditingField);
    if (rowKey !== null) {
      activeSpreadsheetCellRef.current = {
        rowKey: String(rowKey),
        columnKey: String(nextEditingField),
      };
    }
    setCurrentFilmId(record.film_id ?? null);
    setDimensionValidationError(null);
    // Each edit session starts with the sum field locked; unlocking it is an
    // explicit per-row action via the context menu. Without this reset, a row
    // unlocked earlier would leak the editable state into the next edited row.
    setIsSumEditable(false);
    setSumContextMenu(null);
    if (markDirty) setDetailEditing(true);

    // FIX: Инициализируем ref значениями из записи
    fieldValuesRef.current = {
      height: record.height ?? null,
      width: record.width ?? null,
      quantity: record.quantity ?? null,
      area: record.area ?? null,
      milling_cost_per_sqm: record.milling_cost_per_sqm ?? null,
      detail_cost: record.detail_cost ?? null,
    };

    const initialFormValues: Record<string, unknown> = {
      height: record.height ?? null,
      width: record.width ?? null,
      quantity: record.quantity ?? null,
      area: record.area,
      sheet_material_type_id:
        record.sheet_material_type_id ??
        (record.detail_id == null
          ? newDetailMaterialDefault(
              allSortedDetails,
              defaultSheetMaterialTypeId,
              record.detail_number ?? Number.POSITIVE_INFINITY,
            )
          : null),
      milling_type_id: record.milling_type_id,
      hdf_parameter_override_mm: record.hdf_parameter_override_mm ?? null,
      edge_type_id: record.edge_type_id,
      film_id: record.film_id ?? null,
      milling_cost_per_sqm: record.milling_cost_per_sqm ?? null,
      detail_cost: record.detail_cost ?? null,
      note: record.note ?? '',
      doweling: record.doweling === true,
      basis_project: record.basis_project ?? '',
      basis_product: record.basis_product ?? '',
      basis_data: record.basis_data ?? '',
      basis_designation: record.basis_designation ?? '',
      priority: record.priority,
      production_status_id: record.production_status_id ?? null,
      detail_name: record.detail_name ?? '',
    };
    // an untouched prepared row starts from the form's defaults (values, not a background sync of the grid); the
    // price carries its marker in the form, so an unfilled row stays an empty tail (orderDetailRows)
    // the grid hands over a display row (sorting/grouping fields); the store row decides whether it is untouched
    const currentDefaults = newRowDefaultsRef.current;
    const storeRecord = latestDetailsRef.current.find((detail) =>
      (detail.temp_id || detail.detail_id) === (record.temp_id || record.detail_id)) ?? record;
    appliedRowDefaultsRef.current = null;
    if (currentDefaults && isPristineOrderDetailPlaceholder(storeRecord)) {
      const rule = typeof initialFormValues.sheet_material_type_id === 'number'
        ? initialFormValues.sheet_material_type_id
        : undefined;
      const defaults = rowDefaultFormValues(currentDefaults, rule);
      Object.assign(initialFormValues, defaults);
      fieldValuesRef.current.milling_cost_per_sqm = (defaults.milling_cost_per_sqm as number | null) ?? null;
      if (rowKey !== null) appliedRowDefaultsRef.current = openRowDefaults(rowKey, rule, defaults);
    }
    if (initialValue !== undefined) {
      initialFormValues[String(nextEditingField)] = initialValue;
      if (
        nextEditingField === 'height'
        || nextEditingField === 'width'
        || nextEditingField === 'quantity'
      ) {
        fieldValuesRef.current[nextEditingField] = Number(initialValue);
      }
      if (nextEditingField === 'milling_cost_per_sqm') {
        fieldValuesRef.current.milling_cost_per_sqm = Number(initialValue);
      }
    }
    form.setFieldsValue(initialFormValues);
    // the values a never-saved grid row (placeholder, quick-add row too) opened with — see canLeaveOpenRowUnchecked
    openedRowValuesRef.current = rowKey !== null && isOrderDetailPlaceholder(storeRecord) && storeRecord.detail_id == null
      && initialValue === undefined
      ? { key: rowKey, values: { ...initialFormValues } }
      : null;

    if (
      initialValue !== undefined
      && (nextEditingField === 'height'
        || nextEditingField === 'width'
        || nextEditingField === 'quantity')
    ) {
      recalcArea(nextEditingField, Number(initialValue));
    }
    if (initialValue !== undefined && nextEditingField === 'milling_cost_per_sqm') {
      recalcSum('milling_cost_per_sqm', Number(initialValue));
    }

    // recalcSum reads fieldValuesRef, initialized above, so no deferred timer is needed.
    if (record.area && record.milling_cost_per_sqm && !record.detail_cost) {
      recalcSum();
    }
  };

  // The defaults changed while an untouched row is open: fields the user has not changed follow them.
  useEffect(() => {
    const applied = appliedRowDefaultsRef.current;
    if (!applied || !newRowDefaults || editingKey === null || String(applied.key) !== String(editingKey)) return;
    const patch = reconcileOpenRowDefaults(applied, (field) => form.getFieldValue(field), newRowDefaults);
    if ('milling_cost_per_sqm' in patch) {
      fieldValuesRef.current.milling_cost_per_sqm = (patch.milling_cost_per_sqm as number | null) ?? null;
    }
    if (Object.keys(patch).length > 0) {
      form.setFieldsValue(patch);
      if (openedRowValuesRef.current && String(openedRowValuesRef.current.key) === String(editingKey)) {
        Object.assign(openedRowValuesRef.current.values, patch);
      }
      if (patch.milling_cost_per_sqm !== undefined) recalcSum();
      for (const field of Object.keys(patch)) cellRuntime.notifyCell(editingKey, field);
      cellRuntime.notifyRowState(editingKey);
    }
  }, [newRowDefaults]); // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving the open row for another one: an untouched prepared row (nothing changed since it opened) just
  // closes and stays an empty grid row; anything typed or chosen keeps the row's checks.
  const leaveCurrentRow = async (): Promise<boolean> => {
    const opened = openedRowValuesRef.current;
    if (opened && editingKey !== null && String(opened.key) === String(editingKey)) {
      const storeRow = details.find((detail) => String(detail.temp_id || detail.detail_id) === String(editingKey));
      if (canLeaveOpenRowUnchecked(storeRow, opened.values, form.getFieldsValue(true))) {
        cancelEdit();
        return true;
      }
    }
    return saveCurrentRow();
  };

  // Save current editing row and return success status
  const saveCurrentRow = async (
    options: { allowEmptyTailRow?: boolean } = {},
  ): Promise<boolean> => {
    if (!canApplyCurrentEdit) return false;
    if (editingKey === null) return true; // Nothing to save

    // Find the record being edited
    const recordIndex = details.findIndex(d => (d.temp_id || d.detail_id) === editingKey);
    const record = recordIndex >= 0 ? details[recordIndex] : undefined;
    if (!record) return false;

    if (options.allowEmptyTailRow) {
      const currentValues = form.getFieldsValue(true);
      const currentRecord = { ...record, ...currentValues } as OrderDetail;
      const detailsWithCurrentRow = details.map((detail, index) =>
        index === recordIndex ? currentRecord : detail,
      );
      const preparedDetails = prepareOrderDetailsForSave(detailsWithCurrentRow);
      const currentKey = orderDetailIdentityKey(currentRecord, recordIndex);
      if (preparedDetails.emptyTailKeys.has(currentKey)) {
        const tempId = record.temp_id || record.detail_id!;
        updateDetail(tempId, clearOrderDetailTailRowValues(currentRecord));
        cancelEdit();
        return true;
      }
    }

    // Recompute on save; state may lag behind the latest InputNumber event.
    const currentDimensionError = validateDimensions();
    if (currentDimensionError) {
      showDimensionValidationError(record, currentDimensionError);
      return false;
    }

    try {
      const values = await validateInlineForm();
      const tempId = record.temp_id || record.detail_id!;
      updateDetail(tempId, { ...values, is_placeholder: false });
      if (Number.isSafeInteger(values.sheet_material_type_id) && values.sheet_material_type_id > 0) {
        sheetMaterials.promoteUsage(values.sheet_material_type_id);
      }
      cancelEdit();
      return true;
    } catch (error) {
      showInlineValidationErrors(record, error);
      return false;
    }
  };

  // Save on Tab past the last inline-entry field and optionally add a new row.
  const finishInlineEditOnTab = async (record: OrderDetail) => {
    return await finishOrderDetailInlineTab({
      saveCurrentRow: leaveCurrentRow,
      isLastRow: !hdfFilter.only && isLastOrderDetailRow(sortedDetails, record),
      onQuickAdd,
    });
  };

  const requestQuickAddFromLastRow = async (
    record: OrderDetail,
    columnKey: React.Key,
  ): Promise<boolean> => {
    if (hdfFilter.only || !onQuickAdd || !isLastOrderDetailRow(sortedDetails, record)) return false;
    if (arrowDownQuickAddInFlightRef.current) return true;
    arrowDownQuickAddInFlightRef.current = true;
    pendingQuickAddFocusFieldRef.current = columnKey;
    try {
      const added = await onQuickAdd();
      if (added === false) {
        pendingQuickAddFocusFieldRef.current = null;
        return false;
      }
      return true;
    } catch (error) {
      pendingQuickAddFocusFieldRef.current = null;
      throw error;
    } finally {
      arrowDownQuickAddInFlightRef.current = false;
    }
  };

  const handleArrowDownFromEditableCell = useCallback(async (
    e: React.KeyboardEvent,
    record: OrderDetail,
    field: OrderDetailEditorField,
  ) => {
    if (e.key !== 'ArrowDown') return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (isOrderDetailSelectDropdownNavigation(e)) return;
    const currentIndex = sortedDetails.findIndex(
      (detail) => orderDetailRowKey(detail) === orderDetailRowKey(record),
    );
    if (currentIndex < 0) return;

    e.preventDefault();
    e.stopPropagation();

    if (arrowDownQuickAddInFlightRef.current) return;
    arrowDownQuickAddInFlightRef.current = true;
    pendingFocusFieldRef.current = field;

    try {
      const saved = await leaveCurrentRow();
      if (!saved) {
        pendingFocusFieldRef.current = null;
        return;
      }

      const nextDetail = sortedDetails[currentIndex + 1];
      if (nextDetail) {
        startEdit(nextDetail, false, field);
        return;
      }

      if (hdfFilter.only) { pendingFocusFieldRef.current = null; return; }
      const added = await onQuickAdd?.(true);
      if (added === false) {
        pendingFocusFieldRef.current = null;
      }
    } finally {
      arrowDownQuickAddInFlightRef.current = false;
    }
  }, [onQuickAdd, sortedDetails, hdfFilter.only]);

  // Expose methods via ref for external calls (e.g., quick add)
  useImperativeHandle(ref, () => ({
    startEditRow: (detail) => {
      const requestedField = pendingQuickAddFocusFieldRef.current;
      pendingQuickAddFocusFieldRef.current = null;
      if (requestedField !== null) {
        const rowKey = orderDetailRowKey(detail);
        if (rowKey !== undefined) {
          focusSpreadsheetCoordinate({
            rowKey: String(rowKey),
            columnKey: String(requestedField),
          });
          return;
        }
      }
      startEdit(detail, true);
    },
    startInitialHeightEdit: (detail) => {
      pendingFocusFieldRef.current = 'height';
      startEdit(detail, false, 'height', undefined, false);
    },
    isEditing: () => inlineRestorePending || editingKey !== null,
    saveCurrentAndStartNew: async (newDetail: OrderDetail) => {
      const requestedField = pendingQuickAddFocusFieldRef.current;
      const saved = await leaveCurrentRow();
      pendingQuickAddFocusFieldRef.current = null;
      if (saved) {
        // Start editing the new detail after a short delay
        setTimeout(() => {
          if (requestedField !== null) {
            const rowKey = orderDetailRowKey(newDetail);
            if (rowKey !== undefined) {
              focusSpreadsheetCoordinate({
                rowKey: String(rowKey),
                columnKey: String(requestedField),
              });
              return;
            }
          }
          startEdit(newDetail, true);
        }, 50);
      }
      return saved;
    },
    leaveCurrentEdits: async () => {
      if (editingKey === null && !inlineRestorePending) return true;
      return await leaveCurrentRow();
    },
    // Apply current edits without starting new row (for form save)
    applyCurrentEdits: async () => {
      if (editingKey === null && !inlineRestorePending) return true; // Nothing to save
      return await saveCurrentRow({ allowEmptyTailRow: true });
    },
    prepareFileImport: async () => {
      if (inlineRestorePending || !canApplyCurrentEdit) return false;
      if (editingKey === null) return true;
      if (!importHasPendingEdits.current) {
        cancelEdit();
        return true;
      }
      // Do not clear an "empty tail": it may contain a user-authored note.
      return await saveCurrentRow();
    },
  }));

  const cancelEdit = () => {
    if (editingKey !== null) {
      notification.destroy(`order-detail-inline-validation:${editingKey}`);
    }
    setInlineInvalidDetailKey(null);
    setEditingKey(null);
    setEditingField(null);
    setCurrentFilmId(null);
    setDimensionValidationError(null);
    setIsSumEditable(false);
    setSumContextMenu(null);
    setDetailEditing(false);
    form.resetFields();

    // FIX: Сбрасываем ref значения
    fieldValuesRef.current = {
      height: null,
      width: null,
      quantity: null,
      area: null,
      milling_cost_per_sqm: null,
      detail_cost: null,
    };
  };

  // Check if detail cost matches auto-calculated value
  const isCostManuallyEdited = (detail: OrderDetail): boolean => {
    if (!detail.area || !detail.milling_cost_per_sqm || !detail.detail_cost) {
      return false;
    }
    const expectedCost = Number((detail.area * detail.milling_cost_per_sqm).toFixed(2));
    const actualCost = Number(detail.detail_cost);
    const diff = Math.abs(expectedCost - actualCost);
    // Allow small rounding differences (< 0.01)
    return diff >= 0.01;
  };

  const saveEdit = async (record: OrderDetail) => {
    // Recompute on save; state may lag behind the latest InputNumber event.
    const currentDimensionError = validateDimensions();
    if (currentDimensionError) {
      showDimensionValidationError(record, currentDimensionError);
      return;
    }

    try {
      const values = await validateInlineForm();
      const tempId = record.temp_id || record.detail_id!;
      updateDetail(tempId, { ...values, is_placeholder: false });
      if (Number.isSafeInteger(values.sheet_material_type_id) && values.sheet_material_type_id > 0) {
        sheetMaterials.promoteUsage(values.sheet_material_type_id);
      }
      cancelEdit();
    } catch (error) {
      showInlineValidationErrors(record, error);
    }
  };

  // ============================================================================
  // FIX: Обработчики onChange для InputNumber с использованием ref
  // ============================================================================
  const handleHeightChange = useCallback((value: number | null) => {
    recalcArea('height', value);
  }, [recalcArea]);

  const handleWidthChange = useCallback((value: number | null) => {
    recalcArea('width', value);
  }, [recalcArea]);

  const handleQuantityChange = useCallback((value: number | null) => {
    recalcArea('quantity', value);
  }, [recalcArea]);

  const handleMillingCostChange = useCallback((value: number | null) => {
    fieldValuesRef.current.milling_cost_per_sqm = value;
    recalcSum('milling_cost_per_sqm', value);
  }, [recalcSum]);

  const handleDetailCostChange = useCallback((value: number | null) => {
    fieldValuesRef.current.detail_cost = value;
  }, []);

  const handleMillingCostBlur = useCallback(() => {
    queueMicrotask(() => {
      const value = form.getFieldValue('milling_cost_per_sqm') as number | null;
      recalcSum('milling_cost_per_sqm', value);
    });
  }, [form, recalcSum]);

  const cutColumn = useOrderCutColumn({
    enabled: !!cutJobByDetailId && (!columnSettings.hidden.includes('cut_job') || (bazisCutLinkEnabled && hdfRows.size > 0)),
    hdfOnly: columnSettings.hidden.includes('cut_job'),
    active: !cutRefsPending,
    orderId: header?.order_id,
    details,
    latest: cutJobByDetailId,
  });

  const columns: ColumnsType<any> = [
    {
      title: <div style={{ textAlign: 'center', fontSize: '70%' }}>№</div>,
      dataIndex: 'detail_number',
      key: 'detail_number',
      width: ORDER_DETAIL_COLUMN_WIDTHS.detailNumber,
      fixed: 'left',
      sorter: (a: OrderDetail, b: OrderDetail) => a.detail_number - b.detail_number,
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: DATA_COLUMN_COUNT } : {},
      render: (_: any, row: any) => {
        if (row?.kind === 'separator') {
          return <span style={{ fontWeight: 600, color: '#999', fontSize: '67%' }}>{(row as any).label}</span>;
        }
        const d = asDetail(row);
        if (!d) return null;
        return <span style={{ color: '#999', fontSize: '67%' }}>{d.detail_number}</span>;
      },
    },
    {
      title: (
        <div style={{ lineHeight: '1.1', textAlign: 'center' }}>
          <span style={{ fontSize: '75%' }}>Высота</span>
          <br />
          <span style={{ fontSize: '70%', fontWeight: 'normal' }}>мм</span>
        </div>
      ),
      dataIndex: 'height',
      key: 'height',
      width: ORDER_DETAIL_COLUMN_WIDTHS.height,
      align: 'right',
      sorter: (a: OrderDetail, b: OrderDetail) => (a.height || 0) - (b.height || 0),
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        if (!isEditingField(d, 'height')) {
          const num = Number(getDisplayedField(d, 'height'));
          return formatNumber(num, num % 1 === 0 ? 0 : 2);
        }
        return (
          <Form.Item
            name="height"
            help={null}
            style={{ margin: 0, padding: '0 4px' }}
            rules={[
              { required: true, message: 'Укажите высоту детали' },
              { type: 'number', min: 0.01, message: 'Высота должна быть больше 0' },
            ]}
          >
            <CurrencyInput
              controls={false}
              keyboard={false}
              style={{ width: '100%', ...getRequiredFieldStyle(watchedHeight) }}
              min={0.01}
              precision={2}
              emptyWhenUnset
              onChange={handleHeightChange}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.preventDefault();
                void handleArrowDownFromEditableCell(e, d, 'height');
              }}
            />
          </Form.Item>
        );
      },
    },
    {
      title: (
        <div style={{ lineHeight: '1.1', textAlign: 'center' }}>
          <span style={{ fontSize: '75%' }}>Ширина</span>
          <br />
          <span style={{ fontSize: '70%', fontWeight: 'normal' }}>мм</span>
        </div>
      ),
      dataIndex: 'width',
      key: 'width',
      width: ORDER_DETAIL_COLUMN_WIDTHS.width,
      align: 'right',
      sorter: (a: OrderDetail, b: OrderDetail) => (a.width || 0) - (b.width || 0),
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        if (!isEditingField(d, 'width')) {
          const num = Number(getDisplayedField(d, 'width'));
          return formatNumber(num, num % 1 === 0 ? 0 : 2);
        }
        return (
          <Form.Item
            name="width"
            help={null}
            style={{ margin: 0, padding: '0 4px' }}
            rules={[
              { required: true, message: 'Укажите ширину детали' },
              { type: 'number', min: 0.01, message: 'Ширина должна быть больше 0' },
            ]}
          >
            <CurrencyInput
              controls={false}
              keyboard={false}
              style={{ width: '100%', ...getRequiredFieldStyle(watchedWidth) }}
              min={0.01}
              precision={2}
              emptyWhenUnset
              onChange={handleWidthChange}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.preventDefault();
                void handleArrowDownFromEditableCell(e, d, 'width');
              }}
            />
          </Form.Item>
        );
      },
    },
    {
      title: <div style={{ textAlign: 'center', fontSize: '75%' }}>Кол-во</div>,
      dataIndex: 'quantity',
      key: 'quantity',
      width: ORDER_DETAIL_COLUMN_WIDTHS.quantity,
      align: 'right',
      sorter: (a: OrderDetail, b: OrderDetail) => (a.quantity || 0) - (b.quantity || 0),
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        return isEditingField(d, 'quantity') ? (
          <Form.Item
            name="quantity"
            help={null}
            style={{ margin: 0, padding: '0 4px' }}
            rules={[
              { required: true, message: 'Укажите количество деталей' },
              { type: 'number', min: 1, message: 'Количество должно быть больше 0' },
            ]}
          >
            <CurrencyInput
              controls={false}
              keyboard={false}
              style={{ width: '100%' }}
              min={1}
              precision={0}
              onChange={handleQuantityChange}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.preventDefault();
                void handleArrowDownFromEditableCell(e, d, 'quantity');
              }}
            />
          </Form.Item>
        ) : (
          formatNumber(getDisplayedField(d, 'quantity'), 0)
        );
      },
    },
    {
      title: (
        <div style={{ lineHeight: '1.1', textAlign: 'center' }}>
          <span style={{ fontSize: '75%' }}>Площадь</span>
          <br />
          <span style={{ fontSize: '70%', fontWeight: 'normal' }}>м²</span>
        </div>
      ),
      dataIndex: 'area',
      key: 'area',
      width: ORDER_DETAIL_COLUMN_WIDTHS.area,
      align: 'right',
      sorter: (a: OrderDetail, b: OrderDetail) => (a.area || 0) - (b.area || 0),
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        return isEditingField(d, 'area') ? (
          <Form.Item name="area" style={{ margin: 0, padding: '0 4px' }}>
            <InputNumber keyboard={false} style={{ width: '100%' }} precision={2} disabled onKeyDown={(e) => { if (e.key==='Enter'){e.preventDefault();} }} />
          </Form.Item>
        ) : (
          formatNumber(getDisplayedField(d, 'area'), 2) + ' м²'
        );
      },
    },
    {
      title: <div style={{ textAlign: 'center', fontSize: '75%' }}>Фрезеровка</div>,
      dataIndex: 'milling_type_id',
      key: 'milling_type_id',
      width: ORDER_DETAIL_COLUMN_WIDTHS.millingType,
      align: 'center',
      sorter: (a: OrderDetail, b: OrderDetail) => (a.milling_type_id || 0) - (b.milling_type_id || 0),
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        return isEditingField(d, 'milling_type_id') ? (
          <Form.Item
            name="milling_type_id"
            style={{ margin: 0, padding: '0 4px' }}
            rules={[{ required: true }]}
            validateStatus={selectedMillingTypeDimensionWarning ? 'warning' : undefined}
            help={selectedMillingTypeDimensionWarning}
          >
            <Select
              {...resolvedMillingTypeSelectProps}
              options={orderedMillingOptions}
              // The active catalog is already loaded in full. Remote filtering
              // would also filter pending ХДФ rows elsewhere in this order.
              onSearch={undefined}
              placeholder="Тип фрезеровки"
              showSearch
              filterOption={(input, option) => ((option?.label as string) || '').toLowerCase().includes((input as string).toLowerCase())}
              dropdownMatchSelectWidth={280}
              virtual
              listHeight={256}
              style={{ width: '100%', textAlign: 'left', ...getRequiredFieldStyle(watchedMillingTypeId) }}
            />
          </Form.Item>
        ) : (
          <MillingTypeCell
            millingTypeId={getDisplayedField(d, 'milling_type_id')}
            namesById={millingNameById}
            loading={referencesLoading}
          />
        );
      },
    },
    {
      title: (
        <div style={{ lineHeight: '1.1', textAlign: 'center' }}>
          <HdfHeader />
        </div>
      ),
      dataIndex: 'hdf_parameter_override_mm',
      key: 'hdf_parameter_override_mm',
      width: ORDER_DETAIL_COLUMN_WIDTHS.hdfParameter,
      align: 'center',
      // activeCompare orders the real rows before the empty entry rows
      // are appended. A second Ant sort would move the empty rows up.
      sorter: true,
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        return isEditingField(d, 'hdf_parameter_override_mm') ? (
          <Form.Item name="hdf_parameter_override_mm" style={{ margin: 0, padding: '0 4px' }}>
            <InputNumber
              keyboard={false}
              min={0.01}
              precision={2}
              style={{ width: '100%' }}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); } }}
            />
          </Form.Item>
        ) : (
          <HdfCell rowKey={getRowKey(d)} editable />
        );
      },
    },
    {
      title: <div style={{ textAlign: 'center' }}><span style={{ fontSize: '75%' }}>Обкат</span></div>,
      dataIndex: 'edge_type_id',
      key: 'edge_type_id',
      width: ORDER_DETAIL_COLUMN_WIDTHS.edgeType,
      align: 'center',
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        return isEditingField(d, 'edge_type_id') ? (
          <Form.Item name="edge_type_id" style={{ margin: 0, padding: '0 4px' }} rules={[{ required: true }]}>
            <Select
              {...resolvedEdgeTypeSelectProps}
              options={orderedEdgeOptions}
              placeholder="Тип кромки"
              showSearch
              filterOption={(input, option) => ((option?.label as string) || '').toLowerCase().includes((input as string).toLowerCase())}
              dropdownMatchSelectWidth={240}
              virtual
              listHeight={256}
              style={{ width: '100%', textAlign: 'left', ...getRequiredFieldStyle(watchedEdgeTypeId) }}
            />
          </Form.Item>
        ) : (
          <EdgeTypeCell
            edgeTypeId={getDisplayedField(d, 'edge_type_id')}
            namesById={edgeNameById}
            loading={referencesLoading}
          />
        );
      },
    },
    {
      title: <div style={{ textAlign: 'center', fontSize: '75%' }}>Материал</div>,
      dataIndex: 'sheet_material_type_id',
      key: 'sheet_material_type_id',
      width: ORDER_DETAIL_COLUMN_WIDTHS.sheetMaterial,
      align: 'center' as const,
      sorter: (a: OrderDetail, b: OrderDetail) => {
        const nameA = sheetMaterials.byId.get(a.sheet_material_type_id ?? 0)?.label ?? '';
        const nameB = sheetMaterials.byId.get(b.sheet_material_type_id ?? 0)?.label ?? '';
        return nameA.localeCompare(nameB, 'ru');
      },
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        return isEditingField(d, 'sheet_material_type_id') ? (
          <Form.Item name="sheet_material_type_id" style={{ margin: 0, padding: '0 4px' }} rules={[{ required: true }]}>
            <Select
              options={orderedSheetOptions}
              loading={sheetMaterials.isLoading}
              placeholder="Материал"
              allowClear={
                !(typeof d.sheet_material_type_id === 'number' &&
                  d.sheet_material_type_id > 0)
              }
              showSearch
              optionFilterProp="label"
              dropdownMatchSelectWidth={320}
              virtual
              listHeight={256}
              onChange={(value) => queueMicrotask(() => validateDimensions(value))}
              style={{ width: '100%', textAlign: 'left' }}
            />
          </Form.Item>
        ) : (
          <span style={{ fontSize: '90%' }}>
            {getDisplayedField(d, 'sheet_material_type_id')
              ? (sheetMaterials.byId.get(getDisplayedField(d, 'sheet_material_type_id')!)?.label ?? '')
              : ''}
          </span>
        );
      },
    },
    {
      title: <div style={{ textAlign: 'center', fontSize: '75%' }}>Примечание</div>,
      dataIndex: 'note',
      key: 'note',
      width: 160,
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        return isEditingField(d, 'note') ? (
          <Form.Item name="note" style={{ margin: 0, padding: '0 4px' }}>
            <Input placeholder="Примечание" onKeyDown={(e) => { if (e.key==='Enter'){e.preventDefault();} }} />
          </Form.Item>
        ) : (
          <span style={{ fontSize: '90%' }}>{getDisplayedField(d, 'note') || ''}</span>
        );
      },
    },
    {
      title: <div style={{ textAlign: 'center', fontSize: '75%' }}>Прис.</div>,
      dataIndex: 'doweling',
      key: 'doweling',
      width: 64,
      align: 'center',
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        return isEditingField(d, 'doweling') ? (
          <Form.Item name="doweling" valuePropName="checked" style={{ margin: 0, padding: '0 4px' }}>
            <Checkbox />
          </Form.Item>
        ) : (
          getDisplayedField(d, 'doweling') ? <CheckOutlined style={{ color: '#1890ff' }} /> : null
        );
      },
    },
    {
      title: <div style={{ textAlign: 'center', fontSize: '75%' }}>Цена за кв.м.</div>,
      dataIndex: 'milling_cost_per_sqm',
      key: 'milling_cost_per_sqm',
      width: ORDER_DETAIL_COLUMN_WIDTHS.millingCostPerSqm,
      align: 'right',
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        return isEditingField(d, 'milling_cost_per_sqm') ? (
          <Form.Item
            name="milling_cost_per_sqm"
            help={null}
            style={{ margin: 0, padding: '0 4px' }}
            rules={[
              { required: true, message: 'Укажите цену за кв.м.' },
              { type: 'number', min: 0.01, message: 'Цена за кв.м. должна быть больше 0' },
            ]}
          >
            <CurrencyInput
              controls={false}
              keyboard={false}
              style={{ width: '100%' }}
              precision={2}
              min={0.01}
              emptyWhenUnset
              onChange={handleMillingCostChange}
              onBlur={handleMillingCostBlur}
              onKeyDown={(e) => { if (e.key==='Enter'){e.preventDefault();} }}
            />
          </Form.Item>
        ) : (
          <span style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
            {getDisplayedField(d, 'milling_cost_per_sqm') !== null
              && getDisplayedField(d, 'milling_cost_per_sqm') !== undefined
              ? formatNumber(getDisplayedField(d, 'milling_cost_per_sqm'), 2)
              : '—'}
          </span>
        );
      },
    },
    {
      title: <div style={{ textAlign: 'center', fontSize: '75%' }}>Сумма</div>,
      dataIndex: 'detail_cost',
      key: 'detail_cost',
      width: ORDER_DETAIL_COLUMN_WIDTHS.detailCost,
      align: 'right',
      sorter: (a: OrderDetail, b: OrderDetail) => (a.detail_cost || 0) - (b.detail_cost || 0),
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        if (isEditingField(d, 'detail_cost')) {
          return (
            <Form.Item
              name="detail_cost"
              help={null}
              style={{ margin: 0, padding: '0 4px' }}
              rules={[
                { required: true, message: 'Укажите сумму детали' },
                { type: 'number', min: 0.01, message: 'Сумма детали должна быть больше 0' },
              ]}
            >
              <CurrencyInput
                controls={false}
                keyboard={false}
                style={{ width: '100%' }}
                precision={2}
                min={0.01}
                emptyWhenUnset
                disabled={!isSumEditable}
                onChange={handleDetailCostChange}
                onContextMenu={(e) => {
                  if (!isSumEditable) {
                    e.preventDefault();
                    e.stopPropagation();
                    setSumContextMenu({ x: e.clientX, y: e.clientY });
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.preventDefault();
                  void handleArrowDownFromEditableCell(e, d, 'detail_cost');
                }}
              />
            </Form.Item>
          );
        }
        const value = getDisplayedField(d, 'detail_cost');
        const hasValue = value !== null && value !== undefined;
        const manualOverride = isCostManuallyEdited({
          ...d,
          area: getDisplayedField(d, 'area'),
          milling_cost_per_sqm: getDisplayedField(d, 'milling_cost_per_sqm'),
          detail_cost: value,
        });
        const color = !hasValue
          ? '#d32029'
          : manualOverride
          ? '#ad4e00'
          : undefined;
        const fontWeight = manualOverride || !hasValue ? 600 : undefined;
        const title = !hasValue
          ? 'Сумма не рассчитана'
          : manualOverride
          ? 'Значение отличается от авторасчета'
          : undefined;

        return (
          <span style={{ color, fontWeight }} title={title}>
            {hasValue ? formatNumber(value, 2) : '—'}
          </span>
        );
      },
    },
    {
      title: <div style={{ textAlign: 'center', fontSize: '75%' }}>Пленка</div>,
      dataIndex: 'film_id',
      key: 'film_id',
      width: 220,
      sorter: (a: OrderDetail, b: OrderDetail) => (a.film_id || 0) - (b.film_id || 0),
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        return isEditingField(d, 'film_id') ? (
          <Form.Item name="film_id" style={{ margin: 0, padding: '0 4px' }}>
            <Select
              {...resolvedFilmSelectProps}
              options={orderedFilmOptions}
              allowClear
              placeholder="Плёнка"
              showSearch
              filterOption={(input, option) => ((option?.label as string) || '').toLowerCase().includes((input as string).toLowerCase())}
              dropdownMatchSelectWidth={360}
              virtual
              listHeight={256}
              style={{ width: '100%', textAlign: 'left' }}
              dropdownRender={canQuickCreateReferences ? (menu) => (
                <>
                  {menu}
                  <Divider style={{ margin: '8px 0' }} />
                  <Button
                    type="text"
                    icon={<PlusOutlined />}
                    onClick={(e) => {
                      e.stopPropagation();
                      setFilmQuickCreateOpen(true);
                    }}
                    style={{ width: '100%', textAlign: 'left', color: '#1890ff' }}
                  >
                    Создать плёнку
                  </Button>
                </>
              ) : undefined}
            />
          </Form.Item>
        ) : (
          <span style={{ fontSize: '11px' }}>
            {getDisplayedField(d, 'film_id') ? <>
              <FilmCell filmId={getDisplayedField(d, 'film_id')!} namesById={filmNameById} loading={referencesLoading} />
              {inventoryViewAllowed && editingKey === null && (() => {
                // Метка — только по полученному ответу: при загрузке, ошибке и у несохранённого заказа её нет.
                const badge = filmStockBadgeFor(filmStockQuery.isSuccess, stockByFilmId, getDisplayedField(d, 'film_id'));
                return badge ? <Tag color={badge.kind === 'none' ? 'red' : 'blue'} style={{ marginInlineStart: 4 }}>{badge.label}</Tag> : null;
              })()}
            </> : '—'}
          </span>
        );
      },
    },
    ...(cutJobByDetailId
      ? [
          {
            title: <div style={{ textAlign: 'center', fontSize: '75%' }}><OrderCutColumnHeader /></div>,
            key: 'cut_job',
            width: ORDER_DETAIL_TABLE_CUT_JOB_COLUMN_WIDTH,
            onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
            render: (_: any, row: any) => {
              const d = asDetail(row);
              if (!d?.detail_id) return null;
              const cell = (draftQuantity?: number) => (
                <OrderCutCell detailId={d.detail_id} nameFontSize={ORDER_DETAIL_TABLE_CUT_JOB_NAME_FONT_SIZE} draftQuantity={draftQuantity} />
              );
              if (!isEditing(d)) return cell();
              return (
                <Form.Item noStyle shouldUpdate={(previous, current) => previous.quantity !== current.quantity}>
                  {() => cell(form.getFieldValue('quantity'))}
                </Form.Item>
              );
            },
          },
        ]
      : []),
    ...(bathCutJobByDetailId
      ? [
          {
            title: <div style={{ textAlign: 'center', fontSize: '75%' }}>Расчет ванны</div>,
            key: 'bath_cut_job',
            width: ORDER_DETAIL_TABLE_CUT_JOB_COLUMN_WIDTH,
            onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
            render: (_: any, row: any) => {
              const d = asDetail(row);
              if (!d?.detail_id) return null;
              const ref = bathCutJobByDetailId.get(d.detail_id);
              if (!ref) return '—';
              return <Link to={cutJobDeepLink(ref)} title={ref.name} style={{ display: 'inline-block', maxWidth: '100%' }}><CutJobVersionLines job={ref} nameFontSize={ORDER_DETAIL_TABLE_CUT_JOB_NAME_FONT_SIZE} /></Link>;
            },
          },
        ]
      : []),
    ...(featureFlags.bazisCut
      ? [{
          title: <div style={{ textAlign: 'center', fontSize: '75%' }}>Базис-раскрой</div>,
          key: 'bazis_cut_sets',
          width: 150,
          onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
          render: (_: unknown, row: any) => {
            const detail = asDetail(row);
            const cutSets = detail?.bazis_cut_sets ?? [];
            if (cutSets.length === 0) return '—';
            return <Space wrap size={4}>{cutSets.map((cutSet) => bazisCutLinkEnabled
              ? <Link key={cutSet.bazisCutSetId} to={`/bazis-cut/${cutSet.bazisCutSetId}`}
                title={cutSet.name} style={{ fontVariantNumeric: 'tabular-nums' }}>{`БР-${cutSet.bazisCutSetId}`}</Link>
              : <span key={cutSet.bazisCutSetId} title={cutSet.name}
                style={{ fontVariantNumeric: 'tabular-nums' }}>{`БР-${cutSet.bazisCutSetId}`}</span>)}</Space>;
          },
        }]
      : []),
    {
      title: <div style={{ textAlign: 'center', fontSize: '75%' }}>Пр-т</div>,
      dataIndex: 'priority',
      key: 'priority',
      width: 72,
      align: 'center',
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        return isEditingField(d, 'priority') ? (
          <Form.Item name="priority" style={{ margin: 0, padding: '0 4px' }} rules={[{ required: true }]}>
            <CurrencyInput
              controls={false}
              keyboard={false}
              style={{ width: '100%' }}
              precision={0}
              min={1}
              max={999}
              tabIndex={-1}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.preventDefault();
                void handleArrowDownFromEditableCell(e, d, 'priority');
              }}
            />
          </Form.Item>
        ) : (
          <span style={{ fontSize: 11, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
            {formatNumber(getDisplayedField(d, 'priority'), 0)}
          </span>
        );
      },
    },
    {
      title: <div style={{ textAlign: 'center', fontSize: '75%' }}>Статус</div>,
      dataIndex: 'production_status_id',
      key: 'production_status_id',
      width: 60,
      align: 'center',
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        return isEditingField(d, 'production_status_id') ? (
          <Form.Item name="production_status_id" style={{ margin: 0, padding: '0 4px' }}>
            <Select
              {...resolvedProductionStatusSelectProps}
              options={orderedProductionStatusOptions}
              allowClear
              placeholder="Статус"
              showSearch
              filterOption={(input, option) => ((option?.label as string) || '').toLowerCase().includes((input as string).toLowerCase())}
              dropdownMatchSelectWidth={280}
              virtual
              listHeight={256}
              style={{ width: '100%', textAlign: 'left' }}
            />
          </Form.Item>
        ) : (
          getDisplayedField(d, 'production_status_id') ? (
            <ProductionStatusCell
              statusId={getDisplayedField(d, 'production_status_id')!}
              round={(d as { production_round?: number }).production_round}
              namesById={productionStatusNameById}
              loading={referencesLoading}
            />
          ) : <span style={ORDER_DETAIL_TABLE_STATUS_EMPTY_BADGE_STYLE}>Не назначен</span>
        );
      },
    },
    {
      title: <div style={{ textAlign: 'center', fontSize: '75%' }}>Базис проект</div>,
      dataIndex: 'basis_project',
      key: 'basis_project',
      width: 140,
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        const project = resolveOrderBasisProject({ ...d, basis_project: getDisplayedField(d, 'basis_project'), bazis_project_id: getDisplayedField(d, 'bazis_project_id') });
        return isEditingField(d, 'basis_project') ? (
          <Form.Item name="basis_project" style={{ margin: 0, padding: '0 4px' }}>
            <Input placeholder="Базис проект" onKeyDown={(e) => { if (e.key==='Enter'){e.preventDefault();} }} />
          </Form.Item>
        ) : (
          <BasisProjectLink
            value={project.name}
            bazisProjectId={project.projectId}
            enabled={bazisProjectLinkEnabled}
            style={{ fontSize: '90%' }}
          />
        );
      },
    },
    {
      title: <div style={{ textAlign: 'center', fontSize: '75%' }}>Базис обозн. изделия</div>,
      dataIndex: 'basis_product',
      key: 'basis_product',
      width: 160,
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        return isEditingField(d, 'basis_product') ? (
          <Form.Item name="basis_product" style={{ margin: 0, padding: '0 4px' }}>
            <Input placeholder="Обозн. изделия" onKeyDown={(e) => { if (e.key==='Enter'){e.preventDefault();} }} />
          </Form.Item>
        ) : (
          <span style={{ fontSize: '90%' }}>{getDisplayedField(d, 'basis_product') || ''}</span>
        );
      },
    },
    {
      title: <div style={{ textAlign: 'center', fontSize: '75%' }}>Базис данные</div>,
      dataIndex: 'basis_data',
      key: 'basis_data',
      width: 180,
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        return isEditingField(d, 'basis_data') ? (
          <Form.Item name="basis_data" style={{ margin: 0, padding: '0 4px' }}>
            <Input placeholder="Номер/Обозначение/Наименование" onKeyDown={(e) => { if (e.key==='Enter'){e.preventDefault();} }} />
          </Form.Item>
        ) : (
          <span style={{ fontSize: '90%' }}>{getDisplayedField(d, 'basis_data') || ''}</span>
        );
      },
    },
    {
      title: <div style={{ textAlign: 'center', fontSize: '75%' }}>Базис обозн. детали</div>,
      dataIndex: 'basis_designation',
      key: 'basis_designation',
      width: 140,
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        return isEditingField(d, 'basis_designation') ? (
          <Form.Item name="basis_designation" style={{ margin: 0, padding: '0 4px' }}>
            <Input placeholder="Обозн." onKeyDown={(e) => { if (e.key==='Enter'){e.preventDefault();} }} />
          </Form.Item>
        ) : (
          <span style={{ fontSize: '90%' }}>{getDisplayedField(d, 'basis_designation') || ''}</span>
        );
      },
    },
    {
      title: (
        <div style={{ whiteSpace: 'normal', lineHeight: '1.2', textAlign: 'center' }}>
          Название<br />детали
        </div>
      ),
      dataIndex: 'detail_name',
      key: 'detail_name',
      width: 160,
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        return isEditingField(d, 'detail_name') ? (
          <Form.Item name="detail_name" style={{ margin: 0, padding: '0 4px' }} rules={[nameRule("detail_name")]}>
            <Input
              placeholder="Название детали"
              tabIndex={-1}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.preventDefault();
                void handleArrowDownFromEditableCell(e, d, 'detail_name');
              }}
            />
          </Form.Item>
        ) : (
          getDisplayedField(d, 'detail_name') || '—'
        );
      },
    },
    {
      title: <div style={{ textAlign: 'center' }}><span style={{ fontSize: '75%' }}>Действия</span></div>,
      key: 'actions',
      width: 56,
      fixed: 'right',
      onCell: (row: any) => row?.kind === 'separator' ? { colSpan: 0 } : {},
      render: (_: any, row: any) => {
        const d = asDetail(row);
        if (!d) return null;
        return (
          <Space size={2}>
            {isEditing(d) ? (
              <>
                {dimensionValidationError && (
                  <ExclamationCircleOutlined style={{ fontSize: '14px', color: '#ff4d4f', marginRight: '4px' }} />
                )}
                <Button
                  type="text"
                  size="small"
                  icon={<CheckOutlined style={{ fontSize: '16px', color: '#52c41a' }} />}
                  onClick={() => saveEdit(d)}
                  style={{ padding: '0 4px' }}
                />
              </>
            ) : (
              <Button
                type="text"
                size="small"
                icon={<EditOutlined style={{ fontSize: '12px' }} />}
                onClick={() => startEdit(d)}
                style={{ padding: '0 4px' }}
              />
            )}
          </Space>
        );
      },
    },
  ];

  // An untouched prepared row shows only its number and actions until it is opened: no «0», «0,00 м²», «модерн»
  // filling twenty empty lines.
  const blankPlaceholderColumns = columns.map((column) => {
    const key = String(column.key ?? '');
    const render = column.render;
    if (BLANK_PLACEHOLDER_KEPT_COLUMNS.has(key) || typeof render !== 'function') return column;
    return {
      ...column,
      render: (value: unknown, row: any, index: number) => {
        const d = asDetail(row);
        if (d && isOrderDetailPlaceholder(d) && !isEditing(d)) return null;
        return render(value, row, index);
      },
    };
  });
  const visibleColumns = useMemo(
    () => applyOrderDetailColumnSettings(blankPlaceholderColumns, columnSettings)
      .filter((column) => hdfRows.size > 0 || column.key !== 'hdf_parameter_override_mm'),
    [blankPlaceholderColumns, columnSettings, hdfRows],
  );
  const visibleTabFields = orderDetailInlineTabFields(
    visibleColumns.map((column) => String(column.key ?? getTableColumnDataIndex(column) ?? '')),
    { detailCostEditable: isSumEditable },
  );
  inlineTabFieldsRef.current = visibleTabFields;
  const inlineTabFields = visibleTabFields.filter((field) => fieldApplies(field, editingKey));
  const spreadsheetColumnKeys = orderDetailSpreadsheetColumnKeys(
    visibleColumns.map((column) => String(column.key ?? getTableColumnDataIndex(column) ?? '')),
  );
  const isSpreadsheetCellEditable = (columnKey: React.Key) =>
    ORDER_DETAIL_EDITABLE_CELL_KEYS.has(columnKey)
    && (columnKey !== 'detail_cost' || isSumEditable);
  const getVisibleSpreadsheetRowKeys = (): string[] => {
    const seen = new Set<string>();
    return Array.from(
      tableContainerRef.current?.querySelectorAll<HTMLTableRowElement>(
        '.ant-table-tbody > tr[data-row-key]',
      ) ?? [],
    ).flatMap((row) => {
      const rowKey = row.dataset.rowKey;
      if (
        !rowKey
        || seen.has(rowKey)
        || !row.querySelector('[data-order-detail-spreadsheet-cell="true"]')
      ) return [];
      seen.add(rowKey);
      return [rowKey];
    });
  };
  const getSpreadsheetNavigationRowKeys = () => groupingActive
    ? getVisibleSpreadsheetRowKeys()
    : spreadsheetNavigationDetails.map((detail) => String(getRowKey(detail)));
  const isLastSpreadsheetRow = (detail: OrderDetail) => groupingActive
    ? getSpreadsheetNavigationRowKeys().at(-1) === String(getRowKey(detail))
    : isLastOrderDetailRow(spreadsheetNavigationDetails, detail);
  const focusSpreadsheetCoordinate = (cell: OrderDetailSpreadsheetCell) => {
    if (!groupingActive) {
      const targetIndex = getSpreadsheetNavigationRowKeys().indexOf(cell.rowKey);
      if (targetIndex >= 0) {
        const targetPage = Math.floor(targetIndex / Math.max(1, pageSize)) + 1;
        if (targetPage !== currentPage) setCurrentPage(targetPage);
      }
    }
    focusSpreadsheetCell(cell);
  };
  const beginSpreadsheetCellEdit = async (
    record: OrderDetail,
    columnKey: React.Key,
    initialValue?: string | number,
  ) => {
    if (!isSpreadsheetCellEditable(columnKey) || !fieldApplies(columnKey, getRowKey(record))) return false;
    const rowKey = String(getRowKey(record));
    activeSpreadsheetCellRef.current = { rowKey, columnKey: String(columnKey) };

    if (editingKey !== null && String(editingKey) !== rowKey) {
      const saved = await leaveCurrentRow();
      if (!saved) return false;
    }

    if (editingKey !== null && String(editingKey) === rowKey) {
      setEditingField(columnKey);
      if (initialValue !== undefined) {
        importHasPendingEdits.current = true;
        form.setFieldValue(String(columnKey), initialValue);
        cellRuntime.notifyCell(editingKey, columnKey);
      }
      return true;
    }

    startEdit(record, false, columnKey, initialValue);
    return true;
  };
  const moveSpreadsheetFocus = (
    record: OrderDetail,
    columnKey: string,
    direction: OrderDetailSpreadsheetDirection,
  ) => {
    const nextCell = moveOrderDetailSpreadsheetCell(
      getSpreadsheetNavigationRowKeys(),
      spreadsheetColumnKeys,
      { rowKey: String(getRowKey(record)), columnKey },
      direction,
    );
    if (nextCell) focusSpreadsheetCoordinate(nextCell);
    return nextCell;
  };
  const handleSpreadsheetCellKeyDown = (
    event: React.KeyboardEvent<HTMLElement>,
    record: OrderDetail,
    columnKey: string,
  ) => {
    if ((editingKey !== null && editingField !== null) || event.defaultPrevented) return;
    if (event.target !== event.currentTarget) return;

    // Ctrl+D / ⌘D дублирует строку под выбранной ячейкой (по коду клавиши — работает и в русской раскладке)
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.code === 'KeyD') {
      if (!onCopyRow || record.is_placeholder === true) return;
      event.preventDefault();
      onCopyRow(record);
      return;
    }

    const directionByKey: Partial<Record<string, OrderDetailSpreadsheetDirection>> = {
      ArrowUp: 'up',
      ArrowDown: 'down',
      ArrowLeft: 'left',
      ArrowRight: 'right',
    };
    const direction = directionByKey[event.key];
    if (direction) {
      event.preventDefault();
      if (direction === 'down' && isLastSpreadsheetRow(record)) {
        void requestQuickAddFromLastRow(record, columnKey);
        return;
      }
      moveSpreadsheetFocus(record, columnKey, direction);
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      moveSpreadsheetFocus(record, columnKey, event.shiftKey ? 'previous' : 'next');
      return;
    }
    if (event.key === 'Enter' || event.key === 'F2') {
      if (!isSpreadsheetCellEditable(columnKey)) return;
      event.preventDefault();
      void beginSpreadsheetCellEdit(record, columnKey);
      return;
    }
    if (
      event.altKey
      || event.ctrlKey
      || event.metaKey
      || event.key.length !== 1
      || !isSpreadsheetCellEditable(columnKey)
    ) return;
    const initialValue = orderDetailSpreadsheetTypedValue(columnKey, event.key);
    if (initialValue === null) return;
    event.preventDefault();
    void beginSpreadsheetCellEdit(record, columnKey, initialValue);
  };
  const handleInlineEditorKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      event.altKey
      || event.ctrlKey
      || event.metaKey
      || editingKey === null
      || editingField === null
    ) {
      return;
    }

    const target = event.target;
    if (!(target instanceof HTMLElement) || target.closest('.order-hdf-toggle, .order-hdf-menu, .order-hdf-only, .ant-dropdown')) return;
    const editingRow = target.closest<HTMLTableRowElement>('tr[data-row-key]');
    if (!editingRow || editingRow.dataset.rowKey !== String(editingKey)) return;

    const currentField = String(editingField);
    const currentCell = { rowKey: String(editingKey), columnKey: currentField };
    if (
      isOrderDetailSelectVerticalNavigationKey(event.key)
      && isOrderDetailSelectDropdownNavigation(event)
    ) return;
    const selectIsOpen = !!target.closest('.ant-select-open')
      || target.getAttribute('aria-expanded') === 'true';
    if (event.key === 'Escape') {
      if (selectIsOpen) return;
      event.preventDefault();
      event.stopPropagation();
      cancelEdit();
      focusSpreadsheetCell(currentCell);
      return;
    }
    const editorDirectionByKey: Partial<Record<string, OrderDetailSpreadsheetDirection>> = {
      ArrowUp: 'up',
      ArrowDown: 'down',
      ArrowLeft: 'left',
      ArrowRight: 'right',
    };
    const editorDirection = editorDirectionByKey[event.key];
    if (editorDirection) {
      event.preventDefault();
      event.stopPropagation();
      if (editorDirection === 'down') {
        const currentRecord = details.find((detail) =>
          (detail.temp_id || detail.detail_id) === editingKey,
        );
        if (currentRecord && isLastSpreadsheetRow(currentRecord)) {
          void requestQuickAddFromLastRow(currentRecord, currentField);
          return;
        }
      }
      const nextCell = moveOrderDetailSpreadsheetCell(
        getSpreadsheetNavigationRowKeys(),
        spreadsheetColumnKeys,
        currentCell,
        editorDirection,
      ) ?? currentCell;
      void leaveCurrentRow().then((saved) => {
        if (saved) focusSpreadsheetCoordinate(nextCell);
      });
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      if (selectIsOpen) return;
      event.preventDefault();
      event.stopPropagation();
      const nextCell = moveOrderDetailSpreadsheetCell(
        getSpreadsheetNavigationRowKeys(),
        spreadsheetColumnKeys,
        currentCell,
        'down',
      ) ?? currentCell;
      void leaveCurrentRow().then((saved) => {
        if (saved) focusSpreadsheetCoordinate(nextCell);
      });
      return;
    }
    if (event.key !== 'Tab') return;
    const nextField = nextOrderDetailInlineTabField(
      inlineTabFields,
      currentField,
      event.shiftKey,
    );
    if (nextField) {
      event.preventDefault();
      activeSpreadsheetCellRef.current = {
        rowKey: String(editingKey),
        columnKey: nextField,
      };
      setEditingField(nextField);
      return;
    }

    const record = details.find((detail) =>
      (detail.temp_id || detail.detail_id) === editingKey,
    );
    if (!record) return;
    const navigationRows = getSpreadsheetNavigationRowKeys();
    const currentRowIndex = navigationRows.indexOf(String(editingKey));
    if (event.shiftKey) {
      const previousRowKey = navigationRows[currentRowIndex - 1];
      const previousField = inlineTabFields[inlineTabFields.length - 1];
      if (!previousRowKey || !previousField) return;
      event.preventDefault();
      void leaveCurrentRow().then((saved) => {
        if (saved) {
          focusSpreadsheetCoordinate({
            rowKey: previousRowKey,
            columnKey: previousField,
          });
        }
      });
      return;
    }
    if (inlineTabFields[inlineTabFields.length - 1] !== currentField) return;

    const nextRowKey = navigationRows[currentRowIndex + 1];
    const nextFieldInRow = inlineTabFields[0];
    event.preventDefault();
    void finishInlineEditOnTab(record).then((saved) => {
      if (saved && nextRowKey && nextFieldInRow) {
        focusSpreadsheetCoordinate({ rowKey: nextRowKey, columnKey: nextFieldInRow });
      }
    });
  };
  const tableScrollWidth = visibleColumns.reduce(
    (total, column) => total + (typeof column.width === 'number' ? column.width : 0),
    onSelectChange ? 24 : 0,
  );

  const renderGroupedSummaryValue = (row: any, key: string): React.ReactNode => {
    const numericStyle: React.CSSProperties = { fontVariantNumeric: 'tabular-nums' };
    if (key === 'detail_number') {
      return (
        <FitSummaryText align="center" style={{ ...numericStyle, color: '#666' }}>
          {row.totals.count}
        </FitSummaryText>
      );
    }
    if (key === 'quantity') {
      return (
        <FitSummaryText align="right" style={{ ...numericStyle, color: '#1890ff' }}>
          {formatNumber(row.totals.quantity, 0)}
        </FitSummaryText>
      );
    }
    if (key === 'area') {
      return (
        <FitSummaryText align="right" style={{ ...numericStyle, color: '#1890ff' }}>
          {`${formatNumber(row.totals.area, 2)} м\u00B2`}
        </FitSummaryText>
      );
    }
    if (key === 'detail_cost') {
      return (
        <FitSummaryText align="right" style={{ ...numericStyle, color: '#52c41a' }}>
          {formatNumber(row.totals.detailCost, 2)}
        </FitSummaryText>
      );
    }
    return null;
  };

  // Number of visible data columns (excl. AntD-injected selection column).
  // Used to set colSpan on separator rows so they span the full width.
  const DATA_COLUMN_COUNT = visibleColumns.length;

  // Plain conditional — no memo — so render closures (isEditing, lookup maps,
  // Form watches) are always fresh. A stale memo on [groupingActive] would
  // freeze the closures captured at activation, breaking inline editing.
  const controlledColumns = visibleColumns.map((col: any) => ({
    ...col,
    sortOrder: col.key === activeSorter.key ? activeSorter.order : null,
  }));

  const activeSheetMaterialNames = activeSorter.key === 'sheet_material_type_id'
    ? sheetMaterials.byId
    : null;
  const standardCompare = useMemo<((left: OrderDetail, right: OrderDetail) => number) | undefined>(
    () => {
      switch (activeSorter.key) {
        case 'detail_number':
          return (left, right) => left.detail_number - right.detail_number;
        case 'height':
          return (left, right) => (left.height || 0) - (right.height || 0);
        case 'width':
          return (left, right) => (left.width || 0) - (right.width || 0);
        case 'quantity':
          return (left, right) => (left.quantity || 0) - (right.quantity || 0);
        case 'area':
          return (left, right) => (left.area || 0) - (right.area || 0);
        case 'milling_type_id':
          return (left, right) => (left.milling_type_id || 0) - (right.milling_type_id || 0);
        case 'sheet_material_type_id':
          return (left, right) => {
            const leftName = activeSheetMaterialNames?.get(left.sheet_material_type_id ?? 0)?.label ?? '';
            const rightName = activeSheetMaterialNames?.get(right.sheet_material_type_id ?? 0)?.label ?? '';
            return leftName.localeCompare(rightName, 'ru');
          };
        case 'detail_cost':
          return (left, right) => (left.detail_cost || 0) - (right.detail_cost || 0);
        case 'film_id':
          return (left, right) => (left.film_id || 0) - (right.film_id || 0);
        default:
          return undefined;
      }
    },
    [activeSheetMaterialNames, activeSorter.key],
  );
  const activeCompare = activeSorter.key === 'hdf_parameter_override_mm' ? compareHdf : standardCompare;
  const paginatedDetails = useMemo(
    () => sortOrderDetailsForPagination(realSortedDetails, activeCompare, activeSorter.order),
    [activeCompare, activeSorter.order, realSortedDetails],
  );
  const spreadsheetNavigationDetails = useMemo(
    () => orderDetailSpreadsheetNavigationRows(paginatedDetails, placeholderDetails),
    [paginatedDetails, placeholderDetails],
  );

  const summaryAwareColumns = controlledColumns.map((column: any) => {
    const originalRender = column.render;
    const originalOnCell = column.onCell;
    const key = String(column.key ?? '');
    return {
      ...column,
      onCell: (row: any, index: number) => {
        const cellProps = originalOnCell?.(row, index) ?? {};
        const detail = asDetail(row);
        if (!detail || key === 'actions') return cellProps;
        const rowKey = String(getRowKey(detail));
        const editable = isSpreadsheetCellEditable(column.key) && fieldApplies(column.key, rowKey);
        return {
          ...cellProps,
          tabIndex: 0,
          role: 'gridcell',
          className: [cellProps.className, 'order-detail-spreadsheet-cell']
            .filter(Boolean)
            .join(' '),
          'data-order-detail-spreadsheet-cell': 'true',
          'aria-readonly': editable ? undefined : true,
          'aria-keyshortcuts': editable ? 'Enter F2 Control+V Meta+V' : 'Control+C Meta+C',
          onFocus: (event: React.FocusEvent<HTMLElement>) => {
            cellProps.onFocus?.(event);
            activeSpreadsheetCellRef.current = { rowKey, columnKey: key };
          },
          onClick: (event: React.MouseEvent<HTMLElement>) => {
            cellProps.onClick?.(event);
            if (event.defaultPrevented) return;
            activeSpreadsheetCellRef.current = { rowKey, columnKey: key };
            const target = event.target as HTMLElement;
            const clickedInteractiveChild = target !== event.currentTarget && !!target.closest(
              'a, button, input, textarea, [role="combobox"], .ant-select, .ant-input-number',
            );
            if (!clickedInteractiveChild) event.currentTarget.focus({ preventScroll: true });

            if (editingKey === null) return;
            if (String(editingKey) === rowKey) {
              if (!clickedInteractiveChild) setEditingField(null);
              return;
            }
            void leaveCurrentRow().then((saved) => {
              if (saved) focusSpreadsheetCell({ rowKey, columnKey: key });
            });
          },
          onDoubleClick: (event: React.MouseEvent<HTMLElement>) => {
            cellProps.onDoubleClick?.(event);
            if (event.defaultPrevented) return;
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.focus({ preventScroll: true });
            if (editable) void beginSpreadsheetCellEdit(detail, column.key);
          },
          onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
            cellProps.onKeyDown?.(event);
            handleSpreadsheetCellKeyDown(event, detail, key);
          },
          onCopy: (event: React.ClipboardEvent<HTMLElement>) => {
            cellProps.onCopy?.(event);
            if (event.defaultPrevented || event.target !== event.currentTarget) return;
            // Status markers (e.g. +3) are not part of the HDF dimensions.
            const value = key === 'hdf_parameter_override_mm'
              ? event.currentTarget.querySelector('.order-detail-hdf-cell') ?? event.currentTarget
              : event.currentTarget;
            event.clipboardData.setData('text/plain', value.textContent?.trim() ?? '');
            event.preventDefault();
          },
          onPaste: (event: React.ClipboardEvent<HTMLElement>) => {
            cellProps.onPaste?.(event);
            if (
              event.defaultPrevented
              || event.target !== event.currentTarget
              || editingKey !== null
              || !editable
            ) return;
            const pastedValue = orderDetailSpreadsheetPastedValue(
              key,
              event.clipboardData.getData('text/plain'),
            );
            if (pastedValue === null) return;
            event.preventDefault();
            void beginSpreadsheetCellEdit(detail, column.key, pastedValue);
          },
        };
      },
      render: (value: any, row: any, index: number) =>
        row?.kind === 'summary'
          ? renderGroupedSummaryValue(row, key)
          : originalRender
            ? originalRender(value, row, index)
            : value,
    };
  });

  const baseRenderedColumns = groupingActive
    ? summaryAwareColumns.map((col: any) => {
        const { sorter, defaultSortOrder, sortOrder, ...rest } = col;
        return rest;
      })
    : summaryAwareColumns;
  const renderedColumns = baseRenderedColumns.map((column: any) => {
    const columnKey = String(column.key ?? column.dataIndex ?? '');
    if (!columnKey) return column;
    return {
      ...column,
      title: (
        <div className="order-detail-spreadsheet-header">
          {column.title}
        </div>
      ),
    };
  });
  const stableRenderedColumns = useStableOrderDetailColumns(renderedColumns, cellRuntime);

  const focusEditorField = useCallback((
    row: HTMLElement,
    field: OrderDetailEditorField | null,
  ) => {
    const fieldContainer = field
      ? row.querySelector<HTMLElement>(`.order-detail-editor-field-${field}`)
      : null;
    const focusScope = fieldContainer ?? row;
    const target = focusScope.querySelector<HTMLElement>(
      'input:not([disabled]), textarea:not([disabled]), .ant-select-selector, [role="combobox"], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );

    target?.focus();

    if (
      target instanceof HTMLInputElement &&
      ['text', 'number', 'search'].includes(target.type)
    ) {
      target.select();
    } else if (target instanceof HTMLTextAreaElement) {
      target.select();
    }
  }, []);

  useEffect(() => {
    if (groupingActive) return;
    const lastPage = Math.max(1, Math.ceil(spreadsheetNavigationDetails.length / pageSize));
    setCurrentPage((page) => Math.min(page, lastPage));
  }, [groupingActive, pageSize, spreadsheetNavigationDetails.length]);

  useEffect(() => {
    if (editingKey == null || groupingActive) return;
    // Quick add appends a placeholder after the sorted positions. Its page
    // becomes known once the new row is present in the table's data source.
    const editingDetail = spreadsheetNavigationDetails.find(
      (detail) => (detail.temp_id ?? detail.detail_id) === editingKey,
    );
    if (!editingDetail) return;
    setCurrentPage(pageContainingOrderDetail(spreadsheetNavigationDetails, editingDetail, pageSize));
  }, [
    activeSorter.key,
    activeSorter.order,
    editingKey,
    groupingActive,
    pageSize,
    spreadsheetNavigationDetails,
  ]);

  useEffect(() => {
    if (!saveValidation) {
      shownValidationRef.current = null;
      return;
    }
    if (shownValidationRef.current === saveValidation) return;
    shownValidationRef.current = saveValidation;
    const firstInvalidDetail = paginatedDetails.find(isValidationInvalid);
    if (!firstInvalidDetail) return;
    if (!groupingActive) {
      setCurrentPage(pageContainingOrderDetail(paginatedDetails, firstInvalidDetail, pageSize));
    }
    const firstInvalidRowKey = firstInvalidDetail.temp_id
      ?? firstInvalidDetail.detail_id
      ?? firstInvalidDetail.detail_number;
    setValidationScrollTargetKey(firstInvalidRowKey);
  }, [groupingActive, isValidationInvalid, pageSize, paginatedDetails, saveValidation]);

  useEffect(() => {
    if (validationScrollTargetKey === null) return;
    const frame = requestAnimationFrame(() => {
      const row = tableContainerRef.current?.querySelector<HTMLElement>(
        `[data-row-key="${String(validationScrollTargetKey)}"]`,
      );
      row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (row) setValidationScrollTargetKey(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [currentPage, groupingActive, validationScrollTargetKey]);

  useEffect(() => {
    if (editingKey == null) return;
    let focusFrame = 0;
    const frame = requestAnimationFrame(() => {
      const row = tableContainerRef.current?.querySelector<HTMLElement>(
        `[data-row-key="${String(editingKey)}"]`,
      );
      if (scrollToEditingRowRef.current) {
        row?.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'nearest' });
        scrollToEditingRowRef.current = false;
      }
      focusFrame = requestAnimationFrame(() => {
        focusOrderDetailInlineEditorAtEnd(
          findOrderDetailInlineEditor(row ?? null, String(editingField)),
        );
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(focusFrame);
    };
  }, [currentPage, editingField, editingKey, groupingActive]);

  const onSelectChangeRef = useRef(onSelectChange);
  onSelectChangeRef.current = onSelectChange;
  const rowSelection = useMemo(() => onSelectChangeRef.current
    ? {
        selectedRowKeys,
        onChange: (keys: React.Key[]) =>
          onSelectChangeRef.current?.(
            keys.filter((k) => typeof k !== 'string' || !k.startsWith('__')),
          ),
        columnWidth: 24,
        getCheckboxProps: (row: any) =>
          row?.kind === 'separator' || row?.kind === 'summary' || isOrderDetailPlaceholder(asDetail(row)!)
            ? { disabled: true, style: { display: 'none' } }
            : {},
        renderCell: (_c: boolean, row: any, _i: number, node: React.ReactNode) => {
          if (row?.kind === 'summary') return null;
          if (row?.kind !== 'separator') return node;
          if (!cutSelectable) return null;
          const state = groupCheckboxState(selectedRowKeys, row.selectionKeys);
          if (state === 'empty') return null;
          return (
            <Checkbox
              checked={state === 'checked'}
              indeterminate={state === 'indeterminate'}
              onChange={() => onSelectChangeRef.current?.(
                toggleGroupSelection(selectedRowKeys, row.selectionKeys),
              )}
            />
          );
        },
      }
    : undefined, [cutSelectable, selectedRowKeys]);

  const closeRowContextMenu = useCallback(() => {
    setRowContextMenu(null);
  }, []);

  const truncateText = useCallback((value: string, maxLength: number): string => {
    const text = (value || '').trim();
    if (text.length <= maxLength) return text;
    return text.slice(0, maxLength - 1).trimEnd() + '…';
  }, []);

  const renderMenuValue = useCallback((value: string, maxLength = 42): React.ReactNode => {
    const text = (value || '').trim();
    const short = truncateText(text, maxLength);
    if (short === text) return <span>{text}</span>;
    return (
      <Tooltip title={text}>
        <span>{short}</span>
      </Tooltip>
    );
  }, [truncateText]);

  const getOptionsMap = useCallback(
    (options?: any[]) => buildNameByIdMap(options as any[] | undefined),
    [],
  );

  const sheetNameById = useMemo(
    () => new Map(sheetMaterials.options.map(o => [o.value as number, o.label])),
    [sheetMaterials.options]
  );
  const millingNameById = useMemo(
    () => {
      const active = useBackendReferences
        ? orderFormData.references.millingTypeNameById
        : getOptionsMap(millingTypeSelectProps.options as any[] | undefined);
      if (!archivedMillings?.data.length) return active;
      const names = new Map(active);
      for (const row of archivedMillings.data) {
        const id = Number(row.milling_type_id);
        if (!names.has(id) && row.milling_type_name?.trim()) names.set(id, row.milling_type_name);
      }
      return names;
    },
    [
      archivedMillings?.data,
      getOptionsMap,
      millingTypeSelectProps.options,
      orderFormData.references.millingTypeNameById,
      useBackendReferences,
    ]
  );
  useEffect(() => {
    if (!archivedMillings?.data.length) return;
    const ids = new Set(archivedMillings.data.map((m) => Number(m.milling_type_id)));
    for (const detail of realSortedDetails) {
      if (ids.has(Number(detail.milling_type_id))) cellRuntime.notifyCell(getRowKey(detail), 'milling_type_id');
    }
  }, [archivedMillings?.data, cellRuntime, getRowKey, realSortedDetails]);
  const edgeNameById = useMemo(
    () =>
      useBackendReferences
        ? orderFormData.references.edgeTypeNameById
        : getOptionsMap(edgeTypeSelectProps.options as any[] | undefined),
    [
      edgeTypeSelectProps.options,
      getOptionsMap,
      orderFormData.references.edgeTypeNameById,
      useBackendReferences,
    ]
  );
  const activeFilmNameById = useMemo(
    () =>
      useBackendReferences
        ? orderFormData.references.filmNameById
        : getOptionsMap(filmSelectProps.options as any[] | undefined),
    [
      filmSelectProps.options,
      getOptionsMap,
      orderFormData.references.filmNameById,
      useBackendReferences,
    ]
  );
  // Плёнки деталей, ставшие неактивными (дубли после импорта каталога 1С), — названия догружаются.
  const detailFilmIds = useMemo(() => sortedDetails.map((detail) => detail.film_id ?? null), [sortedDetails]);
  const filmNameById = useFilmNamesWithInactive(activeFilmNameById, detailFilmIds);

  const productionStatusNameById = useMemo(
    () =>
      useBackendReferences
        ? orderFormData.references.productionStatusNameById
        : getOptionsMap(productionStatusSelectProps.options as any[] | undefined),
    [
      getOptionsMap,
      orderFormData.references.productionStatusNameById,
      productionStatusSelectProps.options,
      useBackendReferences,
    ]
  );

  // One readiness flag: backend mode uses useOrderFormData; legacy mode uses the
  // already-loaded select queries. While loading, an unresolved id shows a
  // neutral placeholder instead of "Не найден".
  const referencesLoading = useBackendReferences
    ? orderFormData.isLoading
    : !millingTypeSelectProps.options;

  const tableNumberGroupLabel = useCallback((value: unknown, digits = 0): string => {
    if (value === null || value === undefined || value === '') return '—';
    const num = Number(value);
    return Number.isFinite(num)
      ? num.toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits })
      : '—';
  }, []);

  const groupValueOf = useCallback((sample: OrderDetail, field: GroupField): string | null | undefined => {
    switch (field) {
      case 'production_status':
        return productionStatusGroupKey(getDisplayedField(sample, 'production_status_id'), sample.production_round);
      case 'cut_job': return extractCutJobGroupValue(cutJobGroupRef(sample, field, cutJobByDetailId));
      case 'bath_cut_job': return extractCutJobGroupValue(cutJobGroupRef(sample, field, bathCutJobByDetailId));
      default:
        return undefined;
    }
  }, [bathCutJobByDetailId, cutJobByDetailId, getDisplayedField]);

  const groupLabelOf = useCallback((sample: OrderDetail, field: GroupField) => {
    switch (field) {
      case 'detail_number': return tableNumberGroupLabel(getDisplayedField(sample, 'detail_number'));
      case 'area': return `${tableNumberGroupLabel(getDisplayedField(sample, 'area'), 2)} м²`;
      case 'milling': return millingNameById.get(getDisplayedField(sample, 'milling_type_id')) || '—';
      case 'hdf_parameter': return tableNumberGroupLabel(getDisplayedField(sample, 'hdf_parameter_override_mm'), 2);
      case 'edge': return edgeNameById.get(getDisplayedField(sample, 'edge_type_id')) || '—';
      case 'material': return sheetNameById.get(getDisplayedField(sample, 'sheet_material_type_id') ?? 0) || sample.material_name_resolved || '—';
      case 'note': return String(getDisplayedField(sample, 'note') || '').trim() || '—';
      case 'price': return getDisplayedField(sample, 'milling_cost_per_sqm') != null ? String(getDisplayedField(sample, 'milling_cost_per_sqm')) : '—';
      case 'detail_cost': return tableNumberGroupLabel(getDisplayedField(sample, 'detail_cost'));
      case 'film': {
        const filmId = getDisplayedField(sample, 'film_id');
        return filmId != null ? (filmNameById.get(filmId) || '—') : '—';
      }
      case 'production_status': {
        const statusId = getDisplayedField(sample, 'production_status_id');
        return statusId != null
          ? withRoundSuffix(productionStatusNameById.get(statusId) || sample.production_status_name || '—', sample.production_round)
          : '—';
      }
      case 'doweling': return getDisplayedField(sample, 'doweling') === true ? 'Присадка' : '—';
      case 'cut_job': return formatCutJobGroupLabel(cutJobGroupRef(sample, field, cutJobByDetailId));
      case 'bath_cut_job': return formatCutJobGroupLabel(cutJobGroupRef(sample, field, bathCutJobByDetailId));
      case 'basis_project': {
        return resolveOrderBasisProject({ ...sample, basis_project: getDisplayedField(sample, 'basis_project') }).name || '—';
      }
      case 'bazis_cut_sets': return formatBazisCutSetsGroupLabel(sample.bazis_cut_sets);
      default: return '—';
    }
  }, [
    bathCutJobByDetailId,
    cutJobByDetailId,
    edgeNameById,
    filmNameById,
    getDisplayedField,
    millingNameById,
    productionStatusNameById,
    sheetNameById,
    tableNumberGroupLabel,
  ]);

  const tableRows = useMemo(
    () => (groupingActive
      ? buildGroupedRows(realSortedDetails, groupField!, {
          includeLeadingSeparator: cutSelectable,
          groupKeyOf: (dd: any) => (dd.detail_id != null ? (dd.temp_id ?? dd.detail_id) : null),
          groupValueOf,
          groupLabelOf,
        }).concat(placeholderDetails as any[])
      : spreadsheetNavigationDetails),
    [groupingActive, realSortedDetails, spreadsheetNavigationDetails, groupField, cutSelectable, groupValueOf, groupLabelOf],
  );

  // A range follows the displayed order, excluding group separators and blank grid rows.
  const dragRows = useMemo(() => {
    if (!groupingActive) return paginatedDetails;
    const rows: OrderDetail[] = [];
    for (const row of tableRows) {
      const detail = asDetail(row);
      if (detail && !isOrderDetailPlaceholder(detail)) rows.push(detail);
    }
    return rows;
  }, [asDetail, groupingActive, paginatedDetails, tableRows]);
  const dragSelection = useDragSelection({
    items: dragRows,
    getRowKey,
    selectedKeys: selectedRowKeys,
    onSelectionChange: handleDragSelectionChange,
    scrollContainerRef: scrollContainerRef,
    autoScrollZone: 120,
    autoScrollSpeed: 32,
  });

  // Showing the confirmation bar shifts the rows under the pointer. Keep
  // highlighting the range locally and publish it only on mouse release.
  useEffect(() => {
    if (!dragSelection.isDragging && onDragSelectionPending) {
      onDragSelectionPending(
        dragSelection.pendingKeys,
        dragSelection.confirmSelection,
        dragSelection.cancelSelection
      );
    }
  }, [dragSelection.isDragging, dragSelection.pendingKeys, dragSelection.confirmSelection, dragSelection.cancelSelection, onDragSelectionPending]);

  // Customer screen: what this table shows right now. Write-only for the table (see
  // orderDetailTableMirror.ts); nothing here changes the table or the order.
  const draftStoreApi = useOrderDraftStoreApi();
  const mirrorColumnKeys = visibleColumns
    .map((column) => String(column.key ?? ''))
    .join('\u0001');
  const mirrorSortKey = String(activeSorter.key ?? '');
  const mirrorSortOrder = activeSorter.order ?? null;
  useEffect(() => {
    // Without the customer screen nobody reads the record: the table does no extra work for it.
    if (!featureFlags.clientScreen) return;
    const columnKeys = mirrorColumnKeys.split('\u0001').filter(Boolean);
    // The table component sorts its whole data source by the active visible column (empty grid rows
    // included); a grouped table is not sorted. The record carries the rows as they end up on screen.
    const sorter = !groupingActive && mirrorSortOrder && columnKeys.includes(mirrorSortKey)
      ? cellRuntime.sorterByKey.get(mirrorSortKey)
      : undefined;
    const rowsOnScreen = orderDetailRowsAsSorted(tableRows as any[], sorter, mirrorSortOrder);
    // One lookup per publish, so that asking for a row's cells costs nothing per row.
    const mirrorDetailByKey = new Map<string, OrderDetail>((details as OrderDetail[]).map((item) => [String(item.temp_id ?? item.detail_id), item]));
    publishOrderDetailTableMirror(draftStoreApi, {
      filtered: hdfFilter.only,
      columnKeys,
      ...orderDetailMirrorRows<OrderDetail>(rowsOnScreen, {
        groupField: groupingActive ? groupField : null,
        keyOf: (detail) => {
          const key = detail.temp_id ?? detail.detail_id;
          return key === null || key === undefined ? null : String(key);
        },
        labelOf: (detail) => (groupField ? String(groupLabelOf(detail, groupField) ?? '') : ''),
      }),
      page: groupingActive ? null : { current: currentPage, size: pageSize },
      editing: editingKey === null
        ? null
        : { rowKey: String(editingKey), field: typeof editingField === 'string' ? editingField : null },
      getEditingValues: () => form.getFieldsValue(true),
      // Cells only this table knows, exactly as it draws them. Its maps of the last ready cut jobs
      // are the authority: a job that left the map is not shown, whatever the detail still carries.
      getTableCells: (rowKey) => {
        const detail = mirrorDetailByKey.get(rowKey);
        if (!detail) return null;
        const hdf = hdfRows.get(String(getRowKey(detail)));
        const detailId = Number(detail.detail_id);
        const known = Number.isInteger(detailId);
        const label = (value: string) => (value === '—' ? null : value);
        const cutJob = (map: ReadonlyMap<number, CutDetailLastReadyJobRef> | undefined, own: OrderDetail['cut_job']) =>
          label(formatCutJobGroupLabel(map ? (known ? map.get(detailId) : undefined) : own ?? undefined));
        return {
          cut_job: cutJob(cutJobByDetailId, detail.cut_job),
          bath_cut_job: cutJob(bathCutJobByDetailId, detail.bath_cut_job),
          hdf_parameter: hdf ? hdfCellText(hdf, hdf.detail.hdf_parameter_override_mm) : null,
        };
      },
      getActiveCell: () => {
        const focused = document.activeElement;
        return focused instanceof HTMLElement && focused.closest('[data-order-detail-spreadsheet-cell="true"]')
          ? activeSpreadsheetCellRef.current
          : null;
      },
    });
  }, [
    bathCutJobByDetailId, cellRuntime, currentPage, cutJobByDetailId, details, draftStoreApi, editingField, editingKey, form, groupField,
    groupingActive, groupLabelOf,
    getRowKey, hdfRows, hdfFilter.only, mirrorColumnKeys, mirrorSortKey, mirrorSortOrder, pageSize, sheetMaterials.byId, tableRows,
  ]);
  useEffect(() => () => clearOrderDetailTableMirror(draftStoreApi), [draftStoreApi]);

  const selectRows = useCallback((predicate: (detail: OrderDetail) => boolean) => {
    if (!onSelectChange) return;
    const keys = realSortedDetails.filter(predicate).map(getRowKey);
    onSelectChange(keys);
    closeRowContextMenu();
  }, [closeRowContextMenu, getRowKey, onSelectChange, realSortedDetails]);

  const uniqueIds = useCallback((items: OrderDetail[], getId: (d: OrderDetail) => number | null | undefined) => {
    const set = new Set<number>();
    for (const item of items) {
      const value = getId(item);
      if (value === null || value === undefined) continue;
      const num = Number(value);
      if (!Number.isFinite(num) || num <= 0) continue;
      set.add(num);
    }
    return Array.from(set);
  }, []);

  const uniqueStrings = useCallback((items: OrderDetail[], getValue: (d: OrderDetail) => string | null | undefined) => {
    const set = new Set<string>();
    for (const item of items) {
      const value = (getValue(item) || '').trim();
      if (!value) continue;
      set.add(value);
    }
    return Array.from(set);
  }, []);

  const uniquePrices = useCallback((items: OrderDetail[]) => {
    const set = new Set<string>();
    for (const item of items) {
      const value = item.milling_cost_per_sqm;
      if (value === null || value === undefined) continue;
      const num = Number(value);
      if (!Number.isFinite(num)) continue;
      set.add(num.toFixed(2));
    }
    return Array.from(set).sort((a, b) => Number(a) - Number(b));
  }, []);

  const selectionAggregates = useMemo(() => {
    const millingIds = uniqueIds(realSortedDetails, d => d.milling_type_id);
    const sheetTypeIds = uniqueIds(realSortedDetails, d => d.sheet_material_type_id);
    const filmIds = uniqueIds(realSortedDetails, d => d.film_id ?? null);
    const edgeIds = uniqueIds(realSortedDetails, d => d.edge_type_id);
    const prices = uniquePrices(realSortedDetails);
    const noteValues = uniqueStrings(realSortedDetails, d => d.note ?? null).sort((a, b) => a.localeCompare(b, 'ru'));

    return {
      millingIds,
      materialIds: sheetTypeIds,
      filmIds,
      edgeIds,
      prices,
      noteValues,
      hasEmptyMilling: realSortedDetails.some(d => {
        const value = d.milling_type_id;
        if (value === null || value === undefined) return true;
        const num = Number(value);
        return !Number.isFinite(num) || num <= 0;
      }),
      hasEmptyMaterial: realSortedDetails.some(d => {
        const value = d.sheet_material_type_id;
        if (value === null || value === undefined) return true;
        const num = Number(value);
        return !Number.isFinite(num) || num <= 0;
      }),
      hasEmptyFilm: realSortedDetails.some(d => {
        const value = d.film_id;
        if (value === null || value === undefined) return true;
        const num = Number(value);
        return !Number.isFinite(num) || num <= 0;
      }),
      hasEmptyEdge: realSortedDetails.some(d => {
        const value = d.edge_type_id;
        if (value === null || value === undefined) return true;
        const num = Number(value);
        return !Number.isFinite(num) || num <= 0;
      }),
      hasEmptyPrice: realSortedDetails.some(d => {
        const value = d.milling_cost_per_sqm;
        if (value === null || value === undefined) return true;
        const num = Number(value);
        return !Number.isFinite(num);
      }),
      hasEmptyNote: realSortedDetails.some(d => !(d.note || '').trim()),
      hasDoweling: realSortedDetails.some(d => d.doweling === true),
      hasPrisadka: realSortedDetails.some(d => (d.note || '').includes('Присадка')),
      hasChernovoy: realSortedDetails.some(d => (d.note || '').includes('Черновой')),
    };
  }, [realSortedDetails, uniqueIds, uniquePrices, uniqueStrings]);

  const noteValueKeyToValue = useMemo(() => {
    const map = new Map<string, string>();
    selectionAggregates.noteValues.forEach((value, index) => {
      map.set(`select:note:value#${index}`, value);
    });
    return map;
  }, [selectionAggregates.noteValues]);

  const contextTransferRowKeys = useMemo<React.Key[]>(() => {
    const record = rowContextMenu?.record;
    if (!record) return [];
    const rowKey = getRowKey(record);
    return selectedRowKeys.includes(rowKey) ? selectedRowKeys : [rowKey];
  }, [getRowKey, rowContextMenu?.record, selectedRowKeys]);

  const contextTransferDisabledReason = useMemo(
    () => onTransferRows
      ? getTransferRowsDisabledReason?.(contextTransferRowKeys) ?? null
      : 'Перенос недоступен',
    [contextTransferRowKeys, getTransferRowsDisabledReason, onTransferRows],
  );

  const selectionMenuItems: MenuProps['items'] = useMemo(() => {
    const sortByLabel = (ids: number[], map: Map<number, string>) =>
      ids
        .map(id => ({ id, label: map.get(id) || `ID: ${id}` }))
        .sort((a, b) => a.label.localeCompare(b.label, 'ru'))
        .map(x => x.id);

    const buildValueItems = (
      emptyKey: string,
      hasEmptyValue: boolean,
      values: Array<{ key: string; label: React.ReactNode }>
    ): MenuProps['items'] => {
      const items: MenuProps['items'] = [];
      if (hasEmptyValue) {
        items.push({ key: `${emptyKey}:empty`, label: '—' });
      }
      items.push(...values);
      if (items.length === 0) {
        return [{ key: `${emptyKey}:none`, label: <span style={{ color: '#999' }}>Нет данных</span>, disabled: true }];
      }
      return items;
    };

    const millingItems = buildValueItems(
      'select:milling',
      selectionAggregates.hasEmptyMilling,
      sortByLabel(selectionAggregates.millingIds, millingNameById).map(id => ({
        key: `select:milling:${id}`,
        label: renderMenuValue(millingNameById.get(id) || '—'),
      }))
    );

    const materialItems = buildValueItems(
      'select:material',
      selectionAggregates.hasEmptyMaterial,
      sortByLabel(selectionAggregates.materialIds, sheetNameById).map(id => ({
        key: `select:material:${id}`,
        label: renderMenuValue(sheetNameById.get(id) || `ID: ${id}`),
      }))
    );

    const filmItems = buildValueItems(
      'select:film',
      selectionAggregates.hasEmptyFilm,
      sortByLabel(selectionAggregates.filmIds, filmNameById).map(id => ({
        key: `select:film:${id}`,
        label: renderMenuValue(filmNameById.get(id) || `ID: ${id}`, 36),
      }))
    );

    const edgeItems = buildValueItems(
      'select:edge',
      selectionAggregates.hasEmptyEdge,
      sortByLabel(selectionAggregates.edgeIds, edgeNameById).map(id => ({
        key: `select:edge:${id}`,
        label: renderMenuValue(edgeNameById.get(id) || `ID: ${id}`),
      }))
    );

    const priceItems = buildValueItems(
      'select:price',
      selectionAggregates.hasEmptyPrice,
      selectionAggregates.prices.map(value => ({
        key: `select:price:${value}`,
        label: renderMenuValue(value),
      }))
    );

    const noteItems: MenuProps['items'] = [];
    if (selectionAggregates.hasEmptyNote) {
      noteItems.push({ key: 'select:note:empty', label: '—' });
    }
    if (selectionAggregates.hasPrisadka) {
      noteItems.push({ key: 'select:note:contains:prisadka', label: renderMenuValue('Присадка') });
    }
    if (selectionAggregates.hasChernovoy) {
      noteItems.push({ key: 'select:note:contains:chernovoy', label: renderMenuValue('Черновой') });
    }
    for (const [key, value] of noteValueKeyToValue.entries()) {
      noteItems.push({ key, label: renderMenuValue(value, 44) });
    }

    const dowelingItems: MenuProps['items'] = selectionAggregates.hasDoweling
      ? [{ key: 'select:doweling:true', label: renderMenuValue('Присадка') }]
      : [{ key: 'select:doweling:none', label: <span style={{ color: '#999' }}>Нет данных</span>, disabled: true }];

    const categories: MenuProps['items'] = [
      { key: 'select:category:milling', label: 'по фрезеровке', children: millingItems },
      { key: 'select:category:materials', label: 'по материалам', children: materialItems },
      { key: 'select:category:films', label: 'по пленкам', children: filmItems },
      { key: 'select:category:edges', label: 'по обкату', children: edgeItems },
      { key: 'select:category:prices', label: 'по ценам', children: priceItems },
      { key: 'select:category:doweling', label: 'по присадке', children: dowelingItems },
      { key: 'select:category:notes', label: 'по примечанию', children: noteItems.length ? noteItems : [{ key: 'select:note:none', label: <span style={{ color: '#999' }}>Нет данных</span>, disabled: true }] },
    ];

    return [
      { key: 'action:insert', label: 'Вставить строку', icon: <PlusOutlined style={{ color: '#1890ff' }} /> },
      { key: 'action:copy', label: 'Скопировать строку', icon: <CopyOutlined style={{ color: '#52c41a' }} /> },
      {
        key: 'action:transfer',
        label: <span title={contextTransferDisabledReason ?? undefined}>Перенести детали</span>,
        icon: <SwapOutlined style={{ color: '#13c2c2' }} />,
        disabled: !!contextTransferDisabledReason,
      },
      { type: 'divider' as const },
      { key: 'select', label: 'Выделить', children: categories, disabled: !onSelectChange || realSortedDetails.length === 0 },
      { type: 'divider' as const },
      { key: 'action:delete', label: 'Удалить строку', icon: <DeleteOutlined />, danger: true },
    ];
  }, [
    edgeNameById,
    contextTransferDisabledReason,
    filmNameById,
    sheetNameById,
    millingNameById,
    noteValueKeyToValue,
    onSelectChange,
    renderMenuValue,
    selectionAggregates.edgeIds,
    selectionAggregates.filmIds,
    selectionAggregates.hasChernovoy,
    selectionAggregates.hasDoweling,
    selectionAggregates.hasEmptyEdge,
    selectionAggregates.hasEmptyFilm,
    selectionAggregates.hasEmptyMaterial,
    selectionAggregates.hasEmptyMilling,
    selectionAggregates.hasEmptyNote,
    selectionAggregates.hasEmptyPrice,
    selectionAggregates.hasPrisadka,
    selectionAggregates.materialIds,
    selectionAggregates.millingIds,
    selectionAggregates.prices,
    realSortedDetails.length,
  ]);

  const handleContextMenuClick: MenuProps['onClick'] = useCallback((info) => {
    const key = String(info.key);

    if (key === 'action:insert') {
      if (rowContextMenu?.record) {
        onInsertAfter?.(rowContextMenu.record);
      }
      closeRowContextMenu();
      return;
    }

    if (key === 'action:copy') {
      if (rowContextMenu?.record) {
        onCopyRow?.(rowContextMenu.record);
      }
      closeRowContextMenu();
      return;
    }

    if (key === 'action:transfer') {
      if (onTransferRows && contextTransferRowKeys.length > 0) {
        onTransferRows(contextTransferRowKeys);
      }
      closeRowContextMenu();
      return;
    }

    if (key === 'action:delete') {
      if (rowContextMenu?.record) {
        const tempId = rowContextMenu.record.temp_id || rowContextMenu.record.detail_id;
        if (tempId) {
          onDelete(tempId, rowContextMenu.record.detail_id);
        }
      }
      closeRowContextMenu();
      return;
    }

    if (key === 'select:milling:empty') {
      selectRows(d => {
        const value = d.milling_type_id;
        if (value === null || value === undefined) return true;
        const num = Number(value);
        return !Number.isFinite(num) || num <= 0;
      });
      return;
    }

    if (key.startsWith('select:milling:')) {
      const id = Number(key.replace('select:milling:', ''));
      selectRows(d => Number(d.milling_type_id) === id);
      return;
    }

    if (key === 'select:material:empty') {
      selectRows(d => {
        const value = d.sheet_material_type_id;
        if (value === null || value === undefined) return true;
        const num = Number(value);
        return !Number.isFinite(num) || num <= 0;
      });
      return;
    }

    if (key.startsWith('select:material:')) {
      const id = Number(key.replace('select:material:', ''));
      selectRows(d => Number(d.sheet_material_type_id) === id);
      return;
    }

    if (key === 'select:film:empty') {
      selectRows(d => {
        const value = d.film_id;
        if (value === null || value === undefined) return true;
        const num = Number(value);
        return !Number.isFinite(num) || num <= 0;
      });
      return;
    }

    if (key.startsWith('select:film:')) {
      const id = Number(key.replace('select:film:', ''));
      selectRows(d => Number(d.film_id) === id);
      return;
    }

    if (key === 'select:edge:empty') {
      selectRows(d => {
        const value = d.edge_type_id;
        if (value === null || value === undefined) return true;
        const num = Number(value);
        return !Number.isFinite(num) || num <= 0;
      });
      return;
    }

    if (key.startsWith('select:edge:')) {
      const id = Number(key.replace('select:edge:', ''));
      selectRows(d => Number(d.edge_type_id) === id);
      return;
    }

    if (key === 'select:price:empty') {
      selectRows(d => {
        const value = d.milling_cost_per_sqm;
        if (value === null || value === undefined) return true;
        const num = Number(value);
        return !Number.isFinite(num);
      });
      return;
    }

    if (key.startsWith('select:price:')) {
      const value = key.replace('select:price:', '');
      selectRows(d => d.milling_cost_per_sqm !== null && d.milling_cost_per_sqm !== undefined && Number(d.milling_cost_per_sqm).toFixed(2) === value);
      return;
    }

    if (key === 'select:note:empty') {
      selectRows(d => !(d.note || '').trim());
      return;
    }

    if (key === 'select:doweling:true') {
      selectRows(d => d.doweling === true);
      return;
    }

    if (key === 'select:note:contains:prisadka') {
      selectRows(d => (d.note || '').includes('Присадка'));
      return;
    }

    if (key === 'select:note:contains:chernovoy') {
      selectRows(d => (d.note || '').includes('Черновой'));
      return;
    }

    if (key.startsWith('select:note:value#')) {
      const note = noteValueKeyToValue.get(key);
      if (note) {
        selectRows(d => (d.note || '').trim() === note);
      } else {
        closeRowContextMenu();
      }
    }
  }, [closeRowContextMenu, contextTransferRowKeys, noteValueKeyToValue, onCopyRow, onDelete, onInsertAfter, onTransferRows, rowContextMenu?.record, selectRows]);

  // Handle film quick create success
  const handleFilmCreated = (filmId: number) => {
    importHasPendingEdits.current = true;
    // Set the newly created film in the current editing row
    form.setFieldsValue({ film_id: filmId });
    cellRuntime.notifyCell(editingKey, 'film_id');
    // Refetch film options to include the new film
    filmQueryResult.refetch();
  };

  const tableRenderVersion = [
    groupingActive ? 'grouped' : 'flat',
    currentPage,
    pageSize,
    dragSelection.isDragging ? 'dragging' : 'idle',
    dragSelection.pendingKeys.map(String).join(','),
    highlightedRowKey ?? '',
    inlineInvalidDetailKey ?? '',
    [...invalidDetailKeys].map(String).sort().join(','),
    validationScrollTargetKey ?? '',
  ].join('|');
  const [tableRowsReady, setTableRowsReady] = useState(false);
  useEffect(() => {
    let timer = 0;
    const frame = window.requestAnimationFrame(() => {
      timer = window.setTimeout(() => setTableRowsReady(true), 0);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, []);
  const mountedTableRows = tableRowsReady ? tableRows : EMPTY_ORDER_DETAIL_TABLE_ROWS;
  const tableBodyScrollY = useMemo(() => {
    const height = calculateOrderDetailTableBodyScrollY(filledDetailRowsCount, details.length);
    // Ant uses a max-height. Let short orders grow with expanded cut and ХДФ rows before scrolling.
    return cutColumn.expanded || hdfRows.size > 0 ? Math.max(height, ORDER_DETAIL_TABLE_MAX_SCROLL_Y) : height;
  }, [cutColumn.expanded, details.length, filledDetailRowsCount, hdfRows.size]);

  return (
    <>
    <Form form={form} component={false} onValuesChange={() => {
      importHasPendingEdits.current = true;
      setDetailEditing(true);
    }}>
      <div
        ref={tableContainerRef}
        className={dragSelection.isDragging ? 'drag-selection-active' : ''}
        style={{ position: 'relative' }}
        onKeyDownCapture={handleInlineEditorKeyDown}
      >
      <OrderDetailsToolbar>
        {toolbarActions}
        {groupingControls}
        {hdfFilter.button(dragSelection.isDragging || dragSelection.pendingKeys.length > 0)}
        <OrderDetailColumnSettingsButton
          loadSettings={loadColumnSettings}
          definitions={ORDER_DETAIL_EDIT_COLUMN_DEFINITIONS}
          defaultOrder={ORDER_DETAIL_EDIT_DEFAULT_ORDER}
          settings={columnSettings}
          onChange={saveColumnSettings}
        />
      </OrderDetailsToolbar>
      <TableTopScroll
        manageAntTableScroll
        horizontalEdgeScrollButton
        className={tableRowsReady ? undefined : 'order-details-table-scroll-shell--initializing'}
      >
      <OrderCutColumn.Provider value={cutColumn}>
      <OrderHdfRows only={hdfFilter.only} canViewCut={!!cutJobByDetailId} rows={hdfRows} orderId={header?.order_id} columns={stableRenderedColumns}
        selectionWidth={rowSelection?.columnWidth ?? 0} canLinkBazis={bazisCutLinkEnabled}>
      <OrderDetailCellRuntimeContext.Provider value={cellRuntime}>
      <MemoizedOrderDetailTable
        renderVersion={tableRenderVersion}
        className={`order-details-table${groupingActive ? ' details-grouped' : ''}`}
        role="grid"
        aria-label="Детали заказа, табличный режим"
        loading={!tableRowsReady}
        dataSource={mountedTableRows as any}
        columns={stableRenderedColumns}
        components={ORDER_DETAIL_TABLE_COMPONENTS}
        rowKey={(row: any) => {
          if (row?.kind === 'separator' || row?.kind === 'summary') return row.key;
          const d = row?.kind === 'detail' ? row.detail : row;
          return d.temp_id ?? d.detail_id ?? 0;
        }}
        rowSelection={rowSelection}
        showSorterTooltip={false}
        pagination={groupingActive ? false : {
          current: currentPage,
          pageSize: pageSize,
          showSizeChanger: true,
          pageSizeOptions: PAGE_SIZE_OPTIONS,
          showTotal: (total) => `Всего: ${total} позиций`,
          onShowSizeChange: (_page, size) => {
            setPageSize(size);
            setCurrentPage(1);
          },
          onChange: (page, size) => {
            if (size !== pageSize) {
              setPageSize(size);
              setCurrentPage(1);
              return;
            }
            setCurrentPage(page);
          },
        }}
        onChange={(_pagination, _filters, sorter) => {
          const next = Array.isArray(sorter) ? sorter[0] : sorter;
          if (next?.columnKey && (next.order === 'ascend' || next.order === 'descend')) {
            setActiveSorter({ key: next.columnKey, order: next.order });
          } else {
            setActiveSorter({ key: 'detail_number', order: 'ascend' });
          }
        }}
        tableLayout="fixed"
        scroll={{ x: tableScrollWidth, y: tableBodyScrollY }}
        size="small"
        bordered
        rowClassName={(row: any) => {
          if (row?.kind === 'separator') return 'detail-group-separator';
          if (row?.kind === 'summary') return 'detail-group-summary';
          const record = asDetail(row)!;
          const rowKey = record.temp_id || record.detail_id || 0;
          if (isOrderDetailPlaceholder(record)) return 'order-detail-row-placeholder';
          if (!groupingActive) {
            const classes: string[] = [];
            if (dragSelection.isInPendingSelection(rowKey)) classes.push('drag-selection-pending');
            if (highlightedRowKey !== null && rowKey === highlightedRowKey) {
              classes.push('order-detail-row-highlight');
            }
            if (isValidationInvalid(record)) classes.push('order-detail-validation-error');
            return classes.join(' ');
          }
          const groupIndex = row?.kind === 'detail' ? row.groupIndex : 0;
          const classes = [`detail-group-tint-${groupIndex % GROUP_TINT_COUNT}`];
          if (dragSelection.isInPendingSelection(rowKey)) classes.push('dg-pending');
          else if (highlightedRowKey !== null && rowKey === highlightedRowKey) classes.push('dg-highlight');
          if (isValidationInvalid(record)) classes.push('order-detail-validation-error');
          return classes.join(' ');
        }}
        summary={() => (
          <Table.Summary fixed="bottom">
            <Table.Summary.Row style={{ backgroundColor: 'var(--app-surface-muted)', fontWeight: 'bold' }}>
              {rowSelection && <Table.Summary.Cell index={0} />}
              {visibleColumns.map((column, index) => {
                const key = String(column.key ?? '');
                const base = rowSelection ? 1 : 0;
                if (key === 'detail_number') {
                  return (
                    <Table.Summary.Cell key={key} index={base + index} align="center">
                      <FitSummaryText align="center" style={{ color: '#666' }}>{filledDetailRowsCount}</FitSummaryText>
                    </Table.Summary.Cell>
                  );
                }
                if (key === 'quantity') {
                  return (
                    <Table.Summary.Cell key={key} index={base + index} align="right">
                      <FitSummaryText align="right" style={{ color: '#1890ff' }}>{formatNumber(totals.quantity, 0)}</FitSummaryText>
                    </Table.Summary.Cell>
                  );
                }
                if (key === 'area') {
                  return (
                    <Table.Summary.Cell key={key} index={base + index} align="right">
                      <FitSummaryText align="right" style={{ color: '#1890ff' }}>
                        {`${formatNumber(totals.area, 2)} м\u00B2`}
                      </FitSummaryText>
                    </Table.Summary.Cell>
                  );
                }
                if (key === 'detail_cost') {
                  return (
                    <Table.Summary.Cell key={key} index={base + index} align="right">
                      <LiveOrderDetailCostSummary
                        details={summaryDetails}
                        editingKey={editingKey}
                        form={form}
                      />
                    </Table.Summary.Cell>
                  );
                }
                return <Table.Summary.Cell key={key || index} index={base + index} />;
              })}
            </Table.Summary.Row>
          </Table.Summary>
        )}
        onRow={(row: any) => {
          if (row?.kind === 'separator' || row?.kind === 'summary') {
            return { style: { cursor: 'default', userSelect: 'none' as const } };
          }
          const record = asDetail(row)!;
          const rowKey = record.temp_id || record.detail_id || 0;
          const isHighlighted = highlightedRowKey !== null && rowKey === highlightedRowKey;
          const isCurrentlyEditing = isEditing(record);
          const isValidationError = isValidationInvalid(record);
          const isPlaceholder = isOrderDetailPlaceholder(record);

          return {
            ref: isHighlighted ? highlightedRowRef : undefined,
            'aria-invalid': isValidationError || undefined,
            title: isValidationError ? `Позиция №${record.detail_number ?? ''} содержит ошибки` : undefined,
            // Drag selection handlers
            onMouseDown: (e) => {
              if ((e.target as HTMLElement).closest('[data-order-detail-spreadsheet-cell="true"]')) {
                return;
              }
              // Only start drag if not editing and not clicking interactive elements
              if (!isCurrentlyEditing && !isPlaceholder) {
                dragSelection.handleMouseDown(rowKey, e);
              }
             },
             onDoubleClick: (e) => {
               if ((e.target as HTMLElement).closest('[data-order-detail-spreadsheet-cell="true"]')) {
                 return;
               }
               if (!isPlaceholder) startEdit(record);
             },
             onContextMenu: (e) => {
                if (!isPlaceholder) {
                  e.preventDefault();
                  e.stopPropagation();
                  setRowContextMenu({ x: e.clientX, y: e.clientY, record });
                }
              },
            };
          }}
        />
      </OrderDetailCellRuntimeContext.Provider>
      </OrderHdfRows>
      </OrderCutColumn.Provider>
      </TableTopScroll>

        <Dropdown
          open={!!rowContextMenu}
          placement="bottomLeft"
          destroyPopupOnHide={false}
          menu={{ items: selectionMenuItems, onClick: handleContextMenuClick }}
          getPopupContainer={() => document.body}
          overlayClassName="order-details-select-context-dropdown"
          trigger={['click', 'contextMenu']}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) {
              closeRowContextMenu();
            }
          }}
        >
          <span
            style={{
              position: 'fixed',
              left: rowContextMenu?.x ?? -9999,
              top: rowContextMenu?.y ?? -9999,
              width: 1,
              height: 1,
            }}
          />
        </Dropdown>

        <Dropdown
          open={!!sumContextMenu}
          placement="bottomLeft"
          destroyPopupOnHide={false}
          menu={{
            items: [
              {
                key: 'edit-sum',
                icon: <EditOutlined style={{ color: '#1890ff' }} />,
                label: <span style={{ color: '#1890ff' }}>Изменить значение в ячейке</span>,
              },
            ],
            onClick: () => {
              setIsSumEditable(true);
              setSumContextMenu(null);
            },
          }}
          getPopupContainer={() => document.body}
          overlayClassName="order-details-sum-context-dropdown"
          trigger={['contextMenu']}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) {
              setSumContextMenu(null);
            }
          }}
        >
          <span
            style={{
              position: 'fixed',
              left: sumContextMenu?.x ?? -9999,
              top: sumContextMenu?.y ?? -9999,
              width: 1,
              height: 1,
            }}
          />
        </Dropdown>
      </div>
    </Form>
    <OrderLifecycleReadSurface active={filmQuickCreateOpen}>
      <FilmQuickCreate
        open={filmQuickCreateOpen}
        onClose={() => setFilmQuickCreateOpen(false)}
        onSuccess={handleFilmCreated}
      />
    </OrderLifecycleReadSurface>
    </>
  );
});

// Pure reference cells: labels resolve from already-loaded name maps, so there
// is no per-row network request. `loading` only governs the placeholder shown
// before the batched reference list has arrived.
const MaterialCell: React.FC<{
  materialId: number;
  namesById: Map<number, string>;
  loading: boolean;
  resolvedName?: string | null;
}> = ({ materialId, namesById, loading, resolvedName }) => {
  // SP3: prefer the server-resolved COALESCE(sheet, material) name from the store
  // (Task 8 hydration) so a saved sheet detail shows the sheet name, never the
  // hidden shadow/disambiguated material. Legacy details resolve to the same name.
  if (resolvedName && String(resolvedName).trim()) {
    const color = getMaterialColor(String(resolvedName));
    return <span style={{ color }}>{resolvedName}</span>;
  }
  if (materialId === null || materialId === undefined) return <span style={{ color: '#999' }}>—</span>;
  const materialName = resolveReferenceLabel(materialId, namesById);
  if (!materialName && loading) return <span style={{ color: '#999' }}>Загрузка...</span>;
  const color = getMaterialColor(materialName || '');
  return materialName ? (
    <span style={{ color }}>{materialName}</span>
  ) : (
    <span style={{ color: '#ff4d4f' }}>Не найден (ID: {materialId})</span>
  );
};

const MillingTypeCell: React.FC<{
  millingTypeId: number;
  namesById: Map<number, string>;
  loading: boolean;
}> = ({ millingTypeId, namesById, loading }) => {
  if (millingTypeId === null || millingTypeId === undefined) return <span style={{ color: '#999' }}>—</span>;
  const millingTypeName = resolveReferenceLabel(millingTypeId, namesById);
  if (!millingTypeName && loading) return <span style={{ color: '#999' }}>Загрузка...</span>;
  const bgColor = getMillingBgColor(millingTypeName || '');
  return millingTypeName ? (
    <span style={{ backgroundColor: bgColor, padding: '2px 6px', borderRadius: '3px', display: 'inline-block' }}>
      {millingTypeName}
    </span>
  ) : (
    <span style={{ color: '#999' }}>—</span>
  );
};

const EdgeTypeCell: React.FC<{
  edgeTypeId: number;
  namesById: Map<number, string>;
  loading: boolean;
}> = ({ edgeTypeId, namesById, loading }) => {
  if (edgeTypeId === null || edgeTypeId === undefined) return <span style={{ color: '#999' }}>—</span>;
  const edgeTypeName = resolveReferenceLabel(edgeTypeId, namesById);
  if (!edgeTypeName && loading) return <span style={{ color: '#999' }}>Загрузка...</span>;
  return <span>{edgeTypeName || <span style={{ color: '#ff4d4f' }}>Не найден (ID: {edgeTypeId})</span>}</span>;
};

const FilmCell: React.FC<{
  filmId: number;
  namesById: Map<number, string>;
  loading: boolean;
}> = ({ filmId, namesById, loading }) => {
  if (filmId === null || filmId === undefined) return <span style={{ color: '#999' }}>—</span>;
  const filmName = resolveReferenceLabel(filmId, namesById);
  if (!filmName && loading) return <span style={{ color: '#999' }}>Загрузка...</span>;
  return <span>{filmName || <span style={{ color: '#ff4d4f' }}>Не найден (ID: {filmId})</span>}</span>;
};

const ProductionStatusCell: React.FC<{
  statusId: number;
  namesById: Map<number, string>;
  loading: boolean;
  /** «Переделка»: production round of the detail — «Распилен ·2». */
  round?: number | null;
}> = ({ statusId, namesById, loading, round }) => {
  const statusName = resolveReferenceLabel(statusId, namesById);
  if (!statusName && loading) return <span style={ORDER_DETAIL_TABLE_STATUS_BADGE_STYLE}>…</span>;
  return (
    <span style={ORDER_DETAIL_TABLE_STATUS_BADGE_STYLE} title={round && round > 1 ? `Переделка, круг ${round}` : undefined}>
      {withRoundSuffix(statusName || `ID: ${statusId}`, round)}
    </span>
  );
};

const ORDER_DETAIL_TABLE_STATUS_BADGE_STYLE: React.CSSProperties = {
  display: 'block',
  width: '100%',
  boxSizing: 'border-box',
  minHeight: 18,
  lineHeight: 1.1,
  padding: '1px 3px',
  border: '1px solid #91caff',
  borderRadius: 4,
  background: '#e6f4ff',
  color: '#0958d9',
  fontSize: 10,
  textAlign: 'center',
  whiteSpace: 'normal',
  overflowWrap: 'anywhere',
};

const ORDER_DETAIL_TABLE_STATUS_EMPTY_BADGE_STYLE: React.CSSProperties = {
  ...ORDER_DETAIL_TABLE_STATUS_BADGE_STYLE,
  borderColor: 'var(--app-border)',
  background: 'var(--app-surface)',
  color: 'var(--app-text-muted)',
};

const ORDER_DETAIL_TABLE_CUT_JOB_COLUMN_WIDTH = 180;
const ORDER_DETAIL_TABLE_CUT_JOB_NAME_FONT_SIZE = 7.7;
