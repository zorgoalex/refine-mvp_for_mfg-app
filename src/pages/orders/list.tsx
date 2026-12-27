import { Table, Tooltip } from '../../ui/tooltipDelay';
import type { TablePaginationConfig } from 'antd/es/table';
import React, { useMemo, useState, useCallback, useEffect } from "react";
import type { Dayjs } from "dayjs";
import {
  IResourceComponentsProps,
  useInvalidate,
  useNavigation,
} from "@refinedev/core";
import {
  List,
  ShowButton,
  EditButton,
  CreateButton,
} from "@refinedev/antd";
import {
  OrderLifecycleReadSurface,
  useCancelInactiveOrderQueriesOnDeactivate,
  useList,
  useOrderLifecycleReadActive,
  useSelect,
} from "../../query/orderLifecycleQueries";
import { usePersistentTable as useTable } from "../../hooks/usePersistentTable";
import { Space, Button, Input, message, Form, Row, Col, Select, DatePicker, InputNumber, Card, Typography, Checkbox, Modal, Upload, Dropdown, Spin, Badge } from "antd";
import { Segmented } from "../../ui/Segmented";
import {
  AppstoreOutlined,
  EyeOutlined,
  EditOutlined,
  PlusOutlined,
  StarFilled,
  SearchOutlined,
  FilterOutlined,
  ClearOutlined,
  CheckCircleOutlined,
  DownloadOutlined,
  UploadOutlined,
  DatabaseOutlined,
  DownOutlined,
  ProjectOutlined,
  TableOutlined,
  ImportOutlined,
  FileExcelOutlined,
  FilePdfOutlined,
  CameraOutlined,
  ApartmentOutlined,
} from "@ant-design/icons";
import { requestOrderImport, type PendingOrderImportKind } from "./components/import/pendingOrderImport";
import type { ColumnsType } from "antd/es/table";
import dayjs from "dayjs";
import { useLocation, useNavigate } from 'react-router-dom';

const { RangePicker } = DatePicker;
const { Text } = Typography;

import { formatNumber } from "../../utils/numberFormat";
import { OrderCreateModal } from "./components/OrderCreateModal";
import { authStorage } from "../../utils/auth";
import { authSession } from "../../api/authSession";
import { hasuraRoleReaches } from "../../utils/hasuraPermissionReach";
import { getMaterialTextColor } from "../calendar/utils/statusColors";
import { resolveDetailMaterialName } from "../../utils/materialDisplayName";
import { ProductionStagesDisplay } from "../../components/ProductionStagesDisplay";
import { resolveOrderStageCodes } from "./currentProductionStatus";
import { useAppSettings, SETTING_KEYS } from "../../hooks/useAppSettings";
import { buildProductionStagesDisplayConfig } from "../../utils/productionWorkflow";
import type { ProductionStatusRef, ProductionWorkflowConfig } from "../../types/productionWorkflow";
import { featureFlags } from "../../config/featureFlags";
import { ordersApi } from "../../api/ordersApi";
import type {
  ImportOrderSnapshotBatchResponse,
  ImportOrderSnapshotReferenceMapping,
} from "../../api/types/orderApi.types";
import { buildSnapshotImportBatchReport } from "./orderSnapshotImportReport";
import { OrderSnapshotReferenceMappingModal } from "./OrderSnapshotReferenceMappingModal";
import {
  extractUnmappedReferencesFromApiError,
  extractUnmappedReferencesFromBatch,
  snapshotReferenceMappingKey,
  type SnapshotUnmappedReferenceRow,
} from "./orderSnapshotReferenceMapping";
import { buildOrderListFilterFormSync } from "./orderListFilterFormSync";
import { DetailFilterSelect, detailFilterRules, NamedFilterSelect } from "./DetailFilterSelect";
import { ORDER_DETAIL_FILTERS, ORDER_MY_ORDERS_FILTER_FIELD } from "../../query/orderMillingFilter";
import { findOrderByName, countOrdersAfter } from "../../api/reports/ordersSearchReportApi";
import { HasuraReportError } from "../../api/hasuraReportClient";
import { canQueryUsersResource } from "../../utils/resourcePermissions";
import { can } from "../../utils/permissions";
import { canViewNavigationResource } from "../../utils/navigationPermissions";
import {
  canViewResourceForUser,
  normalizeRoleVisibilityMatrix,
} from "../../utils/resourceVisibility";
import {
  canManageOrderContent,
  filterOrderFinancialItems,
  ORDER_FINANCIAL_FIELD_KEYS,
} from "../../utils/orderFinancialVisibility";
import { useOrderFinancialVisibility } from "../../hooks/useOrderFinancialVisibility";
import { GroupFilter } from "./components/groups/GroupFilter";
import { AddToCutModal } from "./components/AddToCutModal";
import {
  useKeepAlive,
} from "../../components/workspace/KeepAliveContext";
import {
  isTabletTier,
  SHORT_TABLET_LANDSCAPE_VIEWPORT_QUERY,
  useDeviceTier,
} from "../../hooks/useDeviceTier";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { OrderCardList } from "./mobile/OrderCardList";
import {
  deriveOrderProgressiveLoadingState,
  OrderListProgressiveSurface,
} from './components/OrderProgressiveLoading';
import { buildOrderCardStatusColorMap } from "./mobile/orderCardModel";
import {
  ordersViewStorageKey,
  resolveOrdersViewMode,
  setOrdersViewQuery,
  type OrdersViewMode,
} from './tablet/ordersViewMode';
import {
  applyOrderDetailColumnSettings,
  OrderDetailColumnSettingsButton,
  useOrderDetailColumnPreferences,
  type OrderDetailColumnDefinition,
} from "./components/tables/OrderDetailColumnSettings";
import { resolveOrderListBasisProjectValues } from "./orderListBasisProjects";
import { normalizeOrderListProductionNumbers } from "./orderListProductionNumbers";
import { useAuthCacheNamespace } from "../../query/authCacheNamespace";
import { getOrdersReadBackendMode } from "../../query/orderPrimaryResource";
import { ORDER_PRIMARY_HARD_STALE_TIME_MS } from "../../query/orderPrimaryFetchPolicy";
import { useOrderLifecycleCohort } from "../../performance/orderLifecycleCohortStore";
import { useOptionalUiVariant } from "../../ui-variant/UiVariantProvider";
import { groupOrderRows, ORDER_LIST_GROUPINGS, ORDER_LIST_PERIODS, orderListPeriodOf, orderListPeriodRange, type OrderListPeriod, orderDeadlineHint, orderListWorkbenchDefaultOrder, orderStatusTone, paymentStatusTone, type OrderListGrouping } from "./orderListWorkbench";
import { flattenOrderGroups, isOrderGroupRow, withGroupHeaderColumns } from "./orderListGroupedTable";
import { WorkbenchOrderQuickView } from "./WorkbenchOrderQuickView";
import "./list.css";

const ORDER_LIST_COLUMN_DEFINITIONS: OrderDetailColumnDefinition[] = [
  { key: 'order_name', label: 'Заказ', lockVisible: true },
  ...(featureFlags.projects ? [{ key: 'project_code', label: '№ проекта' }] : []),
  { key: 'doweling_order_name', label: 'Базис-проект' },
  { key: 'bazis_cut_numbers', label: 'Базис-раскрой' },
  { key: 'cut_numbers', label: 'Раскрой' },
  { key: 'bath_cut_numbers', label: 'Расчет ванны' },
  { key: 'groups', label: 'Группа' },
  { key: 'order_date', label: 'Дата заказа' },
  { key: 'client_name', label: 'Клиент' },
  { key: 'milling_type_name', label: 'Фрез-ка' },
  { key: 'material_name', label: 'Материал' },
  { key: 'notes', label: 'Примечание' },
  { key: 'planned_completion_date', label: 'План. дата вып-я' },
  { key: 'order_status_name', label: 'Статус заказа' },
  { key: 'payment_status_name', label: 'Статус оплаты' },
  { key: 'final_amount', label: 'Сумма, итого' },
  { key: 'production_status_name', label: 'Этапы' },
  { key: 'priority', label: 'Приоритет' },
  { key: 'paid_amount', label: 'Сумма оплаты' },
  { key: 'total_amount', label: 'Сумма заказа' },
  { key: 'discount', label: 'Скидка' },
  { key: 'surcharge', label: 'Наценка' },
  { key: 'design_engineer', label: 'Конструктор' },
  { key: 'payment_date', label: 'Дата оплаты' },
  { key: 'issue_date', label: 'Дата выдачи заказа' },
  { key: 'total_area', label: 'Площадь заказа' },
  { key: 'completion_date', label: 'Дата выполнения' },
  { key: 'parts_count', label: 'Кол-во деталей' },
  { key: 'edge_type_name', label: 'Обкат' },
  { key: 'film_name', label: 'Пленка' },
  { key: 'created_by', label: 'Создано' },
  { key: 'actions', label: 'Действия', lockVisible: true, lockPosition: 'end' },
];

const renderOrderListHeaderTitle = (title: React.ReactNode): React.ReactNode => (
  <span
    className="orders-table-header-title"
    title={typeof title === "string" ? title : undefined}
  >
    {title}
  </span>
);

const withOrderListHeaderTitles = (columns: ColumnsType<any>): ColumnsType<any> =>
  columns.map((column) => ({
    ...column,
    title: renderOrderListHeaderTitle(column.title as React.ReactNode),
  }));

interface OrdersMobileHeaderDisclosureProps {
  children: React.ReactNode;
  /** Всегда на виду, под заголовком блока (переключатель вида на телефоне), — не прячется при сворачивании. */
  pinned?: React.ReactNode;
  expanded: boolean;
  mobile: boolean;
  summary: string;
  onToggle: () => void;
}

const OrdersMobileHeaderDisclosure: React.FC<OrdersMobileHeaderDisclosureProps> = ({
  children,
  pinned,
  expanded,
  mobile,
  summary,
  onToggle,
}) => (
  <section
    className={[
      'orders-mobile-header-disclosure',
      mobile ? 'orders-mobile-header-disclosure--mobile' : '',
      expanded ? 'orders-mobile-header-disclosure--expanded' : '',
    ].filter(Boolean).join(' ')}
  >
    <button
      type="button"
      className="orders-mobile-header-disclosure__toggle"
      aria-expanded={expanded}
      aria-controls="orders-mobile-header-controls"
      onClick={onToggle}
    >
      <span className="orders-mobile-header-disclosure__label">
        <FilterOutlined aria-hidden="true" />
        Действия и фильтры
      </span>
      <span className="orders-mobile-header-disclosure__summary">{summary}</span>
      <DownOutlined
        className="orders-mobile-header-disclosure__chevron"
        aria-hidden="true"
      />
    </button>
    {pinned ? <div className="orders-mobile-header-disclosure__pinned">{pinned}</div> : null}
    <div
      id="orders-mobile-header-controls"
      className="orders-mobile-header-disclosure__content"
    >
      <div className="orders-mobile-header-disclosure__content-inner">
        <div className="orders-mobile-header-disclosure__actions">
          {children}
        </div>
      </div>
    </div>
  </section>
);

const ORDER_LIST_GROUPING_KEY = 'erp.orderList.workbenchGrouping';

export const OrderList: React.FC<IResourceComponentsProps> = () => {
  // «NewLine» меняет только отрисовку ячеек; колонки, их ключи и настройки общие.
  const isWorkbench = useOptionalUiVariant()?.variant === 'workbench';
  // «NewLine»: группировка загруженной страницы (мокап 03); выбор запоминается в браузере
  const [listGrouping, setListGrouping] = useState<OrderListGrouping>(() => {
    try {
      const stored = window.localStorage.getItem(ORDER_LIST_GROUPING_KEY);
      return ORDER_LIST_GROUPINGS.some((option) => option.value === stored) ? stored as OrderListGrouping : 'none';
    } catch {
      return 'none';
    }
  });
  const chooseListGrouping = useCallback((value: OrderListGrouping) => {
    setListGrouping(value);
    try { window.localStorage.setItem(ORDER_LIST_GROUPING_KEY, value); } catch { /* только на эту загрузку */ }
  }, []);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [searchOrderId, setSearchOrderId] = useState<string>("");
  const [highlightedOrderId, setHighlightedOrderId] = useState<number | null>(null);
  const [form] = Form.useForm();
  const [filtersVisible, setFiltersVisible] = useState(false);
  const [mobileHeaderExpanded, setMobileHeaderExpanded] = useState(false);
  const [showResultCount, setShowResultCount] = useState(false);
  const [showMyOrders, setShowMyOrders] = useState(false);
  const [groupMode, setGroupMode] = useState<'any' | 'all' | 'primary' | 'none'>('any');
  const [snapshotBatchOpen, setSnapshotBatchOpen] = useState(false);
  const [snapshotBatchRange, setSnapshotBatchRange] = useState<[Dayjs, Dayjs] | null>(null);
  const [snapshotBatchExporting, setSnapshotBatchExporting] = useState(false);
  const [snapshotImporting, setSnapshotImporting] = useState(false);
  const [snapshotImportFileName, setSnapshotImportFileName] = useState<string | null>(null);
  const [snapshotReferenceMapping, setSnapshotReferenceMapping] = useState<{
    file: File;
    rows: SnapshotUnmappedReferenceRow[];
  } | null>(null);
  const [snapshotReferenceMappingValues, setSnapshotReferenceMappingValues] = useState<Record<string, number | null>>({});
  const [snapshotReferenceMappingSubmitting, setSnapshotReferenceMappingSubmitting] = useState(false);

  // Получаем текущего пользователя для фильтра "Мои заказы"
  const currentUser = authStorage.getUser();
  const useBackendOrdersRead = featureFlags.useBackendOrdersRead;
  const useBackendCut = featureFlags.useBackendCut;
  const [selectedCutOrderIds, setSelectedCutOrderIds] = useState<number[]>([]);
  const [addToCutOpen, setAddToCutOpen] = useState(false);
  const canViewUsers = canQueryUsersResource(currentUser);
  const canViewReferences = !featureFlags.useBackendPermissions || can('references.view');
  const { canViewFinancials } = useOrderFinancialVisibility(currentUser);
  const canViewDoweling = !featureFlags.useBackendPermissions || can('doweling.view');
  const canViewEmployees = !featureFlags.useBackendPermissions || can('employees.view');
  const canViewProductionReferences = !featureFlags.useBackendPermissions || can('production.view');
  const canCreateOrders = canManageOrderContent('orders.create', currentUser, canViewFinancials);
  const canUpdateOrders = canManageOrderContent('orders.update', currentUser, canViewFinancials);
  const orderListColumnDefinitions = useMemo(
    () => filterOrderFinancialItems(ORDER_LIST_COLUMN_DEFINITIONS, canViewFinancials),
    [canViewFinancials],
  );
  const orderListDefaultOrder = useMemo(
    () => {
      const keys = orderListColumnDefinitions.map((definition) => definition.key);
      // Same columns; only the order used until the user saves their own.
      return isWorkbench ? orderListWorkbenchDefaultOrder(keys) : keys;
    },
    [isWorkbench, orderListColumnDefinitions],
  );
  // Keep-alive: when this /orders tab is hidden (another tab active) every data
  // hook is disabled so the cached list stops reacting to invalidateQueries.
  const { isActive } = useKeepAlive();
  const ordinaryReadActive = useOrderLifecycleReadActive();
  useCancelInactiveOrderQueriesOnDeactivate();
  const { getSetting, isLoading: appSettingsLoading } = useAppSettings({
    enabled: isActive && ordinaryReadActive,
  });
  const navigationUser = featureFlags.useBackendPermissions
    ? authSession.getUser()
    : currentUser;
  const roleVisibilityMatrix = useMemo(
    () => normalizeRoleVisibilityMatrix(
      getSetting(SETTING_KEYS.RESOURCE_VISIBILITY_BY_ROLE),
    ),
    [getSetting],
  );
  const canViewStatusBoard =
    featureFlags.orderStatusBoard &&
    !appSettingsLoading &&
    canViewNavigationResource(
      'order-status-board',
      navigationUser,
      featureFlags.useBackendPermissions,
      canViewFinancials,
    ) &&
    canViewResourceForUser(
      'order-status-board',
      navigationUser,
      roleVisibilityMatrix,
    );
  const ordersReadBackendMode = getOrdersReadBackendMode(useBackendOrdersRead);
  const authCacheNamespace = useAuthCacheNamespace(ordersReadBackendMode);
  const orderLifecycleCohort = useOrderLifecycleCohort();

  const { tableProps, tableQueryResult, current, pageSize, setCurrent, setPageSize, sorters, setSorters, filters, setFilters } = useTable({
    syncWithLocation: isActive,
    sorters: {
      initial: [
        { field: "order_date", order: "desc" },
        { field: "order_name_numeric", order: "desc" },
      ],
    },
    pagination: {
      mode: "server",
      pageSize: 20,
    },
    meta: { authCacheNamespace },
    queryOptions: {
      enabled: isActive && ordinaryReadActive,
      refetchOnWindowFocus: false,
      staleTime: orderLifecycleCohort === 'treatment'
        ? ORDER_PRIMARY_HARD_STALE_TIME_MS
        : undefined,
    },
  });

  const invalidate = useInvalidate();
  const { show, edit } = useNavigation();
  // «NewLine»: быстрый просмотр заказа справа по клику на строку (мокап 03)
  const [quickViewRow, setQuickViewRow] = useState<Record<string, unknown> | null>(null);
  const deviceTier = useDeviceTier();
  const isMobile = deviceTier === 'phone';
  const isTablet = isTabletTier(deviceTier);
  const shortTabletLandscape = useMediaQuery(SHORT_TABLET_LANDSCAPE_VIEWPORT_QUERY);
  const location = useLocation();
  const routerNavigate = useNavigate();
  const ordersViewKey = ordersViewStorageKey(currentUser?.id);
  const ordersViewMode = useMemo(() => {
    const queryValue = new URLSearchParams(location.search).get('view');
    let storedValue: string | null = null;
    if (ordersViewKey) {
      try {
        storedValue = window.localStorage.getItem(ordersViewKey);
      } catch {
        storedValue = null;
      }
    }
    const resolved = resolveOrdersViewMode(
      queryValue,
      storedValue,
      isMobile ? 'cards' : 'list',
    );
    if (resolved !== 'board') return resolved;
    return isMobile ? 'cards' : canViewStatusBoard ? 'board' : 'list';
  }, [canViewStatusBoard, isMobile, location.search, ordersViewKey]);
  const selectOrdersView = useCallback((nextMode: OrdersViewMode) => {
    if (!isTablet && !isMobile) return;
    if (nextMode === 'board') {
      if (!isTablet || !canViewStatusBoard) return;
      const returnMode = ordersViewMode === 'cards' ? 'cards' : 'list';
      if (ordersViewKey) {
        try {
          window.localStorage.setItem(ordersViewKey, returnMode);
        } catch {
          // Query navigation remains the source of truth when storage is unavailable.
        }
      }
      routerNavigate({
        pathname: location.pathname,
        search: setOrdersViewQuery(location.search, returnMode),
      }, { replace: true });
      routerNavigate('/order-status-board');
      return;
    }
    if (ordersViewKey) {
      try {
        window.localStorage.setItem(ordersViewKey, nextMode);
      } catch {
        // Query navigation remains the source of truth when storage is unavailable.
      }
    }
    routerNavigate({
      pathname: location.pathname,
      search: setOrdersViewQuery(location.search, nextMode),
    });
  }, [canViewStatusBoard, isMobile, isTablet, location.pathname, location.search, ordersViewKey, ordersViewMode, routerNavigate]);

  useEffect(() => {
    if ((!isTablet && !isMobile) || appSettingsLoading) return;
    if (new URLSearchParams(location.search).get('view') !== 'board') return;
    if (isTablet && canViewStatusBoard) {
      routerNavigate('/order-status-board', { replace: true });
      return;
    }
    routerNavigate({
      pathname: location.pathname,
      search: setOrdersViewQuery(location.search, isMobile ? 'cards' : 'list'),
    }, { replace: true });
  }, [appSettingsLoading, canViewStatusBoard, isMobile, isTablet, location.pathname, location.search, routerNavigate]);
  const orderFilterFormSync = useMemo(
    () => buildOrderListFilterFormSync(filters, { useBackendOrdersRead, canViewUsers }),
    [filters, useBackendOrdersRead, canViewUsers],
  );
  const hasActiveOrderFilters = orderFilterFormSync.hasActiveFilters;
  const ordersHeaderSummary = [
    ordersViewMode === 'cards' ? 'Карточки' : 'Список',
    hasActiveOrderFilters || showMyOrders ? 'фильтры активны' : '',
  ].filter(Boolean).join(' · ');
  const toggleMobileHeader = useCallback(() => {
    setMobileHeaderExpanded((current) => {
      const next = !current;
      if (!next) setFiltersVisible(false);
      return next;
    });
  }, []);

  useEffect(() => {
    if (canViewFinancials) return;
    const safeFilters = filters.filter((filter) => (
      !('field' in filter) || !ORDER_FINANCIAL_FIELD_KEYS.has(String(filter.field))
    ));
    if (safeFilters.length !== filters.length) setFilters(safeFilters, 'replace');
    form.setFieldsValue({
      payment_status_name: undefined,
      final_amount_min: undefined,
      final_amount_max: undefined,
      paid_amount_min: undefined,
      paid_amount_max: undefined,
    });
  }, [canViewFinancials, filters, form, setFilters]);

  // URL/useTable filters are source of truth after hard reload.
  useEffect(() => {
    form.setFieldsValue(orderFilterFormSync.values);
    setGroupMode(orderFilterFormSync.groupMode);
    setShowResultCount(orderFilterFormSync.hasActiveFilters);
    setShowMyOrders(orderFilterFormSync.onlyMyOrders);
  }, [form, orderFilterFormSync]);

  // Автоскролл к найденной строке после загрузки данных
  useEffect(() => {
    if (highlightedOrderId && tableProps?.dataSource) {
      // Даём время на рендер таблицы
      const timeoutId = setTimeout(() => {
        const row = document.querySelector(`tr[data-row-key="${highlightedOrderId}"]`);
        if (row) {
          row.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }, 100);
      return () => clearTimeout(timeoutId);
    }
  }, [highlightedOrderId, tableProps?.dataSource]);

  // Обработчик поиска заказа
  const handleSearchOrder = useCallback(async () => {
    if (!searchOrderId || searchOrderId.trim() === "") {
      message.warning("Введите номер заказа для поиска");
      return;
    }

    const orderName = searchOrderId.trim();

    // Сбрасываем сортировку на order_date DESC + order_name_numeric DESC перед поиском
    const isDefaultSort =
      sorters.length >= 2 &&
      sorters[0].field === "order_date" &&
      sorters[0].order === "desc" &&
      sorters[1].field === "order_name_numeric" &&
      sorters[1].order === "desc";

    if (!isDefaultSort) {
      message.info("Сброс сортировки для поиска...");
      setSorters([
        { field: "order_date", order: "desc" },
        { field: "order_name_numeric", order: "desc" },
      ]);
      // Даем время на применение сортировки
      await new Promise(resolve => setTimeout(resolve, 500));
    }

    try {
      if (useBackendOrdersRead) {
        const response = await ordersApi.list({
          page: 1,
          pageSize: 1,
          search: orderName,
          sortBy: "orderDate",
          sortOrder: "desc",
        });
        const foundOrder = response.data[0];

        if (!foundOrder) {
          message.error(`Заказ с "${orderName}" не найден`);
          return;
        }

        setFilters([{ field: "order_name", operator: "contains", value: orderName }], "replace");
        setCurrent(1);
        setHighlightedOrderId(foundOrder.orderId);
        message.success(`Заказ №${foundOrder.orderName} найден`);

        setTimeout(() => {
          setHighlightedOrderId(null);
        }, 3000);
        return;
      }

      // Шаг 1: Находим заказ по order_name (LIKE поиск)
      let foundOrder;
      try {
        foundOrder = await findOrderByName(orderName);
      } catch (e) {
        message.error(e instanceof HasuraReportError && e.code === 'NOT_AUTHENTICATED'
          ? 'Не авторизован. Пожалуйста, войдите в систему.'
          : (e as Error).message || 'Ошибка поиска');
        return;
      }
      if (!foundOrder) {
        message.error(`Заказ с "${orderName}" не найден`);
        return;
      }
      const foundOrderId = foundOrder.order_id;
      const foundOrderNameNumeric = foundOrder.order_name_numeric;
      const foundOrderDate = foundOrder.order_date;

      // Шаг 2: Получаем количество заказов выше найденного
      // Сортировка уже проверена и сброшена в начале функции (строки 63-78)
      // Считаем заказы "выше" найденного (с учетом сортировки order_date DESC, order_name_numeric DESC):
      // 1. Все заказы с order_date > foundOrderDate
      // 2. ПЛЮС заказы с order_date = foundOrderDate И order_name_numeric > foundOrderNameNumeric
      let greaterCount: number;
      try {
        greaterCount = await countOrdersAfter({ orderDate: foundOrderDate, orderNameNumeric: foundOrderNameNumeric });
      } catch (e) {
        message.error((e as Error).message || 'Ошибка подсчета');
        return;
      }

      // Вычисляем номер страницы (поскольку сортировка DESC, большие ID сверху)
      const targetPage = Math.floor(greaterCount / pageSize) + 1;

      // Переключаем на нужную страницу
      if (targetPage !== current) {
        setCurrent(targetPage);
      }

      // Подсвечиваем найденную строку
      setHighlightedOrderId(foundOrderId);
      message.success(`Заказ №${foundOrder.order_name} найден`);

      // Убираем подсветку через 3 секунды
      setTimeout(() => {
        setHighlightedOrderId(null);
      }, 3000);
    } catch (error) {
      console.error("Ошибка поиска заказа:", error);
      message.error("Ошибка при поиске заказа");
    }
  }, [searchOrderId, pageSize, current, setCurrent, sorters, setSorters, setFilters, useBackendOrdersRead]);

  // useSelect для справочников в фильтрах
  const { selectProps: clientSelectProps } = useSelect({
    resource: "clients",
    optionLabel: "client_name",
    optionValue: "client_id",
    defaultValue: orderFilterFormSync.values.client_id,
    queryOptions: { enabled: isActive && canViewReferences },
  });

  const { selectProps: userSelectProps } = useSelect({
    resource: "users",
    optionLabel: "username",
    optionValue: "user_id",
    defaultValue: orderFilterFormSync.values.created_by,
    queryOptions: {
      enabled: isActive && canViewUsers,
    },
  });

  const { selectProps: orderStatusSelectProps } = useSelect({
    resource: "order_statuses",
    optionLabel: "order_status_name",
    optionValue: useBackendOrdersRead ? "order_status_id" : "order_status_name",
    queryOptions: { enabled: isActive },
  });

  const { selectProps: paymentStatusSelectProps } = useSelect({
    resource: "payment_statuses",
    optionLabel: "payment_status_name",
    optionValue: useBackendOrdersRead ? "payment_status_id" : "payment_status_name",
    queryOptions: { enabled: isActive && canViewFinancials },
  });

  const { selectProps: dowelingSelectProps } = useSelect({
    resource: "doweling_orders",
    optionLabel: "doweling_order_name",
    optionValue: "doweling_order_name",
    queryOptions: { enabled: isActive && canViewDoweling },
  });

  // Все фрезеровки справочника, в том числе снятые с использования: старые заказы на них ссылаются
  const { selectProps: millingTypeSelectProps } = useSelect({
    resource: "milling_types",
    optionLabel: "milling_type_name",
    optionValue: "milling_type_id",
    filters: [{ field: "is_active", operator: "in", value: [true, false] }],
    sorters: [{ field: "milling_type_name", order: "asc" }],
    pagination: { mode: "off" },
    queryOptions: { enabled: isActive && canViewReferences },
  });

  // Без backend материал деталей читается из Hasura только при включённом чтении листовых материалов
  const canFilterByMaterial = useBackendOrdersRead || featureFlags.sheetMaterialsReads;
  // Плёнки и связи материалов Hasura отдаёт не всем ролям (работник, упаковщик): без них список не загрузится
  const canLoadFilms = canViewReferences && hasuraRoleReaches(currentUser?.role, 'references.view', 'films.select');
  const canLoadMaterials = canViewReferences && canFilterByMaterial
    && hasuraRoleReaches(currentUser?.role, 'references.view', 'units.select');
  // Условие из ссылки остаётся видимым (с «—» вместо названия), даже когда справочник пользователю недоступен
  const appliedDetailFilters = orderFilterFormSync.values;
  const { selectProps: materialFilterSelectProps } = useSelect({
    resource: "sheet_material_types",
    optionLabel: "name",
    optionValue: "sheet_material_type_id",
    filters: [{ field: "is_active", operator: "in", value: [true, false] }],
    sorters: [{ field: "name", order: "asc" }],
    pagination: { mode: "off" },
    queryOptions: { enabled: isActive && canViewReferences && canLoadMaterials },
  });

  // Плёнок тысячи — ищет сервер. Дубли (canonical_film_id) не предлагаются: выбранная плёнка отбирает и их детали
  const { selectProps: filmFilterSelectProps } = useSelect({
    resource: "films",
    queryOptions: { enabled: isActive && canViewReferences && canLoadFilms },
    optionLabel: "film_name",
    optionValue: "film_id",
    filters: [
      { field: "is_active", operator: "in", value: [true, false] },
      { field: "canonical_film_id", operator: "null", value: true },
    ],
    sorters: [{ field: "film_name", order: "asc" }],
    pagination: { mode: "server", pageSize: 50 },
    defaultValue: orderFilterFormSync.values.film_ids,
  });

  // Применение фильтров
  const handleFilter = (values: any) => {
    const newFilters: any[] = [];
    const hasValue = (val: any) => val !== undefined && val !== null && val !== "";

    if (hasValue(values.order_name)) {
      newFilters.push({ field: "order_name", operator: "contains", value: values.order_name });
    }

    if (values.order_date_range && Array.isArray(values.order_date_range) && values.order_date_range.length === 2) {
      newFilters.push({ field: "order_date", operator: "gte", value: values.order_date_range[0].format("YYYY-MM-DD") });
      newFilters.push({ field: "order_date", operator: "lte", value: values.order_date_range[1].format("YYYY-MM-DD") });
    }

    if (hasValue(values.client_id)) {
      newFilters.push({ field: "client_id", operator: "eq", value: values.client_id });
    }

    // «Создано» — автор заказа; быстрый фильтр «Мои заказы» — менеджер, он сохраняется отдельно
    if (canViewUsers && hasValue(values.created_by)) {
      newFilters.push({ field: "created_by", operator: "eq", value: values.created_by });
    }
    if (showMyOrders && currentUser?.id) {
      newFilters.push({ field: ORDER_MY_ORDERS_FILTER_FIELD, operator: "eq", value: true });
    }

    if (hasValue(values.order_status_name)) {
      newFilters.push({
        field: useBackendOrdersRead ? "order_status_id" : "order_status_name",
        operator: "eq",
        value: values.order_status_name,
      });
    }

    if (canViewFinancials && hasValue(values.payment_status_name)) {
      newFilters.push({
        field: useBackendOrdersRead ? "payment_status_id" : "payment_status_name",
        operator: "eq",
        value: values.payment_status_name,
      });
    }

    if (canViewFinancials && hasValue(values.final_amount_min)) {
      newFilters.push({ field: "final_amount", operator: "gte", value: values.final_amount_min });
    }

    if (canViewFinancials && hasValue(values.final_amount_max)) {
      newFilters.push({ field: "final_amount", operator: "lte", value: values.final_amount_max });
    }

    if (canViewFinancials && hasValue(values.paid_amount_min)) {
      newFilters.push({ field: "paid_amount", operator: "gte", value: values.paid_amount_min });
    }

    if (canViewFinancials && hasValue(values.paid_amount_max)) {
      newFilters.push({ field: "paid_amount", operator: "lte", value: values.paid_amount_max });
    }

    if (hasValue(values.doweling_order_name)) {
      newFilters.push({ field: "doweling_order_name", operator: "eq", value: values.doweling_order_name });
    }

    for (const { field } of ORDER_DETAIL_FILTERS) {
      if (Array.isArray(values[field]) && values[field].length > 0) {
        newFilters.push({ field, operator: "in", value: values[field] });
      }
    }

    if (useBackendOrdersRead && values.group_mode === "none") {
      newFilters.push({ field: "group_mode", operator: "eq", value: "none" });
    } else if (useBackendOrdersRead && Array.isArray(values.group_ids) && values.group_ids.length > 0) {
      newFilters.push({ field: "group_ids", operator: "in", value: values.group_ids });
      newFilters.push({ field: "group_mode", operator: "eq", value: values.group_mode ?? "any" });
    }

    setFilters(newFilters, "replace");
    setCurrent(1); // Сброс на первую страницу при фильтрации
    setShowResultCount(true);
  };

  // Сброс фильтров
  const handleClearFilters = () => {
    form.resetFields();
    setFilters([], "replace");
    setCurrent(1); // Сброс на первую страницу
    setShowResultCount(false);
    setShowMyOrders(false); // Также сбрасываем быстрый фильтр
    setGroupMode("any");
  };

  // Обработчик переключения фильтра "Мои заказы"
  const handleMyOrdersToggle = useCallback((checked: boolean) => {
    setShowMyOrders(checked);
    if (checked && currentUser?.id) {
      // Добавляем фильтр по текущему пользователю
      const newFilters = [
        ...(filters || []).filter((f: any) => f.field !== ORDER_MY_ORDERS_FILTER_FIELD),
        { field: ORDER_MY_ORDERS_FILTER_FIELD, operator: "eq" as const, value: true },
      ];
      setFilters(newFilters, "replace");
    } else {
      // Убираем фильтр по менеджеру, сохраняя остальные
      const newFilters = (filters || []).filter((f: any) => f.field !== ORDER_MY_ORDERS_FILTER_FIELD);
      setFilters(newFilters, "replace");
    }
    setCurrent(1); // Сброс на первую страницу
  }, [currentUser?.id, filters, setFilters, setCurrent]);

  // «NewLine»: быстрый период = тот же фильтр «Дата заказа» формы; остальные фильтры не меняются
  const applyOrderListPeriod = useCallback((period: OrderListPeriod) => {
    const range = orderListPeriodRange(period);
    const rest = (filters || []).filter((f: any) => f.field !== "order_date");
    setFilters(range ? [
      ...rest,
      { field: "order_date", operator: "gte" as const, value: range[0] },
      { field: "order_date", operator: "lte" as const, value: range[1] },
    ] : rest, "replace");
    form.setFieldsValue({ order_date_range: range ? [dayjs(range[0]), dayjs(range[1])] : undefined });
    setCurrent(1);
  }, [filters, form, setCurrent, setFilters]);

  const handleSnapshotBatchExport = async () => {
    if (!snapshotBatchRange) {
      message.warning("Выберите период создания заказов");
      return;
    }

    const [from, to] = snapshotBatchRange;
    setSnapshotBatchExporting(true);
    try {
      await ordersApi.downloadSnapshotBatch(from.format("YYYY-MM-DD"), to.format("YYYY-MM-DD"));
      message.success("Пакетная выгрузка JSON snapshot создана");
      setSnapshotBatchOpen(false);
    } catch (error) {
      message.error("Не удалось создать пакетную выгрузку");
      console.error("Ошибка пакетной выгрузки snapshot:", error);
    } finally {
      setSnapshotBatchExporting(false);
    }
  };

  const showSnapshotImportBatchReport = (result: ImportOrderSnapshotBatchResponse) => {
    const report = buildSnapshotImportBatchReport(result);
    const openReport = report.failures.length > 0 ? Modal.warning : Modal.info;
    openReport({
      title: report.title,
      width: 780,
      content: (
        <div className="orders-snapshot-import-report">
          {report.failures.length > 0 && (
            <div className="orders-snapshot-import-report__section">
              {report.failures.map((failure) => (
                <div key={failure.fileName} className="orders-snapshot-import-report__failure">
                  <Text strong>{failure.fileName}</Text>
                  <Text type="secondary">
                    {failure.errorCode}: {failure.message}
                  </Text>
                  {failure.detailLines.length > 0 && (
                    <ul className="orders-snapshot-import-report__details">
                      {failure.detailLines.map((line, lineIndex) => (
                        <li key={`${failure.fileName}-${lineIndex}`}>{line}</li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          )}
          {report.successes.length > 0 && (
            <div className="orders-snapshot-import-report__section">
              <Text type="secondary">Импортированы:</Text>
              <ul className="orders-snapshot-import-report__details">
                {report.successes.map((success) => (
                  <li key={success.fileName}>
                    {success.fileName} — заказ {success.orderName}: {success.statusLabel}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {report.skipped.length > 0 && (
            <div className="orders-snapshot-import-report__section">
              <Text type="secondary">Уже есть, не импортированы:</Text>
              <ul className="orders-snapshot-import-report__details">
                {report.skipped.map((skip) => (
                  <li key={skip.fileName}>
                    {skip.fileName} — заказ {skip.orderName}: {skip.statusLabel}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ),
    });
  };

  const clearSnapshotReferenceMapping = () => {
    setSnapshotReferenceMapping(null);
    setSnapshotReferenceMappingValues({});
  };

  const openSnapshotReferenceMapping = (file: File, rows: SnapshotUnmappedReferenceRow[]) => {
    setSnapshotReferenceMapping({ file, rows });
    setSnapshotReferenceMappingValues((currentValues) => {
      const nextValues: Record<string, number | null> = {};
      for (const row of rows) {
        const key = snapshotReferenceMappingKey(row);
        nextValues[key] = currentValues[key] ?? null;
      }
      return nextValues;
    });
  };

  const handleSnapshotImport = async (
    file: File,
    referenceMappings: ImportOrderSnapshotReferenceMapping[] = [],
    options: { fromMapping?: boolean } = {},
  ) => {
    if (!options.fromMapping) {
      clearSnapshotReferenceMapping();
    }
    const setLoading = options.fromMapping
      ? setSnapshotReferenceMappingSubmitting
      : setSnapshotImporting;
    setSnapshotImportFileName(file.name);
    setLoading(true);
    try {
      const isZip = file.name.toLowerCase().endsWith(".zip");
      if (isZip) {
        const result = await ordersApi.importSnapshotBatchFile(file, referenceMappings);
        if (result.failed > 0 || result.skipped > 0) {
          const unmappedReferences = extractUnmappedReferencesFromBatch(result);
          if (unmappedReferences.length > 0) {
            openSnapshotReferenceMapping(file, unmappedReferences);
            message.warning("Требуется ручное сопоставление справочников");
            return;
          }

          clearSnapshotReferenceMapping();
          showSnapshotImportBatchReport(result);
        } else {
          clearSnapshotReferenceMapping();
          message.success(`Импортировано заказов: ${result.imported}`);
        }
      } else {
        const result = await ordersApi.importSnapshotFile(file, referenceMappings);
        clearSnapshotReferenceMapping();
        if (result.status === "noop" || result.status === "skipped") {
          message.info(`Заказ ${result.orderName} уже есть, импорт не выполнялся`);
        } else {
          message.success(`Заказ ${result.orderName} импортирован`);
        }
      }
      setCurrent(1);
      await invalidate({ resource: "orders_view", invalidates: ["list"] });
      await tableQueryResult.refetch();
    } catch (error) {
      const unmappedReferences = extractUnmappedReferencesFromApiError(error, file.name);
      if (unmappedReferences.length > 0) {
        openSnapshotReferenceMapping(file, unmappedReferences);
        message.warning("Требуется ручное сопоставление справочников");
        return;
      }

      if (options.fromMapping) {
        clearSnapshotReferenceMapping();
      }
      message.error("Не удалось импортировать snapshot");
      console.error("Ошибка импорта snapshot:", error);
    } finally {
      setLoading(false);
      setSnapshotImportFileName(null);
    }
  };

  const handleSnapshotReferenceMappingSubmit = async () => {
    if (!snapshotReferenceMapping) return;

    const missingRows = snapshotReferenceMapping.rows.filter(
      (row) => snapshotReferenceMappingValues[snapshotReferenceMappingKey(row)] == null,
    );
    if (missingRows.length > 0) {
      message.warning("Заполните все сопоставления");
      return;
    }

    const referenceMappings: ImportOrderSnapshotReferenceMapping[] = snapshotReferenceMapping.rows.map((row) => ({
      entityType: row.entityType,
      sourceId: row.sourceId,
      targetId: Number(snapshotReferenceMappingValues[snapshotReferenceMappingKey(row)]),
    }));

    await handleSnapshotImport(snapshotReferenceMapping.file, referenceMappings, { fromMapping: true });
  };

  // «NewLine» keeps its own column layout: the one saved in the other variants was made for another
  // set of default columns and would replace the NewLine list right after it is drawn.
  const orderListColumnsKey = isWorkbench ? 'orderList.workbench' : 'orderList';
  const orderListColumnsCacheKey = isWorkbench
    ? `${orderListColumnsKey}:${String((currentUser as { user_id?: unknown; id?: unknown } | null)?.user_id ?? (currentUser as { id?: unknown } | null)?.id ?? 'anonymous')}`
    : undefined;
  const { settings: orderListColumnSettings, loadSettings: loadOrderListColumnSettings, saveSettings: saveOrderListColumnSettings } =
    useOrderDetailColumnPreferences(orderListColumnsKey, orderListDefaultOrder, orderListColumnDefinitions, {
      cacheKey: orderListColumnsCacheKey,
    });
  const snapshotImportBusy = snapshotImporting || snapshotReferenceMappingSubmitting;
  const snapshotImportBusyFileName = snapshotImportFileName ?? snapshotReferenceMapping?.file.name ?? null;
  const hasOrderListData = tableQueryResult.data !== undefined;
  const orderListLoading = deriveOrderProgressiveLoadingState({
    hasPrimaryData: hasOrderListData,
    primaryPending: tableQueryResult.isLoading,
    primaryFetching: tableQueryResult.isFetching,
  });

  // Количество записей
  const totalRecords = tableProps?.pagination && typeof tableProps.pagination === 'object' ? tableProps.pagination.total || 0 : 0;
  const ordersCompactPagination = useMemo<TablePaginationConfig>(() => ({
    ...(tableProps?.pagination && typeof tableProps.pagination === 'object' ? tableProps.pagination : {}),
    position: isTablet && shortTabletLandscape ? ['topRight'] : ['topRight', 'bottomRight'],
    size: 'small',
    simple: false,
    showTotal: () => (
      <Space size={4}>
        {useBackendCut && (
          <Button
            size="small"
            disabled={selectedCutOrderIds.length === 0}
            onClick={() => setAddToCutOpen(true)}
          >
            Добавить в раскрой ({selectedCutOrderIds.length})
          </Button>
        )}
        <OrderDetailColumnSettingsButton
          loadSettings={loadOrderListColumnSettings}
          definitions={orderListColumnDefinitions}
          defaultOrder={orderListDefaultOrder}
          settings={orderListColumnSettings}
          onChange={saveOrderListColumnSettings}
        />
      </Space>
    ),
  }), [isTablet, loadOrderListColumnSettings, orderListColumnDefinitions, orderListColumnSettings, orderListDefaultOrder, saveOrderListColumnSettings, shortTabletLandscape, tableProps?.pagination, useBackendCut, selectedCutOrderIds]);

  const formatDate = (date: string | null) => {
    if (!date) return "—";
    return dayjs(date).format("DD.MM.YYYY");
  };

  const renderStatus = (value?: string | null) => {
    const displayValue = value || "—";
    if (isWorkbench) {
      return (
        <span className="wb-pill" data-tone={orderStatusTone(value)} title={displayValue}>{displayValue}</span>
      );
    }
    return (
      <Tooltip title={displayValue} placement="topLeft">
        <span className="orders-status-value">{displayValue}</span>
      </Tooltip>
    );
  };

  // Получаем ID заказов на текущей странице
  const orderIds = useMemo(
    () =>
      Array.from(
        new Set(
          ((tableProps?.dataSource as any[]) || [])
            .map((i) => i?.order_id)
            .filter((v) => v !== undefined && v !== null),
        ),
      ),
    [tableProps?.dataSource],
  );

  // Загружаем детали для заказов на текущей странице
  const { data: detailsData } = useList({
    resource: "order_details",
    // Money through Hasura `financials` (access groups «финансы»): only where this path shows it.
    meta: { financials: true },
    filters: [
      {
        field: "order_id",
        operator: "in",
        value: orderIds,
      },
      {
        field: "delete_flag",
        operator: "eq",
        value: false,
      },
    ],
    pagination: {
      pageSize: 10000,
    },
    queryOptions: {
      enabled: isActive && orderIds.length > 0 && !useBackendOrdersRead,
    },
  });

  // SP3: server-resolved per-detail material name = COALESCE(sheet name,
  // material name) from order_details_view. Additive parallel fetch (Hasura mode
  // only); a missing/untracked view just yields an empty map and the legacy
  // materials map below remains the fallback, so legacy display is unchanged.
  const { data: detailNamesData } = useList({
    resource: "order_details_view",
    filters: [{ field: "order_id", operator: "in", value: orderIds }],
    pagination: { pageSize: 10000 },
    meta: { fields: ["detail_id", "material_name"] },
    queryOptions: {
      enabled:
        isActive && orderIds.length > 0 && !useBackendOrdersRead && featureFlags.sheetMaterialsReads,
    },
  });

  // Загружаем справочники
  const { data: materialsData } = useList({
    resource: "materials",
    pagination: { pageSize: 10000 },
    queryOptions: { enabled: isActive && canViewReferences, refetchOnWindowFocus: false },
  });

  const { data: millingTypesData } = useList({
    resource: "milling_types",
    pagination: { pageSize: 10000 },
    queryOptions: { enabled: isActive && canViewReferences, refetchOnWindowFocus: false },
  });

  const { data: edgeTypesData } = useList({
    resource: "edge_types",
    pagination: { pageSize: 10000 },
    queryOptions: { enabled: isActive && canViewReferences, refetchOnWindowFocus: false },
  });

  const { data: filmsData } = useList({
    resource: "films",
    pagination: { pageSize: 10000 },
    queryOptions: { enabled: isActive && canViewReferences, refetchOnWindowFocus: false },
  });

  // Загружаем связи с присадками для заказов на текущей странице
  const { data: dowelingLinksData } = useList({
    resource: "order_doweling_links",
    filters: [
      {
        field: "order_id",
        operator: "in",
        value: orderIds,
      },
      {
        field: "delete_flag",
        operator: "eq",
        value: false,
      },
    ],
    pagination: { pageSize: 10000 },
    queryOptions: {
      enabled: isActive && orderIds.length > 0 && !useBackendOrdersRead && canViewDoweling,
    },
  });

  // Загружаем справочник production_statuses для маппинга ID -> code
  const { data: productionStatusesData } = useList({
    resource: "production_statuses",
    pagination: { pageSize: 100 },
    // IMPORTANT: explicit is_active filter disables dataProvider auto-filter, so we can map inactive statuses too
    filters: [{ field: "is_active", operator: "in", value: [true, false] }],
    queryOptions: { enabled: isActive && canViewProductionReferences, refetchOnWindowFocus: false },
  });

  const orderCardCatalogEnabled = isActive && (isMobile || isTablet) && ordersViewMode === 'cards';
  const { data: orderCardOrderStatusesData } = useList({
    resource: "order_statuses",
    pagination: { pageSize: 100 },
    filters: [{ field: "is_active", operator: "in", value: [true, false] }],
    queryOptions: { enabled: orderCardCatalogEnabled, refetchOnWindowFocus: false },
  });
  const { data: orderCardPaymentStatusesData } = useList({
    resource: "payment_statuses",
    pagination: { pageSize: 100 },
    filters: [{ field: "is_active", operator: "in", value: [true, false] }],
    queryOptions: { enabled: orderCardCatalogEnabled && canViewFinancials, refetchOnWindowFocus: false },
  });
  const orderCardStatusColors = useMemo(() => ({
    order: buildOrderCardStatusColorMap(
      (orderCardOrderStatusesData?.data || []) as Record<string, unknown>[],
      'order_status_id',
    ),
    payment: buildOrderCardStatusColorMap(
      (orderCardPaymentStatusesData?.data || []) as Record<string, unknown>[],
      'payment_status_id',
    ),
    production: buildOrderCardStatusColorMap(
      (productionStatusesData?.data || []) as Record<string, unknown>[],
      'production_status_id',
    ),
  }), [orderCardOrderStatusesData, orderCardPaymentStatusesData, productionStatusesData]);

  // Загружаем сотрудников для lookup конструктора
  const { data: employeesData } = useList({
    resource: "employees",
    pagination: { pageSize: 1000 },
    queryOptions: { enabled: isActive && canViewEmployees, refetchOnWindowFocus: false },
  });

  // Map сотрудников для lookup по employee_id
  const employeesMap = useMemo(() => {
    const map: Record<string | number, string> = {};
    (employeesData?.data || []).forEach((e: any) => {
      map[e.employee_id] = e.full_name;
    });
    return map;
  }, [employeesData]);

  // Группируем связи с присадками по order_id
  const dowelingLinksByOrderId = useMemo(() => {
    const map: Record<string | number, any[]> = {};
    (dowelingLinksData?.data || []).forEach((link: any) => {
      if (!map[link.order_id]) {
        map[link.order_id] = [];
      }
      map[link.order_id].push(link);
    });
    return map;
  }, [dowelingLinksData]);

  const statusesForWorkflow: ProductionStatusRef[] = useMemo(() => {
    return (productionStatusesData?.data || []).map((s: any) => ({
      production_status_id: s.production_status_id,
      production_status_code: s.production_status_code,
      production_status_name: s.production_status_name,
      sort_order: s.sort_order,
      color: s.color,
      is_active: !!s.is_active,
    }));
  }, [productionStatusesData]);

  const workflow = getSetting<ProductionWorkflowConfig>(SETTING_KEYS.PRODUCTION_WORKFLOW_DEFAULT);

  const productionWorkflowDisplay = useMemo(() => {
    if (!statusesForWorkflow || statusesForWorkflow.length === 0) return undefined;
    return buildProductionStagesDisplayConfig({
      workflow,
      statuses: statusesForWorkflow,
      workflowKey: SETTING_KEYS.PRODUCTION_WORKFLOW_DEFAULT,
    }).display;
  }, [workflow, statusesForWorkflow]);

  // Функция для получения последней (свежей) присадки для заказа
  const getLatestDoweling = (orderId: number, record?: any) => {
    const links = dowelingLinksByOrderId[orderId] || [];
    if (links.length === 0) {
      const dowelingOrderName = record?.doweling_order_name;
      const dowelingOrderId = record?.doweling_order_id;
      const designEngineerId = record?.design_engineer_id;
      if (!dowelingOrderName && !dowelingOrderId && !designEngineerId) return null;
      return {
        order_doweling_link_id: 0,
        doweling_order_id: dowelingOrderId ?? null,
        doweling_order: {
          doweling_order_id: dowelingOrderId ?? null,
          doweling_order_name: dowelingOrderName ?? null,
          design_engineer_id: designEngineerId ?? null,
        },
      };
    }
    // Сортируем по order_doweling_link_id по убыванию (последняя = самая свежая)
    const sorted = [...links].sort((a, b) => b.order_doweling_link_id - a.order_doweling_link_id);
    return sorted[0];
  };

  // Создаем lookup maps
  const materialsMap = useMemo(() => {
    const map: Record<string | number, string> = {};
    (materialsData?.data || []).forEach((m: any) => {
      map[m.material_id] = m.material_name;
    });
    return map;
  }, [materialsData]);

  // SP3: detail_id -> server-resolved COALESCE(sheet, material) name (order_details_view).
  const resolvedNameByDetailId = useMemo(() => {
    const map = new Map<number, string | null>();
    (detailNamesData?.data || []).forEach((row: any) => {
      if (row?.detail_id != null) map.set(row.detail_id, row.material_name ?? null);
    });
    return map;
  }, [detailNamesData]);

  const millingTypesMap = useMemo(() => {
    const map: Record<string | number, string> = {};
    (millingTypesData?.data || []).forEach((m: any) => {
      map[m.milling_type_id] = m.milling_type_name;
    });
    return map;
  }, [millingTypesData]);

  const edgeTypesMap = useMemo(() => {
    const map: Record<string | number, string> = {};
    (edgeTypesData?.data || []).forEach((e: any) => {
      map[e.edge_type_id] = e.edge_type_name;
    });
    return map;
  }, [edgeTypesData]);

  const filmsMap = useMemo(() => {
    const map: Record<string | number, string> = {};
    (filmsData?.data || []).forEach((f: any) => {
      map[f.film_id] = f.film_name;
    });
    return map;
  }, [filmsData]);

  // Группируем детали по order_id
  const detailsByOrderId = useMemo(() => {
    const map: Record<string | number, any[]> = {};
    (detailsData?.data || []).forEach((detail: any) => {
      if (!map[detail.order_id]) {
        map[detail.order_id] = [];
      }
      map[detail.order_id].push(detail);
    });
    return map;
  }, [detailsData]);

  // Функция: возвращает значение если оно одинаковое для всех деталей, иначе null
  const getCommonValue = (orderId: number, fieldName: string, record?: any) => {
    const details = detailsByOrderId[orderId] || [];
    if (details.length === 0) {
      if (fieldName === "milling_type_id") return record?.milling_type_id ?? null;
      return null;
    }

    const values = details
      .map((d) => d[fieldName])
      .filter((v) => v !== null && v !== undefined);

    if (values.length === 0) return null;

    const uniqueValues = Array.from(new Set(values));
    return uniqueValues.length === 1 ? uniqueValues[0] : null;
  };

  // Функция: возвращает уникальные материалы с цветовой кодировкой
  const getMaterialsList = (orderId: number, record?: any) => {
    const details = detailsByOrderId[orderId] || [];
    let materialNames: string[] = [];

    if (details.length > 0) {
      // SP3: per detail prefer the server-resolved COALESCE name; legacy rows fall
      // back to the materials map (unchanged). Dedupe by resolved display name.
      const names = details
        .map((d) => resolveDetailMaterialName(d, resolvedNameByDetailId, materialsMap))
        .filter((v): v is string => Boolean(v));
      materialNames = Array.from(new Set(names));
    } else if (Array.isArray(record?.material_names)) {
      materialNames = record.material_names;
    } else if (record?.material_name) {
      materialNames = String(record.material_name).split(",");
    }

    materialNames = materialNames
      .map((name) => String(name).trim())
      .filter((name) => name && name.toLowerCase() !== "нд" && !["—", "-", "–"].includes(name));

    if (materialNames.length === 0) return null;

    return (
      <>
        {materialNames.map((name, index) => (
          <span key={index}>
            <span style={{ color: getMaterialTextColor(name), fontWeight: 500 }}>
              {name}
            </span>
            {index < materialNames.length - 1 && ", "}
          </span>
        ))}
      </>
    );
  };

  // Функция: возвращает уникальные пленки всех деталей заказа (аналог getMaterialsList)
  const getFilmsList = (orderId: number, record?: any) => {
    const details = detailsByOrderId[orderId] || [];
    let filmNames: string[] = [];

    if (details.length > 0) {
      const names = details
        .map((d) => (d.film_id != null ? filmsMap[d.film_id] : null))
        .filter((v): v is string => Boolean(v));
      filmNames = Array.from(new Set(names));
    } else if (Array.isArray(record?.film_names)) {
      filmNames = record.film_names;
    } else if (record?.film_name) {
      filmNames = String(record.film_name).split(",");
    }

    filmNames = filmNames
      .map((name) => String(name).trim())
      .filter((name) => name && name.toLowerCase() !== "нд" && !["—", "-", "–"].includes(name));

    if (filmNames.length === 0) return null;

    return (
      <>
        {filmNames.map((name, index) => (
          <span key={index}>
            {name}
            {index < filmNames.length - 1 && ", "}
          </span>
        ))}
      </>
    );
  };

  const orderListColumns: ColumnsType<any> = withOrderListHeaderTitles([
    {
      dataIndex: "order_name",
      key: "order_name",
      title: "Заказ",
      sorter: true,
      fixed: "left",
      width: 80,
      className: "orders-col orders-col--order-name",
      render: (value) => <span style={{ letterSpacing: '0.5px' }}>{value}</span>,
    },
    ...(featureFlags.projects
      ? [{
          dataIndex: "project_code",
          key: "project_code",
          title: "№ проекта",
          sorter: true,
          width: 92,
          className: "orders-col",
          render: (value: string | null) => value || '—',
        }]
      : []),
    {
      dataIndex: "doweling_order_name",
      key: "doweling_order_name",
      title: "Базис-проект",
      // «NewLine»: as wide as «Дата заказа»; the value stays on one line, the tooltip shows it in full
      width: isWorkbench ? 90 : 120,
      className: "orders-col orders-col--basis-project",
      render: (_, record) => {
        const latestLink = getLatestDoweling(record.order_id, record);
        const dowelingName = latestLink?.doweling_order?.doweling_order_name;
        const values = resolveOrderListBasisProjectValues({
          dowelingOrderName: dowelingName,
          basisProjects: record.basis_projects,
          details: detailsByOrderId[record.order_id],
        });
        const displayValue = values.join(", ");

        return displayValue ? (
          <Tooltip title={displayValue} placement="topLeft">
            <span className="orders-basis-project-value">{displayValue}</span>
          </Tooltip>
        ) : "—";
      },
    },
    ...[
      { dataIndex: "bazis_cut_numbers", title: "Базис-раскрой", width: 112 },
      { dataIndex: "cut_numbers", title: "Раскрой", width: 96 },
      { dataIndex: "bath_cut_numbers", title: "Расчет ванны", width: 108 },
    ].map(({ dataIndex, title, width }) => ({
      dataIndex,
      key: dataIndex,
      title,
      width,
      className: "orders-col orders-col--production-numbers",
      render: (value: unknown) => {
        const numbers = normalizeOrderListProductionNumbers(value);
        if (numbers.length === 0) return "—";

        return (
          <span className="orders-production-number-list" title={numbers.join(", ")}>
            {numbers.map((number, index) => (
              <span key={number}>{number}{index < numbers.length - 1 ? "," : ""}</span>
            ))}
          </span>
        );
      },
    })),
    ...(useBackendOrdersRead && featureFlags.useBackendGroups
      ? [{
          dataIndex: "groups",
          key: "groups",
          title: "Группа",
          width: 150,
          className: "orders-col",
          render: (groups: any[]) => {
            const primary = groups?.find((group) => group.isPrimary) ?? groups?.[0];
            return primary ? (
              <span>{primary.code} · {primary.name}</span>
            ) : (
              <span style={{ color: 'var(--app-text-muted)' }}>Группа не указана</span>
            );
          },
        }]
      : []),
    { dataIndex: "order_date", key: "order_date", title: "Дата заказа", sorter: true, width: 90, className: "orders-col orders-col--order-date", render: (value) => formatDate(value) },
    { dataIndex: "client_name", key: "client_name", title: "Клиент", width: isWorkbench ? 170 : 99, className: "orders-col orders-col--client" },
    {
      dataIndex: "milling_type_name",
      key: "milling_type_name",
      title: "Фрез-ка",
      width: 72,
      className: "orders-col",
      render: (_, record) => {
        const millingTypeId = getCommonValue(record.order_id, "milling_type_id", record);
        const value = (millingTypeId ? millingTypesMap[millingTypeId] : null) || record.milling_type_name;
        if (!value) return null;
        return (
          <Tooltip title={value} placement="topLeft">
            <span className="orders-status-value">{value}</span>
          </Tooltip>
        );
      },
    },
    { dataIndex: "material_name", key: "material_name", title: "Материал", width: 95, className: "orders-col orders-col--wrap", render: (_, record) => getMaterialsList(record.order_id, record) },
    { dataIndex: "notes", key: "notes", title: "Примечание", width: 130, className: "orders-col orders-col--wrap" },
    { dataIndex: "planned_completion_date", key: "planned_completion_date", title: "План. дата вып-я", sorter: true, width: 100, className: "orders-col orders-col--planned-date", render: (value, record) => {
      const hint = isWorkbench ? orderDeadlineHint(record) : null;
      if (!hint) return formatDate(value);
      return (
        <span className="wb-deadline" data-tone={hint.tone}>
          <span>{formatDate(value)}</span>
          <small>{hint.text}</small>
        </span>
      );
    } },
    { dataIndex: "order_status_name", key: "order_status_name", title: "Статус заказа", width: isWorkbench ? 146 : 100, className: "orders-col status order-status orders-col--wrap", render: (value) => renderStatus(value) },
    {
      dataIndex: "payment_status_name",
      key: "payment_status_name",
      title: "Статус оплаты",
      width: isWorkbench ? 150 : 100,
      className: "orders-col status payment-status orders-col--wrap",
      render: (value) => {
        const displayValue = value || "—";
        if (isWorkbench) {
          return (
            <span className="wb-pill" data-tone={paymentStatusTone(value)} title={displayValue}>{displayValue}</span>
          );
        }
        let color = undefined;
        if (value === 'Не оплачен') color = '#ff4d4f';
        else if (value === 'Частично оплачен') color = '#d4a574';
        else if (value === 'Оплачен') color = '#52c41a';

        return (
          <Tooltip title={displayValue} placement="topLeft">
            <span className="orders-status-value" style={{ ...(color && { color, fontWeight: 500 }) }}>
              {displayValue}
            </span>
          </Tooltip>
        );
      },
    },
    { dataIndex: "final_amount", key: "final_amount", title: "Сумма, итого", sorter: true, width: 90, className: "orders-col orders-col--amount", render: (value) => formatNumber(value as number, 0) },
    {
      dataIndex: "production_status_name",
      key: "production_status_name",
      title: "Этапы",
      width: 90,
      className: "orders-col status production-status",
      render: (_value, record) => {
        // Letters come from the backend projection; manual ones are shown in another colour.
        return (
          <ProductionStagesDisplay
            passedCodes={resolveOrderStageCodes(record.passed_production_status_codes)}
            manualCodes={resolveOrderStageCodes(record.manual_production_status_codes)}
            displayOrderCodes={productionWorkflowDisplay?.displayOrderCodes}
            codeToLetter={productionWorkflowDisplay?.codeToLetter}
            codeToName={productionWorkflowDisplay?.codeToName}
            fontSize={9}
            showTooltip={true}
            maxWidth={85}
          />
        );
      },
    },
    { dataIndex: "priority", key: "priority", title: <StarFilled />, sorter: true, width: 60, className: "col-priority", onHeaderCell: () => ({ className: "col-priority" }) },
    { dataIndex: "paid_amount", key: "paid_amount", title: "Сумма оплаты", sorter: true, width: 90, className: "orders-col orders-col--amount", render: (value) => formatNumber(value as number, 0) },
    { dataIndex: "total_amount", key: "total_amount", title: "Сумма заказа", sorter: true, width: 90, className: "orders-col orders-col--amount", render: (value) => formatNumber(value as number, 0) },
    { dataIndex: "discount", key: "discount", title: "Скидка", sorter: true, width: 88, className: "orders-col", render: (value) => formatNumber(value as number, 0) },
    { dataIndex: "surcharge", key: "surcharge", title: "Наценка", sorter: true, width: 93, className: "orders-col", render: (value) => formatNumber(value as number, 0) },
    {
      key: "design_engineer",
      title: "Конструктор",
      width: 100,
      className: "orders-col orders-col--wrap",
      render: (_, record) => {
        const latestLink = getLatestDoweling(record.order_id, record);
        const engineerId = latestLink?.doweling_order?.design_engineer_id;
        return engineerId ? employeesMap[engineerId] : null;
      },
    },
    { dataIndex: "payment_date", key: "payment_date", title: "Дата оплаты", sorter: true, width: 104, className: "orders-col orders-col--payment-date", render: (value) => formatDate(value) },
    { dataIndex: "issue_date", key: "issue_date", title: "Дата выдачи заказа", sorter: true, width: 86, className: "orders-col", render: (value) => <span style={{ fontSize: '80%' }}>{formatDate(value)}</span> },
    { dataIndex: "total_area", key: "total_area", title: "Площадь заказа", sorter: true, width: 86, className: "orders-col", render: (value) => <span style={{ fontSize: '80%' }}>{value ?? ''}</span> },
    { dataIndex: "completion_date", key: "completion_date", title: "Дата выполнения", sorter: true, width: 86, className: "orders-col", render: (value) => <span style={{ fontSize: '80%' }}>{formatDate(value)}</span> },
    { dataIndex: "parts_count", key: "parts_count", title: "Кол-во деталей", sorter: true, width: 80, className: "orders-col" },
    { dataIndex: "edge_type_name", key: "edge_type_name", title: "Обкат", width: 90, className: "orders-col orders-col--wrap", render: (_, record) => {
      const edgeTypeId = getCommonValue(record.order_id, "edge_type_id");
      return edgeTypeId ? edgeTypesMap[edgeTypeId] : null;
    } },
    { dataIndex: "film_name", key: "film_name", title: "Пленка", width: 120, className: "orders-col orders-col--wrap", render: (_, record) => getFilmsList(record.order_id, record) },
    { dataIndex: "created_by", key: "created_by", title: "Создано", width: 86, className: "orders-col", render: (_, record) => (
      <span style={{ fontSize: '80%' }}>
        {record?.created_by_label || '—'}
      </span>
    ) },
    {
      key: "actions",
      title: "Действия",
      width: 100,
      fixed: "right",
      render: (_, record) => (
        <Space size={4}>
          <ShowButton resource="orders_view" hideText size="small" icon={<EyeOutlined style={{ fontSize: 12 }} />} recordItemId={record.order_id} meta={{ syncWithLocation: true }} />
          {canUpdateOrders && (
            <EditButton resource="orders_view" hideText size="small" icon={<EditOutlined style={{ fontSize: 12 }} />} recordItemId={record.order_id} meta={{ syncWithLocation: true }} />
          )}
        </Space>
      ),
    },
  ]);

  const visibleOrderListColumns = applyOrderDetailColumnSettings(
    filterOrderFinancialItems(orderListColumns, canViewFinancials),
    orderListColumnSettings,
  );

  // «NewLine»: строки-заголовки групп поверх загруженной страницы (мокап 03)
  const listGroupingActive = isWorkbench && !isMobile && !isTablet && listGrouping !== 'none';
  const groupedListRows = listGroupingActive
    ? flattenOrderGroups(groupOrderRows((tableProps.dataSource ?? []) as any[], listGrouping))
    : null;
  const groupedListColumns = listGroupingActive ? withGroupHeaderColumns(visibleOrderListColumns as any) : null;
  // телефон, режим «Список»: липкая колонка заказа вдвое уже, «Действия» не показываются — заказ открывает
  // двойной тап по строке (липкие колонки слева и справа закрывали почти весь экран)
  const phoneListColumns = isMobile
    ? (visibleOrderListColumns as any[])
      .filter((column) => column.key !== 'actions')
      .map((column) => (column.key === 'order_name' ? { ...column, width: 56 } : column))
    : null;
  // «Список / Карточки»: на телефоне всегда на виду (над свёрнутым «Действия и фильтры»), на планшете — в шапке
  const ordersViewSwitch = (
    <Segmented
      className="orders-tablet-view-switch orders-view-switch"
      aria-label="Вид заказов"
      value={ordersViewMode}
      onChange={(value) => selectOrdersView(value as OrdersViewMode)}
      options={[
        {
          value: 'list',
          label: <Tooltip title="Список"><span aria-label="Список"><TableOutlined />{isMobile ? ' Список' : ''}</span></Tooltip>,
        },
        {
          value: 'cards',
          label: <Tooltip title="Карточки"><span aria-label="Карточки"><AppstoreOutlined />{isMobile ? ' Карточки' : ''}</span></Tooltip>,
        },
        ...(isTablet && canViewStatusBoard
          ? [{
            value: 'board',
            label: <Tooltip title="Доска статусов"><span aria-label="Доска статусов"><ProjectOutlined /></span></Tooltip>,
          }]
          : []),
      ]}
    />
  );
  const lastRowTapRef = React.useRef<{ orderId: unknown; at: number } | null>(null);
  const quickViewEnabled = isWorkbench && !isMobile && !isTablet;
  const importItemLabel = (title: string, hint: string) => (
    <span className="wb-orders-import__item">{title}<span className="wb-orders-import__hint">{hint}</span></span>
  );
  const createOrderWithImport = (kind: PendingOrderImportKind) => {
    requestOrderImport(kind);
    setCreateModalOpen(true);
  };
  const workbenchImportItems: NonNullable<React.ComponentProps<typeof Dropdown>['menu']>['items'] = [
    ...(canCreateOrders ? [
      { type: 'group' as const, key: 'from-file', label: 'Создать заказ из файла', children: [
        { key: 'excel', icon: <FileExcelOutlined style={{ color: '#217346' }} />, label: importItemLabel('Таблица Excel', '.xlsx'), onClick: () => createOrderWithImport('excel') },
        { key: 'pdf', icon: <FilePdfOutlined style={{ color: '#f5222d' }} />, label: importItemLabel('PDF из Базиса', '.pdf'), onClick: () => createOrderWithImport('pdf') },
        { key: 'vlm', icon: <CameraOutlined style={{ color: '#1890ff' }} />, label: importItemLabel('Фото эскиза — распознать', 'ИИ'), onClick: () => createOrderWithImport('vlm') },
      ] },
    ] : []),
    ...(featureFlags.useBackendBazis && can('bazis.manage') ? [
      { key: 'xml', icon: <ApartmentOutlined />, label: importItemLabel('Проект Базис — в Базис-проекты', '.xml'), onClick: () => routerNavigate('/bazis?import=xml') },
    ] : []),
    ...(canViewFinancials ? [
      { type: 'divider' as const, key: 'json-divider' },
      {
        key: 'json',
        label: (
          <Upload
            accept=".erp-order.json,.json,.erp-order-batch.zip,.zip,application/json,application/zip"
            showUploadList={false}
            beforeUpload={(file) => {
              void handleSnapshotImport(file);
              return false;
            }}
          >
            <span><UploadOutlined /> Снимок заказа JSON</span>
          </Upload>
        ),
      },
    ] : []),
  ];

  return (
    <>
      <List
        title="Заказы"
        headerButtons={({ createButtonProps }) => (
          <OrdersMobileHeaderDisclosure
            pinned={isMobile ? ordersViewSwitch : null}
            expanded={mobileHeaderExpanded}
            mobile={isMobile}
            summary={ordersHeaderSummary}
            onToggle={toggleMobileHeader}
          >
            {isTablet && ordersViewSwitch}
            {createButtonProps && canCreateOrders && (
              <CreateButton {...createButtonProps}>Создать</CreateButton>
            )}
            <Space.Compact style={{ marginRight: 8 }}>
              <Input
                placeholder="Поиск: номер, ФК26 или ФК26-1258"
                value={searchOrderId}
                onChange={(e) => setSearchOrderId(e.target.value)}
                onPressEnter={handleSearchOrder}
                style={{ width: 200 }}
                allowClear
              />
              <Button
                type="default"
                icon={<SearchOutlined />}
                onClick={handleSearchOrder}
              >
                Найти
              </Button>
            </Space.Compact>
            {isWorkbench && !isMobile && !isTablet ? (
              <Select
                className="wb-orders-grouping"
                aria-label="Группировка заказов"
                size="middle"
                value={listGrouping}
                onChange={(value) => chooseListGrouping(value as OrderListGrouping)}
                options={ORDER_LIST_GROUPINGS.map((option) => ({ ...option }))}
                style={{ width: 170, marginRight: 8 }}
              />
            ) : null}
            {/* Быстрый фильтр "Мои заказы" */}
            <Checkbox
              checked={showMyOrders}
              onChange={(e) => handleMyOrdersToggle(e.target.checked)}
              style={{ marginRight: 8 }}
            >
              Мои заказы
            </Checkbox>
            <Badge dot={hasActiveOrderFilters} offset={[-2, 2]}>
              <Button
                type={filtersVisible || hasActiveOrderFilters ? "primary" : "default"}
                icon={<FilterOutlined />}
                onClick={() => setFiltersVisible(!filtersVisible)}
              >
                {filtersVisible ? "Скрыть фильтры" : hasActiveOrderFilters ? "Фильтры активны" : "Фильтры"}
              </Button>
            </Badge>
            {hasActiveOrderFilters && (
              <Button icon={<ClearOutlined />} onClick={handleClearFilters}>Сбросить фильтры</Button>
            )}
            {isWorkbench && !isMobile && !isTablet && workbenchImportItems.length > 0 ? (
              // «Импорт» (мокап 03): создать заказ из файла — открывается форма нового заказа с нужным импортом
              <Dropdown trigger={["click"]} menu={{ items: workbenchImportItems }}>
                <Button className="wb-orders-import" icon={<ImportOutlined />}>
                  Импорт <DownOutlined style={{ fontSize: 10 }} />
                </Button>
              </Dropdown>
            ) : null}
            {canCreateOrders && (
              <Button
                type="primary"
                icon={<PlusOutlined />}
                onClick={() => setCreateModalOpen(true)}
              >
                Создать заказ
              </Button>
            )}
            {canViewFinancials && <Dropdown
              trigger={["click"]}
              menu={{
                items: [
                  {
                    key: "export",
                    label: (
                      <span>
                        <DownloadOutlined /> Выгрузка JSON
                      </span>
                    ),
                    onClick: () => setSnapshotBatchOpen(true),
                  },
                  {
                    key: "import",
                    label: (
                      <Upload
                        accept=".erp-order.json,.json,.erp-order-batch.zip,.zip,application/json,application/zip"
                        showUploadList={false}
                        beforeUpload={(file) => {
                          void handleSnapshotImport(file);
                          return false;
                        }}
                      >
                        <span>
                          <UploadOutlined /> Загрузка JSON
                        </span>
                      </Upload>
                    ),
                  },
                ],
              }}
            >
              <Button
                icon={<DatabaseOutlined />}
                title="JSON: выгрузка / загрузка"
                loading={snapshotImporting}
              />
            </Dropdown>}
          </OrdersMobileHeaderDisclosure>
        )}
      >
        <Modal
          title="Пакетная выгрузка JSON snapshot"
          open={snapshotBatchOpen}
          onOk={handleSnapshotBatchExport}
          confirmLoading={snapshotBatchExporting}
          onCancel={() => setSnapshotBatchOpen(false)}
          okText="Выгрузить"
          cancelText="Отмена"
        >
          <Form layout="vertical">
            <Form.Item label="Период создания заказов">
              <RangePicker
                style={{ width: "100%" }}
                format="DD.MM.YYYY"
                value={snapshotBatchRange}
                onChange={(value) => setSnapshotBatchRange(value as [Dayjs, Dayjs] | null)}
              />
            </Form.Item>
          </Form>
        </Modal>
        <OrderSnapshotReferenceMappingModal
          open={Boolean(snapshotReferenceMapping)}
          rows={snapshotReferenceMapping?.rows ?? []}
          values={snapshotReferenceMappingValues}
          confirmLoading={snapshotReferenceMappingSubmitting}
          onChange={(mappingKey, targetId) => {
            setSnapshotReferenceMappingValues((currentValues) => ({
              ...currentValues,
              [mappingKey]: targetId,
            }));
          }}
          onCancel={clearSnapshotReferenceMapping}
          onSubmit={handleSnapshotReferenceMappingSubmit}
        />
        <Modal
          title="Импорт JSON заказа"
          open={snapshotImportBusy}
          footer={null}
          closable={false}
          maskClosable={false}
          keyboard={false}
          destroyOnClose
        >
          <div className="orders-snapshot-import-progress" role="status" aria-live="polite">
            <Spin size="large" />
            <div>
              <Text strong>Импорт выполняется</Text>
              <Text type="secondary">
                Проверяем файл, справочники и связанные записи. Окно результата появится после завершения.
              </Text>
              {snapshotImportBusyFileName && (
                <Text type="secondary" className="orders-snapshot-import-progress__file">
                  {snapshotImportBusyFileName}
                </Text>
              )}
            </div>
          </div>
        </Modal>
        {(!filtersVisible || (isMobile && !mobileHeaderExpanded)) && (
          <Form form={form} className="orders-filter-form-connector" aria-hidden />
        )}
        {isWorkbench && !isMobile && !isTablet ? (() => {
          const activePeriod = orderListPeriodOf((filters || []) as any[]);
          return (
            <div className="wb-orders-periods" role="group" aria-label="Период по дате заказа">
              {ORDER_LIST_PERIODS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className="wb-orders-periods__chip"
                  aria-pressed={activePeriod === option.value}
                  onClick={() => applyOrderListPeriod(option.value)}
                >
                  {option.label}
                </button>
              ))}
              {activePeriod === null ? <span className="wb-orders-periods__chip wb-orders-periods__chip--custom">Свой период</span> : null}
            </div>
          );
        })() : null}
        {filtersVisible && (!isMobile || mobileHeaderExpanded) && (
          <Card className="orders-filter-card" style={{ marginBottom: 16 }}>
            <Form form={form} layout="vertical" onFinish={handleFilter}>
              <Row gutter={16}>
                <Col xs={24} sm={12} md={6} lg={4}>
                  <Form.Item name="order_name" label="Заказ">
                    <Input allowClear placeholder="Номер заказа" />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12} md={8} lg={5}>
                  <Form.Item name="order_date_range" label="Дата заказа">
                    <RangePicker style={{ width: "100%" }} format="DD.MM.YYYY" />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12} md={6} lg={4}>
                  <Form.Item name="client_id" label="Клиент">
                    <NamedFilterSelect {...clientSelectProps} placeholder="Выберите" />
                  </Form.Item>
                </Col>
                {canViewUsers && (
                  <Col xs={24} sm={12} md={6} lg={3}>
                    <Form.Item name="created_by" label="Создано">
                      <NamedFilterSelect {...userSelectProps} placeholder="Пользователь" />
                    </Form.Item>
                  </Col>
                )}
                <Col xs={24} sm={12} md={6} lg={4}>
                  <Form.Item name="order_status_name" label="Статус заказа">
                    {useBackendOrdersRead
                      ? <NamedFilterSelect {...orderStatusSelectProps} placeholder="Статус" />
                      : <Select {...orderStatusSelectProps} allowClear placeholder="Статус" />}
                  </Form.Item>
                </Col>
                {canViewFinancials && (
                  <Col xs={24} sm={12} md={6} lg={4}>
                    <Form.Item name="payment_status_name" label="Статус оплаты">
                      {useBackendOrdersRead
                        ? <NamedFilterSelect {...paymentStatusSelectProps} placeholder="Статус" />
                        : <Select {...paymentStatusSelectProps} allowClear placeholder="Статус" />}
                    </Form.Item>
                  </Col>
                )}
              </Row>
              <Row gutter={16}>
                {canViewFinancials && (
                  <>
                    <Col xs={12} sm={6} md={4} lg={3}>
                      <Form.Item name="final_amount_min" label="Сумма от">
                        <InputNumber<number> style={{ width: "100%" }} placeholder="Мин" min={0} precision={0} formatter={(value) => `${value}`.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} parser={(value) => value?.replace(/\s/g, '') as unknown as number} />
                      </Form.Item>
                    </Col>
                    <Col xs={12} sm={6} md={4} lg={3}>
                      <Form.Item name="final_amount_max" label="Сумма до">
                        <InputNumber<number> style={{ width: "100%" }} placeholder="Макс" min={0} precision={0} formatter={(value) => `${value}`.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} parser={(value) => value?.replace(/\s/g, '') as unknown as number} />
                      </Form.Item>
                    </Col>
                    <Col xs={12} sm={6} md={4} lg={3}>
                      <Form.Item name="paid_amount_min" label="Оплата от">
                        <InputNumber<number> style={{ width: "100%" }} placeholder="Мин" min={0} precision={0} formatter={(value) => `${value}`.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} parser={(value) => value?.replace(/\s/g, '') as unknown as number} />
                      </Form.Item>
                    </Col>
                    <Col xs={12} sm={6} md={4} lg={3}>
                      <Form.Item name="paid_amount_max" label="Оплата до">
                        <InputNumber<number> style={{ width: "100%" }} placeholder="Макс" min={0} precision={0} formatter={(value) => `${value}`.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} parser={(value) => value?.replace(/\s/g, '') as unknown as number} />
                      </Form.Item>
                    </Col>
                  </>
                )}
                <Col xs={24} sm={12} md={6} lg={4}>
                  <Form.Item name="doweling_order_name" label="Базис-проект">
                    <Select
                      {...dowelingSelectProps}
                      allowClear
                      placeholder="Выберите"
                      showSearch
                      filterOption={(input, option) =>
                        (option?.label ?? "").toString().toLowerCase().includes(input.toLowerCase())
                      }
                    />
                  </Form.Item>
                </Col>
                {(canViewReferences || appliedDetailFilters.milling_type_ids.length > 0) && (
                  <Col xs={24} sm={12} md={8} lg={5}>
                    <Form.Item name="milling_type_ids" label="Фрезеровка" rules={detailFilterRules}>
                      <DetailFilterSelect {...millingTypeSelectProps} onSearch={undefined} placeholder="Есть деталь с фрезеровкой" />
                    </Form.Item>
                  </Col>
                )}
                {(canLoadMaterials || appliedDetailFilters.sheet_material_type_ids.length > 0) && (
                  <Col xs={24} sm={12} md={8} lg={5}>
                    <Form.Item name="sheet_material_type_ids" label="Материал" rules={detailFilterRules}>
                      <DetailFilterSelect {...materialFilterSelectProps} onSearch={undefined} placeholder="Есть деталь из материала" />
                    </Form.Item>
                  </Col>
                )}
                {(canLoadFilms || appliedDetailFilters.film_ids.length > 0) && (
                  <Col xs={24} sm={12} md={8} lg={5}>
                    <Form.Item name="film_ids" label="Плёнка" rules={detailFilterRules}>
                      <DetailFilterSelect {...filmFilterSelectProps} placeholder="Есть деталь с плёнкой" />
                    </Form.Item>
                  </Col>
                )}
                {useBackendOrdersRead && featureFlags.useBackendGroups && (
                  <Col xs={24} sm={12} md={8} lg={5}>
                    <Form.Item name="group_ids" label="Группа" rules={[{ type: "array", max: 50, message: "Не больше 50 групп" }]}>
                      <GroupFilter
                        groupMode={groupMode}
                        onGroupModeChange={(mode) => {
                          setGroupMode(mode);
                          form.setFieldValue("group_mode", mode);
                        }}
                      />
                    </Form.Item>
                    <Form.Item name="group_mode" hidden initialValue="any" />
                  </Col>
                )}
                <Col xs={24} sm={24} md={24} lg={8} style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'flex-end' }}>
                  <Form.Item label=" " colon={false}>
                    <Space size="middle">
                      <Button type="primary" htmlType="submit" icon={<FilterOutlined />}>
                        Применить
                      </Button>
                      <Button onClick={handleClearFilters} icon={<ClearOutlined />}>
                        Сбросить
                      </Button>
                      {showResultCount && (
                        <Text strong style={{ color: '#52c41a', fontSize: '14px' }}>
                          <CheckCircleOutlined /> Найдено: {totalRecords}
                        </Text>
                      )}
                    </Space>
                  </Form.Item>
                </Col>
              </Row>
            </Form>
          </Card>
        )}
        <OrderListProgressiveSurface
          state={orderListLoading}
          hasPrimaryData={hasOrderListData}
          queryError={tableQueryResult.isError}
          onRetry={() => { void tableQueryResult.refetch(); }}
        >
          {(isMobile || isTablet) && ordersViewMode === 'cards' ? (
          <div className={isTablet ? 'order-card-list--tablet' : 'order-card-list--mobile'}>
            <OrderCardList
              rows={tableProps.dataSource ?? []}
              productionWorkflowDisplay={productionWorkflowDisplay}
              loading={false}
              pagination={tableProps.pagination ?? false}
              onPaginationChange={(nextPage, nextPageSize) => {
                if (nextPageSize !== pageSize) {
                  setPageSize(nextPageSize);
                  return;
                }
                setCurrent(nextPage);
              }}
              onOpen={(id) => show("orders_view", id, "push")}
              showFinancials={canViewFinancials}
              statusColors={orderCardStatusColors}
            />
          </div>
        ) : (
          <Table
            {...(tableProps as any)}
            {...(groupedListRows ? { dataSource: groupedListRows } : null)}
            loading={false}
            rowKey="order_id"
            sticky
            rowSelection={
              useBackendCut
                ? {
                    selectedRowKeys: selectedCutOrderIds,
                    onChange: (keys: React.Key[]) => setSelectedCutOrderIds(keys.filter((key) => typeof key === 'number' || /^\d+$/.test(String(key))).map(Number)),
                    preserveSelectedRowKeys: true,
                    ...(isMobile ? { columnWidth: 32 } : {}),
                    getCheckboxProps: (record: unknown) => (isOrderGroupRow(record) ? { disabled: true, style: { display: 'none' } } : {}),
                  }
                : undefined
            }
            className="orders-table"
            pagination={ordersCompactPagination}
            scroll={{ x: "max-content", y: 600 }}
            showSorterTooltip={{ mouseEnterDelay: 1 }}
            rowClassName={(record: any) =>
              isOrderGroupRow(record)
                ? "wb-order-group"
                : [
                    record.order_id === highlightedOrderId ? "highlighted-row" : "",
                    quickViewRow && record.order_id === quickViewRow.order_id ? "wb-order-row--previewed" : "",
                  ].filter(Boolean).join(" ")
            }
            onRow={(record: any) => ({
              onClick: (event: React.MouseEvent<HTMLElement>) => {
                if (isOrderGroupRow(record)) return;
                const target = event.target as HTMLElement | null;
                if (target?.closest('button, a, input, label, .ant-checkbox-wrapper, .ant-select, .ant-dropdown-trigger')) return;
                if (isMobile) {
                  // двойной тап: dblclick на телефонах ненадёжен — два тапа по той же строке за 500 мс (как у системного двойного тапа)
                  const now = Date.now();
                  const last = lastRowTapRef.current;
                  if (last && last.orderId === record.order_id && now - last.at < 500) {
                    lastRowTapRef.current = null;
                    show("orders_view", record.order_id, "push");
                    return;
                  }
                  lastRowTapRef.current = { orderId: record.order_id, at: now };
                  return;
                }
                if (!quickViewEnabled) return;
                setQuickViewRow(record);
              },
              onDoubleClick: () => {
                if (isOrderGroupRow(record)) return;
                show("orders_view", record.order_id, "push");
              },
            })}
            columns={(groupedListRows ? groupedListColumns : phoneListColumns ?? visibleOrderListColumns) as any}
          />
          )}
        </OrderListProgressiveSurface>
      </List>

      {quickViewEnabled ? (
        <WorkbenchOrderQuickView
          row={quickViewRow}
          showFinancials={canViewFinancials}
          canEdit={Boolean(canUpdateOrders)}
          onClose={() => setQuickViewRow(null)}
          onOpen={(orderId) => { setQuickViewRow(null); show("orders_view", orderId, "push"); }}
          onEdit={(orderId) => { setQuickViewRow(null); edit("orders_view", orderId, "push"); }}
        />
      ) : null}

      <OrderLifecycleReadSurface active={createModalOpen}>
        <OrderCreateModal
          open={createModalOpen}
          onClose={() => setCreateModalOpen(false)}
        />
      </OrderLifecycleReadSurface>

      {useBackendCut && (
        <OrderLifecycleReadSurface active={addToCutOpen}>
          <AddToCutModal
            open={addToCutOpen}
            orderIds={selectedCutOrderIds}
            onClose={() => setAddToCutOpen(false)}
            onDone={() => setSelectedCutOrderIds([])}
          />
        </OrderLifecycleReadSurface>
      )}

    </>
  );
};
