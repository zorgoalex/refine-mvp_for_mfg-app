import { resolveOrderBasisProject } from '../../utils/orderBasisProject';
import { Table, Tooltip } from '../../ui/tooltipDelay';
import { useDataProvider, useParsed, IResourceComponentsProps } from "@refinedev/core";
import type { BaseRecord } from "@refinedev/core";
import { Show, BreadcrumbProps, EditButton } from "@refinedev/antd";
import { Alert, Button, Card, Checkbox, Breadcrumb, message, Dropdown, Space, Modal, Select } from "antd";
import { LeftOutlined, WalletOutlined, FolderOutlined, ApartmentOutlined, ScissorOutlined, BlockOutlined, AimOutlined, RightOutlined, PrinterOutlined, HomeOutlined, FileExcelOutlined, ReloadOutlined, DownloadOutlined, DownOutlined, UpOutlined, FilePdfOutlined, FileTextOutlined, EllipsisOutlined, WhatsAppOutlined, MessageOutlined, SendOutlined, DeleteOutlined, PlusOutlined, EyeOutlined, EditOutlined, CheckOutlined, SwapOutlined, RollbackOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { getTableColumnDataIndex, getTableStickyOffsetHeader } from './utils/tableCompatibility';
import { resolveStickySummaryStuck } from './utils/stickySummaryStuck';
import { createContext, forwardRef, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useReactToPrint } from "react-to-print";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useTabStore } from "../../stores/tabStore";
import { resolveOrderTabLabel } from "../../utils/tabLabels";
import { resolveDetailMaterialName, resolveHeaderMaterialName } from "../../utils/materialDisplayName";
import { formatNumber } from "../../utils/numberFormat";
import orderPrintStyles from "./components/print/OrderPrintView.css?raw";
import { downloadOrderExcel } from "../../utils/excel/generateOrderExcel";
import type { OrderExcelDetailRow } from "../../utils/excel/orderExcelBuilder";
import { generateOrderFileName } from "../../utils/excel/fileNameGenerator";
import { handleExcelError } from "../../utils/excel/excelErrorHandler";
import { openOrderProductionPdfPreview } from "../../utils/pdf/orderProductionPdf";
import { OrderPrintView } from "./components/print/OrderPrintView";
import { OrderReworkPanel, type ReworkStartMenuAction } from './components/rework/OrderReworkPanel';
import { createOrderVersionCatchUp, type OrderVersionCatchUp } from './orderVersionCatchUp';
import { withRoundSuffix } from '../../api/orderReworkApi';
import { OrderShowHeader } from "./components/sections/OrderShowHeader";
import { ClientScreenShowHeader } from "../clientScreen/ClientScreenShowHeader";
import { overlayDetailProductionStatuses } from '../../utils/orderProductionSummary';
import { OrderDatesBlock } from "./components/sections/OrderDatesBlock";
import { OrderFinanceBlock } from "./components/sections/OrderFinanceBlock";
import { OrderColumnCutIssuesAlert, OrderCutIssuesAlert, orderCutColumnRefsKey, orderCutIssuesDetailsKey, startOrderCutIssuesRefresh } from "./components/sections/OrderCutIssuesAlert";
import { OrderProductionBlock } from "./components/sections/OrderProductionBlock";
import { mdfBoardOrderLink, OrderProductionFlow, OrderProductionFlowCodes } from "./components/sections/OrderProductionFlow";
import { OrderMaterialsWorkbenchTable } from "./components/sections/OrderMaterialsWorkbenchTable";
import { OrderHistorySpoiler } from "./components/sections/OrderHistorySpoiler";
import { useWorkspaceChromeBottom } from "./useWorkspaceChromeBottom";
import {
  OrderClientCard,
  OrderDatesCard,
  OrderLinksCard,
  OrderNotesCard,
  OrderDeliveryCard,
  type OrderLinkItem,
} from "./components/sections/OrderShowWorkbenchSide";
import { collectOrderBasisProjects } from "./components/sections/orderBasisProjects";
import { useOptionalUiVariant } from "../../ui-variant/UiVariantProvider";
import { OrderFilesBlock } from "./components/sections/OrderFilesBlock";
import {
  deriveOrderProgressiveLoadingState,
  OrderShowProgressiveSurface,
} from './components/OrderProgressiveLoading';
import { OrderMetaBlock } from "./components/sections/OrderMetaBlock";
import dayjs from "dayjs";
import { featureFlags } from "../../config/featureFlags";
import { isApiError } from "../../api/apiError";
import { shouldShowOrderLoading } from "./utils/orderShowLoading";
import { getDowelingOrderShowPath } from "./utils/dowelingOrderPaths";
import { resolveOrderExportClientName, toOrderExportClient } from "./utils/orderExportClient";
import { ordersApi, createOrderDeleteIdempotencyKey } from "../../api/ordersApi";
import { OrderDeadlinePanel } from "./deadlines/OrderDeadlinePanel";
import { GroupLinksEditor } from "./components/groups/GroupLinksEditor";
import { AddToCutModal } from "./components/AddToCutModal";
import { AddToBazisCutModal } from "../bazis-cut/AddToBazisCutModal";
import { bazisCutApi } from '../../api/bazisCutApi';
import { can, canAny } from "../../utils/permissions";
import {
  filterOrderFinancialItems,
} from "../../utils/orderFinancialVisibility";
import { useOrderFinancialVisibility } from "../../hooks/useOrderFinancialVisibility";
import { cutApi } from "../../api/cutApi";
import type { CutDetailLastReadyJobRef, CutJobDto, CutJobRef, CutOrderJobIssues } from "../../api/types/cutApi.types";
import { cncTelegramApi } from "../../api/cncTelegramApi";
import type { CncTelegramOrderCuttingSequence } from "../../api/types/cncTelegramApi.types";
import { projectsApi } from "../../api/projectsApi";
import type { ProjectDto } from "../../api/projectsApi";
import { CutJobVersionLines } from "./CutJobVersionLines";
import { OrderCutCell, OrderCutColumn, OrderCutColumnHeader } from "./OrderCutColumn";
import { useOrderCutColumn } from "./useOrderCutColumn";
import {
  buildCutJobLinkMapsFromDetails,
  cutJobDeepLink,
  cutJobProfileLabel,
  mergeCutJobLinkMaps,
} from "./cutColumnHelpers";
import { calculateOrderTotalArea } from "../../utils/orderArea";
import { TableTopScroll } from "../../components/TableTopScroll";
import {
  useKeepAlive,
  useWorkspaceTabKey,
} from "../../components/workspace/KeepAliveContext";
import { OrderLatestLabelsPreview } from "./components/labels/OrderLatestLabelsPreview";
import { CutPage } from "../cut/CutPage";
import {
  buildGroupedRows,
  cutJobGroupRef,
  extractCutJobGroupValue,
  formatBasisProjectGroupLabel,
  formatBazisCutSetsGroupLabel,
  formatCutJobGroupLabel,
  GROUP_TINT_COUNT,
  productionStatusGroupKey,
  selectedGroupLabelForCut,
  type GroupField,
} from './detailGrouping';
import { useDetailGrouping } from './useDetailGrouping';
import { DetailGroupingControls } from './components/DetailGroupingControls';
import { WorkbenchGroupingSwitch } from './components/sections/WorkbenchGroupingSwitch';
import { groupCheckboxState, toggleGroupSelection, filterNumericKeys } from './groupSelection';
import { authSession } from '../../api/authSession';
import { orderSendApi } from '../../api/orderSendApi';
import { ORDER_SEND_NOT_CONFIGURED_TITLE, buildOrderWhatsAppMenuItems, describeOrderWhatsAppSend, isOrderWhatsAppKey, parseOrderWhatsAppKey, withPhoneToken } from './whatsappOrderSendMenu';
import { isMessengerActive } from '../../config/messengerAccess';
import { sendToChat } from '../../stores/sendToChatStore';
import { runOrderSend } from './whatsappOrderSendModel';
import { announceWhatsAppSendQueued, currentOwner } from '../../components/whatsapp/myWhatsAppSendsModel';
import { invalidateOrderSendMenu, useOrderClientContacts, useOrderSendMenu } from './whatsappOrderSendSupport';
import { OrderCatalogLinesTable } from './components/OrderCatalogLinesTable';
import { useDeviceTier } from '../../hooks/useDeviceTier';
import { useQuery } from '@tanstack/react-query';
import { cadApi } from '../../api/cadApi';
import { canPlan, createTransfer, snapshotRows, supportsCadEntry } from '../cad/orderEntry';
import { getWorkspaceStateNamespace } from '../../workspace/workspaceStateNamespace';
import { DetailCardList } from './mobile/DetailCardList';
import { WorkbenchQuickPaymentSheet } from './mobile/WorkbenchQuickPaymentSheet';
import { WorkbenchOrderPaymentsSection } from './mobile/WorkbenchOrderPaymentsSection';
import { quickPaymentRemaining } from './mobile/workbenchQuickPaymentModel';
import { refetchFresh } from './mobile/freshRefetch';
import type { DetailCardLookups } from './mobile/detailCardModel';
import { makeOrderDeleteHandler } from './orderDeleteAction';
import { canDeleteOrderForUser } from './orderDeleteVisibility';
import { makeRestoreHandler } from './orderRestoreAction';
import { showMdfOrderConflictModal } from '../../utils/mdfOrderConflictModal';
import { DeletedOrderCard } from './DeletedOrderCard';
import { buildDeletedOrderCardModel } from './deletedOrderCard';
import type { OrderDto } from "../../api/types/orderApi.types";
import {
  applyOrderDetailColumnSettings,
  OrderDetailColumnSettingsButton,
  useOrderDetailColumnPreferences,
  type OrderDetailColumnDefinition,
} from "./components/tables/OrderDetailColumnSettings";
import { useCutDetailLastReady } from "./useCutDetailLastReady";
import { computeOrderBathFilmUsage } from "../cut/cutFilmUsage";
import { CUT_JOB_READY_EVENT, cutJobReadyAffects, readCutJobReadyEvent, subscribeCutJobReady } from "../cut/cutJobEvents";
import { buildOrderEditAddPaymentPath } from "./orderPaymentIntent";
import { OperationalPageHeader, useOperationalUi } from "../../ui-operational/OperationalPrimitives";
import { buildCutJobNameById, CutJobLinks } from "./CutJobLinks";
import { ORDER_FILM_COLUMN_WIDTH, OrderFilmStockCaption, orderFilmStockColumns, OrderSheetStockCaption, orderSheetStockColumns } from "../inventory/orderFilmStockColumns";
import { useOrderSheetStock } from "../inventory/useOrderSheetStock";
import { useOrderFilmStock } from "../inventory/useOrderFilmStock";
import { buildOrderFilmMaterialRows, buildOrderSheetMaterialRows } from "./orderMaterialsSummary";
import { resolveOrderShowHdfDetails } from "./orderShowHdfDetails";
import { useOrderDetailLiveState } from "./useOrderDetailLiveState";
import {
  isOrderDetailStatusRefreshDue,
  mergeOrderDetailStatusFreshness,
  shouldStopOrderDetailStatusRefresh,
} from "./orderDetailStatusRefresh";
import { BasisProjectLink } from "./components/BasisProjectLink";
import type { OrderHdfDetail } from "../../types/orders";
import { formatOrderRefreshSuccessMessage } from './orderRefresh';
import { useAuthCacheNamespace } from "../../query/authCacheNamespace";
import {
  createOrderShowPrimaryIdentity,
  getOrderShowBackendMode,
} from "../../query/orderPrimaryResource";
import { additionalRouteParams } from "../../query/orderListPrimaryResource";
import { ORDER_PRIMARY_HARD_STALE_TIME_MS } from "../../query/orderPrimaryFetchPolicy";
import { useOrderLifecycleCohort } from "../../performance/orderLifecycleCohortStore";
import {
  recordAppActivityRefreshTrigger,
  useAppActivitySnapshot,
} from "../../performance/appActivityCoordinator";
import {
  OrderLifecycleReadSurface,
  useCancelInactiveOrderQueriesOnDeactivate,
  useList,
  useOne,
  useOrderAsyncReadGuard,
  useOrderLifecycleReadActive,
  useShow,
} from "../../query/orderLifecycleQueries";
import { useWorkspaceCheckpointAdapter } from '../../workspace/workspaceCheckpointReact';
import { captureWorkspaceCheckpoint, readWorkspaceCheckpointAdapterState } from '../../workspace/workspaceCheckpointRegistry';
import {
  restoreWorkspaceDomCheckpoint,
} from '../../workspace/workspaceDomCheckpoint';
import { useWorkspaceDomCheckpointCapture } from '../../workspace/workspaceDomCheckpointReact';
import type { WorkspaceSerializableRecord } from '../../workspace/workspaceUiStateStore';
import {
  acquireWorkspaceOperationPin,
  runPageOwnedWorkspaceOperation,
} from '../../workspace/workspaceOperationPins';

type OrderInfoPanelKey = 'groups' | 'deadlines' | 'finance' | 'cut' | 'additional';
type OrderInfoTab = { key: string; panel: OrderInfoPanelKey | null; label: string; color: string; count?: number };
type OrderExcelExportMode = 'full' | 'without-prices';

// Display fields shared by legacy and backend-adapted primary reads. Other
// page fields retain their existing BaseRecord contract in this scoped change.
interface OrderShowDisplayRecord extends BaseRecord {
  client_name?: string | null;
  clientName?: string | null;
  material_name?: string | null;
  material_name_resolved?: string | null;
  headerMaterialName?: string | null;
}

type OrderShowClientRecord = Pick<OrderShowDisplayRecord, 'client_name' | 'clientName'>;

const productionPdfButtonStyle: CSSProperties = {
  minWidth: 40,
  minHeight: 40,
  background: 'rgba(82, 196, 26, 0.12)',
  borderColor: 'rgba(82, 196, 26, 0.36)',
  color: '#52c41a',
};

// «NewLine»: height of the compact order bar that replaces the head while it is scrolled away.
const WORKBENCH_ORDER_BAR_HEIGHT = 52;
// …and when its information does not fit in one row: half as tall again, the rest in the lower half.
const WORKBENCH_ORDER_BAR_TALL_HEIGHT = 78;
const WORKBENCH_DETAIL_COLUMN_SCALE = 1.4;
const WORKBENCH_SIDE_COLLAPSED_KEY = 'erp.orderShow.sideCollapsed';
const WORKBENCH_GROUP_TITLES: Record<string, string> = {
  detail_number: '№',
  area: 'Площадь',
  milling: 'Фрезеровка',
  hdf_parameter: 'ХДФ параметр',
  edge: 'Обкат',
  material: 'Материал',
  note: 'Примечание',
  price: 'Цена за м²',
  detail_cost: 'Сумма',
  film: 'Плёнка',
  production_status: 'Статус',
  doweling: 'Присадка',
  cut_job: 'Раскрой',
  bath_cut_job: 'Ванна',
  basis_project: 'Базис-проект',
  bazis_cut_sets: 'Базис-раскрой',
};

const orderInfoTabs: Array<{ key: OrderInfoPanelKey; label: string; color: string }> = [
  { key: 'groups', label: 'Группы заказа', color: '#722ed1' },
  { key: 'deadlines', label: 'Дедлайны', color: '#1677ff' },
  { key: 'finance', label: 'Финансы', color: '#faad14' },
  { key: 'cut', label: 'Раскрой', color: '#13c2c2' },
  { key: 'additional', label: 'Дополнительная информация', color: 'var(--app-text-muted)' },
];

const ORDER_DETAIL_SHOW_DIMENSION_COLUMN_WIDTH = 48.6;
const ORDER_DETAIL_SHOW_QUANTITY_COLUMN_WIDTH = 42.525;
const ORDER_DETAIL_SHOW_EDGE_COLUMN_WIDTH = 45.9;
const ORDER_DETAIL_SHOW_NOTE_COLUMN_WIDTH = 96;
const ORDER_DETAIL_SHOW_DETAIL_COST_COLUMN_WIDTH = 81.25;
const ORDER_DETAIL_SHOW_BASIS_PROJECT_COLUMN_WIDTH = 96;
const ORDER_DETAIL_SHOW_BAZIS_CUT_COLUMN_WIDTH = 104;
const ORDER_DETAIL_SHOW_HDF_COLUMN_WIDTH = 86;
const ORDER_SHOW_COMPACT_HEADER_STICKY_HEIGHT = 40;
const ORDER_SHOW_COMPACT_HEADER_TALL_HEIGHT = 60;
const ORDER_DETAIL_STATUS_REFRESH_MS = 15_000;
const ORDER_CUT_ISSUES_REFRESH_MS = 60_000;
const EMPTY_DETAIL_PRODUCTION_STATUS_MAP = new Map<number, number | null>();
const ORDER_SHOW_SORT_COLLATOR = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });

type OrderShowHdfDisplay = {
  heightMm: number | null;
  widthMm: number | null;
  quantity: number | null;
  areaM2: number;
  status: string;
  isStale: boolean;
};

const ORDER_SHOW_HDF_STATUS_LABELS: Record<string, string> = {
  ok: 'ХДФ',
  too_narrow: 'Узкая деталь',
  config_missing: 'нет настр.',
  source_changed: 'деталь изм.',
};

function buildOrderShowHdfDisplayBySourceDetailId(
  hdfDetails: readonly OrderHdfDetail[],
): Map<number, OrderShowHdfDisplay> {
  const bySourceDetailId = new Map<number, OrderShowHdfDisplay>();
  hdfDetails.forEach((detail) => {
    const sourceDetailId = orderShowPositiveSafeInteger(
      detail.source_order_detail_id ?? detail.source_order_detail_id_snapshot,
    );
    if (!sourceDetailId) return;
    const display: OrderShowHdfDisplay = {
      heightMm: orderShowNullableFiniteNumber(detail.hdf_height_mm),
      widthMm: orderShowNullableFiniteNumber(detail.hdf_width_mm),
      quantity: orderShowNullableFiniteNumber(detail.quantity),
      areaM2: orderShowFiniteNumber(detail.area_m2),
      status: detail.status,
      isStale: detail.is_stale === true,
    };
    const current = bySourceDetailId.get(sourceDetailId);
    if (!current || orderShowHdfRank(display) > orderShowHdfRank(current)) {
      bySourceDetailId.set(sourceDetailId, display);
    }
  });
  return bySourceDetailId;
}

function getOrderShowHdfDisplay(
  bySourceDetailId: ReadonlyMap<number, OrderShowHdfDisplay>,
  detail: any,
): OrderShowHdfDisplay | null {
  const detailId = orderShowPositiveSafeInteger(detail?.detail_id);
  return detailId ? bySourceDetailId.get(detailId) ?? null : null;
}

function orderShowHdfRank(display: OrderShowHdfDisplay): number {
  if (display.status === 'ok' && !display.isStale) return 4;
  if (!display.isStale && display.status === 'too_narrow') return 3;
  if (!display.isStale && display.status === 'config_missing') return 2;
  if (!display.isStale) return 1;
  return 0;
}

function orderShowPositiveSafeInteger(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function orderShowFiniteNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function orderShowNullableFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatOrderShowHdfDimension(value: number | null): string {
  if (value === null) return '—';
  return formatNumber(value, value % 1 === 0 ? 0 : 1);
}

/** The text of the HDF cell, as the cell below draws it; null for the empty cell. */
export function orderShowHdfCellText(display: OrderShowHdfDisplay | null, parameterMm: unknown): string | null {
  if (display?.status === 'ok' && !display.isStale && display.heightMm !== null && display.widthMm !== null) {
    const quantity = display.quantity === null ? '—' : formatNumber(display.quantity, display.quantity % 1 === 0 ? 0 : 1);
    return `${formatOrderShowHdfDimension(display.heightMm)}×${formatOrderShowHdfDimension(display.widthMm)}, ${quantity} шт.`;
  }
  if (display) return display.isStale ? 'устар.' : ORDER_SHOW_HDF_STATUS_LABELS[display.status] ?? display.status;
  const parameter = orderShowNullableFiniteNumber(parameterMm);
  return parameter === null ? null : `${formatNumber(parameter, parameter % 1 === 0 ? 0 : 2)} мм`;
}

function renderOrderShowHdfCell(
  display: OrderShowHdfDisplay | null,
  parameterMm: unknown,
): ReactNode {
  if (display?.status === 'ok' && !display.isStale && display.heightMm !== null && display.widthMm !== null) {
    const dimensions = `${formatOrderShowHdfDimension(display.heightMm)}×${formatOrderShowHdfDimension(display.widthMm)}`;
    const quantity = display.quantity === null
      ? '—'
      : formatNumber(display.quantity, display.quantity % 1 === 0 ? 0 : 1);
    return (
      <span className="order-detail-hdf-cell" title={`${dimensions}, ${quantity} шт., ${formatNumber(display.areaM2, 2)} м²`}>
        <span className="order-detail-hdf-cell__size">{dimensions}</span>
        <span className="order-detail-hdf-cell__qty">{quantity} шт.</span>
      </span>
    );
  }
  if (display) {
    const label = display.isStale ? 'устар.' : ORDER_SHOW_HDF_STATUS_LABELS[display.status] ?? display.status;
    return <span className="order-detail-hdf-cell order-detail-hdf-cell--status" title={label}>{label}</span>;
  }
  const parameter = orderShowNullableFiniteNumber(parameterMm);
  return parameter === null ? (
    <span className="order-detail-hdf-cell order-detail-hdf-cell--empty">—</span>
  ) : (
    <span className="order-detail-hdf-cell order-detail-hdf-cell--parameter" title={`Параметр ХДФ: ${formatNumber(parameter, 2)} мм`}>
      {formatNumber(parameter, parameter % 1 === 0 ? 0 : 2)} мм
    </span>
  );
}

function cncOrderCuttingSequenceStatusLabel(status: CncTelegramOrderCuttingSequence['completionStatus']): string {
  return status === 'completed' ? 'распилено' : 'не распилено';
}

type OrderShowStickyStyle = CSSProperties & {
  '--wb-order-sticky-top': string;
  '--wb-order-bar-height': string;
  '--order-show-sticky-top': string;
  '--order-show-compact-header-height': string;
  '--order-show-tabs-shell-height': string;
  '--order-show-details-toolbar-height': string;
  '--order-show-table-header-top': string;
};

type OrderShowActiveSorter = {
  key: string;
  order: 'ascend' | 'descend';
} | null;

function useMeasuredElementHeight<T extends HTMLElement>() {
  const [node, setNode] = useState<T | null>(null);
  const [height, setHeight] = useState(0);

  useEffect(() => {
    if (!node) {
      setHeight(0);
      return;
    }
    const measure = () => setHeight(node.getBoundingClientRect().height);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    return () => ro.disconnect();
  }, [node]);

  return [setNode, height, node] as const;
}

const ORDER_DETAIL_SHOW_COLUMN_DEFINITIONS: OrderDetailColumnDefinition[] = [
  { key: 'detail_number', label: '№', lockVisible: true, lockPosition: 'start' },
  { key: 'height', label: 'Высота' },
  { key: 'width', label: 'Ширина' },
  { key: 'quantity', label: 'Кол-во' },
  { key: 'area', label: 'м²' },
  { key: 'milling_type', label: 'Фрезеровка' },
  { key: 'hdf_parameter_override_mm', label: 'ХДФ параметр', defaultAfter: 'milling_type' },
  { key: 'edge_type', label: 'Обкат' },
  { key: 'material', label: 'Материал' },
  { key: 'note', label: 'Пр-е' },
  { key: 'milling_cost_per_sqm', label: 'Цена за кв.м.' },
  { key: 'detail_cost', label: 'Сумма' },
  { key: 'film', label: 'Пленка' },
  { key: 'production_status_id', label: 'Статус' },
  { key: 'doweling', label: 'Присадка', defaultAfter: 'production_status_id' },
  { key: 'cut_job', label: 'Раскрой' },
  { key: 'basis_project', label: 'Базис проект' },
  { key: 'bazis_cut_sets', label: 'Базис-раскрой' },
];

type DetailProductionStatusMeta = {
  name: string;
  color?: string | null;
};

const ORDER_DETAIL_STATUS_BADGE_STYLE: CSSProperties = {
  display: 'block',
  width: '100%',
  boxSizing: 'border-box',
  minHeight: 18,
  lineHeight: 1.1,
  padding: '1px 2px',
  border: '1px solid #91caff',
  borderRadius: 4,
  background: '#e6f4ff',
  color: '#0958d9',
  fontSize: 10,
  textAlign: 'center',
  whiteSpace: 'nowrap',
  overflowWrap: 'normal',
  wordBreak: 'normal',
  overflow: 'hidden',
  letterSpacing: 0,
  verticalAlign: 'middle',
};

const ORDER_DETAIL_STATUS_EMPTY_BADGE_STYLE: CSSProperties = {
  ...ORDER_DETAIL_STATUS_BADGE_STYLE,
  borderColor: 'var(--app-border)',
  background: 'var(--app-surface)',
  color: 'var(--app-text-muted)',
};

const ORDER_DETAIL_STATUS_TEXT_WIDTH_PX = 56;
const ORDER_DETAIL_STATUS_FONT_MAX_PX = 10;
const ORDER_DETAIL_STATUS_FONT_MIN_PX = 3.8;
const ORDER_DETAIL_STATUS_AVG_CHAR_WIDTH_EM = 0.52;

const fitOrderDetailStatusFontSize = (text: string): number => {
  const charCount = Math.max(Array.from(text.trim() || ' ').length, 1);
  const fitted = ORDER_DETAIL_STATUS_TEXT_WIDTH_PX / (charCount * ORDER_DETAIL_STATUS_AVG_CHAR_WIDTH_EM);
  const bounded = Math.max(
    ORDER_DETAIL_STATUS_FONT_MIN_PX,
    Math.min(ORDER_DETAIL_STATUS_FONT_MAX_PX, fitted),
  );
  return Math.floor(bounded * 10) / 10;
};

const getOrderDetailStatusBadgeStyle = (
  text: string,
  baseStyle: CSSProperties,
  statusColor?: string | null,
): CSSProperties => ({
  ...baseStyle,
  fontSize: fitOrderDetailStatusFontSize(text),
  ...(statusColor ? { borderColor: statusColor, color: statusColor } : null),
});

type DetailProductionStatusSnapshot = {
  detailId: number;
  productionStatusId: number | null;
};

const normalizeProductionStatusId = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

const areDetailProductionStatusMapsEqual = (
  left: ReadonlyMap<number, number | null>,
  right: ReadonlyMap<number, number | null>,
): boolean => {
  if (left.size !== right.size) return false;
  for (const [key, value] of left.entries()) {
    if (!right.has(key) || right.get(key) !== value) return false;
  }
  return true;
};

const ORDER_SHOW_LIVE_STATUS_VERSION = '__orderShowLiveStatusVersion';
const ORDER_SHOW_LIVE_CUT_VERSION = '__orderShowLiveCutVersion';
const ORDER_SHOW_LIVE_BATH_CUT_VERSION = '__orderShowLiveBathCutVersion';

const orderShowCutRefVersion = (ref: CutDetailLastReadyJobRef | undefined): string => (
  ref
    ? JSON.stringify([
        ref.cutJobId,
        ref.resultNo,
        ref.cutNumber,
        ref.name,
        ref.paramProfileId,
        ref.profileName,
        ref.profileIsActive,
      ])
    : ''
);

const unwrapOrderShowDetailRow = (row: any) =>
  row?.kind === 'detail'
    ? row.detail
    : row?.kind === 'separator' || row?.kind === 'summary'
      ? null
      : row;

const compareOrderShowNumbers = (left: unknown, right: unknown): number =>
  (Number(left) || 0) - (Number(right) || 0);

const compareOrderShowText = (left: unknown, right: unknown): number =>
  ORDER_SHOW_SORT_COLLATOR.compare(
    left === null || left === undefined ? '' : String(left).trim(),
    right === null || right === undefined ? '' : String(right).trim(),
  );

const orderShowBasisProjectSortValue = (detail: any): string => {
  const projects = detail?.bazis_projects ?? [];
  return String(detail?.basis_project || projects[0]?.name || '').trim();
};

const orderShowBazisCutSortValue = (detail: any): string => {
  const cutSets = detail?.bazis_cut_sets ?? [];
  return cutSets
    .map((cutSet: any) => cutSet?.name || (cutSet?.bazisCutSetId ? `БР-${cutSet.bazisCutSetId}` : ''))
    .filter(Boolean)
    .join(', ');
};

/** «Переделка» and other changes made elsewhere: retry interval while the card is behind the live order version. */
const ORDER_VERSION_CATCH_UP_RETRY_MS = 5000;

const OrderDetailProductionStatusTag = memo(function OrderDetailProductionStatusTag({
  statusId,
  name,
  statusesById,
  loading,
  round,
}: {
  statusId?: number | null;
  name?: string | null;
  statusesById: Map<number, DetailProductionStatusMeta>;
  loading: boolean;
  /** «Переделка»: production round of the detail — «Распилен ·2». */
  round?: number | null;
}) {
  if (statusId === null || statusId === undefined) {
    const text = 'Не назначен';
    return (
      <span className="order-detail-status-badge" title={text} style={getOrderDetailStatusBadgeStyle(text, ORDER_DETAIL_STATUS_EMPTY_BADGE_STYLE)}>
        {text}
      </span>
    );
  }

  const statusMeta = statusesById.get(statusId);
  const directName = typeof name === 'string' ? name.trim() : '';
  const label = directName || statusMeta?.name || '';

  if (!label && loading) {
    const text = '...';
    return (
      <span className="order-detail-status-badge" title={text} style={getOrderDetailStatusBadgeStyle(text, ORDER_DETAIL_STATUS_BADGE_STYLE)}>
        {text}
      </span>
    );
  }

  const text = withRoundSuffix(label || `ID: ${statusId}`, round);
  const statusColor = statusMeta?.color;

  return (
    <span
      className="order-detail-status-badge"
      title={text}
      style={getOrderDetailStatusBadgeStyle(text, ORDER_DETAIL_STATUS_BADGE_STYLE, statusColor)}
    >
      {text}
    </span>
  );
});

const OrderShowDetailHeaderCell = (props: any) => (
  <th
    {...props}
    style={{ ...props.style, padding: '2px 4px', fontSize: '70%', textAlign: 'center' }}
  />
);

const OrderShowDetailBodyCell = forwardRef<
  HTMLTableCellElement,
  React.TdHTMLAttributes<HTMLTableCellElement>
>(({ onMouseEnter: _onMouseEnter, onMouseLeave: _onMouseLeave, style, ...props }, ref) => (
  <td ref={ref} {...props} style={{ ...style, padding: '2px 4px', fontSize: '80%' }} />
));
OrderShowDetailBodyCell.displayName = 'OrderShowDetailBodyCell';

const ORDER_SHOW_DETAIL_TABLE_COMPONENTS = {
  header: { cell: OrderShowDetailHeaderCell },
  body: { cell: OrderShowDetailBodyCell },
};

type OrderShowColumnRenderer = (value: any, row: any, index: number) => React.ReactNode;

interface OrderShowColumnRuntime {
  renderByKey: Map<React.Key, OrderShowColumnRenderer | undefined>;
  onCellByKey: Map<React.Key, ((row: any, index: number) => any) | undefined>;
  shouldUpdateByKey: Map<React.Key, ((row: any, previousRow: any) => boolean) | undefined>;
}

function useStableOrderShowColumns(
  columns: ColumnsType<any>,
  runtimeVersion: string,
): ColumnsType<any> {
  const runtimeRef = useRef<OrderShowColumnRuntime | null>(null);
  if (!runtimeRef.current) {
    runtimeRef.current = {
      renderByKey: new Map(),
      onCellByKey: new Map(),
      shouldUpdateByKey: new Map(),
    };
  }
  const runtime = runtimeRef.current;
  runtime.renderByKey = new Map(columns.map((column: any) => [column.key, column.render]));
  runtime.onCellByKey = new Map(columns.map((column: any) => [column.key, column.onCell]));
  runtime.shouldUpdateByKey = new Map(columns.map((column: any) => [
    column.key,
    column.shouldCellUpdate,
  ]));

  const structureKey = columns.map((column: any) => [
    String(column.key ?? ''),
    String(column.dataIndex ?? ''),
    String(column.width ?? ''),
    String(column.fixed ?? ''),
    String(column.align ?? ''),
    String(column.sortOrder ?? ''),
  ].join(':')).join('|');

  return useMemo(() => columns.map((column: any) => {
    const key = column.key ?? String(column.dataIndex);
    return {
      ...column,
      render: (value: any, row: any, index: number) =>
        runtime.renderByKey.get(key)?.(value, row, index) ?? value,
      onCell: (row: any, index: number) => runtime.onCellByKey.get(key)?.(row, index) ?? {},
      shouldCellUpdate: (row: any, previousRow: any) =>
        runtime.shouldUpdateByKey.get(key)?.(row, previousRow) ?? row !== previousRow,
    };
  }), [runtime, runtimeVersion, structureKey]);
}

interface MemoizedOrderShowTableProps extends React.ComponentProps<typeof Table> {
  renderVersion: string;
}

const MemoizedOrderShowTable = memo(
  ({ renderVersion: _renderVersion, ...props }: MemoizedOrderShowTableProps) => (
    <Table {...props} />
  ),
  (previous, current) => (
    previous.renderVersion === current.renderVersion
    && previous.dataSource === current.dataSource
    && previous.columns === current.columns
    && previous.components === current.components
    && previous.className === current.className
    && getTableStickyOffsetHeader(previous.sticky) === getTableStickyOffsetHeader(current.sticky)
  ),
);
MemoizedOrderShowTable.displayName = 'MemoizedOrderShowTable';

function createProjectMoveIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }

  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const modalConfirm = (content: string): Promise<boolean> =>
  new Promise((resolve) => {
    Modal.confirm({
      title: 'Подтверждение',
      content,
      okText: 'Восстановить',
      cancelText: 'Отмена',
      onOk: () => {
        resolve(true);
      },
      onCancel: () => {
        resolve(false);
      },
    });
  });

function readOrderInfoPanelCheckpoint(value: unknown): OrderInfoPanelKey | null {
  return typeof value === 'string' && orderInfoTabs.some((tab) => tab.key === value)
    ? value as OrderInfoPanelKey
    : null;
}

function readOrderShowSorterCheckpoint(value: unknown): OrderShowActiveSorter {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const sorter = value as { key?: unknown; order?: unknown };
  return typeof sorter.key === 'string'
    && (sorter.order === 'ascend' || sorter.order === 'descend')
    ? { key: sorter.key, order: sorter.order }
    : null;
}

function readPositiveIntegerArray(value: unknown): number[] {
  return Array.isArray(value)
    ? [...new Set(value.map(Number).filter((item) => Number.isSafeInteger(item) && item > 0))]
    : [];
}

function asWorkspaceRecord(value: unknown): WorkspaceSerializableRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as WorkspaceSerializableRecord
    : null;
}

// Table cells are memoized independently of capabilities. Subscribe only the number cell.
const CadFocus = createContext<((id: number) => void) | null>(null);
function CadPosition({ id, number }: { id: number; number: number }) {
  const focus = useContext(CadFocus);
  if (!focus) return <>{number}</>;
  return <Button type="link" size="small" style={{ height: 'auto', padding: 0 }}
    aria-label={`Открыть позицию ${number} в CAD`} title="Показать деталь в CAD"
    onDoubleClick={e => e.stopPropagation()}
    onClick={e => { e.stopPropagation(); focus(id); }}>{number}</Button>;
}

export const OrderShow: React.FC<IResourceComponentsProps> = () => {
  const navigate = useNavigate();
  const dataProvider = useDataProvider();
  const isOperational = useOperationalUi();
  const variant = useOptionalUiVariant()?.variant;
  const isWorkbench = variant === 'workbench';
  const tier = useDeviceTier();
  const isMobile = tier === 'phone';
  const cadDesktop = supportsCadEntry(variant) && tier === 'desktop';
  const [quickPaymentOpen, setQuickPaymentOpen] = useState(false);
  const { isActive: isWorkspaceTabActive } = useKeepAlive();
  const ordinaryReadActive = useOrderLifecycleReadActive();
  const { activationRevision, documentVisible } = useAppActivitySnapshot();
  useCancelInactiveOrderQueriesOnDeactivate();
  const { id: currentOrderId } = useParams();
  const location = useLocation();
  const tabKey = useWorkspaceTabKey(location.pathname);
  const restoredShowCheckpoint = useMemo(
    () => readWorkspaceCheckpointAdapterState(tabKey, 'order-show'),
    [tabKey],
  );
  const captureOrderShowDomCheckpoint = useWorkspaceDomCheckpointCapture(
    tabKey,
    asWorkspaceRecord(restoredShowCheckpoint?.dom),
  );
  const [searchParams] = useSearchParams();
  const highlightDetail = Number(searchParams.get('highlightDetail')) || null;
  const [activeInfoPanel, setActiveInfoPanel] = useState<OrderInfoPanelKey | null>(() => (
    readOrderInfoPanelCheckpoint(restoredShowCheckpoint?.activeInfoPanel)
  ));
  const [activeOperationalTab, setActiveOperationalTab] = useState(() => (
    typeof restoredShowCheckpoint?.activeOperationalTab === 'string'
      ? restoredShowCheckpoint.activeOperationalTab
      : 'overview'
  ));
  // «Переделка»: the start/extend command is a «⋯» menu item; the panel reports it and opens its form on request.
  const [reworkStartMenu, setReworkStartMenu] = useState<ReworkStartMenuAction | null>(null);
  const [reworkStartRequest, setReworkStartRequest] = useState(0);
  const [moveModalOpen, setMoveModalOpen] = useState(
    () => restoredShowCheckpoint?.moveModalOpen === true,
  );
  const [moveCandidatesState, setMoveCandidatesState] = useState<{
    scopeKey: string;
    value: ProjectDto[];
    loading: boolean;
    error: string | null;
  } | null>(null);
  const [moveSubmittingState, setMoveSubmittingState] = useState<{
    scopeKey: string;
    inFlight: boolean;
  } | null>(null);
  const [moveUiState, setMoveUiState] = useState<{
    scopeKey: string;
    targetProjectId?: number;
    createNew: boolean;
  } | null>(null);
  const [orderShowActiveSorter, setOrderShowActiveSorter] = useState<OrderShowActiveSorter>(() => (
    readOrderShowSorterCheckpoint(restoredShowCheckpoint?.activeSorter)
  ));
  const orderShowBackendMode = getOrderShowBackendMode(featureFlags.useBackendOrdersRead);
  const authCacheNamespace = useAuthCacheNamespace(orderShowBackendMode);
  const showAsyncReadGuard = useOrderAsyncReadGuard(`order-show:${currentOrderId ?? 'missing'}`);
  const showAsyncReadScopeKey = `${showAsyncReadGuard.authNamespace}|order:${currentOrderId ?? 'missing'}`;
  const [deletedOrderState, setDeletedOrderState] = useState<{
    scopeKey: string;
    value: OrderDto | null;
  } | null>(null);
  const deletedOrder = deletedOrderState?.scopeKey === showAsyncReadScopeKey
    ? deletedOrderState.value
    : null;
  const orderLifecycleCohort = useOrderLifecycleCohort();
  const { params: parsedRouteParams } = useParsed();
  const orderShowPrimaryIdentity = useMemo(
    () => createOrderShowPrimaryIdentity({
      orderId: currentOrderId ?? '',
      projectsEnabled: featureFlags.projects,
      authCacheNamespace,
      additionalParams: additionalRouteParams(parsedRouteParams ?? {}),
    }),
    [authCacheNamespace, currentOrderId, parsedRouteParams],
  );

  const { queryResult } = useShow<OrderShowDisplayRecord>({
    resource: orderShowPrimaryIdentity.resource,
    id: orderShowPrimaryIdentity.orderId,
    meta: orderShowPrimaryIdentity.meta,
    queryOptions: {
      staleTime: orderLifecycleCohort === 'treatment'
        ? ORDER_PRIMARY_HARD_STALE_TIME_MS
        : undefined,
    },
  });
  const { data, isLoading } = queryResult;

  const record = data?.data;
  const useBackendOrdersRead = featureFlags.useBackendOrdersRead;
  const orderRealtimeEnabled = featureFlags.orderRealtime && useBackendOrdersRead;
  const backendOrder = useBackendOrdersRead ? record?.__backendOrder : null;
  const labelsEnabled = featureFlags.labels && canAny(['labels.view', 'labels.generate']);
  const canManageOrderTrash = !featureFlags.useBackendPermissions || can('orders.delete');
  const canUpdateOrders = !featureFlags.useBackendPermissions || can('orders.update');
  const canExportOrders = !featureFlags.useBackendPermissions || can('orders.export');
  const { canViewFinancials } = useOrderFinancialVisibility();
  const canEditOrderContent = canUpdateOrders && canViewFinancials;
  const canCreatePayment = canViewFinancials && (!featureFlags.useBackendPermissions || can('payments.create'));
  const canViewReferences = !featureFlags.useBackendPermissions || can('references.view');
  const canViewProductionReferences = !featureFlags.useBackendPermissions || can('production.view');
  const canViewDoweling = !featureFlags.useBackendPermissions || can('doweling.view');
  const canViewEmployees = !featureFlags.useBackendPermissions || can('employees.view');
  const orderDetailShowColumnDefinitions = useMemo(
    () => filterOrderFinancialItems(ORDER_DETAIL_SHOW_COLUMN_DEFINITIONS, canViewFinancials),
    [canViewFinancials],
  );
  const orderDetailShowDefaultOrder = useMemo(
    () => orderDetailShowColumnDefinitions.map((definition) => definition.key),
    [orderDetailShowColumnDefinitions],
  );

  useEffect(() => {
    if (canViewFinancials) return;
    if (activeInfoPanel === 'finance') setActiveInfoPanel(null);
    if (activeOperationalTab === 'finance') setActiveOperationalTab('overview');
  }, [activeInfoPanel, activeOperationalTab, canViewFinancials]);
  const deletedOrderModel = deletedOrder ? buildDeletedOrderCardModel(deletedOrder) : null;
  const canRestore = canManageOrderTrash && featureFlags.useBackendOrdersWrite;
  const showTitle = deletedOrder
    ? `Заказ №${deletedOrder.header.orderName} (удалён)`
    : record?.order_name
      ? `Заказ ${record.order_name}`
      : 'Просмотр заказа';

  useEffect(() => {
    setDeletedOrderState({ scopeKey: showAsyncReadScopeKey, value: null });
  }, [currentOrderId, showAsyncReadScopeKey]);

  useEffect(() => {
    if (queryResult.data?.data) {
      setDeletedOrderState({ scopeKey: showAsyncReadScopeKey, value: null });
    }
  }, [queryResult.data, showAsyncReadScopeKey]);

  useEffect(() => {
    if (!ordinaryReadActive || !(featureFlags.useBackendOrdersRead && canManageOrderTrash)) {
      return;
    }
    if (!queryResult.isError || !currentOrderId) {
      return;
    }

    const err = queryResult.error;
    const isNotFound =
      isApiError(err, 'ORDER_NOT_FOUND') ||
      ((err as { status?: number } | null)?.status === 404);
    if (!isNotFound) {
      return;
    }

    const token = showAsyncReadGuard.capture();
    if (!token) return;
    const controller = new AbortController();
    let cancelled = false;

    void ordersApi
      .getById(Number(currentOrderId), {
        includeDeleted: true,
        signal: controller.signal,
      })
      .then((o) => {
        if (cancelled || !showAsyncReadGuard.isCurrent(token)) {
          return;
        }
        if (o.header.deleteFlag === true && o.header.orderId === Number(currentOrderId)) {
          setDeletedOrderState({ scopeKey: showAsyncReadScopeKey, value: o });
        }
      })
      .catch(() => {
        // keep the ordinary error state when deleted fallback is unavailable
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    canManageOrderTrash,
    currentOrderId,
    ordinaryReadActive,
    queryResult.error,
    queryResult.isError,
    showAsyncReadGuard.capture,
    showAsyncReadGuard.isCurrent,
    showAsyncReadScopeKey,
  ]);

  // The workspace tab shows only the user-facing order name, never its database id.
  const setTabTitle = useTabStore((s) => s.setTabTitle);
  useEffect(() => {
    if (record?.order_name) {
      setTabTitle(tabKey, resolveOrderTabLabel(record.order_name));
    }
  }, [record?.order_name, setTabTitle, tabKey]);

  const { data: clientData, isLoading: clientLoading } = useOne<OrderShowClientRecord>({
    resource: "clients",
    id: record?.client_id,
    queryOptions: {
      enabled: !!record?.client_id,
    },
  });

  const resolvedClientName = resolveOrderExportClientName(record, backendOrder, clientData?.data);
  const exportClient = toOrderExportClient(resolvedClientName);
  const isClientResolving = !!record?.client_id && !resolvedClientName && clientLoading;
  const projectCode = typeof record?.project_code === 'string' ? record.project_code : null;
  const projectId =
    typeof record?.project_id === 'number' && Number.isFinite(record.project_id)
      ? record.project_id
      : null;
  const projectLabel = projectCode || '—';
  const moveCandidatesResourceScope = [
    'order-project-move-options',
    currentOrderId ?? 'missing',
    record?.client_id ?? 'missing',
    projectId ?? 'missing',
  ].join(':');
  const moveCandidatesReadGuard = useOrderAsyncReadGuard(moveCandidatesResourceScope);
  const moveCandidatesScopeKey = `${moveCandidatesReadGuard.authNamespace}|${moveCandidatesResourceScope}`;
  const moveCandidates = moveCandidatesState?.scopeKey === moveCandidatesScopeKey
    ? moveCandidatesState.value
    : [];
  const moveCandidatesLoading = moveCandidatesState?.scopeKey === moveCandidatesScopeKey
    && moveCandidatesState.loading;
  const moveCandidatesError = moveCandidatesState?.scopeKey === moveCandidatesScopeKey
    ? moveCandidatesState.error
    : null;
  const moveSubmitting = moveSubmittingState?.scopeKey === moveCandidatesScopeKey
    && moveSubmittingState.inFlight;
  const moveUi = moveUiState?.scopeKey === moveCandidatesScopeKey ? moveUiState : null;
  const moveTargetProjectId = moveUi?.targetProjectId;
  const moveCreateNew = moveUi?.createNew ?? false;
  const restoredMoveAppliedRef = useRef(false);

  useLayoutEffect(() => {
    if (!restoredMoveAppliedRef.current) {
      restoredMoveAppliedRef.current = true;
      const targetProjectId = Number(restoredShowCheckpoint?.moveTargetProjectId);
      setMoveUiState({
        scopeKey: moveCandidatesScopeKey,
        ...(Number.isSafeInteger(targetProjectId) && targetProjectId > 0
          ? { targetProjectId }
          : {}),
        createNew: restoredShowCheckpoint?.moveCreateNew === true,
      });
      return;
    }
    setMoveModalOpen(false);
    setMoveUiState({ scopeKey: moveCandidatesScopeKey, createNew: false });
  }, [moveCandidatesScopeKey, restoredShowCheckpoint]);

  useEffect(() => {
    if (!ordinaryReadActive || !featureFlags.projects || !moveModalOpen || !record?.client_id) {
      return;
    }

    const token = moveCandidatesReadGuard.capture();
    if (!token) return;
    const scopeKey = moveCandidatesScopeKey;
    const clientId = record.client_id;
    let cancelled = false;

    const loadMoveCandidates = async () => {
      setMoveCandidatesState((current) => ({
        scopeKey,
        value: current?.scopeKey === scopeKey ? current.value : [],
        loading: true,
        error: null,
      }));
      try {
        const response = await projectsApi.list({ clientId });
        if (!cancelled && moveCandidatesReadGuard.isCurrent(token)) {
          setMoveCandidatesState({
            scopeKey,
            value: response.filter((candidate) => candidate.projectId !== projectId),
            loading: false,
            error: null,
          });
        }
      } catch (error) {
        if (!cancelled && moveCandidatesReadGuard.isCurrent(token)) {
          setMoveCandidatesState((current) => ({
            scopeKey,
            value: current?.scopeKey === scopeKey ? current.value : [],
            loading: false,
            error: error instanceof Error ? error.message : 'Не удалось загрузить проекты',
          }));
        }
      } finally {
        if (!cancelled && moveCandidatesReadGuard.isCurrent(token)) {
          setMoveCandidatesState((current) => current?.scopeKey === scopeKey
            ? { ...current, loading: false }
            : current);
        }
      }
    };

    void loadMoveCandidates();

    return () => {
      cancelled = true;
    };
  }, [
    moveCandidatesReadGuard.capture,
    moveCandidatesReadGuard.isCurrent,
    moveCandidatesScopeKey,
    moveModalOpen,
    ordinaryReadActive,
    projectId,
    record?.client_id,
  ]);

  const moveProjectOptions = useMemo(
    () =>
      moveCandidates.map((candidate) => ({
        value: candidate.projectId,
        label: `${candidate.code} — ${candidate.name}`,
      })),
    [moveCandidates],
  );

  // Загрузка деталей заказа
  const {
    data: detailsData,
    dataUpdatedAt: detailsDataUpdatedAt,
    isLoading: detailsLoading,
    isError: detailsError,
    refetch: refetchDetails,
  } = useList({
    resource: "order_details",
    // Money through Hasura `financials` (access groups «финансы»): only where this path shows it.
    meta: { financials: true },
    filters: [
      {
        field: "order_id",
        operator: "eq",
        value: record?.order_id,
      },
    ],
    pagination: { pageSize: 1000 },
    queryOptions: {
      enabled: !!record?.order_id && !useBackendOrdersRead,
    },
  });

  // SP3: server-resolved per-detail material name = COALESCE(sheet name, material
  // name) from order_details_view. Additive Hasura-mode fetch; an empty/untracked
  // view falls back to the materials map → legacy display unchanged.
  const { data: detailNamesData } = useList({
    resource: "order_details_view",
    filters: [{ field: "order_id", operator: "eq", value: record?.order_id }],
    pagination: { pageSize: 1000 },
    meta: { fields: ["detail_id", "material_name"] },
    queryOptions: {
      enabled: !!record?.order_id && !useBackendOrdersRead && featureFlags.sheetMaterialsReads,
    },
  });
  const resolvedNameByDetailId = useMemo(() => {
    const map = new Map<number, string | null>();
    (detailNamesData?.data || []).forEach((row: any) => {
      if (row?.detail_id != null) map.set(row.detail_id, row.material_name ?? null);
    });
    return map;
  }, [detailNamesData]);

  const rawDetails = (
    backendOrder?.details ??
    (detailsData?.data || []).sort((a, b) => (a.detail_number || 0) - (b.detail_number || 0))
  );
  const [legacyBazisMembershipState, setLegacyBazisMembershipState] = useState<{
    scopeKey: string;
    value: Map<number, Array<{
      bazisCutSetId: number;
      name: string;
    }>>;
  } | null>(null);
  const legacyBazisCutSetsByDetailId = useMemo(
    () => legacyBazisMembershipState?.scopeKey === showAsyncReadScopeKey
      ? legacyBazisMembershipState.value
      : new Map<number, Array<{ bazisCutSetId: number; name: string }>>(),
    [legacyBazisMembershipState, showAsyncReadScopeKey],
  );
  useEffect(() => {
    let cancelled = false;
    const orderId = Number(record?.order_id);
    if (!ordinaryReadActive) {
      return () => { cancelled = true; };
    }
    if (
      !featureFlags.bazisCut
      || useBackendOrdersRead
      || !Number.isInteger(orderId)
      || orderId <= 0
    ) {
      setLegacyBazisMembershipState({ scopeKey: showAsyncReadScopeKey, value: new Map() });
      return () => { cancelled = true; };
    }
    const token = showAsyncReadGuard.capture();
    if (!token) return () => { cancelled = true; };
    void bazisCutApi.orderMemberships(orderId).then((response) => {
      if (cancelled || !showAsyncReadGuard.isCurrent(token)) return;
      setLegacyBazisMembershipState({
        scopeKey: showAsyncReadScopeKey,
        value: new Map(response.details.map((detail) => [detail.detailId, detail.bazisCutSets])),
      });
    }).catch(() => {
      if (!cancelled && showAsyncReadGuard.isCurrent(token)) {
        setLegacyBazisMembershipState({ scopeKey: showAsyncReadScopeKey, value: new Map() });
      }
    });
    return () => { cancelled = true; };
  }, [
    ordinaryReadActive,
    record?.order_id,
    showAsyncReadGuard.capture,
    showAsyncReadGuard.isCurrent,
    showAsyncReadScopeKey,
    useBackendOrdersRead,
  ]);
  const details = useMemo(() => {
    if (useBackendOrdersRead) return rawDetails;
    return rawDetails.map((detail: any) => ({
      ...detail,
      bazis_cut_sets: legacyBazisCutSetsByDetailId.get(Number(detail.detail_id)) ?? [],
    }));
  }, [legacyBazisCutSetsByDetailId, rawDetails, useBackendOrdersRead]);
  const hdfDetails = useMemo(
    () => resolveOrderShowHdfDetails(backendOrder),
    [backendOrder],
  );
  const hdfDetailBySourceDetailId = useMemo(
    () => buildOrderShowHdfDisplayBySourceDetailId(hdfDetails),
    [hdfDetails],
  );
  const showLoading = shouldShowOrderLoading({
    orderLoading: isLoading,
    detailsLoading,
    useBackendOrdersRead,
  });
  const hasOrderShowData = Boolean(record || deletedOrderModel);
  const orderShowLoading = deriveOrderProgressiveLoadingState({
    hasPrimaryData: hasOrderShowData,
    primaryPending: showLoading,
    primaryFetching: queryResult.isFetching,
    sectionPending: !useBackendOrdersRead && detailsLoading,
  });
  const [liveDetailProductionStatusState, setLiveDetailProductionStatusState] = useState<{
    scopeKey: string;
    value: Map<number, number | null>;
  } | null>(null);
  const liveDetailProductionStatusById = liveDetailProductionStatusState?.scopeKey === showAsyncReadScopeKey
    ? liveDetailProductionStatusState.value
    : EMPTY_DETAIL_PRODUCTION_STATUS_MAP;
  const liveDetailProductionStatusByIdRef = useRef(liveDetailProductionStatusById);
  const detailStatusPollInFlightRef = useRef(false);
  const detailStatusLastSuccessfulAtRef = useRef(0);
  const detailStatusPollingStoppedOrderIdRef = useRef<number | null>(null);
  const handledActivityRevisionRef = useRef(activationRevision);
  const detailProductionStatusBaseById = useMemo(() => {
    const map = new Map<number, number | null>();
    (details || []).forEach((detail: any) => {
      const detailId = Number(detail?.detail_id);
      if (!Number.isInteger(detailId) || detailId <= 0) return;
      map.set(detailId, normalizeProductionStatusId(detail.production_status_id));
    });
    return map;
  }, [details]);
  const detailStatusBaselineUpdatedAt = useBackendOrdersRead
    ? queryResult.dataUpdatedAt
    : detailsDataUpdatedAt;
  const orderDetailLiveState = useOrderDetailLiveState({
    enabled: orderRealtimeEnabled,
    active: isWorkspaceTabActive,
    authScopeKey: authCacheNamespace,
    orderId: record?.order_id,
  });
  // The live snapshot carries orders.version: a newer one than the card shows means the order itself
  // changed elsewhere (e.g. «Переделка» from another tab) — re-read the card once per such version.
  const liveOrderVersion = orderDetailLiveState.loaded ? orderDetailLiveState.orderVersion : null;
  const shownOrderVersion = Number(record?.version ?? backendOrder?.version);
  const refetchOrderShowRef = useRef(queryResult.refetch);
  refetchOrderShowRef.current = queryResult.refetch;
  // Stage letters come from the order projection: the header re-reads the order after a detail stage change.
  const refreshOrderShow = useCallback(() => { void refetchOrderShowRef.current(); }, []);
  const orderVersionCatchUpRef = useRef<OrderVersionCatchUp | null>(null);
  useEffect(() => {
    // One read at a time; a failed read (or an older answer) is retried after ORDER_VERSION_CATCH_UP_RETRY_MS.
    const catchUp = createOrderVersionCatchUp({
      refetch: () => refetchOrderShowRef.current(),
      retryMs: ORDER_VERSION_CATCH_UP_RETRY_MS,
    });
    orderVersionCatchUpRef.current = catchUp;
    return () => {
      catchUp.dispose();
      if (orderVersionCatchUpRef.current === catchUp) orderVersionCatchUpRef.current = null;
    };
  }, [record?.order_id]);
  // Only a visible, active card with its lifecycle gate open catches up (a manual refetch bypasses `enabled`).
  const orderVersionCatchUpActive = isWorkspaceTabActive && documentVisible && ordinaryReadActive;
  useEffect(() => {
    orderVersionCatchUpRef.current?.setActive(orderVersionCatchUpActive);
  }, [orderVersionCatchUpActive, record?.order_id]);
  useEffect(() => {
    orderVersionCatchUpRef.current?.update(liveOrderVersion, Number.isFinite(shownOrderVersion) ? shownOrderVersion : null);
  }, [liveOrderVersion, shownOrderVersion]);
  const detailProductionStatusBaseByIdRef = useRef(detailProductionStatusBaseById);
  const currentDetailProductionStatusById = useMemo(() => {
    const map = new Map(detailProductionStatusBaseById);
    const liveStatuses = orderDetailLiveState.loaded
      ? orderDetailLiveState.statusByDetailId
      : liveDetailProductionStatusById;
    liveStatuses.forEach((statusId, detailId) => {
      if (map.has(detailId)) map.set(detailId, statusId);
    });
    return map;
  }, [detailProductionStatusBaseById, liveDetailProductionStatusById, orderDetailLiveState]);

  const detailsWithLiveProductionStatuses = useMemo(
    () => overlayDetailProductionStatuses(details, currentDetailProductionStatusById),
    [details, currentDetailProductionStatusById],
  );
  const productionSummaryDetailsLoaded = useBackendOrdersRead
    ? Array.isArray(backendOrder?.details)
    : Boolean(detailsData && !detailsError && detailsData.data.length === detailsData.total);

  useEffect(() => {
    liveDetailProductionStatusByIdRef.current = liveDetailProductionStatusById;
  }, [liveDetailProductionStatusById]);

  useEffect(() => {
    detailProductionStatusBaseByIdRef.current = detailProductionStatusBaseById;
  }, [detailProductionStatusBaseById]);

  useEffect(() => {
    detailStatusLastSuccessfulAtRef.current = 0;
    detailStatusPollingStoppedOrderIdRef.current = null;
    setLiveDetailProductionStatusState({
      scopeKey: showAsyncReadScopeKey,
      value: new Map(),
    });
  }, [record?.order_id, showAsyncReadScopeKey]);

  useEffect(() => {
    if (detailProductionStatusBaseById.size === 0) return;
    detailStatusLastSuccessfulAtRef.current = mergeOrderDetailStatusFreshness(
      detailStatusLastSuccessfulAtRef.current,
      detailStatusBaselineUpdatedAt,
    );
  }, [detailProductionStatusBaseById.size, detailStatusBaselineUpdatedAt, showAsyncReadScopeKey]);

  const refreshLiveDetailProductionStatuses = useCallback(async () => {
    if (!ordinaryReadActive || orderRealtimeEnabled) return;
    const orderId = Number(record?.order_id);
    if (!Number.isInteger(orderId) || orderId <= 0) return;
    if (detailStatusPollingStoppedOrderIdRef.current === orderId) return;
    if (detailProductionStatusBaseByIdRef.current.size === 0) return;
    if (detailStatusPollInFlightRef.current) return;
    const token = showAsyncReadGuard.capture();
    if (!token) return;

    detailStatusPollInFlightRef.current = true;
    try {
      let snapshots: DetailProductionStatusSnapshot[] = [];

      if (useBackendOrdersRead) {
        const freshOrder = await ordersApi.getById(orderId);
        snapshots = freshOrder.details.map((detail) => ({
          detailId: detail.id,
          productionStatusId: normalizeProductionStatusId(detail.productionStatusId),
        }));
      } else {
        const result = await dataProvider().getList({
          resource: "order_details",
          // Money through Hasura `financials` (access groups «финансы»): only where this path shows it.
          meta: { financials: true },
          filters: [{ field: "order_id", operator: "eq", value: orderId }],
          pagination: { pageSize: 1000 },
          sorters: [{ field: "detail_id", order: "asc" }],
        });
        snapshots = (result.data || []).map((detail: any) => ({
          detailId: Number(detail.detail_id),
          productionStatusId: normalizeProductionStatusId(detail.production_status_id),
        }));
      }

      const baseStatuses = detailProductionStatusBaseByIdRef.current;
      const nextLiveStatuses = new Map<number, number | null>();
      snapshots.forEach((snapshot) => {
        if (!Number.isInteger(snapshot.detailId) || snapshot.detailId <= 0) return;
        if (!baseStatuses.has(snapshot.detailId)) return;
        if (baseStatuses.get(snapshot.detailId) !== snapshot.productionStatusId) {
          nextLiveStatuses.set(snapshot.detailId, snapshot.productionStatusId);
        }
      });

      if (showAsyncReadGuard.isCurrent(token)) {
        detailStatusLastSuccessfulAtRef.current = Date.now();
        if (!areDetailProductionStatusMapsEqual(liveDetailProductionStatusByIdRef.current, nextLiveStatuses)) {
          setLiveDetailProductionStatusState({
            scopeKey: showAsyncReadScopeKey,
            value: nextLiveStatuses,
          });
        }
      }
    } catch (error) {
      if (
        showAsyncReadGuard.isCurrent(token)
        && shouldStopOrderDetailStatusRefresh(error)
      ) {
        // The primary record can outlive its DB row in a kept-alive/restored
        // workspace tab. A confirmed 404 is terminal for this order: retrying
        // every 15 seconds only creates an endless stream of failed requests.
        detailStatusPollingStoppedOrderIdRef.current = orderId;
      }
      // Keep the last visible statuses. Transient failures can recover on the
      // next poll/focus event; a confirmed missing order stays stopped.
    } finally {
      detailStatusPollInFlightRef.current = false;
    }
  }, [
    dataProvider,
    orderRealtimeEnabled,
    ordinaryReadActive,
    record?.order_id,
    showAsyncReadGuard.capture,
    showAsyncReadGuard.isCurrent,
    showAsyncReadScopeKey,
    useBackendOrdersRead,
  ]);

  useEffect(() => {
    if (
      !ordinaryReadActive
      || orderRealtimeEnabled
      || !record?.order_id
      || typeof window === 'undefined'
      || !documentVisible
    ) {
      return undefined;
    }

    const refreshWhenVisible = () => {
      if (detailStatusPollInFlightRef.current) return;
      recordAppActivityRefreshTrigger();
      void refreshLiveDetailProductionStatuses();
    };
    const intervalId = window.setInterval(refreshWhenVisible, ORDER_DETAIL_STATUS_REFRESH_MS);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [documentVisible, orderRealtimeEnabled, ordinaryReadActive, record?.order_id, refreshLiveDetailProductionStatuses]);

  useEffect(() => {
    if (handledActivityRevisionRef.current === activationRevision) return;
    handledActivityRevisionRef.current = activationRevision;
    if (!ordinaryReadActive || orderRealtimeEnabled || !record?.order_id) return;
    if (!isOrderDetailStatusRefreshDue(
      detailStatusLastSuccessfulAtRef.current,
      ORDER_DETAIL_STATUS_REFRESH_MS,
    )) return;
    if (detailStatusPollInFlightRef.current) return;
    recordAppActivityRefreshTrigger();
    void refreshLiveDetailProductionStatuses();
  }, [activationRevision, orderRealtimeEnabled, ordinaryReadActive, record?.order_id, refreshLiveDetailProductionStatuses]);
  const workbenchChromeBottom = useWorkspaceChromeBottom();
  // the classic sticky stack stops under the same edge: in the shells with their own top bar the tabs' height alone hid it
  const workspaceTabsHeight = workbenchChromeBottom;
  // «Ход производства» по умолчанию свёрнут (на телефоне тоже — открывается по нажатию)
  const [workbenchFlowOpen, setWorkbenchFlowOpen] = useState(false);
  // «NewLine»: the right column can be folded to give the details table the full width (per browser).
  const [workbenchSideCollapsed, setWorkbenchSideCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem(WORKBENCH_SIDE_COLLAPSED_KEY) === '1';
    } catch {
      return false;
    }
  });
  const toggleWorkbenchSide = useCallback(() => {
    setWorkbenchSideCollapsed((collapsed) => {
      const next = !collapsed;
      try {
        window.localStorage.setItem(WORKBENCH_SIDE_COLLAPSED_KEY, next ? '1' : '0');
      } catch {
        // storage can be unavailable (private mode); the toggle still works for this page
      }
      return next;
    });
  }, []);
  const [workbenchHeadHidden, setWorkbenchHeadHidden] = useState(false);
  const [orderBarTwoRows, setOrderBarTwoRows] = useState(false);
  const workbenchBarHeight = orderBarTwoRows ? WORKBENCH_ORDER_BAR_TALL_HEIGHT : WORKBENCH_ORDER_BAR_HEIGHT;
  const compactHeaderHeight = orderBarTwoRows ? ORDER_SHOW_COMPACT_HEADER_TALL_HEIGHT : ORDER_SHOW_COMPACT_HEADER_STICKY_HEIGHT;
  // the customer-screen button of the bar is drawn here by the head's own control (one bridge per page)
  const [clientScreenBarSlot, setClientScreenBarSlot] = useState<HTMLElement | null>(null);
  const orderShowStickySentinelRef = useRef<HTMLDivElement>(null);
  const orderShowDetailsBlockRef = useRef<HTMLDivElement>(null);
  const orderShowSummaryTabsRef = useRef<HTMLDivElement>(null);
  const [orderShowTabsShellRef, orderShowTabsShellHeight] = useMeasuredElementHeight<HTMLDivElement>();
  const [orderShowDetailsToolbarRef, orderShowDetailsToolbarHeight] = useMeasuredElementHeight<HTMLDivElement>();
  const [orderShowStickyEnabled, setOrderShowStickyEnabled] = useState(false);
  const [orderShowSummaryStuck, setOrderShowSummaryStuck] = useState(false);
  const orderShowSummaryStuckRef = useRef(false);
  const orderShowExpandedSummaryHeightRef = useRef(0);
  const orderShowStickyStackMeasured = orderShowTabsShellHeight > 0 && orderShowDetailsToolbarHeight > 0;
  const orderShowTableHeaderTop = useMemo(() => (
    orderShowStickyEnabled && orderShowStickyStackMeasured
      ? Math.max(0, Math.ceil(
          workspaceTabsHeight +
          compactHeaderHeight +
          orderShowTabsShellHeight +
          orderShowDetailsToolbarHeight,
        ))
      : 0
  ), [
    compactHeaderHeight,
    orderShowDetailsToolbarHeight,
    orderShowStickyEnabled,
    orderShowStickyStackMeasured,
    orderShowTabsShellHeight,
    workspaceTabsHeight,
  ]);
  const orderShowStickyStyle = useMemo<OrderShowStickyStyle>(() => ({
    '--wb-order-sticky-top': `${workbenchChromeBottom}px`,
    '--wb-order-bar-height': `${workbenchBarHeight}px`,
    '--order-show-sticky-top': `${workspaceTabsHeight}px`,
    '--order-show-compact-header-height': `${compactHeaderHeight}px`,
    '--order-show-tabs-shell-height': `${orderShowTabsShellHeight}px`,
    '--order-show-details-toolbar-height': `${orderShowDetailsToolbarHeight}px`,
    '--order-show-table-header-top': `${orderShowTableHeaderTop}px`,
  }), [compactHeaderHeight, orderShowDetailsToolbarHeight, orderShowTableHeaderTop, orderShowTabsShellHeight, workbenchBarHeight, workbenchChromeBottom, workspaceTabsHeight]);
  const orderShowPageClassName = useMemo(() => [
    'order-show-page',
    isOperational ? 'order-show-page--operational' : '',
    isOperational && activeInfoPanel === 'cut' ? 'order-show-page--cut-active' : '',
    isOperational && activeInfoPanel === 'additional' ? 'order-show-page--additional-active' : '',
    orderShowStickyEnabled ? 'order-show-page--sticky-enabled' : '',
    isWorkbench ? 'order-show-page--workbench' : '',
    isWorkbench && activeInfoPanel ? 'order-show-page--workbench-section' : '',
    isWorkbench && workbenchSideCollapsed ? 'order-show-page--workbench-wide' : '',
  ].filter(Boolean).join(' '), [activeInfoPanel, isOperational, isWorkbench, orderShowStickyEnabled, workbenchSideCollapsed]);
  const orderShowDetailTableSticky = useMemo(() => {
    if (isWorkbench) {
      return workbenchChromeBottom > 0
        ? { offsetHeader: workbenchChromeBottom + workbenchBarHeight }
        : undefined;
    }
    return orderShowStickyEnabled && orderShowTableHeaderTop > 0
      ? { offsetHeader: orderShowTableHeaderTop }
      : undefined;
  }, [isWorkbench, orderShowStickyEnabled, orderShowTableHeaderTop, workbenchBarHeight, workbenchChromeBottom]);

  // «NewLine»: the compact bar appears once the page head has scrolled under the app chrome.
  useEffect(() => {
    if (!isWorkbench) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const head = orderShowStickySentinelRef.current?.parentElement?.querySelector('.wb-order-head__top');
      const next = head ? head.getBoundingClientRect().bottom < workbenchChromeBottom : false;
      setWorkbenchHeadHidden((prev) => (prev === next ? prev : next));
    };
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', schedule, { passive: true, capture: true });
    window.addEventListener('resize', schedule);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule, { capture: true });
      window.removeEventListener('resize', schedule);
    };
  }, [isWorkbench, record?.order_id, workbenchChromeBottom]);

  useEffect(() => {
    const update = () => {
      const block = orderShowDetailsBlockRef.current;
      const availableHeight = window.innerHeight - workspaceTabsHeight;
      // «NewLine» has its own compact bar; the legacy sticky stack stays off there.
      const next =
        !isWorkbench &&
        !isMobile &&
        details.length > 0 &&
        !!block &&
        block.scrollHeight > Math.max(320, availableHeight);
      setOrderShowStickyEnabled((prev) => (prev === next ? prev : next));
    };

    update();
    window.addEventListener('resize', update);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    if (orderShowDetailsBlockRef.current) ro?.observe(orderShowDetailsBlockRef.current);
    return () => {
      window.removeEventListener('resize', update);
      ro?.disconnect();
    };
  }, [details.length, isMobile, isWorkbench, workspaceTabsHeight]);

  useEffect(() => {
    const update = () => {
      if (!orderShowStickyEnabled) {
        orderShowExpandedSummaryHeightRef.current = 0;
      }
      const node = orderShowStickySentinelRef.current;
      const wrapper = orderShowSummaryTabsRef.current;
      const sentinelTop = node ? node.getBoundingClientRect().top : null;
      const currentHeight = wrapper ? wrapper.getBoundingClientRect().height : 0;
      const wasStuck = orderShowSummaryStuckRef.current;
      if (!wasStuck && currentHeight > 0) {
        orderShowExpandedSummaryHeightRef.current = currentHeight;
      }
      const next = resolveStickySummaryStuck({
        enabled: orderShowStickyEnabled,
        wasStuck,
        sentinelTop,
        stickyTop: workspaceTabsHeight,
        expandedHeight: orderShowExpandedSummaryHeightRef.current,
        currentHeight,
      });
      if (orderShowSummaryStuckRef.current !== next) {
        orderShowSummaryStuckRef.current = next;
        setOrderShowSummaryStuck(next);
      }
    };

    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [orderShowStickyEnabled, workspaceTabsHeight]);

  // Загрузка справочников для отображения названий
  const { data: millingTypesData } = useList({
    resource: "milling_types",
    pagination: { pageSize: 10000 },
    queryOptions: { enabled: canViewReferences },
  });

  const { data: edgeTypesData } = useList({
    resource: "edge_types",
    pagination: { pageSize: 10000 },
    queryOptions: { enabled: canViewReferences },
  });

  const { data: filmsData } = useList({
    resource: "films",
    pagination: { pageSize: 10000 },
    // Активные и неактивные: плёнка заказа могла стать объединённым дублем — её название всё равно нужно показать.
    filters: [{ field: "is_active", operator: "in", value: [true, false] }],
    queryOptions: { enabled: canViewReferences },
  });

  const { data: materialsData } = useList({
    resource: "materials",
    pagination: { pageSize: 10000 },
    queryOptions: { enabled: canViewReferences },
  });

  const { data: productionStatusesData, isLoading: productionStatusesLoading } = useList({
    resource: "production_statuses",
    pagination: { pageSize: 100 },
    filters: [{ field: "is_active", operator: "in", value: [true, false] }],
    sorters: [{ field: "sort_order", order: "asc" }, { field: "production_status_id", order: "asc" }],
    queryOptions: { enabled: canViewProductionReferences },
  });

  const { data: paymentTypesData } = useList({
    resource: "payment_types",
    pagination: { pageSize: 1000 },
    queryOptions: { enabled: canViewFinancials },
  });

  // Загрузка телефонов клиента для экспорта
  const { data: clientPhonesData } = useList({
    resource: "client_phones",
    filters: [
      { field: "client_id", operator: "eq", value: record?.client_id },
    ],
    pagination: { pageSize: 100 },
    queryOptions: {
      enabled: !!record?.client_id && canExportOrders,
    },
  });

  // Форматирование телефона клиента
  const formatPhone = (phone: string): string => {
    const digits = phone.replace(/\D/g, '');
    if (digits.length === 11) {
      return `8 ${digits.slice(1, 4)} ${digits.slice(4, 7)} ${digits.slice(7, 11)}`;
    } else if (digits.length === 10) {
      return `8 ${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6, 10)}`;
    }
    return phone;
  };

  const clientPhone = (() => {
    const phones = clientPhonesData?.data || [];
    const primary = phones.find((p: any) => p.is_primary) || phones[0];
    return primary?.phone_number ? formatPhone(primary.phone_number) : '';
  })();

  // «Отправить в WhatsApp» из меню «⋯»: меню грузится в фоне и не блокирует карточку.
  // Растёт, когда сервер ответил, что показанный получатель устарел: меню и телефоны перечитываются.
  const [orderSendRefresh, setOrderSendRefresh] = useState(0);
  const orderSendMenu = useOrderSendMenu(canExportOrders && (!featureFlags.useBackendPermissions || can('orders.view')), orderSendRefresh);
  // Телефоны клиента этого заказа — только когда клиенту вообще можно что-то отправить.
  const { contacts: orderClientContacts, onecContacts: orderClientOnecContacts, loading: orderClientContactsLoading } = useOrderClientContacts(
    Boolean(orderSendMenu?.enabled && orderSendMenu.client.forms.length > 0),
    Number(record?.order_id) || null, Number(record?.client_id) || null, orderSendRefresh,
  );
  const [orderSendBusy, setOrderSendBusy] = useState<ReadonlySet<string>>(() => new Set<string>());
  const handleOrderWhatsAppSend = (key: string, confirmAfterUnknown?: string) => {
    const parsed = parseOrderWhatsAppKey(key);
    const orderId = Number(record?.order_id);
    if (!parsed || !orderSendMenu || !Number.isFinite(orderId) || orderSendBusy.has(key)) return;
    const { targetLabel, formTitle } = describeOrderWhatsAppSend(orderSendMenu, parsed.target, parsed.form, orderClientContacts, orderClientOnecContacts);
    // Who sends: captured before the command, so a re-login while it runs cannot take over its result.
    const owner = currentOwner();
    // Выбранный телефон уходит вместе с меткой номера, который показало меню; выбора уже нет в списках — не отправляем.
    const target = withPhoneToken(parsed.target, orderSendMenu, orderClientContacts, orderClientOnecContacts);
    if (!target) { message.warning('Список получателей обновился — выберите получателя заново'); return; }
    setOrderSendBusy((keys) => new Set(keys).add(key));
    void runOrderSend({
      orderId,
      target,
      form: parsed.form,
      actorId: String(authSession.getUser()?.id ?? ''),
      targetLabel,
      formTitle,
      send: orderSendApi.send,
      confirmAfterUnknown,
      // The delivery runs in the background: the shell tracker follows it (also through an older
      // backend's endpoints) and shows a balloon when it ends. The owner was captured before the POST.
      onQueued: (queued) => { void announceWhatsAppSendQueued(queued.sendId, { kind: 'order_send', orderId }, owner); },
    })
      .then((result) => {
        if (!result) return;
        // The server refuses a repeat after an unknown outcome until the user confirms it explicitly.
        if (result.confirmUnknown) {
          const previous = result.confirmUnknown;
          Modal.confirm({
            title: 'Результат прежней отправки неизвестен',
            content: result.text,
            okText: 'Отправить ещё раз',
            cancelText: 'Не отправлять',
            onOk: () => handleOrderWhatsAppSend(key, previous.sendId),
          });
          return;
        }
        if (result.refreshRecipients) { invalidateOrderSendMenu(); setOrderSendRefresh((value) => value + 1); }
        message[result.type](result.text);
      })
      .finally(() => setOrderSendBusy((keys) => { const next = new Set(keys); next.delete(key); return next; }));
  };

  // Создаем lookup maps для быстрого поиска
  const millingTypesMap = useMemo(
    () => new Map(
      (millingTypesData?.data || []).map((item: any) => [item.milling_type_id, item.milling_type_name]),
    ),
    [millingTypesData],
  );
  const edgeTypesMap = useMemo(
    () => new Map(
      (edgeTypesData?.data || []).map((item: any) => [item.edge_type_id, item.edge_type_name]),
    ),
    [edgeTypesData],
  );
  const filmsMap = useMemo(
    () => new Map<number, string>(
      (filmsData?.data || []).map((item: any) => [item.film_id, item.film_name]),
    ),
    [filmsData],
  );
  const materialsMap = useMemo(
    () => new Map(
      (materialsData?.data || []).map((item: any) => [item.material_id, item.material_name]),
    ),
    [materialsData],
  );
  const productionStatusesById = useMemo(() => {
    const map = new Map<number, DetailProductionStatusMeta>();
    (productionStatusesData?.data || []).forEach((status: any) => {
      if (status?.production_status_id == null || typeof status.production_status_name !== 'string') {
        return;
      }
      map.set(status.production_status_id, {
        name: status.production_status_name,
        color: typeof status.color === 'string' && status.color.trim() ? status.color : null,
      });
    });
    return map;
  }, [productionStatusesData]);
  const paymentTypesMap = new Map(
    (paymentTypesData?.data || []).map((item: any) => [item.type_paid_id, item.type_paid_name])
  );

  // Phone-only detail cards (Task 8): thin closures over the SAME lookup maps
  // used by the desktop details table's «Фрезеровка»/«Материал» columns
  // (show.tsx:~665/~684) — no duplicated resolve logic.
  const detailCardLookups: DetailCardLookups = {
    millingNameOf: (d) => millingTypesMap.get((d as any).milling_type_id) || '—',
    materialNameOf: (d) => resolveDetailMaterialName(d, resolvedNameByDetailId, materialsMap) || '—',
    // The stage the table shows (a live stage command first), its name from the stage reference.
    stageNameOf: (d) => {
      const detailId = Number(d.detail_id);
      const statusId = Number.isInteger(detailId) && currentDetailProductionStatusById.has(detailId)
        ? normalizeProductionStatusId(currentDetailProductionStatusById.get(detailId))
        : normalizeProductionStatusId(d.production_status_id);
      if (statusId == null) return '';
      return productionStatusesById.get(statusId)?.name
        || (statusId === normalizeProductionStatusId(d.production_status_id) ? String(d.production_status_name ?? '') : '');
    },
  };

  // SP3: unique server-resolved display material names for the show header summary.
  const headerMaterialNames = useMemo(() => {
    const names: string[] = (details || [])
      .map((d: any) => resolveDetailMaterialName(d, resolvedNameByDetailId, materialsMap))
      .filter((v): v is string => Boolean(v));
    return Array.from(new Set(names));
  }, [details, resolvedNameByDetailId, materialsData]);
  // Header-only/no-details order: the order's own material (orders_view COALESCE
  // in Hasura mode / backend header COALESCE name).
  const headerMaterialName =
    resolveHeaderMaterialName(record) ??
    resolveHeaderMaterialName(backendOrder?.header) ??
    backendOrder?.header?.materialName ??
    null;

  // Ref для печати
  const printRef = useRef<HTMLDivElement>(null);

  // Состояние для экспорта
  const [activeExcelExport, setActiveExcelExport] = useState<OrderExcelExportMode | null>(null);
  const isExporting = activeExcelExport === 'full';
  const isPriceFreeExporting = activeExcelExport === 'without-prices';
  const isAnyExcelExporting = activeExcelExport !== null;
  const [isSnapshotExporting, setIsSnapshotExporting] = useState(false);

  useLayoutEffect(() => {
    setActiveExcelExport(null);
    setIsSnapshotExporting(false);
  }, [showAsyncReadScopeKey]);

  // Состояние для выбора деталей в раскрой
  const cutEnabled = featureFlags.useBackendCut && can('cut.manage');
  const bazisCutVisible = featureFlags.bazisCut;
  const bazisCutManage = can('cut.manage');
  const bazisCutLinkEnabled = bazisCutVisible && can('cut.view');
  const bazisProjectLinkEnabled = featureFlags.useBackendBazis && can('bazis.view');
  const cadOrderId = Number(record?.order_id);
  const cadVisible = cadDesktop && !deletedOrder && cadOrderId > 0 && cadOrderId === Number(currentOrderId)
    && can('orders.view') && can('cad.view');
  // A background read from the order card must never evict a cached CAD editor.
  const capabilities = useQuery(['cad-order-capabilities', getWorkspaceStateNamespace()], cadApi.capabilities, {
    enabled: cadVisible && ordinaryReadActive && isWorkspaceTabActive && can('cad.edit') && can('cut.view'),
    retry: false,
  });
  const cadPlanning = cadVisible && !capabilities.isError && canPlan(capabilities.data, can);
  const detailSelectionEnabled = cutEnabled || bazisCutVisible || cadPlanning;
  const cutDirty = useRef(false);
  const reportCutDirty = useCallback((dirty: boolean) => { cutDirty.current = dirty; }, []);
  const returnDom = useRef<WorkspaceSerializableRecord | null>(asWorkspaceRecord(restoredShowCheckpoint?.dom));
  const [cutSelectMode, setCutSelectMode] = useState(
    () => restoredShowCheckpoint?.cutSelectMode === true,
  );
  const [cutSelectedDetailIds, setCutSelectedDetailIds] = useState<number[]>(() => (
    readPositiveIntegerArray(restoredShowCheckpoint?.cutSelectedDetailIds)
  ));
  /** order_details.quantity per selected detail, for the AddToBazisCutModal refill path
   * (adding into an existing set on the new MDF engine) — that command needs each added
   * detail's ACTUAL quantity and must never default a missing one to 1. */
  const cutSelectedDetailQuantities = useMemo(() => {
    const map: Record<number, number> = {};
    for (const detail of details as any[]) {
      if (typeof detail.detail_id === 'number' && Number.isInteger(detail.quantity)) {
        map[detail.detail_id] = detail.quantity;
      }
    }
    return map;
  }, [details]);
  const [cutModalOpen, setCutModalOpen] = useState(
    () => restoredShowCheckpoint?.cutModalOpen === true,
  );
  const [bazisCutModalOpen, setBazisCutModalOpen] = useState(
    () => restoredShowCheckpoint?.bazisCutModalOpen === true,
  );

  useWorkspaceCheckpointAdapter(tabKey, 'order-show', {
    capture: () => ({
      activeInfoPanel,
      activeOperationalTab,
      activeSorter: orderShowActiveSorter,
      moveModalOpen,
      moveTargetProjectId: moveTargetProjectId ?? null,
      moveCreateNew,
      cutSelectMode,
      cutSelectedDetailIds,
      cutModalOpen,
      bazisCutModalOpen,
      dom: captureOrderShowDomCheckpoint(),
    }),
  });
  const waitForOrder = cadDesktop && (showLoading || !record);
  const inactiveOrder = cadDesktop && !isWorkspaceTabActive;
  useLayoutEffect(() => {
    if (inactiveOrder) {
      returnDom.current = captureOrderShowDomCheckpoint();
      return;
    }
    if (waitForOrder) return;
    const dom = returnDom.current;
    returnDom.current = null;
    return restoreWorkspaceDomCheckpoint(tabKey, dom);
  }, [captureOrderShowDomCheckpoint, inactiveOrder, tabKey, waitForOrder]);

  const openCad = useCallback((mode?: 'focus' | 'jobs', ids: number[] = []) => {
    if (!isWorkspaceTabActive || !cadVisible || !can('orders.view') || !can('cad.view')) return;
    if (cutDirty.current) {
      message.warning('Сначала сохраните или отмените ручные изменения раскроя.');
      return;
    }
    const rows = mode && cadPlanning && canPlan(capabilities.data, can) ? snapshotRows(details, ids) : null;
    if (mode && !rows) {
      message.warning('Проверьте выбранные позиции, размеры, тираж и листовой материал. Обновите заказ и повторите выбор.');
      return;
    }
    // A clean order can be evicted even while the workspace tab stays open.
    if (!captureWorkspaceCheckpoint(tabKey)) {
      message.warning('Не удалось запомнить состояние заказа. Повторите переход.');
      return;
    }
    returnDom.current = captureOrderShowDomCheckpoint();
    const state = mode && rows ? { cadTransfer: createTransfer({
      owner: getWorkspaceStateNamespace(), orderId: cadOrderId, mode, rows,
    }) } : undefined;
    navigate(`/cad/orders/${cadOrderId}`, { state });
  }, [cadOrderId, cadPlanning, cadVisible, capabilities.data, captureOrderShowDomCheckpoint, details, isWorkspaceTabActive, navigate, tabKey]);
  const focusCad = useCallback((id: number) => openCad('focus', [id]), [openCad]);


  const cutSelectionOrderIdRef = useRef(Number(currentOrderId) || null);
  useEffect(() => {
    const nextOrderId = Number(record?.order_id) || null;
    if (nextOrderId === null || cutSelectionOrderIdRef.current === nextOrderId) return;
    cutSelectionOrderIdRef.current = nextOrderId;
    setCutSelectMode(false);
    setCutSelectedDetailIds([]);
  }, [record?.order_id]);

  // Read-only «Раскрой» column gate (cut.view; distinct from the cut.manage
  // add-to-cut button gate above). Off ⇒ no fetch, no column (legacy behavior).
  const cutColumnEnabled = featureFlags.useBackendCut && can('cut.view');

  // Stable positive detail ids + a primitive key so the fetch effect does NOT
  // re-run on every rerender just because `details` is derived each render.
  const cutDetailIds = useMemo(
    () =>
      details
        .map((d: any) => d?.detail_id)
        .filter((id: unknown): id is number => Number.isInteger(id) && (id as number) > 0),
    [details],
  );
  const embeddedCutJobMaps = useMemo(() => buildCutJobLinkMapsFromDetails(details), [details]);
  const fetchedCutJobMaps = useCutDetailLastReady({
    enabled: cutColumnEnabled && !orderRealtimeEnabled,
    active: ordinaryReadActive,
    detailIds: cutDetailIds,
    embedded: embeddedCutJobMaps,
    orderId: record?.order_id,
    pollIntervalMs: ORDER_DETAIL_STATUS_REFRESH_MS,
  });
  const cutJobMaps = useMemo(
    () => {
      if (orderDetailLiveState.loaded) return orderDetailLiveState;
      if (orderRealtimeEnabled) return embeddedCutJobMaps;
      return fetchedCutJobMaps.loaded
        ? fetchedCutJobMaps
        : mergeCutJobLinkMaps(embeddedCutJobMaps, fetchedCutJobMaps);
    },
    [embeddedCutJobMaps, fetchedCutJobMaps, orderDetailLiveState, orderRealtimeEnabled],
  );
  const { cutJobByDetailId, bathCutJobByDetailId } = cutJobMaps;
  const { settings: showColumnSettings, loadSettings: loadShowColumnSettings, saveSettings: saveShowColumnSettings } = useOrderDetailColumnPreferences(
    'orderShow',
    orderDetailShowDefaultOrder,
    orderDetailShowColumnDefinitions,
  );
  const cutColumn = useOrderCutColumn({
    enabled: cutColumnEnabled && !isMobile && !showColumnSettings.hidden.includes('cut_job'),
    active: !(isWorkbench && activeInfoPanel)
      && (orderRealtimeEnabled || fetchedCutJobMaps.loaded || !!fetchedCutJobMaps.initialReadFailed),
    orderId: record?.order_id,
    details,
    latest: cutJobByDetailId,
  });
  const { visiblePlacements } = cutColumn;
  const latestReadyCutRefByJobId = useMemo(() => {
    const map = new Map<number, CutDetailLastReadyJobRef>();
    for (const ref of [...cutJobByDetailId.values(), ...bathCutJobByDetailId.values()]) {
      if (!map.has(ref.cutJobId)) map.set(ref.cutJobId, ref);
    }
    return map;
  }, [bathCutJobByDetailId, cutJobByDetailId]);
  // Jobs a detail's «Раскрой»/«Ванна» column points at right now (the «раскрой не актуален» alert above the list).
  const columnCutJobIds = useMemo(() => {
    const jobs = visiblePlacements ?? [...cutJobByDetailId.values()];
    return new Set([...jobs, ...bathCutJobByDetailId.values()].map((ref) => ref.cutJobId));
  }, [bathCutJobByDetailId, cutJobByDetailId, visiblePlacements]);
  const latestReadyCutJobIds = useMemo(
    () => [...new Set([...bathCutJobByDetailId.values()].map((ref) => ref.cutJobId))].sort((a, b) => a - b),
    [bathCutJobByDetailId],
  );
  const latestReadyCutJobIdsKey = latestReadyCutJobIds.join(',');
  const bathCutJobsReadGuard = useOrderAsyncReadGuard(
    `order-show-bath-jobs:${currentOrderId ?? 'missing'}:${latestReadyCutJobIdsKey}`,
  );
  const bathCutJobsScopeKey = `${bathCutJobsReadGuard.authNamespace}|order:${currentOrderId ?? 'missing'}|jobs:${latestReadyCutJobIdsKey}`;
  const [bathCutJobsState, setBathCutJobsState] = useState<{
    scopeKey: string;
    value: CutJobDto[];
  } | null>(null);
  const bathCutJobs = bathCutJobsState?.scopeKey === bathCutJobsScopeKey
    ? bathCutJobsState.value
    : [];
  const [bathCutJobsLoadingState, setBathCutJobsLoadingState] = useState<{
    scopeKey: string;
    value: boolean;
  } | null>(null);
  const bathCutJobsLoading = bathCutJobsLoadingState?.scopeKey === bathCutJobsScopeKey
    && bathCutJobsLoadingState.value;

  useEffect(() => {
    let cancelled = false;
    if (!ordinaryReadActive) {
      setBathCutJobsLoadingState({ scopeKey: bathCutJobsScopeKey, value: false });
      return () => {
        cancelled = true;
      };
    }
    if (!cutColumnEnabled || latestReadyCutJobIds.length === 0) {
      setBathCutJobsState({ scopeKey: bathCutJobsScopeKey, value: [] });
      setBathCutJobsLoadingState({ scopeKey: bathCutJobsScopeKey, value: false });
      return () => {
        cancelled = true;
      };
    }
    const token = bathCutJobsReadGuard.capture();
    if (!token) return () => { cancelled = true; };
    setBathCutJobsLoadingState({ scopeKey: bathCutJobsScopeKey, value: true });
    Promise.all(
      latestReadyCutJobIds.map(async (cutJobId) => {
        try {
          return await cutApi.get(cutJobId);
        } catch {
          return null;
        }
      }),
    ).then((jobs) => {
      if (!cancelled && bathCutJobsReadGuard.isCurrent(token)) {
        setBathCutJobsState({
          scopeKey: bathCutJobsScopeKey,
          value: jobs.filter((job): job is CutJobDto => job !== null),
        });
      }
    }).finally(() => {
      if (!cancelled && bathCutJobsReadGuard.isCurrent(token)) {
        setBathCutJobsLoadingState({ scopeKey: bathCutJobsScopeKey, value: false });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    cutColumnEnabled,
    latestReadyCutJobIds,
    latestReadyCutJobIdsKey,
    ordinaryReadActive,
    bathCutJobsReadGuard.capture,
    bathCutJobsReadGuard.isCurrent,
    bathCutJobsScopeKey,
  ]);

  // All distinct active cut jobs that contain details from THIS order (a detail
  // may be placed in several jobs — list them all). Same cut.view gate as the
  // column; powers the «Раскрой» sub-block in the additional-info panel.
  const [cutOrderJobsState, setCutOrderJobsState] = useState<{
    scopeKey: string;
    value: CutJobRef[];
  } | null>(null);
  const cutOrderJobs = cutOrderJobsState?.scopeKey === showAsyncReadScopeKey
    ? cutOrderJobsState.value
    : [];
  const [cutOrderIssuesState, setCutOrderIssuesState] = useState<{
    scopeKey: string;
    value: CutOrderJobIssues[];
  } | null>(null);
  const cutOrderIssues = cutOrderIssuesState?.scopeKey === showAsyncReadScopeKey
    ? cutOrderIssuesState.value
    : [];
  const [cncOrderCuttingSequencesState, setCncOrderCuttingSequencesState] = useState<{
    scopeKey: string;
    value: CncTelegramOrderCuttingSequence[];
  } | null>(null);
  const cncOrderCuttingSequences = cncOrderCuttingSequencesState?.scopeKey === showAsyncReadScopeKey
    ? cncOrderCuttingSequencesState.value
    : [];
  const refreshCutOrderJobs = useCallback(async (orderId?: number | null) => {
    if (!ordinaryReadActive) return;
    if (!cutColumnEnabled || !orderId) {
      setCutOrderJobsState({ scopeKey: showAsyncReadScopeKey, value: [] });
      return;
    }
    const token = showAsyncReadGuard.capture();
    if (!token) return;
    try {
      const res = await cutApi.listPlacements({ orderIds: [orderId] });
      if (showAsyncReadGuard.isCurrent(token)) {
        setCutOrderJobsState({ scopeKey: showAsyncReadScopeKey, value: res.jobs });
      }
    } catch {
      if (showAsyncReadGuard.isCurrent(token)) {
        setCutOrderJobsState({ scopeKey: showAsyncReadScopeKey, value: [] });
      }
    }
  }, [
    cutColumnEnabled,
    ordinaryReadActive,
    showAsyncReadGuard.capture,
    showAsyncReadGuard.isCurrent,
    showAsyncReadScopeKey,
  ]);

  const refreshCncOrderCuttingSequences = useCallback(async (orderId?: number | null) => {
    if (!ordinaryReadActive) return;
    if (!cutColumnEnabled || !orderId) {
      setCncOrderCuttingSequencesState({ scopeKey: showAsyncReadScopeKey, value: [] });
      return;
    }
    const token = showAsyncReadGuard.capture();
    if (!token) return;
    try {
      const res = await cncTelegramApi.orderCuttingSequences(orderId);
      if (showAsyncReadGuard.isCurrent(token)) {
        setCncOrderCuttingSequencesState({ scopeKey: showAsyncReadScopeKey, value: res.sequences });
      }
    } catch {
      if (showAsyncReadGuard.isCurrent(token)) {
        setCncOrderCuttingSequencesState({ scopeKey: showAsyncReadScopeKey, value: [] });
      }
    }
  }, [
    cutColumnEnabled,
    ordinaryReadActive,
    showAsyncReadGuard.capture,
    showAsyncReadGuard.isCurrent,
    showAsyncReadScopeKey,
  ]);

  useEffect(() => {
    void refreshCutOrderJobs(record?.order_id);
  }, [record?.order_id, refreshCutOrderJobs]);

  // «Раскрой не актуален»: re-read whenever the order's details change (deleted, resized, re-quantified, other
  // sheet material) or a cut becomes ready; only the latest request may write (a slower older one is dropped).
  const cutOrderIssuesSeq = useRef(0);
  const refreshCutOrderIssues = useCallback(async (orderId?: number | null) => {
    if (!ordinaryReadActive) return;
    const seq = ++cutOrderIssuesSeq.current;
    if (!cutColumnEnabled || !orderId) {
      setCutOrderIssuesState({ scopeKey: showAsyncReadScopeKey, value: [] });
      return;
    }
    const token = showAsyncReadGuard.capture();
    if (!token) return;
    // Advisory: a failed read shows no warning and never hides the cut list.
    const jobs = await cutApi.listOrderIssues(orderId).then((res) => res.jobs, () => [] as CutOrderJobIssues[]);
    if (seq === cutOrderIssuesSeq.current && showAsyncReadGuard.isCurrent(token)) {
      setCutOrderIssuesState({ scopeKey: showAsyncReadScopeKey, value: jobs });
    }
  }, [
    cutColumnEnabled,
    ordinaryReadActive,
    showAsyncReadGuard.capture,
    showAsyncReadGuard.isCurrent,
    showAsyncReadScopeKey,
  ]);
  const cutOrderIssuesDetailsKey = useMemo(() => orderCutIssuesDetailsKey(details), [details]);
  const cutOrderColumnRefsKey = useMemo(
    () => orderCutColumnRefsKey(cutJobByDetailId, bathCutJobByDetailId, visiblePlacements),
    [bathCutJobByDetailId, cutJobByDetailId, visiblePlacements],
  );
  useEffect(() => {
    void refreshCutOrderIssues(record?.order_id);
  }, [record?.order_id, refreshCutOrderIssues, cutOrderIssuesDetailsKey, cutOrderColumnRefsKey]);
  // Changes this card cannot see in its own details or columns — a cut recalculated anywhere (any tab or window), or
  // an older shared cut invalidated by a detail transfer in another order — are picked up by a cut-ready
  // subscription and a bounded poll while the card is visible.
  useEffect(() => {
    if (!ordinaryReadActive || !cutColumnEnabled || !record?.order_id || !documentVisible) return undefined;
    const orderId = record.order_id;
    return startOrderCutIssuesRefresh({
      refresh: () => { void refreshCutOrderIssues(orderId); },
      subscribe: subscribeCutJobReady,
      intervalMs: ORDER_CUT_ISSUES_REFRESH_MS,
    });
  }, [cutColumnEnabled, documentVisible, ordinaryReadActive, record?.order_id, refreshCutOrderIssues]);

  useEffect(() => {
    void refreshCncOrderCuttingSequences(record?.order_id);
  }, [record?.order_id, refreshCncOrderCuttingSequences]);

  useEffect(() => {
    if (!ordinaryReadActive || !cutColumnEnabled || typeof window === 'undefined') return undefined;
    const handler = (event: Event) => {
      const payload = readCutJobReadyEvent(event);
      if (!payload || !cutJobReadyAffects(payload, { detailIds: cutDetailIds, orderId: record?.order_id })) return;
      void refreshCutOrderJobs(record?.order_id);
      void refreshCncOrderCuttingSequences(record?.order_id);
    };
    window.addEventListener(CUT_JOB_READY_EVENT, handler);
    return () => {
      window.removeEventListener(CUT_JOB_READY_EVENT, handler);
    };
  }, [cutColumnEnabled, cutDetailIds, ordinaryReadActive, record?.order_id, refreshCutOrderJobs, refreshCncOrderCuttingSequences]);

  const bathFilmUsage = useMemo(
    () => computeOrderBathFilmUsage(
      details as any,
      bathCutJobs,
      filmsMap,
    ),
    [bathCutJobs, details, filmsMap],
  );
  const cutJobNameById = useMemo(() => buildCutJobNameById(bathCutJobs), [bathCutJobs]);
  // Остатки плёнки на складе — как во вкладке «Материалы» формы редактирования (тот же запрос и автообновление).
  const filmStock = useOrderFilmStock(record?.order_id == null ? null : Number(record.order_id));
  const sheetStock = useOrderSheetStock(record?.order_id == null ? null : Number(record.order_id));
  const orderFilmMaterialRows = useMemo(
    () => buildOrderFilmMaterialRows(details as any, bathFilmUsage, filmsMap),
    [bathFilmUsage, details, filmsMap],
  );
  const orderSheetMaterialRows = useMemo(
    () => buildOrderSheetMaterialRows(
      details as any,
      (detail) => resolveDetailMaterialName(detail, resolvedNameByDetailId, materialsMap),
      hdfDetails,
    ),
    [details, hdfDetails, resolvedNameByDetailId, materialsData],
  );

  // Detail grouping state (persisted per user+order; suppressed during cut selection).
  const groupingUserId = authSession.getUser()?.id ?? 'anon';
  const grouping = useDetailGrouping(groupingUserId, record?.order_id ?? 'new');

  useEffect(() => {
    if (!canViewFinancials && (grouping.state.field === 'price' || grouping.state.field === 'detail_cost')) grouping.setField(null);
  }, [canViewFinancials, grouping.setField, grouping.state.field]);

  // Active only when a field is chosen and separation is on (grouping stays
  // visible even during cut-select so users can select by group).
  const groupingActive = !!grouping.state.field && grouping.state.showSeparation;
  // Split into groups, the details show their checkboxes right away (no «Выделить детали для раскроя» click);
  // the mobile card list has no grouping and keeps the explicit toggle.
  const cutSelectionShown = cutSelectMode || (!isMobile && detailSelectionEnabled && groupingActive);

  // the selection is dropped when the checkboxes go away (not on the first render, before the grouping is read)
  const cutSelectionShownRef = useRef(cutSelectionShown);
  useEffect(() => {
    if (cutSelectionShownRef.current && !cutSelectionShown) setCutSelectedDetailIds([]);
    cutSelectionShownRef.current = cutSelectionShown;
  }, [cutSelectionShown]);

  const resolveGroupProductionStatusId = useCallback((detail: any): number | null => {
    const detailId = Number(detail?.detail_id);
    if (Number.isInteger(detailId) && currentDetailProductionStatusById.has(detailId)) {
      return normalizeProductionStatusId(currentDetailProductionStatusById.get(detailId));
    }
    return normalizeProductionStatusId(detail?.production_status_id);
  }, [currentDetailProductionStatusById]);

  const orderShowNumberGroupLabel = useCallback((value: unknown, digits = 0): string => {
    if (value === null || value === undefined || value === '') return '—';
    const num = Number(value);
    return Number.isFinite(num)
      ? num.toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits })
      : '—';
  }, []);

  const groupValueOf = useCallback((sample: any, field: GroupField): string | null | undefined => {
    switch (field) {
      case 'production_status':
        return productionStatusGroupKey(resolveGroupProductionStatusId(sample), sample?.production_round);
      case 'cut_job': return extractCutJobGroupValue(cutJobGroupRef(sample, field, cutJobByDetailId));
      case 'bath_cut_job': return extractCutJobGroupValue(cutJobGroupRef(sample, field, bathCutJobByDetailId));
      default:
        return undefined;
    }
  }, [bathCutJobByDetailId, cutJobByDetailId, resolveGroupProductionStatusId]);

  // Resolve a human-readable group label per field using the show page lookup maps.
  const groupLabelOf = useCallback((sample: any, field: GroupField) => {
    switch (field) {
      case 'detail_number': return orderShowNumberGroupLabel(sample.detail_number);
      case 'area': return `${orderShowNumberGroupLabel(sample.area, 2)} м²`;
      case 'milling': return millingTypesMap.get(sample.milling_type_id) || '—';
      case 'hdf_parameter': return orderShowNumberGroupLabel(sample.hdf_parameter_override_mm, 2);
      case 'edge': return edgeTypesMap.get(sample.edge_type_id) || '—';
      case 'material': return resolveDetailMaterialName(sample, resolvedNameByDetailId, materialsMap) || '—';
      case 'note': return (sample.note || '').trim() || '—';
      case 'price': return sample.milling_cost_per_sqm != null ? String(sample.milling_cost_per_sqm) : '—';
      case 'detail_cost': return orderShowNumberGroupLabel(sample.detail_cost);
      case 'film': return (sample.film_id != null ? filmsMap.get(sample.film_id) : '') || '—';
      case 'production_status': {
        const statusId = resolveGroupProductionStatusId(sample);
        if (statusId == null) return '—';
        const baseStatusId = normalizeProductionStatusId(sample.production_status_id);
        return withRoundSuffix(
          productionStatusesById.get(statusId)?.name
            || (statusId === baseStatusId ? sample.production_status_name : '')
            || String(statusId),
          sample.production_round,
        );
      }
      case 'doweling': return sample.doweling === true ? 'Присадка' : '—';
      case 'cut_job': return formatCutJobGroupLabel(cutJobGroupRef(sample, field, cutJobByDetailId));
      case 'bath_cut_job': return formatCutJobGroupLabel(cutJobGroupRef(sample, field, bathCutJobByDetailId));
      case 'basis_project': return formatBasisProjectGroupLabel(sample);
      case 'bazis_cut_sets': return formatBazisCutSetsGroupLabel(sample.bazis_cut_sets);
      default: return '—';
    }
  }, [
    bathCutJobByDetailId,
    cutJobByDetailId,
    edgeTypesMap,
    filmsMap,
    materialsMap,
    millingTypesMap,
    orderShowNumberGroupLabel,
    productionStatusesById,
    resolveGroupProductionStatusId,
    resolvedNameByDetailId,
  ]);

  const sortedDetails = useMemo(() => {
    if (!orderShowActiveSorter) return details;
    const direction = orderShowActiveSorter.order === 'descend' ? -1 : 1;
    const compare = (left: any, right: any): number => {
      switch (orderShowActiveSorter.key) {
        case 'detail_number':
          return compareOrderShowNumbers(left?.detail_number, right?.detail_number);
        case 'height':
          return compareOrderShowNumbers(left?.height, right?.height);
        case 'width':
          return compareOrderShowNumbers(left?.width, right?.width);
        case 'quantity':
          return compareOrderShowNumbers(left?.quantity, right?.quantity);
        case 'area':
          return compareOrderShowNumbers(left?.area, right?.area);
        case 'milling_type':
          return compareOrderShowText(
            millingTypesMap.get(left?.milling_type_id) || left?.milling_type_name,
            millingTypesMap.get(right?.milling_type_id) || right?.milling_type_name,
          );
        case 'edge_type':
          return compareOrderShowText(
            edgeTypesMap.get(left?.edge_type_id) || left?.edge_type_name,
            edgeTypesMap.get(right?.edge_type_id) || right?.edge_type_name,
          );
        case 'material':
          return compareOrderShowText(
            resolveDetailMaterialName(left, resolvedNameByDetailId, materialsMap),
            resolveDetailMaterialName(right, resolvedNameByDetailId, materialsMap),
          );
        case 'note':
          return compareOrderShowText(left?.note, right?.note);
        case 'milling_cost_per_sqm':
          return compareOrderShowNumbers(left?.milling_cost_per_sqm, right?.milling_cost_per_sqm);
        case 'detail_cost':
          return compareOrderShowNumbers(left?.detail_cost, right?.detail_cost);
        case 'film':
          return compareOrderShowText(
            left?.film_id ? filmsMap.get(left.film_id) : '',
            right?.film_id ? filmsMap.get(right.film_id) : '',
          );
        case 'production_status_id': {
          const leftId = Number(left?.detail_id);
          const rightId = Number(right?.detail_id);
          const leftStatusId = Number.isInteger(leftId) && currentDetailProductionStatusById.has(leftId)
            ? currentDetailProductionStatusById.get(leftId)
            : normalizeProductionStatusId(left?.production_status_id);
          const rightStatusId = Number.isInteger(rightId) && currentDetailProductionStatusById.has(rightId)
            ? currentDetailProductionStatusById.get(rightId)
            : normalizeProductionStatusId(right?.production_status_id);
          return compareOrderShowText(
            leftStatusId == null ? '' : productionStatusesById.get(leftStatusId)?.name || left?.production_status_name || leftStatusId,
            rightStatusId == null ? '' : productionStatusesById.get(rightStatusId)?.name || right?.production_status_name || rightStatusId,
          );
        }
        case 'doweling':
          return compareOrderShowNumbers(left?.doweling === true ? 1 : 0, right?.doweling === true ? 1 : 0);
        case 'cut_job':
          return compareOrderShowText(cutJobByDetailId.get(left?.detail_id)?.name, cutJobByDetailId.get(right?.detail_id)?.name);
        case 'bath_cut_job':
          return compareOrderShowText(bathCutJobByDetailId.get(left?.detail_id)?.name, bathCutJobByDetailId.get(right?.detail_id)?.name);
        case 'basis_project':
          return compareOrderShowText(orderShowBasisProjectSortValue(left), orderShowBasisProjectSortValue(right));
        case 'bazis_cut_sets':
          return compareOrderShowText(orderShowBazisCutSortValue(left), orderShowBazisCutSortValue(right));
        default:
          return 0;
      }
    };
    return [...details].sort((left, right) => {
      const primary = compare(left, right);
      const fallback = primary === 0 ? compareOrderShowNumbers(left?.detail_number, right?.detail_number) : primary;
      return fallback * direction;
    });
  }, [
    bathCutJobByDetailId,
    currentDetailProductionStatusById,
    cutJobByDetailId,
    details,
    edgeTypesMap,
    filmsMap,
    materialsMap,
    millingTypesMap,
    orderShowActiveSorter,
    productionStatusesById,
    resolvedNameByDetailId,
  ]);

  // Grouped (clustered + separators) only when active; otherwise sorted order.
  // During cut-select we include a leading separator so the first group also
  // gets a header checkbox. No explicit annotation: show.tsx does NOT import
  // OrderDetail; let TS infer.
  const groupedDataSource = useMemo(
    () => (groupingActive
      ? buildGroupedRows(sortedDetails, grouping.state.field!, { includeLeadingSeparator: cutSelectionShown || isWorkbench, groupValueOf, groupLabelOf })
      : sortedDetails),
    [groupingActive, sortedDetails, grouping.state.field, cutSelectionShown, groupValueOf, groupLabelOf, isWorkbench],
  );
  const orderShowLiveRowsRef = useRef<any[]>([]);
  const orderShowDetailsDataSource = useMemo(() => {
    const previousRows = orderShowLiveRowsRef.current;
    const previousDetailRows = new Map<string, any>();
    previousRows.forEach((row, index) => {
      if (row?.kind !== 'detail') return;
      const detailId = Number(row.detail?.detail_id);
      const key = `${Number.isSafeInteger(detailId) ? detailId : `index-${index}`}:${row.groupIndex}`;
      previousDetailRows.set(key, row);
    });

    const nextRows = groupedDataSource.map((row: any, index: number) => {
      if (row?.kind === 'separator' || row?.kind === 'summary') return row;
      const detail = unwrapOrderShowDetailRow(row);
      const detailId = Number(detail?.detail_id);
      const groupIndex = row?.kind === 'detail' ? row.groupIndex : -1;
      const key = `${Number.isSafeInteger(detailId) ? detailId : `index-${index}`}:${groupIndex}`;
      const statusId = Number.isSafeInteger(detailId) && currentDetailProductionStatusById.has(detailId)
        ? currentDetailProductionStatusById.get(detailId)
        : normalizeProductionStatusId(detail?.production_status_id);
      const baseStatusId = normalizeProductionStatusId(detail?.production_status_id);
      const statusMeta = statusId == null ? undefined : productionStatusesById.get(statusId);
      const directStatusName = statusId === baseStatusId ? detail?.production_status_name : undefined;
      const statusVersion = JSON.stringify([
        statusId ?? null,
        // «Переделка»: the round arrives with the card re-read, after the live stage — the cell must redraw.
        Number(detail?.production_round ?? 1),
        directStatusName ?? null,
        statusMeta?.name ?? null,
        statusMeta?.color ?? null,
        productionStatusesLoading,
      ]);
      const cutVersion = orderShowCutRefVersion(cutJobByDetailId.get(detailId));
      const bathCutVersion = orderShowCutRefVersion(bathCutJobByDetailId.get(detailId));
      const previous = previousDetailRows.get(key);
      if (
        previous?.detail === detail
        && previous[ORDER_SHOW_LIVE_STATUS_VERSION] === statusVersion
        && previous[ORDER_SHOW_LIVE_CUT_VERSION] === cutVersion
        && previous[ORDER_SHOW_LIVE_BATH_CUT_VERSION] === bathCutVersion
      ) {
        return previous;
      }
      return {
        kind: 'detail',
        detail,
        groupIndex,
        [ORDER_SHOW_LIVE_STATUS_VERSION]: statusVersion,
        [ORDER_SHOW_LIVE_CUT_VERSION]: cutVersion,
        [ORDER_SHOW_LIVE_BATH_CUT_VERSION]: bathCutVersion,
      };
    });

    const stableRows = nextRows.length === previousRows.length
      && nextRows.every((row, index) => row === previousRows[index])
      ? previousRows
      : nextRows;
    orderShowLiveRowsRef.current = stableRows;
    return stableRows;
  }, [
    bathCutJobByDetailId,
    currentDetailProductionStatusById,
    cutJobByDetailId,
    groupedDataSource,
    productionStatusesById,
    productionStatusesLoading,
  ]);

  const cutSelectedGroupName = useMemo(
    () =>
      selectedGroupLabelForCut(
        details,
        cutSelectedDetailIds,
        groupingActive ? grouping.state.field : null,
        groupLabelOf,
        groupValueOf,
      ),
    [details, cutSelectedDetailIds, groupingActive, grouping.state.field, groupLabelOf, groupValueOf],
  );

  // Загрузка платежей для расчёта статуса оплаты и экспорта
  const { data: paymentsData, refetch: refetchPaymentsList } = useList({
    resource: 'payments',
    filters: [
      {
        field: 'order_id',
        operator: 'eq',
        value: record?.order_id,
      },
    ],
    sorters: [{ field: 'payment_date', order: 'asc' }],
    pagination: { pageSize: 1000 },
    queryOptions: {
      enabled: !!record?.order_id && !useBackendOrdersRead && canViewFinancials,
    },
  });

  const payments = backendOrder?.payments ?? paymentsData?.data ?? [];

  // Загрузка связей с присадками (many-to-many)
  const { data: dowelingLinksData } = useList({
    resource: 'order_doweling_links',
    filters: [
      { field: 'order_id', operator: 'eq', value: record?.order_id },
      { field: 'delete_flag', operator: 'eq', value: false },
    ],
    pagination: { pageSize: 100 },
    queryOptions: {
      enabled: !!record?.order_id && !useBackendOrdersRead && canViewDoweling,
    },
  });

  const dowelingLinks = backendOrder?.dowelingLinks ?? dowelingLinksData?.data ?? [];

  // Загрузка сотрудников для отображения имени конструктора
  const { data: employeesData } = useList({
    resource: 'employees',
    pagination: { pageSize: 1000 },
    queryOptions: { enabled: canViewEmployees },
  });

  const employeesMap = new Map(
    (employeesData?.data || []).map((item: any) => [item.employee_id, item.full_name])
  );

  const [refreshOrderState, setRefreshOrderState] = useState<{
    scopeKey: string;
    inFlight: boolean;
  } | null>(null);
  const isRefreshingOrder = refreshOrderState?.scopeKey === showAsyncReadScopeKey
    && refreshOrderState.inFlight;
  const handleRefreshOrder = async () => {
    const orderId = Number(record?.order_id);
    const currentVersion = Number(backendOrder?.version ?? record?.version);
    if (!Number.isInteger(orderId) || orderId <= 0 || !Number.isInteger(currentVersion) || currentVersion < 0) return;
    const refreshToken = showAsyncReadGuard.capture();
    if (!refreshToken) return;
    const releaseOperationPin = acquireWorkspaceOperationPin(tabKey, 'order-refresh');
    setRefreshOrderState({ scopeKey: showAsyncReadScopeKey, inFlight: true });
    try {
      const response = await ordersApi.refresh(orderId, { version: currentVersion });
      if (!showAsyncReadGuard.isSameResource(refreshToken)) return;
      await queryResult.refetch();
      if (!showAsyncReadGuard.isSameResource(refreshToken)) return;
      message.success(formatOrderRefreshSuccessMessage(response));
    } catch (error) {
      if (showAsyncReadGuard.isSameResource(refreshToken)) {
        console.error('Order refresh failed:', error);
        message.error('Не удалось обновить заказ. Обновите карточку и повторите действие.');
      }
    } finally {
      releaseOperationPin();
      if (showAsyncReadGuard.isSameResource(refreshToken)) {
        setRefreshOrderState({ scopeKey: showAsyncReadScopeKey, inFlight: false });
      }
    }
  };

  // Функция печати
  const handlePrint = useReactToPrint({
    contentRef: printRef,
    documentTitle: `Заказ-${record?.order_id}`,
    // Other routes have global print rules (e.g. the MDF board hides body children).
    // Copy only this form's stylesheet into the isolated print document.
    ignoreGlobalStyles: true,
    pageStyle: orderPrintStyles,
  });

  const buildOrderExportDetailRows = (): OrderExcelDetailRow[] => {
    const mapDetailToExcelRow = (detail: any) => ({
      detail_id: detail.detail_id,
      // The file shows the order's own position number, whatever grouping reorders the rows.
      detail_number: detail.detail_number == null ? null : Number(detail.detail_number),
      length: detail.height, // ⚠️ В БД height = длина детали
      width: detail.width,
      quantity: detail.quantity,
      area: detail.area,
      milling_cost_per_sqm: detail.milling_cost_per_sqm,
      detail_cost: detail.detail_cost,
      notes: detail.note,
      milling_type: { milling_type_name: millingTypesMap.get(detail.milling_type_id) || '' },
      edge_type: { edge_type_name: edgeTypesMap.get(detail.edge_type_id) || '' },
      film: { film_name: filmsMap.get(detail.film_id) || '' },
      material: { material_name: resolveDetailMaterialName(detail, resolvedNameByDetailId, materialsMap) || '' },
      doweling: detail.doweling === true,
    });

    return groupingActive && grouping.state.field
      ? buildGroupedRows(details, grouping.state.field, { groupValueOf, groupLabelOf }).flatMap<OrderExcelDetailRow>((row) => {
        if (row.kind === 'separator') return [{ kind: 'blank' as const }];
        if (row.kind === 'detail') return [mapDetailToExcelRow(row.detail)];
        return [];
      })
      : details.map(mapDetailToExcelRow);
  };

  const handleProductionPdf = () => {
    if (!record || details.length === 0 || isClientResolving) return;

    const firstDoweling = dowelingLinks[0]?.doweling_order;
    const opened = openOrderProductionPdfPreview({
      order: {
        orderId: record.order_id,
        orderName: record.order_name,
        orderDate: record.order_date,
        clientName: resolvedClientName,
        clientPhone,
        prisadkaName: firstDoweling?.doweling_order_name || '',
        prisadkaDesignerName: firstDoweling?.design_engineer_id
          ? employeesMap.get(firstDoweling.design_engineer_id) || ''
          : '',
      },
      details: buildOrderExportDetailRows(),
    });

    if (!opened) {
      message.error('Не удалось открыть PDF для производства');
    }
  };

  // Функция экспорта в Excel
  const handleExportExcel = async (exportMode: OrderExcelExportMode = 'full') => {
    if (!record || isAnyExcelExporting || (exportMode === 'full' && !canViewFinancials)) return;
    const exportToken = showAsyncReadGuard.capture();
    if (!exportToken) return;
    const releaseOperationPin = acquireWorkspaceOperationPin(tabKey, 'order-excel-export');

    const withoutPrices = exportMode === 'without-prices';
    setActiveExcelExport(exportMode);
    try {
      // Формат файла: заказ-Ф<ГГ>-<ID>-<название>-<клиент>.xlsx
      const fileName = generateOrderFileName({
        orderId: record.order_id,
        orderName: record.order_name,
        orderDate: record.order_date,
        clientName: resolvedClientName ?? undefined,
        variant: withoutPrices ? 'without-prices' : 'standard',
      });

      // Получение данных присадки и конструктора для экспорта
      const firstDoweling = dowelingLinks[0]?.doweling_order;
      const prisadkaName = firstDoweling?.doweling_order_name || '';
      const designEngineerId = firstDoweling?.design_engineer_id;
      const prisadkaDesignerName = designEngineerId ? employeesMap.get(designEngineerId) || '' : '';

      // Подготовка платежей для экспорта (сортировка по дате по возрастанию)
      const sortedPayments = [...payments].sort((a: any, b: any) => {
        const dateA = a.payment_date ? new Date(a.payment_date).getTime() : 0;
        const dateB = b.payment_date ? new Date(b.payment_date).getTime() : 0;
        return dateA - dateB;
      });
      const excelDetailRows = buildOrderExportDetailRows();

      // Генерация и скачивание Excel
      await downloadOrderExcel(
        {
          order: {
            order_id: record.order_id,
            order_name: record.order_name,
            order_date: record.order_date,
            total_amount: record.total_amount,
            final_amount: record.final_amount,
            paid_amount: record.paid_amount,
            client: exportClient,
            // Данные для экспорта присадки и конструктора
            _exportData: {
              prisadkaName,
              prisadkaDesignerName,
            },
          },
          details: excelDetailRows,
          payments: sortedPayments.map((payment: any) => ({
            payment_id: payment.payment_id,
            payment_date: payment.payment_date,
            amount: payment.amount,
            payment_type: { payment_type_name: paymentTypesMap.get(payment.type_paid_id) || '' },
          })),
          client: exportClient,
          clientPhone,
          pricingMode: withoutPrices ? 'omit' : 'full',
        },
        fileName
      );

      if (!showAsyncReadGuard.isSameResource(exportToken)) return;
      message.success(withoutPrices
        ? 'Excel для производства успешно сгенерирован'
        : 'Excel файл успешно сгенерирован');
    } catch (error) {
      if (!showAsyncReadGuard.isSameResource(exportToken)) return;
      const errorMessage = handleExcelError(error);
      message.error(errorMessage);
      console.error('Ошибка экспорта:', error);
    } finally {
      releaseOperationPin();
      if (showAsyncReadGuard.isSameResource(exportToken)) setActiveExcelExport(null);
    }
  };

  const handleExportSnapshot = async () => {
    if (!record?.order_id || !canViewFinancials) return;
    const exportToken = showAsyncReadGuard.capture();
    if (!exportToken) return;
    const releaseOperationPin = acquireWorkspaceOperationPin(tabKey, 'order-snapshot-export');

    setIsSnapshotExporting(true);
    try {
      await ordersApi.downloadSnapshot(record.order_id);
      if (!showAsyncReadGuard.isSameResource(exportToken)) return;
      message.success('JSON snapshot заказа выгружен');
    } catch (error) {
      if (!showAsyncReadGuard.isSameResource(exportToken)) return;
      message.error('Не удалось выгрузить JSON snapshot');
      console.error('Ошибка snapshot export:', error);
    } finally {
      releaseOperationPin();
      if (showAsyncReadGuard.isSameResource(exportToken)) setIsSnapshotExporting(false);
    }
  };

  const handleMoveProject = useCallback(async () => {
    if (!record?.order_id) {
      return;
    }

    if (!moveCreateNew && moveTargetProjectId === undefined) {
      message.warning('Выберите проект назначения или создайте новый');
      return;
    }

    const moveToken = moveCandidatesReadGuard.capture();
    const showToken = showAsyncReadGuard.capture();
    if (!moveToken || !showToken) return;
    const releaseOperationPin = acquireWorkspaceOperationPin(tabKey, 'order-project-move');
    const scopeKey = moveCandidatesScopeKey;
    setMoveSubmittingState({ scopeKey, inFlight: true });
    try {
      await projectsApi.move(record.order_id, {
        targetProjectId: moveCreateNew ? undefined : moveTargetProjectId,
        createNew: moveCreateNew,
        idempotencyKey: createProjectMoveIdempotencyKey(),
      });
      if (
        !moveCandidatesReadGuard.isSameResource(moveToken)
        || !showAsyncReadGuard.isSameResource(showToken)
      ) return;
      setMoveModalOpen(false);
      setMoveUiState({ scopeKey, createNew: false });
      await queryResult.refetch();
      if (!showAsyncReadGuard.isSameResource(showToken)) return;
      message.success('Заказ перенесён в другой проект');
    } catch (error) {
      if (
        moveCandidatesReadGuard.isSameResource(moveToken)
        && showAsyncReadGuard.isSameResource(showToken)
      ) {
        message.error(error instanceof Error ? error.message : 'Не удалось перенести заказ');
      }
    } finally {
      releaseOperationPin();
      if (moveCandidatesReadGuard.isSameResource(moveToken)) {
        setMoveSubmittingState({ scopeKey, inFlight: false });
      }
    }
  }, [
    moveCreateNew,
    moveTargetProjectId,
    moveCandidatesReadGuard.capture,
    moveCandidatesReadGuard.isSameResource,
    moveCandidatesScopeKey,
    queryResult,
    record?.order_id,
    showAsyncReadGuard.capture,
    showAsyncReadGuard.isSameResource,
    tabKey,
  ]);

  const canMoveOrderProject = Boolean(
    canEditOrderContent && featureFlags.projects && record?.order_id && record?.client_id,
  );
  const canDeleteCurrentOrder = !featureFlags.useBackendPermissions
    || canDeleteOrderForUser(authSession.getUser(), record);
  const canDeleteOrder = Boolean(
    featureFlags.useBackendOrdersWrite && canDeleteCurrentOrder && record?.order_id && !record?.delete_flag,
  );

  const handleDeleteOrder = useCallback(() => {
    if (!record?.order_id) {
      return;
    }

    // One Idempotency-Key for the whole attempt: the confirmation resend (if
    // any) must reuse it so the backend sees it as the same delete request.
    const deleteIdempotencyKey = createOrderDeleteIdempotencyKey();

    Modal.confirm({
      title: `Удалить заказ №${record.order_name}?`,
      content: 'Заказ попадёт в корзину, его можно будет восстановить.',
      okText: 'Удалить',
      okButtonProps: { danger: true },
      cancelText: 'Отмена',
      onOk: makeOrderDeleteHandler({
        capturePublicationGuard: () => {
          const token = showAsyncReadGuard.capture();
          return token ? () => showAsyncReadGuard.isSameResource(token) : null;
        },
        deleteFn: (confirmationDigest) => runPageOwnedWorkspaceOperation(
          tabKey,
          'order-delete',
          () => ordersApi.delete(
            Number(record.order_id),
            {
              version: Number(record.version ?? backendOrder?.version ?? 0),
              idempotencyKey: deleteIdempotencyKey,
            },
            confirmationDigest ? { confirmationDigest } : undefined,
          ),
        ),
        onSuccess: () => {
          message.success('Заказ перемещён в корзину');
          navigate('/orders');
        },
        onVersionConflict: () =>
          Modal.error({
            title: 'Конфликт версий',
            content: 'Заказ был изменен другим пользователем. Обновите страницу и повторите.',
            okText: 'Обновить страницу',
            onOk: () => window.location.reload(),
          }),
        onError: (m) => message.error(m),
        onMdfConflict: (error, confirm) => {
          showMdfOrderConflictModal(error, { onConfirm: confirm });
        },
      }),
    });
  }, [
    backendOrder?.version,
    navigate,
    record?.order_id,
    record?.order_name,
    record?.version,
    showAsyncReadGuard.capture,
    showAsyncReadGuard.isSameResource,
    tabKey,
  ]);

  const detailColumns: ColumnsType<any> = [
    {
      title: '№',
      dataIndex: 'detail_number',
      key: 'detail_number',
      render: supportsCadEntry(variant) ? (value, detail) => <CadPosition id={detail.detail_id} number={value} /> : undefined,
      width: 43,
      fixed: 'left',
      align: 'center',
      sorter: true,
    },
    {
      title: 'Высота',
      dataIndex: 'height',
      key: 'height',
      width: ORDER_DETAIL_SHOW_DIMENSION_COLUMN_WIDTH,
      align: 'center',
      sorter: true,
    },
    {
      title: 'Ширина',
      dataIndex: 'width',
      key: 'width',
      width: ORDER_DETAIL_SHOW_DIMENSION_COLUMN_WIDTH,
      align: 'center',
      sorter: true,
    },
    {
      title: 'Кол-во',
      dataIndex: 'quantity',
      key: 'quantity',
      width: ORDER_DETAIL_SHOW_QUANTITY_COLUMN_WIDTH,
      align: 'center',
      sorter: true,
    },
    {
      title: 'м²',
      dataIndex: 'area',
      key: 'area',
      width: ORDER_DETAIL_SHOW_DIMENSION_COLUMN_WIDTH,
      align: 'center',
      sorter: true,
      render: (value) => value ? value.toFixed(2) : '0.00',
    },
    {
      title: 'Фрезеровка',
      key: 'milling_type',
      width: 128,
      sorter: true,
      render: (_, detail) => millingTypesMap.get(detail.milling_type_id) || '—',
    },
    {
      title: 'ХДФ',
      dataIndex: 'hdf_parameter_override_mm',
      key: 'hdf_parameter_override_mm',
      width: ORDER_DETAIL_SHOW_HDF_COLUMN_WIDTH,
      align: 'center',
      sorter: true,
      render: (value, detail) => renderOrderShowHdfCell(
        getOrderShowHdfDisplay(hdfDetailBySourceDetailId, detail),
        value,
      ),
    },
    {
      title: 'Обкат',
      key: 'edge_type',
      width: ORDER_DETAIL_SHOW_EDGE_COLUMN_WIDTH,
      sorter: true,
      render: (_, detail) => {
        const edgeTypeName = edgeTypesMap.get(detail.edge_type_id) || '—';
        return <span style={{ fontSize: '0.86em' }}>{edgeTypeName}</span>;
      },
    },
    {
      title: 'Материал',
      key: 'material',
      width: 77,
      sorter: true,
      render: (_, detail) => {
        const materialName =
          resolveDetailMaterialName(detail, resolvedNameByDetailId, materialsMap) || '—';
        return <span style={{ fontSize: '0.86em' }}>{materialName}</span>;
      },
    },
    {
      title: 'Пр-е',
      dataIndex: 'note',
      key: 'note',
      width: ORDER_DETAIL_SHOW_NOTE_COLUMN_WIDTH,
      sorter: true,
      render: (value) => (
        <span style={{ wordBreak: 'break-word', whiteSpace: 'pre-wrap' }}>
          {value || ''}
        </span>
      ),
    },
    {
      title: 'Цена за кв.м.',
      dataIndex: 'milling_cost_per_sqm',
      key: 'milling_cost_per_sqm',
      width: 70,
      align: 'right',
      sorter: true,
      render: (value) => (value !== null && value !== undefined) ? value.toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 0 }) : '—',
    },
    {
      title: 'Сумма',
      dataIndex: 'detail_cost',
      key: 'detail_cost',
      width: ORDER_DETAIL_SHOW_DETAIL_COST_COLUMN_WIDTH,
      align: 'right',
      sorter: true,
      render: (value) => (value !== null && value !== undefined) ? value.toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 0 }) : '—',
    },
    {
      title: 'Пленка',
      key: 'film',
      width: 104,
      sorter: true,
      render: (_, detail) => {
        if (!detail.film_id) return '';
        const filmName = filmsMap.get(detail.film_id);
        return (
          <span
            style={{ fontSize: '0.86em', wordBreak: 'break-word', whiteSpace: 'normal' }}
          >
            {filmName || ''}
          </span>
        );
      },
    },
    {
      title: 'Статус',
      dataIndex: 'production_status_id',
      key: 'production_status_id',
      width: 60,
      align: 'center',
      sorter: true,
      render: (_value, detail) => {
        const detailId = Number(detail.detail_id);
        const hasLiveStatus = Number.isInteger(detailId) && currentDetailProductionStatusById.has(detailId);
        const statusId = hasLiveStatus
          ? currentDetailProductionStatusById.get(detailId)
          : normalizeProductionStatusId(detail.production_status_id);
        const statusName =
          statusId === normalizeProductionStatusId(detail.production_status_id)
            ? detail.production_status_name
            : undefined;
        return (
          <OrderDetailProductionStatusTag
            statusId={statusId}
            name={statusName}
            statusesById={productionStatusesById}
            loading={productionStatusesLoading}
            round={Number(detail.production_round ?? 1)}
          />
        );
      },
    },
    {
      title: 'Присадка',
      dataIndex: 'doweling',
      key: 'doweling',
      width: 72,
      align: 'center',
      sorter: true,
      render: (value) => value === true
        ? <CheckOutlined style={{ color: '#1890ff' }} />
        : null,
    },
    ...(cutColumnEnabled
      ? [
          {
            title: <OrderCutColumnHeader />,
            key: 'cut_job',
            width: 150,
            sorter: true,
            render: (_: unknown, detail: any) => <OrderCutCell detailId={detail.detail_id} />,
          },
          {
            title: 'Расчет ванны',
            key: 'bath_cut_job',
            width: 150,
            sorter: true,
            render: (_: unknown, detail: any) => {
              const ref = bathCutJobByDetailId.get(detail.detail_id);
              if (!ref) return '—';
              return (
                <Link to={cutJobDeepLink(ref)} title={ref.name} style={{ display: 'block', maxWidth: '100%', minWidth: 0 }}>
                  <CutJobVersionLines job={ref} nameFontSize="0.86em" nameEllipsis />
                </Link>
              );
            },
          },
        ]
      : []),
    {
      title: 'Базис проект',
      dataIndex: 'basis_project',
      key: 'basis_project',
      width: ORDER_DETAIL_SHOW_BASIS_PROJECT_COLUMN_WIDTH,
      sorter: true,
      render: (value, row) => {
        const project = resolveOrderBasisProject(row);
        return (
          <BasisProjectLink
            value={project.name}
            bazisProjectId={project.projectId}
            enabled={bazisProjectLinkEnabled}
            fallback="—"
          />
        );
      },
    },
    {
      title: 'Базис-раскрой',
      dataIndex: 'bazis_cut_sets',
      key: 'bazis_cut_sets',
      width: ORDER_DETAIL_SHOW_BAZIS_CUT_COLUMN_WIDTH,
      sorter: true,
      render: (value: Array<{ bazisCutSetId: number; name: string }> | undefined) => {
        const cutSets = value ?? [];
        if (cutSets.length === 0) return '—';
        return (
          <Space wrap size={4}>
            {cutSets.map((cutSet) =>
              bazisCutLinkEnabled ? (
                <Link
                  key={cutSet.bazisCutSetId}
                  to={`/bazis-cut/${cutSet.bazisCutSetId}`}
                  title={cutSet.name}
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {`БР-${cutSet.bazisCutSetId}`}
                </Link>
              ) : (
                <span key={cutSet.bazisCutSetId} title={cutSet.name} style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {`БР-${cutSet.bazisCutSetId}`}
                </span>
              ),
            )}
          </Space>
        );
      },
    },
  ];

  // «NewLine»: the ХДФ column appears only when the order really has ХДФ (a part or a parameter).
  const orderHasHdf = hdfDetails.length > 0
    || details.some((detail: any) => detail?.hdf_parameter_override_mm != null);
  const visibleDetailColumns = useMemo(
    () => applyOrderDetailColumnSettings(
      filterOrderFinancialItems(detailColumns, canViewFinancials),
      showColumnSettings,
    ).filter((column) => !isWorkbench || orderHasHdf || column.key !== 'hdf_parameter_override_mm'),
    [canViewFinancials, detailColumns, isWorkbench, orderHasHdf, showColumnSettings],
  );

  const renderGroupedSummaryValue = useCallback((row: any, key: string): React.ReactNode => {
    const numericStyle: React.CSSProperties = { fontVariantNumeric: 'tabular-nums' };
    if (key === 'detail_number') {
      return <span style={{ ...numericStyle, color: '#1890ff' }}>{row.totals.count}</span>;
    }
    if (key === 'quantity') {
      return <span style={{ ...numericStyle, color: '#1890ff' }}>{row.totals.quantity}</span>;
    }
    if (key === 'area') {
      return <span style={{ ...numericStyle, color: '#1890ff' }}>{row.totals.area.toFixed(2)}</span>;
    }
    if (key === 'detail_cost') {
      return (
        <span style={{ ...numericStyle, color: '#52c41a' }}>
          {row.totals.detailCost.toLocaleString('ru-RU', {
            minimumFractionDigits: 0,
            maximumFractionDigits: 0,
          })}
        </span>
      );
    }
    return null;
  }, []);

  const renderedDetailColumns = useMemo(
    () =>
      visibleDetailColumns.map((column, index) => {
        const originalRender = column.render;
        const originalShouldCellUpdate = column.shouldCellUpdate;
        const columnDataIndex = getTableColumnDataIndex(column);
        const dataIndex = typeof columnDataIndex === 'string' ? columnDataIndex : null;
        const liveVersionKey = column.key === 'production_status_id'
          ? ORDER_SHOW_LIVE_STATUS_VERSION
          : column.key === 'cut_job'
            ? ORDER_SHOW_LIVE_CUT_VERSION
            : column.key === 'bath_cut_job'
              ? ORDER_SHOW_LIVE_BATH_CUT_VERSION
              : null;
        return {
          ...column,
          // «NewLine» uses the normal table font instead of 70–80%, so the fixed widths grow with it.
          width: isWorkbench && typeof column.width === 'number'
            ? Math.round(column.width * WORKBENCH_DETAIL_COLUMN_SCALE)
            : column.width,
          sortOrder: column.key === orderShowActiveSorter?.key ? orderShowActiveSorter.order : null,
          shouldCellUpdate: (row: any, previousRow: any) => {
            if (liveVersionKey) return row?.[liveVersionKey] !== previousRow?.[liveVersionKey];
            if (row?.kind !== 'detail' || previousRow?.kind !== 'detail') return row !== previousRow;
            const detail = unwrapOrderShowDetailRow(row);
            const previousDetail = unwrapOrderShowDetailRow(previousRow);
            if (originalShouldCellUpdate) return originalShouldCellUpdate(detail, previousDetail);
            return detail !== previousDetail;
          },
          onCell: (row: any) => {
            if (row?.kind !== 'separator') return {};
            return { colSpan: index === 0 ? visibleDetailColumns.length : 0 };
          },
          render: (value: any, row: any, renderIndex: number) => {
            if (row?.kind === 'summary') {
              return renderGroupedSummaryValue(row, String(column.key ?? ''));
            }
            if (row?.kind === 'separator') {
              if (index !== 0) return null;
              if (isWorkbench) {
                // «NewLine»: every group, including the first, is headed by what it was grouped by.
                const groupTitle = grouping.state.field ? WORKBENCH_GROUP_TITLES[grouping.state.field] : null;
                return (
                  <span className="wb-group-head">
                    {groupTitle ? <span className="wb-group-head__field">{groupTitle}</span> : null}
                    <b className="wb-group-head__value">{row.label || '—'}</b>
                    <span className="wb-group-head__count">{row.selectionKeys.length} поз.</span>
                  </span>
                );
              }
              return <span style={{ fontWeight: 600, color: 'var(--app-text-muted)' }}>{row.label}</span>;
            }
            const detail = unwrapOrderShowDetailRow(row);
            if (!detail) return null;
            const detailValue = dataIndex ? detail[dataIndex] : value;
            return originalRender ? originalRender(detailValue, detail, renderIndex) : detailValue;
          },
        };
      }),
    [grouping.state.field, isWorkbench, orderShowActiveSorter, renderGroupedSummaryValue, visibleDetailColumns],
  );
  const stableRenderedDetailColumns = useStableOrderShowColumns(
    renderedDetailColumns,
    'order-show-live-cells-v2',
  );
  const orderShowDetailTableRenderVersion = [
    cutSelectionShown ? `cut:${cutSelectedDetailIds.join(',')}` : 'view',
    highlightDetail ?? '',
    canEditOrderContent ? 'editable' : 'readonly',
    millingTypesMap.size,
    edgeTypesMap.size,
    filmsMap.size,
    materialsMap.size,
    resolvedNameByDetailId.size,
  ].join('|');

  const deletedOrderRestoreHandler = deletedOrder
    ? makeRestoreHandler({
        restoreFn: (req) => ordersApi.restore(deletedOrder.header.orderId, req),
        confirmFn: modalConfirm,
        notify: {
          success: (msg) => message.success(msg),
          warning: (msg) => message.warning(msg),
          error: (msg) => message.error(msg),
        },
        onRestored: () => {
          setDeletedOrderState({ scopeKey: showAsyncReadScopeKey, value: null });
          void queryResult.refetch();
        },
        onStale: () => {
          void queryResult.refetch();
        },
        onMdfConflict: (error) => {
          showMdfOrderConflictModal(error);
        },
      })
    : null;
  const cadActions = cadVisible && (
    <Space size={4}>
      <Button size="small" onClick={() => openCad()}>Фрезеровки CAD</Button>
      {cadPlanning && cutSelectionShown && cutSelectedDetailIds.length > 0 && (
        <Button size="small" type="primary" onClick={() => openCad('jobs', cutSelectedDetailIds)}>
          В CAD · {cutSelectedDetailIds.length} поз.
        </Button>
      )}
    </Space>
  );
  const orderShowDetailsToolbar = (
    <div ref={orderShowDetailsToolbarRef} className="order-show-details-toolbar" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
      <div className="order-show-details-toolbar__title" style={{ fontSize: 14, fontWeight: 600, color: '#1890ff' }}>
        Детали заказа
      </div>
      <Space size="small" wrap>
        {!isMobile && <>
          {isWorkbench && (
            <WorkbenchGroupingSwitch field={grouping.state.field} onFieldChange={grouping.setField} />
          )}
          <DetailGroupingControls
            state={grouping.state}
            onFieldChange={grouping.setField}
            onToggleSeparation={grouping.setShowSeparation}
            hiddenFields={canViewFinancials ? [] : ['price', 'detail_cost']}
          />
          {detailSelectionEnabled && details.length > 0 && (
            <>
              {!groupingActive && (
                <Button size="small" onClick={() => setCutSelectMode((v) => !v)}>
                  {cutSelectMode ? 'Отменить выбор' : 'Выделить детали для раскроя'}
                </Button>
              )}
              {cutSelectionShown && (
                <>
                  <Button
                    size="small"
                    onClick={() =>
                      setCutSelectedDetailIds(
                        cutSelectedDetailIds.length === details.length
                          ? []
                          : details.map((d: any) => d.detail_id),
                      )
                    }
                  >
                    {cutSelectedDetailIds.length === details.length ? 'Снять все' : 'Выделить все'}
                  </Button>
                  {cutEnabled && <Button size="small" type="primary" disabled={cutSelectedDetailIds.length === 0}
                    onClick={() => setCutModalOpen(true)}>Добавить выбранные в раскрой ({cutSelectedDetailIds.length})</Button>}
                </>
              )}
            </>
          )}
          {activeInfoPanel !== 'cut' && cadActions}
          <OrderDetailColumnSettingsButton
            loadSettings={loadShowColumnSettings}
            definitions={orderDetailShowColumnDefinitions}
            defaultOrder={orderDetailShowDefaultOrder}
            settings={showColumnSettings}
            onChange={saveShowColumnSettings}
          />
        </>}
        {isMobile && detailSelectionEnabled && details.length > 0 && <Button size="small" onClick={() => setCutSelectMode((value) => !value)}>
          {cutSelectMode ? 'Отменить выбор' : 'Выделить детали для раскроя'}
        </Button>}
        {bazisCutVisible && <Tooltip title={!bazisCutManage ? 'Недостаточно прав' : undefined}>
          <span><Button size="small" disabled={!bazisCutManage || cutSelectedDetailIds.length === 0}
            onClick={() => setBazisCutModalOpen(true)}>Добавить в Базис раскрой</Button></span>
        </Tooltip>}
      </Space>
    </div>
  );
  const visibleOrderInfoTabs: OrderInfoTab[] = (isOperational ? [
    { key: 'overview', panel: null, label: 'Обзор', color: 'var(--operational-brand)' },
    { key: 'composition', panel: 'groups', label: 'Состав', color: 'var(--operational-brand)' },
    { key: 'materials', panel: 'additional', label: 'Материалы', color: 'var(--operational-brand)' },
    { key: 'cut', panel: 'cut', label: 'Раскрой', color: 'var(--operational-brand)' },
    { key: 'production', panel: 'additional', label: 'Производство', color: 'var(--operational-brand)' },
    { key: 'finance', panel: 'finance', label: 'Финансы', color: 'var(--operational-brand)' },
    { key: 'logistics', panel: 'deadlines', label: 'Логистика', color: 'var(--operational-brand)' },
    { key: 'labels', panel: 'additional', label: 'Бирки', color: 'var(--operational-brand)' },
    { key: 'activity', panel: 'deadlines', label: 'Активность', color: 'var(--operational-brand)' },
  ] satisfies OrderInfoTab[] : orderInfoTabs.map((tab) => ({ ...tab, panel: tab.key })))
    .filter((tab) => canViewFinancials || tab.panel !== 'finance');
  // «NewLine»: the details table is the first tab of the same row; sections replace it instead of stacking above.
  const renderedOrderInfoTabs: OrderInfoTab[] = isWorkbench
    ? [{ key: 'details', panel: null, label: 'Детали', color: 'inherit', count: details.length }, ...visibleOrderInfoTabs]
    : visibleOrderInfoTabs;
  const activeOrderInfoLabel = isOperational
    ? visibleOrderInfoTabs.find((tab) => tab.key === activeOperationalTab)?.label
    : visibleOrderInfoTabs.find((tab) => tab.panel === activeInfoPanel)?.label;
  const orderWhatsAppItems = canExportOrders && !deletedOrder
    ? buildOrderWhatsAppMenuItems(orderSendMenu, {
      hasClientPhone: Boolean(clientPhone), clientContacts: orderClientContacts, clientOnecContacts: orderClientOnecContacts, clientContactsLoading: orderClientContactsLoading,
      sending: orderSendBusy, icon: <WhatsAppOutlined />,
    })
    : [];
  const orderChatItems = isMessengerActive() && !deletedOrder
    ? [{ key: 'erp-chat', label: 'В чат ERP', icon: <MessageOutlined /> }]
    : [];
  const orderSendItems = [...orderChatItems, ...orderWhatsAppItems];
  // «Отправить заказ»: its own icon to the left of «⋯» (client, chats, employees — the «⋯» menu stays short).
  // Always there for a user who may send: with nothing to offer it is grey with a hint instead of vanishing.
  const orderSendAction = deletedOrder || (!canExportOrders && orderChatItems.length === 0) ? null : orderSendItems.length > 0 ? (
    <Dropdown
      trigger={['click']}
      menu={{
        items: orderSendItems,
        onClick: ({ key }) => {
          if (isOrderWhatsAppKey(key)) handleOrderWhatsAppSend(key);
          else sendToChat({ path: `/orders/show/${record?.order_id}`, label: `Заказ ${record?.order_name}` });
        },
      }}
    >
      <Tooltip title="Отправить заказ">
        <Button aria-label="Отправить заказ" icon={<SendOutlined />} loading={orderSendBusy.size > 0} disabled={!record} />
      </Tooltip>
    </Dropdown>
  ) : (
    <Tooltip title={ORDER_SEND_NOT_CONFIGURED_TITLE}>
      <Button aria-label="Отправить заказ" icon={<SendOutlined />} disabled />
    </Tooltip>
  );
  const productionPdfDisabled = !record || details.length === 0 || isClientResolving;
  const productionExcelDisabled = productionPdfDisabled || isAnyExcelExporting;
  const productionPdfAction = canExportOrders ? (
    <Tooltip title="PDF для производства">
      <Button
        aria-label="PDF для производства"
        icon={<FilePdfOutlined />}
        style={productionPdfButtonStyle}
        onClick={handleProductionPdf}
        disabled={productionPdfDisabled}
      />
    </Tooltip>
  ) : null;
  const productionExcelOverflowAction = canExportOrders ? (
    <>
    {orderSendAction}
    <Dropdown
      trigger={['click']}
      menu={{
        items: [{
          key: 'excel-without-prices',
          icon: <FileExcelOutlined />,
          label: 'Excel для производства',
          disabled: productionExcelDisabled,
        }],
        onClick: ({ key }) => {
          if (key === 'excel-without-prices') {
            void handleExportExcel('without-prices');
          }
        },
      }}
    >
      <Tooltip title="Ещё действия">
        <Button
          aria-label="Ещё действия"
          icon={<EllipsisOutlined />}
          loading={isPriceFreeExporting}
          disabled={!record}
        />
      </Tooltip>
    </Dropdown>
    </>
  ) : null;

  // «NewLine» draws its own page head (crumbs, title, actions); a deleted order keeps the standard one.
  const ownPageHead = isOperational || (isWorkbench && !deletedOrder);
  const openAddPaymentForm = record?.order_id && canCreatePayment
    ? () => navigate(buildOrderEditAddPaymentPath(Number(record.order_id)))
    : undefined;
  // NewLine — быстрый платёж (POST /payments): на телефоне нижним листом, на компьютере окном «Платёж по заказу»;
  // без backend-платежей — прежняя форма. Один экземпляр на обе ширины: переход ширины не сбрасывает защиту от повтора.
  const quickPaymentMounted = isWorkbench && featureFlags.useBackendPayments && !deletedOrder;
  const quickPaymentAvailable = quickPaymentMounted;
  const paymentsListActive = !!record?.order_id && !useBackendOrdersRead && canViewFinancials;
  /**
   * Перечитать заказ и, при старом чтении заказа, отдельный список оплат; true — оба реально перечитаны
   * (отменённый при закрытии вкладки refetch возвращает старые данные и не считается).
   */
  const reconcileQuickPayment = async (): Promise<boolean> => {
    const [orderOk, paymentsOk] = await Promise.all([
      refetchFresh((options) => queryResult.refetch(options)),
      paymentsListActive ? refetchFresh((options) => refetchPaymentsList(options)) : Promise.resolve(true),
    ]);
    return orderOk && paymentsOk;
  };
  const openAddPayment = openAddPaymentForm && quickPaymentAvailable
    ? () => setQuickPaymentOpen(true)
    : openAddPaymentForm;
  const workbenchPrintItems = canExportOrders ? [
    ...(canViewFinancials ? [
      { key: 'print', icon: <PrinterOutlined />, label: 'Печать', disabled: !record || details.length === 0 },
      {
        key: 'excel',
        icon: <FileExcelOutlined />,
        label: 'Экспорт в Excel',
        disabled: !record || details.length === 0 || isClientResolving || isAnyExcelExporting,
      },
    ] : []),
    { key: 'pdf-production', icon: <FilePdfOutlined />, label: 'PDF для производства', disabled: productionPdfDisabled },
    { key: 'excel-without-prices', icon: <FileExcelOutlined />, label: 'Excel для производства', disabled: productionExcelDisabled },
    ...(canViewFinancials ? [
      { key: 'json', icon: <FileTextOutlined />, label: 'JSON snapshot', disabled: !record || isSnapshotExporting },
    ] : []),
  ] : [];
  const reworkMenuItems = reworkStartMenu ? [{
    key: 'rework-start',
    icon: <RollbackOutlined />,
    label: reworkStartMenu.hint ? <span title={reworkStartMenu.hint}>{reworkStartMenu.label}</span> : reworkStartMenu.label,
    disabled: reworkStartMenu.disabled,
  }] : [];
  const workbenchMoreItems = [
    ...(canUpdateOrders ? [{ key: 'refresh', icon: <ReloadOutlined />, label: 'Обновить', disabled: isRefreshingOrder }] : []),
    ...reworkMenuItems,
    ...(canMoveOrderProject ? [{ key: 'move-project', icon: <SwapOutlined />, label: 'Перенести в другой проект' }] : []),
    ...(canDeleteOrder ? [{ key: 'delete-order', icon: <DeleteOutlined />, label: 'Удалить заказ', danger: true }] : []),
  ];
  const handleWorkbenchAction = ({ key }: { key: string }) => {
    if (key === 'refresh') void handleRefreshOrder();
    if (key === 'print') handlePrint();
    if (key === 'excel') void handleExportExcel();
    if (key === 'pdf-production') handleProductionPdf();
    if (key === 'excel-without-prices') void handleExportExcel('without-prices');
    if (key === 'json') void handleExportSnapshot();
    if (key === 'move-project') setMoveModalOpen(true);
    if (key === 'rework-start') setReworkStartRequest((n) => n + 1);
    if (key === 'delete-order') handleDeleteOrder();
  };
  // Customer screen: what this page has loaded and shows (read-only; see ClientScreenShowHeader).
  const clientScreenPaymentTypes = useMemo(
    () => new Map<number, string>((paymentTypesData?.data || []).map((item: any) => [Number(item.type_paid_id), String(item.type_paid_name ?? '')])),
    [paymentTypesData],
  );
  const clientScreenNames = useMemo(() => ({
    millingType: millingTypesMap as Map<number, string>,
    edgeType: edgeTypesMap as Map<number, string>,
    film: filmsMap,
    paymentType: clientScreenPaymentTypes,
    productionStatus: (id: number) => productionStatusesById.get(id)?.name,
    materialOf: (detail: any) => resolveDetailMaterialName(detail, resolvedNameByDetailId, materialsMap),
  }), [clientScreenPaymentTypes, edgeTypesMap, filmsMap, materialsMap, millingTypesMap, productionStatusesById, resolvedNameByDetailId]);
  const clientScreenHdfTextOf = useCallback(
    (detail: any) => orderShowHdfCellText(getOrderShowHdfDisplay(hdfDetailBySourceDetailId, detail), detail?.hdf_parameter_override_mm),
    [hdfDetailBySourceDetailId],
  );
  const clientScreenEmployeeName = useCallback(
    (id: number) => {
      const found = (employeesData?.data || []).find((item: any) => Number(item.employee_id) === Number(id));
      return typeof found?.full_name === 'string' ? found.full_name : undefined;
    },
    [employeesData],
  );
  const clientScreenDowelingSource = backendOrder?.dowelingLinks ?? dowelingLinksData?.data;
  const clientScreenDowelingLinks = useMemo(() => (clientScreenDowelingSource ?? []) as any[], [clientScreenDowelingSource]);
  const clientScreenPaymentsSource = backendOrder?.payments ?? paymentsData?.data;
  const clientScreenPayments = useMemo(() => (clientScreenPaymentsSource ?? []) as any[], [clientScreenPaymentsSource]);
  const clientScreenGroupField = groupingActive ? grouping.state.field ?? null : null;
  const clientScreenGroupLabelOf = useCallback(
    (detail: any) => (clientScreenGroupField ? String(groupLabelOf(detail, clientScreenGroupField) ?? '') : ''),
    [clientScreenGroupField, groupLabelOf],
  );
  // экран клиента (второй монитор) на телефоне не нужен
  const clientScreenControl = record?.order_id && !deletedOrder && !isMobile ? (
    <ClientScreenShowHeader
      barSlot={clientScreenBarSlot}
      orderId={record.order_id}
      activeInfoPanel={activeInfoPanel}
      ready={Boolean(productionSummaryDetailsLoaded && millingTypesData && edgeTypesData && filmsData && productionStatusesData)}
      record={record as unknown as Record<string, unknown>}
      clientName={resolvedClientName}
      details={sortedDetails as any[]}
      liveProductionStatusByDetailId={currentDetailProductionStatusById}
      groupedRows={clientScreenGroupField ? groupedDataSource as any[] : null}
      groupField={clientScreenGroupField}
      groupLabelOf={clientScreenGroupLabelOf}
      columnKeys={visibleDetailColumns.map((column) => String(column.key ?? ''))}
      payments={clientScreenPayments}
      catalogLines={backendOrder?.catalogLines}
      hdfDetails={hdfDetails}
      cutJobByDetailId={cutJobByDetailId}
      hdfTextOf={clientScreenHdfTextOf}
      bathCutJobByDetailId={bathCutJobByDetailId}
      dowelingLinks={clientScreenDowelingLinks}
      employeeName={clientScreenEmployeeName}
      projectLabel={featureFlags.projects && projectId ? projectLabel : null}
      names={clientScreenNames}
      canViewFinancials={canViewFinancials}
    />
  ) : null;
  const workbenchEditButton = canEditOrderContent && record?.order_id ? (
    <Button type="primary" icon={<EditOutlined />} onClick={() => navigate(`/orders/edit/${record.order_id}`)}>
      Изменить
    </Button>
  ) : null;
  const workbenchPaymentButton = openAddPayment ? (
    <Button className="wb-head-pay" icon={<WalletOutlined />} onClick={openAddPayment}>Добавить платёж</Button>
  ) : null;
  const workbenchHeadActions = isWorkbench ? (
    <>
      {clientScreenControl}
      {workbenchPaymentButton}
      {workbenchPrintItems.length > 0 ? (
        <Dropdown trigger={['click']} menu={{ items: workbenchPrintItems, onClick: handleWorkbenchAction }}>
          <Button icon={<PrinterOutlined />} loading={isAnyExcelExporting || isSnapshotExporting}>
            Печать <DownOutlined style={{ fontSize: 10 }} />
          </Button>
        </Dropdown>
      ) : null}
      {workbenchEditButton}
      {orderSendAction}
      {workbenchMoreItems.length > 0 ? (
        <Dropdown trigger={['click']} menu={{ items: workbenchMoreItems, onClick: handleWorkbenchAction }}>
          <Tooltip title="Ещё действия">
            <Button aria-label="Ещё действия" icon={<EllipsisOutlined />} loading={isRefreshingOrder} disabled={!record} />
          </Tooltip>
        </Dropdown>
      ) : null}
    </>
  ) : null;
  // the grouping of the details, kept at hand while their toolbar is scrolled away
  const groupingBarActions = (
    <DetailGroupingControls
      iconOnly
      state={grouping.state}
      onFieldChange={grouping.setField}
      onToggleSeparation={grouping.setShowSeparation}
      hiddenFields={canViewFinancials ? [] : ['price', 'detail_cost']}
    />
  );
  // the same actions as in the head, as icons with a hint
  const workbenchBarActions = isWorkbench && record ? (
    <>
      {groupingBarActions}
      <span ref={setClientScreenBarSlot} className="order-bar__slot" />
      {openAddPayment ? (
        <Tooltip title="Добавить платёж">
          <Button aria-label="Добавить платёж" icon={<WalletOutlined />} onClick={openAddPayment} />
        </Tooltip>
      ) : null}
      {workbenchPrintItems.length > 0 ? (
        <Dropdown trigger={['click']} menu={{ items: workbenchPrintItems, onClick: handleWorkbenchAction }}>
          <Tooltip title="Печать и экспорт">
            <Button aria-label="Печать и экспорт" icon={<PrinterOutlined />} loading={isAnyExcelExporting || isSnapshotExporting} />
          </Tooltip>
        </Dropdown>
      ) : null}
      {canEditOrderContent && record.order_id ? (
        <Tooltip title="Изменить">
          <Button aria-label="Изменить" type="primary" icon={<EditOutlined />} onClick={() => navigate(`/orders/edit/${record.order_id}`)} />
        </Tooltip>
      ) : null}
      {orderSendAction}
      {workbenchMoreItems.length > 0 ? (
        <Dropdown trigger={['click']} menu={{ items: workbenchMoreItems, onClick: handleWorkbenchAction }}>
          <Tooltip title="Ещё действия">
            <Button aria-label="Ещё действия" icon={<EllipsisOutlined />} loading={isRefreshingOrder} />
          </Tooltip>
        </Dropdown>
      ) : null}
    </>
  ) : null;
  // Classic desktop head: its «⋯» menu, shared with the bar shown while the head is scrolled away.
  const classicMoreMenu = {
    items: [
      ...(canExportOrders
        ? [
            {
              key: 'excel-without-prices',
              icon: <FileExcelOutlined />,
              label: 'Excel для производства',
              disabled: productionExcelDisabled,
            },
          ]
        : []),
      ...(canExportOrders && canViewFinancials
        ? [
            {
              key: 'pdf',
              icon: <FilePdfOutlined />,
              label: 'Экспорт в PDF',
              disabled: !record || details.length === 0,
            },
            {
              key: 'json',
              icon: <FileTextOutlined />,
              label: 'JSON snapshot',
              disabled: !record || isSnapshotExporting,
            },
          ]
        : []),
      ...(canExportOrders && (canMoveOrderProject || canDeleteOrder)
        ? [
            {
              type: 'divider' as const,
            },
          ]
        : []),
      ...reworkMenuItems,
      ...(canMoveOrderProject
        ? [
            {
              key: 'move-project',
              icon: <SwapOutlined />,
              label: 'Перенести в другой проект',
            },
          ]
        : []),
      ...(canDeleteOrder
        ? [
            {
              key: 'delete-order',
              icon: <DeleteOutlined />,
              label: 'Удалить заказ',
              danger: true,
            },
          ]
        : []),
    ],
    onClick: ({ key }: { key: string }) => {
      if (key === 'excel-without-prices') {
        void handleExportExcel('without-prices');
      }
      if (key === 'pdf') {
        handlePrint();
      }
      if (key === 'json') {
        void handleExportSnapshot();
      }
      if (key === 'move-project') {
        setMoveModalOpen(true);
      }
      if (key === 'rework-start') {
        setReworkStartRequest((n) => n + 1);
      }
      if (key === 'delete-order') {
        handleDeleteOrder();
      }
    },
  };
  const classicMoreMenuShown = canExportOrders || canMoveOrderProject || canDeleteOrder || reworkMenuItems.length > 0;
  const classicBarActions = !isWorkbench && !isOperational && !isMobile && record && !deletedOrder ? (
    <>
      <span ref={setClientScreenBarSlot} className="order-bar__slot" />
      {canEditOrderContent ? (
        <Tooltip title="Изменить">
          <Button aria-label="Изменить" icon={<EditOutlined />} onClick={() => navigate(`/orders/edit/${record.order_id}`)} />
        </Tooltip>
      ) : null}
      {canUpdateOrders ? (
        <Tooltip title="Обновить">
          <Button aria-label="Обновить" icon={<ReloadOutlined />} onClick={() => void handleRefreshOrder()} loading={isRefreshingOrder} />
        </Tooltip>
      ) : null}
      {canExportOrders && canViewFinancials ? (
        <>
          <Tooltip title="Печать">
            <Button aria-label="Печать" type="primary" icon={<PrinterOutlined />} onClick={handlePrint} disabled={details.length === 0} />
          </Tooltip>
          <Tooltip title="Экспорт в Excel">
            <Button
              aria-label="Экспорт в Excel"
              icon={<FileExcelOutlined />}
              onClick={() => void handleExportExcel()}
              loading={isExporting}
              disabled={details.length === 0 || isClientResolving || isAnyExcelExporting}
            />
          </Tooltip>
        </>
      ) : null}
      {canExportOrders ? (
        <Tooltip title="PDF для производства">
          <Button
            aria-label="PDF для производства"
            icon={<FilePdfOutlined />}
            style={{ ...productionPdfButtonStyle, minWidth: 28, minHeight: 28 }}
            onClick={handleProductionPdf}
            disabled={productionPdfDisabled}
          />
        </Tooltip>
      ) : null}
      {orderSendAction}
      {classicMoreMenuShown ? (
        <Dropdown trigger={['click']} menu={classicMoreMenu}>
          <Tooltip title="Ещё действия">
            <Button aria-label="Ещё действия" icon={<EllipsisOutlined />} loading={isSnapshotExporting} />
          </Tooltip>
        </Dropdown>
      ) : null}
    </>
  ) : null;
  const workbenchLinkItems: OrderLinkItem[] = isWorkbench && record ? [
    ...(featureFlags.projects && projectId ? [{
      key: 'project',
      icon: <FolderOutlined />,
      label: `Проект ${projectLabel}`,
      to: `/projects/show/${projectId}`,
    }] : []),
    ...((record.groups ?? backendOrder?.groups ?? []) as any[]).map((group: any, index: number) => ({
      key: `group-${group.groupId ?? group.id ?? index}`,
      icon: <ApartmentOutlined />,
      label: [group.code, group.name].filter(Boolean).join(' · ') || 'Группа',
      hint: group.isPrimary ? 'основная' : 'группа',
    })),
    ...collectOrderBasisProjects(details || []).map((name: string) => ({
      key: `basis-${name}`,
      icon: <BlockOutlined />,
      label: `Базис-проект ${name}`,
    })),
    ...dowelingLinks.map((link: any, index: number) => {
      const dowelingOrderId = link.doweling_order?.doweling_order_id ?? link.doweling_order_id;
      const name = link.doweling_order?.doweling_order_name || link.doweling_order_name
        || (dowelingOrderId ? String(dowelingOrderId) : '—');
      return {
        key: `doweling-${link.order_doweling_link_id ?? index}`,
        icon: <AimOutlined />,
        label: `Базис-проект ${name}`,
        to: getDowelingOrderShowPath(dowelingOrderId),
      };
    }),
    ...(cutColumnEnabled ? cutOrderJobs.map((job) => {
      const versionRef = latestReadyCutRefByJobId.get(job.cutJobId);
      return {
        key: `cut-${job.cutJobId}`,
        icon: <ScissorOutlined />,
        label: job.name,
        title: job.name,
        to: versionRef ? cutJobDeepLink(versionRef) : cutJobDeepLink(job.cutJobId),
        hint: cutJobProfileLabel(job),
      };
    }) : []),
  ] : [];

  return (
    <Show
      isLoading={false}
      title={ownPageHead ? ' ' : showTitle}
      breadcrumb={ownPageHead ? false : (
        <Breadcrumb>
          <Breadcrumb.Item>
            <Link to="/">
              <HomeOutlined />
            </Link>
          </Breadcrumb.Item>
          <Breadcrumb.Item>
            <Link to="/orders">Заказы</Link>
          </Breadcrumb.Item>
          <Breadcrumb.Item>Просмотр</Breadcrumb.Item>
        </Breadcrumb>
      )}
      headerButtons={() => ownPageHead ? null : (
        deletedOrder ? null : (
          isMobile ? (
            <>
              {canEditOrderContent && <EditButton>Изменить</EditButton>}
              {orderSendAction}
              <Dropdown
                trigger={['click']}
                menu={{
                  items: [
                    ...(canUpdateOrders ? [{
                      key: 'refresh',
                      icon: <ReloadOutlined />,
                      label: 'Обновить',
                      disabled: isRefreshingOrder,
                    }] : []),
                    ...(canExportOrders ? [
                      ...(canViewFinancials ? [{
                        key: 'print',
                        icon: <PrinterOutlined />,
                        label: 'Печать',
                        disabled: !record || details.length === 0,
                      },
                      {
                        key: 'excel',
                        icon: <FileExcelOutlined />,
                        label: 'Экспорт в Excel',
                        disabled: !record || details.length === 0 || isClientResolving || isAnyExcelExporting,
                      }] : []),
                      {
                        key: 'pdf-production',
                        icon: <FilePdfOutlined />,
                        label: 'PDF для производства',
                        disabled: productionPdfDisabled,
                      },
                      {
                        key: 'excel-without-prices',
                        icon: <FileExcelOutlined />,
                        label: 'Excel для производства',
                        disabled: !record || details.length === 0 || isClientResolving || isAnyExcelExporting,
                      },
                      ...(canViewFinancials ? [{
                        key: 'json',
                        icon: <FileTextOutlined />,
                        label: 'JSON snapshot',
                        disabled: !record || isSnapshotExporting,
                      }] : []),
                    ] : []),
                    ...((canMoveOrderProject || canDeleteOrder) && (canViewFinancials || canExportOrders)
                      ? [
                          {
                            type: 'divider' as const,
                          },
                        ]
                      : []),
                    ...reworkMenuItems,
                    ...(canMoveOrderProject
                      ? [
                          {
                            key: 'move-project',
                            icon: <SwapOutlined />,
                            label: 'Перенести в другой проект',
                          },
                        ]
                      : []),
                    ...(canDeleteOrder
                      ? [
                          {
                            key: 'delete-order',
                            icon: <DeleteOutlined />,
                            label: 'Удалить заказ',
                            danger: true,
                          },
                        ]
                      : []),
                  ],
                  onClick: ({ key }) => {
                    if (key === 'refresh') {
                      void handleRefreshOrder();
                    }
                    if (key === 'print') {
                      handlePrint();
                    }
                    if (key === 'excel') {
                      void handleExportExcel();
                    }
                    if (key === 'pdf-production') {
                      handleProductionPdf();
                    }
                    if (key === 'excel-without-prices') {
                      void handleExportExcel('without-prices');
                    }
                    if (key === 'json') {
                      void handleExportSnapshot();
                    }
                    if (key === 'move-project') {
                      setMoveModalOpen(true);
                    }
                    if (key === 'rework-start') {
                      setReworkStartRequest((n) => n + 1);
                    }
                    if (key === 'delete-order') {
                      handleDeleteOrder();
                    }
                  },
                }}
              >
                <Button icon={<EllipsisOutlined />} aria-label="Ещё действия" />
              </Dropdown>
            </>
          ) : (
            <>
              {clientScreenControl}
              {canEditOrderContent && <EditButton>Изменить</EditButton>}
              {canUpdateOrders && (
                <Button
                  icon={<ReloadOutlined />}
                  onClick={() => void handleRefreshOrder()}
                  loading={isRefreshingOrder}
                >
                  Обновить
                </Button>
              )}
              {canExportOrders ? (
                <>
                  {canViewFinancials && (
                    <>
                      <Button
                        type="primary"
                        icon={<PrinterOutlined />}
                        onClick={handlePrint}
                        disabled={!record || details.length === 0}
                      >
                        Печать
                      </Button>
                      <Tooltip title="Экспорт в Excel">
                        <Button
                          aria-label="Экспорт в Excel"
                          icon={<FileExcelOutlined />}
                          onClick={() => void handleExportExcel()}
                          loading={isExporting}
                          disabled={!record || details.length === 0 || isClientResolving || isAnyExcelExporting}
                        />
                      </Tooltip>
                    </>
                  )}
                  {productionPdfAction}
                </>
              ) : null}
              {orderSendAction}
              {classicMoreMenuShown ? (
                <Dropdown
                  trigger={['click']}
                  menu={classicMoreMenu}
                >
                  <Tooltip title="Ещё действия">
                    <Button
                      aria-label="Ещё действия"
                      icon={isSnapshotExporting ? <DownloadOutlined /> : <EllipsisOutlined />}
                      loading={isSnapshotExporting}
                      disabled={!record}
                    />
                  </Tooltip>
                </Dropdown>
              ) : null}
            </>
          )
        )
      )}
    >
      <OrderShowProgressiveSurface
        state={orderShowLoading}
        hasDeletedOrder={Boolean(deletedOrderModel)}
        hasPrimaryData={hasOrderShowData}
        queryError={queryResult.isError}
        sectionError={!useBackendOrdersRead && detailsError}
        onRetry={() => { void queryResult.refetch(); }}
        onSectionRetry={() => { void refetchDetails(); }}
      >
        {deletedOrderModel && deletedOrderRestoreHandler ? (
        <DeletedOrderCard
          model={deletedOrderModel}
          onRestore={deletedOrderRestoreHandler}
          canRestore={canRestore}
          showFinancials={canViewFinancials}
        />
      ) : record && (
        <div className={orderShowPageClassName} style={orderShowStickyStyle}>
          <div ref={orderShowStickySentinelRef} className="order-show-sticky-sentinel" aria-hidden />
          {isWorkbench ? (
            <>
              <nav className="wb-order-crumbs" aria-label="Хлебные крошки">
                <Link to="/orders">Заказы</Link>
                <RightOutlined aria-hidden />
                <span>{record.order_name}</span>
              </nav>
              <div className="wb-order-bar-slot" data-on={workbenchHeadHidden} aria-hidden={!workbenchHeadHidden}>
                <OrderShowHeader
                  record={record}
                  details={detailsWithLiveProductionStatuses}
                  dowelingLinks={dowelingLinks}
                  compactSticky
                  showFinancials={canViewFinancials}
                  hdfDetails={hdfDetails}
                  onRefreshOrder={refreshOrderShow}
                  compactActions={workbenchBarActions}
                  onCompactTwoRowsChange={setOrderBarTwoRows}
                  detailMaterialNames={headerMaterialNames}
                  headerMaterialName={headerMaterialName}
                />
              </div>
            </>
          ) : null}
          {isOperational ? (
            <OperationalPageHeader
              breadcrumbs={(
                <Space split={<span>›</span>} size={6}>
                  <Link to="/orders">Заказы</Link>
                  <span>{record.order_name}</span>
                  {activeOrderInfoLabel ? <span>{activeOrderInfoLabel}</span> : null}
                </Space>
              )}
              title={`Заказ ${record.order_name}${activeOrderInfoLabel ? ` · ${activeOrderInfoLabel}` : ''}`}
              description={activeOperationalTab === 'labels'
                ? 'Предпросмотр, навигация и печать производственных бирок без перехода между разделами.'
                : activeOperationalTab === 'cut'
                  ? 'Контроль готовности деталей, заданий и листов раскроя в контексте заказа.'
                  : canViewFinancials
                    ? 'Контроль состава, производства, финансов и документов заказа в одном рабочем пространстве.'
                    : 'Контроль состава, производства и документов заказа в одном рабочем пространстве.'}
              actions={(
                activeOperationalTab === 'labels' ? (
                  <>
                    {canEditOrderContent ? (
                      <Button icon={<EditOutlined />} onClick={() => navigate(`/orders/edit/${record.order_id}?tab=additional`)}>
                        Изменить
                      </Button>
                    ) : null}
                    {can('cad.view') && <Button onClick={() => navigate(`/cad/orders/${record.order_id}`)}>Фрезеровки CAD</Button>}
                    {canUpdateOrders ? (
                      <Button
                        icon={<ReloadOutlined />}
                        onClick={() => void handleRefreshOrder()}
                        loading={isRefreshingOrder}
                      >
                        Обновить
                      </Button>
                    ) : null}
                    {canExportOrders ? (
                      <>
                        {productionPdfAction}
                        {productionExcelOverflowAction}
                        {canViewFinancials && (
                          <>
                            <Button icon={<DownloadOutlined />} onClick={handlePrint}>
                              PDF
                            </Button>
                            <Button type="primary" icon={<PrinterOutlined />} onClick={handlePrint}>
                              Печать
                            </Button>
                          </>
                        )}
                      </>
                    ) : null}
                  </>
                ) : (
                  <>
                    {clientScreenControl}
                    <Button
                      icon={<EyeOutlined />}
                      onClick={() => {
                        setActiveOperationalTab('overview');
                        setActiveInfoPanel(null);
                      }}
                    >
                      Просмотр
                    </Button>
                    {canEditOrderContent ? (
                      <Button icon={<EditOutlined />} onClick={() => navigate(`/orders/edit/${record.order_id}`)}>
                        Редактировать
                      </Button>
                    ) : null}
                    {canUpdateOrders ? (
                      <Button
                        icon={<ReloadOutlined />}
                        onClick={() => void handleRefreshOrder()}
                        loading={isRefreshingOrder}
                      >
                        Обновить
                      </Button>
                    ) : null}
                    {canExportOrders ? (
                      <>
                        {productionPdfAction}
                        {productionExcelOverflowAction}
                      </>
                    ) : null}
                    {canUpdateOrders ? (
                      <Button
                        type="primary"
                        icon={<CheckOutlined />}
                        onClick={() => message.success('Заказ готов к передаче на следующий этап')}
                      >
                        Передать на следующий этап
                      </Button>
                    ) : null}
                  </>
                )
              )}
            />
          ) : null}
          {record?.order_id ? (
            <OrderReworkPanel
              orderId={Number(record.order_id)}
              onStartActionChange={setReworkStartMenu}
              startRequest={reworkStartRequest}
              version={Number(record.version ?? backendOrder?.version ?? 0)}
              details={(detailsWithLiveProductionStatuses as Array<Record<string, unknown>>).map((detail) => ({
                id: Number(detail.detail_id),
                detailNumber: detail.detail_number == null ? null : Number(detail.detail_number),
                name: String(detail.detail_name ?? ''),
                productionStatusId: detail.production_status_id == null ? null : Number(detail.production_status_id),
                productionRound: Number(detail.production_round ?? 1),
              }))}
              stages={(productionStatusesData?.data ?? []).map((status: Record<string, unknown>) => ({
                id: Number(status.production_status_id),
                name: String(status.production_status_name ?? ''),
                sortOrder: Number(status.sort_order ?? 0),
                code: status.production_status_code == null ? null : String(status.production_status_code),
                isActive: status.is_active !== false,
              }))}
              onChanged={() => {
                void queryResult.refetch();
                void refetchDetails();
              }}
            />
          ) : null}
          <div
            ref={orderShowSummaryTabsRef}
            className={`order-show-summary-tabs-sticky${orderShowSummaryStuck ? ' order-show-summary-tabs-sticky--stuck' : ''}`}
          >
            <OrderShowHeader
              record={record}
              details={detailsWithLiveProductionStatuses}
              dowelingLinks={dowelingLinks}
              compactSticky={orderShowStickyEnabled && orderShowSummaryStuck}
              detailMaterialNames={headerMaterialNames}
              headerMaterialName={headerMaterialName}
              showFinancials={canViewFinancials}
              hdfDetails={hdfDetails}
              actions={workbenchHeadActions}
              compactActions={classicBarActions}
              onCompactTwoRowsChange={setOrderBarTwoRows}
              projectLabel={featureFlags.projects && projectId ? projectLabel : null}
              projectId={featureFlags.projects ? projectId : null}
              onAddPayment={openAddPayment}
              onRefreshOrder={refreshOrderShow}
            />
            {quickPaymentMounted && openAddPaymentForm && record?.order_id ? (
              <WorkbenchQuickPaymentSheet
                key={Number(record.order_id)}
                open={quickPaymentOpen && quickPaymentAvailable}
                orderId={Number(record.order_id)}
                orderName={String(record.order_name ?? record.order_id)}
                clientName={record.client_name}
                remaining={quickPaymentRemaining(record as Record<string, unknown>)}
                onClose={() => setQuickPaymentOpen(false)}
                onReconcile={reconcileQuickPayment}
                onOpenFullForm={() => { setQuickPaymentOpen(false); openAddPaymentForm(); }}
                layout={isMobile ? 'sheet' : 'dialog'}
              />
            ) : null}

            <div ref={orderShowTabsShellRef} className="order-show-tabs-shell">
            <div
              role="tablist"
              aria-label="Секции заказа"
              className="order-show-info-tabs"
              style={{
                display: 'flex',
                flexWrap: 'nowrap',
                width: '100%',
                borderBottom: '1px solid var(--app-border)',
                overflow: 'hidden',
              }}
            >
              {renderedOrderInfoTabs.map((tab) => {
                const isActive = isOperational
                  ? activeOperationalTab === tab.key
                  : activeInfoPanel === tab.panel;

                return (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    title={tab.label}
                    className="order-show-info-tab"
                    onClick={() => {
                      if (isOperational) {
                        setActiveOperationalTab(tab.key);
                        setActiveInfoPanel(tab.panel);
                      } else {
                        setActiveInfoPanel(isActive ? null : tab.panel);
                      }
                    }}
                    style={{
                      flex: '1 1 0',
                      minWidth: 0,
                      height: 30,
                      padding: '4px 8px',
                      border: '1px solid var(--app-border)',
                      borderBottom: isActive ? '1px solid var(--app-surface)' : '1px solid var(--app-border)',
                      borderRadius: '6px 6px 0 0',
                      background: isActive ? 'var(--app-surface)' : 'var(--app-surface-muted)',
                      color: isActive ? tab.color : 'var(--app-text-muted)',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                      marginBottom: -1,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 4,
                    }}
                  >
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {tab.label}
                    </span>
                    {tab.count != null ? <span className="order-show-info-tab__count">{tab.count}</span> : null}
                    {isActive ? <UpOutlined style={{ fontSize: 10 }} /> : <DownOutlined style={{ fontSize: 10 }} />}
                  </button>
                );
              })}
            </div>
            </div>
            {orderShowDetailsToolbar}
          </div>

          {isWorkbench ? (
            <>
              <section className={`wb-panel wb-order-flow${workbenchFlowOpen ? ' wb-order-flow--open' : ''}`}>
                <button
                  type="button"
                  className="wb-order-flow__summary"
                  aria-expanded={workbenchFlowOpen}
                  onClick={() => setWorkbenchFlowOpen((open) => !open)}
                >
                  <RightOutlined className="wb-order-flow__chevron" aria-hidden />
                  <h2>Ход производства</h2>
                  <span className="wb-order-flow__sub">
                    {productionSummaryDetailsLoaded ? (
                      <OrderProductionFlowCodes
                        details={detailsWithLiveProductionStatuses}
                        statuses={productionStatusesData?.data as any[] ?? []}
                      />
                    ) : null}
                  </span>
                </button>
                {workbenchFlowOpen ? (
                  <div className="wb-order-flow__body">
                    <OrderProductionFlow
                      details={detailsWithLiveProductionStatuses}
                      statuses={productionStatusesData?.data as any[] ?? []}
                      loading={productionStatusesLoading || !productionSummaryDetailsLoaded}
                    />
                    {featureFlags.orderStatusBoard && featureFlags.cncTelegram && Number.isFinite(Number(record?.order_id)) ? (
                      <div className="wb-order-flow__actions">
                        <Link to={mdfBoardOrderLink(Number(record?.order_id), dayjs().format('YYYY-MM-DD'))}>
                          На МДФ-доске
                        </Link>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </section>
              {isMobile && canViewFinancials ? (
                <WorkbenchOrderPaymentsSection payments={payments as Record<string, unknown>[]} orderId={record?.order_id ? Number(record.order_id) : null} />
              ) : null}
              <Tooltip title={workbenchSideCollapsed ? 'Показать боковую панель' : 'Свернуть боковую панель'} placement="left">
                <button
                  type="button"
                  className="wb-order-side-rail"
                  aria-label={workbenchSideCollapsed ? 'Показать боковую панель' : 'Свернуть боковую панель'}
                  aria-expanded={!workbenchSideCollapsed}
                  aria-controls="order-show-side"
                  onClick={toggleWorkbenchSide}
                >
                  <span className="wb-order-side-rail__grip" aria-hidden>
                    {workbenchSideCollapsed ? <LeftOutlined /> : <RightOutlined />}
                  </span>
                </button>
              </Tooltip>
              <aside id="order-show-side" className="wb-order-side" aria-label="Сводка заказа" hidden={workbenchSideCollapsed}>
                <OrderClientCard
                  clientId={record.client_id}
                  clientName={record.client_name}
                  canViewClients={!featureFlags.useBackendPermissions || can('clients.view')}
                />
                <OrderDatesCard record={record} />
                <OrderLinksCard items={workbenchLinkItems} />
                <OrderNotesCard notes={record.notes} />
                <OrderDeliveryCard
                  deliveryMethod={backendOrder?.header?.deliveryMethod}
                  deliveryAddress={backendOrder?.header?.deliveryAddress}
                  deliveryNotes={backendOrder?.header?.deliveryNotes}
                  startShift={backendOrder?.header?.startShift}
                />
              </aside>
            </>
          ) : null}

            {activeInfoPanel && (
              <div
                className="order-show-info-panel"
                role="tabpanel"
                style={{
                  border: '1px solid var(--app-border)',
                  borderTop: 'none',
                  padding: activeInfoPanel === 'additional' || activeInfoPanel === 'cut' ? 8 : 12,
                  background: 'var(--app-surface)',
                }}
              >
                <OrderLifecycleReadSurface active={activeInfoPanel === 'groups'}>
                  {activeInfoPanel === 'groups' && (
                    useBackendOrdersRead && featureFlags.useBackendGroups && record?.order_id ? (
                      <GroupLinksEditor
                        orderId={record.order_id}
                        version={record.version ?? backendOrder?.version ?? 0}
                        initialGroups={record.groups ?? backendOrder?.groups ?? []}
                      />
                    ) : (
                      <span style={{ color: 'var(--app-text-muted)', fontStyle: 'italic' }}>Группы недоступны</span>
                    )
                  )}
                </OrderLifecycleReadSurface>

                <OrderLifecycleReadSurface active={activeInfoPanel === 'deadlines'}>
                  {activeInfoPanel === 'deadlines' && (
                    <OrderDeadlinePanel orderId={record.order_id} embedded />
                  )}
                </OrderLifecycleReadSurface>

                {canViewFinancials && activeInfoPanel === 'finance' && (
                  <div
                    onDoubleClick={() => {
                      if (record?.order_id) {
                        navigate(`/orders/edit/${record.order_id}?tab=finance`);
                      }
                    }}
                    style={{ cursor: 'pointer' }}
                  >
                    {record?.order_id && canCreatePayment ? (
                      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
                        <Button
                          type="primary"
                          icon={<PlusOutlined />}
                          style={{ minHeight: 40 }}
                          onClick={(event) => {
                            event.stopPropagation();
                            navigate(buildOrderEditAddPaymentPath(Number(record.order_id)));
                          }}
                          onDoubleClick={(event) => event.stopPropagation()}
                        >
                          Добавить платёж
                        </Button>
                      </div>
                    ) : null}
                    <OrderFinanceBlock record={record} payments={payments} />
                  </div>
                )}

                {activeInfoPanel === 'cut' && cadActions && <div style={{ marginBottom: 8 }}>{cadActions}</div>}
                {activeInfoPanel === 'cut' && (
                  cutColumnEnabled ? (
                    <CutPage embeddedOrderId={record.order_id} onDirtyChange={cadVisible ? reportCutDirty : undefined} />
                  ) : (
                    <span style={{ color: 'var(--app-text-muted)', fontStyle: 'italic' }}>Раскрой недоступен</span>
                  )
                )}

                {activeInfoPanel === 'additional' && (
                  isOperational && activeOperationalTab === 'labels' ? (
                    <div className="order-label-operational-view">
                      {labelsEnabled && record?.order_id ? (
                        <OrderLatestLabelsPreview orderId={record.order_id} />
                      ) : (
                        <span style={{ color: 'var(--app-text-muted)' }}>Бирки недоступны</span>
                      )}
                    </div>
                  ) : (
                    <div className="order-additional">
                    {/* Три колонки: Даты | Производство | Присадки + Раскрой */}
                    <div
                      className="order-additional__summary"
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                        gap: 12,
                        alignItems: 'start',
                      }}
                    >
                      {/* Колонка 1 — Даты */}
                      <div>
                        {featureFlags.projects && projectId ? (
                          <div
                            aria-label="Проект заказа"
                            style={{
                              minHeight: 40,
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                              marginBottom: 8,
                              paddingBottom: 8,
                              borderBottom: '1px solid var(--app-border)',
                            }}
                          >
                            <span style={{ fontSize: 12, color: 'var(--app-text-muted)' }}>Проект</span>
                            <Link
                              to={`/projects/show/${projectId}`}
                              aria-label={`Открыть проект ${projectLabel}`}
                              style={{
                                display: 'inline-flex',
                                minHeight: 40,
                                alignItems: 'center',
                                fontWeight: 600,
                                fontVariantNumeric: 'tabular-nums',
                              }}
                            >
                              {projectLabel}
                            </Link>
                          </div>
                        ) : null}
                        <div style={{ fontSize: 12, fontWeight: 600, color: '#52c41a', marginBottom: 3 }}>
                          Даты
                        </div>
                        <OrderDatesBlock record={record} compact />
                      </div>

                      {/* Колонка 2 — Производство */}
                      <div style={{ borderLeft: '1px solid var(--app-border)', paddingLeft: 12 }}>
                        <div style={{ fontSize: 12, fontWeight: 600, color: '#fa8c16', marginBottom: 3 }}>
                          Производство
                        </div>
                        <OrderProductionBlock
                          record={record}
                          details={details}
                          millingTypesMap={millingTypesMap}
                          edgeTypesMap={edgeTypesMap}
                          filmsMap={filmsMap}
                          compact
                        />
                      </div>

                      {/* Колонка 3 — Присадки + Раскрой (вертикально, разделены горизонтально) */}
                      <div style={{ borderLeft: '1px solid var(--app-border)', paddingLeft: 12 }}>
                        <div style={{ fontSize: 12, fontWeight: 600, color: '#13c2c2', marginBottom: 3 }}>
                          Базис-проекты
                        </div>
                        {dowelingLinks.length > 0 ? (
                          <Table
                            dataSource={dowelingLinks}
                            rowKey="order_doweling_link_id"
                            size="small"
                            pagination={false}
                            bordered
                            style={{ fontSize: 12 }}
                            components={{
                              header: {
                                cell: (props: any) => <th {...props} style={{ ...props.style, padding: '2px 6px', fontSize: 11 }} />,
                              },
                              body: {
                                cell: (props: any) => <td {...props} style={{ ...props.style, padding: '2px 6px', fontSize: 12 }} />,
                              },
                            }}
                            columns={[
                              {
                                title: 'Номер Базис-проекта',
                                key: 'name',
                                render: (_, link: any) => {
                                  const dowelingOrderId =
                                    link.doweling_order?.doweling_order_id ?? link.doweling_order_id;
                                  const dowelingOrderName =
                                    link.doweling_order?.doweling_order_name ||
                                    link.doweling_order_name ||
                                    (dowelingOrderId ? String(dowelingOrderId) : '—');
                                  const showPath = getDowelingOrderShowPath(dowelingOrderId);

                                  return showPath ? (
                                    <Link to={showPath}>{dowelingOrderName}</Link>
                                  ) : (
                                    dowelingOrderName
                                  );
                                },
                              },
                              {
                                title: 'Конструктор',
                                key: 'engineer',
                                render: (_, link: any) => {
                                  const engineerId = link.doweling_order?.design_engineer_id;
                                  return engineerId ? employeesMap.get(engineerId) || '—' : '—';
                                },
                              },
                            ]}
                          />
                        ) : (
                          <span style={{ color: 'var(--app-text-muted)', fontStyle: 'italic' }}>Нет связанных присадок</span>
                        )}

                        {/* Раскрой — под присадками, горизонтальный разделитель */}
                        {cutColumnEnabled && (
                          <div style={{ marginTop: 8, borderTop: '1px solid var(--app-border)', paddingTop: 8 }}>
                            <div style={{ fontSize: 12, fontWeight: 600, color: '#1677ff', marginBottom: 3 }}>
                              Раскрой
                            </div>
                            <OrderCutIssuesAlert jobs={cutOrderIssues} columnCutJobIds={columnCutJobIds} />
                            {cutOrderJobs.length === 0 && cncOrderCuttingSequences.length === 0 ? (
                              <span style={{ fontSize: 12, color: 'var(--app-text-muted)' }}>—</span>
                            ) : (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                {cutOrderJobs.map((j) => {
                                  const versionRef = latestReadyCutRefByJobId.get(j.cutJobId);
                                  return (
                                    <Link
                                      key={j.cutJobId}
                                      to={versionRef ? cutJobDeepLink(versionRef) : cutJobDeepLink(j.cutJobId)}
                                      title={j.name}
                                      style={{ display: 'inline-block', maxWidth: '100%', fontSize: 12, lineHeight: 1.35 }}
                                    >
                                      {versionRef ? (
                                        <CutJobVersionLines job={versionRef} nameSuffix={<> · Профиль: {cutJobProfileLabel(j)}</>} />
                                      ) : (
                                        <>
                                          {j.name}
                                          <span style={{ color: 'var(--app-text-muted)' }}>
                                            {' '}· Профиль: {cutJobProfileLabel(j)}
                                          </span>
                                        </>
                                      )}
                                    </Link>
                                  );
                                })}
                              </div>
                            )}
                            {cncOrderCuttingSequences.length > 0 && (
                              <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 2 }}>
                                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--app-text-muted)' }}>
                                  Файлы станка
                                </span>
                                {cncOrderCuttingSequences.map((sequence) => (
                                  <span
                                    key={sequence.packetId}
                                    style={{ fontSize: 12, lineHeight: 1.35, color: 'var(--app-text)' }}
                                  >
                                    <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 700 }}>
                                      №{sequence.cuttingSequenceNo}
                                    </span>
                                    <span style={{ color: 'var(--app-text-muted)' }}>
                                      {' '}· {sequence.programName ?? sequence.externalPacketKey}
                                      {' '}· {sequence.materialName}
                                      {' '}· {cncOrderCuttingSequenceStatusLabel(sequence.completionStatus)}
                                      {' '}· {sequence.itemQuantityTotal} дет.
                                    </span>
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="order-additional__materials" style={{ marginTop: 12, borderTop: '1px solid var(--app-border)', paddingTop: 8 }}>
                      <div className="order-additional__title" style={{ fontSize: 12, fontWeight: 600, color: '#1677ff', marginBottom: 6 }}>
                        Материалы заказа
                      </div>
                      {isWorkbench ? (
                        <OrderMaterialsWorkbenchTable
                          filmRows={orderFilmMaterialRows}
                          sheetRows={orderSheetMaterialRows}
                          bathRefs={bathCutJobByDetailId.values()}
                          cutJobNameById={cutJobNameById}
                          filmStock={filmStock}
                          sheetStock={sheetStock}
                          filmEmptyText={cutColumnEnabled ? 'Нет данных по пленке' : 'Нет доступа к данным раскроя'}
                        />
                      ) : (
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 12 }}>
                        <div>
                          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Пленка</div>
                          {filmStock.allowed && <div style={{ marginBottom: 6 }}><OrderFilmStockCaption {...filmStock} /></div>}
                          <Table
                            dataSource={orderFilmMaterialRows}
                            rowKey="key"
                            size="small"
                            pagination={false}
                            bordered
                            loading={bathCutJobsLoading}
                            tableLayout="fixed"
                            locale={{
                              emptyText: cutColumnEnabled ? 'Нет данных по пленке' : 'Нет доступа к данным раскроя',
                            }}
                            columns={[
                              {
                                title: 'Пленка',
                                dataIndex: 'name',
                                key: 'name',
                              },
                              {
                                title: 'м²',
                                dataIndex: 'totalArea',
                                key: 'totalArea',
                                width: ORDER_FILM_COLUMN_WIDTH.number,
                                align: 'right' as const,
                                render: (value: number) => formatNumber(value, 2),
                              },
                              {
                                title: 'Детали',
                                dataIndex: 'detailsCount',
                                key: 'detailsCount',
                                width: ORDER_FILM_COLUMN_WIDTH.number,
                                align: 'center' as const,
                              },
                              {
                                title: 'Пог. м',
                                dataIndex: 'bathLinearMeters',
                                key: 'bathLinearMeters',
                                width: ORDER_FILM_COLUMN_WIDTH.number,
                                align: 'right' as const,
                                render: (value: number) => value > 0 ? formatNumber(value, 1) : '—',
                              },
                              {
                                title: 'Листы',
                                dataIndex: 'bathSheets',
                                key: 'bathSheets',
                                width: ORDER_FILM_COLUMN_WIDTH.sheets,
                                align: 'center' as const,
                                render: (value: number) => value > 0 ? value : '—',
                              },
                              {
                                title: 'Раскрои',
                                dataIndex: 'cutJobIds',
                                key: 'cutJobIds',
                                width: ORDER_FILM_COLUMN_WIDTH.cutJobs,
                                render: (value: number[]) => (
                                  <CutJobLinks compact cutJobIds={value} cutJobNameById={cutJobNameById} />
                                ),
                              },
                              ...(filmStock.allowed ? orderFilmStockColumns<(typeof orderFilmMaterialRows)[number]>(filmStock.byFilmId) : []),
                            ]}
                            summary={(data) => {
                              const totalArea = data.reduce((sum, item) => sum + item.totalArea, 0);
                              const totalDetails = data.reduce((sum, item) => sum + item.detailsCount, 0);
                              const totalMeters = data.reduce((sum, item) => sum + item.bathLinearMeters, 0);
                              const totalSheets = data.reduce((sum, item) => sum + item.bathSheets, 0);

                              return (
                                <Table.Summary.Row>
                                  <Table.Summary.Cell index={0}>
                                    <strong>Итого:</strong>
                                  </Table.Summary.Cell>
                                  <Table.Summary.Cell index={1} align="right">
                                    <strong>{formatNumber(totalArea, 2)}</strong>
                                  </Table.Summary.Cell>
                                  <Table.Summary.Cell index={2} align="center">
                                    <strong>{totalDetails}</strong>
                                  </Table.Summary.Cell>
                                  <Table.Summary.Cell index={3} align="right">
                                    <strong>{totalMeters > 0 ? formatNumber(totalMeters, 1) : '—'}</strong>
                                  </Table.Summary.Cell>
                                  <Table.Summary.Cell index={4} align="center">
                                    <strong>{totalSheets > 0 ? totalSheets : '—'}</strong>
                                  </Table.Summary.Cell>
                                  <Table.Summary.Cell index={5} />
                                  {filmStock.allowed && <><Table.Summary.Cell index={6} /><Table.Summary.Cell index={7} /></>}
                                </Table.Summary.Row>
                              );
                            }}
                          />
                        </div>
                        <div>
                          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Листовые материалы</div>
                          {sheetStock.allowed && <div style={{ marginBottom: 6 }}><OrderSheetStockCaption {...sheetStock} /></div>}
                          <Table
                            dataSource={orderSheetMaterialRows}
                            rowKey="key"
                            size="small"
                            pagination={false}
                            bordered
                            locale={{ emptyText: 'Нет данных по листовым материалам' }}
                            columns={[
                              {
                                title: 'Материал',
                                dataIndex: 'name',
                                key: 'name',
                              },
                              {
                                title: 'м²',
                                dataIndex: 'totalArea',
                                key: 'totalArea',
                                align: 'right' as const,
                                render: (value: number) => formatNumber(value, 2),
                              },
                              {
                                title: 'Детали',
                                dataIndex: 'detailsCount',
                                key: 'detailsCount',
                                align: 'center' as const,
                              },
                              ...(sheetStock.allowed ? orderSheetStockColumns<(typeof orderSheetMaterialRows)[number]>(sheetStock.byId) : []),
                            ]}
                            summary={(data) => {
                              const totalArea = data.reduce((sum, item) => sum + item.totalArea, 0);
                              const totalDetails = data.reduce((sum, item) => sum + item.detailsCount, 0);

                              return (
                                <Table.Summary.Row>
                                  <Table.Summary.Cell index={0}>
                                    <strong>Итого:</strong>
                                  </Table.Summary.Cell>
                                  <Table.Summary.Cell index={1} align="right">
                                    <strong>{formatNumber(totalArea, 2)}</strong>
                                  </Table.Summary.Cell>
                                  <Table.Summary.Cell index={2} align="center">
                                    <strong>{totalDetails}</strong>
                                  </Table.Summary.Cell>
                                  {sheetStock.allowed && <><Table.Summary.Cell index={3} /><Table.Summary.Cell index={4} /></>}
                                </Table.Summary.Row>
                              );
                            }}
                          />
                        </div>
                      </div>
                      )}
                    </div>

                    {/* Ниже — на всю ширину: Файлы, Бирки, Служебная информация */}
                    <div className="order-additional__extras" style={{ marginTop: 12, borderTop: '1px solid var(--app-border)', paddingTop: 8 }}>
                      {/* Файлы */}
                      <div className="order-additional__files" style={{ marginBottom: 8 }}>
                        <div style={{ fontSize: 12, fontWeight: 600, color: '#722ed1', marginBottom: 3 }}>
                          Файлы
                        </div>
                        <OrderFilesBlock record={record} compact />
                      </div>

                      {labelsEnabled && record?.order_id && (
                        <div className="order-additional__labels">
                          <OrderLatestLabelsPreview orderId={record.order_id} />
                        </div>
                      )}

                      {/* Служебная информация — спойлер, по умолчанию свёрнут */}
                      <details className="order-additional__meta" style={{ borderTop: '1px solid var(--app-border)', paddingTop: 8 }}>
                        <summary
                          style={{
                            fontSize: 12,
                            fontWeight: 600,
                            color: 'var(--app-text-muted)',
                            marginBottom: 3,
                            cursor: 'pointer',
                          }}
                        >
                          Служебная информация
                        </summary>
                        <div style={{ marginTop: 3 }}>
                          <OrderMetaBlock record={record} compact />
                        </div>
                      </details>
                      {isWorkbench && record?.order_id ? (
                        <div className="order-additional__history">
                          <OrderHistorySpoiler orderId={Number(record.order_id)} />
                        </div>
                      ) : null}
                    </div>
                    </div>
                  )
                )}
              </div>
            )}

          {/* Детали заказа - компактная таблица */}
          {!!backendOrder?.catalogLines?.length && <Card title="Услуги/товары" size="small" style={{ marginBottom: 16 }}>
            <OrderCatalogLinesTable rows={backendOrder.catalogLines} canViewFinancials={canViewFinancials} />
          </Card>}
          <div ref={orderShowDetailsBlockRef} className="order-show-details-section">
            {cutColumnEnabled && <OrderColumnCutIssuesAlert jobs={cutOrderIssues} columnCutJobIds={columnCutJobIds} />}
            {isMobile ? (
              <DetailCardList rows={details} lookups={detailCardLookups} highlightDetailId={highlightDetail}
                selectionEnabled={cutSelectMode} selectedIds={cutSelectedDetailIds}
                onSelectionChange={setCutSelectedDetailIds}
                bazisCutLinkEnabled={bazisCutLinkEnabled}
                bazisProjectLinkEnabled={bazisProjectLinkEnabled} />
            ) : (
            <TableTopScroll className="order-show-details-table-wrap" horizontalEdgeScrollButton horizontalBackScrollButton={isWorkbench}>
            <OrderCutColumn.Provider value={cutColumn}>
            <CadFocus.Provider value={cadPlanning ? focusCad : null}>
            <MemoizedOrderShowTable
              renderVersion={orderShowDetailTableRenderVersion}
              className={`${groupingActive ? 'details-grouped ' : ''}order-show-details-table`}
              dataSource={orderShowDetailsDataSource as any}
              rowKey={(row: any) =>
                row?.kind === 'separator' || row?.kind === 'summary'
                  ? row.key
                  : (row?.kind === 'detail' ? row.detail : row).detail_id
              }
              scroll={{ x: 'max-content' }}
              rowSelection={
                cutSelectionShown
                  ? {
                      selectedRowKeys: cutSelectedDetailIds,
                      onChange: (keys) => setCutSelectedDetailIds(filterNumericKeys(keys)),
                      getCheckboxProps: (row: any) =>
                        row?.kind === 'separator' || row?.kind === 'summary'
                          ? { disabled: true }
                          : {},
                      renderCell: (_c: boolean, row: any, _i: number, node: React.ReactNode) => {
                        if (row?.kind === 'summary') return null;
                        if (row?.kind !== 'separator') return node;
                        const state = groupCheckboxState(cutSelectedDetailIds, row.selectionKeys);
                        if (state === 'empty') return null;
                        return (
                          <Checkbox
                            checked={state === 'checked'}
                            indeterminate={state === 'indeterminate'}
                            onChange={() => setCutSelectedDetailIds(filterNumericKeys(toggleGroupSelection(cutSelectedDetailIds, row.selectionKeys)))}
                          />
                        );
                      },
                    }
                  : undefined
              }
              size="small"
              pagination={false}
              bordered
              showSorterTooltip={false}
              onChange={(_pagination, _filters, sorter) => {
                const next = Array.isArray(sorter) ? sorter[0] : sorter;
                if (next?.columnKey && (next.order === 'ascend' || next.order === 'descend')) {
                  setOrderShowActiveSorter({ key: String(next.columnKey), order: next.order });
                } else {
                  setOrderShowActiveSorter(null);
                }
              }}
              sticky={orderShowDetailTableSticky}
              tableLayout="fixed"
              style={{ fontSize: 12 }}
              rowClassName={(row: any, index) => {
                const detailRow = row?.kind === 'detail' ? row.detail : row;
                const isHighlighted = highlightDetail != null && detailRow?.detail_id === highlightDetail;
                const highlightClass = isHighlighted ? ' highlighted-row' : '';
                if (row?.kind === 'separator') return `detail-group-separator${highlightClass}`;
                if (row?.kind === 'summary') return 'detail-group-summary';
                if (!groupingActive) return `${index % 2 === 0 ? 'table-row-light' : 'table-row-dark'}${highlightClass}`;
                const groupIndex = row?.kind === 'detail' ? row.groupIndex : index;
                return `detail-group-tint-${groupIndex % GROUP_TINT_COUNT}${highlightClass}`;
              }}
              onRow={(row: any) => ({
                onDoubleClick: () => {
                  if (!canEditOrderContent) return;
                  if (row?.kind === 'separator' || row?.kind === 'summary') return;
                  const d = row?.kind === 'detail' ? row.detail : row;
                  if (d?.order_id) navigate(`/orders/edit/${d.order_id}`);
                },
                style: {
                  cursor:
                    !canEditOrderContent || row?.kind === 'separator' || row?.kind === 'summary'
                      ? 'default'
                      : 'pointer',
                },
              })}
              components={ORDER_SHOW_DETAIL_TABLE_COMPONENTS}
              columns={stableRenderedDetailColumns}
              summary={() => {
                const totalCount = details.length;
                const totalQuantity = details.reduce((sum, d) => sum + (d.quantity || 0), 0);
                const totalArea = calculateOrderTotalArea(details);
                const totalCost = details.reduce((sum, d) => sum + (d.detail_cost || 0), 0);

                const base = cutSelectionShown ? 1 : 0;
                return (
                  <Table.Summary fixed>
                    <Table.Summary.Row style={{ backgroundColor: 'var(--app-surface-muted)', fontWeight: 'bold' }}>
                      {cutSelectionShown && <Table.Summary.Cell index={0} />}
                      {visibleDetailColumns.map((column, index) => {
                        const key = String(column.key ?? '');
                        if (key === 'detail_number') {
                          return (
                            <Table.Summary.Cell key={key} index={base + index} align="center">
                              <span style={{ color: '#1890ff' }}>{totalCount}</span>
                            </Table.Summary.Cell>
                          );
                        }
                        if (key === 'quantity') {
                          return (
                            <Table.Summary.Cell key={key} index={base + index} align="center">
                              <span style={{ color: '#1890ff' }}>{totalQuantity}</span>
                            </Table.Summary.Cell>
                          );
                        }
                        if (key === 'area') {
                          return (
                            <Table.Summary.Cell key={key} index={base + index} align="center">
                              <span style={{ color: '#1890ff' }}>{totalArea.toFixed(2)}</span>
                            </Table.Summary.Cell>
                          );
                        }
                        if (key === 'detail_cost') {
                          return (
                            <Table.Summary.Cell key={key} index={base + index} align="right">
                              <span style={{ color: '#52c41a' }}>
                                {totalCost.toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                              </span>
                            </Table.Summary.Cell>
                          );
                        }
                        return <Table.Summary.Cell key={key || index} index={base + index} />;
                      })}
                    </Table.Summary.Row>
                  </Table.Summary>
                );
              }}
            />
            </CadFocus.Provider>
            </OrderCutColumn.Provider>
            </TableTopScroll>
            )}
          </div>

          {/* Скрытый компонент для печати */}
          {canViewFinancials && <OrderPrintView
            ref={printRef}
            order={{
              order_id: record.order_id,
              order_name: record.order_name,
              order_date: record.order_date,
              total_amount: record.total_amount,
              final_amount: record.final_amount,
              paid_amount: record.paid_amount,
              parts_count: record.parts_count,
              total_area: record.total_area,
              notes: record.notes,
            }}
            details={details.map(detail => ({
              ...detail,
              milling_type: { milling_type_name: millingTypesMap.get(detail.milling_type_id) || '' },
              edge_type: { edge_type_name: edgeTypesMap.get(detail.edge_type_id) || '' },
              film: { film_name: filmsMap.get(detail.film_id) || '' },
            }))}
            client={exportClient ?? undefined}
          />}
          {cutEnabled && record?.order_id && (
            <OrderLifecycleReadSurface active={cutModalOpen}>
              <AddToCutModal
                open={cutModalOpen}
                orderIds={[record.order_id]}
                orderNames={[record.order_name]}
                detailIds={cutSelectedDetailIds}
                nameSuffix={cutSelectedGroupName}
                onClose={() => setCutModalOpen(false)}
                onDone={() => {
                  setCutModalOpen(false);
                  setCutSelectMode(false);
                  setCutSelectedDetailIds([]);
                }}
              />
            </OrderLifecycleReadSurface>
          )}
          {bazisCutVisible && record?.order_id && (
            <OrderLifecycleReadSurface active={bazisCutModalOpen}>
              <AddToBazisCutModal
                open={bazisCutModalOpen}
                orderId={record.order_id}
                detailIds={cutSelectedDetailIds}
                detailQuantities={cutSelectedDetailQuantities}
                onClose={() => setBazisCutModalOpen(false)}
                onDone={() => {
                  setBazisCutModalOpen(false);
                  setCutSelectMode(false);
                  setCutSelectedDetailIds([]);
                }}
              />
            </OrderLifecycleReadSurface>
          )}
          {featureFlags.projects && record?.order_id && record?.client_id && (
            <OrderLifecycleReadSurface active={moveModalOpen}>
              <Modal
                title="Перенести в другой проект"
                open={moveModalOpen}
                onCancel={() => {
                  setMoveModalOpen(false);
                  setMoveUiState({ scopeKey: moveCandidatesScopeKey, createNew: false });
                }}
                onOk={() => void handleMoveProject()}
                okText="Перенести"
                cancelText="Отмена"
                okButtonProps={{ loading: moveSubmitting }}
              >
                <Space direction="vertical" size="middle" style={{ width: '100%' }}>
                  <Checkbox
                    checked={moveCreateNew}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      setMoveUiState({
                        scopeKey: moveCandidatesScopeKey,
                        createNew: checked,
                        targetProjectId: checked ? undefined : moveTargetProjectId,
                      });
                    }}
                  >
                    Создать новый
                  </Checkbox>
                  <Select
                    showSearch
                    disabled={moveCreateNew}
                    loading={moveCandidatesLoading}
                    placeholder="Выберите проект"
                    value={moveTargetProjectId}
                    onChange={(value) => setMoveUiState({
                      scopeKey: moveCandidatesScopeKey,
                      createNew: false,
                      targetProjectId: value,
                    })}
                    options={moveProjectOptions}
                    optionFilterProp="label"
                  />
                  {moveCandidatesError ? (
                    <Alert
                      type="error"
                      showIcon
                      message="Не удалось загрузить проекты"
                      description={moveCandidatesError}
                    />
                  ) : null}
                </Space>
              </Modal>
            </OrderLifecycleReadSurface>
          )}
        </div>
        )}
      </OrderShowProgressiveSurface>
    </Show>
  );
};
