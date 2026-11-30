import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { ApiError } from '../../../common/errors/api-error';

/**
 * Errors of the agent API in the shape of the agent's contract: a flat `{ code, message, latestRevisionNo?,
 * fields? }` — not the `{ error: { … } }` envelope of the rest of ERP. The agent reacts to the status and the code.
 */
@Catch()
export class BazisAgentErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(BazisAgentErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<{
      status(code: number): { json(body: unknown): void }; setHeader(name: string, value: string): void;
    }>();
    if (exception instanceof ApiError) {
      const details = exception.details ?? {};
      if (exception.statusCode === 503 || exception.statusCode === 429) response.setHeader('Retry-After', '60');
      response.status(exception.statusCode).json({
        code: exception.code, message: exception.message,
        ...(typeof details.latestRevisionNo === 'number' ? { latestRevisionNo: details.latestRevisionNo } : {}),
        ...(Array.isArray(details.fields) ? { fields: details.fields } : {}),
      });
      return;
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      response.status(status).json({ code: status === 404 ? 'NOT_FOUND' : 'ORDER_INVALID', message: exception.message });
      return;
    }
    this.logger.error(`Bazis agent API failure: ${exception instanceof Error ? exception.stack ?? exception.message : String(exception)}`);
    // An unexpected failure is an unknown outcome for the agent: it asks `GET revision` before sending again.
    response.status(500).json({ code: 'INTERNAL_ERROR', message: 'Internal error' });
  }
}
