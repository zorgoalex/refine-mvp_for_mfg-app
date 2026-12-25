import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { ApiError, createInternalError, formatApiError } from './api-error';

interface RequestWithRequestId {
  requestId?: string;
  method?: string;
  url?: string;
}

@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const request = context.getRequest<RequestWithRequestId>();
    const response = context.getResponse();
    const requestId = request.requestId ?? 'req_unknown';

    if (exception instanceof ApiError) {
      response.status(exception.statusCode).json(formatApiError(exception, requestId));
      return;
    }

    if (exception instanceof HttpException) {
      const statusCode = exception.getStatus();
      const responseBody = exception.getResponse();
      const message =
        typeof responseBody === 'object' && responseBody !== null && 'message' in responseBody
          ? String((responseBody as { message: unknown }).message)
          : exception.message;

      response
        .status(statusCode)
        .json(formatApiError(new ApiError(statusCode, 'HTTP_ERROR', message), requestId));
      return;
    }

    const merged = clientMergedError(exception);
    if (merged) {
      response.status(merged.statusCode).json(formatApiError(merged, requestId));
      return;
    }

    const bazisClient = bazisProjectClientError(exception);
    if (bazisClient) {
      response.status(bazisClient.statusCode).json(formatApiError(bazisClient, requestId));
      return;
    }

    const engineerKept = dowelingDesignEngineerKeptError(exception);
    if (engineerKept) {
      response.status(engineerKept.statusCode).json(formatApiError(engineerKept, requestId));
      return;
    }

    const guard = mapDatabaseGuardError(exception);
    if (guard) {
      response.status(guard.statusCode).json(formatApiError(guard, requestId));
      return;
    }

    this.logger.error(
      `Unhandled exception requestId=${requestId} method=${request.method ?? 'UNKNOWN'} path=${request.url ?? 'UNKNOWN'} error=${describeException(exception)}`,
      exception instanceof Error ? exception.stack : undefined,
    );
    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json(createInternalError(requestId));
  }
}

/**
 * A write that referenced a client merged into another one (the guard triggers of migration 268), from any path that
 * does not map it itself: a conflict with the client to use instead.
 */
export function clientMergedError(exception: unknown): ApiError | null {
  const error = exception as { code?: unknown; constraint?: unknown; detail?: unknown } | null;
  if (!error || error.code !== '23514' || error.constraint !== 'chk_client_not_merged') return null;
  const detail = typeof error.detail === 'string' ? error.detail : '';
  const merged = /merged_client_id=(\d+)/.exec(detail)?.[1];
  const survivor = /survivor_id=(\d+)/.exec(detail)?.[1];
  return new ApiError(409, 'CLIENT_MERGED', 'Клиент объединён с другим клиентом; выберите остающегося клиента', {
    mergedClientId: merged ? Number(merged) : null, survivorId: survivor ? Number(survivor) : null,
  });
}

/**
 * The read-only invariant triggers of migration 279 (a Bazis project card, its live orders and its attached XML share
 * one client), from any write path that does not map it itself — order save, restore from the trash, snapshot import,
 * order created from Bazis XML, group client change: a conflict naming the card.
 */
export function bazisProjectClientError(exception: unknown): ApiError | null {
  const error = exception as { code?: unknown; constraint?: unknown; detail?: unknown } | null;
  if (!error || error.code !== '23514' || error.constraint !== 'chk_bazis_project_client') return null;
  const detail = typeof error.detail === 'string' ? error.detail : '';
  const card = /dowelingOrderId=(\d+)/.exec(detail)?.[1];
  return new ApiError(409, 'BAZIS_PROJECT_CLIENT_MISMATCH',
    'Клиент Базис-проекта не совпадает с клиентом заказа. Отвяжите Базис-проект или выберите заказ того же клиента', {
      dowelingOrderId: card ? Number(card) : null,
    });
}

/**
 * The trigger of migration 326: a set design engineer of a Bazis project card cannot be removed. Any writer that
 * reaches it (an order save of an older client, a restore) answers 422 instead of 500.
 */
export function dowelingDesignEngineerKeptError(exception: unknown): ApiError | null {
  const error = exception as { code?: unknown; constraint?: unknown } | null;
  if (!error || error.code !== '23514' || error.constraint !== 'chk_doweling_orders_design_engineer_kept') return null;
  return new ApiError(422, 'VALIDATION_ERROR', 'Конструктора Базис-проекта нельзя убрать', { field: 'designEngineerId' });
}

function describeException(exception: unknown): string {
  if (exception instanceof Error) {
    return exception.message;
  }
  if (typeof exception === 'string') {
    return exception;
  }
  return 'Unknown non-Error exception';
}

/**
 * DB guard triggers of production rounds («Переделка», migrations 274–276) raise
 * P0001 with a stable code as the message. They fire on any write path (order
 * save, status change, automation, Bitrix, …); answer 409 with that code instead
 * of an opaque 500.
 */
const DATABASE_GUARD_MESSAGES: Readonly<Record<string, string>> = {
  ORDER_REWORK_REQUIRES_COMMAND: 'Статус «Переделка» ставится только командой переделки',
  ORDER_REWORK_ROUND_OPEN_AT_TERMINAL: 'У заказа открыт круг переделки',
  ORDER_REWORK_STATUS_WITHOUT_ROUND: 'Статус «Переделка» возможен только при открытом круге переделки',
  STAGE_EVENT_WRITE_REQUIRES_BACKEND: 'Отметка этапов выполняется через сервер. Обновите страницу',
  STAGE_EVENT_ROUND_MISMATCH: 'Отметка этапа не относится к текущему кругу производства',
  STAGE_EVENT_PAST_ROUND_DELETE: 'Отметку прошлого круга производства удалить нельзя',
  STAGE_EVENT_PAST_ROUND_UPDATE: 'Отметку прошлого круга производства изменить нельзя',
  STAGE_EVENT_IDENTITY_IMMUTABLE: 'Отметку этапа нельзя перенести в другой круг, заказ или этап',
};

export function mapDatabaseGuardError(exception: unknown): ApiError | null {
  const candidate = exception as { code?: unknown; message?: unknown } | null;
  if (!candidate || candidate.code !== 'P0001' || typeof candidate.message !== 'string') {
    return null;
  }
  const code = candidate.message.trim();
  const message = DATABASE_GUARD_MESSAGES[code];
  return message ? new ApiError(409, code, message) : null;
}
