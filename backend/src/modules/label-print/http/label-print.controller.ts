import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ApiError } from '../../../common/errors/api-error';
import type { CurrentUser, RequestWithCurrentUser } from '../../../permissions/current-user';
import { PermissionsGuard } from '../../../permissions/permissions.guard';
import { RequirePermissions } from '../../../permissions/require-permissions.decorator';
import { LABEL_PRINT_SCREEN_SOURCE, PgLabelPrintAgentsRepository, type LabelPrintActor } from '../adapters/pg-label-print-agents-repository';
import {
  newLabelPrintRegistrationCode, PgLabelPrintReadRepository, type LabelPrintEventsQuery,
} from '../adapters/pg-label-print-read-repository';
import { PgLabelPrintSawOrdersRepository } from '../adapters/pg-label-print-saw-orders-repository';
import { LABEL_PRINT_EVENT_TYPES, stationConfigSchema, type LabelPrintEventType } from '../domain/label-print-event';
import { LabelPrintRuntimeConfigService } from '../label-print-runtime-config.service';

export const LABEL_PRINT_PAGE_MAX = 200;

const stationSchema = z.object({
  code: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,49}$/),
  title: z.string().trim().min(1).max(200),
}).strict();

const stationPatchSchema = z.object({
  /** `configVersion` the form was opened with: a station changed since then is not overwritten. */
  version: z.number().int().positive(),
  title: z.string().trim().min(1).max(200).optional(),
  config: stationConfigSchema.optional(),
}).strict().refine((value) => value.title !== undefined || value.config !== undefined);

const codeSchema = z.object({ note: z.string().trim().max(200).nullable().optional() }).strict();
const agentPatchSchema = z.object({ mode: z.enum(['enabled', 'disabled']) }).strict();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * «Печать бирок»: the journal of label print jobs the agent of the saw centre sends, daily totals, the state of
 * the stations and the administration of their agents. Reads only, except the agent administration.
 */
@ApiTags('Label print')
@ApiBearerAuth('bearerAuth')
@Controller()
@UseGuards(PermissionsGuard)
export class LabelPrintController {
  constructor(
    @Inject(PgLabelPrintReadRepository) private readonly reads: PgLabelPrintReadRepository,
    @Inject(PgLabelPrintAgentsRepository) private readonly agents: PgLabelPrintAgentsRepository,
    @Inject(LabelPrintRuntimeConfigService) private readonly config: LabelPrintRuntimeConfigService,
    @Inject(PgLabelPrintSawOrdersRepository) private readonly sawOrders: PgLabelPrintSawOrdersRepository,
  ) {}

  @ApiOperation({ summary: 'Journal of label print events, newest first' })
  @Get('label-print/events') @RequirePermissions(['label_print.view'])
  async events(@Query() query: Record<string, unknown>, @Req() request: RequestWithCurrentUser) {
    this.requireEnabled();
    const parsed = parseEventsQuery(query);
    const page = await this.reads.events(parsed);
    const user = actor(request).user;
    // The folder of a row leads to its saw order and its «Базис-раскрой» set — only for a reader of those screens;
    // the check of the cutting file of a label is for every reader of the journal.
    const scope = { sawOrders: user.permissions.includes('bazis_saw_orders.view'), cutSets: user.permissions.includes('cut.view') };
    const links = await this.sawOrders.journalLinks(
      page.items.map((row) => ({ stationId: row.stationId as number, eventId: row.eventId as string })),
      scope);
    const byKey = new Map(links.map((link) => [`${link.stationId}:${link.eventId}`, link]));
    const items = page.items.map((row) => {
      const link = byKey.get(`${row.stationId as number}:${row.eventId as string}`);
      return { ...row, sawOrderId: link?.sawOrderId ?? null, cutSet: link?.cutSet ?? null, xbirCheck: link?.xbirCheck ?? null };
    });
    return { ...page, items, page: parsed.page, pageSize: parsed.pageSize, rights: rights(user) };
  }

  @ApiOperation({ summary: 'Totals by day of the reader, counted from the events' })
  @Get('label-print/daily') @RequirePermissions(['label_print.view'])
  async daily(@Query() query: Record<string, unknown>) {
    this.requireEnabled();
    const parsed = parseEventsQuery(query);
    return { days: await this.reads.daily(parsed) };
  }

  @ApiOperation({ summary: 'Stations, their working agent and whether it is on line' })
  @Get('label-print/stations') @RequirePermissions(['label_print.view'])
  async stations() {
    this.requireEnabled();
    return { stations: await this.reads.stations(new Date()) };
  }

  @ApiOperation({ summary: 'Agents of the stations and the registration codes not used yet' })
  @Get('label-print/agents') @RequirePermissions(['label_print.agents.manage'])
  async agentsIndex() {
    this.requireEnabled();
    return { agents: await this.reads.agents(), pendingCodes: await this.reads.pendingCodes() };
  }

  @ApiOperation({ summary: 'Add a station (a machine whose label printer is watched)' })
  @Post('label-print/stations') @HttpCode(201) @RequirePermissions(['label_print.agents.manage'])
  async createStation(@Body() body: unknown, @Req() request: RequestWithCurrentUser) {
    this.requireEnabled();
    const parsed = stationSchema.safeParse(body);
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректные параметры станка');
    const who = userActor(request);
    return this.reads.transaction(async (tx) => {
      const station = await this.reads.insertStation(tx, { code: parsed.data.code, title: parsed.data.title, createdBy: who.userId });
      if (!station) throw new ApiError(409, 'LABEL_PRINT_STATION_EXISTS', 'Станок с таким кодом уже есть');
      await this.agents.audit(tx, {
        event: 'label_print.station_created', entityType: 'label_print_station', entityId: station.stationId,
        actor: who, source: LABEL_PRINT_SCREEN_SOURCE, after: { code: station.code, title: station.title },
        dims: { stationId: station.stationId },
      });
      return station;
    });
  }

  @ApiOperation({ summary: 'Rename a station or change the settings its agent reads' })
  @Patch('label-print/stations/:stationId') @RequirePermissions(['label_print.agents.manage'])
  async updateStation(@Param('stationId') stationId: string, @Body() body: unknown, @Req() request: RequestWithCurrentUser) {
    this.requireEnabled();
    const parsed = stationPatchSchema.safeParse(body);
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректные параметры станка');
    const who = userActor(request);
    const id = parseId(stationId);
    return this.reads.transaction(async (tx) => {
      const before = await this.reads.lockStation(tx, id);
      if (!before) throw new ApiError(404, 'LABEL_PRINT_STATION_NOT_FOUND', 'Станок не найден');
      if (before.configVersion !== parsed.data.version) {
        throw new ApiError(409, 'LABEL_PRINT_STATION_STALE', 'Настройки станка изменились. Откройте их заново и повторите',
          { configVersion: before.configVersion });
      }
      const after = await this.reads.updateStation(tx, id, { title: parsed.data.title, config: parsed.data.config });
      const pick = (row: typeof before) => ({ title: row.title, config: row.config, configVersion: row.configVersion });
      if (JSON.stringify(pick(before)) !== JSON.stringify(pick(after))) {
        await this.agents.audit(tx, {
          event: 'label_print.station_updated', entityType: 'label_print_station', entityId: id,
          actor: who, source: LABEL_PRINT_SCREEN_SOURCE, before: pick(before), after: pick(after), dims: { stationId: id },
        });
      }
      return after;
    });
  }

  @ApiOperation({ summary: 'Issue a one-time registration code for a station (valid 24 hours; shown once)' })
  @Post('label-print/stations/:stationId/registration-codes') @HttpCode(201) @RequirePermissions(['label_print.agents.manage'])
  async issueCode(@Param('stationId') stationId: string, @Body() body: unknown, @Req() request: RequestWithCurrentUser) {
    this.requireEnabled();
    const parsed = codeSchema.safeParse(body ?? {});
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректные параметры кода регистрации');
    const who = userActor(request);
    const id = parseId(stationId);
    const code = newLabelPrintRegistrationCode();
    const stored = await this.reads.transaction(async (tx) => {
      const station = await this.reads.lockStation(tx, id);
      if (!station) throw new ApiError(404, 'LABEL_PRINT_STATION_NOT_FOUND', 'Станок не найден');
      const row = await this.reads.insertCode(tx, { code, stationId: id, note: parsed.data.note ?? null, createdBy: who.userId });
      // The code itself never reaches the audit: only that one was issued, for which station and until when.
      await this.agents.audit(tx, {
        event: 'label_print.registration_code_issued', entityType: 'label_print_registration_code', entityId: row.codeId,
        actor: who, source: LABEL_PRINT_SCREEN_SOURCE,
        after: { codeId: row.codeId, stationId: id, stationCode: station.code, note: parsed.data.note ?? null, expiresAt: row.expiresAt },
        dims: { stationId: id, codeId: row.codeId },
      });
      return row;
    });
    return { codeId: stored.codeId, registrationCode: code, expiresAt: stored.expiresAt };
  }

  @ApiOperation({ summary: 'Switch an agent off for good: its key stops working' })
  @Post('label-print/agents/:agentId/revoke') @HttpCode(200) @RequirePermissions(['label_print.agents.manage'])
  async revoke(@Param('agentId') agentId: string, @Req() request: RequestWithCurrentUser) {
    this.requireEnabled();
    const who = userActor(request);
    const id = parseAgentId(agentId);
    await this.reads.transaction(async (tx) => {
      const agent = await this.reads.lockAgent(tx, id);
      if (!agent) throw new ApiError(404, 'LABEL_PRINT_AGENT_NOT_FOUND', 'Агент не найден');
      if (agent.revokedAt !== null) return; // a repeated request changes nothing and writes nothing
      await this.reads.revokeAgent(tx, id, who.userId);
      await this.agents.audit(tx, {
        event: 'label_print.agent_revoked', entityType: 'label_print_agent', entityId: id,
        actor: who, source: LABEL_PRINT_SCREEN_SOURCE, before: { revoked: false, machineName: agent.machineName },
        after: { revoked: true, reason: 'manual' }, dims: { agentId: id, stationId: agent.stationId },
      });
    });
    return { agentId: id, revoked: true };
  }

  @ApiOperation({ summary: 'Pause or resume the intake of an agent (it keeps its queue while disabled)' })
  @Patch('label-print/agents/:agentId') @RequirePermissions(['label_print.agents.manage'])
  async updateAgent(@Param('agentId') agentId: string, @Body() body: unknown, @Req() request: RequestWithCurrentUser) {
    this.requireEnabled();
    const parsed = agentPatchSchema.safeParse(body);
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Некорректные параметры агента');
    const who = userActor(request);
    const id = parseAgentId(agentId);
    return this.reads.transaction(async (tx) => {
      const before = await this.reads.lockAgent(tx, id);
      if (!before) throw new ApiError(404, 'LABEL_PRINT_AGENT_NOT_FOUND', 'Агент не найден');
      if (before.revokedAt !== null) throw new ApiError(409, 'LABEL_PRINT_AGENT_REVOKED', 'Агент отключён, изменить его нельзя');
      if (before.mode !== parsed.data.mode) {
        await this.reads.setAgentMode(tx, id, before.stationId, parsed.data.mode);
        await this.agents.audit(tx, {
          event: 'label_print.agent_mode_changed', entityType: 'label_print_agent', entityId: id,
          actor: who, source: LABEL_PRINT_SCREEN_SOURCE, before: { mode: before.mode }, after: { mode: parsed.data.mode },
          dims: { agentId: id, stationId: before.stationId },
        });
      }
      return { agentId: id, mode: parsed.data.mode };
    });
  }

  private requireEnabled(): void {
    if (!this.config.get().enabled) {
      throw new ApiError(503, 'LABEL_PRINT_DISABLED', 'Раздел «Печать бирок» сейчас выключен');
    }
  }
}

const rights = (user: CurrentUser) => ({ canManageAgents: user.permissions.includes('label_print.agents.manage') });

function actor(request: RequestWithCurrentUser): { user: CurrentUser; requestId: string } {
  if (!request.user) throw new ApiError(401, 'AUTH_REQUIRED', 'Authentication required');
  if (!request.requestId) throw new ApiError(500, 'INTERNAL_ERROR', 'Missing request id');
  return { user: request.user, requestId: request.requestId };
}

function userActor(request: RequestWithCurrentUser): Extract<LabelPrintActor, { kind: 'user' }> {
  const { user, requestId } = actor(request);
  return { kind: 'user', userId: Number(user.id), username: user.username, role: user.role, requestId };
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

/** `page`, `pageSize` (≤ 200), `dateFrom`, `dateTo` (YYYY-MM-DD), `tzOffset` (minutes ahead of UTC), `type` (comma list), `stationId`, `q`. */
export function parseEventsQuery(query: Record<string, unknown>): LabelPrintEventsQuery {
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
  const types = typeof query.type === 'string'
    ? query.type.split(',').filter((item): item is LabelPrintEventType => (LABEL_PRINT_EVENT_TYPES as readonly string[]).includes(item))
    : [];
  const station = Number(query.stationId);
  const q = typeof query.q === 'string' ? query.q.trim().slice(0, 200) : '';
  return {
    page: int(query.page, 1, 100_000), pageSize: int(query.pageSize, 50, LABEL_PRINT_PAGE_MAX),
    dateFrom: date(query.dateFrom), dateTo: date(query.dateTo), tzOffset: offset(query.tzOffset),
    types: [...new Set(types)], stationId: Number.isSafeInteger(station) && station > 0 ? station : null, q: q.length > 0 ? q : null,
  };
}
