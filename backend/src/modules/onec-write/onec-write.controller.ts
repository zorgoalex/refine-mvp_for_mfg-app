import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ApiError } from '../../common/errors/api-error';
import type { CurrentUser, RequestWithCurrentUser } from '../../permissions/current-user';
import { PermissionsGuard } from '../../permissions/permissions.guard';
import { RequirePermissions } from '../../permissions/require-permissions.decorator';
import { OnecWriteService } from './onec-write.service';

const createSchema = z.object({ expectedPayloadHash: z.string().min(1).max(128) }).strict();
// The last retry creates attempt 1000: every persisted attempt stays reachable for «Разрешить» (max 1000).
const retrySchema = z.object({ expectedAttemptNo: z.number().int().min(1).max(999) }).strict();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const resolveSchema = z.object({
  expectedState: z.enum(['needs_reconciliation', 'outcome_unknown', 'in_flight']),
  expectedAttemptNo: z.number().int().min(1).max(1000),
  expectedEvidenceSeq: z.number().int().min(0).max(1_000_000),
  action: z.enum(['link', 'absent', 'cancel']),
  refKey1c: z.string().regex(UUID).optional(),
}).strict().refine((body) => (body.action === 'link') === (body.refKey1c !== undefined), { message: 'refKey1c only with link' });

/**
 * ERP → 1C writes (plan 1c-agent 2026-12-21 slice C3): the counterparty of a client. Every route needs the right on the
 * client plus `onec.write.request` (explicit grant); the service reads both again in its transaction.
 */
@ApiTags('1C writes')
@ApiBearerAuth('bearerAuth')
@Controller()
@UseGuards(PermissionsGuard)
export class OnecWriteController {
  constructor(@Inject(OnecWriteService) private readonly writes: OnecWriteService) {}

  @ApiOperation({ summary: 'The write of a client into 1C as a counterparty: the current one and a preview of a new one' })
  @Get('clients/:id/onec-write/counterparty') @RequirePermissions(['clients.view', 'clients.update', 'onec.write.request'])
  async state(@Param('id') id: string, @Req() request: RequestWithCurrentUser) {
    return this.writes.counterpartyState(parseId(id), actor(request).user);
  }

  @ApiOperation({ summary: 'Create the counterparty of a client in 1C (Idempotency-Key required)' })
  @Post('clients/:id/onec-write/counterparty') @HttpCode(201) @RequirePermissions(['clients.view', 'clients.update', 'onec.write.request'])
  async create(@Param('id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: string | string[] | undefined, @Req() request: RequestWithCurrentUser) {
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный запрос');
    const { user, requestId } = actor(request);
    return this.writes.createCounterparty(parseId(id), parsed.data, idempotencyKey(key), user, { requestId, correlationId: correlationOf(request) });
  }

  @ApiOperation({ summary: 'Send the same approved write again after an attempt that ended without an answer of 1C' })
  @Post('onec-write/intents/:intentId/retry') @HttpCode(200) @RequirePermissions(['clients.view', 'clients.update', 'onec.write.request'])
  async retry(@Param('intentId') intentId: string, @Body() body: unknown, @Req() request: RequestWithCurrentUser) {
    const parsed = retrySchema.safeParse(body);
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный запрос');
    const { user, requestId } = actor(request);
    await this.requireClientIntent(intentId);
    return this.writes.retry(intentId, parsed.data.expectedAttemptNo, user, { requestId, correlationId: correlationOf(request) });
  }

  @ApiOperation({ summary: '«Разрешить»: link the counterparty found in 1C, state that 1C has none, or cancel a write that never reached 1C' })
  @Post('onec-write/intents/:intentId/resolve') @HttpCode(200) @RequirePermissions(['clients.view', 'clients.update', 'onec.write.request'])
  async resolve(@Param('intentId') intentId: string, @Body() body: unknown, @Req() request: RequestWithCurrentUser) {
    const parsed = resolveSchema.safeParse(body);
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный запрос');
    const { user, requestId } = actor(request);
    await this.requireClientIntent(intentId);
    const action = parsed.data.action === 'link' ? { action: 'link' as const, refKey1c: parsed.data.refKey1c! }
      : parsed.data.action === 'cancel' ? { action: 'cancel' as const } : { action: 'absent' as const };
    return this.writes.resolve(intentId, action,
      { state: parsed.data.expectedState, attemptNo: parsed.data.expectedAttemptNo, evidenceSeq: parsed.data.expectedEvidenceSeq }, user,
      { requestId, correlationId: correlationOf(request) });
  }

  /** This slice writes clients only; an intent of another entity is not reachable through these rights. */
  private async requireClientIntent(intentId: string): Promise<void> {
    if (!UUID.test(intentId)) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный идентификатор');
    const entity = await this.writes.intentEntity(intentId);
    if (!entity || entity.entityType !== 'client') throw new ApiError(404, 'ONEC_WRITE_NOT_FOUND', 'Запись в 1С не найдена');
  }
}

function actor(request: RequestWithCurrentUser): { user: CurrentUser; requestId: string } {
  if (!request.user) throw new ApiError(401, 'AUTH_REQUIRED', 'Authentication required');
  if (!request.requestId) throw new ApiError(500, 'INTERNAL_ERROR', 'Missing request id');
  return { user: request.user, requestId: request.requestId };
}

function parseId(value: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный идентификатор');
  return id;
}

function idempotencyKey(value: string | string[] | undefined): string {
  const key = Array.isArray(value) ? value[0] : value;
  if (!key || key.length < 8 || key.length > 200) throw new ApiError(422, 'IDEMPOTENCY_KEY_REQUIRED', 'Нужен заголовок Idempotency-Key (8–200 символов)');
  return key;
}

/**
 * The correlation of one user action through the command, the agent and the audit: the client's `X-Correlation-Id` when
 * it is a UUID, otherwise a new one (the command and the audit links keep UUIDs).
 */
function correlationOf(request: RequestWithCurrentUser): string {
  const header = (request as RequestWithCurrentUser & { headers?: Record<string, string | string[] | undefined> }).headers?.['x-correlation-id'];
  const value = Array.isArray(header) ? header[0] : header;
  return typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : randomUUID();
}
