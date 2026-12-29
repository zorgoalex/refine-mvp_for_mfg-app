import { Body, Controller, Get, HttpCode, Inject, Logger, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { z } from 'zod';
import { ApiError } from '../../../common/errors/api-error';
import {
  LABEL_PRINT_AGENT_AUDIT_SOURCE, PgLabelPrintAgentsRepository, type LabelPrintAgentContext,
} from '../adapters/pg-label-print-agents-repository';
import { LABEL_PRINT_BATCH_MAX, parseLabelPrintEvent, type ParsedLabelPrintEvent } from '../domain/label-print-event';
import { ACCEPTED_EVENTS_HEADER, isXbirRead, parseXbirRead, XBIR_READ_TYPE, type ParsedXbirRead } from '../domain/label-print-xbir-read';
import {
  LabelPrintAgentAuthGuard, LabelPrintAllowDisabledAgent, LabelPrintNoAgentKey, type LabelPrintAgentRequest,
} from './label-print-agent-auth.guard';
import { LabelPrintAgentErrorFilter } from './label-print-agent-error.filter';

/**
 * Unknown fields are allowed: the agent also sends the station id set at its installation. ERP does not use it —
 * the station is the one the code was issued for — and returns that station in the answer.
 */
const registerSchema = z.object({
  registrationCode: z.string().trim().min(10).max(100),
  machineName: z.string().trim().min(1).max(200),
  agentVersion: z.string().trim().min(1).max(50),
}).passthrough();

/** The heartbeat is the agent's own report: stored as sent, only its size and a few fields are checked. */
const heartbeatSchema = z.object({
  state: z.string().max(50).optional(),
  stateReason: z.string().max(1000).nullish(),
  queueLength: z.number().int().nonnegative().optional(),
  quarantined: z.number().int().nonnegative().optional(),
  lastEventAt: z.string().max(64).nullish(),
  agentTime: z.string().max(64).nullish(),
  agentVersion: z.string().max(50).optional(),
  sources: z.record(z.string().max(100), z.string().max(200)).optional(),
}).passthrough();

const eventsSchema = z.object({ events: z.array(z.unknown()).min(1).max(LABEL_PRINT_BATCH_MAX) }).passthrough();

type AgentResponse = { setHeader(name: string, value: string): unknown; status(code: number): AgentResponse; json(body: unknown): void; end(): void };

/** At most one audit row per agent per hour about event ids that came back with another content. */
const CONFLICT_AUDIT_WINDOW_MS = 3_600_000;

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new ApiError(422, 'REQUEST_INVALID', 'Тело запроса не по схеме',
      { fields: [...new Set(result.error.issues.map((issue) => issue.path.join('.') || 'body'))].slice(0, 20) });
  }
  return result.data;
}

const agentOf = (request: LabelPrintAgentRequest): LabelPrintAgentContext => {
  if (!request.labelPrintAgent) throw new ApiError(401, 'UNAUTHORIZED', 'Agent key required');
  return request.labelPrintAgent;
};

/**
 * The API of the label print agent (the saw centre computer): registration, heartbeat, configuration and the
 * journal of print events. Outside /api/v1, on the agent listener only.
 */
// The literal equals LABEL_PRINT_AGENT_API_PATH (the OpenAPI route parity test reads the prefix from the source).
@ApiExcludeController()
@Controller('api/integration/print-agents/v1')
@UseGuards(LabelPrintAgentAuthGuard)
@UseFilters(LabelPrintAgentErrorFilter)
export class LabelPrintAgentController {
  private readonly logger = new Logger(LabelPrintAgentController.name);
  private readonly conflictAuditAt = new Map<string, number>();

  constructor(
    @Inject(PgLabelPrintAgentsRepository) private readonly agents: PgLabelPrintAgentsRepository,
    @Inject(LabelPrintAgentAuthGuard) private readonly guard: LabelPrintAgentAuthGuard,
  ) {}

  @Post('register')
  @LabelPrintNoAgentKey()
  @HttpCode(200)
  async register(@Body() body: unknown, @Req() request: LabelPrintAgentRequest) {
    const input = parse(registerSchema, body);
    const preAuth = request.labelPrintPreAuth!;
    const registered = await this.agents.transaction(async (tx) => {
      const result = await this.agents.register(tx, { code: input.registrationCode, machineName: input.machineName, agentVersion: input.agentVersion });
      if (!result) return null;
      await this.agents.audit(tx, {
        event: 'label_print.agent_registered', entityType: 'label_print_agent', entityId: result.agent.agentId,
        actor: { kind: 'agent', agent: { ...result.agent, requestId: preAuth.requestId } }, source: LABEL_PRINT_AGENT_AUDIT_SOURCE,
        after: { machineName: result.agent.machineName, stationId: result.agent.stationId, stationCode: result.agent.stationCode,
          agentVersion: input.agentVersion, supersededAgentIds: result.supersededAgentIds },
        dims: { codeId: result.codeId },
      });
      // The key of every previous agent of the station stopped working in this transaction: each gets its own row,
      // found by its own id.
      for (const previousId of result.supersededAgentIds) {
        await this.agents.audit(tx, {
          event: 'label_print.agent_superseded', entityType: 'label_print_agent', entityId: previousId,
          actor: { kind: 'agent', agent: { ...result.agent, requestId: preAuth.requestId } }, source: LABEL_PRINT_AGENT_AUDIT_SOURCE,
          before: { revoked: false }, after: { revoked: true, reason: 'superseded', supersededBy: result.agent.agentId },
          dims: { agentId: previousId, stationId: result.agent.stationId, codeId: result.codeId },
        });
      }
      return result;
    });
    if (!registered) {
      await this.guard.deny('registration_code_invalid', preAuth.requestId, preAuth.clientIp, null);
      throw new ApiError(400, 'REGISTRATION_CODE_INVALID', 'Код регистрации неверен, уже использован или просрочен');
    }
    await this.guard.refundPreAuth(preAuth.clientIp);
    return { agentId: registered.agent.agentId, agentSecret: registered.secret,
      stationId: registered.agent.stationCode, stationTitle: registered.agent.stationTitle };
  }

  @Post('heartbeat')
  @LabelPrintAllowDisabledAgent()
  @HttpCode(204)
  async heartbeat(@Body() body: unknown, @Req() request: LabelPrintAgentRequest): Promise<void> {
    const agent = agentOf(request);
    const input = parse(heartbeatSchema, body ?? {});
    await this.agents.heartbeat(agent.agentId, input.agentVersion ?? headerVersion(request),
      { ...input, receivedAt: new Date().toISOString() });
  }

  @Get('configuration')
  @LabelPrintAllowDisabledAgent()
  async configuration(@Query('currentVersion') currentVersion: string | undefined, @Req() request: LabelPrintAgentRequest, @Res() response: AgentResponse): Promise<void> {
    const agent = agentOf(request);
    await this.agents.touch(agent.agentId, headerVersion(request));
    const config = await this.agents.configuration(agent.agentId);
    // On a 304 too: a backend that does not know the snapshots sends no such header, and the utility keeps them.
    response.setHeader(ACCEPTED_EVENTS_HEADER, XBIR_READ_TYPE);
    if (Number(currentVersion) >= config.version) {
      response.status(304).end();
      return;
    }
    // The settings lie flat beside the version and the mode, as the agent reads them (`watch`, `dailyExport`, `shift`).
    response.status(200).json({ ...config.settings, version: config.version, mode: config.mode, stationId: agent.stationCode });
  }

  /**
   * A batch of events. Every event has its own outcome: `accepted` — stored, or already stored with the same
   * content; `rejected` — final (not by the schema, or the id is taken by another content of this station). The
   * batch is one transaction and the answer leaves after the commit, so `accepted` never names an event that is
   * not in the journal. A failure of the whole request is a 5xx: nothing was stored, the agent sends it again.
   */
  @Post('events')
  @HttpCode(200)
  async events(@Body() body: unknown, @Req() request: LabelPrintAgentRequest) {
    const agent = agentOf(request);
    const input = parse(eventsSchema, body);
    const accepted: string[] = [];
    const rejected: { eventId: string | null; code: string; message: string; field?: string }[] = [];
    const valid: ({ event: ParsedLabelPrintEvent } | { read: ParsedXbirRead })[] = [];
    for (const raw of input.events) {
      if (isXbirRead(raw)) {
        const parsed = parseXbirRead(raw);
        if (parsed.ok) valid.push({ read: parsed.read });
        else rejected.push({ eventId: parsed.eventId, code: 'EVENT_INVALID', message: parsed.message, field: parsed.field });
        continue;
      }
      const parsed = parseLabelPrintEvent(raw);
      if (parsed.ok) valid.push({ event: parsed.event });
      else rejected.push({ eventId: parsed.eventId, code: 'EVENT_INVALID', message: parsed.message, field: parsed.field });
    }
    const conflicts: string[] = [];
    await this.agents.transaction(async (tx) => {
      const intake = await this.agents.lockForIntake(tx, agent);
      // The answers of the guard to a request that comes a moment later: nothing of the batch is stored.
      if (intake === 'paused') throw new ApiError(503, 'AGENT_DISABLED', 'Приём событий этого станка приостановлен');
      if (intake === 'revoked') throw new ApiError(401, 'UNAUTHORIZED', 'Agent key is revoked');
      for (const item of valid) {
        const outcome = 'read' in item ? await this.agents.storeXbirRead(tx, agent, item.read) : await this.agents.storeEvent(tx, agent, item.event);
        const { eventId } = 'read' in item ? item.read : item.event;
        if (outcome === 'conflict') conflicts.push(eventId);
        else accepted.push(eventId);
      }
    });
    for (const eventId of conflicts) {
      rejected.push({ eventId, code: 'EVENT_ID_CONFLICT', message: 'Событие с таким eventId уже принято от этого станка с другим содержимым' });
    }
    if (conflicts.length > 0) await this.auditConflicts(agent, conflicts);
    await this.agents.touch(agent.agentId, headerVersion(request));
    return { accepted: [...new Set(accepted)], rejected };
  }

  /** Best effort and throttled: the answer to the agent never depends on it. */
  private async auditConflicts(agent: LabelPrintAgentContext, eventIds: readonly string[]): Promise<void> {
    try {
      const now = Date.now();
      if (now - (this.conflictAuditAt.get(agent.agentId) ?? 0) < CONFLICT_AUDIT_WINDOW_MS) return;
      if (this.conflictAuditAt.size > 1000) this.conflictAuditAt.clear();
      this.conflictAuditAt.set(agent.agentId, now);
      await this.agents.transaction((tx) => this.agents.audit(tx, {
        event: 'label_print.event_id_conflict', entityType: 'label_print_agent', entityId: agent.agentId,
        actor: { kind: 'agent', agent }, source: LABEL_PRINT_AGENT_AUDIT_SOURCE,
        metadata: { eventIds: eventIds.slice(0, 20), count: eventIds.length },
        dims: { eventId: eventIds[0] ?? null },
      }));
    } catch (error) {
      this.logger.warn(`Label print conflict audit failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

function headerVersion(request: LabelPrintAgentRequest): string | null {
  const value = request.headers['x-agent-version'];
  const version = Array.isArray(value) ? value[0] : value;
  return typeof version === 'string' && version.length > 0 ? version.slice(0, 50) : null;
}
