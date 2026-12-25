import { Body, Controller, Get, HttpCode, Inject, Post, Req, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ApiError } from '../../common/errors/api-error';
import type { BackendEnv } from '../../config/env.validation';
import type { CurrentUser, RequestWithCurrentUser } from '../../permissions/current-user';
import { PermissionsGuard } from '../../permissions/permissions.guard';
import { RequirePermissions } from '../../permissions/require-permissions.decorator';
import { CLIENT_NAME_MAX, CREATION_WINDOW_PERMISSIONS, ClientFromCounterpartyRepository, visibleTo, type CreateResult } from './client-counterparty-creation.repository';
import { ClientCounterpartyAutocreateService } from './client-counterparty-creation.service';
import { parseRefKey1c } from './supplier-counterparty.repository';
import { SupplierOnecContactsService } from './supplier-onec-contacts.service';

export const CREATE_MAX = 50;
const version = z.string().regex(/^[0-9a-f]{64}$/);
const createSchema = z.object({
  items: z.array(z.object({
    refKey1c: z.string(), decisionVersion: version, clientName: z.string().trim().min(2).max(CLIENT_NAME_MAX).nullable().optional(),
  }).strict()).min(1).max(CREATE_MAX),
}).strict();
const linkSchema = z.object({ refKey1c: z.string(), clientId: z.number().int().positive(), decisionVersion: version }).strict();

/** «Контрагенты 1С без клиента»: 1C counterparties of the saw orders that no ERP client is linked to. */
@ApiTags('Party contacts')
@ApiBearerAuth('bearerAuth')
@Controller('client-counterparty-creation')
@UseGuards(PermissionsGuard)
export class ClientCounterpartyCreationController {
  constructor(
    @Inject(ClientFromCounterpartyRepository) private readonly repository: ClientFromCounterpartyRepository,
    @Inject(ClientCounterpartyAutocreateService) private readonly autocreate: ClientCounterpartyAutocreateService,
    @Inject(SupplierOnecContactsService) private readonly onecContacts: SupplierOnecContactsService,
    @Inject(ConfigService) private readonly config: ConfigService<BackendEnv, true>,
  ) {}

  @ApiOperation({ summary: '1C counterparties of the saw orders without a client, by group: match, similar, new; the last automatic pass' })
  @Get() @RequirePermissions([...CREATION_WINDOW_PERMISSIONS])
  async list(@Req() request: RequestWithCurrentUser) {
    const { user } = actor(request);
    const { available, complete, candidates } = await this.repository.list(this.series());
    return {
      available, complete,
      candidates: candidates.map((candidate) => visibleTo(user, candidate)),
      autocreate: this.autocreate.lastReport(),
    };
  }

  @ApiOperation({ summary: 'Create clients from counterparties: each its own transaction, only while the decision the person saw still holds' })
  @Post() @HttpCode(200) @RequirePermissions([...CREATION_WINDOW_PERMISSIONS])
  async create(@Body() body: unknown, @Req() request: RequestWithCurrentUser) {
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', `Некорректный запрос создания клиентов (не более ${CREATE_MAX})`);
    const items = parsed.data.items.map((item) => ({ ...item, refKey1c: parseRefKey1c(item.refKey1c), clientName: item.clientName ?? null }));
    if (new Set(items.map((item) => item.refKey1c)).size !== items.length) throw new ApiError(422, 'VALIDATION_ERROR', 'Контрагент в запросе не должен повторяться');
    const { user, requestId } = actor(request);
    const results: CreateResult[] = [];
    for (const item of items) results.push(await this.repository.create({ ...item, bulk: items.length > 1 }, Number(user.id), requestId, this.series()));
    this.onecContacts.syncClientsSoon(results.flatMap((result) => (result.status === 'created' && result.clientId !== null ? [result.clientId] : [])), user, requestId);
    return { results };
  }

  @ApiOperation({ summary: 'Link a counterparty to one of the clients shown for it (never replaces a link of the client)' })
  @Post('link') @HttpCode(200) @RequirePermissions([...CREATION_WINDOW_PERMISSIONS])
  async link(@Body() body: unknown, @Req() request: RequestWithCurrentUser) {
    const parsed = linkSchema.safeParse(body);
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный запрос сопоставления');
    const { user, requestId } = actor(request);
    const result = await this.repository.link({ ...parsed.data, refKey1c: parseRefKey1c(parsed.data.refKey1c) }, Number(user.id), requestId, this.series());
    if (result.status === 'linked' && result.clientId !== null) this.onecContacts.syncClientsSoon([result.clientId], user, requestId);
    return result;
  }

  private series(): string | null {
    return this.config.get('BACKEND_ONEC_ORDER_NUMBER_SERIES', { infer: true }) || null;
  }
}

function actor(request: RequestWithCurrentUser): { user: CurrentUser; requestId: string } {
  if (!request.user) throw new ApiError(401, 'AUTH_REQUIRED', 'Authentication required');
  if (!request.requestId) throw new ApiError(500, 'INTERNAL_ERROR', 'Missing request id');
  return { user: request.user, requestId: request.requestId };
}
