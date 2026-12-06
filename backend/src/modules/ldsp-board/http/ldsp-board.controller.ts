import { Body, Controller, Get, Inject, Param, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ApiError } from '../../../common/errors/api-error';
import type { CurrentUser, RequestWithCurrentUser } from '../../../permissions/current-user';
import { PermissionsGuard } from '../../../permissions/permissions.guard';
import { RequirePermissions } from '../../../permissions/require-permissions.decorator';
import { PgLdspBoardRepository, type LdspBoardActor, type LdspBoardQuery } from '../adapters/pg-ldsp-board-repository';
import { classifyLdspMove, LDSP_STAGE_LABELS, LDSP_STAGES, ldspStageNeeds } from '../domain/ldsp-stage';
import { LdspBoardRuntimeConfigService } from '../ldsp-board-runtime-config.service';

const moveSchema = z.object({
  stage: z.enum(LDSP_STAGES),
  /** Version of the card the screen showed (0 — the order had no card yet). */
  version: z.number().int().min(0),
  /** Version of the saw order the screen showed: a folder that changed meanwhile is not moved blindly. */
  orderVersion: z.number().int().min(0),
  /** The reader has looked at the changed composition of the order and confirms the stage for it. */
  confirmComposition: z.boolean().optional(),
}).strict();

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * «ЛДСП-работы»: the saw orders by production stage (к распилу → распилено → закромлено → присажено → готово).
 * A card is a whole saw order; it is moved by hand.
 */
@ApiTags('LDSP board')
@ApiBearerAuth('bearerAuth')
@Controller()
@UseGuards(PermissionsGuard)
export class LdspBoardController {
  constructor(
    @Inject(PgLdspBoardRepository) private readonly board: PgLdspBoardRepository,
    @Inject(LdspBoardRuntimeConfigService) private readonly config: LdspBoardRuntimeConfigService,
  ) {}

  @ApiOperation({ summary: 'The board: saw orders by stage' })
  @Get('ldsp-board') @RequirePermissions(['ldsp_board.view'])
  async index(@Query() query: Record<string, unknown>, @Req() request: RequestWithCurrentUser) {
    this.requireEnabled();
    const user = currentUser(request);
    const columns = await this.board.board(parseBoardQuery(query));
    return {
      columns: columns.map((column) => ({ ...column, title: LDSP_STAGE_LABELS[column.stage] })),
      canManage: user.permissions.includes('ldsp_board.manage'),
    };
  }

  @ApiOperation({ summary: 'Move a card to a stage, or confirm its stage for a changed composition' })
  @Put('ldsp-board/cards/:orderId/stage') @RequirePermissions(['ldsp_board.manage'])
  async move(@Param('orderId') orderId: string, @Body() body: unknown, @Req() request: RequestWithCurrentUser) {
    this.requireEnabled();
    const parsed = moveSchema.safeParse(body);
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректные параметры переноса');
    const id = parseOrderId(orderId);
    const actor = boardActor(request);
    const input = parsed.data;
    return this.board.transaction(async (tx) => {
      // The order first, then its card: the intake of folders takes the same lock before it merges orders.
      const order = await this.board.lockOrder(tx, id);
      if (!order) throw new ApiError(404, 'LDSP_BOARD_ORDER_NOT_FOUND', 'Заказ не найден');
      if (order.mergedIntoOrderId !== null) {
        throw new ApiError(409, 'LDSP_BOARD_ORDER_MERGED', 'Заказ объединён с другим', { mergedIntoOrderId: order.mergedIntoOrderId });
      }
      const needs = ldspStageNeeds(order.totals);
      const kind = classifyLdspMove(order.card.stage, input.stage, needs);
      const hasCard = order.card.version > 0;
      // The same rule as the mark of the board: the stage was confirmed for another composition of the order.
      const changed = hasCard && order.fingerprint !== order.card.confirmedFingerprint;
      const confirming = input.confirmComposition === true && changed;
      // The exact repeat of a move that is already done: nothing to change, whatever version the screen had.
      if (kind === 'same' && !confirming) return (await this.board.card(tx, id))!;
      if (input.version !== order.card.version || input.orderVersion !== order.orderVersion) {
        throw new ApiError(409, 'LDSP_BOARD_STALE', 'Карточка изменилась, пока вы работали. Обновите доску.');
      }
      if (kind === 'forbidden') {
        throw new ApiError(422, 'LDSP_BOARD_MOVE_NOT_ALLOWED', 'Так перенести нельзя: карточка идёт на следующий этап или назад');
      }
      if (kind === 'forward' && changed && !confirming) {
        throw new ApiError(409, 'LDSP_BOARD_COMPOSITION_CHANGED',
          'Состав заказа изменился после отметки этапа. Проверьте заказ и подтвердите состав.');
      }
      if (kind === 'same') {
        await this.board.writeMove(tx, order, { kind: 'confirm_composition', toStage: order.card.stage, actor });
      } else {
        await this.board.writeMove(tx, order, { kind: 'move', toStage: input.stage, actor });
      }
      return (await this.board.card(tx, id))!;
    });
  }

  @ApiOperation({ summary: 'Journal of the moves of a card' })
  @Get('ldsp-board/cards/:orderId/moves') @RequirePermissions(['ldsp_board.view'])
  async moves(@Param('orderId') orderId: string) {
    this.requireEnabled();
    const items = await this.board.moves(parseOrderId(orderId));
    if (!items) throw new ApiError(404, 'LDSP_BOARD_ORDER_NOT_FOUND', 'Заказ не найден');
    return { items };
  }

  private requireEnabled(): void {
    if (!this.config.enabled()) throw new ApiError(503, 'LDSP_BOARD_DISABLED', 'Раздел «ЛДСП-работы» сейчас выключен');
  }
}

function currentUser(request: RequestWithCurrentUser): CurrentUser {
  if (!request.user) throw new ApiError(401, 'AUTH_REQUIRED', 'Authentication required');
  return request.user;
}

function boardActor(request: RequestWithCurrentUser): LdspBoardActor {
  const user = currentUser(request);
  if (!request.requestId) throw new ApiError(500, 'INTERNAL_ERROR', 'Missing request id');
  return { userId: Number(user.id), username: user.username, role: user.role ?? null, requestId: request.requestId };
}

function parseOrderId(value: string): number {
  if (!/^\d{1,15}$/.test(value) || Number(value) < 1) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный номер заказа');
  return Number(value);
}

/** `q`, `dateFrom`, `dateTo` (YYYY-MM-DD), `workshopCopy` (true), `doneDays` (1–365, default 7). */
export function parseBoardQuery(query: Record<string, unknown>): LdspBoardQuery {
  const date = (value: unknown): string | null => (typeof value === 'string' && DATE.test(value) && !Number.isNaN(Date.parse(value)) ? value : null);
  const days = typeof query.doneDays === 'string' && /^\d{1,3}$/.test(query.doneDays) ? Number(query.doneDays) : 7;
  return {
    q: typeof query.q === 'string' && query.q.trim() ? query.q.trim().slice(0, 200) : null,
    dateFrom: date(query.dateFrom), dateTo: date(query.dateTo),
    workshopCopy: query.workshopCopy === 'true',
    doneDays: days >= 1 && days <= 365 ? days : 7,
  };
}
