import { ApiError } from '../../../common/errors/api-error';
import { PermissionsService } from '../../../permissions/permissions.service';
import type { OrderFormDataResponseDto } from '../dto/order-form-data.dto';
import type {
  OrderAuditListResponseDto,
  OrderDto,
  OrderHistoryListResponseDto,
  OrderListResponseDto,
  OrderNameSuggestionResponseDto,
} from '../dto/order.dto';
import { OrderNotFoundError } from '../errors/order.errors';
import { resolveOrderHistoryVisibility } from './order-history-events';
import type { OrderPermissionCheckerPort } from './order-transaction.types';
import type {
  GetOrderFormDataCommand,
  GetOrderNameSuggestionCommand,
  GetOrderAuditCommand,
  GetOrderByIdCommand,
  GetOrderHistoryCommand,
  ListOrdersCommand,
  OrderHistoryReaderPort,
  OrderReadRepositoryPort,
  OrderNameSuggestionRepositoryPort,
  OrderListSortBy,
} from './order-query.types';

const FINANCIAL_ORDER_SORT_FIELDS = new Set<OrderListSortBy>([
  'paymentStatusName',
  'finalAmount',
  'paidAmount',
  'debtAmount',
  'totalAmount',
  'discount',
  'surcharge',
  'paymentDate',
]);
const PACKER_ALLOWED_ORDER_STATUS_NAMES = new Set(['готов к выдаче', 'выдан']);

export interface OrderQueryServicePorts {
  reader: OrderReadRepositoryPort;
  history?: OrderHistoryReaderPort;
  nameSuggestions?: OrderNameSuggestionRepositoryPort;
  permissions?: OrderPermissionCheckerPort;
}

export class OrderQueryService {
  private readonly permissions: OrderPermissionCheckerPort;

  constructor(private readonly ports: OrderQueryServicePorts) {
    this.permissions = ports.permissions ?? new PermissionsService();
  }

  async list(command: ListOrdersCommand): Promise<OrderListResponseDto> {
    this.requireViewPermission(command);

    if (!this.canViewFinancials(command)) {
      this.rejectFinancialListControls(command);
    }

    const response = await this.ports.reader.listOrders(command);

    if (this.canViewFinancials(command)) {
      return response;
    }

    return {
      ...response,
      data: response.data.map(maskOrderListItemFinancials),
    };
  }

  async getById(command: GetOrderByIdCommand): Promise<OrderDto> {
    this.requireViewPermission(command);

    const order = await this.ports.reader.getOrderById(command);

    if (!order) {
      throw new OrderNotFoundError(command.orderId);
    }

    return maskOrderFinancials(order, {
      canViewFinancials: this.canViewFinancials(command),
      canViewPayments: this.permissions.canUser(command.currentUser, 'payments.view'),
    });
  }

  async getAudit(command: GetOrderAuditCommand): Promise<OrderAuditListResponseDto> {
    this.requireViewPermission(command);
    this.requireAuditViewPermission(command);
    this.requireFinanceVisibility(command);

    const order = await this.ports.reader.getOrderById(command);

    if (!order) {
      throw new OrderNotFoundError(command.orderId);
    }

    return this.ports.reader.getOrderAudit(command);
  }

  /**
   * History for everyone who can open the order. Unlike getAudit it needs neither
   * orders.view_audit nor finance visibility: the reader returns a fixed projection of
   * allow-listed events, and financial facts are added only with both finance rights.
   */
  async getHistory(command: GetOrderHistoryCommand): Promise<OrderHistoryListResponseDto> {
    this.requireViewPermission(command);

    if (!this.ports.history) {
      throw new ApiError(503, 'SERVICE_UNAVAILABLE', 'Order history is unavailable');
    }

    // same visibility as opening the order: unknown and deleted orders are not found
    const order = await this.ports.reader.getOrderById({
      currentUser: command.currentUser,
      orderId: command.orderId,
    });

    if (!order) {
      throw new OrderNotFoundError(command.orderId);
    }

    return this.ports.history.getOrderHistory(command, resolveOrderHistoryVisibility({
      canViewFinancials: this.canViewFinancials(command),
      canViewPayments: this.permissions.canUser(command.currentUser, 'payments.view'),
    }));
  }

  /** Candidates for «Менеджер» (also used when the form reads its references through Hasura). Packer: none. */
  async getManagerOptions(command: GetOrderFormDataCommand): Promise<{ managers: Array<{ id: number; fullName: string }> }> {
    this.requireViewPermission(command);
    if (command.currentUser.role === 'packer') return { managers: [] };
    return { managers: await this.ports.reader.listOrderManagerOptions() };
  }

  async getFormData(command: GetOrderFormDataCommand): Promise<OrderFormDataResponseDto> {
    this.requireViewPermission(command);
    const response = await this.ports.reader.getOrderFormData(command);

    if (command.currentUser.role === 'packer') {
      return maskOrderFormDataForPacker(response);
    }

    // SP3: the picker reference is gated on sheet_materials.view. The repo always
    // returns the rows (dumb); the service omits them for callers without the perm
    // (e.g. a worker with orders.view only) so the form-data response never leaks
    // the sheet catalog. omit = drop the key, not an empty array, per the contract.
    const withSheet: OrderFormDataResponseDto = this.permissions.canUser(
      command.currentUser,
      'sheet_materials.view',
    )
      ? response
      : { ...response, sheetMaterialTypes: undefined };

    if (this.canViewFinancials(command)) {
      return withSheet;
    }

    return {
      ...withSheet,
      millingTypes: withSheet.millingTypes.map((millingType) => ({
        ...millingType,
        costPerSqm: null,
      })),
      paymentStatuses: [],
      paymentTypes: [],
    };
  }

  async getNextOrderName(
    command: GetOrderNameSuggestionCommand,
  ): Promise<OrderNameSuggestionResponseDto> {
    if (!this.permissions.canUser(command.currentUser, 'orders.create')) {
      throw new ApiError(403, 'PERMISSION_DENIED', 'Недостаточно прав для выполнения действия', {
        requiredPermissions: ['orders.create'],
      });
    }

    if (!this.ports.nameSuggestions) {
      throw new ApiError(503, 'SERVICE_UNAVAILABLE', 'Order name suggestion is unavailable');
    }

    return {
      suggestedOrderName: await this.ports.nameSuggestions.getNextOrderName(),
    };
  }

  private requireViewPermission(command: Pick<ListOrdersCommand, 'currentUser'>): void {
    if (!this.permissions.canUser(command.currentUser, 'orders.view')) {
      throw new ApiError(403, 'PERMISSION_DENIED', 'Недостаточно прав для выполнения действия', {
        requiredPermissions: ['orders.view'],
      });
    }
  }

  private requireAuditViewPermission(command: Pick<ListOrdersCommand, 'currentUser'>): void {
    if (!this.permissions.canUser(command.currentUser, 'orders.view_audit')) {
      throw new ApiError(403, 'PERMISSION_DENIED', 'Недостаточно прав для выполнения действия', {
        requiredPermissions: ['orders.view_audit'],
      });
    }
  }

  private requireFinanceVisibility(command: Pick<ListOrdersCommand, 'currentUser'>): void {
    if (!this.permissions.canUser(command.currentUser, 'orders.view_financials')) {
      throw new ApiError(403, 'PERMISSION_DENIED', 'Недостаточно прав для выполнения действия', {
        requiredPermissions: ['orders.view_financials'],
      });
    }
  }

  private canViewFinancials(command: Pick<ListOrdersCommand, 'currentUser'>): boolean {
    return this.permissions.canUser(command.currentUser, 'orders.view_financials');
  }

  private rejectFinancialListControls(command: ListOrdersCommand): void {
    if (
      FINANCIAL_ORDER_SORT_FIELDS.has(command.query.sortBy) ||
      command.query.paymentStatusId !== undefined ||
      command.query.finalAmountMin !== undefined ||
      command.query.finalAmountMax !== undefined ||
      command.query.paidAmountMin !== undefined ||
      command.query.paidAmountMax !== undefined
    ) {
      throw new ApiError(403, 'PERMISSION_DENIED', 'Недостаточно прав для выполнения действия', {
        requiredPermissions: ['orders.view_financials'],
      });
    }
  }
}

function maskOrderListItemFinancials(item: OrderListResponseDto['data'][number]): OrderListResponseDto['data'][number] {
  return {
    ...item,
    paymentDate: null,
    paymentStatusId: 0,
    paymentStatusName: '',
    totalAmount: 0,
    discount: 0,
    surcharge: 0,
    finalAmount: 0,
    paidAmount: 0,
    debtAmount: 0,
  };
}

function maskOrderFormDataForPacker(response: OrderFormDataResponseDto): OrderFormDataResponseDto {
  return {
    clients: [],
    materials: [],
    millingTypes: [],
    edgeTypes: [],
    films: [],
    orderStatuses: response.orderStatuses.filter((status) =>
      PACKER_ALLOWED_ORDER_STATUS_NAMES.has(normalizeStatusName(status.name)),
    ),
    paymentStatuses: [],
    paymentTypes: [],
    productionStatuses: [],
    workshops: [],
    employees: [],
    managers: [],
    units: [],
  };
}

function normalizeStatusName(value: string): string {
  return value.trim().toLowerCase();
}

function maskOrderFinancials(
  order: OrderDto,
  access: { canViewFinancials: boolean; canViewPayments: boolean },
): OrderDto {
  if (access.canViewFinancials && access.canViewPayments) {
    return order;
  }

  if (access.canViewFinancials) {
    return { ...order, payments: [] };
  }

  return {
    ...order,
    header: {
      ...order.header,
      paymentDate: null,
      paymentStatusId: 0,
      paymentStatusName: '',
      totalAmount: 0,
      discount: 0,
      surcharge: 0,
      finalAmount: 0,
      paidAmount: 0,
    },
    details: order.details.map((detail) => ({
      ...detail,
      millingCostPerSqm: null,
      detailCost: 0,
    })),
    catalogLines: order.catalogLines?.map(line => ({ ...line, unitPrice: '0.00', amount: '0.00' })),
    payments: [],
    requirements: order.requirements.map((requirement) => ({
      ...requirement,
      purchasePrice: null,
    })),
    totals: {
      ...order.totals,
      totalAmount: 0,
      finalAmount: 0,
      paidAmount: 0,
      debtAmount: 0,
    },
  };
}
