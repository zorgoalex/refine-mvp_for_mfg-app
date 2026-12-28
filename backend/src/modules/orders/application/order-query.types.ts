import type { CurrentUser } from '../../../permissions/current-user';
import type { OrderFormDataResponseDto } from '../dto/order-form-data.dto';
import type { OrderAuditListResponseDto, OrderDto, OrderListResponseDto, OrderHistoryListResponseDto } from '../dto/order.dto';
import type { OrderHistoryVisibility } from './order-history-events';

export const ORDER_LIST_SORT_FIELDS = [
  'orderId',
  'orderName',
  'orderDate',
  'plannedCompletionDate',
  'completionDate',
  'issueDate',
  'deletedAt',
  'projectCode',
  'clientName',
  'orderStatusName',
  'paymentStatusName',
  'productionStatusName',
  'finalAmount',
  'paidAmount',
  'debtAmount',
  'priority',
  'partsCount',
  'totalArea',
  'totalAmount',
  'discount',
  'surcharge',
  'paymentDate',
  'updatedAt',
] as const;

export type OrderListSortBy = (typeof ORDER_LIST_SORT_FIELDS)[number];
export type SortOrder = 'asc' | 'desc';
export type OrderGroupFilterMode = 'any' | 'all' | 'primary' | 'none';

export interface OrderListQuery {
  page: number;
  pageSize: number;
  sortBy: OrderListSortBy;
  sortOrder: SortOrder;
  search?: string;
  clientId?: number;
  projectId?: number;
  orderStatusId?: number;
  paymentStatusId?: number;
  productionStatusId?: number;
  dateFrom?: string;
  dateTo?: string;
  plannedCompletionDateFrom?: string;
  plannedCompletionDateTo?: string;
  onlyMyOrders: boolean;
  deleted?: boolean;
  deletedScopeUserId?: string;
  /** Money bounds of the order (inclusive); need orders.view_financials. */
  finalAmountMin?: number;
  finalAmountMax?: number;
  paidAmountMin?: number;
  paidAmountMax?: number;
  /** Exact name of the order's current Bazis project (its latest live link). */
  dowelingOrderName?: string;
  /** User who created the order (onlyMyOrders is about the manager). */
  createdBy?: number;
  /** Orders with at least one live detail of any of these milling types. */
  millingTypeIds?: number[];
  sheetMaterialTypeIds?: number[];
  /** A film stands for its merged duplicates too (films.canonical_film_id). */
  filmIds?: number[];
  groupIds?: string[];
  groupMode?: OrderGroupFilterMode;
}

export interface ListOrdersCommand {
  currentUser: CurrentUser;
  query: OrderListQuery;
}

export interface GetOrderByIdCommand {
  currentUser: CurrentUser;
  orderId: number;
  includeDeleted?: boolean;
}

export interface GetOrderAuditCommand {
  currentUser: CurrentUser;
  orderId: number;
  page: number;
  pageSize: number;
  requestId: string;
}

export interface GetOrderHistoryCommand {
  currentUser: CurrentUser;
  orderId: number;
  page: number;
  pageSize: number;
}

/** Reads the allow-listed, projected order history; the service decides the visibility. */
export interface OrderHistoryReaderPort {
  getOrderHistory(
    command: GetOrderHistoryCommand,
    visibility: OrderHistoryVisibility,
  ): Promise<OrderHistoryListResponseDto>;
}

export interface GetOrderFormDataCommand {
  currentUser: CurrentUser;
}

export interface GetOrderNameSuggestionCommand {
  currentUser: CurrentUser;
}

export interface OrderNameSuggestionRepositoryPort {
  getNextOrderName(): Promise<string>;
}

export interface OrderReadRepositoryPort {
  listOrders(command: ListOrdersCommand): Promise<OrderListResponseDto>;
  getOrderById(command: GetOrderByIdCommand): Promise<OrderDto | null>;
  getOrderAudit(command: GetOrderAuditCommand): Promise<OrderAuditListResponseDto>;
  getOrderFormData(command: GetOrderFormDataCommand): Promise<OrderFormDataResponseDto>;
  /** Who may be chosen as the manager of an order (active, non-service ERP users). */
  listOrderManagerOptions(): Promise<Array<{ id: number; fullName: string }>>;
}
