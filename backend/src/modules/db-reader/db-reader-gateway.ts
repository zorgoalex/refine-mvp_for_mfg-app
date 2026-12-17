// The DB reader agents' API (plan v4.1 §§6, 7, 14, 17.6, 17.8, 18.5): who the agent is, what it may see, rows of
// one table by a structured filter, and one validated SELECT — all through the replica executor (snapshot + gate,
// cursor with the row guard, FETCH 50) with the query journal written before the read and finished before the answer.
import { CanActivate, ExecutionContext, Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { BackendEnv } from '../../config/env.validation';
import { ApiError } from '../../common/errors/api-error';
import { RateLimitService } from '../../rate-limit/rate-limit.service';
import type { RateLimitConsumeInput } from '../../rate-limit/rate-limit.types';
import {
  DbReaderAgentsRepository, DbReaderQueryLog, type DbReaderAgent, type QueryLogEndpoint, type QueryLogEntry, type QueryLogHandle,
} from './db-reader-agents';
import { DbReaderAdhocRunner } from './db-reader-executor';
import { clientIpOf, DB_READER_KEY_HEADER } from './db-reader-http';
import {
  DbReaderSqlRejectedError, SQL_REJECT_MESSAGES, validateAgentSql, validateParams, type ValidatedSql,
} from './db-reader-sql';
import {
  DB_READER_EXECUTOR_CONTRACT_VERSION, DbReaderAgentRevokedError, DbReaderError, dbReaderHttpAnswer, type DbReaderAuditFinish,
  type DbReaderOutcome,
} from './db-reader.types';

export const DB_READER_LIMITS = {
  maxRows: 5000,
  /** The whole HTTP answer, metadata and separators included. */
  maxResponseBytes: 16 * 1024 * 1024,
  deadlineMs: 30_000,
  concurrentPerAgent: 2,
  /** Results being read or still being delivered at once, all agents together (3 × 16 MB, plan §14.2). */
  concurrentTotal: 3,
  requestsPerMinute: 60,
  requestsPerDayPerAgent: 20_000,
  requestsPerDayTotal: 50_000,
} as const;

/** Room kept for the answer around the rows: columns (≤ 200 × ~100 B), separators (≤ 5000 commas), fixed fields. */
const RESPONSE_OVERHEAD_BYTES = 128 * 1024;
/** The journal (all partitions with indexes) above this pauses the connector (plan §17.8). */
export const QUERY_LOG_MAX_BYTES = 1024 * 1024 * 1024;

const PREAUTH_FAILURE_RULE = { feature: 'db_reader_agent_auth_failures', maxRequests: 30, windowMs: 60_000 };
const AGENT_MINUTE_RULE = { feature: 'db_reader_agent_requests', maxRequests: DB_READER_LIMITS.requestsPerMinute, windowMs: 60_000 };
const AGENT_DAY_RULE = { feature: 'db_reader_agent_daily', maxRequests: DB_READER_LIMITS.requestsPerDayPerAgent, windowMs: 86_400_000 };
const TOTAL_DAY_RULE = { feature: 'db_reader_total_daily', maxRequests: DB_READER_LIMITS.requestsPerDayTotal, windowMs: 86_400_000 };

export interface AgentRequest {
  headers: Record<string, string | string[] | undefined>;
  url?: string;
  path?: string;
  socket?: { localPort?: number; remoteAddress?: string };
  /** Normalized by the common request id middleware. */
  requestId?: string;
  dbReaderAgent?: DbReaderAgent;
  dbReaderClient?: { clientIp: string; requestId: string | null };
}
export interface RawResponse {
  status(code: number): RawResponse;
  setHeader(name: string, value: string): void;
  type(value: string): RawResponse;
  send(body: string): void;
  json(body: unknown): void;
  once(event: 'close' | 'finish', listener: () => void): void;
  off(event: 'close' | 'finish', listener: () => void): void;
  writableEnded?: boolean;
  writableFinished?: boolean;
  headersSent?: boolean;
  destroy?: () => void;
  getHeader?: (name: string) => unknown;
  destroyed?: boolean;
}

const header = (request: AgentRequest, name: string): string | undefined => {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

const isRateLimited = (error: unknown) => error instanceof ApiError && error.statusCode === 429;

const ENDPOINTS: readonly QueryLogEndpoint[] = ['me', 'schema', 'rows', 'query'];
/** The endpoint of a request on the agent listener (for the journal). */
const endpointOf = (request: { url?: string; path?: string }): QueryLogEndpoint => {
  const last = String(request.path ?? request.url ?? '').split('?')[0].split('/').filter(Boolean).pop()?.toLowerCase() as QueryLogEndpoint | undefined;
  return last && ENDPOINTS.includes(last) ? last : 'query';
};

/** A failed read (timeout, error, cancel) is recorded with its own outcome within this time, after the deadline too. */
const FAILURE_RECORD_MS = 3_000;
/** A successful read is finished only within the read deadline: no time left → no result (AuditUnavailable). */
const remainingOrThrow = (deadline: number): number => {
  const left = deadline - Date.now();
  if (left <= 0) throw new Error('read deadline passed before the journal row was finished');
  return left;
};
/** A delivered answer keeps the agent's slot until the client has it (or this long). */
const DELIVERY_TIMEOUT_MS = 60_000;

@Injectable()
export class DbReaderGatewayConfig {
  constructor(@Inject(ConfigService) private readonly config: ConfigService<BackendEnv, true>) {}

  get enabled(): boolean {
    return this.config.get('BACKEND_ENABLE_DB_READER_HTTP', { infer: true }) === true;
  }
  get port(): number {
    return this.config.get('DB_READER_PORT', { infer: true });
  }
  get keyEpoch(): string {
    return this.config.get('DB_READER_KEY_EPOCH', { infer: true }) ?? '';
  }
}

/**
 * The agent: on the gateway listener (the middleware already checked the ingress stamp and moved the key), a known
 * key of the current epoch that is not revoked. Failed attempts are budgeted per address before the database is
 * asked; refusals are journaled at most once per (reason, address|agent) in a window.
 */
@Injectable()
export class DbReaderAgentGuard implements CanActivate {
  private readonly logger = new Logger(DbReaderAgentGuard.name);

  constructor(
    @Inject(DbReaderGatewayConfig) private readonly gateway: DbReaderGatewayConfig,
    @Inject(DbReaderAgentsRepository) private readonly agents: DbReaderAgentsRepository,
    @Inject(DbReaderQueryLog) private readonly log: DbReaderQueryLog,
    @Inject(RateLimitService) private readonly rateLimit: RateLimitService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AgentRequest>();
    if (!this.gateway.enabled || request.socket?.localPort !== this.gateway.port) throw new ApiError(404, 'NOT_FOUND', 'Not found');
    const clientIp = clientIpOf(request as never);
    const requestId = request.requestId ?? header(request, 'x-request-id')?.slice(0, 128) ?? null;
    const failures: RateLimitConsumeInput = { rule: PREAUTH_FAILURE_RULE, subject: { route: 'db-reader-agent-auth', ipAddress: clientIp } };
    try {
      await this.rateLimit.assertAllowed(failures);
    } catch (error) {
      if (!isRateLimited(error)) throw new ApiError(503, 'DB_READER_UNAVAILABLE', 'Учёт лимитов временно недоступен, повторите позже');
      await this.log.denied('auth', 'auth_failures_limit', clientIp, requestId);
      throw error;
    }
    const key = header(request, DB_READER_KEY_HEADER);
    if (!key) {
      await this.log.denied('auth', 'key_required', clientIp, requestId);
      throw new ApiError(401, 'DB_READER_UNAUTHORIZED', 'Нужен ключ агента: Authorization: Bearer <ключ>');
    }
    const epoch = this.gateway.keyEpoch;
    let agent: DbReaderAgent | null;
    try {
      agent = epoch ? await this.agents.findActiveByKey(key, epoch) : null;
    } catch (error) {
      // no raw driver error and no request line in the logs (plan §18.5)
      this.logger.warn(`DB reader key check failed (${(error as { code?: string }).code ?? 'error'})`);
      throw new ApiError(503, 'DB_READER_UNAVAILABLE', 'Проверка ключа временно недоступна, повторите позже');
    }
    if (!agent) {
      await this.log.denied('auth', 'unknown_or_revoked_key', clientIp, requestId);
      throw new ApiError(401, 'DB_READER_UNAUTHORIZED', 'Ключ агента неизвестен или отозван');
    }
    await this.rateLimit.refund(failures);
    try {
      await this.rateLimit.assertAllowed({ rule: AGENT_MINUTE_RULE, subject: { route: 'db-reader-agent', resourceId: agent.agentId } });
    } catch (error) {
      if (!isRateLimited(error)) throw new ApiError(503, 'DB_READER_UNAVAILABLE', 'Учёт лимитов временно недоступен, повторите позже');
      await this.log.refused(agent.agentId, 'minute_limit', clientIp, requestId, endpointOf(request));
      throw error;
    }
    request.dbReaderAgent = agent;
    request.dbReaderClient = { clientIp, requestId };
    void this.agents.touch(agent.agentId).catch(() => undefined);
    return true;
  }
}

interface RowsFilter { column: string; op: string; value?: unknown }
export interface RowsBody { table?: unknown; columns?: unknown; where?: unknown; order?: unknown; limit?: unknown; offset?: unknown }
export interface QueryBody { sql?: unknown; params?: unknown; limit?: unknown }

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;
const OPERATORS: Record<string, string> = { eq: '=', neq: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=', like: 'LIKE', ilike: 'ILIKE' };

export class BadRequest extends Error {
  constructor(readonly text: string) { super(text); }
}

const quote = (name: string) => `"${name}"`;

/**
 * `POST /rows` → one parameterized SELECT of the listed columns (no `*`, identifiers only from the request, checked).
 * The SQL asks for one row more than the limit: when it comes, the answer is a page (`complete: false`).
 */
export function compileRows(body: RowsBody): { sql: string; params: unknown[]; table: string; limit: number } {
  const table = typeof body.table === 'string' ? body.table.trim().toLowerCase() : '';
  if (!IDENTIFIER.test(table)) throw new BadRequest('table — имя таблицы public (латиница, цифры, _)');
  const columns = Array.isArray(body.columns) ? body.columns.map((c) => String(c).trim().toLowerCase()) : [];
  if (columns.length === 0 || columns.length > 200 || !columns.every((c) => IDENTIFIER.test(c))) {
    throw new BadRequest('columns — непустой список имён колонок (до 200); список доступных — GET /schema');
  }
  const params: unknown[] = [];
  const conditions: string[] = [];
  const where = body.where === undefined ? [] : body.where;
  if (!Array.isArray(where) || where.length > 50) throw new BadRequest('where — список условий {column, op, value} (до 50)');
  for (const raw of where as RowsFilter[]) {
    const column = typeof raw?.column === 'string' ? raw.column.trim().toLowerCase() : '';
    if (!IDENTIFIER.test(column)) throw new BadRequest('where.column — имя колонки');
    const op = String(raw?.op ?? '');
    if (op === 'is_null' || op === 'not_null') {
      conditions.push(`${quote(column)} IS ${op === 'is_null' ? '' : 'NOT '}NULL`);
    } else if (op === 'in') {
      if (!Array.isArray(raw.value) || raw.value.length === 0 || raw.value.length > 1000) throw new BadRequest('where.in — непустой список до 1000 значений');
      // one array parameter: PostgreSQL types it by the column (numeric 18 = 18.00, dates, uuid), no text cast
      params.push((raw.value as unknown[]).map((value) => {
        validateParams([value]);
        return value;
      }));
      conditions.push(`${quote(column)} = ANY ($${params.length})`);
    } else if (Object.hasOwn(OPERATORS, op)) {
      params.push(...validateParams([raw.value ?? null]));
      conditions.push(`${quote(column)} ${OPERATORS[op]} $${params.length}`);
    } else {
      throw new BadRequest('where.op — eq, neq, lt, lte, gt, gte, in, like, ilike, is_null, not_null');
    }
  }
  const orderItems = body.order === undefined ? [] : body.order;
  if (!Array.isArray(orderItems) || orderItems.length > 10) throw new BadRequest('order — список до 10 колонок, "-колонка" — по убыванию');
  const order = (orderItems as unknown[]).map((item) => {
    const text = String(item).trim().toLowerCase();
    const desc = text.startsWith('-');
    const column = desc ? text.slice(1) : text;
    if (!IDENTIFIER.test(column)) throw new BadRequest('order — имена колонок');
    return `${quote(column)}${desc ? ' DESC' : ''}`;
  });
  const limit = body.limit === undefined ? 100 : Number(body.limit);
  const offset = body.offset === undefined ? 0 : Number(body.offset);
  if (!Number.isInteger(limit) || limit < 1 || limit > DB_READER_LIMITS.maxRows) throw new BadRequest('limit — от 1 до 5000');
  if (!Number.isInteger(offset) || offset < 0 || offset > 1_000_000) throw new BadRequest('offset — от 0 до 1 000 000');
  const sql = `SELECT ${columns.map(quote).join(', ')} FROM public.${quote(table)}`
    + (conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '')
    + (order.length ? ` ORDER BY ${order.join(', ')}` : '')
    + ` LIMIT ${limit + 1} OFFSET ${offset}`;
  return { sql, params, table, limit };
}

/** The schema an agent sees: information_schema shows only columns the reader role may select. */
const SCHEMA_SQL = `SELECT c.table_name AS "table", c.column_name AS "column", c.data_type AS "type",
  c.is_nullable = 'YES' AS "nullable", c.ordinal_position AS "position"
  FROM information_schema.columns c WHERE c.table_schema = 'public' ORDER BY c.table_name, c.ordinal_position`;

const toJournalOutcome = (outcome: DbReaderOutcome): 'ok' | 'rejected' | 'timeout' | 'canceled' | 'error' | 'stale' => {
  switch (outcome) {
    case 'ok': return 'ok';
    case 'stale': return 'stale';
    case 'timeout': return 'timeout';
    case 'canceled': return 'canceled';
    case 'error': case 'source_mismatch': case 'audit_unavailable': return 'error';
    default: return 'rejected';
  }
};

/** Builds the answer from the rows' JSON texts without parsing them. */
export function buildAnswer(result: { columns: unknown; rowsJson: string[]; complete: boolean; replicaLagMs: number }): string {
  return `{"columns":${JSON.stringify(result.columns)},"rowCount":${result.rowsJson.length},"complete":${result.complete},`
    + `"replicaLagMs":${Math.round(result.replicaLagMs)},"rows":[${result.rowsJson.join(',')}]}`;
}

@Injectable()
export class DbReaderGatewayService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DbReaderGatewayService.name);
  private readonly inFlight = new Map<string, number>();
  private inFlightTotal = 0;
  /** Running requests of each agent: a revoked key stops them at once (plan §14.8). */
  private readonly running = new Map<string, Set<() => void>>();

  /**
   * Called after a key was revoked: every running request of the agent stops — its read is canceled (the query on the
   * replica too), an answer still being delivered loses its connection.
   */
  cancelAgent(agentId: string): void {
    for (const cancel of [...(this.running.get(agentId) ?? [])]) cancel();
  }
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    @Inject(DbReaderGatewayConfig) private readonly gateway: DbReaderGatewayConfig,
    @Inject(DbReaderAdhocRunner) private readonly runner: DbReaderAdhocRunner,
    @Inject(DbReaderAgentsRepository) private readonly agents: DbReaderAgentsRepository,
    @Inject(DbReaderQueryLog) private readonly log: DbReaderQueryLog,
    @Inject(RateLimitService) private readonly rateLimit: RateLimitService,
  ) {}

  onModuleInit(): void {
    if (!this.gateway.enabled) return;
    const run = () => this.log.housekeeping(QUERY_LOG_MAX_BYTES).catch((error: unknown) => {
      this.logger.warn(`DB reader journal housekeeping failed (${(error as { code?: string }).code ?? 'error'})`);
    });
    void run();
    this.timer = setInterval(run, 3_600_000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  me(agent: DbReaderAgent): unknown {
    return {
      agent: { name: agent.name },
      contract: DB_READER_EXECUTOR_CONTRACT_VERSION,
      limits: DB_READER_LIMITS,
      freshness: 'данные не старше 60 с (в каждом ответе — replicaLagMs)',
      endpoints: ['GET /me', 'GET /schema', 'POST /rows', 'POST /query'],
    };
  }

  async schema(request: AgentRequest, response: RawResponse): Promise<void> {
    await this.withSlot(request, response, 'schema', async (abort) => {
      if (!(await this.admitQuota(request, response, 'schema'))) return;
      await this.read(request, response, abort, 'schema', {
        validated: { sql: SCHEMA_SQL, normalized: 'information_schema.columns of public', fingerprint: null },
        params: [], maxRows: 20_000, tableName: null, operationId: 'db_reader.schema', result: 'complete',
      });
    });
  }

  async rows(request: AgentRequest, response: RawResponse, body: RowsBody): Promise<void> {
    await this.withSlot(request, response, 'rows', async (abort) => {
      if (!(await this.admitQuota(request, response, 'rows'))) return;
      await this.rowsInSlot(request, response, body, abort);
    });
  }

  private async rowsInSlot(request: AgentRequest, response: RawResponse, body: RowsBody, abort: AbortController): Promise<void> {
    let compiled: ReturnType<typeof compileRows>;
    let validated: ValidatedSql;
    try {
      compiled = compileRows(body ?? {});
      validated = await validateAgentSql(compiled.sql);
    } catch (error) {
      // the table name is journaled only when it is a valid identifier — never raw request content
      const table = typeof body?.table === 'string' ? body.table.trim().toLowerCase() : '';
      await this.refuseInput(request, response, 'rows', /^[a-z_][a-z0-9_]{0,62}$/.test(table) ? table : null, error);
      return;
    }
    await this.read(request, response, abort, 'rows', {
      validated, params: compiled.params, maxRows: compiled.limit, tableName: compiled.table, operationId: 'db_reader.rows', result: 'page',
    });
  }

  async query(request: AgentRequest, response: RawResponse, body: QueryBody): Promise<void> {
    await this.withSlot(request, response, 'query', async (abort) => {
      if (!(await this.admitQuota(request, response, 'query'))) return;
      await this.queryInSlot(request, response, body, abort);
    });
  }

  private async queryInSlot(request: AgentRequest, response: RawResponse, body: QueryBody, abort: AbortController): Promise<void> {
    let validated: ValidatedSql;
    let params: unknown[];
    let limit: number;
    try {
      if (typeof body?.sql !== 'string') throw new BadRequest('sql — текст одного SELECT');
      limit = body.limit === undefined ? DB_READER_LIMITS.maxRows : Number(body.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > DB_READER_LIMITS.maxRows) throw new BadRequest('limit — от 1 до 5000');
      params = validateParams(body.params);
      validated = await validateAgentSql(body.sql);
    } catch (error) {
      await this.refuseInput(request, response, 'query', null, error);
      return;
    }
    await this.read(request, response, abort, 'query', {
      validated, params, maxRows: limit, tableName: null, operationId: 'db_reader.query', result: 'page',
    });
  }

  /** An input refused before any read (parse, shape): one journal row with the reason, no SQL text. */
  private async refuseInput(request: AgentRequest, response: RawResponse, endpoint: QueryLogEndpoint, tableName: string | null,
    error: unknown): Promise<void> {
    const agent = request.dbReaderAgent!;
    const reason = error instanceof DbReaderSqlRejectedError ? error.reason : 'bad_request';
    try {
      await this.log.record(
        { agentId: agent.agentId, requestId: request.dbReaderClient?.requestId ?? null, endpoint, tableName, clientIp: request.dbReaderClient?.clientIp },
        { outcome: 'rejected', errorCategory: reason },
      );
    } catch {
      this.send(response, 503, { code: 'DB_READER_AUDIT_UNAVAILABLE', message: 'Журнал запросов недоступен, повторите позже' });
      return;
    }
    if (error instanceof DbReaderSqlRejectedError) {
      this.send(response, 400, { code: 'DB_READER_SQL_REJECTED', reason: error.reason, message: SQL_REJECT_MESSAGES[error.reason] });
    } else if (error instanceof BadRequest) {
      this.send(response, 400, { code: 'DB_READER_BAD_REQUEST', message: error.text });
    } else {
      this.send(response, 400, { code: 'DB_READER_BAD_REQUEST', message: 'Неверный запрос' });
    }
  }

  /**
   * The agent's slot (at most 2 at a time) is taken synchronously, before any await, and kept until the answer has
   * been delivered (finish/close of the response, at most a minute) — slow clients cannot pile up large answers.
   * Cancellation: the client going away (close of the response) aborts the read.
   */
  private async withSlot(request: AgentRequest, response: RawResponse, endpoint: QueryLogEndpoint,
    work: (abort: AbortController) => Promise<void>): Promise<void> {
    const agent = request.dbReaderAgent!;
    const client = request.dbReaderClient!;
    if (response.destroyed || response.writableEnded) return;
    const running = this.inFlight.get(agent.agentId) ?? 0;
    if (running >= DB_READER_LIMITS.concurrentPerAgent) {
      await this.refuseLimit(response, agent, client, endpoint, 'agent_concurrency', 'Не больше двух одновременных запросов на агента', '2');
      return;
    }
    if (this.inFlightTotal >= DB_READER_LIMITS.concurrentTotal) {
      await this.refuseLimit(response, agent, client, endpoint, 'gateway_busy', 'Шлюз занят другими запросами, повторите через пару секунд', '2');
      return;
    }
    this.inFlight.set(agent.agentId, running + 1);
    this.inFlightTotal += 1;
    const abort = new AbortController();
    const mine = this.running.get(agent.agentId) ?? new Set<() => void>();
    // a revoked key: the read stops at once and no data goes out — an answer not started yet is the documented
    // 401 DB_READER_AGENT_REVOKED, one already being delivered loses its connection
    const cancel = () => {
      abort.abort();
      if (!response.headersSent && !response.writableEnded && !response.destroyed) this.answerRevoked(response);
      else response.destroy?.();
    };
    mine.add(cancel);
    this.running.set(agent.agentId, mine);
    const onClose = () => { if (!response.writableEnded) abort.abort(); };
    response.once('close', onClose);
    try {
      await work(abort);
      await this.delivered(response);
    } finally {
      response.off('close', onClose);
      mine.delete(cancel);
      if (mine.size === 0) this.running.delete(agent.agentId);
      this.inFlightTotal -= 1;
      const left = (this.inFlight.get(agent.agentId) ?? 1) - 1;
      if (left <= 0) this.inFlight.delete(agent.agentId);
      else this.inFlight.set(agent.agentId, left);
    }
  }

  private delivered(response: RawResponse): Promise<void> {
    if (!response.writableEnded || response.writableFinished || response.destroyed) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        response.off('finish', done);
        response.off('close', done);
        resolve();
      };
      // a client that does not take the answer in time loses the connection: the slot is freed only with it
      const timer = setTimeout(() => { response.destroy?.(); done(); }, DELIVERY_TIMEOUT_MS);
      timer.unref?.();
      response.once('finish', done);
      response.once('close', done);
    });
  }

  /**
   * The daily budgets of the agent and of all agents — counted for every request that reached the gateway, invalid
   * input included, so rejected requests cannot grow the journal past them.
   */
  private async admitQuota(request: AgentRequest, response: RawResponse, endpoint: QueryLogEndpoint): Promise<boolean> {
    const agent = request.dbReaderAgent!;
    const client = request.dbReaderClient!;
    for (const [rule, route, reason, text] of [
      [AGENT_DAY_RULE, 'db-reader-agent-day', 'daily_quota', 'Исчерпана суточная квота запросов агента'],
      [TOTAL_DAY_RULE, 'db-reader-all-day', 'total_daily_quota', 'Исчерпана общая суточная квота чтения базы'],
    ] as const) {
      try {
        await this.rateLimit.assertAllowed({ rule, subject: { route, resourceId: rule === AGENT_DAY_RULE ? agent.agentId : 'all' } });
      } catch (error) {
        if (isRateLimited(error)) {
          await this.refuseLimit(response, agent, client, endpoint, reason, text, '3600');
        } else {
          response.setHeader('Retry-After', '30');
          this.send(response, 503, { code: 'DB_READER_UNAVAILABLE', message: 'Учёт квот временно недоступен, повторите позже' });
        }
        return false;
      }
    }
    return true;
  }

  private async read(request: AgentRequest, response: RawResponse, abort: AbortController, endpoint: 'schema' | 'rows' | 'query', job: {
    validated: ValidatedSql; params: unknown[]; maxRows: number; tableName: string | null;
    operationId: 'db_reader.query' | 'db_reader.rows' | 'db_reader.schema'; result: 'page' | 'complete';
  }): Promise<void> {
    const agent = request.dbReaderAgent!;
    const client = request.dbReaderClient!;
    if (abort.signal.aborted) return;
    const entry: QueryLogEntry = {
      agentId: agent.agentId, requestId: client.requestId, endpoint, tableName: job.tableName,
      fingerprint: job.validated.fingerprint, normalized: job.validated.normalized, clientIp: client.clientIp,
    };
    let handle: QueryLogHandle | null = null;
    const epoch = this.gateway.keyEpoch;
    const deadline = Date.now() + DB_READER_LIMITS.deadlineMs;
    try {
      const result = await this.runner.runAdhoc(job.validated.sql, job.params, {
        operationId: job.operationId,
        agentId: agent.agentId,
        isAgentActive: () => this.agents.isActive(agent.agentId, epoch),
        lane: 'analytics',
        freshness: 'bounded',
        result: job.result,
        maxRows: job.maxRows,
        maxBytes: DB_READER_LIMITS.maxResponseBytes - RESPONSE_OVERHEAD_BYTES,
        deadlineMs: DB_READER_LIMITS.deadlineMs,
        requestId: client.requestId ?? `db-reader-${agent.agentId}`,
        signal: abort.signal,
        audit: {
          onAdmit: async () => { handle = await this.log.start(entry); },
          onFinish: async (_ctx, finish: DbReaderAuditFinish) => {
            if (!handle) throw new Error('journal row missing');
            // the journal row is finished within the read deadline (a slow primary turns the answer into a 503)
            await this.log.finish(handle, {
              outcome: toJournalOutcome(finish.outcome), rowCount: finish.rowCount, truncated: finish.truncated ?? false,
              durationMs: finish.durationMs, errorSqlState: finish.errorSqlState,
              errorCategory: finish.outcome === 'ok' ? null : finish.outcome,
            }, finish.outcome === 'ok' ? remainingOrThrow(deadline) : FAILURE_RECORD_MS);
          },
        },
      });
      // the key is still valid when the answer is released: a revoke committed while the journal row was being finished
      // (even one whose COMMIT acknowledgement was lost to the admin) gives no data
      if (abort.signal.aborted) return; // cancel() has answered or cut the connection
      let stillActive: boolean;
      try {
        stillActive = await withTimeout(this.agents.isActive(agent.agentId, epoch), Math.max(1, deadline - Date.now()));
      } catch {
        // the primary is not reachable for the check: the result is withheld, retryable like every audit outage
        response.setHeader('Retry-After', '30');
        this.send(response, 503, { code: 'DB_READER_UNAVAILABLE', message: 'Проверка ключа временно недоступна, повторите позже' });
        return;
      }
      if (!stillActive) {
        await this.log.refused(agent.agentId, 'revoked_before_answer', client.clientIp, client.requestId, endpoint);
        this.answerRevoked(response);
        return;
      }
      if (Date.now() >= deadline) {
        // finished in the database but too late to answer: no data after the deadline
        await this.log.refused(agent.agentId, 'late_result', client.clientIp, client.requestId, endpoint);
        response.setHeader('Retry-After', '5');
        this.send(response, 503, { code: 'DB_READER_TIMEOUT', message: 'Запрос не уложился во время' });
        return;
      }
      const body = buildAnswer(result);
      if (Buffer.byteLength(body) > DB_READER_LIMITS.maxResponseBytes) {
        // only very wide column lists can get here (the rows budget keeps room for the rest): no data goes out
        await this.log.refused(agent.agentId, 'response_too_large', client.clientIp, client.requestId, endpoint);
        this.send(response, 422, { code: 'DB_READER_RESULT_TOO_LARGE', message: 'Ответ больше 16 МБ, сузьте запрос' });
        return;
      }
      if (abort.signal.aborted || response.writableEnded || response.destroyed) return;
      if (Date.now() >= deadline) {
        // assembling a large answer took the rest of the time: still nothing after the deadline
        await this.log.refused(agent.agentId, 'late_result', client.clientIp, client.requestId, endpoint);
        this.send(response, 503, { code: 'DB_READER_TIMEOUT', message: 'Запрос не уложился во время' });
        return;
      }
      response.setHeader('Cache-Control', 'no-store');
      response.status(200).type('application/json').send(body);
    } catch (error) {
      if (error instanceof DbReaderError) {
        // refused before admission (pause, queue, disabled): the executor called no audit hook — one throttled row
        if (handle === null) await this.log.refused(agent.agentId, error.code, client.clientIp, client.requestId, endpoint);
        const answer = dbReaderHttpAnswer(error);
        if (answer.retryAfterSeconds) response.setHeader('Retry-After', String(answer.retryAfterSeconds));
        this.send(response, answer.status, { ...answer.body, ...(answer.sqlState ? { sqlState: answer.sqlState } : {}) });
      } else {
        this.logger.error(`DB reader gateway failure (${(error as { code?: string }).code ?? 'error'})`);
        this.send(response, 500, { code: 'DB_READER_INTERNAL', message: 'Внутренняя ошибка шлюза' });
      }
    }
  }

  /** A limit refusal: one throttled journal row per (agent, reason), never the SQL text. */
  private async refuseLimit(response: RawResponse, agent: DbReaderAgent, client: { clientIp: string; requestId: string | null },
    endpoint: QueryLogEndpoint, reason: string, message: string, retryAfter: string): Promise<void> {
    await this.log.refused(agent.agentId, reason, client.clientIp, client.requestId, endpoint);
    response.setHeader('Retry-After', retryAfter);
    this.send(response, 429, { code: 'DB_READER_OVERLOADED', reason, message });
  }

  private answerRevoked(response: RawResponse): void {
    const answer = dbReaderHttpAnswer(new DbReaderAgentRevokedError());
    this.send(response, answer.status, answer.body);
  }

  private send(response: RawResponse, status: number, body: unknown): void {
    if (response.writableEnded || response.destroyed) return;
    response.setHeader('Cache-Control', 'no-store');
    // every 503 of this API is retryable and says when (Timeout, SourceMismatch, AuditUnavailable carry none)
    if (status === 503 && !response.getHeader?.('Retry-After')) response.setHeader('Retry-After', '30');
    response.status(status).json(body);
  }
}

/** Rejects when the promise does not settle in time (the final key check stays within the read deadline). */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    timer.unref?.();
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}
