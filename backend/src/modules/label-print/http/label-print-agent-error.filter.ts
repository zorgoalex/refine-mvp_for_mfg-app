import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { ApiError } from '../../../common/errors/api-error';

/**
 * Errors of the label print agent API in the flat shape the agent reads: `{ code, message, fields? }` — not the
 * `{ error: { … } }` envelope of the rest of ERP. The agent reacts to the status: 5xx and 429 are retried, a 422
 * is final for the request.
 */
@Catch()
export class LabelPrintAgentErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(LabelPrintAgentErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<{
      status(code: number): { json(body: unknown): void }; setHeader(name: string, value: string): void;
    }>();
    if (exception instanceof ApiError) {
      const details = exception.details ?? {};
      if (exception.statusCode === 503 || exception.statusCode === 429) response.setHeader('Retry-After', '60');
      response.status(exception.statusCode).json({
        code: exception.code, message: exception.message,
        ...(Array.isArray(details.fields) ? { fields: details.fields } : {}),
      });
      return;
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      response.status(status).json({ code: status === 404 ? 'NOT_FOUND' : 'REQUEST_INVALID', message: exception.message });
      return;
    }
    this.logger.error(`Label print agent API failure: ${exception instanceof Error ? exception.stack ?? exception.message : String(exception)}`);
    // Nothing is known to be stored: the agent sends the batch again, and repeats are recognised by the event id.
    response.setHeader('Retry-After', '60');
    response.status(503).json({ code: 'NOT_STORED_RETRYABLE', message: 'Internal error, retry' });
  }
}
