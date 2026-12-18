import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ApiError } from '../../../common/errors/api-error';
import type { CurrentUser, RequestWithCurrentUser } from '../../../permissions/current-user';
import { PermissionsGuard } from '../../../permissions/permissions.guard';
import { appendOrderReadVisibilitySql } from '../../../permissions/policies/order-read-scope-sql';
import { RequirePermissions } from '../../../permissions/require-permissions.decorator';
import { newRegistrationCode, PgBazisAgentsAdminRepository } from '../adapters/pg-bazis-agents-admin-repository';
import { OnecCustomerDocumentsReadService } from '../../onec-sync/application/onec-customer-documents-read.service';
import { PgBazisSawOnecRepository, type OnecOrderDocument } from '../adapters/pg-bazis-saw-onec-repository';
import { PgBazisSawReadRepository, type BazisSawListQuery, type BazisSawReadScope } from '../adapters/pg-bazis-saw-read-repository';
import { PgBazisSawRepository } from '../adapters/pg-bazis-saw-repository';
import { BazisSawOnecMatchService, type MatchUser } from '../application/bazis-saw-onec-match.service';
import { BazisSawRuntimeConfigService } from '../bazis-saw-runtime-config.service';
import { automaticCandidates, splitOnecNumber } from '../domain/bazis-onec-match';

export const BAZIS_SAW_SCREEN_SOURCE = 'bazis_saw_orders_screen';
export const BAZIS_SAW_PAGE_MAX = 100;

const codeSchema = z.object({
  managerUserId: z.number().int().positive().nullable().optional(),
  isNewWorkshop: z.boolean().optional(),
  note: z.string().trim().max(200).nullable().optional(),
}).strict();

const agentPatchSchema = z.object({
  mode: z.enum(['normal', 'pause_delivery', 'disabled']).optional(),
  isNewWorkshop: z.boolean().optional(),
  managerUserId: z.number().int().positive().nullable().optional(),
  /** The name shown instead of the technical name of the computer; null or blank takes it back. */
  displayName: z.string().max(100).nullable().optional(),
}).strict().refine((value) => Object.keys(value).length > 0);

const cuttingChoiceSchema = z.object({
  folder: z.string().min(1).max(400),
  /** The cutting to count; null takes the manual choice back (the latest one counts again). */
  materialKey: z.string().min(1).max(400).nullable(),
  version: z.number().int().nonnegative(),
}).strict();

const onecLinkSchema = z.object({
  sourceId: z.number().int().positive(),
  refKey: z.string().uuid(),
  version: z.number().int().nonnegative(),
}).strict();
const versionSchema = z.object({ version: z.number().int().nonnegative() }).strict();
const notInOnecSchema = z.object({
  version: z.number().int().nonnegative(),
  reason: z.string().trim().max(300).nullable().optional(),
}).strict();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * «Заказы Базис-распила»: the list and the card of the orders the agents send, and the administration of those
 * agents. Reads only; the sums of the linked 1C order are selected for `bazis_saw_orders.view_financials` alone.
 */
@ApiTags('Bazis saw orders')
@ApiBearerAuth('bearerAuth')
@Controller()
@UseGuards(PermissionsGuard)
export class BazisSawOrdersController {
  constructor(
    @Inject(PgBazisSawReadRepository) private readonly reads: PgBazisSawReadRepository,
    @Inject(PgBazisAgentsAdminRepository) private readonly agents: PgBazisAgentsAdminRepository,
    @Inject(PgBazisSawRepository) private readonly orders: PgBazisSawRepository,
    @Inject(BazisSawRuntimeConfigService) private readonly config: BazisSawRuntimeConfigService,
    @Inject(PgBazisSawOnecRepository) private readonly onec: PgBazisSawOnecRepository,
    @Inject(BazisSawOnecMatchService) private readonly matcher: BazisSawOnecMatchService,
    @Inject(OnecCustomerDocumentsReadService) private readonly onecOrders: OnecCustomerDocumentsReadService,
  ) {}

  @ApiOperation({ summary: 'Orders from the Bazis cutting folders: search, filters, pages' })
  @Get('bazis-saw-orders') @RequirePermissions(['bazis_saw_orders.view'])
  async index(@Query() query: Record<string, unknown>, @Req() request: RequestWithCurrentUser) {
    this.requireEnabled();
    const user = actor(request).user;
    const parsed = parseListQuery(query);
    const { items, total } = await this.reads.list(parsed, readScope(user));
    // `clientId` echoes an applied client filter: a client card reads the list only when the backend confirms it, so a
    // backend without the filter can never show it the orders of every client.
    return { items, total, page: parsed.page, pageSize: parsed.pageSize, ...(parsed.clientId !== null ? { clientId: parsed.clientId } : {}), ...rights(user) };
  }

  @ApiOperation({ summary: 'One order: materials, sources (computers), revisions, folder events, the linked 1C order' })
  @Get('bazis-saw-orders/:orderId') @RequirePermissions(['bazis_saw_orders.view'])
  async one(@Param('orderId') orderId: string, @Req() request: RequestWithCurrentUser) {
    this.requireEnabled();
    const user = actor(request).user;
    const card = await this.reads.card(parseId(orderId), readScope(user));
    if (!card) throw new ApiError(404, 'BAZIS_SAW_ORDER_NOT_FOUND', 'Заказ не найден');
    if ('mergedIntoOrderId' in card && Object.keys(card).length === 1) {
      // A copy that was joined to its original: the client opens the original.
      throw new ApiError(409, 'BAZIS_SAW_ORDER_MERGED', 'Заказ объединён с другим', { mergedIntoOrderId: card.mergedIntoOrderId });
    }
    const financials = canSeeFinancials(user);
    const whole = card as Record<string, unknown>;
    const onec = (whole.onec ?? null) as Record<string, unknown> | null;
    const linked = onec?.kind === 'linked';
    // An order without a decision shows what the automatic part sees: nothing yet, or several to choose from.
    const found = onec ? [] : await this.onec.candidatesOf(whole.numberValue as number | null, whole.orderDate as string);
    const candidates = found.map((item) => candidateView(item, whole.numberPrefix as string, financials));
    const automatic = candidates.filter((item) => item.automatic).length;
    const onecState = onec ? (linked ? 'linked' : 'not_in_onec') : automatic > 1 ? 'ambiguous' : 'not_found';
    return {
      ...card, onecState, onecCandidates: candidates, matchingEnabled: this.matcher.enabled(),
      onecPayments: financials && linked ? await this.onecPayments(onec!.documentId) : null,
      ...rights(user),
    };
  }

  @ApiOperation({ summary: '1C customer orders found by a piece of the number, to link one by hand' })
  @Get('bazis-saw-orders/:orderId/onec-candidates') @RequirePermissions(['bazis_saw_orders.manage'])
  async onecSearch(@Param('orderId') orderId: string, @Query('q') q: unknown, @Req() request: RequestWithCurrentUser) {
    this.requireEnabled();
    const user = actor(request).user;
    const prefix = await this.reads.numberPrefix(parseId(orderId));
    if (prefix === null) throw new ApiError(404, 'BAZIS_SAW_ORDER_NOT_FOUND', 'Заказ не найден');
    const text = typeof q === 'string' ? q.trim().slice(0, 50) : '';
    if (text.length < 2) throw new ApiError(422, 'VALIDATION_ERROR', 'Введите не меньше двух знаков номера');
    const found = await this.onec.search(text);
    return { items: found.map((item) => candidateView(item, prefix, canSeeFinancials(user))) };
  }

  @ApiOperation({ summary: 'Link the order to a 1C customer order by hand (the automatic matching leaves it alone afterwards)' })
  @Post('bazis-saw-orders/:orderId/onec-link') @HttpCode(200) @RequirePermissions(['bazis_saw_orders.manage'])
  async onecLink(@Param('orderId') orderId: string, @Body() body: unknown, @Req() request: RequestWithCurrentUser) {
    this.requireEnabled();
    const parsed = onecLinkSchema.safeParse(body ?? {});
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный заказ 1С');
    return this.matcher.linkManually(parseId(orderId), parsed.data, matchUser(request));
  }

  @ApiOperation({ summary: 'Take back a manual link or the mark «не заказ 1С»; the automatic matching decides again' })
  @Post('bazis-saw-orders/:orderId/onec-unlink') @HttpCode(200) @RequirePermissions(['bazis_saw_orders.manage'])
  async onecUnlink(@Param('orderId') orderId: string, @Body() body: unknown, @Req() request: RequestWithCurrentUser) {
    this.requireEnabled();
    const parsed = versionSchema.safeParse(body ?? {});
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный запрос');
    return this.matcher.unlink(parseId(orderId), parsed.data, matchUser(request));
  }

  @ApiOperation({ summary: 'Mark the order as having no order in 1C: the automatic matching stops looking' })
  @Post('bazis-saw-orders/:orderId/not-in-onec') @HttpCode(200) @RequirePermissions(['bazis_saw_orders.manage'])
  async notInOnec(@Param('orderId') orderId: string, @Body() body: unknown, @Req() request: RequestWithCurrentUser) {
    this.requireEnabled();
    const parsed = notInOnecSchema.safeParse(body ?? {});
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный запрос');
    return this.matcher.markNotInOnec(parseId(orderId), { version: parsed.data.version, reason: parsed.data.reason ?? null }, matchUser(request));
  }

  @ApiOperation({ summary: 'Match every order with 1C again now' })
  @Post('bazis-saw-orders/rematch') @HttpCode(200) @RequirePermissions(['bazis_saw_orders.manage'])
  async rematch(@Req() request: RequestWithCurrentUser) {
    this.requireEnabled();
    return this.matcher.rematch(matchUser(request));
  }

  /** Paid and shipped by the 1C order, by the calculation of the 1C screens; nothing when the 1C module is off. */
  private async onecPayments(documentId: unknown): Promise<{ paid: string | null; shipped: string | null } | null> {
    const id = Number(documentId);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    try {
      const order = await this.onecOrders.getOrder(id);
      return { paid: order.paid ?? null, shipped: order.shipped ?? null };
    } catch {
      return null;
    }
  }

  @ApiOperation({ summary: 'The whole document of the order as the agent sent it: every part, sheet, offcut and service' })
  @Get('bazis-saw-orders/:orderId/document') @RequirePermissions(['bazis_saw_orders.view'])
  async document(@Param('orderId') orderId: string) {
    this.requireEnabled();
    const answer = await this.reads.document(parseId(orderId));
    if (!answer) throw new ApiError(404, 'BAZIS_SAW_ORDER_NOT_FOUND', 'Заказ не найден');
    if ('mergedIntoOrderId' in answer && Object.keys(answer).length === 1) {
      throw new ApiError(409, 'BAZIS_SAW_ORDER_MERGED', 'Заказ объединён с другим', { mergedIntoOrderId: answer.mergedIntoOrderId });
    }
    return answer;
  }

  @ApiOperation({ summary: 'Choose which cutting of a material folder counts, or return to the automatic choice (the latest one)' })
  @Put('bazis-saw-orders/:orderId/cutting-choices') @HttpCode(200) @RequirePermissions(['bazis_saw_orders.manage'])
  async chooseCutting(@Param('orderId') orderId: string, @Body() body: unknown, @Req() request: RequestWithCurrentUser) {
    this.requireEnabled();
    const parsed = cuttingChoiceSchema.safeParse(body ?? {});
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный выбор раскроя');
    const { user, requestId } = actor(request);
    const userId = Number(user.id);
    const id = parseId(orderId);
    const { folder, materialKey, version } = parsed.data;
    return this.orders.transaction(async (tx) => {
      const order = await this.orders.lockOrder(tx, id);
      if (!order) throw new ApiError(404, 'BAZIS_SAW_ORDER_NOT_FOUND', 'Заказ не найден');
      if (order.mergedIntoOrderId !== null) {
        throw new ApiError(409, 'BAZIS_SAW_ORDER_MERGED', 'Заказ объединён с другим', { mergedIntoOrderId: order.mergedIntoOrderId });
      }
      if (order.version !== version) {
        throw new ApiError(409, 'BAZIS_SAW_ORDER_STALE', 'Заказ изменился. Обновите страницу и повторите', { version: order.version });
      }
      const stateOf = (states: { folder: string; activeMaterialKey: string; basis: string }[]) => {
        const state = states.find((item) => item.folder === folder);
        return { folder, activeMaterialKey: state?.activeMaterialKey ?? null, basis: state?.basis ?? null };
      };
      // The recompute also removes a choice whose cutting is gone, so what is stored below is what applies.
      const before = { ...stateOf(await this.orders.recomputeCuttings(tx, id)), storedChoice: await this.orders.storedCuttingChoice(tx, id, folder) };
      // The request asks for what is already stored: nothing is written, not even the time of the choice.
      if (before.storedChoice === materialKey) {
        return { orderId: id, version: order.version, folder, activeMaterialKey: before.activeMaterialKey, basis: before.basis, changed: false };
      }
      const cuttings = await this.orders.cuttingsOfFolder(tx, id, folder);
      if (cuttings.length < 2) throw new ApiError(422, 'BAZIS_SAW_CUTTING_UNKNOWN', 'В этой папке материала нет нескольких раскроев');
      if (materialKey !== null && !cuttings.includes(materialKey)) {
        throw new ApiError(422, 'BAZIS_SAW_CUTTING_UNKNOWN', 'Такого раскроя в папке материала нет');
      }
      await this.orders.setCuttingChoice(tx, id, folder, materialKey, userId);
      const after = { ...stateOf(await this.orders.recomputeCuttings(tx, id)), storedChoice: materialKey };
      const nextVersion = await this.orders.bumpOrderVersionByUser(tx, id);
      await this.orders.audit(tx, {
        event: 'bazis_saw_order.cutting_chosen', entityId: id,
        actor: { kind: 'user', userId, username: user.username, role: user.role, requestId }, source: BAZIS_SAW_SCREEN_SOURCE,
        before, after, metadata: { folder, requested: materialKey === null ? 'auto' : 'manual' }, dims: { orderId: id },
      });
      await this.orders.outbox(tx, 'bazis_saw_order.cutting_changed', `bazis_saw_order:${id}:cutting:v${nextVersion}`, id,
        { folder, activeMaterialKey: after.activeMaterialKey, basis: after.basis, previousMaterialKey: before.activeMaterialKey,
          storedChoice: after.storedChoice, previousStoredChoice: before.storedChoice },
        { requestId, actor: 'user', actorUserId: userId, source: BAZIS_SAW_SCREEN_SOURCE });
      return { orderId: id, version: nextVersion, folder, activeMaterialKey: after.activeMaterialKey, basis: after.basis, changed: true };
    });
  }

  @ApiOperation({ summary: 'Agents on the computers and the registration codes not used yet' })
  @Get('bazis-agents') @RequirePermissions(['bazis_saw_orders.agents.manage'])
  async agentsIndex() {
    this.requireEnabled();
    return { agents: await this.agents.list(), pendingCodes: await this.agents.pendingCodes() };
  }

  @ApiOperation({ summary: 'Issue a one-time registration code (valid 24 hours; shown once)' })
  @Post('bazis-agents/registration-codes') @HttpCode(201) @RequirePermissions(['bazis_saw_orders.agents.manage'])
  async issueCode(@Body() body: unknown, @Req() request: RequestWithCurrentUser) {
    this.requireEnabled();
    const parsed = codeSchema.safeParse(body ?? {});
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректные параметры кода регистрации');
    const { user, requestId } = actor(request);
    const userId = Number(user.id);
    const code = newRegistrationCode();
    const managerUserId = parsed.data.managerUserId ?? null;
    const stored = await this.agents.transaction(async (tx) => {
      if (managerUserId !== null && !(await this.agents.userExists(tx, managerUserId))) {
        throw new ApiError(422, 'VALIDATION_ERROR', 'Пользователь не найден');
      }
      const row = await this.agents.insertCode(tx, {
        code, managerUserId, isNewWorkshop: parsed.data.isNewWorkshop ?? false, note: parsed.data.note ?? null, createdBy: userId,
      });
      // The code itself never reaches the audit: only that one was issued, for whom and until when.
      await this.orders.audit(tx, {
        event: 'bazis_saw.registration_code_issued', entityType: 'bazis_agent_registration_code', entityId: row.codeId,
        actor: { kind: 'user', userId, username: user.username, role: user.role, requestId }, source: BAZIS_SAW_SCREEN_SOURCE,
        after: { codeId: row.codeId, managerUserId, isNewWorkshop: parsed.data.isNewWorkshop ?? false,
          note: parsed.data.note ?? null, expiresAt: row.expiresAt },
      });
      return row;
    });
    return { codeId: stored.codeId, registrationCode: code, expiresAt: stored.expiresAt };
  }

  @ApiOperation({ summary: 'Switch an agent off for good: its key stops working, its catalogs are freed' })
  @Post('bazis-agents/:agentId/revoke') @HttpCode(200) @RequirePermissions(['bazis_saw_orders.agents.manage'])
  async revoke(@Param('agentId') agentId: string, @Req() request: RequestWithCurrentUser) {
    this.requireEnabled();
    const { user, requestId } = actor(request);
    const id = parseAgentId(agentId);
    await this.agents.transaction(async (tx) => {
      const agent = await this.agents.lockAgent(tx, id);
      if (!agent) throw new ApiError(404, 'BAZIS_AGENT_NOT_FOUND', 'Агент не найден');
      if (agent.revokedAt !== null) return; // a repeated request changes nothing and writes nothing
      await this.agents.revoke(tx, id, Number(user.id));
      await this.orders.audit(tx, {
        event: 'bazis_saw.agent_revoked', entityType: 'bazis_agent', entityId: id,
        actor: { kind: 'user', userId: Number(user.id), username: user.username, role: user.role, requestId },
        source: BAZIS_SAW_SCREEN_SOURCE, before: { revoked: false, machineName: agent.machineName },
        after: { revoked: true, reason: 'manual' }, dims: { agentId: id },
      });
    });
    return { agentId: id, revoked: true };
  }

  @ApiOperation({ summary: 'Change the mode of an agent, its «новый цех» mark, its manager or its own name' })
  @Patch('bazis-agents/:agentId') @RequirePermissions(['bazis_saw_orders.agents.manage'])
  async update(@Param('agentId') agentId: string, @Body() body: unknown, @Req() request: RequestWithCurrentUser) {
    this.requireEnabled();
    const parsed = agentPatchSchema.safeParse(body);
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректные параметры агента');
    const { user, requestId } = actor(request);
    const id = parseAgentId(agentId);
    return this.agents.transaction(async (tx) => {
      const before = await this.agents.lockAgent(tx, id);
      if (!before) throw new ApiError(404, 'BAZIS_AGENT_NOT_FOUND', 'Агент не найден');
      if (before.revokedAt !== null) throw new ApiError(409, 'BAZIS_AGENT_REVOKED', 'Агент отключён, изменить его нельзя');
      const managerUserId = parsed.data.managerUserId;
      if (managerUserId !== undefined && managerUserId !== null && !(await this.agents.userExists(tx, managerUserId))) {
        throw new ApiError(422, 'VALIDATION_ERROR', 'Пользователь не найден');
      }
      // The mark decides whether a folder is an original or a copy when its source is created. Changing it for a
      // computer that has already sent folders would leave those sources with the wrong role, so it is refused:
      // the mark is set with the registration code, before the first upload.
      if (parsed.data.isNewWorkshop !== undefined && parsed.data.isNewWorkshop !== before.isNewWorkshop
        && await this.agents.hasSources(tx, id)) {
        throw new ApiError(409, 'BAZIS_AGENT_HAS_ORDERS',
          'Компьютер уже прислал заказы: отметку «новый цех» менять нельзя. Отключите его и зарегистрируйте заново с нужной отметкой');
      }
      const displayName = typeof parsed.data.displayName === 'string' ? parsed.data.displayName.trim() || null : parsed.data.displayName;
      const after = await this.agents.update(tx, id, { ...parsed.data, displayName });
      const pick = (row: typeof before) => ({ mode: row.mode, isNewWorkshop: row.isNewWorkshop, managerUserId: row.managerUserId, displayName: row.displayName });
      if (JSON.stringify(pick(before)) !== JSON.stringify(pick(after))) {
        await this.orders.audit(tx, {
          event: 'bazis_saw.agent_updated', entityType: 'bazis_agent', entityId: id,
          actor: { kind: 'user', userId: Number(user.id), username: user.username, role: user.role, requestId },
          source: BAZIS_SAW_SCREEN_SOURCE, before: pick(before), after: pick(after), dims: { agentId: id },
        });
      }
      return after;
    });
  }

  private requireEnabled(): void {
    if (!this.config.get().enabled) {
      throw new ApiError(503, 'BAZIS_SAW_ORDERS_DISABLED', 'Раздел «Заказы Базис-распила» сейчас выключен');
    }
  }
}

const canSeeFinancials = (user: CurrentUser): boolean => user.permissions.includes('bazis_saw_orders.view_financials');

/** Data of other screens goes out only with the right of that screen (and within the reader's order visibility). */
const readScope = (user: CurrentUser): BazisSawReadScope => ({
  financials: canSeeFinancials(user),
  clients: user.permissions.includes('clients.view'),
  cutSets: user.permissions.includes('cut.view'),
  orderVisibility: user.permissions.includes('orders.view')
    ? (params, alias) => appendOrderReadVisibilitySql(params, user, alias) : null,
});

const rights = (user: CurrentUser) => ({
  canViewFinancials: canSeeFinancials(user),
  canManage: user.permissions.includes('bazis_saw_orders.manage'),
  canManageAgents: user.permissions.includes('bazis_saw_orders.agents.manage'),
});

function actor(request: RequestWithCurrentUser): { user: CurrentUser; requestId: string } {
  if (!request.user) throw new ApiError(401, 'AUTH_REQUIRED', 'Authentication required');
  if (!request.requestId) throw new ApiError(500, 'INTERNAL_ERROR', 'Missing request id');
  return { user: request.user, requestId: request.requestId };
}

function matchUser(request: RequestWithCurrentUser): MatchUser {
  const { user, requestId } = actor(request);
  return { userId: Number(user.id), username: user.username, role: user.role, requestId };
}

/** A 1C order as a candidate on the card; the sum only with the financial right. */
function candidateView(item: OnecOrderDocument, orderPrefix: string, financials: boolean) {
  return {
    sourceId: item.sourceId, refKey: item.refKey, number: item.number, date: item.docDate,
    counterpartyName: item.counterpartyName, posted: item.posted, series: splitOnecNumber(item.number).series,
    // Of a series the automatic part links by itself; another series («МДФ-648») only a person links.
    automatic: automaticCandidates([item], orderPrefix).length === 1,
    ...(financials ? { amount: item.amount, currency: item.currency } : {}),
  };
}

function parseId(value: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный идентификатор');
  return id;
}

function parseAgentId(value: string): string {
  if (!UUID.test(value)) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный идентификатор агента');
  return value.toLowerCase();
}

/** `q`, `page`, `pageSize` (≤ 100), `onec` (linked|unlinked), `cutSet` (linked|unlinked), `workshopCopy` (true), `client` (with|without), `dateFrom`, `dateTo` (YYYY-MM-DD), `tzOffset` (minutes ahead of UTC). */
export function parseListQuery(query: Record<string, unknown>): BazisSawListQuery {
  const int = (value: unknown, fallback: number, max: number): number => {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 1 ? Math.min(parsed, max) : fallback;
  };
  const date = (value: unknown): string | null =>
    typeof value === 'string' && DATE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ? value : null;
  // Minutes ahead of UTC, as a browser reports them; anything else counts as UTC.
  const offset = (value: unknown): number => {
    const parsed = typeof value === 'string' && /^-?\d{1,3}$/.test(value) ? Number(value) : 0;
    return parsed >= -840 && parsed <= 840 ? parsed : 0;
  };
  // A client filter that cannot be read is refused: dropping it would show the orders of every client.
  let clientId: number | null = null;
  if (query.clientId !== undefined) {
    const parsed = typeof query.clientId === 'string' && /^\d{1,10}$/.test(query.clientId) ? Number(query.clientId) : 0;
    if (parsed < 1 || parsed > 2_147_483_647) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректный клиент');
    clientId = parsed;
  }
  return {
    q: typeof query.q === 'string' && query.q.trim() ? query.q.trim().slice(0, 200) : null,
    page: int(query.page, 1, 100_000),
    pageSize: int(query.pageSize, 50, BAZIS_SAW_PAGE_MAX),
    onec: query.onec === 'linked' || query.onec === 'unlinked' ? query.onec : null,
    cutSet: query.cutSet === 'linked' || query.cutSet === 'unlinked' ? query.cutSet : null,
    workshopCopy: query.workshopCopy === 'true',
    client: query.client === 'with' || query.client === 'without' ? query.client : null,
    dateFrom: date(query.dateFrom),
    dateTo: date(query.dateTo),
    tzOffsetMinutes: offset(query.tzOffset),
    clientId,
  };
}
