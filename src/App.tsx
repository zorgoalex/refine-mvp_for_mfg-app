import { Refine, Authenticated } from "@refinedev/core";
import { mdfBoardPeriodDays, mdfOpeningPeriod, parseMdfBoardPeriod, readMdfBoardPeriod } from './utils/mdfBoardDailyPeriod';
import { WhatsAppSendsProvider } from "./components/whatsapp/WhatsAppSendsProvider";
import { BalloonCenterProvider } from "./notifications/balloons/BalloonCenter";
import { RefineKbar, RefineKbarProvider } from "@refinedev/kbar";
import { VariantWorkspaceLayout } from "./ui-variant/shellRegistry";
import { MessengerDock } from "./components/MessengerDock";
import routerProvider, { CatchAllNavigate } from "@refinedev/react-router-v6";
import { BrowserRouter, Navigate, Route, Routes, Outlet } from "react-router-dom";
import { ConfigProvider, Spin, notification, theme as antdTheme } from "antd";
import { useEffect, lazy, type ReactNode } from "react";
import ruRU from 'antd/locale/ru_RU';
import "@refinedev/antd/dist/reset.css";
import "./styles/app.css";
import "./styles/mobile.css";
import { createNotificationProvider } from "./providers/notificationProvider";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { WarningNotificationBridge } from "./components/WarningNotificationBridge";
import { AuthSessionExpiryBridge } from "./components/AuthSessionExpiryBridge";
import { LoginPage } from "./pages/login";
import { WorkosCallbackPage } from "./pages/login/WorkosCallback";
import { WorkosInvitationPage } from "./pages/login/WorkosInvitation";
import { dataProvider } from "./utils/dataProvider";
import { authProvider } from "./authProvider";
import { i18nProvider } from "./utils/i18nProvider";
import { featureFlags } from "./config/featureFlags";
import { AppThemeProvider, useAppTheme } from "./theme/ThemeProvider";
import { UiVariantProvider, useUiVariant } from "./ui-variant/UiVariantProvider";
import { isModernUiVariant, resolveUiVariant, type UiVariant } from "./ui-variant/uiVariant";
import { getLoadedRuntimeConfig } from "./config/runtimeConfig";
import { getModernUiTheme } from "./ui-evolution/theme/evolutionTheme";
import { can } from "./utils/permissions";
import type { PermissionName } from "./api/types/authApi.types";
import { useOrderFinancialVisibility } from "./hooks/useOrderFinancialVisibility";
import { DefaultRootRedirect } from "./components/DefaultRootRedirect";
import { PerformanceRumBridge } from "./performance/PerformanceRumBridge";
import { AppActivityCoordinatorBridge } from "./performance/appActivityCoordinator";
import { appRefineReactQueryOptions } from "./query/appQueryClient";
import {
  OrderPrimaryRouteGate,
  OrderPrimaryRouteLoader,
} from "./query/OrderPrimaryRouteLoader";

import { authSession } from "./api/authSession";
import { cncTelegramApi } from "./api/cncTelegramApi";
import { MDF_BOARD_PREFETCH_EVENT } from "./utils/siderMenuItems";
import { markMdfBoardSnapshotReady, mdfBoardOpenedRecently } from "./utils/mdfBoardPrewarm";
import { prefetchMdfBoardOpen } from "./api/mdfBoardOpenPrefetch";
// eager like the login page (public auth routes live in pages/login): outside the workspace Suspense boundary
import { isMessengerActive } from "./config/messengerAccess";
import { TaskBoardHandoffPage } from "./pages/login/TaskBoardHandoff";

const OrderShow = lazy(async () => ({ default: (await import("./pages/orders/show")).OrderShow }));
const OrderEdit = lazy(async () => ({ default: (await import("./pages/orders/edit")).OrderEdit }));
const OrderCreate = lazy(async () => ({ default: (await import("./pages/orders/create")).OrderCreate }));
const OrderTrash = lazy(async () => ({ default: (await import("./pages/orders/trash")).OrderTrash }));
const CalendarList = lazy(async () => ({ default: (await import("./pages/calendar")).CalendarList }));
const loadOrderStatusBoardModule = () => import("./pages/orderStatusBoard");
const OrderStatusBoardPage = lazy(async () => ({ default: (await loadOrderStatusBoardModule()).OrderStatusBoardPage }));
const CutPage = lazy(async () => ({ default: (await import("./pages/cut/CutPage")).CutPage }));
const CadPage = lazy(async () => ({ default: (await import("./pages/cad/CadPage")).CadPage }));
const BazisPage = lazy(async () => ({ default: (await import("./pages/bazis/BazisPage")).BazisPage }));
const BazisProjectViewPage = lazy(async () => ({ default: (await import("./pages/bazis/BazisProjectViewPage")).BazisProjectViewPage }));
const BazisCutListPage = lazy(async () => ({ default: (await import("./pages/bazis-cut/BazisCutListPage")).BazisCutListPage }));
const BazisCutSetPage = lazy(async () => ({ default: (await import("./pages/bazis-cut/BazisCutSetPage")).BazisCutSetPage }));
const ScanPage = lazy(async () => ({ default: (await import("./pages/scan/ScanPage")).ScanPage }));
const GroupsPage = lazy(async () => ({ default: (await import("./pages/groups/GroupsPage")).GroupsPage }));
const ProjectsList = lazy(async () => ({ default: (await import("./pages/projects/ProjectsList")).ProjectsList }));
const ProjectShow = lazy(async () => ({ default: (await import("./pages/projects/ProjectShow")).ProjectShow }));
const DowelOrderEdit = lazy(async () => ({ default: (await import("./pages/doweling_orders/edit")).DowelOrderEdit }));
const DowelOrderShow = lazy(async () => ({ default: (await import("./pages/doweling_orders/show")).DowelOrderShow }));
const ConfigurationPage = lazy(async () => ({ default: (await import("./pages/configuration")).ConfigurationPage }));
const CorelConnection = lazy(async () => ({ default: (await import("./pages/corel")).CorelConnection }));
const ProfilePage = lazy(async () => ({ default: (await import("./pages/profile")).ProfilePage }));
const Bitrix24IncomingRequestsPage = lazy(async () => ({
  default: (await import("./pages/bitrix24/IncomingRequestsPage")).Bitrix24IncomingRequestsPage,
}));
const IntegrationsPage = lazy(async () => ({ default: (await import("./pages/integrations/IntegrationsPage")).IntegrationsPage }));
const BazisSawOrdersPage = lazy(async () => ({ default: (await import("./pages/bazisSawOrders/BazisSawOrdersPage")).BazisSawOrdersPage }));
const BazisSawOrderPage = lazy(async () => ({ default: (await import("./pages/bazisSawOrders/BazisSawOrderPage")).BazisSawOrderPage }));
const LdspBoardPage = lazy(async () => ({ default: (await import("./pages/ldspBoard/LdspBoardPage")).LdspBoardPage }));
const MessengerPage = lazy(async () => ({ default: (await import("./pages/messenger/MessengerPage")).MessengerPage }));
const TaskBoardPage = lazy(async () => ({ default: (await import("./pages/taskBoard/TaskBoardPage")).TaskBoardPage }));
const LabelPrintPage = lazy(async () => ({ default: (await import("./pages/labelPrint/LabelPrintPage")).LabelPrintPage }));
const ClientContactsPage = lazy(async () => ({ default: (await import("./pages/clientContacts/ClientContactsPage")).ClientContactsPage }));
const OnecPage = lazy(async () => ({ default: (await import("./pages/onec/OnecPage")).OnecPage }));

// Route-level code splitting: every page component is lazy-loaded so the root
// bundle ships only shell/providers/login. WorkspaceLayout owns the Suspense
// boundary around its outlet so navigation never hides the persistent shell.
// Pages are named exports, so each lazy() adapts the named export to the default
// export React.lazy requires.
const OrderList = lazy(async () => ({ default: (await import("./pages/orders/list")).OrderList }));
const DowelOrderList = lazy(async () => ({ default: (await import("./pages/doweling_orders/list")).DowelOrderList }));

const MaterialList = lazy(async () => ({ default: (await import("./pages/materials/list")).MaterialList }));
const MaterialCreate = lazy(async () => ({ default: (await import("./pages/materials/create")).MaterialCreate }));
const MaterialEdit = lazy(async () => ({ default: (await import("./pages/materials/edit")).MaterialEdit }));
const MaterialShow = lazy(async () => ({ default: (await import("./pages/materials/show")).MaterialShow }));

const MillingTypeList = lazy(async () => ({ default: (await import("./pages/milling_types/list")).MillingTypeList }));
const MillingTypeCreate = lazy(async () => ({ default: (await import("./pages/milling_types/create")).MillingTypeCreate }));
const MillingTypeEdit = lazy(async () => ({ default: (await import("./pages/milling_types/edit")).MillingTypeEdit }));
const MillingTypeShow = lazy(async () => ({ default: (await import("./pages/milling_types/show")).MillingTypeShow }));
const ExtraResourcesList = lazy(async () => ({ default: (await import("./pages/extra_resources/list")).ExtraResourcesList }));
const CatalogItemsList = lazy(async () => ({ default: (await import("./pages/catalog_items/list")).CatalogItemsList }));

const FilmList = lazy(async () => ({ default: (await import("./pages/films/list")).FilmList }));
const FilmCreate = lazy(async () => ({ default: (await import("./pages/films/create")).FilmCreate }));
const FilmEdit = lazy(async () => ({ default: (await import("./pages/films/edit")).FilmEdit }));
const FilmShow = lazy(async () => ({ default: (await import("./pages/films/show")).FilmShow }));
const CatalogImportPage = lazy(async () => ({ default: (await import("./pages/films/catalog-import/CatalogImportPage")).CatalogImportPage }));

const ClientList = lazy(async () => ({ default: (await import("./pages/clients/list")).ClientList }));
const ClientCreate = lazy(async () => ({ default: (await import("./pages/clients/create")).ClientCreate }));
const ClientEdit = lazy(async () => ({ default: (await import("./pages/clients/edit")).ClientEdit }));
const ClientShow = lazy(async () => ({ default: (await import("./pages/clients/show")).ClientShow }));

const EdgeTypeList = lazy(async () => ({ default: (await import("./pages/edge_types/list")).EdgeTypeList }));
const EdgeTypeCreate = lazy(async () => ({ default: (await import("./pages/edge_types/create")).EdgeTypeCreate }));
const EdgeTypeEdit = lazy(async () => ({ default: (await import("./pages/edge_types/edit")).EdgeTypeEdit }));
const EdgeTypeShow = lazy(async () => ({ default: (await import("./pages/edge_types/show")).EdgeTypeShow }));

const VendorList = lazy(async () => ({ default: (await import("./pages/vendors/list")).VendorList }));
const VendorCreate = lazy(async () => ({ default: (await import("./pages/vendors/create")).VendorCreate }));
const VendorEdit = lazy(async () => ({ default: (await import("./pages/vendors/edit")).VendorEdit }));
const VendorShow = lazy(async () => ({ default: (await import("./pages/vendors/show")).VendorShow }));

const SupplierList = lazy(async () => ({ default: (await import("./pages/suppliers/list")).SupplierList }));
const SupplierCreate = lazy(async () => ({ default: (await import("./pages/suppliers/create")).SupplierCreate }));
const SupplierEdit = lazy(async () => ({ default: (await import("./pages/suppliers/edit")).SupplierEdit }));
const SupplierShow = lazy(async () => ({ default: (await import("./pages/suppliers/show")).SupplierShow }));

const FilmTypeList = lazy(async () => ({ default: (await import("./pages/film_types/list")).FilmTypeList }));
const FilmTypeCreate = lazy(async () => ({ default: (await import("./pages/film_types/create")).FilmTypeCreate }));
const FilmTypeEdit = lazy(async () => ({ default: (await import("./pages/film_types/edit")).FilmTypeEdit }));
const FilmTypeShow = lazy(async () => ({ default: (await import("./pages/film_types/show")).FilmTypeShow }));

const MaterialTypeList = lazy(async () => ({ default: (await import("./pages/material_types/list")).MaterialTypeList }));
const MaterialTypeCreate = lazy(async () => ({ default: (await import("./pages/material_types/create")).MaterialTypeCreate }));
const MaterialTypeEdit = lazy(async () => ({ default: (await import("./pages/material_types/edit")).MaterialTypeEdit }));
const MaterialTypeShow = lazy(async () => ({ default: (await import("./pages/material_types/show")).MaterialTypeShow }));

const OrderStatusList = lazy(async () => ({ default: (await import("./pages/order_statuses/list")).OrderStatusList }));
const OrderStatusCreate = lazy(async () => ({ default: (await import("./pages/order_statuses/create")).OrderStatusCreate }));
const OrderStatusEdit = lazy(async () => ({ default: (await import("./pages/order_statuses/edit")).OrderStatusEdit }));
const OrderStatusShow = lazy(async () => ({ default: (await import("./pages/order_statuses/show")).OrderStatusShow }));

const PaymentStatusList = lazy(async () => ({ default: (await import("./pages/payment_statuses/list")).PaymentStatusList }));
const PaymentStatusCreate = lazy(async () => ({ default: (await import("./pages/payment_statuses/create")).PaymentStatusCreate }));
const PaymentStatusEdit = lazy(async () => ({ default: (await import("./pages/payment_statuses/edit")).PaymentStatusEdit }));
const PaymentStatusShow = lazy(async () => ({ default: (await import("./pages/payment_statuses/show")).PaymentStatusShow }));

const PaymentTypeList = lazy(async () => ({ default: (await import("./pages/payment_types/list")).PaymentTypeList }));
const PaymentTypeCreate = lazy(async () => ({ default: (await import("./pages/payment_types/create")).PaymentTypeCreate }));
const PaymentTypeEdit = lazy(async () => ({ default: (await import("./pages/payment_types/edit")).PaymentTypeEdit }));
const PaymentTypeShow = lazy(async () => ({ default: (await import("./pages/payment_types/show")).PaymentTypeShow }));

const PaymentsPage = lazy(async () => ({ default: (await import("./pages/payments/PaymentsPage")).PaymentsPage }));
const PaymentCreate = lazy(async () => ({ default: (await import("./pages/payments/create")).PaymentCreate }));
const PaymentEdit = lazy(async () => ({ default: (await import("./pages/payments/edit")).PaymentEdit }));
const PaymentShow = lazy(async () => ({ default: (await import("./pages/payments/show")).PaymentShow }));

const UnitList = lazy(async () => ({ default: (await import("./pages/units/list")).UnitList }));
const UnitCreate = lazy(async () => ({ default: (await import("./pages/units/create")).UnitCreate }));
const UnitEdit = lazy(async () => ({ default: (await import("./pages/units/edit")).UnitEdit }));
const UnitShow = lazy(async () => ({ default: (await import("./pages/units/show")).UnitShow }));

const RequisitionStatusList = lazy(async () => ({ default: (await import("./pages/requisition_statuses/list")).RequisitionStatusList }));
const RequisitionStatusCreate = lazy(async () => ({ default: (await import("./pages/requisition_statuses/create")).RequisitionStatusCreate }));
const RequisitionStatusEdit = lazy(async () => ({ default: (await import("./pages/requisition_statuses/edit")).RequisitionStatusEdit }));
const RequisitionStatusShow = lazy(async () => ({ default: (await import("./pages/requisition_statuses/show")).RequisitionStatusShow }));

const MovementStatusList = lazy(async () => ({ default: (await import("./pages/movements_statuses/list")).MovementStatusList }));
const MovementStatusCreate = lazy(async () => ({ default: (await import("./pages/movements_statuses/create")).MovementStatusCreate }));
const MovementStatusEdit = lazy(async () => ({ default: (await import("./pages/movements_statuses/edit")).MovementStatusEdit }));
const MovementStatusShow = lazy(async () => ({ default: (await import("./pages/movements_statuses/show")).MovementStatusShow }));

const MaterialTransactionTypeList = lazy(async () => ({ default: (await import("./pages/material_transaction_types/list")).MaterialTransactionTypeList }));
const MaterialTransactionTypeCreate = lazy(async () => ({ default: (await import("./pages/material_transaction_types/create")).MaterialTransactionTypeCreate }));
const MaterialTransactionTypeEdit = lazy(async () => ({ default: (await import("./pages/material_transaction_types/edit")).MaterialTransactionTypeEdit }));
const MaterialTransactionTypeShow = lazy(async () => ({ default: (await import("./pages/material_transaction_types/show")).MaterialTransactionTypeShow }));

const TransactionDirectionList = lazy(async () => ({ default: (await import("./pages/transaction_direction/list")).TransactionDirectionList }));
const TransactionDirectionCreate = lazy(async () => ({ default: (await import("./pages/transaction_direction/create")).TransactionDirectionCreate }));
const TransactionDirectionEdit = lazy(async () => ({ default: (await import("./pages/transaction_direction/edit")).TransactionDirectionEdit }));
const TransactionDirectionShow = lazy(async () => ({ default: (await import("./pages/transaction_direction/show")).TransactionDirectionShow }));

const ProductionStatusList = lazy(async () => ({ default: (await import("./pages/production_statuses/list")).ProductionStatusList }));
const ProductionStatusCreate = lazy(async () => ({ default: (await import("./pages/production_statuses/create")).ProductionStatusCreate }));
const ProductionStatusEdit = lazy(async () => ({ default: (await import("./pages/production_statuses/edit")).ProductionStatusEdit }));
const ProductionStatusShow = lazy(async () => ({ default: (await import("./pages/production_statuses/show")).ProductionStatusShow }));

const ResourceRequirementStatusList = lazy(async () => ({ default: (await import("./pages/resource_requirements_statuses/list")).ResourceRequirementStatusList }));
const ResourceRequirementStatusCreate = lazy(async () => ({ default: (await import("./pages/resource_requirements_statuses/create")).ResourceRequirementStatusCreate }));
const ResourceRequirementStatusEdit = lazy(async () => ({ default: (await import("./pages/resource_requirements_statuses/edit")).ResourceRequirementStatusEdit }));
const ResourceRequirementStatusShow = lazy(async () => ({ default: (await import("./pages/resource_requirements_statuses/show")).ResourceRequirementStatusShow }));

const EmployeeList = lazy(async () => ({ default: (await import("./pages/employees/list")).EmployeeList }));
const EmployeeCreate = lazy(async () => ({ default: (await import("./pages/employees/create")).EmployeeCreate }));
const EmployeeEdit = lazy(async () => ({ default: (await import("./pages/employees/edit")).EmployeeEdit }));
const EmployeeShow = lazy(async () => ({ default: (await import("./pages/employees/show")).EmployeeShow }));

const UserList = lazy(async () => ({ default: (await import("./pages/users/list")).UserList }));
const UserCreate = lazy(async () => ({ default: (await import("./pages/users/create")).UserCreate }));
const UserEdit = lazy(async () => ({ default: (await import("./pages/users/edit")).UserEdit }));
const UserShow = lazy(async () => ({ default: (await import("./pages/users/show")).UserShow }));

const WorkshopList = lazy(async () => ({ default: (await import("./pages/workshops/list")).WorkshopList }));
const WorkshopCreate = lazy(async () => ({ default: (await import("./pages/workshops/create")).WorkshopCreate }));
const WorkshopEdit = lazy(async () => ({ default: (await import("./pages/workshops/edit")).WorkshopEdit }));
const WorkshopShow = lazy(async () => ({ default: (await import("./pages/workshops/show")).WorkshopShow }));

const WorkCenterList = lazy(async () => ({ default: (await import("./pages/work_centers/list")).WorkCenterList }));
const WorkCenterCreate = lazy(async () => ({ default: (await import("./pages/work_centers/create")).WorkCenterCreate }));
const WorkCenterEdit = lazy(async () => ({ default: (await import("./pages/work_centers/edit")).WorkCenterEdit }));
const WorkCenterShow = lazy(async () => ({ default: (await import("./pages/work_centers/show")).WorkCenterShow }));

const OrderWorkshopList = lazy(async () => ({ default: (await import("./pages/order_workshops/list")).OrderWorkshopList }));
const OrderWorkshopCreate = lazy(async () => ({ default: (await import("./pages/order_workshops/create")).OrderWorkshopCreate }));
const OrderWorkshopEdit = lazy(async () => ({ default: (await import("./pages/order_workshops/edit")).OrderWorkshopEdit }));
const OrderWorkshopShow = lazy(async () => ({ default: (await import("./pages/order_workshops/show")).OrderWorkshopShow }));

const ResourceRequirementsPage = lazy(async () => ({ default: (await import("./pages/order_resource_requirements/ResourceRequirementsPage")).ResourceRequirementsPage }));
const OrderResourceRequirementShow = lazy(async () => ({ default: (await import("./pages/order_resource_requirements/show")).OrderResourceRequirementShow }));

const OnecPurchaseDocumentList = lazy(async () => ({ default: (await import("./pages/onec_purchase_documents/list")).OnecPurchaseDocumentList }));
const OnecPurchaseDocumentShow = lazy(async () => ({ default: (await import("./pages/onec_purchase_documents/show")).OnecPurchaseDocumentShow }));
const FilmInventoryPage = lazy(async () => ({ default: (await import("./pages/inventory/FilmInventoryPage")).FilmInventoryPage }));
const WarehousesPage = lazy(async () => ({ default: (await import("./pages/inventory/WarehousesPage")).WarehousesPage }));

// clients_analytics and payments_analytics each export two named components from one module.
const ClientsAnalyticsList = lazy(async () => ({ default: (await import("./pages/clients_analytics")).ClientsAnalyticsList }));
const ClientsAnalyticsShow = lazy(async () => ({ default: (await import("./pages/clients_analytics")).ClientsAnalyticsShow }));
const PaymentsAnalyticsList = lazy(async () => ({ default: (await import("./pages/payments_analytics")).PaymentsAnalyticsList }));
const PaymentsAnalyticsShow = lazy(async () => ({ default: (await import("./pages/payments_analytics")).PaymentsAnalyticsShow }));

const AuditList = lazy(async () => ({ default: (await import("./pages/audit/list")).AuditList }));
const InboundSignalsList = lazy(async () => ({ default: (await import("./pages/inbound-signals/list")).InboundSignalsList }));

const SheetMaterialList = lazy(async () => ({ default: (await import('./pages/sheet-materials/list')).SheetMaterialList }));
const SheetMaterialCreate = lazy(async () => ({ default: (await import('./pages/sheet-materials/create')).SheetMaterialCreate }));
const SheetMaterialEdit = lazy(async () => ({ default: (await import('./pages/sheet-materials/edit')).SheetMaterialEdit }));
const SheetMaterialShow = lazy(async () => ({ default: (await import('./pages/sheet-materials/show')).SheetMaterialShow }));

const API_URL = import.meta.env.VITE_HASURA_GRAPHQL_URL as string;
const MDF_PREFETCH_COOLDOWN_MS = 25_000;

function mdfDefaultDateRange(now = new Date(), urlPeriod?: ReturnType<typeof parseMdfBoardPeriod>): {
  dateFrom: string; dateTo: string; operationalWindow: 'two_months';
} {
  const dateTo = formatLocalDate(now);
  // the page's opening rule; a month until the user picks a period
  const days = mdfBoardPeriodDays(
    mdfOpeningPeriod(readMdfBoardPeriod(authSession.getUser()?.id), urlPeriod, false) ?? '1m');
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1));
  return { dateFrom: formatLocalDate(from), dateTo, operationalWindow: 'two_months' };
}

/** The board's first-load range when the current URL is a plain opening of the board for today (a reload keeps the
 * board's own `?flow=…&date=…&period=…`); null for a focused card or another day — the page reads those itself. */
function mdfBoardOpenRange(location: Location, now = new Date()): ReturnType<typeof mdfDefaultDateRange> | null {
  if (location.pathname !== '/mdf-work-board') return null;
  const params = new URLSearchParams(location.search);
  if (params.has('cardKind') || params.has('cardId') || params.get('plannedToday') === '1') return null;
  const date = params.get('date');
  if (date && date !== formatLocalDate(now)) return null;
  return mdfDefaultDateRange(now, parseMdfBoardPeriod(params.get('period')));
}

/** Reads the board's start snapshot for the current session; the page takes it over when it opens. */
async function loadMdfBoardSnapshot(range: ReturnType<typeof mdfDefaultDateRange>): Promise<void> {
  prefetchMdfBoardOpen({ dateTo: range.dateTo, displayFrom: range.dateFrom });
  const sessionGeneration = authSession.getSessionGeneration();
  const [module, response] = await Promise.all([loadOrderStatusBoardModule(), cncTelegramApi.prefetchToday(range)]);
  const stored = await module.prefetchMdfOrderStatusBoard(response, range.dateFrom, sessionGeneration);
  if (stored) markMdfBoardSnapshotReady();
}

function formatLocalDate(value: Date): string {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export interface AppProps {
  initialUiVariant?: UiVariant;
}

const PermissionRoute = ({
  permission,
  children,
}: {
  permission: PermissionName;
  children: ReactNode;
}) => {
  if (!featureFlags.useBackendPermissions || can(permission)) {
    return <>{children}</>;
  }
  return <Navigate to="/orders" replace />;
};

const FinancialRoute = ({ children }: { children: ReactNode }) => {
  const { canViewFinancials, isLoading } = useOrderFinancialVisibility();
  if (isLoading) return <div style={{ display: 'grid', minHeight: 160, placeItems: 'center' }}><Spin /></div>;
  if (canViewFinancials) return <>{children}</>;
  return <Navigate to="/orders" replace />;
};

const App = ({ initialUiVariant = resolveUiVariant(getLoadedRuntimeConfig()?.ui) }: AppProps) => (
  <UiVariantProvider initialVariant={initialUiVariant}>
    <AppThemeProvider>
      <ThemedApp />
    </AppThemeProvider>
  </UiVariantProvider>
);

const ThemedApp = () => {
  const { mode, uiSize } = useAppTheme();
  const { variant } = useUiVariant();

  // Configure notifications globally
  useEffect(() => {
    notification.config({
      placement: 'bottomRight',
      duration: 2, // 2 seconds instead of default 4.5
      maxCount: 3, // Limit visible notifications
    });
  }, []);

  useEffect(() => {
    if (!featureFlags.orderStatusBoard || !featureFlags.cncTelegram) return;
    // MDF is a primary workspace route. Warm its existing lazy chunk while the
    // shell/auth/calendar settle so navigation does not wait for module fetch
    // and evaluation after the operator clicks the menu item.
    void loadOrderStatusBoardModule();
  }, []);

  useEffect(() => {
    if (!featureFlags.orderStatusBoard || !featureFlags.cncTelegram) return undefined;
    // Direct open of the board (reload, bookmark): its reads start once the session is known instead of after the
    // workspace shell and the page mount; the page takes them over (same queries as its default first load).
    if (!mdfBoardOpenRange(window.location)) return undefined;
    let started = false;
    const start = () => {
      if (started || !authSession.getAccessToken() || !authSession.getUser()) return;
      started = true;
      const range = mdfBoardOpenRange(window.location);
      if (range) void loadMdfBoardSnapshot(range).catch(() => undefined);
    };
    const unsubscribe = authSession.subscribe(start);
    start();
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!featureFlags.orderStatusBoard || !featureFlags.cncTelegram) return;
    let warming = false;
    let lastWarmStartedAt = 0;
    let warmingGeneration = -1;
    let warmRun = 0;
    /** Warms the board's first view (engine mode and snapshot, today, order board); false when a guard declined. */
    const warmMdfData = (): boolean => {
      if (!authSession.getAccessToken() || !authSession.getUser()) return false;
      if (document.visibilityState !== 'visible') return false;
      if (window.location.pathname === '/mdf-work-board') return false;
      const now = Date.now();
      const sessionGeneration = authSession.getSessionGeneration();
      // busy/cooldown belong to one auth session: a new sign-in warms at once
      if (warmingGeneration === sessionGeneration
        && (warming || now - lastWarmStartedAt < MDF_PREFETCH_COOLDOWN_MS)) return false;
      const run = ++warmRun;
      warming = true;
      warmingGeneration = sessionGeneration;
      lastWarmStartedAt = now;
      void loadMdfBoardSnapshot(mdfDefaultDateRange())
        .catch(() => {
          if (run === warmRun) lastWarmStartedAt = 0;
        })
        .finally(() => {
          if (run === warmRun) warming = false;
        });
      return true;
    };
    const warmOnMenuIntent = () => { warmMdfData(); };
    window.addEventListener(MDF_BOARD_PREFETCH_EVENT, warmOnMenuIntent);
    // A user who opened the board within the last days gets it warmed right after sign-in, whatever screen the app
    // opens on: once its snapshot is ready the persistent host mounts it in the background, so the first click on the
    // board shows it at once.
    // Once per sign-in (user and auth session generation: a re-login without a page reload warms again); marked only
    // when the warm-up really started.
    let warmedSignIn: string | null = null;
    const warmForHabitualUser = () => {
      const user = authSession.getUser();
      if (!user || !authSession.getAccessToken()) return;
      const signIn = `${String(user.id)}|${authSession.getSessionGeneration()}`;
      if (warmedSignIn === signIn) return;
      if (!mdfBoardOpenedRecently(user.id)) return;
      if (warmMdfData()) warmedSignIn = signIn;
    };
    const unsubscribe = authSession.subscribe(warmForHabitualUser);
    warmForHabitualUser();
    return () => {
      unsubscribe();
      window.removeEventListener(MDF_BOARD_PREFETCH_EVENT, warmOnMenuIntent);
    };
  }, []);

  return (
    <ErrorBoundary>
      <BrowserRouter>
        <AppActivityCoordinatorBridge />
        <PerformanceRumBridge />
        <RefineKbarProvider>
          <ConfigProvider
            locale={ruRU}
            componentSize={uiSize === 'small' ? 'small' : undefined}
            theme={{
              algorithm: mode === "dark" ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
              ...(isModernUiVariant(variant)
                ? getModernUiTheme(mode, variant)
                : {
                    token: {
                      colorPrimary: "#1677ff",
                      borderRadius: 6,
                    },
                  }),
            }}
          >
            <WarningNotificationBridge />
            <AuthSessionExpiryBridge />
            <Refine
              dataProvider={dataProvider(API_URL)}
              notificationProvider={createNotificationProvider()}
              routerProvider={routerProvider}
              authProvider={authProvider}
              i18nProvider={i18nProvider}
              resources={[
                {
                  name: "orders_view",
                  list: "/orders",
                  edit: "/orders/edit/:id",
                  show: "/orders/show/:id",
                  meta: {
                    idColumnName: "order_id",
                    label: "Заказы",
                  },
                },
                ...(featureFlags.useBackendOrdersRead
                  ? [{
                      name: "orders-trash",
                      list: "/orders/trash",
                      meta: {
                        label: "Корзина",
                      },
                    }]
                  : []),
                {
                  name: "calendar",
                  list: "/calendar",
                  meta: {
                    label: "Календарь",
                  },
                },
                ...(featureFlags.orderStatusBoard
                  ? [{
                      name: "order-status-board",
                      list: "/order-status-board",
                      meta: {
                        label: "Доски статусов",
                      },
                    }]
                  : []),
                ...(featureFlags.orderStatusBoard && featureFlags.cncTelegram
                  ? [{
                      name: "mdf-work-board",
                      list: "/mdf-work-board",
                      meta: {
                        label: "МДФ-работы",
                      },
                    }]
                  : []),
                ...(featureFlags.useBackendGroups
                  ? [
                      {
                        name: "groups",
                        list: "/groups",
                        meta: {
                          idColumnName: "id",
                          label: "Группы",
                        },
                      },
                    ]
                  : []),
                ...(featureFlags.projects
                  ? [
                      {
                        name: "projects",
                        list: "/projects",
                        show: "/projects/show/:id",
                        meta: {
                          idColumnName: "projectId",
                          label: "Проекты",
                        },
                      },
                    ]
                  : []),
                { name: 'cad', list: '/cad', meta: { label: 'CAD' } },
                ...(featureFlags.inventory && can('inventory.view')
                  ? [
                      { name: 'film-inventory', list: '/inventory/films', meta: { label: 'Остатки на складах' } },
                      { name: 'inventory-warehouses', list: '/inventory/warehouses', meta: { label: 'Справочник складов' } },
                    ]
                  : []),
                ...(featureFlags.useBackendCut
                  ? [
                      {
                        name: "cut-jobs",
                        list: "/cut",
                        meta: {
                          label: "Раскрой",
                        },
                      },
                    ]
                  : []),
                ...(featureFlags.bazisCut
                  ? [
                      {
                        name: "bazis-cut-sets",
                        list: "/bazis-cut",
                        show: "/bazis-cut/:id",
                        meta: { label: "Базис-раскрой" },
                      },
                    ]
                  : []),
                ...(featureFlags.useBackendBazis
                  ? [
                      {
                        name: "bazis",
                        list: "/bazis",
                        meta: {
                          label: "XML Базиса",
                        },
                      },
                    ]
                  : []),
                ...(featureFlags.labels
                  ? [
                      {
                        name: "scan",
                        list: "/scan",
                        meta: {
                          label: "Сканер бирок",
                        },
                      },
                    ]
                  : []),
                {
                  name: "materials",
                  list: "/materials",
                  create: "/materials/create",
                  edit: "/materials/edit/:id",
                  show: "/materials/show/:id",
                  meta: { idColumnName: "material_id", label: "Материалы" },
                },
                {
                  name: "sheet_material_types",
                  list: "/sheet-material-types",
                  create: "/sheet-material-types/create",
                  edit: "/sheet-material-types/edit/:id",
                  show: "/sheet-material-types/show/:id",
                  meta: { idColumnName: "sheet_material_type_id", label: "Листовые материалы" },
                },
                {
                  name: "milling_types",
                  list: "/milling-types",
                  create: "/milling-types/create",
                  edit: "/milling-types/edit/:id",
                  show: "/milling-types/show/:id",
                  meta: {
                    idColumnName: "milling_type_id",
                    label: "Типы фрезеровок",
                  },
                },
                {
                  name: "extra_resources",
                  list: "/extra-resources",
                  meta: {
                    label: "Доп. ресурсы",
                  },
                },
                { name: "catalog_items", list: "/catalog-items", meta: { label: "Товары и услуги" } },
                {
                  name: "films",
                  list: "/films",
                  create: "/films/create",
                  edit: "/films/edit/:id",
                  show: "/films/show/:id",
                  meta: { idColumnName: "film_id", label: "Плёнки" },
                },
                {
                  name: "clients",
                  list: "/clients",
                  create: "/clients/create",
                  edit: "/clients/edit/:id",
                  show: "/clients/show/:id",
                  meta: { idColumnName: "client_id", label: "Клиенты" },
                },
                {
                  name: "bazis_saw_orders",
                  list: "/bazis-saw-orders",
                  show: "/bazis-saw-orders/show/:id",
                  meta: { idColumnName: "order_id", label: "Заказы Базис-распила" },
                },
                {
                  name: "ldsp_board",
                  list: "/ldsp-work-board",
                  meta: { idColumnName: "orderId", label: "ЛДСП-работы" },
                },
                {
                  name: "label_print",
                  list: "/label-print",
                  meta: { idColumnName: "event_id", label: "Печать бирок" },
                },
                ...(isMessengerActive()
                  ? [{
                      name: "messenger",
                      list: "/messenger",
                      meta: { label: "Чат" },
                    }]
                  : []),
                {
                  name: "task_board",
                  list: "/task-board",
                  meta: { label: "Доска задач" },
                },
                {
                  name: "client_contacts",
                  list: "/client-contacts",
                  meta: { idColumnName: "client_id", label: "Контакты клиентов" },
                },
                {
                  name: "bitrix24_incoming_requests",
                  list: "/bitrix24/incoming-requests",
                  meta: { idColumnName: "request_id", label: "Входящие заявки Bitrix" },
                },
                {
                  name: "clients_analytics_view",
                  list: "/clients-analytics",
                  show: "/clients-analytics/show/:id",
                  meta: { idColumnName: "client_id", label: "+Клиенты" },
                },
                {
                  name: "edge_types",
                  list: "/edge-types",
                  create: "/edge-types/create",
                  edit: "/edge-types/edit/:id",
                  show: "/edge-types/show/:id",
                  meta: { idColumnName: "edge_type_id", label: "Типы обката" },
                },
                {
                  name: "vendors",
                  list: "/vendors",
                  create: "/vendors/create",
                  edit: "/vendors/edit/:id",
                  show: "/vendors/show/:id",
                  meta: { idColumnName: "vendor_id", label: "Производители" },
                },
                {
                  name: "suppliers",
                  list: "/suppliers",
                  create: "/suppliers/create",
                  edit: "/suppliers/edit/:id",
                  show: "/suppliers/show/:id",
                  meta: { idColumnName: "supplier_id", label: "Поставщики" },
                },
                {
                  name: "film_types",
                  list: "/film-types",
                  create: "/film-types/create",
                  edit: "/film-types/edit/:id",
                  show: "/film-types/show/:id",
                  meta: { idColumnName: "film_type_id", label: "Типы плёнки" },
                },
                {
                  name: "material_types",
                  list: "/material-types",
                  create: "/material-types/create",
                  edit: "/material-types/edit/:id",
                  show: "/material-types/show/:id",
                  meta: {
                    idColumnName: "material_type_id",
                    label: "Типы материалов",
                  },
                },
                {
                  name: "order_statuses",
                  list: "/order-statuses",
                  create: "/order-statuses/create",
                  edit: "/order-statuses/edit/:id",
                  show: "/order-statuses/show/:id",
                  meta: { idColumnName: "order_status_id", label: "Статусы заказов" },
                },
                {
                  name: "payment_statuses",
                  list: "/payment-statuses",
                  create: "/payment-statuses/create",
                  edit: "/payment-statuses/edit/:id",
                  show: "/payment-statuses/show/:id",
                  meta: {
                    idColumnName: "payment_status_id",
                    label: "Статусы платежей",
                  },
                },
                {
                  name: "payment_types",
                  list: "/payment-types",
                  create: "/payment-types/create",
                  edit: "/payment-types/edit/:id",
                  show: "/payment-types/show/:id",
                  meta: { idColumnName: "type_paid_id", label: "Типы оплаты" },
                },
                {
                  name: "payments",
                  list: "/payments",
                  create: "/payments/create",
                  edit: "/payments/edit/:id",
                  show: "/payments/show/:id",
                  meta: { idColumnName: "payment_id", label: "Платежи" },
                },
                {
                  name: "payments_view",
                  list: "/payments-analytics",
                  show: "/payments-analytics/show/:id",
                  meta: { idColumnName: "payment_id", label: "+Платежи" },
                },
                {
                  name: "units",
                  list: "/units",
                  create: "/units/create",
                  edit: "/units/edit/:id",
                  show: "/units/show/:id",
                  meta: { idColumnName: "unit_id", label: "Единицы измерения" },
                },
                {
                  name: "requisition_statuses",
                  list: "/requisition-statuses",
                  create: "/requisition-statuses/create",
                  edit: "/requisition-statuses/edit/:id",
                  show: "/requisition-statuses/show/:id",
                  meta: {
                    idColumnName: "requisition_status_id",
                    label: "Статусы заявок на закупку",
                  },
                },
                {
                  name: "movements_statuses",
                  list: "/movements-statuses",
                  create: "/movements-statuses/create",
                  edit: "/movements-statuses/edit/:id",
                  show: "/movements-statuses/show/:id",
                  meta: {
                    idColumnName: "movement_status_id",
                    label: "Статусы перемещений",
                  },
                },
                {
                  name: "material_transaction_types",
                  list: "/material-transaction-types",
                  create: "/material-transaction-types/create",
                  edit: "/material-transaction-types/edit/:id",
                  show: "/material-transaction-types/show/:id",
                  meta: {
                    idColumnName: "transaction_type_id",
                    label: "Типы операций с материалами",
                  },
                },
                {
                  name: "transaction_direction",
                  list: "/transaction-direction",
                  create: "/transaction-direction/create",
                  edit: "/transaction-direction/edit/:id",
                  show: "/transaction-direction/show/:id",
                  meta: {
                    idColumnName: "direction_type_id",
                    label: "Направления движения",
                  },
                },
                {
                  name: "production_statuses",
                  list: "/production-statuses",
                  create: "/production-statuses/create",
                  edit: "/production-statuses/edit/:id",
                  show: "/production-statuses/show/:id",
                  meta: {
                    idColumnName: "production_status_id",
                    label: "Статусы производства",
                  },
                },
                {
                  name: "resource_requirements_statuses",
                  list: "/resource-requirements-statuses",
                  create: "/resource-requirements-statuses/create",
                  edit: "/resource-requirements-statuses/edit/:id",
                  show: "/resource-requirements-statuses/show/:id",
                  meta: {
                    idColumnName: "requirement_status_id",
                    label: "Статусы потребности в ресурсах",
                  },
                },
                {
                  name: "employees",
                  list: "/employees",
                  create: "/employees/create",
                  edit: "/employees/edit/:id",
                  show: "/employees/show/:id",
                  meta: { idColumnName: "employee_id", label: "Сотрудники" },
                },
                {
                  name: "users",
                  list: "/users",
                  create: "/users/create",
                  edit: "/users/edit/:id",
                  show: "/users/show/:id",
                  meta: { idColumnName: "user_id", label: "Пользователи" },
                },
                {
                  name: "workshops",
                  list: "/workshops",
                  create: "/workshops/create",
                  edit: "/workshops/edit/:id",
                  show: "/workshops/show/:id",
                  meta: { idColumnName: "workshop_id", label: "Цеха" },
                },
                {
                  name: "work_centers",
                  list: "/work-centers",
                  create: "/work-centers/create",
                  edit: "/work-centers/edit/:id",
                  show: "/work-centers/show/:id",
                  meta: { idColumnName: "workcenter_id", label: "Участки цехов" },
                },
                {
                  name: "order_workshops",
                  list: "/order-workshops",
                  create: "/order-workshops/create",
                  edit: "/order-workshops/edit/:id",
                  show: "/order-workshops/show/:id",
                  meta: { idColumnName: "order_workshop_id", label: "Order Workshops" },
                },
                {
                  name: "order_resource_requirements",
                  list: "/order-resource-requirements",
                  show: "/order-resource-requirements/show/:orderId",
                  meta: { idColumnName: "orderId", label: "Потребности заказов в ресурсах" },
                },
                {
                  name: "onec_purchase_documents",
                  list: "/procurement/onec-documents",
                  show: "/procurement/onec-documents/show/:documentId",
                  meta: { idColumnName: "documentId", label: "Документы 1С" },
                },
                {
                  name: "order_doweling_links",
                  meta: { idColumnName: "order_doweling_link_id" },
                },
                {
                  name: "doweling_orders_view",
                  list: "/doweling-orders",
                  edit: "/doweling-orders/edit/:id",
                  show: "/doweling-orders/show/:id",
                  meta: { idColumnName: "doweling_order_id", label: "Базис-проекты" },
                },
                {
                  name: "doweling_orders",
                  meta: { idColumnName: "doweling_order_id" },
                },
                {
                  name: "configuration",
                  list: "/configuration",
                  meta: { label: "Конфигурация" },
                },
                {
                  name: "audit",
                  list: "/audit",
                  meta: { label: "Журналы" },
                },
                ...(featureFlags.useBackendOnec
                  ? [
                      {
                        name: "onec",
                        list: "/onec",
                        meta: {
                          label: "Интеграция 1С",
                        },
                      },
                    ]
                  : []),
                { name: "integrations", list: "/integrations", meta: { label: "Интеграции" } },
                { name: "inbound-signals", list: "/inbound-signals", meta: { label: "Входящие сигналы" } },
              ]}
              options={{
                syncWithLocation: true,
                // The workspace tab dirty registry owns unsaved-changes handling
                // (single beforeunload + close-confirm). Disable Refine's per-form prompt.
                warnWhenUnsavedChanges: false,
                disableTelemetry: true,
                useNewQueryKeys: true,
                reactQuery: appRefineReactQueryOptions,
              }}
            >
              <OrderPrimaryRouteLoader />
              <Routes>
                <Route
                  element={
                    <Authenticated
                      key="authenticated-routes"
                      fallback={<CatchAllNavigate to="/login" />}
                    >
                      <MessengerDock />
                      <BalloonCenterProvider>
                        <WhatsAppSendsProvider>
                          <VariantWorkspaceLayout />
                        </WhatsAppSendsProvider>
                      </BalloonCenterProvider>
                    </Authenticated>
                  }
                >
                  <Route
                    index
                    element={<DefaultRootRedirect />}
                  />
                  <Route path="/orders" >
                    <Route
                      index
                      element={(
                        <OrderPrimaryRouteGate>
                          <OrderList />
                        </OrderPrimaryRouteGate>
                      )}
                    />
                    <Route
                      path="create"
                      element={(
                        <PermissionRoute permission="orders.create">
                          <OrderCreate />
                        </PermissionRoute>
                      )}
                    />
                    <Route
                      path="edit/:id"
                      element={(
                        <PermissionRoute permission="orders.update">
                          <OrderPrimaryRouteGate>
                            <OrderEdit />
                          </OrderPrimaryRouteGate>
                        </PermissionRoute>
                      )}
                    />
                    <Route
                      path="trash"
                      element={(
                        <PermissionRoute permission="orders.delete">
                          <OrderTrash />
                        </PermissionRoute>
                      )}
                    />
                    <Route
                      path="show/:id"
                      element={(
                        <OrderPrimaryRouteGate>
                          <OrderShow />
                        </OrderPrimaryRouteGate>
                      )}
                    />
                  </Route>
                  <Route path="/calendar" >
                    <Route index element={<CalendarList />} />
                  </Route>
                  {featureFlags.orderStatusBoard && (
                    <Route path="/order-status-board">
                      <Route index element={<OrderStatusBoardPage />} />
                    </Route>
                  )}
                  {featureFlags.orderStatusBoard && featureFlags.cncTelegram && (
                    <Route path="/mdf-work-board">
                      <Route index element={null} />
                    </Route>
                  )}
                  {featureFlags.useBackendGroups && (
                    <Route path="/groups">
                      <Route index element={<GroupsPage />} />
                    </Route>
                  )}
                  {featureFlags.projects && (
                    <Route path="/projects">
                      <Route index element={<ProjectsList />} />
                      <Route path="show/:id" element={<ProjectShow />} />
                    </Route>
                  )}
                  {featureFlags.useBackendCut && (
                    <Route path="/cut">
                      <Route index element={<CutPage />} />
                    </Route>
                  )}
                  <Route path="/cad" element={<CadPage />} />
                  <Route path="/cad/orders/:orderId" element={<CadPage />} />
                  {featureFlags.bazisCut && (
                    <Route path="/bazis-cut">
                      <Route index element={<BazisCutListPage />} />
                      <Route path=":id" element={<BazisCutSetPage />} />
                    </Route>
                  )}
                  {featureFlags.useBackendBazis && (
                    <Route path="/bazis">
                      <Route index element={<BazisPage />} />
                      <Route path="projects/:bazisProjectId" element={<BazisProjectViewPage />} />
                    </Route>
                  )}
                  {featureFlags.labels && (
                    <Route path="/scan">
                      <Route index element={<ScanPage />} />
                    </Route>
                  )}
                  <Route path="/doweling-orders" >
                    <Route index element={<DowelOrderList />} />
                    <Route path="edit/:id" element={<DowelOrderEdit />} />
                    <Route path="show/:id" element={<DowelOrderShow />} />
                  </Route>
                  <Route path="/materials" >
                    <Route index element={<MaterialList />} />
                    <Route path="create" element={<MaterialCreate />} />
                    <Route path="edit/:id" element={<MaterialEdit />} />
                    <Route path="show/:id" element={<MaterialShow />} />
                  </Route>
                  <Route path="/sheet-material-types" >
                    <Route index element={<SheetMaterialList />} />
                    <Route path="create" element={<SheetMaterialCreate />} />
                    <Route path="edit/:id" element={<SheetMaterialEdit />} />
                    <Route path="show/:id" element={<SheetMaterialShow />} />
                  </Route>
                  <Route path="/milling-types" >
                    <Route index element={<MillingTypeList />} />
                    <Route path="create" element={<MillingTypeCreate />} />
                    <Route path="edit/:id" element={<MillingTypeEdit />} />
                    <Route path="show/:id" element={<MillingTypeShow />} />
                  </Route>
                  <Route path="/extra-resources" >
                    <Route index element={<ExtraResourcesList />} />
                  </Route>
                  <Route path="/catalog-items" element={<CatalogItemsList />} />
                  <Route path="/films" >
                    <Route index element={<FilmList />} />
                    <Route path="create" element={<FilmCreate />} />
                    <Route path="edit/:id" element={<FilmEdit />} />
                    <Route path="show/:id" element={<FilmShow />} />
                    <Route path="catalog-import" element={<CatalogImportPage />} />
                    <Route path="catalog-import/:id" element={<CatalogImportPage />} />
                  </Route>
                  <Route path="/inventory/films" element={featureFlags.inventory ? <PermissionRoute permission="inventory.view"><FilmInventoryPage /></PermissionRoute> : <Navigate to="/orders" replace />} />
                  <Route path="/inventory/warehouses" element={featureFlags.inventory ? <PermissionRoute permission="inventory.view"><WarehousesPage /></PermissionRoute> : <Navigate to="/orders" replace />} />
                  <Route path="/clients" >
                    <Route index element={<ClientList />} />
                    <Route path="create" element={<ClientCreate />} />
                    <Route path="edit/:id" element={<ClientEdit />} />
                    <Route path="show/:id" element={<ClientShow />} />
                  </Route>
                  <Route path="/bazis-saw-orders" element={<PermissionRoute permission="bazis_saw_orders.view"><BazisSawOrdersPage /></PermissionRoute>} />
                  <Route path="/bazis-saw-orders/show/:id" element={<PermissionRoute permission="bazis_saw_orders.view"><BazisSawOrderPage /></PermissionRoute>} />
                  <Route path="/ldsp-work-board" element={<PermissionRoute permission="ldsp_board.view"><LdspBoardPage /></PermissionRoute>} />
                  <Route path="/label-print" element={<PermissionRoute permission="label_print.view"><LabelPrintPage /></PermissionRoute>} />
                  <Route path="/task-board" element={<TaskBoardPage />} />
                  <Route path="/messenger" element={isMessengerActive() ? <MessengerPage /> : <Navigate to="/orders" replace />} />
                  <Route path="/client-contacts" element={<PermissionRoute permission="clients.contacts.view"><ClientContactsPage /></PermissionRoute>} />
                  <Route path="/bitrix24/incoming-requests" element={<Bitrix24IncomingRequestsPage />} />
                  <Route path="/clients-analytics" >
                    <Route index element={<ClientsAnalyticsList />} />
                    <Route path="show/:id" element={<ClientsAnalyticsShow />} />
                  </Route>
                  <Route path="/edge-types" >
                    <Route index element={<EdgeTypeList />} />
                    <Route path="create" element={<EdgeTypeCreate />} />
                    <Route path="edit/:id" element={<EdgeTypeEdit />} />
                    <Route path="show/:id" element={<EdgeTypeShow />} />
                  </Route>
                  <Route path="/vendors" >
                    <Route index element={<VendorList />} />
                    <Route path="create" element={<VendorCreate />} />
                    <Route path="edit/:id" element={<VendorEdit />} />
                    <Route path="show/:id" element={<VendorShow />} />
                  </Route>
                  <Route path="/suppliers" >
                    <Route index element={<SupplierList />} />
                    <Route path="create" element={<SupplierCreate />} />
                    <Route path="edit/:id" element={<SupplierEdit />} />
                    <Route path="show/:id" element={<SupplierShow />} />
                  </Route>
                  <Route path="/film-types" >
                    <Route index element={<FilmTypeList />} />
                    <Route path="create" element={<FilmTypeCreate />} />
                    <Route path="edit/:id" element={<FilmTypeEdit />} />
                    <Route path="show/:id" element={<FilmTypeShow />} />
                  </Route>
                  <Route path="/material-types" >
                    <Route index element={<MaterialTypeList />} />
                    <Route path="create" element={<MaterialTypeCreate />} />
                    <Route path="edit/:id" element={<MaterialTypeEdit />} />
                    <Route path="show/:id" element={<MaterialTypeShow />} />
                  </Route>
                  <Route path="/order-statuses" >
                    <Route index element={<OrderStatusList />} />
                    <Route path="create" element={<OrderStatusCreate />} />
                    <Route path="edit/:id" element={<OrderStatusEdit />} />
                    <Route path="show/:id" element={<OrderStatusShow />} />
                  </Route>
                  <Route path="/payment-statuses" >
                    <Route index element={<PaymentStatusList />} />
                    <Route path="create" element={<PaymentStatusCreate />} />
                    <Route path="edit/:id" element={<PaymentStatusEdit />} />
                    <Route path="show/:id" element={<PaymentStatusShow />} />
                  </Route>
                  <Route path="/payment-types" >
                    <Route index element={<PaymentTypeList />} />
                    <Route path="create" element={<PaymentTypeCreate />} />
                    <Route path="edit/:id" element={<PaymentTypeEdit />} />
                    <Route path="show/:id" element={<PaymentTypeShow />} />
                  </Route>
                  <Route path="/units" >
                    <Route index element={<UnitList />} />
                    <Route path="create" element={<UnitCreate />} />
                    <Route path="edit/:id" element={<UnitEdit />} />
                    <Route path="show/:id" element={<UnitShow />} />
                  </Route>
                  <Route path="/payments" element={<FinancialRoute><Outlet /></FinancialRoute>}>
                    <Route index element={<PaymentsPage />} />
                    <Route path="create" element={<PaymentCreate />} />
                    <Route path="edit/:id" element={<PaymentEdit />} />
                    <Route path="show/:id" element={<PaymentShow />} />
                  </Route>
                  {/* Аналитика платежей — для ролей с finance.analytics.view (топ-менеджер и выше), как и пункт меню. */}
                  <Route path="/payments-analytics" element={<FinancialRoute><PermissionRoute permission="finance.analytics.view"><Outlet /></PermissionRoute></FinancialRoute>}>
                    <Route index element={<PaymentsAnalyticsList />} />
                    <Route path="show/:id" element={<PaymentsAnalyticsShow />} />
                  </Route>
                  <Route path="/requisition-statuses" >
                    <Route index element={<RequisitionStatusList />} />
                    <Route path="create" element={<RequisitionStatusCreate />} />
                    <Route path="edit/:id" element={<RequisitionStatusEdit />} />
                    <Route path="show/:id" element={<RequisitionStatusShow />} />
                  </Route>
                  <Route path="/movements-statuses" >
                    <Route index element={<MovementStatusList />} />
                    <Route path="create" element={<MovementStatusCreate />} />
                    <Route path="edit/:id" element={<MovementStatusEdit />} />
                    <Route path="show/:id" element={<MovementStatusShow />} />
                  </Route>
                  <Route path="/material-transaction-types" >
                    <Route index element={<MaterialTransactionTypeList />} />
                    <Route path="create" element={<MaterialTransactionTypeCreate />} />
                    <Route path="edit/:id" element={<MaterialTransactionTypeEdit />} />
                    <Route path="show/:id" element={<MaterialTransactionTypeShow />} />
                  </Route>
                  <Route path="/transaction-direction" >
                    <Route index element={<TransactionDirectionList />} />
                    <Route path="create" element={<TransactionDirectionCreate />} />
                    <Route path="edit/:id" element={<TransactionDirectionEdit />} />
                    <Route path="show/:id" element={<TransactionDirectionShow />} />
                  </Route>
                  <Route path="/production-statuses" >
                    <Route index element={<ProductionStatusList />} />
                    <Route path="create" element={<ProductionStatusCreate />} />
                    <Route path="edit/:id" element={<ProductionStatusEdit />} />
                    <Route path="show/:id" element={<ProductionStatusShow />} />
                  </Route>
                  <Route path="/resource-requirements-statuses" >
                    <Route index element={<ResourceRequirementStatusList />} />
                    <Route path="create" element={<ResourceRequirementStatusCreate />} />
                    <Route path="edit/:id" element={<ResourceRequirementStatusEdit />} />
                    <Route path="show/:id" element={<ResourceRequirementStatusShow />} />
                  </Route>
                  <Route path="/employees" >
                    <Route index element={<EmployeeList />} />
                    <Route path="create" element={<EmployeeCreate />} />
                    <Route path="edit/:id" element={<EmployeeEdit />} />
                    <Route path="show/:id" element={<EmployeeShow />} />
                  </Route>
                  <Route path="/users" >
                    <Route index element={<UserList />} />
                    <Route path="create" element={<UserCreate />} />
                    <Route path="edit/:id" element={<UserEdit />} />
                    <Route path="show/:id" element={<UserShow />} />
                  </Route>
                  <Route path="/configuration" element={<ConfigurationPage />} />
                  <Route path="/profile" element={<ProfilePage />} />
                  <Route path="/corel-connect" element={<CorelConnection />} />
                  <Route path="/inbound-signals" element={<InboundSignalsList />} />
                  <Route path="/audit">
                    <Route index element={<AuditList />} />
                  </Route>
                  {featureFlags.useBackendOnec && (
                    <Route path="/onec" element={<OnecPage />} />
                  )}
                  <Route path="/integrations" element={<IntegrationsPage />} />
                  <Route path="/workshops" >
                    <Route index element={<WorkshopList />} />
                    <Route path="create" element={<WorkshopCreate />} />
                    <Route path="edit/:id" element={<WorkshopEdit />} />
                    <Route path="show/:id" element={<WorkshopShow />} />
                  </Route>
                  <Route path="/work-centers" >
                    <Route index element={<WorkCenterList />} />
                    <Route path="create" element={<WorkCenterCreate />} />
                    <Route path="edit/:id" element={<WorkCenterEdit />} />
                    <Route path="show/:id" element={<WorkCenterShow />} />
                  </Route>
                  <Route path="/order-workshops" >
                    <Route index element={<OrderWorkshopList />} />
                    <Route path="create" element={<OrderWorkshopCreate />} />
                    <Route path="edit/:id" element={<OrderWorkshopEdit />} />
                    <Route path="show/:id" element={<OrderWorkshopShow />} />
                  </Route>
                  <Route path="/order-resource-requirements" >
                    <Route index element={<ResourceRequirementsPage />} />
                    <Route path="show/:orderId" element={<OrderResourceRequirementShow />} />
                  </Route>
                  <Route path="/procurement/onec-documents" >
                    <Route index element={<OnecPurchaseDocumentList />} />
                    <Route path="show/:documentId" element={<OnecPurchaseDocumentShow />} />
                  </Route>
                </Route>
                <Route
                  element={<Outlet />}
                >
                  <Route path="/login" element={<LoginPage />} />
                  {/* outside <Authenticated>: the page restores the session itself and explains a missing one */}
                  <Route path="/task-board/handoff" element={<TaskBoardHandoffPage />} />
                  <Route path="/auth/workos/invite" element={<WorkosInvitationPage />} />
                  <Route path="/auth/workos/callback" element={<WorkosCallbackPage />} />
                </Route>
              </Routes>
              <RefineKbar />
            </Refine>
          </ConfigProvider>
        </RefineKbarProvider>
      </BrowserRouter>
    </ErrorBoundary>
  );
}

export default App;
