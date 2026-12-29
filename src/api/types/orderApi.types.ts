export type DateOnlyString = string;
export type IsoDateTimeString = string;

import type { EntityGroupLink } from './groupApi.types';
import type { CutDetailLastReadyJobRef } from './cutApi.types';
import type { StatusAutomationOrderRefreshSummaryDto } from './statusAutomationApi.types';

export interface SaveOrderDto {
  catalogLines?: ReturnType<typeof import('../../utils/orderCatalogLines').orderCatalogLineInput>[];
  header: SaveOrderHeaderDto;
  details: SaveOrderDetailDto[];
  hdfDetails?: SaveOrderHdfDetailDto[];
  payments: SaveOrderPaymentDto[];
  workshops: SaveOrderWorkshopDto[];
  requirements: SaveOrderRequirementDto[];
  dowelingLinks: SaveOrderDowelingLinkDto[];
  deleted: DeletedOrderChildrenDto;
  bazisImportCandidateClientKeys?: string[];
  idempotencyKey?: string;
  version?: number;
}

export interface SaveOrderResponse {
  order: OrderDto;
}

export interface OrderResponse {
  order: OrderDto;
}

export interface OrderRefreshRequest {
  version: number;
  idempotencyKey?: string;
}

export interface OrderRefreshResponse {
  order: OrderDto;
  baseVersion: number;
  version: number;
  updatedDowelingDetailIds: number[];
  statusAutomation?: StatusAutomationOrderRefreshSummaryDto;
  auditId: string | null;
  refreshedAt: IsoDateTimeString;
  requestId: string;
}

export interface OrderListResponse {
  data: OrderListItemDto[];
  pagination: Pagination;
}

export type OrderResourceDemandSortKey = 'order' | 'date' | 'sheetMaterials' | 'films';

export interface OrderResourceDemandQuery {
  page?: number;
  pageSize?: number;
  search?: string;
  dateFrom?: DateOnlyString;
  dateTo?: DateOnlyString;
  sheetMaterialTypeId?: number;
  filmId?: number;
  supplierId?: number;
  vendorId?: number;
  /** Только заказы, у которых есть хотя бы один незакупленный материал (капабилити procurement). */
  unpurchasedOnly?: boolean;
  /** Только заказы с активным распределением этого документа 1С (капабилити onecDocuments). */
  onecDocumentId?: number;
  /** Фильтр «Заказ» (до 500 id). */
  orderIds?: number[];
  /**
   * Фильтры «Дата заказа», «Листовые материалы», «Плёнка», «Поставщик» — значения через запятую (`none` — без
   * значения / без поставщика); ведущий `!` — «все, кроме» (длинный выбор передаётся дополнением).
   * У «Поставщика» в ответе остаются только материалы выбранных поставщиков.
   */
  orderDates?: string;
  sheetMaterialTypeIds?: string;
  filmIds?: string;
  supplierKeys?: string;
  /** Только заказы с готовым раскроем плёнки на ванне. */
  readyCutsOnly?: boolean;
  /** Оплата: частично или полностью / только полностью. */
  payment?: OrderResourcePaymentFilter;
  /** Сортировка по всем страницам (сервер с `capabilities.serverSort`); без неё — дата заказа, новые сверху. */
  sort?: OrderResourceDemandSortKey;
  sortOrder?: 'asc' | 'desc';
}

export type OrderResourcePaymentFilter = 'any_paid' | 'fully_paid';

/** Фильтры, которые одинаково понимают список, «по материалам», документы 1С и варианты фильтров. */
export type OrderResourceDemandFilters = Omit<OrderResourceDemandQuery, 'page' | 'pageSize'>;

export type OrderResourceKind = 'sheet_material' | 'film';
export type OrderResourceUnit = 'm2' | 'lm';
/** Откуда взято количество: готовый раскрой, площадь деталей или данных нет. */
export type OrderResourceSource = 'cut' | 'area' | 'none';

export interface OrderResourceProcurementDto {
  purchased: boolean;
  /** 0 — записи закупа ещё нет. */
  version: number;
  origin: 'manual' | 'onec' | null;
  markedAt: IsoDateTimeString | null;
  markedBy: { userId: number; name: string } | null;
  quantityAtMark: number | null;
  unitAtMark: OrderResourceUnit | null;
  /** Потребность изменилась после отметки «Закуплено». */
  changedSinceMark: boolean;
}

/** Ссылка на документ 1С, распределённый на строку потребности (фаза 3). */
export interface OrderResourceOnecDocRefDto {
  documentId: number;
  allocationId: number;
  kind: 'purchase_receipt' | 'cash_outflow' | 'bank_outflow';
  number: string;
  date: DateOnlyString;
  quantity: number | null;
  /** null без права finance.view. */
  amount: number | null;
  linkOrigin: 'auto' | 'manual' | 'suggested';
  posted: boolean;
  deletedInOnec: boolean;
  /** Состояние документа 1С (нет у старого backend). */
  documentState?: 'active' | 'conflict' | 'kind_changed' | 'missing' | 'deleted' | 'unposted' | 'line_removed';
}

export interface OrderResourceDemandLineDto {
  resourceKey: string;
  kind: OrderResourceKind;
  refId: number;
  name: string;
  /** Прежний смысл: листовой — поставщик, плёнка — производитель (у backend между migr 280 и mainSupplierName — поставщик). */
  supplierName: string | null;
  /** Основной поставщик позиции; нет у прежних backend. Читать через `lineMainSupplier`. */
  mainSupplierName?: string | null;
  /** Есть у backend с миграции 280. */
  supplierRole?: 'supplier';
  /** Ключ основного поставщика (как в фильтре «Поставщик»), `none` — не указан. Нет у прежнего backend. */
  supplierKey?: string;
  /** null — количество не посчитано (нет готового раскроя у плёнки). */
  quantity: number | null;
  unit: OrderResourceUnit;
  areaM2: number;
  detailsCount: number;
  source: OrderResourceSource;
  demandFingerprint: string;
  /** Отметка закупа есть, а материал заказу больше не нужен. */
  orphan: boolean;
  procurement: OrderResourceProcurementDto;
  /**
   * Документы 1С, распределённые на этот закуп (активные распределения).
   * Отсутствует у backend без фазы 3 (`capabilities.onecDocuments === false`).
   */
  onec?: { receipts: OrderResourceOnecDocRefDto[]; payments: OrderResourceOnecDocRefDto[] };
  /** Снять «Закуплено» нельзя: есть приход из проведённого документа 1С. */
  lockedByOnec?: boolean;
}

export interface OrderProcurementSummaryDto {
  total: number;
  purchased: number;
  orphanPurchased: number;
}

export interface OrderResourceCapabilitiesDto {
  procurement: boolean;
  byMaterial: boolean;
  cardDetails: boolean;
  onecDocuments: boolean;
  /** Вкладка «Экран снабжения»; нет в ответе старого backend → false. */
  supplyWorkspace?: boolean;
  /** Backend сам применяет фильтры заголовков, «Готовые раскрои», «Оплату», «Поставщика»; нет у старого → false. */
  serverFilters?: boolean;
  /** Сервер сортирует список по `sort`/`sortOrder` (по всем страницам). */
  serverSort?: boolean;
}

export interface OrderSheetMaterialDemandDto {
  sheetMaterialTypeId: number;
  name: string;
  totalArea: number;
  detailsCount: number;
  supplierId: number | null;
  supplierName: string | null;
}

export interface OrderFilmDemandDto {
  filmId: number;
  name: string;
  totalArea: number;
  detailsCount: number;
  linearMeters: number;
  sheets: number;
  hasCutData: boolean;
  vendorId: number | null;
  vendorName: string | null;
  /** Основной поставщик плёнки (backend с миграции 280); производитель — vendorName, справочно. */
  supplierName?: string | null;
}

export interface OrderResourceDemandDto {
  orderId: number;
  orderName: string;
  fullNumber: string;
  orderDate: DateOnlyString | null;
  projectCode: string;
  clientName: string | null;
  updatedAt: IsoDateTimeString;
  sheetMaterials: OrderSheetMaterialDemandDto[];
  films: OrderFilmDemandDto[];
  /** API v2 (capabilities-gated): единые строки потребности. Отсутствует у старого backend. */
  lines?: OrderResourceDemandLineDto[];
  procurementSummary?: OrderProcurementSummaryDto;
}

export interface OrderResourceDemandResponse {
  data: OrderResourceDemandDto[];
  pagination: Pagination;
  refreshedAt: IsoDateTimeString;
  /** Отсутствует у старого backend (до фазы 2) — FE должен рендерить только фазу 1. */
  capabilities?: OrderResourceCapabilitiesDto;
}

export interface OrderResourceDetailRefDto {
  source: 'detail' | 'hdf';
  id: number;
  detailNumber: number | null;
  name: string | null;
  heightMm: number | null;
  widthMm: number | null;
  quantity: number | null;
}

export interface OrderResourceCardLineDto extends OrderResourceDemandLineDto {
  details: OrderResourceDetailRefDto[];
}

export interface OrderResourceCardDto extends Omit<OrderResourceDemandDto, 'lines'> {
  lines: OrderResourceCardLineDto[];
}

export interface OrderResourceCardResponse {
  data: OrderResourceCardDto;
  refreshedAt: IsoDateTimeString;
  capabilities: OrderResourceCapabilitiesDto;
}

export interface OrderResourceMaterialParticipantDto {
  orderId: number;
  orderName: string;
  purchased: boolean;
  version: number;
  demandFingerprint: string;
}

export interface OrderResourceMaterialAggregateDto {
  resourceKey: string;
  kind: OrderResourceKind;
  refId: number;
  name: string;
  supplierName: string | null;
  mainSupplierName?: string | null;
  supplierRole?: 'supplier';
  unit: OrderResourceUnit;
  totalQuantity: number;
  ordersCount: number;
  detailsCount: number;
  noDataOrders: number;
  purchasedOrders: number;
  participants: OrderResourceMaterialParticipantDto[];
}

export type OrderResourceByMaterialQuery = OrderResourceDemandFilters;

export interface OrderResourceByMaterialResponse {
  data: OrderResourceMaterialAggregateDto[];
  ordersCount: number;
  refreshedAt: IsoDateTimeString;
  capabilities: OrderResourceCapabilitiesDto;
}

/**
 * Запрос списка документов 1С «Документ 1С»-фильтра: те же условия, что и
 * `GET orders/resource-demands` (без paging и без onecDocumentId) — backend
 * возвращает документы, привязанные к заказам ЭТОЙ выборки.
 */
export type OrderResourceDemandOnecDocumentsQuery = Omit<OrderResourceDemandFilters, 'onecDocumentId'>;

/** Запрос вариантов фильтров заголовков: фильтры панели, без самих фильтров заголовков. */
export type OrderResourceDemandFilterOptionsQuery = Omit<
  OrderResourceDemandFilters,
  'orderIds' | 'orderDates' | 'sheetMaterialTypeIds' | 'filmIds' | 'supplierKeys'
>;

/** Варианты фильтров заголовков по всей выборке (`GET orders/resource-demands/filter-options`). */
export interface OrderResourceDemandFilterOptionsResponse {
  orders: Array<{ orderId: number; orderName: string; projectCode: string; clientName: string | null }>;
  ordersTruncated: boolean;
  dates: DateOnlyString[];
  hasEmptyDate: boolean;
  sheetMaterials: Array<{ id: number; name: string }>;
  hasNoSheetMaterials: boolean;
  films: Array<{ id: number; name: string }>;
  hasNoFilms: boolean;
  suppliers: Array<{ key: string; name: string }>;
}

/** Документ 1С, встречающийся среди заказов текущей выборки списка потребностей. */
export interface OrderResourceDemandOnecDocumentItemDto {
  documentId: number;
  kind: 'purchase_receipt' | 'cash_outflow' | 'bank_outflow';
  number: string;
  date: DateOnlyString;
  /** Заказов текущей выборки с активным распределением этого документа. */
  ordersCount: number;
}

export interface OrderResourceDemandOnecDocumentsResponse {
  data: OrderResourceDemandOnecDocumentItemDto[];
  /** true — найдено больше лимита (200), показаны только первые. */
  truncated: boolean;
}

export interface SetOrderResourceProcurementRequest {
  purchased: boolean;
  expectedVersion: number;
  expectedDemandFingerprint: string;
}

export interface OrderResourceProcurementResultDto {
  orderId: number;
  resourceKey: string;
  changed: boolean;
  line: OrderResourceDemandLineDto;
}

export interface BulkOrderResourceProcurementItemDto {
  orderId: number;
  expectedVersion: number;
  expectedDemandFingerprint: string;
}

export interface BulkOrderResourceProcurementRequest {
  resourceKey: string;
  purchased: boolean;
  items: BulkOrderResourceProcurementItemDto[];
}

export interface BulkOrderResourceProcurementResponse {
  results: OrderResourceProcurementResultDto[];
}

export interface Pagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export type OrderSortBy =
  | 'orderId'
  | 'orderName'
  | 'orderDate'
  | 'plannedCompletionDate'
  | 'completionDate'
  | 'issueDate'
  | 'clientName'
  | 'orderStatusName'
  | 'paymentStatusName'
  | 'productionStatusName'
  | 'projectCode'
  | 'finalAmount'
  | 'paidAmount'
  | 'debtAmount'
  | 'priority'
  | 'partsCount'
  | 'totalArea'
  | 'totalAmount'
  | 'discount'
  | 'surcharge'
  | 'paymentDate'
  | 'updatedAt'
  | 'deletedAt';

export type SortOrder = 'asc' | 'desc';

export interface OrderListQuery {
  page?: number;
  pageSize?: number;
  sortBy?: OrderSortBy;
  sortOrder?: SortOrder;
  search?: string;
  clientId?: number;
  projectId?: number;
  orderStatusId?: number;
  paymentStatusId?: number;
  productionStatusId?: number;
  dateFrom?: DateOnlyString;
  dateTo?: DateOnlyString;
  plannedCompletionDateFrom?: DateOnlyString;
  plannedCompletionDateTo?: DateOnlyString;
  onlyMyOrders?: boolean;
  /** Money bounds of the order (inclusive); need orders.view_financials. */
  finalAmountMin?: number;
  finalAmountMax?: number;
  paidAmountMin?: number;
  paidAmountMax?: number;
  /** Exact name of the order's current Bazis project (its latest live link). */
  dowelingOrderName?: string;
  /** User who created the order (onlyMyOrders is about the manager). */
  createdBy?: number;
  /** Заказы, где есть хотя бы одна деталь с одной из этих фрезеровок. */
  millingTypeIds?: number[];
  sheetMaterialTypeIds?: number[];
  filmIds?: number[];
  groupIds?: string[];
  groupMode?: 'any' | 'all' | 'primary' | 'none';
  /** true — только удалённые (корзина); требует orders.delete на backend. */
  deleted?: boolean;
}

export interface ChangeOrderStatusRequest {
  orderStatusId: number;
  productionStatusId?: number | null;
  version: number;
}

export interface DeleteOrderRequest {
  version: number;
  idempotencyKey?: string;
}

export interface DeleteOrderResponse {
  success: true;
  orderId: number;
  auditId?: string;
  requestId: string;
}

export interface RestoreOrderRequest {
  version: number;
  orderName?: string;
  idempotencyKey?: string;
}

export interface RestoreOrderResponse {
  order: OrderDto;
  auditId?: string;
  requestId: string;
}

export interface OrderTransferTarget {
  productionDetailCount?: number;
  productionUnassignedCount?: number;
  productionDistinctStatusCount?: number;
  orderId: number;
  orderName: string;
  clientId: number;
  clientName: string | null;
  orderDate: DateOnlyString;
  projectId: number;
  projectCode: string | null;
  projectName: string | null;
  orderStatusId: number;
  orderStatusName: string | null;
  productionStatusId: number | null;
  productionStatusName: string | null;
  version: number;
}

export interface OrderTransferTargetsResponse {
  data: OrderTransferTarget[];
  requestId: string;
}

export interface TransferOrderDetailsRequest {
  detailIds: number[];
  target:
    | { mode: 'existing'; orderId: number; version: number }
    | { mode: 'new'; orderName: string; projectId?: number | null };
  sourceVersion: number;
  idempotencyKey?: string;
  note?: string | null;
}

export interface TransferOrderDetailsResponse {
  sourceOrder: OrderDto;
  targetOrder: OrderDto;
  movedDetailIds: number[];
  sourceVersion: number;
  targetVersion: number;
  targetCreated: boolean;
  auditId: string;
  requestId: string;
}

export interface ExportOrderRequest {
  format?: 'xlsx';
  fileName?: string | null;
}

export interface ExportOrderResponse {
  success: boolean;
  fileName: string;
  folder?: string | null;
  xlsxUrl?: string | null;
  externalId?: string | null;
}

export type OrderSnapshotReferenceEntityType =
  | 'catalogItem'
  | 'material'
  | 'sheetMaterialType'
  | 'millingType'
  | 'edgeType'
  | 'film'
  | 'filmType'
  | 'unit'
  | 'materialType'
  | 'supplier'
  | 'vendor'
  | 'orderStatus'
  | 'paymentStatus'
  | 'paymentType'
  | 'productionStatus'
  | 'workshop'
  | 'employee'
  | 'resourceRequirementStatus';

export interface ImportOrderSnapshotReferenceMapping {
  entityType: OrderSnapshotReferenceEntityType;
  sourceId: string;
  targetId: number;
}

export interface ImportOrderSnapshotUnmappedReference {
  entityType: OrderSnapshotReferenceEntityType;
  sourceId: string;
  sourceName: string;
  usageCount: number;
  candidates: Array<{ id: number; name: string; code: string | null }>;
}

export interface ImportOrderSnapshotFailureDetails extends Record<string, unknown> {
  unmappedReferences?: ImportOrderSnapshotUnmappedReference[];
}

export interface ImportOrderSnapshotResponse {
  success: true;
  status: 'created' | 'updated' | 'noop' | 'skipped';
  orderId: number;
  orderName: string;
  payloadHash: string;
  importRunId: string | null;
  summary: {
    details: number;
    payments: number;
    workshops: number;
    requirements: number;
    dowelingLinks: number;
    productionStatusEvents: number;
    clientPhones: number;
    deadlineInstances: number;
    deadlineEvents: number;
  };
}

export interface ImportOrderSnapshotBatchResponse {
  success: true;
  total: number;
  imported: number;
  skipped: number;
  failed: number;
  results: Array<
    | ({ fileName: string } & ImportOrderSnapshotResponse)
    | { fileName: string; success: false; errorCode: string; message: string; details?: ImportOrderSnapshotFailureDetails }
  >;
}

export interface IdNameLookup {
  id: number;
  name: string;
  sortOrder: number;
}

export interface MaterialLookup extends IdNameLookup {
  unitId: number | null;
}

export interface MillingTypeLookup extends IdNameLookup {
  costPerSqm: number | null;
  hdfEnabled?: boolean;
  hdfEdgeMm?: number | null;
  version?: number;
  minWidthMm: number | null;
  minHeightMm: number | null;
}

// SP3: present only when the caller has sheet_materials.view (service-masked).
// Variant B: isCuttable=false = header-only material; DETAIL picker must exclude these.
export interface SheetMaterialTypeLookup extends IdNameLookup {
  widthMm: number | null;
  heightMm: number | null;
  isActive: boolean;
  isCuttable: boolean;
}

export interface StatusLookup extends IdNameLookup {
  code?: string | null;
  color?: string | null;
}

export interface EmployeeLookup {
  id: number;
  fullName: string;
}

export interface UnitLookup {
  id: number;
  code: string;
  name: string;
  symbol?: string;
  sortOrder: number;
}

export interface OrderFormDataResponse {
  clients: IdNameLookup[];
  materials: MaterialLookup[];
  millingTypes: MillingTypeLookup[];
  edgeTypes: IdNameLookup[];
  films: IdNameLookup[];
  orderStatuses: StatusLookup[];
  paymentStatuses: StatusLookup[];
  paymentTypes: IdNameLookup[];
  productionStatuses: StatusLookup[];
  workshops: IdNameLookup[];
  employees: EmployeeLookup[];
  /** ERP users that may manage an order (older backends omit it). */
  managers?: EmployeeLookup[];
  units: UnitLookup[];
  // SP3: optional — omitted when the caller lacks sheet_materials.view.
  sheetMaterialTypes?: SheetMaterialTypeLookup[];
}

export interface OrderNameSuggestionResponse {
  suggestedOrderName: string;
}

export type OrderDeliveryMethod = 'courier' | 'pickup';

export interface SaveOrderHeaderDto {
  orderName: string;
  clientId: number;
  projectId?: number | null;
  orderDate: DateOnlyString;
  priority: number;

  orderStatusId: number;
  paymentStatusId?: number | null;
  productionStatusId?: number | null;
  productionStatusFromDetailsEnabled?: boolean;

  plannedCompletionDate?: DateOnlyString | null;
  completionDate?: DateOnlyString | null;
  issueDate?: DateOnlyString | null;
  paymentDate?: DateOnlyString | null;

  discount: number;
  surcharge: number;

  /** Former field: the backend accepts it only as «no change»; the form sends managerUserId. */
  managerId?: number | null;
  /** Manager of the order: an ERP user id (orders.manager_id). */
  managerUserId?: number | null;

  /** @deprecated Variant B: always null; sheet_material_type_id is the authoritative order-material reference */
  materialId?: number | null;
  sheetMaterialTypeId?: number | null;
  millingTypeId?: number | null;
  edgeTypeId?: number | null;
  filmId?: number | null;
  hdfMinThresholdMm?: number | null;

  linkCuttingFile?: string | null;
  linkCuttingImageFile?: string | null;
  linkCadFile?: string | null;
  linkPdfFile?: string | null;

  notes?: string | null;
  refKey1c?: string | null;
  /** Delivery and the production start shift (ERP → 1C phase 1). Absent key — the backend keeps the stored value. */
  deliveryMethod?: OrderDeliveryMethod | null;
  deliveryAddress?: string | null;
  deliveryNotes?: string | null;
  startShift?: number | null;
}

export interface SaveOrderDetailDto {
  id?: number;
  clientKey?: string;

  detailNumber: number;
  detailName?: string | null;

  height: number;
  width: number;
  quantity: number;

  /** @deprecated Variant B: always null for sheet details; sheetMaterialTypeId is the authoritative order-material reference */
  materialId?: number | null;
  sheetMaterialTypeId?: number | null;
  millingTypeId: number;
  hdfParameterOverrideMm?: number | null;
  edgeTypeId: number;
  filmId?: number | null;

  millingCostPerSqm?: number | null;
  detailCost: number;

  note?: string | null;
  priority: number;
  productionStatusId?: number | null;
  jointOrderId?: number | null;

  linkCuttingFile?: string | null;
  linkCuttingImageFile?: string | null;
  linkCadFile?: string | null;
  linkPdfFile?: string | null;
  basisProject?: string | null;
  basisProduct?: string | null;
  basisData?: string | null;
  basisDesignation?: string | null;
  doweling?: boolean;

  refKey1c?: string | null;
}

export interface SaveOrderHdfDetailDto {
  id: number;
  version: number;
  productionStatusId?: number | null;
}

export interface SaveOrderPaymentDto {
  id?: number;
  clientKey?: string;

  typePaidId: number;
  amount: number;
  paymentDate: DateOnlyString;
  notes?: string | null;
  refKey1c?: string | null;
}

export interface SaveOrderWorkshopDto {
  id?: number;
  clientKey?: string;

  workshopId: number;
  productionStatusId: number;

  receivedDate?: DateOnlyString | null;
  startedDate?: DateOnlyString | null;
  completedDate?: DateOnlyString | null;
  plannedCompletionDate?: DateOnlyString | null;

  sequenceOrder?: number | null;
  responsibleEmployeeId?: number | null;
  notes?: string | null;
  refKey1c?: string | null;
}

export interface SaveOrderRequirementDto {
  id?: number;
  clientKey?: string;

  resourceType: 'material' | 'film' | 'edge' | string;

  materialId?: number | null;
  filmId?: number | null;
  edgeTypeId?: number | null;

  requiredQuantity: number;
  unitId: number;
  wastePercentage?: number | null;
  finalQuantity?: number | null;

  requirementStatusId: number;
  supplierId?: number | null;
  purchasePrice?: number | null;

  requisitionId?: number | null;
  warehouseId?: number | null;

  reservedAt?: IsoDateTimeString | null;
  consumedAt?: IsoDateTimeString | null;

  notes?: string | null;
  calculationDetails?: string | null;
  refKey1c?: string | null;
}

export interface SaveOrderDowelingLinkDto {
  id?: number;
  clientKey?: string;

  dowelingOrderId: number;
  designEngineerId?: number | null;
  refKey1c?: string | null;
}

export interface DeletedOrderChildrenDto {
  catalogLineIds?: number[];
  detailIds: number[];
  hdfDetailIds?: number[];
  paymentIds: number[];
  workshopIds: number[];
  requirementIds: number[];
  dowelingLinkIds: number[];
}

export interface OrderDto {
  catalogLines?: import('../../utils/orderCatalogLines').OrderCatalogLine[];
  header: OrderHeaderDto;
  details: OrderDetailDto[];
  hdfDetails?: OrderHdfDetailDto[];
  payments: PaymentDto[];
  workshops: OrderWorkshopDto[];
  requirements: OrderResourceRequirementDto[];
  dowelingLinks: OrderDowelingLinkDto[];
  primaryGroup: EntityGroupLink | null;
  groups: EntityGroupLink[];
  totals: OrderTotalsDto;
  version: number;
}

export interface OrderHeaderDto {
  productionDetailCount?: number;
  productionUnassignedCount?: number;
  productionDistinctStatusCount?: number;
  orderId: number;
  orderName: string;
  clientId: number;
  clientName?: string | null;
  projectId?: number | null;
  projectCode?: string | null;
  orderDate: DateOnlyString;
  managerId?: number | null;
  /** The manager's name as the order read returns it (employee name, else the user). */
  managerName?: string | null;
  priority?: number | null;
  orderStatusId: number;
  orderStatusName?: string | null;
  paymentStatusId?: number | null;
  paymentStatusName?: string | null;
  productionStatusId?: number | null;
  productionStatusName?: string | null;
  productionStatusFromDetailsEnabled?: boolean | null;
  passedProductionStatusCodes?: string[];
  manualProductionStatusCodes?: string[];
  /** Real stage letters (the stage menu); passedProductionStatusCodes are the shown ones. */
  stageProductionStatusCodes?: string[];
  /** «Переделка»: current production round (1 = original run) and the highest used. */
  productionRound?: number;
  lastRoundNo?: number;
  plannedCompletionDate?: DateOnlyString | null;
  completionDate?: DateOnlyString | null;
  issueDate?: DateOnlyString | null;
  paymentDate?: DateOnlyString | null;
  discount?: number | null;
  surcharge?: number | null;
  materialId?: number | null;
  sheetMaterialTypeId?: number | null;
  /** SP3: server-resolved COALESCE(sheet name, material name) for header display. */
  materialName?: string | null;
  millingTypeId?: number | null;
  edgeTypeId?: number | null;
  filmId?: number | null;
  hdfMinThresholdMm?: number | null;
  linkCuttingFile?: string | null;
  linkCuttingImageFile?: string | null;
  linkCadFile?: string | null;
  linkPdfFile?: string | null;
  notes?: string | null;
  refKey1c?: string | null;
  createdAt?: IsoDateTimeString | null;
  updatedAt?: IsoDateTimeString | null;
  createdBy?: number | null;
  editedBy?: number | null;
  createdByLabel?: string | null;
  editedByLabel?: string | null;
  version?: number;
  /** Присутствуют только в ответе getOrder с includeDeleted=true. */
  deleteFlag?: boolean;
  deletedAt?: IsoDateTimeString | null;
  deletedByName?: string | null;
  deliveryMethod?: OrderDeliveryMethod | null;
  deliveryAddress?: string | null;
  deliveryNotes?: string | null;
  startShift?: number | null;
}

export interface OrderDetailDto {
  id: number;
  clientKey?: string | null;
  orderId?: number | null;
  /** «Переделка»: current production round of the detail (read-only). */
  productionRound?: number;
  detailNumber: number;
  detailName?: string | null;
  height: number;
  width: number;
  quantity: number;
  area?: number | null;
  /** Variant B: null for sheet-bearing details post-034 (material_id sunset). */
  materialId: number | null;
  sheetMaterialTypeId?: number | null;
  /** SP3: server-resolved COALESCE(sheet name, material name) for per-detail display. */
  materialName?: string | null;
  millingTypeId: number;
  hdfParameterOverrideMm?: number | null;
  edgeTypeId: number;
  filmId?: number | null;
  millingCostPerSqm?: number | null;
  detailCost: number;
  priority?: number | null;
  productionStatusId?: number | null;
  jointOrderId?: number | null;
  note?: string | null;
  basisProject?: string | null;
  bazisProjectId: number | null;
  basisProduct?: string | null;
  basisData?: string | null;
  basisDesignation?: string | null;
  doweling?: boolean;
  linkCuttingFile?: string | null;
  linkCuttingImageFile?: string | null;
  linkCadFile?: string | null;
  linkPdfFile?: string | null;
  refKey1c?: string | null;
  cutJob?: CutDetailLastReadyJobRef | null;
  bathCutJob?: CutDetailLastReadyJobRef | null;
  bazisCutSets?: OrderDetailBazisCutSetRefDto[];
  bazisProjects?: OrderDetailBazisProjectRefDto[];
}

export interface OrderHdfDetailDto {
  id: number;
  orderId: number;
  sourceOrderDetailId: number | null;
  sourceOrderDetailIdSnapshot: number;
  sourceDetailNumber: number | null;
  sourceDetailName: string | null;
  sourceHeightMm: number | null;
  sourceWidthMm: number | null;
  sourceQuantity: number | null;
  millingTypeId: number | null;
  millingTypeName: string | null;
  edgeMm: number | null;
  thresholdMm: number | null;
  hdfSheetMaterialTypeId: number | null;
  hdfSheetMaterialName: string | null;
  hdfHeightMm: number | null;
  hdfWidthMm: number | null;
  quantity: number | null;
  areaM2: number;
  status: string;
  configErrors: string[];
  configRevision: number;
  isStale: boolean;
  productionStatusId: number | null;
  productionStatusName: string | null;
  productionStatusLocked: boolean;
  version: number;
  cutJob?: CutDetailLastReadyJobRef | null;
  bazisCutSets?: OrderDetailBazisCutSetRefDto[];
}

export interface OrderDetailBazisCutSetRefDto {
  bazisCutSetId: number;
  name: string;
  quantity?: number;
  cutEnabled?: boolean;
  createdAtMs?: number;
}

export interface OrderDetailBazisProjectRefDto {
  bazisProjectId: number;
  bazisRevisionId: number;
  revisionNo: number;
  name: string;
}

export interface PaymentDto {
  id: number;
  clientKey?: string | null;
  orderId?: number | null;
  typePaidId: number;
  typePaidName?: string | null;
  amount: number;
  paymentDate: DateOnlyString;
  notes?: string | null;
  refKey1c?: string | null;
}

export interface OrderWorkshopDto {
  id: number;
  clientKey?: string | null;
  orderId?: number | null;
  workshopId: number;
  workshopName?: string | null;
  productionStatusId: number;
  receivedDate?: DateOnlyString | null;
  startedDate?: DateOnlyString | null;
  completedDate?: DateOnlyString | null;
  plannedCompletionDate?: DateOnlyString | null;
  sequenceOrder?: number | null;
  responsibleEmployeeId?: number | null;
  notes?: string | null;
  refKey1c?: string | null;
}

export interface OrderResourceRequirementDto {
  id: number;
  clientKey?: string | null;
  orderId?: number | null;
  resourceType: 'material' | 'film' | 'edge' | string;
  materialId?: number | null;
  filmId?: number | null;
  edgeTypeId?: number | null;
  requiredQuantity: number;
  unitId: number;
  wastePercentage?: number | null;
  finalQuantity?: number | null;
  requirementStatusId: number;
  supplierId?: number | null;
  purchasePrice?: number | null;
  requisitionId?: number | null;
  warehouseId?: number | null;
  reservedAt?: IsoDateTimeString | null;
  consumedAt?: IsoDateTimeString | null;
  notes?: string | null;
  calculationDetails?: string | null;
  refKey1c?: string | null;
}

export interface OrderDowelingLinkDto {
  id: number;
  clientKey?: string | null;
  orderId?: number | null;
  dowelingOrderId: number;
  designEngineerId?: number | null;
  designEngineerName?: string | null;
  refKey1c?: string | null;
  dowelingOrder?: {
    id?: number | null;
    name?: string | null;
    designEngineerId?: number | null;
    designEngineerName?: string | null;
  } | null;
}

export interface OrderTotalsDto {
  totalAmount: number;
  discount?: number;
  surcharge?: number;
  finalAmount: number;
  paidAmount: number;
  debtAmount: number;
  partsCount: number;
  totalArea: number;
}

export interface OrderListItemDto {
  /** «Переделка»: the order's current production round (backend list projection). */
  productionRound?: number;
  productionDetailCount?: number;
  productionUnassignedCount?: number;
  productionDistinctStatusCount?: number;
  orderId: number;
  orderName: string;
  clientId: number;
  clientName?: string | null;
  projectId: number;
  projectCode: string;
  fullNumber: string;
  orderDate: DateOnlyString;
  plannedCompletionDate?: DateOnlyString | null;
  completionDate?: DateOnlyString | null;
  issueDate?: DateOnlyString | null;
  paymentDate?: DateOnlyString | null;
  orderStatusId: number;
  orderStatusName?: string | null;
  paymentStatusId?: number | null;
  paymentStatusName?: string | null;
  productionStatusId?: number | null;
  productionStatusName?: string | null;
  totalAmount?: number | null;
  discount?: number | null;
  surcharge?: number | null;
  finalAmount?: number | null;
  paidAmount?: number | null;
  debtAmount?: number | null;
  partsCount?: number | null;
  totalArea?: number | null;
  managerId?: number | null;
  priority?: number | null;
  notes?: string | null;
  /** @deprecated Variant B: always empty post-034; use sheetMaterialTypeIds. */
  materialIds?: number[];
  materialNames?: string[];
  /** Unique non-empty detail basisProject values in first-detail order. */
  basisProjects?: string[];
  /** Canonical Basis-cut numbers (БР-<set id>) containing order details. */
  bazisCutNumbers?: string[];
  /** Current non-vacuum cut result numbers containing order details. */
  cutNumbers?: string[];
  /** Current vacuum-table cut result numbers containing order details. */
  bathCutNumbers?: string[];
  filmNames?: string[];
  /** Variant B: aggregated sheet material type IDs from order details (authoritative post-034). */
  sheetMaterialTypeIds?: number[];
  /** SP3/R8: header material name fallback for header-only orders with no details. */
  headerMaterialName?: string | null;
  /** SP3/R8: header sheet material type id fallback for header-only orders with no details. */
  headerSheetMaterialTypeId?: number | null;
  millingTypeId?: number | null;
  millingTypeName?: string | null;
  dowelingOrderId?: number | null;
  dowelingOrderName?: string | null;
  designEngineerId?: number | null;
  passedProductionStatusCodes?: string[];
  manualProductionStatusCodes?: string[];
  /** Real stage letters (the stage menu); passedProductionStatusCodes are the shown ones. */
  stageProductionStatusCodes?: string[];
  primaryGroup?: EntityGroupLink | null;
  groups?: EntityGroupLink[];
  createdBy?: number | null;
  createdByLabel?: string | null;
  editedBy?: number | null;
  updatedAt?: IsoDateTimeString;
  version?: number;
  /** Присутствуют только в ответе списка с deleted=true (корзина). */
  deletedAt?: IsoDateTimeString | null;
  deletedBy?: number | null;
  deletedByName?: string | null;
}
