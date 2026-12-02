import { createHash } from 'node:crypto';
import {
  Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Put, Query, Req, Res, UseFilters, UseGuards,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { z } from 'zod';
import { ApiError } from '../../../common/errors/api-error';
import { PgBazisAgentsRepository } from '../adapters/pg-bazis-agents-repository';
import { agentEnvelope, BAZIS_AGENT_AUDIT_SOURCE, PgBazisSawRepository, type BazisAgentContext } from '../adapters/pg-bazis-saw-repository';
import { BazisSawOnecMatchService } from '../application/bazis-saw-onec-match.service';
import { BazisSawIngestService } from '../application/bazis-saw-ingest.service';
import { BAZIS_AGENT_API_PATH } from '../bazis-saw-runtime-config.service';
import { BazisAgentAuthGuard, BazisAllowDisabledAgent, BazisNoAgentKey } from './bazis-agent-auth.guard';
import { BazisAgentErrorFilter } from './bazis-agent-error.filter';

interface AgentRequest {
  bazisAgent?: BazisAgentContext;
  bazisPreAuth?: { clientIp: string; requestId: string };
  rawBody?: Buffer;
  on(event: 'close', listener: () => void): void;
}
interface AgentResponse {
  status(code: number): AgentResponse;
  json(body: unknown): void;
  end(): void;
}

const registerSchema = z.object({
  registrationCode: z.string().min(8).max(200),
  machineName: z.string().trim().min(1).max(200),
  agentVersion: z.string().trim().min(1).max(50),
});
const sessionSchema = z.object({
  agentVersion: z.string().trim().min(1).max(50),
  machineName: z.string().trim().min(1).max(200),
  roots: z.array(z.object({
    rootId: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/),
    displayPath: z.string().min(1).max(1000),
    machineName: z.string().trim().min(1).max(200),
  })).max(20),
  agentTimeUtc: z.string(),
});
const eventSchema = z.object({
  eventId: z.string().uuid(),
  type: z.enum(['source_removed', 'source_restored', 'parse_failed']),
  occurredAtUtc: z.string().datetime({ offset: true }),
  code: z.string().max(100).nullish(),
  message: z.string().max(2000).nullish(),
});
const heartbeatSchema = z.object({
  state: z.string().max(50),
  stateReason: z.string().max(100).nullish(),
  agentVersion: z.string().max(50),
  agentTimeUtc: z.string(),
  uptime: z.string().max(50),
  queue: z.record(z.string(), z.unknown()),
  roots: z.array(z.record(z.string(), z.unknown())).max(20),
  problems: z.array(z.record(z.string(), z.unknown())).max(50),
});
const leaseSchema = z.object({ maxWaitSeconds: z.number().int().min(0).max(120), supportedCommandTypes: z.array(z.string()).max(50) });

const parse = <T>(schema: z.ZodType<T>, body: unknown): T => {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new ApiError(400, 'ORDER_INVALID', 'Некорректное тело запроса',
      { fields: [...new Set(result.error.issues.map((issue) => issue.path.join('.') || 'body'))].slice(0, 20) });
  }
  return result.data;
};

const agentOf = (request: AgentRequest): BazisAgentContext => {
  if (!request.bazisAgent) throw new ApiError(401, 'UNAUTHORIZED', 'Agent key required');
  return request.bazisAgent;
};

/** Long polls kept open at once: one per agent, a few per backend — they hold a connection each. */
const MAX_LEASE_WAITERS = 8;
const MAX_LEASE_WAIT_MS = 25_000;

/**
 * The agent side of the contract `bazis-agents/v1` (the copy of the agent's OpenAPI is kept with the plan).
 * Served only on the dedicated listener; every route is behind the agent guard.
 */
@ApiExcludeController()
// A literal (equal to BAZIS_AGENT_API_PATH): the route parity test reads the prefix from the source.
@Controller('api/integration/bazis-agents/v1')
@UseGuards(BazisAgentAuthGuard)
@UseFilters(BazisAgentErrorFilter)
export class BazisAgentController {
  private readonly leaseWaiters = new Set<string>();

  constructor(
    @Inject(PgBazisAgentsRepository) private readonly agents: PgBazisAgentsRepository,
    @Inject(PgBazisSawRepository) private readonly orders: PgBazisSawRepository,
    @Inject(BazisSawIngestService) private readonly ingest: BazisSawIngestService,
    @Inject(BazisSawOnecMatchService) private readonly matcher: BazisSawOnecMatchService,
    @Inject(BazisAgentAuthGuard) private readonly guard: BazisAgentAuthGuard,
  ) {}

  @Post('register')
  @BazisNoAgentKey()
  @HttpCode(200)
  async register(@Body() body: unknown, @Req() request: AgentRequest) {
    const input = parse(registerSchema, body);
    const preAuth = request.bazisPreAuth!;
    const registered = await this.agents.transaction(async (tx) => {
      const result = await this.agents.register(tx, { code: input.registrationCode, machineName: input.machineName, agentVersion: input.agentVersion });
      if (!result) return null;
      const context: BazisAgentContext = {
        agentId: result.agent.agentId, machineName: result.agent.machineName, isNewWorkshop: result.agent.isNewWorkshop,
        managerUserId: result.agent.managerUserId, mode: result.agent.mode, requestId: preAuth.requestId,
      };
      await this.orders.audit(tx, {
        event: 'bazis_saw.agent_registered', entityType: 'bazis_agent', entityId: result.agent.agentId,
        actor: { kind: 'agent', agent: context }, source: BAZIS_AGENT_AUDIT_SOURCE,
        after: { machineName: result.agent.machineName, managerUserId: result.agent.managerUserId,
          isNewWorkshop: result.agent.isNewWorkshop, supersededAgentIds: result.supersededAgentIds },
      });
      return result;
    });
    if (!registered) {
      await this.guard.deny('registration_code_invalid', preAuth.requestId, preAuth.clientIp, null);
      throw new ApiError(400, 'REGISTRATION_CODE_INVALID', 'Код регистрации неверен, уже использован или просрочен');
    }
    await this.guard.refundPreAuth(preAuth.clientIp);
    return { agentId: registered.agent.agentId, agentSecret: registered.secret,
      ...(registered.agent.managerName ? { managerName: registered.agent.managerName } : {}) };
  }

  @Post('session/start')
  @BazisAllowDisabledAgent()
  @HttpCode(200)
  async sessionStart(@Body() body: unknown, @Req() request: AgentRequest) {
    const agent = agentOf(request);
    const input = parse(sessionSchema, body);
    const rejectedRoots = await this.agents.transaction((tx) => this.agents.bindRoots(tx, agent.agentId, input.roots));
    await this.agents.touch(agent.agentId, input.agentVersion);
    return {
      accepted: agent.mode !== 'disabled', serverTimeUtc: new Date().toISOString(),
      ...(rejectedRoots.length > 0 ? { rejectedRoots } : {}),
      ...(agent.mode === 'disabled' ? { reason: 'AGENT_DISABLED' } : {}),
    };
  }

  @Put('orders/:rootId/:orderKey/revisions/:revisionNo')
  async putRevision(
    @Param('rootId') rootId: string, @Param('orderKey') orderKey: string, @Param('revisionNo') revisionNo: string,
    @Headers('x-revision-hash') revisionHash: string | undefined, @Headers('x-content-sha256') contentSha256: string | undefined,
    @Headers('content-encoding') contentEncoding: string | undefined,
    @Req() request: AgentRequest, @Res() response: AgentResponse,
  ): Promise<void> {
    const agent = agentOf(request);
    if (agent.mode === 'pause_delivery') throw new ApiError(503, 'NOT_STORED_RETRYABLE', 'Доставка приостановлена');
    if (contentEncoding?.toLowerCase() !== 'gzip' || !request.rawBody || request.rawBody.length === 0) {
      throw new ApiError(422, 'ORDER_INVALID', 'Тело ревизии должно быть gzip канонического JSON', { fields: ['body'] });
    }
    if (!(await this.agents.hasRoot(this.agents.db, agent.agentId, rootId))) {
      throw new ApiError(409, 'ROOT_OWNED_BY_OTHER_AGENT', 'Каталог не закреплён за этим агентом');
    }
    const result = await this.ingest.storeRevision(agent, {
      rootId, orderKey, revisionNo: Number(revisionNo), body: request.rawBody, contentSha256, revisionHash,
    });
    // The order is matched with 1C at once; a failure there never changes the answer to the agent.
    this.matcher.signalOrdersChanged();
    response.status(result.created ? 201 : 200).json(result.ack);
  }

  @Get('orders/:rootId/:orderKey/revisions/:revisionNo')
  async getRevision(@Param('rootId') rootId: string, @Param('orderKey') orderKey: string, @Param('revisionNo') revisionNo: string,
    @Req() request: AgentRequest) {
    const ack = await this.ingest.findRevision(agentOf(request), rootId, orderKey, Number(revisionNo));
    if (!ack) throw new ApiError(404, 'NOT_FOUND', 'Ревизия не сохранялась');
    return ack;
  }

  @Post('orders/:rootId/:orderKey/events')
  @HttpCode(202)
  async event(
    @Param('rootId') rootId: string, @Param('orderKey') orderKey: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() body: unknown, @Req() request: AgentRequest,
  ): Promise<void> {
    const agent = agentOf(request);
    const input = parse(eventSchema, body);
    if (!idempotencyKey || !z.string().uuid().safeParse(idempotencyKey).success || orderKey.length > 400) {
      throw new ApiError(400, 'ORDER_INVALID', 'Нужен заголовок Idempotency-Key', { fields: ['Idempotency-Key'] });
    }
    // The content a repeat must carry: the parsed fields, not the raw bytes (a retry may re-serialize the body).
    const payloadSha256 = createHash('sha256').update(JSON.stringify([input.eventId, input.type, input.occurredAtUtc, input.code ?? null])).digest('hex');
    await this.agents.transaction(async (tx) => {
      // The lock every revision of this folder name takes: a source cannot be moved to another order (and its
      // order merged away) between reading whose source this is and writing the order's version and audit.
      await this.orders.lockFolderName(tx, orderKey);
      const recorded = await this.agents.recordEvent(tx, {
        agentId: agent.agentId, rootId, orderKey, idempotencyKey: idempotencyKey.toLowerCase(), eventId: input.eventId,
        type: input.type, occurredAt: new Date(input.occurredAtUtc), errorCode: input.code ?? null, payloadSha256,
        requestId: agent.requestId,
      });
      if (recorded.outcome === 'conflict') {
        throw new ApiError(409, 'ORDER_INVALID', 'Событие с этим ключом уже принято с другим содержимым');
      }
      // An event for a key ERP has no source for is accepted and kept: its state is read when the source appears.
      if (recorded.outcome !== 'recorded' || recorded.sourceOrderId === null) return;
      const order = await this.orders.lockOrder(tx, recorded.sourceOrderId);
      if (!order || order.mergedIntoOrderId !== null) return;
      const event = input.type === 'parse_failed' ? 'order_parse_failed'
        : input.type === 'source_removed' ? 'order_source_removed' : 'order_source_restored';
      const version = recorded.applied ? await this.orders.bumpOrderVersion(tx, order.orderId) : order.version;
      await this.orders.audit(tx, {
        event: `bazis_saw.${event}`, entityId: order.orderId, actor: { kind: 'agent', agent }, source: BAZIS_AGENT_AUDIT_SOURCE,
        after: { type: input.type, occurredAt: input.occurredAtUtc, code: input.code ?? null, applied: recorded.applied, version },
        dims: { orderId: order.orderId, sourceId: recorded.sourceId, cause: { eventId: input.eventId } },
      });
      if (recorded.applied) {
        await this.orders.outbox(tx, `bazis_saw.${event}`, `bazis_saw_order:${order.orderId}:source:${input.eventId}`,
          order.orderId, { sourceId: recorded.sourceId, occurredAt: input.occurredAtUtc, version },
          agentEnvelope(agent));
      }
    });
  }

  @Post('heartbeat')
  @BazisAllowDisabledAgent()
  @HttpCode(204)
  async heartbeat(@Body() body: unknown, @Req() request: AgentRequest): Promise<void> {
    const agent = agentOf(request);
    const input = parse(heartbeatSchema, body);
    await this.agents.touch(agent.agentId, input.agentVersion, {
      state: input.state, stateReason: input.stateReason ?? null, agentTimeUtc: input.agentTimeUtc, uptime: input.uptime,
      queue: input.queue, roots: input.roots, problems: input.problems, receivedAt: new Date().toISOString(),
    });
  }

  @Get('configuration')
  @BazisAllowDisabledAgent()
  async configuration(@Query('currentVersion') currentVersion: string | undefined, @Req() request: AgentRequest, @Res() response: AgentResponse): Promise<void> {
    const agent = agentOf(request);
    const row = await this.agents.db.query<{ configVersion: number; mode: string }>(
      `SELECT config_version AS "configVersion", mode FROM bazis_agents WHERE agent_id = $1`, [agent.agentId]);
    const version = Number(row.rows[0]!.configVersion);
    if (Number(currentVersion) >= version) {
      response.status(304).end();
      return;
    }
    response.status(200).json({ version, mode: row.rows[0]!.mode });
  }

  /**
   * Long poll for a command. ERP issues no commands yet: the route waits and answers «no commands», so the agent
   * keeps its loop. One waiter per agent and a few per backend — each holds a connection.
   */
  @Post('commands/lease')
  async lease(@Body() body: unknown, @Req() request: AgentRequest, @Res() response: AgentResponse): Promise<void> {
    const agent = agentOf(request);
    const input = parse(leaseSchema, body);
    if (this.leaseWaiters.has(agent.agentId) || this.leaseWaiters.size >= MAX_LEASE_WAITERS) {
      response.status(204).end();
      return;
    }
    this.leaseWaiters.add(agent.agentId);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, Math.min(input.maxWaitSeconds * 1000, MAX_LEASE_WAIT_MS));
      timer.unref();
      request.on('close', () => { clearTimeout(timer); resolve(); });
    });
    this.leaseWaiters.delete(agent.agentId);
    response.status(204).end();
  }

  @Post('commands/:commandId/received')
  @HttpCode(204)
  commandReceived(@Req() request: AgentRequest): void {
    agentOf(request);
  }

  @Put('commands/:commandId/result')
  @HttpCode(204)
  commandResult(@Req() request: AgentRequest): void {
    agentOf(request);
  }
}
