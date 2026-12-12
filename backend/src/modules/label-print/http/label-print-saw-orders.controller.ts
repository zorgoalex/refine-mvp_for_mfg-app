import { Controller, Get, Inject, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiError } from '../../../common/errors/api-error';
import { PermissionsGuard } from '../../../permissions/permissions.guard';
import { RequirePermissions } from '../../../permissions/require-permissions.decorator';
import { LABEL_PRINT_SAW_ORDER_PRINTS_MAX, PgLabelPrintSawOrdersRepository } from '../adapters/pg-label-print-saw-orders-repository';
import { LabelPrintRuntimeConfigService } from '../label-print-runtime-config.service';

export const LABEL_PRINT_SAW_ORDER_MARKS_MAX = 100;
/** More labels than a set ever has. */
export const LABEL_PRINT_CUT_SET_LABELS_MAX = 5000;

const ID = /^[1-9]\d{0,14}$/;

/** `orderIds=1,2,3`: up to a page of the list of saw orders. */
export function parseSawOrderIds(value: unknown): number[] {
  if (typeof value !== 'string' || !value.trim()) throw new ApiError(422, 'VALIDATION_ERROR', 'Не указаны заказы');
  const parts = value.split(',').map((part) => part.trim());
  if (parts.length > LABEL_PRINT_SAW_ORDER_MARKS_MAX || !parts.every((part) => ID.test(part))) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный список заказов');
  }
  return [...new Set(parts.map(Number))];
}

/**
 * «Распилено» for «Заказы Базис-распила»: a piece of a saw order is sawn when its label was printed on the saw
 * centre. The saw orders module does not depend on label printing: its screens ask here with the ids they show.
 */
@ApiTags('Label print')
@ApiBearerAuth('bearerAuth')
@Controller()
@UseGuards(PermissionsGuard)
export class LabelPrintSawOrdersController {
  constructor(
    @Inject(PgLabelPrintSawOrdersRepository) private readonly sawOrders: PgLabelPrintSawOrdersRepository,
    @Inject(LabelPrintRuntimeConfigService) private readonly config: LabelPrintRuntimeConfigService,
  ) {}

  @ApiOperation({ summary: 'Sawn pieces (printed labels) of the given saw orders: X of Y' })
  @Get('label-print/saw-orders/marks') @RequirePermissions(['label_print.view', 'bazis_saw_orders.view'])
  async marks(@Query('orderIds') orderIds: unknown) {
    this.requireEnabled();
    return { marks: await this.sawOrders.marks(parseSawOrderIds(orderIds)) };
  }

  @ApiOperation({ summary: 'Label prints of one saw order with their time, oldest first' })
  @Get('label-print/saw-orders/:orderId/prints') @RequirePermissions(['label_print.view', 'bazis_saw_orders.view'])
  async prints(@Param('orderId') orderId: string) {
    this.requireEnabled();
    if (!ID.test(orderId)) throw new ApiError(404, 'NOT_FOUND', 'Заказ не найден');
    const id = Number(orderId);
    return this.sawOrders.snapshot(async (tx) => {
      const [mark] = await this.sawOrders.marks([id], tx);
      if (!mark) throw new ApiError(404, 'NOT_FOUND', 'Заказ не найден');
      const rows = await this.sawOrders.prints(id, tx);
      return { ...mark, truncated: rows.length > LABEL_PRINT_SAW_ORDER_PRINTS_MAX, prints: rows.slice(0, LABEL_PRINT_SAW_ORDER_PRINTS_MAX) };
    });
  }

  @ApiOperation({ summary: 'Labels printed in the folders of a «Базис-раскрой» set that have no saw order, oldest first' })
  @Get('label-print/cut-sets/:setId/labels') @RequirePermissions(['label_print.view', 'cut.view'])
  async cutSetLabels(@Param('setId') setId: string) {
    this.requireEnabled();
    if (!ID.test(setId)) throw new ApiError(404, 'NOT_FOUND', 'Набор не найден');
    const rows = await this.sawOrders.cutSetLabels(Number(setId), LABEL_PRINT_CUT_SET_LABELS_MAX);
    if (rows === null) throw new ApiError(404, 'NOT_FOUND', 'Набор не найден');
    return { truncated: rows.length > LABEL_PRINT_CUT_SET_LABELS_MAX, labels: rows.slice(0, LABEL_PRINT_CUT_SET_LABELS_MAX) };
  }

  private requireEnabled(): void {
    if (!this.config.get().enabled) {
      throw new ApiError(503, 'LABEL_PRINT_DISABLED', 'Раздел «Печать бирок» сейчас выключен');
    }
  }
}
