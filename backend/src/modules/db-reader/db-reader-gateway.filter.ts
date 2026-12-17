import { ArgumentsHost, Catch, ExceptionFilter, Logger } from '@nestjs/common';
import { ApiError } from '../../common/errors/api-error';

interface FlatResponse {
  status(code: number): FlatResponse;
  setHeader(name: string, value: string): void;
  json(body: unknown): void;
  headersSent?: boolean;
}

/**
 * Errors of the DB reader agents' API keep its own contract: a flat body {code, message}, no caching, Retry-After on
 * 429 and 503. Never the request line, the query string or a driver message in a log (plan §18.5).
 */
@Catch()
export class DbReaderGatewayErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(DbReaderGatewayErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<FlatResponse>();
    if (response.headersSent) return;
    response.setHeader('Cache-Control', 'no-store');
    if (exception instanceof ApiError) {
      if (exception.statusCode === 429) {
        const resetMs = Number((exception.details as { resetMs?: unknown } | undefined)?.resetMs);
        response.setHeader('Retry-After', String(Number.isFinite(resetMs) && resetMs > 0 ? Math.ceil(resetMs / 1000) : 60));
      } else if (exception.statusCode === 503) {
        response.setHeader('Retry-After', '30');
      }
      response.status(exception.statusCode).json({ code: exception.code, message: exception.message });
      return;
    }
    this.logger.error(`DB reader API failure (${(exception as { code?: string } | null)?.code ?? 'error'})`);
    response.status(500).json({ code: 'DB_READER_INTERNAL', message: 'Внутренняя ошибка шлюза' });
  }
}
