import { Tooltip } from '../../../ui/tooltipDelay';
import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { Spin, Alert, Badge, Button, Space, message, Input, Card, Form, Row, Col, Select } from 'antd';
import { Segmented } from "../../../ui/Segmented";
import {
  AppstoreOutlined,
  BarsOutlined,
  LeftOutlined,
  RightOutlined,
  CalendarOutlined,
  ZoomInOutlined,
  ZoomOutOutlined,
  UndoOutlined,
  ReloadOutlined,
  SearchOutlined,
  FilterOutlined,
  DownOutlined,
  ClearOutlined,
  TableOutlined,
  ToolOutlined,
} from '@ant-design/icons';
import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { TouchBackend } from 'react-dnd-touch-backend';
import { useInvalidate } from '@refinedev/core';
import DayColumn from './DayColumn';
import CalendarOrderDragLayer from './CalendarOrderDragLayer';
import OrderContextMenu from './OrderContextMenu';
import DayContextMenu from './DayContextMenu';
import { useCalendarDays } from '../hooks/useCalendarDays';
import { useCalendarData } from '../hooks/useCalendarData';
import { CalendarPrintButton } from '../print/CalendarPrint';
import { useOrderMove } from '../hooks/useOrderMove';
import { useOrderStatuses } from '../hooks/useOrderStatuses';
import { useOrderStatusUpdate } from '../hooks/useOrderStatusUpdate';
import { useProductionStatusEvent } from '../../../hooks/useProductionStatusEvent';
import { featureFlags } from '../../../config/featureFlags';
import {
  formatProductionActionPermissionDeniedMessage,
  isProductionActionPermissionDenied,
} from '../../../api/productionActionsApi';
import { authSession } from '../../../api/authSession';
import { DragItem, CalendarOrder, ViewMode, CalendarFilters, CalendarFilterOption } from '../types/calendar';
import { requestReworkStart } from '../../orders/components/rework/reworkStartRequests';
import { useReworkOrderStatusIds } from '../../orders/components/rework/useReworkOrderStatusIds';
import {
  applyKnownCalendarOrderVersion,
  reserveCalendarOrderVersion,
  setCalendarOrderVersion,
} from '../hooks/orderVersionCache';
import {
  calculateColumnsPerRow,
  groupDaysIntoRows,
  isMobileDevice,
  isNarrowDevice,
  LAYOUT_CONFIG,
} from '../utils/calendarLayout';
import { formatDateKey, formatDateForApi } from '../utils/dateUtils';
import { broadcastsApi } from '../../../api/broadcastsApi';
import { runCalendarSend } from '../../configuration/components/broadcasts/calendarSendModel';
import { announceWhatsAppSendQueued, currentOwner } from '../../../components/whatsapp/myWhatsAppSendsModel';
import { useCalendarSendSupport } from '../../configuration/components/broadcasts/calendarSendSupport';
import { useCalendarSendTooltip } from '../../configuration/components/broadcasts/calendarSendTarget';
import { useResponsive } from '../hooks/useResponsive';
import { useOptionalUiVariant } from '../../../ui-variant/UiVariantProvider';
import { buildWorkbenchWeeks, readCalendarScale, workbenchLayout, workbenchPeriodSummary, workbenchPhoneLayout, writeCalendarScale } from '../utils/workbenchCalendar';
import { buildMaterialChipColors, WorkbenchMaterialColorsContext } from '../utils/workbenchMaterialColors';
import { useOperationalUi } from '../../../ui-operational/OperationalPrimitives';
import {
  isWorkspaceOperationOwnershipLost,
  runPageOwnedWorkspaceOperation,
} from '../../../workspace/workspaceOperationPins';
import {
  filterOrderStatusesForPacker,
  isPackerUser,
} from '../../../utils/packerStatusAccess';
import { useOrderFinancialVisibility } from '../../../hooks/useOrderFinancialVisibility';
import { CALENDAR_MILLING_KINDS, calendarStageOptions, cleanCalendarFilters } from '../utils/calendarFilters';
import { can } from '../../../utils/permissions';
import { isTabletTier, useDeviceTier } from '../../../hooks/useDeviceTier';

interface CalendarBoardProps {
  filters: CalendarFilters;
  filtersOpen?: boolean;
  activeFilterCount?: number;
  onFiltersToggle?: () => void;
  onFiltersChange: (filters: CalendarFilters) => void;
}

interface MobileCalendarDisclosureProps {
  children: React.ReactNode;
  mobile: boolean;
  expanded: boolean;
  activeFilterCount: number;
  onToggle: () => void;
}

const MILLING_KIND_OPTIONS = CALENDAR_MILLING_KINDS.map((kind) => ({ label: kind, value: kind }));

export type CalendarContextSubmenuDirection = 'right' | 'left';

const CONTEXT_MENU_VIEWPORT_PADDING = 8;
const DESKTOP_CONTEXT_MENU_WIDTH = 240;
const DESKTOP_CONTEXT_SUBMENU_WIDTH = 240;
const COMPACT_CONTEXT_MENU_MIN_WIDTH = 144;
const COMPACT_CONTEXT_MENU_MAX_WIDTH = 190;
const CONTEXT_MENU_HEIGHT = 260;

function calculateCalendarContextMenuWidth(viewportWidth: number, compact: boolean): number {
  if (!compact) {
    return DESKTOP_CONTEXT_MENU_WIDTH;
  }

  return Math.min(
    COMPACT_CONTEXT_MENU_MAX_WIDTH,
    Math.max(
      COMPACT_CONTEXT_MENU_MIN_WIDTH,
      Math.floor((viewportWidth - CONTEXT_MENU_VIEWPORT_PADDING * 2) / 2),
    ),
  );
}

export function resolveCalendarContextMenuPosition(
  clientX: number,
  clientY: number,
  viewportWidth: number,
  viewportHeight: number,
  compact: boolean,
): { x: number; y: number; submenuDirection: CalendarContextSubmenuDirection } {
  const menuWidth = calculateCalendarContextMenuWidth(viewportWidth, compact);
  const submenuWidth = compact ? menuWidth : DESKTOP_CONTEXT_SUBMENU_WIDTH;
  const opensRight = clientX + menuWidth + submenuWidth + CONTEXT_MENU_VIEWPORT_PADDING <= viewportWidth;
  const submenuDirection: CalendarContextSubmenuDirection = opensRight ? 'right' : 'left';
  const maxX = Math.max(
    CONTEXT_MENU_VIEWPORT_PADDING,
    viewportWidth - menuWidth - CONTEXT_MENU_VIEWPORT_PADDING,
  );
  const minX = submenuDirection === 'left' && !compact
    ? Math.min(maxX, CONTEXT_MENU_VIEWPORT_PADDING + submenuWidth)
    : CONTEXT_MENU_VIEWPORT_PADDING;
  const safeX = compact
    ? (submenuDirection === 'right' ? CONTEXT_MENU_VIEWPORT_PADDING : maxX)
    : Math.max(minX, Math.min(clientX, maxX));
  const safeY = Math.max(
    CONTEXT_MENU_VIEWPORT_PADDING,
    Math.min(clientY, viewportHeight - CONTEXT_MENU_HEIGHT - CONTEXT_MENU_VIEWPORT_PADDING),
  );

  return { x: safeX, y: safeY, submenuDirection };
}

const MobileCalendarDisclosure: React.FC<MobileCalendarDisclosureProps> = ({
  children,
  mobile,
  expanded,
  activeFilterCount,
  onToggle,
}) => {
  if (!mobile) return <>{children}</>;

  return (
    <section
      className={[
        'calendar-mobile-disclosure',
        expanded ? 'calendar-mobile-disclosure--expanded' : '',
      ].filter(Boolean).join(' ')}
    >
      <button
        type="button"
        className="calendar-mobile-disclosure__toggle"
        aria-expanded={expanded}
        aria-controls="calendar-mobile-controls"
        onClick={onToggle}
      >
        <span className="calendar-mobile-disclosure__label">
          <FilterOutlined aria-hidden="true" />
          Настройки календаря
        </span>
        <span className="calendar-mobile-disclosure__summary">
          {activeFilterCount > 0 ? `Фильтров: ${activeFilterCount}` : 'Навигация и фильтры'}
        </span>
        <DownOutlined className="calendar-mobile-disclosure__chevron" aria-hidden="true" />
      </button>
      <div id="calendar-mobile-controls" className="calendar-mobile-disclosure__content">
        <div className="calendar-mobile-disclosure__content-inner">
          {children}
        </div>
      </div>
    </section>
  );
};

const selectFilterOption = (input: string, option?: { label?: React.ReactNode }) =>
  (option?.label ?? '').toString().toLowerCase().includes(input.toLowerCase());

const statusOptions = (statuses: Array<{ id: number; name: string }>): CalendarFilterOption[] =>
  statuses.map((status) => ({ label: status.name, value: status.name }));

/**
 * Основной компонент доски календаря
 */
const CalendarBoard: React.FC<CalendarBoardProps> = ({
  filters,
  filtersOpen = false,
  activeFilterCount = 0,
  onFiltersToggle,
  onFiltersChange,
}) => {
  const isOperational = useOperationalUi();
  // «NewLine»: weeks Monday–Sunday in rows of seven days; the same orders, menus and drag and drop.
  const uiVariant = useOptionalUiVariant()?.variant;
  const isWorkbench = !isOperational && uiVariant === 'workbench';
  const containerRef = useRef<HTMLDivElement>(null);
  const [filterForm] = Form.useForm();
  const [containerWidth, setContainerWidth] = useState(1200);
  // Responsive: classify container width for mobile vs desktop nav/layout
  const responsive = useResponsive(containerRef);
  const isMobile = responsive.isMobile;
  const isNarrow = responsive.isNarrow;
  const deviceTier = useDeviceTier();
  const isTabletLayout = isTabletTier(deviceTier);
  const compactContextMenu = isMobile || isTabletLayout;

  // AD-2: pick DnD backend based on pointer precision.
  // TouchBackend only on touch-primary devices; touch-capable desktops
  // (Surface, iPad + Magic Keyboard) keep HTML5Backend with no 150 ms
  // long-press delay.
  //
  // IMPORTANT: react-dnd v16 DndProvider expects `backend` to be either
  // a class (like HTML5Backend) OR a factory function (like TouchBackend)
  // — react-dnd calls it as `backend(manager, context)`. You must NOT
  // invoke TouchBackend yourself with options; options are passed via
  // DndProvider's `options` prop, NOT by calling the factory.
  // (Calling `TouchBackend({...})` returns `new TouchBackendImpl(undefined, {}, {...})`
  // which crashes on first `manager` access.)
  //
  // AD-mobile: on touch-primary devices, configure TouchBackend so that
  //   • horizontal-ish drags still move orders between days
  //   • vertical page scrolls are NOT hijacked as drags
  //   • double-tap (handled separately in OrderCard/OrderCardCompact
  //     via onTouchEnd) opens the context menu
  // See the DndProvider `options` block below for the actual values.
  const useTouch = useMemo(() => {
    if (typeof window === 'undefined') return false;
    const hasTouch =
      'ontouchstart' in window || (navigator.maxTouchPoints ?? 0) > 0;
    const touchPrimary =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches;
    return hasTouch && touchPrimary;
  }, []);
  const dndBackend = useTouch ? TouchBackend : HTML5Backend;
  // AD-1: set-once default — first-render width decides BRIEF vs STANDARD.
  // User choice is never overwritten on subsequent re-renders.
  // NewLine на телефоне — стандартные карточки (две колонки в ширину экрана); прежние варианты — краткие
  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    responsive.isMobile && !isWorkbench ? ViewMode.BRIEF : ViewMode.STANDARD,
  );
  const [mobileControlsExpanded, setMobileControlsExpanded] = useState(false);
  const [periodDays, setPeriodDays] = useState<7 | 14 | 30>(isWorkbench ? 14 : 7);
  // «Только производство» по умолчанию выключен: календарь открывается со всеми заказами (решение пользователя 04.11)
  const [productionOnly, setProductionOnly] = useState(false);
  // Масштабирование карточек: 1.0 = дефолт (100%), диапазон от 0.7 (70%) до 1.5 (150%)
  // the last zoom the user chose is kept per user and restored when the calendar opens
  const scaleUserKey = String(authSession.getUser()?.id ?? 'anonymous');
  const [cardScale, setCardScale] = useState<number>(() => readCalendarScale(scaleUserKey, 1.0, 0.7, 1.5));
  useEffect(() => {
    writeCalendarScale(scaleUserKey, cardScale);
  }, [cardScale, scaleUserKey]);
  const pendingOrderActionsRef = useRef<Map<number, Promise<void>>>(new Map());
  const DEFAULT_SCALE = 1.0;
  const MIN_SCALE = 0.7;
  const MAX_SCALE = 1.5;
  const SCALE_STEP = 0.1;

  // Генерация дней календаря
  // AD-6: stepDays=1 на mobile (по 1 дню), stepDays=7 на desktop (по неделе)
  const isWorkbenchGrid = isWorkbench && !isMobile;
  const { days, startDate, endDate, goToToday, goForward, goBackward } =
    useCalendarDays({
      stepDays: isMobile ? 1 : isOperational || isWorkbenchGrid ? periodDays : 7,
      daysAfter: isOperational ? 24 : isWorkbenchGrid ? 42 : 10,
      daysBefore: isWorkbenchGrid ? 7 : 5,
    });
  const workbenchWeeks = useMemo(
    () => (isWorkbenchGrid ? buildWorkbenchWeeks(days[7] ?? days[0], periodDays) : []),
    [days, isWorkbenchGrid, periodDays],
  );
  const displayedDays = useMemo(
    () => isWorkbenchGrid
      ? workbenchWeeks.flatMap((week) => week.days)
      : isOperational ? days.slice(0, periodDays) : days,
    [days, isOperational, isWorkbenchGrid, periodDays, workbenchWeeks],
  );
  const periodLabel = useMemo(() => {
    const first = displayedDays[0];
    const last = displayedDays.at(-1);
    if (!first || !last) return '';
    const dayMonth = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });
    return `${dayMonth.format(first)} – ${dayMonth.format(last)} ${last.getFullYear()}`;
  }, [displayedDays]);

  // Загрузка данных заказов
  const {
    ordersByDate,
    ordersUpdatedAt,
    isLoading,
    error,
    refetch,
    productionWorkflowDisplay,
    materialOptions,
    millingTypeOptions,
  } = useCalendarData(
    startDate,
    endDate,
    filters,
  );

  // «NewLine»: one chip colour per material — from the whole materials list plus whatever the orders carry
  const workbenchMaterialColors = useMemo(() => {
    const names = new Set<string>(materialOptions.map((option) => String(option.value ?? option.label ?? '')));
    for (const dayOrders of Object.values(ordersByDate)) {
      for (const order of dayOrders) {
        for (const detail of order.order_details ?? []) {
          const name = detail.material?.material_name;
          if (name) names.add(name);
        }
      }
    }
    return buildMaterialChipColors(names);
  }, [materialOptions, ordersByDate]);

  // Hook для перемещения заказов
  const { moveOrder, isMoving } = useOrderMove();
  
  // Hooks для статусов и их обновления
  const currentUser = authSession.getUser();
  const packerMode = isPackerUser(currentUser);
  const canFilterByMillingKind = !packerMode && (!featureFlags.useBackendPermissions || can('references.view', currentUser));
  const { canViewFinancials } = useOrderFinancialVisibility(currentUser);
  const { support: calendarSendSupport, minIntervalMinutes: calendarSendInterval } = useCalendarSendSupport();
  const dayMenuAvailable = !packerMode && calendarSendSupport === 'supported';
  const { title: calendarSendTitle, refresh: refreshCalendarSendTitle } = useCalendarSendTooltip(dayMenuAvailable);
  const { orderStatuses, paymentStatuses, productionStatuses, isLoading: isLoadingStatuses } = useOrderStatuses({
    loadPaymentAndProduction: !packerMode,
    loadPayment: canViewFinancials,
  });
  const menuOrderStatuses = filterOrderStatusesForPacker(orderStatuses, currentUser);
  const orderStatusOptions = useMemo(() => statusOptions(orderStatuses), [orderStatuses]);
  const paymentStatusOptions = useMemo(() => statusOptions(paymentStatuses), [paymentStatuses]);
  const { updateStatus, isUpdating } = useOrderStatusUpdate();
  const invalidate = useInvalidate();

  const {
    orderQuery,
    clientQuery,
    materialName,
    millingTypeName,
    paymentStatusName,
    orderStatusNames,
    millingKinds,
    productionStageCodes,
  } = filters;
  const stageOptions = useMemo(() => calendarStageOptions(productionWorkflowDisplay), [productionWorkflowDisplay]);

  useEffect(() => {
    if (!filtersOpen) return;
    filterForm.setFieldsValue({
      orderQuery,
      clientQuery,
      materialName,
      millingTypeName,
      paymentStatusName,
      orderStatusNames,
      millingKinds,
      productionStageCodes,
    });
  }, [
    clientQuery,
    filterForm,
    filtersOpen,
    materialName,
    millingKinds,
    millingTypeName,
    orderQuery,
    orderStatusNames,
    paymentStatusName,
    productionStageCodes,
  ]);

  const updateFilters = useCallback((patch: Pick<CalendarFilters, 'quickSearch'>) => {
    // The lists keep their references: a new array would reset the not yet applied fields of the open panel
    onFiltersChange({
      ...cleanCalendarFilters({ ...filters, ...patch }),
      ...(filters.orderStatusNames && { orderStatusNames: filters.orderStatusNames }),
      ...(filters.millingKinds && { millingKinds: filters.millingKinds }),
      ...(filters.productionStageCodes && { productionStageCodes: filters.productionStageCodes }),
    });
  }, [filters, onFiltersChange]);

  const handleQuickSearchChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    updateFilters({ quickSearch: event.target.value });
  }, [updateFilters]);

  const handleFilterSubmit = useCallback((values: CalendarFilters) => {
    onFiltersChange(cleanCalendarFilters({
      quickSearch: filters.quickSearch,
      orderQuery: values.orderQuery,
      clientQuery: values.clientQuery,
      materialName: values.materialName,
      millingTypeName: values.millingTypeName,
      paymentStatusName: values.paymentStatusName,
      orderStatusNames: values.orderStatusNames,
      millingKinds: values.millingKinds,
      productionStageCodes: values.productionStageCodes,
    }));
  }, [filters.quickSearch, onFiltersChange]);

  const handleClearFilters = useCallback(() => {
    filterForm.resetFields();
    onFiltersChange({});
  }, [filterForm, onFiltersChange]);

  // State для контекстного меню
  const [contextMenu, setContextMenu] = useState<{
    visible: boolean;
    x: number;
    y: number;
    compact: boolean;
    submenuDirection: CalendarContextSubmenuDirection;
    order: CalendarOrder | null;
  }>({
    visible: false,
    x: 0,
    y: 0,
    compact: false,
    submenuDirection: 'right',
    order: null,
  });

  // Day header menu («Отправить в чат»): its own state, never mixed with the order menu.
  const [dayMenu, setDayMenu] = useState<{
    visible: boolean;
    x: number;
    y: number;
    compact: boolean;
    date: string;
  }>({ visible: false, x: 0, y: 0, compact: false, date: '' });

  // Hook для событий производственных статусов выбранного заказа
  // The menu checks exactly the letters shown on the card (backend projection).
  const productionStatusIdToCode = useMemo(() => {
    const map = new Map<number, string>();
    productionStatuses.forEach((status) => { if (status.code) map.set(status.id, status.code); });
    return map;
  }, [productionStatuses]);
  // The menu reads the order as the calendar loaded it last (not the copy taken when the menu opened).
  const menuOrder = useMemo(() => {
    const id = contextMenu.order?.order_id;
    if (id == null) return undefined;
    for (const dayOrders of Object.values(ordersByDate)) {
      const found = dayOrders.find((order) => order.order_id === id);
      if (found) return found;
    }
    return contextMenu.order;
  }, [contextMenu.order, ordersByDate]);
  const { events: productionEvents, toggleOrderEvent } = useProductionStatusEvent({
    orderId: menuOrder?.order_id,
    enabled: !packerMode && contextMenu.visible && !!menuOrder?.order_id,
    // The real letters (a finished order shows only its last one on the card, the menu checks every passed stage).
    projectedCodes: menuOrder
      ? (menuOrder.stage_production_status_codes ?? menuOrder.passedProductionCodes ?? [])
      : undefined,
    statusIdToCode: productionStatusIdToCode,
    // «Переделка»: the order's current round; a re-read with unchanged codes still settles the optimistic state.
    productionRound: (menuOrder as { production_round?: number | null } | undefined)?.production_round ?? null,
    projectionLoadedAt: ordersUpdatedAt,
    onCommandAnswered: () => { void refetch(); },
  });

  const queueOrderAction = useCallback((orderId: number, action: () => Promise<void>) => {
    const previous = pendingOrderActionsRef.current.get(orderId) ?? Promise.resolve();
    const current = previous.then(action);
    pendingOrderActionsRef.current.set(orderId, current);

    const cleanup = () => {
      if (pendingOrderActionsRef.current.get(orderId) === current) {
        pendingOrderActionsRef.current.delete(orderId);
      }
    };
    void current.then(cleanup, cleanup);

    return current;
  }, []);

  const applyKnownOrderVersion = useCallback((order: CalendarOrder) => {
    applyKnownCalendarOrderVersion(order);
  }, []);

  const reserveOrderVersion = useCallback((order: CalendarOrder, version = order.version) => {
    reserveCalendarOrderVersion(order.order_id, version);
  }, []);

  const setOrderVersion = useCallback((order: CalendarOrder, version = order.version) => {
    setCalendarOrderVersion(order.order_id, version);
  }, []);

  // Set активных production status IDs для контекстного меню
  const activeProductionStatusIds = useMemo(() => {
    return new Set(
      productionEvents
        .filter((event) => event.order_id === contextMenu.order?.order_id)
        .map((e) => e.production_status_id),
    );
  }, [contextMenu.order?.order_id, productionEvents]);

  // Обработчик drop события
  const handleDrop = async (item: DragItem, targetDate: Date, targetDateKey: string) => {
    const { order, sourceDate } = item;

    void queueOrderAction(order.order_id, async () => {
      applyKnownOrderVersion(order);
      const version = await moveOrder(order, targetDate, sourceDate, targetDateKey);
      if (version !== null) {
        setOrderVersion(order, version);
      }
    }).catch((error) => {
      console.error('[CalendarBoard] Error moving order:', error);
    });
  };

  // AD-2: "Move to date" action triggered from OrderContextMenu.
  // Computes source date from order.planned_completion_date and
  // reuses the same useOrderMove backend path (audit + idempotency
  // already wired in moveOrder).
  const handleMoveToDate = useCallback(
    async (order: CalendarOrder, newDate: Date) => {
      const sourceDate = formatDateKey(order.planned_completion_date || new Date());
      const targetDateKey = formatDateKey(newDate);
      await queueOrderAction(order.order_id, async () => {
        applyKnownOrderVersion(order);
        const version = await moveOrder(order, newDate, sourceDate, targetDateKey);
        if (version !== null) {
          setOrderVersion(order, version);
        }
      });
    },
    [moveOrder, queueOrderAction, applyKnownOrderVersion, setOrderVersion],
  );
  
  // Обработчик открытия контекстного меню
  const handleContextMenu = (e: React.MouseEvent, order: CalendarOrder) => {
    e.preventDefault();
    const menuPosition = resolveCalendarContextMenuPosition(
      e.clientX,
      e.clientY,
      window.innerWidth,
      window.innerHeight,
      compactContextMenu,
    );

    setContextMenu({
      visible: true,
      x: menuPosition.x,
      y: menuPosition.y,
      compact: compactContextMenu,
      submenuDirection: menuPosition.submenuDirection,
      order,
    });
  };
  
  const handleDayContextMenu = (e: React.MouseEvent, date: Date) => {
    if (!dayMenuAvailable) return;
    e.preventDefault();
    refreshCalendarSendTitle();
    const menuPosition = resolveCalendarContextMenuPosition(
      e.clientX,
      e.clientY,
      window.innerWidth,
      window.innerHeight,
      compactContextMenu,
    );
    setContextMenu((prev) => (prev.visible ? { ...prev, visible: false, x: 0, y: 0 } : prev));
    setDayMenu({
      visible: true,
      x: menuPosition.x,
      y: menuPosition.y,
      compact: compactContextMenu,
      date: formatDateForApi(date),
    });
  };

  const handleCloseDayMenu = useCallback(() => {
    setDayMenu((prev) => (prev.visible ? { ...prev, visible: false } : prev));
  }, []);

  const [sendingDays, setSendingDays] = useState<ReadonlySet<string>>(() => new Set());
  const sendingDaysRef = useRef(new Set<string>());

  const handleSendDayToChat = useCallback(async (date: string) => {
    if (sendingDaysRef.current.has(date)) return;
    sendingDaysRef.current.add(date);
    // Who sends: captured before the command, so a re-login while it runs cannot take over its result.
    const owner = currentOwner();
    setSendingDays(new Set(sendingDaysRef.current));
    try {
      const toast = await runCalendarSend({
        date,
        actorId: String(authSession.getUser()?.id ?? ''),
        send: broadcastsApi.calendarSend,
        minIntervalMinutes: calendarSendInterval,
        // Queued: the bell follows this run and shows a balloon when it ends.
        onQueued: (runId) => { void announceWhatsAppSendQueued(runId, { kind: 'calendar_send' }, owner); },
      });
      if (toast) message[toast.type](toast.text);
    } finally {
      sendingDaysRef.current.delete(date);
      setSendingDays(new Set(sendingDaysRef.current));
    }
  }, [calendarSendInterval]);

  // «Переделка» ставится командой переделки (она двигает и этапы деталей): выбор открывает её форму.
  const reworkStatuses = useReworkOrderStatusIds();

  // Обработчик изменения статуса через контекстное меню (для order_status и payment_status)
  const handleStatusChange = async (fieldName: string, statusId: number, statusName: string) => {
    if (!contextMenu.order) return;

    const order = contextMenu.order;
    if (fieldName === 'order_status' && !reworkStatuses.ready) {
      reworkStatuses.explainNotReady();
      return;
    }
    if (fieldName === 'order_status' && reworkStatuses.ids.has(Number(statusId))) {
      const opened = requestReworkStart({
        orderId: Number(order.order_id),
        onDone: () => {
          void invalidate({ resource: 'orders_view', invalidates: ['list'] });
          refetch();
        },
      });
      if (!opened) message.warning('Статус «Переделка» ставится командой переделки в карточке заказа (меню «⋯»)');
      return;
    }
    await queueOrderAction(order.order_id, async () => {
      applyKnownOrderVersion(order);
      const version = await updateStatus(order, fieldName, statusId, statusName);
      if (version !== null) {
        setOrderVersion(order, version);
      }
    });
  };

  // Обработчик toggle статуса производства (установить/снять)
  const handleProductionStatusToggle = async (statusId: number, statusName: string) => {
    if (!contextMenu.order) return;

    try {
      const order = contextMenu.order;
      const wasAdded = await runPageOwnedWorkspaceOperation(
        '/calendar',
        'order-production-action',
        async (owner) => {
          let result: boolean | null = null;
          await queueOrderAction(order.order_id, async () => {
            applyKnownOrderVersion(order);
            result = await toggleOrderEvent(order.order_id, statusId, {
              version: order.version,
              onResponse: (response) => {
                order.version = response.order.version;
                setOrderVersion(order, response.order.version);
              },
            });
            owner.assertOwnerCurrent();
            reserveOrderVersion(order);
          });

          if (result === null) return null;

          // Invalidate and refetch to refresh calendar cards
          await Promise.all([
            invalidate({
              resource: 'orders_view',
              invalidates: ['list'],
            }),
          ]);
          owner.assertOwnerCurrent();

          // Refetch calendar data to update cards
          refetch();
          return result;
        },
      );

      if (wasAdded === null) return;

      message.success(wasAdded ? `Этап установлен: ${statusName}` : `Этап снят: ${statusName}`);
    } catch (error) {
      if (isWorkspaceOperationOwnershipLost(error)) return;
      console.error('[CalendarBoard] Error toggling production status:', error);
      const errorMessage = isProductionActionPermissionDenied(error)
        ? formatProductionActionPermissionDeniedMessage('production_stage')
        : 'Не удалось изменить этап производства';
      message.error(`Ошибка изменения этапа: ${errorMessage}`);
    }
  };

  // Обработчик закрытия контекстного меню.
  // ВАЖНО: сохраняем `order` (не обнуляем), иначе <OrderContextMenu>
  // размонтируется и локальный state Modal "Перенести на дату"
  // теряется до того, как успевает закоммититься. Видимостью меню
  // управляет флаг `visible`, а не наличие order.
  const handleCloseContextMenu = () => {
    setContextMenu((prev) => ({
      ...prev,
      visible: false,
      x: 0,
      y: 0,
      order: prev.order,
    }));
  };

  // Обработчик чекбокса "Выдан"
  const handleCheckboxChange = async (order: CalendarOrder, isChecked: boolean) => {
    if (isChecked) {
      // Находим статус "Выдан"
      const issuedStatus = orderStatuses.find(
        (s: any) => s.name?.toLowerCase() === 'выдан'
      );

      if (!issuedStatus) {
        console.error('Статус "Выдан" не найден в списке:', orderStatuses);
        return;
      }

      await queueOrderAction(order.order_id, async () => {
        applyKnownOrderVersion(order);
        const version = await updateStatus(order, 'order_status', issuedStatus.id, 'Выдан');
        if (version !== null) {
          setOrderVersion(order, version);
        }
      });
    } else {
      // При снятии галочки — устанавливаем статус "Готов к выдаче"
      const readyStatus = orderStatuses.find(
        (s: any) => s.name?.toLowerCase() === 'готов к выдаче'
      );

      if (!readyStatus) {
        console.error('Статус "Готов к выдаче" не найден в списке:', orderStatuses);
        return;
      }

      await queueOrderAction(order.order_id, async () => {
        applyKnownOrderVersion(order);
        const version = await updateStatus(order, 'order_status', readyStatus.id, 'Готов к выдаче');
        if (version !== null) {
          setOrderVersion(order, version);
        }
      });
    }
  };

  // Обработчики масштабирования карточек
  const handleZoomIn = () => {
    setCardScale((prev) => Math.min(Math.round((prev + SCALE_STEP) * 10) / 10, MAX_SCALE)); // Максимум 150% (шаг 10%)
  };

  const handleZoomOut = () => {
    setCardScale((prev) => Math.max(Math.round((prev - SCALE_STEP) * 10) / 10, MIN_SCALE)); // Минимум 70% (шаг 10%)
  };

  const handleZoomReset = () => {
    setCardScale(DEFAULT_SCALE); // Дефолт 100%
  };

  // Проверка, доступно ли масштабирование для текущего режима
  // AD-4: zoom скрыт на mobile (auto-scale = 1.0)
  const isZoomAvailable =
    !isMobile && (viewMode === ViewMode.STANDARD || viewMode === ViewMode.COMPACT);

  // Отслеживаем размер контейнера для адаптивного layout
  useEffect(() => {
    if (!containerRef.current) return;

    // Принудительно устанавливаем начальную ширину
    const rect = containerRef.current.getBoundingClientRect();
    setContainerWidth(rect.width || 1200);

    // ResizeObserver для отслеживания изменений размера
    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width } = entry.contentRect;
        setContainerWidth(width);
      }
    });

    resizeObserver.observe(containerRef.current);

    return () => {
      resizeObserver.disconnect();
    };
  }, []);

  // Вычисляем layout (количество колонок и их ширину) с учетом масштаба
  // the saved zoom is a desktop setting; phones always show cards at 100%
  const appliedScale = isMobile ? 1 : cardScale;
  const { columnWidth: baseColumnWidth, columnsPerRow } = useMemo(() => {
    // NewLine на телефоне: два дня в ширину экрана (прежняя мобильная раскладка — один)
    if (isWorkbench && isMobile) {
      return workbenchPhoneLayout(containerWidth, LAYOUT_CONFIG.CONTAINER_PADDING, LAYOUT_CONFIG.COLUMN_GAP);
    }
    return calculateColumnsPerRow(
      containerWidth,
      isMobileDevice(containerWidth),
      appliedScale,
      isNarrowDevice(containerWidth),
    );
  }, [containerWidth, appliedScale, isWorkbench, isMobile]);
  const wbLayout = isWorkbenchGrid ? workbenchLayout(containerWidth, appliedScale) : null;
  const columnWidth = wbLayout ? wbLayout.columnWidth : baseColumnWidth;

  // Группируем дни по рядам
  const dayRows = useMemo(() => {
    if (wbLayout) {
      return wbLayout.weekRows
        ? workbenchWeeks.map((week) => week.days)
        : groupDaysIntoRows(displayedDays, wbLayout.perRow);
    }
    return isOperational ? [displayedDays] : groupDaysIntoRows(displayedDays, columnsPerRow);
  }, [columnsPerRow, displayedDays, isOperational, wbLayout?.perRow, wbLayout?.weekRows, workbenchWeeks]);
  const visibleOrdersOf = (day: Date): CalendarOrder[] => {
    const allDayOrders = ordersByDate[formatDateKey(day)] || [];
    return productionOnly
      ? allDayOrders.filter((order) =>
          (order.order_details?.length ?? 0) > 0 ||
          (order.passedProductionCodes?.length ?? 0) > 0 ||
          // Card letters are marks only; an order without details and marks still has its stage.
          order.production_status_id != null)
      : allDayOrders;
  };
  const workbenchSummary = isWorkbenchGrid
    ? workbenchPeriodSummary(displayedDays.map((day) => visibleOrdersOf(day)))
    : null;

  // Обработка ошибок
  if (error) {
    return (
      <Alert
        message="Ошибка загрузки данных"
        description={error.message || 'Не удалось загрузить заказы'}
        type="error"
        showIcon
        action={
          <Button size="small" onClick={() => refetch()}>
            Повторить
          </Button>
        }
      />
    );
  }

  return (
    <WorkbenchMaterialColorsContext.Provider value={workbenchMaterialColors}>
    <DndProvider
      backend={dndBackend}
      options={
        useTouch
          ? {
              // AD-mobile: on touch-primary devices, we drive drag start
              // ourselves via a custom long-press detector in
              // OrderCard/OrderCardCompact. TouchBackend's own auto
              // beginDrag would otherwise start dragging on every
              // touchstart, hijacking taps and scrolls. Setting
              // scrollAngleRanges to cover the full 0..360° range tells
              // TouchBackend "every movement is a scroll, never start a
              // drag" — our programmatic beginDrag is the only way a
              // drag ever begins.
              delay: 0,
              touchSlop: 8,
              scrollAngleRanges: [{ start: 0, end: 360 }],
            }
          : undefined
      }
    >
      <div className={isWorkbenchGrid ? `calendar-board calendar-board--wb${wbLayout?.weekRows ? ' calendar-board--wb-weeks' : ''}` : 'calendar-board'} ref={containerRef}>
        <CalendarOrderDragLayer enabled={isTabletLayout} />
        <MobileCalendarDisclosure
          mobile={isMobile}
          expanded={mobileControlsExpanded}
          activeFilterCount={activeFilterCount}
          onToggle={() => setMobileControlsExpanded((expanded) => !expanded)}
        >
        {/* Навигация по календарю — AD-4: двухрядный layout на mobile */}
        <div className={`calendar-navigation${isMobile ? ' calendar-navigation--mobile' : ''}`}>
        {onFiltersToggle ? (
          <Badge
            className="calendar-navigation__tablet-filter"
            count={activeFilterCount}
            size="small"
            offset={[-4, 5]}
          >
            <Tooltip title={filtersOpen ? 'Скрыть фильтры' : 'Фильтры'}>
              <Button
                type={filtersOpen || activeFilterCount > 0 ? 'primary' : 'default'}
                icon={<FilterOutlined />}
                aria-label={filtersOpen ? 'Скрыть фильтры' : 'Открыть фильтры'}
                aria-expanded={filtersOpen}
                onClick={onFiltersToggle}
              >
                {isMobile ? (filtersOpen ? 'Скрыть фильтры' : 'Фильтры') : null}
              </Button>
            </Tooltip>
          </Badge>
        ) : null}
        {isMobile && activeFilterCount > 0 ? (
          <Button block className="calendar-navigation__reset-filters" icon={<ClearOutlined />} onClick={handleClearFilters}>
            Сбросить фильтры
          </Button>
        ) : null}
        {isMobile ? (
          <>
            {/* Row 1: навигация по дням (‹ Сегодня › Обновить).
                На isNarrow (<=480) показываем только иконки чтобы 4 кнопки
                помещались без обрезки текста. */}
            <div className="calendar-navigation__row">
              <Button
                icon={<LeftOutlined />}
                onClick={goBackward}
                title="Назад"
                className={`calendar-navigation__flex-btn${isNarrow ? ' calendar-navigation__flex-btn--icon-only' : ''}`}
              />
              <Button
                icon={<CalendarOutlined />}
                onClick={goToToday}
                title="Сегодня"
                className={`calendar-navigation__flex-btn${isNarrow ? ' calendar-navigation__flex-btn--icon-only' : ''}`}
              >
                {!isNarrow && <span className="calendar-navigation__btn-label">Сегодня</span>}
              </Button>
              <Button
                icon={<RightOutlined />}
                onClick={goForward}
                title="Вперёд"
                className={`calendar-navigation__flex-btn${isNarrow ? ' calendar-navigation__flex-btn--icon-only' : ''}`}
              />
              <Button
                icon={<ReloadOutlined />}
                onClick={() => refetch()}
                loading={isLoading || isMoving}
                title="Обновить"
                className={`calendar-navigation__flex-btn${isNarrow ? ' calendar-navigation__flex-btn--icon-only' : ''}`}
              >
                {!isNarrow && <span className="calendar-navigation__btn-label">Обновить</span>}
              </Button>
            </div>
            <div className="calendar-navigation__row">
              <Input
                allowClear
                prefix={<SearchOutlined />}
                placeholder="Заказ / клиент"
                value={filters.quickSearch}
                onChange={handleQuickSearchChange}
              />
            </div>
            {/* Row 3: Segmented — переключатель режимов отображения */}
            <div className="calendar-navigation__row">
              <Segmented
                block
                options={[
                  { label: 'Стандарт', value: ViewMode.STANDARD },
                  { label: 'Компакт', value: ViewMode.COMPACT },
                  { label: 'Краткий', value: ViewMode.BRIEF },
                ]}
                value={viewMode}
                onChange={(value) => setViewMode(value as ViewMode)}
              />
            </div>
          </>
        ) : isWorkbench ? (
          <div className="wb-cal-toolbar">
            <div className="wb-cal-toolbar__period">
              <h2>Производственный календарь</h2>
              <span>
                {periodLabel}
                {workbenchSummary ? (
                  <>
                    {' · запланировано '}
                    {workbenchSummary.area.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} м²
                    {' · '}
                    {workbenchSummary.orders} {workbenchSummary.ordersWord}
                  </>
                ) : null}
              </span>
            </div>
            <span className="wb-cal-toolbar__grow" />
            <Space size={4}>
              <Tooltip title={`Назад на ${periodDays === 30 ? 'месяц' : periodDays === 14 ? 'две недели' : 'неделю'}`}>
                <Button aria-label="Назад" icon={<LeftOutlined />} onClick={goBackward} />
              </Tooltip>
              <Button onClick={goToToday}>Сегодня</Button>
              <Tooltip title={`Вперёд на ${periodDays === 30 ? 'месяц' : periodDays === 14 ? 'две недели' : 'неделю'}`}>
                <Button aria-label="Вперёд" icon={<RightOutlined />} onClick={goForward} />
              </Tooltip>
            </Space>
            <Segmented
              options={[
                { label: 'Неделя', value: 7 },
                { label: '2 недели', value: 14 },
                { label: 'Месяц', value: 30 },
              ]}
              value={periodDays}
              onChange={(value) => setPeriodDays(value as 7 | 14 | 30)}
            />
            <Segmented
              options={[
                { label: 'Подробно', value: ViewMode.STANDARD },
                { label: 'Компактно', value: ViewMode.COMPACT },
                { label: 'Кратко', value: ViewMode.BRIEF },
              ]}
              value={viewMode}
              onChange={(value) => setViewMode(value as ViewMode)}
            />
            <span className="wb-cal-toolbar__break" aria-hidden />
            <Input
              allowClear
              className="wb-cal-toolbar__search"
              prefix={<SearchOutlined />}
              placeholder="Заказ / клиент"
              value={filters.quickSearch}
              onChange={handleQuickSearchChange}
            />
            <Button
              className={productionOnly ? 'wb-cal-toolbar__toggle is-active' : 'wb-cal-toolbar__toggle'}
              aria-pressed={productionOnly}
              onClick={() => setProductionOnly((active) => !active)}
              icon={<ToolOutlined />}
            >
              Только производство
            </Button>
            {onFiltersToggle ? (
              <Badge count={activeFilterCount} size="small" offset={[-4, 5]}>
                <Button
                  type={filtersOpen || activeFilterCount > 0 ? 'primary' : 'default'}
                  icon={<FilterOutlined />}
                  aria-expanded={filtersOpen}
                  onClick={onFiltersToggle}
                >
                  {filtersOpen ? 'Скрыть фильтры' : 'Фильтры'}
                </Button>
              </Badge>
            ) : null}
            {activeFilterCount > 0 ? (
              <Button icon={<ClearOutlined />} onClick={handleClearFilters}>Сбросить фильтры</Button>
            ) : null}
            <CalendarPrintButton
              weeks={workbenchWeeks}
              ordersOf={visibleOrdersOf}
              periodLabel={periodLabel}
              filters={filters}
              stageNames={productionWorkflowDisplay?.codeToName}
              productionOnly={productionOnly}
              showFinancials={canViewFinancials}
              viewLabel={viewMode === ViewMode.COMPACT ? 'Компактно' : viewMode === ViewMode.BRIEF ? 'Кратко' : 'Подробно'}
              getGrid={() => containerRef.current?.querySelector<HTMLElement>('.calendar-grid') ?? null}
              disabled={isLoading || workbenchWeeks.length === 0}
            />
            <Tooltip title="Обновить данные">
              <Button aria-label="Обновить" icon={<ReloadOutlined />} onClick={() => refetch()} loading={isLoading || isMoving} />
            </Tooltip>
            {isZoomAvailable ? (
              <Space size={2} className="wb-cal-toolbar__zoom">
                <Tooltip title="Уменьшить">
                  <Button aria-label="Уменьшить масштаб" type="text" icon={<ZoomOutOutlined />} onClick={handleZoomOut} disabled={cardScale <= MIN_SCALE} />
                </Tooltip>
                <Tooltip title="Сбросить масштаб">
                  <Button aria-label="Сбросить масштаб" type="text" onClick={handleZoomReset} disabled={Math.abs(cardScale - DEFAULT_SCALE) < 0.01}>
                    {Math.round(cardScale * 100)}%
                  </Button>
                </Tooltip>
                <Tooltip title="Увеличить">
                  <Button aria-label="Увеличить масштаб" type="text" icon={<ZoomInOutlined />} onClick={handleZoomIn} disabled={cardScale >= MAX_SCALE} />
                </Tooltip>
              </Space>
            ) : null}
          </div>
        ) : isOperational ? (
          <div className="calendar-navigation__operational">
            <Space size="small">
              <Tooltip title={`Назад на ${periodDays} дней`}>
                <Button aria-label="Назад" icon={<LeftOutlined />} onClick={goBackward} />
              </Tooltip>
              <Button icon={<CalendarOutlined />} onClick={goToToday}>Сегодня</Button>
              <Tooltip title={`Вперед на ${periodDays} дней`}>
                <Button aria-label="Вперед" icon={<RightOutlined />} onClick={goForward} />
              </Tooltip>
            </Space>
            <div className="calendar-navigation__period">
              <span>{periodDays === 7 ? 'Неделя' : periodDays === 14 ? 'Две недели' : 'Месяц'}</span>
              <strong>{periodLabel}</strong>
            </div>
            <Input
              allowClear
              className="calendar-navigation__quick-filter"
              prefix={<SearchOutlined />}
              placeholder="Заказ / клиент"
              value={filters.quickSearch}
              onChange={handleQuickSearchChange}
            />
            <Segmented
              options={[
                {
                  label: <span className="calendar-navigation__mode-label" aria-label="Неделя" title="Неделя"><CalendarOutlined /><span className="calendar-navigation__mode-text">Неделя</span></span>,
                  value: 7,
                },
                {
                  label: <span className="calendar-navigation__mode-label" aria-label="Две недели" title="Две недели"><AppstoreOutlined /><span className="calendar-navigation__mode-text">2 недели</span></span>,
                  value: 14,
                },
                {
                  label: <span className="calendar-navigation__mode-label" aria-label="Месяц" title="Месяц"><TableOutlined /><span className="calendar-navigation__mode-text">Месяц</span></span>,
                  value: 30,
                },
              ]}
              value={periodDays}
              onChange={(value) => setPeriodDays(value as 7 | 14 | 30)}
            />
            <Segmented
              options={[
                {
                  label: <span className="calendar-navigation__mode-label" aria-label="Комфортно" title="Комфортно"><AppstoreOutlined /><span className="calendar-navigation__mode-text">Комфортно</span></span>,
                  value: ViewMode.STANDARD,
                },
                {
                  label: <span className="calendar-navigation__mode-label" aria-label="Компактно" title="Компактно"><BarsOutlined /><span className="calendar-navigation__mode-text">Компактно</span></span>,
                  value: ViewMode.COMPACT,
                },
              ]}
              value={viewMode === ViewMode.BRIEF ? ViewMode.COMPACT : viewMode}
              onChange={(value) => setViewMode(value as ViewMode)}
            />
            <span className="calendar-navigation__grow" />
            <Button
              className={productionOnly ? 'calendar-navigation__production-filter is-active' : 'calendar-navigation__production-filter'}
              aria-pressed={productionOnly}
              onClick={() => setProductionOnly((active) => !active)}
              icon={<ToolOutlined />}
            >
              <span>Только производство</span>
            </Button>
            <Tooltip title="Обновить данные">
              <Button
                aria-label="Обновить"
                icon={<ReloadOutlined />}
                onClick={() => refetch()}
                loading={isLoading || isMoving}
              />
            </Tooltip>
            {isZoomAvailable ? (
              <Space size={4}>
                <Tooltip title="Уменьшить">
                  <Button
                    aria-label="Уменьшить масштаб"
                    icon={<ZoomOutOutlined />}
                    onClick={handleZoomOut}
                    disabled={cardScale <= MIN_SCALE}
                  />
                </Tooltip>
                <span className="calendar-navigation__scale">{Math.round(cardScale * 100)}%</span>
                <Tooltip title="Увеличить">
                  <Button
                    aria-label="Увеличить масштаб"
                    icon={<ZoomInOutlined />}
                    onClick={handleZoomIn}
                    disabled={cardScale >= MAX_SCALE}
                  />
                </Tooltip>
              </Space>
            ) : null}
          </div>
        ) : (
          <Space className="calendar-navigation__legacy" size="middle" wrap>
            <Space size="small">
              <Button
                icon={<LeftOutlined />}
                onClick={goBackward}
                title="Назад на неделю"
              >
                Назад
              </Button>
              <Button
                icon={<CalendarOutlined />}
                onClick={goToToday}
                title="Вернуться к сегодняшнему дню"
              >
                Сегодня
              </Button>
              <Button
                icon={<RightOutlined />}
                onClick={goForward}
                title="Вперед на неделю"
              >
                Вперед
              </Button>
              <Button icon={<ReloadOutlined />} onClick={() => refetch()} loading={isLoading || isMoving}>
                Обновить
              </Button>
            </Space>

            <Input
              allowClear
              style={{ width: 220 }}
              prefix={<SearchOutlined />}
              placeholder="Заказ / клиент"
              value={filters.quickSearch}
              onChange={handleQuickSearchChange}
            />

            {/* Переключатель режимов отображения */}
            <Segmented
              options={[
                {
                  label: <span className="calendar-navigation__mode-label" aria-label="Стандартный" title="Стандартный"><AppstoreOutlined /><span className="calendar-navigation__mode-text">Стандартный</span></span>,
                  value: ViewMode.STANDARD,
                },
                {
                  label: <span className="calendar-navigation__mode-label" aria-label="Компактный" title="Компактный"><BarsOutlined /><span className="calendar-navigation__mode-text">Компактный</span></span>,
                  value: ViewMode.COMPACT,
                },
                {
                  label: <span className="calendar-navigation__mode-label" aria-label="Краткий" title="Краткий"><TableOutlined /><span className="calendar-navigation__mode-text">Краткий</span></span>,
                  value: ViewMode.BRIEF,
                },
              ]}
              value={viewMode}
              onChange={(value) => setViewMode(value as ViewMode)}
            />

            {/* Кнопки масштабирования (только для desktop + STANDARD/COMPACT) */}
            {isZoomAvailable && (
              <Space size="small">
                <Tooltip title="Уменьшить">
                  <Button
                    icon={<ZoomOutOutlined />}
                    onClick={handleZoomOut}
                    disabled={cardScale <= MIN_SCALE}
                  />
                </Tooltip>
                <Tooltip title="Сбросить масштаб">
                  <Button
                    icon={<UndoOutlined />}
                    onClick={handleZoomReset}
                    disabled={Math.abs(cardScale - DEFAULT_SCALE) < 0.01}
                  />
                </Tooltip>
                <Tooltip title="Увеличить">
                  <Button
                    icon={<ZoomInOutlined />}
                    onClick={handleZoomIn}
                    disabled={cardScale >= MAX_SCALE}
                  />
                </Tooltip>
                <span className="calendar-navigation__scale">
                  {Math.round(cardScale * 100)}%
                </span>
              </Space>
            )}
          </Space>
        )}
      </div>

      {filtersOpen ? (
        <Card className="calendar-filters-panel" aria-label="Фильтры календаря">
          <Form form={filterForm} layout="vertical" onFinish={handleFilterSubmit}>
            <Row gutter={12}>
              <Col xs={24} sm={12} md={8} lg={4}>
                <Form.Item name="orderQuery" label="Заказ">
                  <Input allowClear placeholder="Номер заказа" />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={8} lg={4}>
                <Form.Item name="clientQuery" label="Клиент">
                  <Input allowClear placeholder="Клиент" />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={8} lg={4}>
                <Form.Item name="materialName" label="Материал">
                  <Select
                    allowClear
                    showSearch
                    placeholder="Материал"
                    options={materialOptions}
                    filterOption={selectFilterOption}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={8} lg={4}>
                <Form.Item name="millingTypeName" label="Фрезеровка">
                  <Select
                    allowClear
                    showSearch
                    placeholder="Фрезеровка"
                    options={millingTypeOptions}
                    filterOption={selectFilterOption}
                  />
                </Form.Item>
              </Col>
              {/* Without the order details (packer) or the milling reference every kind would give an empty board */}
              {canFilterByMillingKind && (
                <Col xs={24} sm={12} md={8} lg={4}>
                  <Form.Item name="millingKinds" label="Вид фрезеровки">
                    <Select
                      mode="multiple"
                      allowClear
                      placeholder="Как на карточке"
                      options={MILLING_KIND_OPTIONS}
                      filterOption={selectFilterOption}
                    />
                  </Form.Item>
                </Col>
              )}
              <Col xs={24} sm={12} md={8} lg={4}>
                <Form.Item name="orderStatusNames" label="Статус заказа">
                  <Select
                    mode="multiple"
                    allowClear
                    placeholder="Статус"
                    options={orderStatusOptions}
                    filterOption={selectFilterOption}
                  />
                </Form.Item>
              </Col>
              {stageOptions.length > 0 && (
                <Col xs={24} sm={12} md={8} lg={4}>
                  <Form.Item name="productionStageCodes" label="Производственный статус">
                    <Select
                      mode="multiple"
                      allowClear
                      placeholder="Буквы внизу карточки"
                      options={stageOptions}
                      filterOption={selectFilterOption}
                    />
                  </Form.Item>
                </Col>
              )}
              {canViewFinancials ? (
                <Col xs={24} sm={12} md={8} lg={4}>
                  <Form.Item name="paymentStatusName" label="Статус оплаты">
                    <Select
                      allowClear
                      showSearch
                      placeholder="Оплата"
                      options={paymentStatusOptions}
                      filterOption={selectFilterOption}
                    />
                  </Form.Item>
                </Col>
              ) : null}
            </Row>
            <div className="calendar-filters-panel__actions">
              <Space size="middle">
                <Button type="primary" htmlType="submit" icon={<FilterOutlined />}>
                  Применить
                </Button>
                <Button onClick={handleClearFilters} icon={<ClearOutlined />}>
                  Сбросить
                </Button>
              </Space>
            </div>
          </Form>
        </Card>
      ) : null}
        </MobileCalendarDisclosure>

      {/* Индикатор загрузки */}
      {isLoading && (
        <div className="calendar-loading">
          <Spin size="large" tip="Загрузка заказов..." />
        </div>
      )}

      {/* Сетка дней календаря */}
      {!isLoading && (
        <div className="calendar-grid" role="region" aria-label="Производственный календарь">
          {dayRows.map((row, rowIndex) => (
            <React.Fragment key={`row-${rowIndex}`}>
            {wbLayout?.weekRows && workbenchWeeks[rowIndex] ? (
              <div className="wb-cal-week-label">{workbenchWeeks[rowIndex].label}</div>
            ) : null}
            <div className="calendar-row">
              {row.map((day) => {
                const dateKey = formatDateKey(day);
                const allDayOrders = ordersByDate[dateKey] || [];
                const dayOrders = productionOnly
                  ? allDayOrders.filter((order) =>
                      (order.order_details?.length ?? 0) > 0 ||
                      (order.passedProductionCodes?.length ?? 0) > 0 ||
                      // Card letters are marks only; an order without details and marks still has its stage.
                      order.production_status_id != null)
                  : allDayOrders;

                return (
                  <DayColumn
                    key={dateKey}
                    date={day}
                    orders={dayOrders}
                    columnWidth={columnWidth}
                    onDrop={handleDrop}
                    onContextMenu={handleContextMenu}
                    onDayContextMenu={dayMenuAvailable ? handleDayContextMenu : undefined}
                    onDaySend={dayMenuAvailable ? (d) => void handleSendDayToChat(formatDateForApi(d)) : undefined}
                    daySending={sendingDays.has(formatDateForApi(day))}
                    daySendTitle={calendarSendTitle}
                    onDaySendHover={refreshCalendarSendTitle}
                    onCheckboxChange={handleCheckboxChange}
                    viewMode={viewMode}
                    cardScale={appliedScale}
                    productionWorkflowDisplay={productionWorkflowDisplay}
                    showFinancials={canViewFinancials}
                  />
                );
              })}
            </div>
            </React.Fragment>
          ))}
        </div>
      )}
      
      {/* Контекстное меню.
          ВАЖНО: OrderContextMenu рендерится всегда, пока есть выбранный
          заказ, потому что в нём живёт Modal "Перенести на дату".
          Если рендерить по условию contextMenu.visible, то при клике
          по пункту меню мы сначала вызываем onClose() → setContextMenu
          ({visible:false, order:null}), компонент размонтируется, и
          локальный isMoveModalOpen теряется до того, как Modal успеет
          открыться. Само попап-меню внутри OrderContextMenu
          рендерится только когда visible=true. */}
      {dayMenuAvailable && dayMenu.date && (
        <DayContextMenu
          date={dayMenu.date}
          visible={dayMenu.visible}
          x={dayMenu.x}
          y={dayMenu.y}
          compact={dayMenu.compact}
          sendLabel={calendarSendTitle}
          onClose={handleCloseDayMenu}
          onSendToChat={(date) => void handleSendDayToChat(date)}
        />
      )}
      {contextMenu.order && (
        <OrderContextMenu
          order={contextMenu.order}
          visible={contextMenu.visible}
          x={contextMenu.x}
          y={contextMenu.y}
          compact={contextMenu.compact}
          submenuDirection={contextMenu.submenuDirection}
          onClose={handleCloseContextMenu}
          onStatusChange={handleStatusChange}
          onProductionStatusToggle={handleProductionStatusToggle}
          onMoveToDate={packerMode ? undefined : handleMoveToDate}
          activeProductionStatusIds={activeProductionStatusIds}
          backendProductionActionsEnabled={featureFlags.useBackendProductionActions}
          statuses={{
            orderStatuses: menuOrderStatuses,
            paymentStatuses: packerMode || !canViewFinancials ? [] : paymentStatuses,
            productionStatuses: packerMode ? [] : productionStatuses,
          }}
        />
      )}
      </div>
    </DndProvider>
    </WorkbenchMaterialColorsContext.Provider>
  );
};

export default CalendarBoard;
