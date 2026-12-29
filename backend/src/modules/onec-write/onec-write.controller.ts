import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ApiError } from '../../common/errors/api-error';
import type { CurrentUser, RequestWithCurrentUser } from '../../permissions/current-user';
import { PermissionsGuard } from '../../permissions/permissions.guard';
import { RequirePermissions } from '../../permissions/require-permissions.decorator';
import { FilmNomenclatureRepository } from './film-nomenclature.repository';
import { OnecWriteService } from './onec-write.service';

const createSchema = z.object({ expectedPayloadHash: z.string().min(1).max(128) }).strict();
const createFilmSchema = z.object({ expectedPayloadHash: z.string().min(1).max(128), confirmedSimilarHash: z.string().regex(/^[0-9a-f]{64}$/).optional() }).strict();
// The last retry creates attempt 1000: every persisted attempt stays reachable for «Разрешить» (max 1000).
const retrySchema = z.object({ expectedAttemptNo: z.number().int().min(1).max(999) }).strict();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const resolveSchema = z.object({
  expectedState: z.enum(['needs_reconciliation', 'outcome_unknown', 'in_flight']),
  expectedAttemptNo: z.number().int().min(1).max(1000),
  expectedEvidenceSeq: z.number().int().min(0).max(1_000_000),
  action: z.enum(['link', 'keep', 'absent', 'cancel']),
  refKey1c: z.string().regex(UUID).optional(),
  replaceLink: z.literal(true).optional(),
}).strict().refine((body) => (body.action === 'link') === (body.refKey1c !== undefined), { message: 'refKey1c only with link' })
  .refine((body) => body.action === 'link' || body.replaceLink === undefined, { message: 'replaceLink only with link' });

const linkFilmSchema = z.object({ refKey1c: z.string().regex(UUID), expectedRefKey1c: z.string().regex(UUID).nullable() }).strict();

/**
 * ERP → 1C writes (plan 1c-agent 2026-12-21 slice C3): the counterparty of a client and the nomenclature of a film. Every route needs the
 * right on the entity plus `onec.write.request` (explicit grant); the service reads both again in its transaction.
 */
@ApiTags('1C writes')
@ApiBearerAuth('bearerAuth')
@Controller()
@UseGuards(PermissionsGuard)
export class OnecWriteController {
  constructor(
    @Inject(OnecWriteService) private readonly writes: OnecWriteService,
    @Inject(FilmNomenclatureRepository) private readonly films: FilmNomenclatureRepository,
  ) {}

  @ApiOperation({ summary: 'The write of a client into 1C as a counterparty: the current one and a preview of a new one' })
  @Get('clients/:id/onec-write/counterparty') @RequirePermissions(['clients.view', 'clients.update', 'onec.write.request'])
  async state(@Param('id') id: string, @Req() request: RequestWithCurrentUser) {
    return this.writes.state('client', parseId(id), actor(request).user);
  }

  @ApiOperation({ summary: 'Create the counterparty of a client in 1C (Idempotency-Key required)' })
  @Post('clients/:id/onec-write/counterparty') @HttpCode(201) @RequirePermissions(['clients.view', 'clients.update', 'onec.write.request'])
  async create(@Param('id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: string | string[] | undefined, @Req() request: RequestWithCurrentUser) {
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный запрос');
    const { user, requestId } = actor(request);
    return this.writes.create('client', parseId(id), parsed.data, idempotencyKey(key), user, { requestId, correlationId: correlationOf(request) });
  }

  @ApiOperation({ summary: 'The write of a film into 1C as nomenclature: the current one and a preview of a new one' })
  @Get('films/:id/onec-write/nomenclature') @RequirePermissions(['references.manage', 'onec.write.request'])
  async filmState(@Param('id') id: string, @Req() request: RequestWithCurrentUser) {
    return this.writes.state('film', parseId(id), actor(request).user);
  }

  @ApiOperation({ summary: 'Create the nomenclature of a film in 1C (Idempotency-Key required; similar names need a confirmation)' })
  @Post('films/:id/onec-write/nomenclature') @HttpCode(201) @RequirePermissions(['references.manage', 'onec.write.request'])
  async createFilm(@Param('id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: string | string[] | undefined, @Req() request: RequestWithCurrentUser) {
    const parsed = createFilmSchema.safeParse(body);
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный запрос');
    const { user, requestId } = actor(request);
    return this.writes.create('film', parseId(id), parsed.data, idempotencyKey(key), user, { requestId, correlationId: correlationOf(request) });
  }

  @ApiOperation({ summary: 'Search the 1C nomenclature a film may be linked to' })
  @Get('film-nomenclature') @RequirePermissions(['references.manage'])
  async filmNomenclature(@Query('search') search: unknown) {
    const text = typeof search === 'string' ? search.trim().slice(0, 100) : '';
    return { items: text.length >= 2 ? await this.films.search(text) : [] };
  }

  @ApiOperation({ summary: 'The 1C nomenclature a film is linked to: its name and code (null — not linked or not known yet)' })
  @Get('films/:id/onec-nomenclature') @RequirePermissions(['references.manage'])
  async filmLinkedNomenclature(@Param('id') id: string) {
    return { item: await this.films.linkedItem(parseId(id)) };
  }

  @ApiOperation({ summary: 'Link a film to 1C nomenclature (Idempotency-Key required; compare-and-swap on the previous link)' })
  @Put('films/:id/onec-nomenclature') @RequirePermissions(['references.manage'])
  async linkFilm(@Param('id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: string | string[] | undefined, @Req() request: RequestWithCurrentUser) {
    const parsed = linkFilmSchema.safeParse(body);
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный запрос');
    const { user, requestId } = actor(request);
    return this.films.setLink(parseId(id), parsed.data.refKey1c, parsed.data.expectedRefKey1c?.toLowerCase() ?? null, idempotencyKey(key), user,
      { requestId, correlationId: correlationOf(request) });
  }

  @ApiOperation({ summary: 'Send the same approved write again after an attempt that ended without an answer of 1C' })
  @Post('onec-write/intents/:intentId/retry') @HttpCode(200) @RequirePermissions(['onec.write.request'])
  async retry(@Param('intentId') intentId: string, @Body() body: unknown, @Req() request: RequestWithCurrentUser) {
    const parsed = retrySchema.safeParse(body);
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный запрос');
    const { user, requestId } = actor(request);
    await this.requireIntent(intentId, user);
    return this.writes.retry(intentId, parsed.data.expectedAttemptNo, user, { requestId, correlationId: correlationOf(request) });
  }

  @ApiOperation({ summary: '«Разрешить»: link the object found in 1C, keep the current link, state that 1C has none, or cancel a write that never reached 1C' })
  @Post('onec-write/intents/:intentId/resolve') @HttpCode(200) @RequirePermissions(['onec.write.request'])
  async resolve(@Param('intentId') intentId: string, @Body() body: unknown, @Req() request: RequestWithCurrentUser) {
    const parsed = resolveSchema.safeParse(body);
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный запрос');
    const { user, requestId } = actor(request);
    await this.requireIntent(intentId, user);
    const action = parsed.data.action === 'link' ? { action: 'link' as const, refKey1c: parsed.data.refKey1c!, replaceLink: parsed.data.replaceLink }
      : { action: parsed.data.action };
    return this.writes.resolve(intentId, action,
      { state: parsed.data.expectedState, attemptNo: parsed.data.expectedAttemptNo, evidenceSeq: parsed.data.expectedEvidenceSeq }, user,
      { requestId, correlationId: correlationOf(request) });
  }

  /**
   * The rights on the entity of the intent: a stranger learns nothing about it (404). The service reads the same rights
   * again in its transaction.
   */
  private async requireIntent(intentId: string, user: CurrentUser): Promise<void> {
    if (!UUID.test(intentId)) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный идентификатор');
    const entity = await this.writes.intentEntity(intentId);
    if (!entity || !this.writes.kindOf(entity.entityType).permissions.every((permission) => user.permissions.includes(permission))) {
      throw new ApiError(404, 'ONEC_WRITE_NOT_FOUND', 'Запись в 1С не найдена');
    }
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
