import type {
  CalculatedOrderDetailDto,
  NormalizedSaveOrderDowelingLinkDto,
  NormalizedSaveOrderHeaderDto,
  NormalizedSaveOrderPaymentDto,
  NormalizedSaveOrderRequirementDto,
  NormalizedSaveOrderWorkshopDto,
  OrderTotalsDto,
} from './save-order.dto';
import type { OrderGroupSummaryDto } from './order-group-link.dto';
import type { StatusAutomationOrderRefreshSummaryDto } from '../../status-automation/dto/status-automation.dto';
import type { OrderKind, OrderSourceSystem } from '../domain/order-identity';
import type { OrderCatalogLineDto } from '../domain/order-catalog-lines';

export interface OrderDto {
  header: OrderHeaderDto;
  details: OrderDetailDto[];
  catalogLines?: OrderCatalogLineDto[];
  hdfDetails: OrderHdfDetailDto[];
  payments: OrderPaymentDto[];
  workshops: OrderWorkshopDto[];
  requirements: OrderRequirementDto[];
  dowelingLinks: OrderDowelingLinkDto[];
  primaryGroup: OrderGroupSummaryDto | null;
  groups: OrderGroupSummaryDto[];
  totals: Pick<
    OrderTotalsDto,
    'totalAmount' | 'finalAmount' | 'paidAmount' | 'debtAmount' | 'partsCount' | 'totalArea'
  >;
  version: number;
  createdAt: string;
  updatedAt: string;
  createdBy: number | null;
  editedBy: number | null;
}

export interface OrderResponseDto {
  order: OrderDto;
}

export interface OrderRefreshMetadataDto {
  baseVersion: number;
  version: number;
  updatedDowelingDetailIds: number[];
  createdHdfDetailIds?: number[];
  updatedHdfDetailIds?: number[];
  deactivatedHdfDetailIds?: number[];
  sourceChangedHdfDetailIds?: number[];
  configMissingHdfDetailIds?: number[];
  hdfStatusCounts?: Record<string, number>;
  statusAutomation?: StatusAutomationOrderRefreshSummaryDto;
  auditId: string | null;
  refreshedAt: string;
  requestId: string;
}

export interface OrderRefreshResponseDto extends OrderRefreshMetadataDto {
  order: OrderDto;
}

export interface OrderNameSuggestionResponseDto {
  suggestedOrderName: string;
}

export interface DeleteOrderResponseDto {
  success: true;
  orderId: number;
  auditId?: string;
  requestId: string;
}

export interface RestoreOrderResponseDto {
  order: OrderDto;
  auditId?: string;
  requestId: string;
}

export interface OrderListResponseDto {
  data: OrderListItemDto[];
  pagination: PaginationDto;
}

export interface OrderAuditListResponseDto {
  data: OrderAuditEventDto[];
  pagination: PaginationDto;
  requestId: string;
}

export interface OrderAuditEventDto {
  auditId: string;
  entityType: string | null;
  entityId: string | null;
  action: string;
  userId: number | null;
  username: string | null;
  role: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  diff: Record<string, unknown> | null;
  requestId: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
}

/**
 * Order history for everyone who can open the order: a fixed projection of allow-listed
 * audit events. It never carries audit JSON, request ids, addresses or related entities.
 */
export interface OrderHistoryListResponseDto {
  data: OrderHistoryEventDto[];
  pagination: PaginationDto;
}

export interface OrderHistoryEventDto {
  auditId: string;
  event: string;
  createdAt: string;
  actorName: string | null;
  entityType: string | null;
  statusField: string | null;
  statusName: string | null;
  stageCode: string | null;
}

export interface PaginationDto {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface OrderListItemDto {
  productionDetailCount?: number;
  productionUnassignedCount?: number;
  productionDistinctStatusCount?: number;
  orderId: number;
  orderName: string;
  orderKind: OrderKind;
  sourceSystem: OrderSourceSystem;
  projectId: number | null;
  projectCode: string | null;
  fullNumber: string | null;
  clientId: number;
  clientName: string | null;
  orderDate: string;
  plannedCompletionDate: string | null;
  completionDate: string | null;
  issueDate: string | null;
  paymentDate: string | null;
  orderStatusId: number;
  orderStatusName: string;
  paymentStatusId: number;
  paymentStatusName: string;
  productionStatusId: number | null;
  productionStatusName: string | null;
  priority: number;
  totalAmount: number;
  discount: number;
  surcharge: number;
  finalAmount: number;
  paidAmount: number;
  debtAmount: number;
  partsCount: number;
  totalArea: number;
  managerId: number | null;
  notes: string | null;
  /** @deprecated Variant B: always empty post-034; use sheetMaterialTypeIds. */
  materialIds: number[];
  materialNames: string[];
  basisProjects: string[];
  bazisCutNumbers: string[];
  cutNumbers: string[];
  bathCutNumbers: string[];
  filmNames: string[];
  /** Variant B: aggregated sheet material type IDs from order details (authoritative post-034). */
  sheetMaterialTypeIds: number[];
  // SP3: header material-name fallback for header-only/no-details sheet orders (backend-read).
  headerMaterialName: string | null;
  headerSheetMaterialTypeId: number | null;
  millingTypeId: number | null;
  millingTypeName: string | null;
  dowelingOrderId: number | null;
  dowelingOrderName: string | null;
  designEngineerId: number | null;
  passedProductionStatusCodes: string[];
  /** Letters set by hand (shown in another colour); a subset of passedProductionStatusCodes. */
  manualProductionStatusCodes: string[];
  /** The real stage letters (a finished order shows only its last one): the stage menu checks these. */
  stageProductionStatusCodes: string[];
  primaryGroup: OrderGroupSummaryDto | null;
  groups: OrderGroupSummaryDto[];
  createdBy: number | null;
  createdByLabel?: string | null;
  editedBy: number | null;
  deletedAt?: string | null;
  deletedBy?: number | null;
  deletedByName?: string | null;
  updatedAt: string;
  version: number;
}

export type OrderHeaderDto = NormalizedSaveOrderHeaderDto & {
  /** The manager's name (employee via users.employee_id, else the user) — also for an inactive manager. */
  managerName?: string | null;
  productionDetailCount?: number;
  productionUnassignedCount?: number;
  productionDistinctStatusCount?: number;
  createdByLabel?: string | null;
  editedByLabel?: string | null;
  orderId: number;
  orderKind: OrderKind;
  sourceSystem: OrderSourceSystem;
  clientName: string | null;
  orderStatusName: string;
  paymentStatusId: number;
  paymentStatusName: string;
  productionStatusName: string | null;
  passedProductionStatusCodes?: string[];
  manualProductionStatusCodes?: string[];
  stageProductionStatusCodes?: string[];
  /** «Переделка»: current production round and the highest round number ever used. */
  productionRound?: number;
  lastRoundNo?: number;
  totalAmount: number;
  finalAmount: number;
  paidAmount: number;
  partsCount: number;
  totalArea: number;
  createdAt: string;
  updatedAt: string;
  createdBy: number | null;
  editedBy: number | null;
  version: number;
  // SP3: server-resolved COALESCE(sheet,material) name + durable era marker for FE picker gating.
  materialName?: string | null;
  sheetEligible?: boolean;
  deleteFlag?: boolean;
  deletedAt?: string | null;
  deletedByName?: string | null;
  // Projects: заполняются в create-ответе (авто-созданный или выбранный корень).
  projectId: number | null;
  projectCode: string | null;
  fullNumber: string | null;
};

export type OrderDetailDto = CalculatedOrderDetailDto & {
  id: number;
  orderId: number;
  /** «Переделка»: current production round of the detail (1 = the original run). */
  productionRound?: number;
  bazisProjectId: number | null;
  // SP3: server-resolved COALESCE(sheet,material) display name (no sheet_materials.view needed).
  materialName?: string | null;
  cutJob?: OrderDetailCutJobRefDto | null;
  bathCutJob?: OrderDetailCutJobRefDto | null;
  bazisCutSets: OrderDetailBazisCutSetRefDto[];
  bazisProjects: OrderDetailBazisProjectRefDto[];
};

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
  cutJob: OrderDetailCutJobRefDto | null;
  bazisCutSets: OrderDetailBazisCutSetRefDto[];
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

export interface OrderDetailCutJobRefDto {
  cutJobId: number;
  resultNo: number;
  cutNumber: string;
  name: string;
  paramProfileId: number | null;
  profileName: string | null;
  profileIsActive: boolean | null;
}

export type OrderPaymentDto = NormalizedSaveOrderPaymentDto & {
  id: number;
  orderId: number;
};

export type OrderWorkshopDto = NormalizedSaveOrderWorkshopDto & {
  id: number;
  orderId: number;
};

export type OrderRequirementDto = NormalizedSaveOrderRequirementDto & {
  id: number;
  orderId: number;
};

export type OrderDowelingLinkDto = NormalizedSaveOrderDowelingLinkDto & {
  id: number;
  orderId: number;
  dowelingOrder: {
    id: number;
    name: string | null;
    designEngineerId: number | null;
  } | null;
};
