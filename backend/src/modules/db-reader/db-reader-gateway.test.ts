import { describe, expect, it } from 'vitest';
import { ApiError } from '../../common/errors/api-error';
import { buildAnswer, compileRows, DB_READER_LIMITS, DbReaderAgentGuard, DbReaderGatewayService } from './db-reader-gateway';
import { DB_READER_INGRESS_HEADER, DB_READER_KEY_HEADER, mountDbReaderHttp, rejectNonJsonBody } from './db-reader-http';
import { validateAgentSql } from './db-reader-sql';
import { DbReaderPausedError, type DbReaderAdhocOptions } from './db-reader.types';

describe('POST /rows compiles to one parameterized SELECT', () => {
  it('lists columns, binds every value (in — one array typed by the column), asks one row more than the limit', async () => {
    const compiled = compileRows({
      table: 'Orders',
      columns: ['order_id', 'order_name'],
      where: [
        { column: 'order_id', op: 'gte', value: 100 },
        { column: 'order_name', op: 'ilike', value: '%кухня%' },
        { column: 'deleted_at', op: 'is_null' },
        { column: 'thickness_mm', op: 'in', value: [18, '16.00'] },
      ],
      order: ['-order_id', 'order_name'],
      limit: 50,
      offset: 10,
    });
    expect(compiled.sql).toBe(
      'SELECT "order_id", "order_name" FROM public."orders" WHERE "order_id" >= $1 AND "order_name" ILIKE $2'
        + ' AND "deleted_at" IS NULL AND "thickness_mm" = ANY ($3) ORDER BY "order_id" DESC, "order_name" LIMIT 51 OFFSET 10',
    );
    expect(compiled.params).toEqual([100, '%кухня%', [18, '16.00']]);
    expect(compiled.limit).toBe(50);
    await expect(validateAgentSql(compiled.sql)).resolves.toBeTruthy();
  });

  it.each([
    [{ columns: ['a'] }, 'table'],
    [{ table: 'orders; drop table x', columns: ['a'] }, 'table'],
    [{ table: 'orders' }, 'columns'],
    [{ table: 'orders', columns: ['a"b'] }, 'columns'],
    [{ table: 'orders', columns: ['*'] }, 'columns'],
    [{ table: 'orders', columns: ['a'], where: [{ column: 'a', op: 'between', value: 1 }] }, 'where.op'],
    [{ table: 'orders', columns: ['a'], where: [{ column: 'a)--', op: 'eq', value: 1 }] }, 'where.column'],
    [{ table: 'orders', columns: ['a'], where: [{ column: 'a', op: 'eq', value: { x: 1 } }] }, 'param_invalid'],
    [{ table: 'orders', columns: ['a'], where: [{ column: 'a', op: 'in', value: [{ x: 1 }] }] }, 'param_invalid'],
    [{ table: 'orders', columns: ['a'], order: ['a desc'] }, 'order'],
    [{ table: 'orders', columns: ['a'], limit: 5001 }, 'limit'],
  ])('refuses %j', (body, message) => {
    expect(() => compileRows(body as never)).toThrow(new RegExp(message));
  });
});

type Mw = (req: unknown, res: unknown, next: (error?: unknown) => void) => void;

function listener(enabled: boolean) {
  const uses: Array<{ path?: string; fns: Mw[] }> = [];
  const app = { use: (...args: unknown[]) => { uses.push(typeof args[0] === 'string' ? { path: args[0], fns: args.slice(1) as Mw[] } : { fns: args as Mw[] }); } };
  const denied: string[] = [];
  const refusedReasons: string[] = [];
  mountDbReaderHttp(app as never, {
    enabled, port: 3004, ingressSecrets: ['s'.repeat(32)], onIngressDenied: ({ clientIp }) => denied.push(clientIp),
    onRefused: ({ reason }) => refusedReasons.push(reason),
  });
  const run = (req: { path: string; port: number; headers: Record<string, string> }) => {
    const out = { status: 0, body: undefined as unknown, nextCalled: false, headers: {} as Record<string, string> };
    const res = {
      status(code: number) { out.status = code; return res; },
      setHeader(name: string, value: string) { out.headers[name] = value; },
      json(body: unknown) { out.body = body; },
    };
    const request = { path: req.path, headers: { ...req.headers }, socket: { localPort: req.port, remoteAddress: '100.64.0.9' } };
    uses[0].fns[0](request, res, () => { out.nextCalled = true; });
    return { out, request };
  };
  return { run, denied, uses, refusedReasons };
}

const path = '/api/integration/db-reader/v1/me';
const key = 'k'.repeat(43);

describe('the agents listener', () => {
  it('off: every agent path answers a retryable 503, on any port', () => {
    const { run } = listener(false);
    const { out } = run({ path, port: 3000, headers: {} });
    expect(out.status).toBe(503);
    expect(out.headers['Retry-After']).toBe('300');
  });

  it('on: the public listener answers 404; the agent listener serves nothing else', () => {
    const { run } = listener(true);
    expect(run({ path, port: 3000, headers: { [DB_READER_INGRESS_HEADER]: 's'.repeat(32) } }).out.status).toBe(404);
    expect(run({ path: '/api/v1/orders', port: 3004, headers: {} }).out.status).toBe(404);
  });

  it('on: a missing or wrong ingress stamp is 403 and is reported; the key never reaches the next step', () => {
    const { run, denied } = listener(true);
    const { out } = run({ path, port: 3004, headers: { [DB_READER_INGRESS_HEADER]: 'wrong', authorization: `Bearer ${key}` } });
    expect(out.status).toBe(403);
    expect(out.nextCalled).toBe(false);
    expect(denied).toEqual(['100.64.0.9']);
  });

  it('on: a stamped request moves the Bearer key (any case of the scheme) into its own header and drops a forged one', () => {
    const { run } = listener(true);
    const { out, request } = run({
      path, port: 3004,
      headers: { [DB_READER_INGRESS_HEADER]: 's'.repeat(32), authorization: `bearer ${key}`, [DB_READER_KEY_HEADER]: 'forged' },
    });
    expect(out.nextCalled).toBe(true);
    expect(request.headers.authorization).toBeUndefined();
    expect((request.headers as Record<string, string>)[DB_READER_KEY_HEADER]).toBe(key);
    const forged = run({ path, port: 3004, headers: { [DB_READER_INGRESS_HEADER]: 's'.repeat(32), [DB_READER_KEY_HEADER]: 'forged' } });
    expect((forged.request.headers as Record<string, string>)[DB_READER_KEY_HEADER]).toBeUndefined();
  });

  it('the agent path accepts only JSON bodies (415 before any parser), the JSON parser is limited to 64 KB', () => {
    const { uses } = listener(true);
    const pathUse = uses.find((use) => use.path === '/api/integration/db-reader/v1');
    expect(pathUse?.fns).toHaveLength(3); // non-JSON refusal, JSON ≤ 64 KB, the body error handler
    const out = { status: 0 };
    const res = { status(code: number) { out.status = code; return res; }, json: () => undefined, setHeader: () => undefined };
    let passed = false;
    rejectNonJsonBody({ path: '/query', headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': '999999' } } as never, res as never, () => { passed = true; });
    expect(out.status).toBe(415);
    expect(passed).toBe(false);
    rejectNonJsonBody({ path: '/query', headers: { 'content-type': 'application/json; charset=utf-8', 'content-length': '10' } } as never, res as never, () => { passed = true; });
    expect(passed).toBe(true);
  });
});

// --- guard -------------------------------------------------------------------------------------------------------

function guardHarness(options: { agent?: { agentId: string; name: string } | null; keyCheckFails?: boolean; minuteLimited?: boolean } = {}) {
  const journal: string[] = [];
  const rateLimit = {
    assertAllowed: async (input: { rule: { feature: string } }) => {
      if (options.minuteLimited && input.rule.feature === 'db_reader_agent_requests') throw new ApiError(429, 'RATE_LIMIT_EXCEEDED', 'x');
    },
    refund: async () => undefined,
  };
  const agents = {
    findActiveByKey: async (_key: string, epoch: string) => {
      if (options.keyCheckFails) throw Object.assign(new Error('connection refused'), { code: '08006' });
      return epoch === 'e1' && options.agent !== null ? (options.agent ?? { agentId: 'a1', name: 'Агент' }) : null;
    },
    touch: async () => undefined,
  };
  const log = {
    denied: async (_e: string, reason: string) => { journal.push(`denied:${reason}`); },
    refused: async (_a: string, reason: string) => { journal.push(`refused:${reason}`); },
  };
  const gateway = { enabled: true, port: 3004, keyEpoch: 'e1' };
  const guard = new DbReaderAgentGuard(gateway as never, agents as never, log as never, rateLimit as never);
  const request = (headers: Record<string, string>, port = 3004) => ({ headers, socket: { localPort: port }, requestId: 'req-42' });
  const context = (req: unknown) => ({ switchToHttp: () => ({ getRequest: () => req }) }) as never;
  return { guard, journal, request, context };
}

describe('the agent guard', () => {
  it('admits a key of the current epoch and keeps the normalized request id', async () => {
    const { guard, request, context } = guardHarness();
    const req = request({ [DB_READER_KEY_HEADER]: key }) as Record<string, unknown>;
    await expect(guard.canActivate(context(req))).resolves.toBe(true);
    expect(req.dbReaderAgent).toEqual({ agentId: 'a1', name: 'Агент' });
    expect(req.dbReaderClient).toMatchObject({ requestId: 'req-42' });
  });

  it('refuses another listener (404), no key / unknown or old-epoch key (401) — journaled as denied', async () => {
    const { guard, request, context, journal } = guardHarness({ agent: null });
    await expect(guard.canActivate(context(request({ [DB_READER_KEY_HEADER]: key }, 3000)))).rejects.toMatchObject({ statusCode: 404 });
    await expect(guard.canActivate(context(request({})))).rejects.toMatchObject({ statusCode: 401 });
    await expect(guard.canActivate(context(request({ [DB_READER_KEY_HEADER]: key })))).rejects.toMatchObject({ statusCode: 401 });
    expect(journal).toEqual(['denied:key_required', 'denied:unknown_or_revoked_key']);
  });

  it('a failing key check is a clean 503 (no raw driver error); the minute limit is journaled', async () => {
    const failing = guardHarness({ keyCheckFails: true });
    await expect(failing.guard.canActivate(failing.context(failing.request({ [DB_READER_KEY_HEADER]: key }))))
      .rejects.toMatchObject({ statusCode: 503, code: 'DB_READER_UNAVAILABLE' });
    const limited = guardHarness({ minuteLimited: true });
    await expect(limited.guard.canActivate(limited.context(limited.request({ [DB_READER_KEY_HEADER]: key }))))
      .rejects.toMatchObject({ statusCode: 429 });
    expect(limited.journal).toEqual(['refused:minute_limit']);
  });
});

// --- gateway service -----------------------------------------------------------------------------------------------

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function serviceHarness(options: {
  run?: (sql: string, params: unknown[], opts: DbReaderAdhocOptions) => Promise<unknown>;
  quota?: 'ok' | 'limited' | 'unavailable';
  quotaDelay?: Promise<void>;
  finishFails?: boolean;
  activeAtAnswer?: boolean | 'error';
} = {}) {
  const events: string[] = [];
  const runner = {
    runAdhoc: options.run ?? (async (_sql: string, _params: unknown[], opts: DbReaderAdhocOptions) => {
      await opts.audit.onAdmit({ operationId: opts.operationId, requestId: opts.requestId, lane: opts.lane, freshness: opts.freshness });
      events.push('read');
      await opts.audit.onFinish(
        { operationId: opts.operationId, requestId: opts.requestId, lane: opts.lane, freshness: opts.freshness },
        { outcome: 'ok', rowCount: 1, truncated: false, errorSqlState: null, durationMs: 1 },
      );
      return { columns: [{ name: 'a', type: 'int4' }], rowsJson: ['{"a":1}'], complete: true, replicaLagMs: 0, appliedLsn: '0/1' };
    }),
  };
  const log = {
    start: async (entry: { normalized?: string | null }) => { events.push(`start:${entry.normalized ?? '-'}`); return { loggedAt: new Date(), queryId: 'q' }; },
    finish: async (_h: unknown, f: { outcome: string; errorCategory?: string | null }) => {
      if (options.finishFails) throw new Error('journal down');
      events.push(`finish:${f.outcome}:${f.errorCategory ?? '-'}`);
    },
    record: async (_e: unknown, f: { outcome: string; errorCategory?: string | null }) => { events.push(`record:${f.outcome}:${f.errorCategory}`); },
    refused: async (_a: string, reason: string) => { events.push(`refused:${reason}`); },
  };
  const rateLimit = {
    assertAllowed: async () => {
      if (options.quotaDelay) await options.quotaDelay;
      if (options.quota === 'limited') throw new ApiError(429, 'RATE_LIMIT_EXCEEDED', 'x');
      if (options.quota === 'unavailable') throw new ApiError(503, 'RATE_LIMIT_UNAVAILABLE', 'x');
    },
  };
  const agents = { isActive: async () => { if (options.activeAtAnswer === 'error') throw new Error('primary down'); return options.activeAtAnswer ?? true; } };
  const service = new DbReaderGatewayService({ enabled: false, port: 3004, keyEpoch: 'e1' } as never, runner as never, agents as never, log as never, rateLimit as never);
  const request = () => ({ headers: {}, dbReaderAgent: { agentId: 'a1', name: 'Агент' }, dbReaderClient: { clientIp: '100.64.0.9', requestId: 'req-1' } });
  const response = (options: { slowDelivery?: boolean } = {}) => {
    const closeListeners: Array<() => void> = [];
    const finishListeners: Array<() => void> = [];
    let finished = false;
    const out = {
      status: 0, body: '' as unknown, headers: {} as Record<string, string>, writableEnded: false, destroyed: false,
      status_(code: number) { out.status = code; },
    };
    const res = {
      get writableEnded() { return out.writableEnded; },
      get writableFinished() { return finished; },
      get destroyed() { return out.destroyed; },
      get headersSent() { return out.writableEnded; },
      status(code: number) { out.status = code; return res; },
      setHeader(name: string, value: string) { out.headers[name] = value; },
      type() { return res; },
      send(body: string) { out.body = body; out.writableEnded = true; finished = !options.slowDelivery; },
      json(body: unknown) { out.body = body; out.writableEnded = true; finished = !options.slowDelivery; },
      once(event: 'close' | 'finish', listener: () => void) { (event === 'close' ? closeListeners : finishListeners).push(listener); },
      off(event: 'close' | 'finish', listener: () => void) {
        const list = event === 'close' ? closeListeners : finishListeners;
        const i = list.indexOf(listener);
        if (i >= 0) list.splice(i, 1);
      },
      close() { out.destroyed = true; for (const listener of [...closeListeners]) listener(); },
      destroy() { res.close(); },
      finish() { finished = true; for (const listener of [...finishListeners]) listener(); },
      listeners: closeListeners,
    };
    return { res, out };
  };
  return { service, events, request, response };
}

describe('the gateway service', () => {
  it('journals before the read and finishes before the answer; error_category is empty on success', async () => {
    const { service, events, request, response } = serviceHarness();
    const { res, out } = response();
    await service.query(request() as never, res as never, { sql: "SELECT 1 AS a WHERE 'x' = 'y'" });
    expect(events).toEqual(['start:SELECT $1 AS a WHERE $2 = $3', 'read', 'finish:ok:-']);
    expect(out.status).toBe(200);
    expect(JSON.parse(out.body as string)).toEqual({ columns: [{ name: 'a', type: 'int4' }], rowCount: 1, complete: true, replicaLagMs: 0, rows: [{ a: 1 }] });
    expect(res.listeners).toHaveLength(0);
  });

  it('three parallel requests of one agent: the third is refused even while the quota check is pending', async () => {
    const gate = deferred();
    const release = deferred();
    let reads = 0;
    const { service, request, response, events } = serviceHarness({
      quotaDelay: gate.promise,
      run: async (_sql, _params, opts) => {
        await opts.audit.onAdmit({} as never);
        reads += 1;
        await release.promise;
        await opts.audit.onFinish({} as never, { outcome: 'ok', rowCount: 0, truncated: false, errorSqlState: null, durationMs: 1 });
        return { columns: [], rowsJson: [], complete: true, replicaLagMs: 0, appliedLsn: '0/1' };
      },
    });
    const calls = [0, 1, 2].map(() => {
      const { res, out } = response();
      return { done: service.query(request() as never, res as never, { sql: 'SELECT 1 AS a' }), out };
    });
    await new Promise((r) => setTimeout(r, 20));
    gate.resolve();
    await new Promise((r) => setTimeout(r, 20));
    expect(reads).toBe(2);
    release.resolve();
    await Promise.all(calls.map((call) => call.done));
    expect(calls.map((call) => call.out.status).sort()).toEqual([200, 200, 429]);
    expect(events).toContain('refused:agent_concurrency');
    // the slots are free again
    const { res, out } = response();
    await service.query(request() as never, res as never, { sql: 'SELECT 1 AS a' });
    expect(out.status).toBe(200);
  });

  it('a client that goes away during the read aborts it (response close), and the slot is released', async () => {
    let signal: AbortSignal | undefined;
    const started = deferred();
    const { service, request, response } = serviceHarness({
      run: async (_sql, _params, opts) => {
        signal = opts.signal;
        started.resolve();
        await new Promise((resolve) => opts.signal.addEventListener('abort', resolve, { once: true }));
        throw new (await import('./db-reader.types')).DbReaderCanceledError();
      },
    });
    const { res } = response();
    const call = service.query(request() as never, res as never, { sql: 'SELECT 1 AS a' });
    await started.promise;
    res.close();
    await call;
    expect(signal?.aborted).toBe(true);
    expect(res.listeners).toHaveLength(0);
  });

  it('a revoked key stops the running reads of that agent at once (cancelAgent), not those of another agent', async () => {
    let signal: AbortSignal | undefined;
    const started = deferred();
    const { service, request, response } = serviceHarness({
      run: async (_sql, _params, opts) => {
        signal = opts.signal;
        started.resolve();
        await new Promise((resolve) => opts.signal.addEventListener('abort', resolve, { once: true }));
        throw new (await import('./db-reader.types')).DbReaderCanceledError();
      },
    });
    const { res, out } = response();
    const req = request();
    const call = service.query(req as never, res as never, { sql: 'SELECT 1 AS a' });
    await started.promise;
    service.cancelAgent('someone-else');
    expect(signal?.aborted).toBe(false);
    service.cancelAgent((req as { dbReaderAgent: { agentId: string } }).dbReaderAgent.agentId);
    await call;
    expect(signal?.aborted).toBe(true);
    expect(res.listeners).toHaveLength(0);
    // nothing started yet: the documented 401, no data, nothing hangs
    expect(out.status).toBe(401);
    expect(out.body).toMatchObject({ code: 'DB_READER_AGENT_REVOKED' });
  });

  it('a key revoked after the read finished but before the answer went out: no data is delivered (401)', async () => {
    const atJournal = deferred();
    const release = deferred();
    const { service, request, response } = serviceHarness({
      run: async (_sql, _params, opts) => {
        await opts.audit.onAdmit({} as never);
        // the journal finish is slow: the revoke lands in between
        atJournal.resolve();
        await release.promise;
        await opts.audit.onFinish({} as never, { outcome: 'ok', rowCount: 1, truncated: false, errorSqlState: null, durationMs: 1 });
        return { columns: [{ name: 'a', type: 'int4' }], rowsJson: ['{"a":1}'], complete: true, replicaLagMs: 0, appliedLsn: '0/1' };
      },
    });
    const { res, out } = response();
    const req = request();
    const call = service.query(req as never, res as never, { sql: 'SELECT 1 AS a' });
    await atJournal.promise;
    service.cancelAgent((req as { dbReaderAgent: { agentId: string } }).dbReaderAgent.agentId);
    release.resolve();
    await call;
    expect(out.status).toBe(401);
    expect(JSON.stringify(out.body ?? '')).not.toContain('"a":1');
  });

  it('a revoke committed while the journal row was finished (its COMMIT answer lost to the admin): no data is released', async () => {
    const { service, request, response, events } = serviceHarness({ activeAtAnswer: false });
    const { res, out } = response();
    await service.query(request() as never, res as never, { sql: 'SELECT 1 AS a' });
    expect(out.status).toBe(401);
    expect(out.body).toMatchObject({ code: 'DB_READER_AGENT_REVOKED' });
    expect(events).toContain('read');
  });

  it('the final key check failing on the primary withholds the result with a retryable 503', async () => {
    const { service, request, response } = serviceHarness({ activeAtAnswer: 'error' });
    const { res, out } = response();
    await service.query(request() as never, res as never, { sql: 'SELECT 1 AS a' });
    expect(out.status).toBe(503);
    expect(out.headers['Retry-After']).toBe('30');
    expect(JSON.stringify(out.body)).not.toContain('"a":1');
  });

  it('a refusal before admission (pause) answers its status and leaves one throttled journal row without SQL', async () => {
    const { service, events, request, response } = serviceHarness({ run: async () => { throw new DbReaderPausedError(); } });
    const { res, out } = response();
    await service.query(request() as never, res as never, { sql: 'SELECT secret_col FROM t' });
    expect(out.status).toBe(503);
    expect(events).toEqual(['refused:Paused']);
  });

  it('a failing journal finish gives no data', async () => {
    const { service, request, response } = serviceHarness({
      finishFails: true,
      run: async (_sql, _params, opts) => {
        await opts.audit.onAdmit({} as never);
        try {
          await opts.audit.onFinish({} as never, { outcome: 'ok', rowCount: 1, truncated: false, errorSqlState: null, durationMs: 1 });
        } catch {
          throw new (await import('./db-reader.types')).DbReaderAuditUnavailableError();
        }
        return { columns: [], rowsJson: ['{"secret":1}'], complete: true, replicaLagMs: 0, appliedLsn: '0/1' };
      },
    });
    const { res, out } = response();
    await service.query(request() as never, res as never, { sql: 'SELECT 1 AS a' });
    expect(out.status).toBe(503);
    expect(JSON.stringify(out.body)).not.toContain('secret');
  });

  it('quota: exhausted → 429 journaled once without SQL; quota store down → 503, not a quota answer', async () => {
    const limited = serviceHarness({ quota: 'limited' });
    const first = limited.response();
    await limited.service.query(limited.request() as never, first.res as never, { sql: 'SELECT 1 AS a' });
    expect(first.out.status).toBe(429);
    expect(limited.events).toEqual(['refused:daily_quota']);
    const down = serviceHarness({ quota: 'unavailable' });
    const second = down.response();
    await down.service.query(down.request() as never, second.res as never, { sql: 'SELECT 1 AS a' });
    expect(second.out.status).toBe(503);
    expect(down.events).toEqual([]);
  });

  it('rejected SQL: 400 with the reason, journaled without the SQL text', async () => {
    const { service, events, request, response } = serviceHarness();
    const { res, out } = response();
    await service.query(request() as never, res as never, { sql: "SELECT pg_sleep(1), 'secret'" });
    expect(out.status).toBe(400);
    expect(out.body).toMatchObject({ code: 'DB_READER_SQL_REJECTED', reason: 'function_not_allowed' });
    expect(events).toEqual(['record:rejected:function_not_allowed']);
  });

  it('a slow delivery keeps the agent slot until the answer has left (finish)', async () => {
    const { service, request, response } = serviceHarness();
    const slow = [response({ slowDelivery: true }), response({ slowDelivery: true })];
    const pending = slow.map(({ res }) => service.query(request() as never, res as never, { sql: 'SELECT 1 AS a' }));
    await new Promise((r) => setTimeout(r, 20));
    expect(slow.map(({ out }) => out.status)).toEqual([200, 200]);
    const third = response();
    await service.query(request() as never, third.res as never, { sql: 'SELECT 1 AS a' });
    expect(third.out.status).toBe(429);
    slow.forEach(({ res }) => res.finish());
    await Promise.all(pending);
    const fourth = response();
    await service.query(request() as never, fourth.res as never, { sql: 'SELECT 1 AS a' });
    expect(fourth.out.status).toBe(200);
  });

  it('a client that does not take the answer within a minute loses the connection; only then the slot is freed', async () => {
    const { vi } = await import('vitest');
    vi.useFakeTimers();
    try {
      const { service, request, response } = serviceHarness();
      const stalled = [response({ slowDelivery: true }), response({ slowDelivery: true })];
      const pending = stalled.map(({ res }) => service.query(request() as never, res as never, { sql: 'SELECT 1 AS a' }));
      await vi.advanceTimersByTimeAsync(10);
      const third = response();
      await service.query(request() as never, third.res as never, { sql: 'SELECT 1 AS a' });
      expect(third.out.status).toBe(429);
      await vi.advanceTimersByTimeAsync(60_000);
      await Promise.all(pending);
      expect(stalled.every(({ out }) => out.destroyed)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a read that times out is journaled as a timeout (its record is not cut by the passed deadline)', async () => {
    const realNow = Date.now;
    const finishes: Array<{ outcome: string; timeoutMs?: number }> = [];
    const { service, request, response } = serviceHarness({
      run: async (_sql, _params, opts) => {
        await opts.audit.onAdmit({} as never);
        Date.now = () => realNow() + 31_000;
        await opts.audit.onFinish({} as never, { outcome: 'timeout', rowCount: null, truncated: null, errorSqlState: '57014', durationMs: 30_000 });
        throw new (await import('./db-reader.types')).DbReaderTimeoutError();
      },
    });
    (service as unknown as { log: { finish: (h: unknown, f: { outcome: string }, t?: number) => Promise<void> } }).log.finish = async (_h, f, t) => {
      finishes.push({ outcome: f.outcome, timeoutMs: t });
    };
    try {
      const { res, out } = response();
      await service.query(request() as never, res as never, { sql: 'SELECT 1 AS a' });
      expect(finishes).toEqual([{ outcome: 'timeout', timeoutMs: 3000 }]);
      expect(out.body).toMatchObject({ code: 'DB_READER_TIMEOUT' });
    } finally {
      Date.now = realNow;
    }
  });

  it('a result that comes after the deadline is not given out', async () => {
    const realNow = Date.now;
    const { service, events, request, response } = serviceHarness({
      run: async () => {
        Date.now = () => realNow() + 31_000; // the read took longer than 30 s
        return { columns: [], rowsJson: ['{"a":1}'], complete: true, replicaLagMs: 0, appliedLsn: '0/1' };
      },
    });
    try {
      const { res, out } = response();
      await service.query(request() as never, res as never, { sql: 'SELECT 1 AS a' });
      expect(out.status).toBe(503);
      expect(out.headers['Retry-After']).toBeDefined();
      expect(JSON.stringify(out.body)).not.toContain('"a":1');
      expect(events).toContain('refused:late_result');
    } finally {
      Date.now = realNow;
    }
  });

  it('an invalid table name is not journaled as request content', async () => {
    const names: Array<string | null | undefined> = [];
    const { service, request, response } = serviceHarness();
    (service as unknown as { log: { record: (e: { tableName?: string | null }) => Promise<void> } }).log.record = async (entry) => {
      names.push(entry.tableName);
    };
    await service.rows(request() as never, response().res as never, { table: "orders' -- Иванов Иван", columns: ['a'] });
    await service.rows(request() as never, response().res as never, { table: 'orders', columns: ['a"'] });
    expect(names).toEqual([null, 'orders']);
  });

  it('at most three results are read or delivered at once, all agents together', async () => {
    const { service, request, response, events } = serviceHarness();
    const agentRequest = (agentId: string) => ({ ...request(), dbReaderAgent: { agentId, name: agentId } });
    const slow = ['a1', 'a2', 'a3'].map((agentId) => {
      const r = response({ slowDelivery: true });
      return { ...r, done: service.query(agentRequest(agentId) as never, r.res as never, { sql: 'SELECT 1 AS a' }) };
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const fourth = response();
    await service.query(agentRequest('a4') as never, fourth.res as never, { sql: 'SELECT 1 AS a' });
    expect(fourth.out.status).toBe(429);
    expect(events).toContain('refused:gateway_busy');
    slow.forEach(({ res }) => res.finish());
    await Promise.all(slow.map(({ done }) => done));
  });

  it('invalid input counts against the daily quota before it is journaled', async () => {
    const { service, events, request, response } = serviceHarness({ quota: 'limited' });
    const { res, out } = response();
    await service.query(request() as never, res as never, { sql: 'DELETE FROM orders' });
    expect(out.status).toBe(429);
    expect(events).toEqual(['refused:daily_quota']);
  });

  it('the answer keeps the executor budget below the 16 MB promise', () => {
    const row = `{"x":"${'y'.repeat(262_000)}"}`;
    const rows = Array.from({ length: 60 }, () => row);
    expect(Buffer.byteLength(buildAnswer({ columns: [{ name: 'x', type: 'text' }], rowsJson: rows, complete: false, replicaLagMs: 0 })))
      .toBeLessThan(DB_READER_LIMITS.maxResponseBytes);
  });
});

describe('the API error filter and the listener edge cases', () => {
  it('guard errors come out flat, uncached, with Retry-After on 429 and 503', async () => {
    const { DbReaderGatewayErrorFilter } = await import('./db-reader-gateway.filter');
    const filter = new DbReaderGatewayErrorFilter();
    const run = (error: unknown) => {
      const out = { status: 0, body: undefined as unknown, headers: {} as Record<string, string> };
      const res = {
        status(code: number) { out.status = code; return res; },
        setHeader(name: string, value: string) { out.headers[name] = value; },
        json(body: unknown) { out.body = body; },
      };
      filter.catch(error, { switchToHttp: () => ({ getResponse: () => res }) } as never);
      return out;
    };
    expect(run(new ApiError(401, 'DB_READER_UNAUTHORIZED', 'нет'))).toMatchObject({
      status: 401, body: { code: 'DB_READER_UNAUTHORIZED', message: 'нет' }, headers: { 'Cache-Control': 'no-store' },
    });
    expect(run(new ApiError(429, 'RATE_LIMIT_EXCEEDED', 'x', { resetMs: 12_300 })).headers['Retry-After']).toBe('13');
    expect(run(new ApiError(503, 'DB_READER_UNAVAILABLE', 'x')).headers['Retry-After']).toBe('30');
    expect(run(Object.assign(new Error('relation "x" does not exist'), { code: '42P01' }))).toMatchObject({
      status: 500, body: { code: 'DB_READER_INTERNAL' },
    });
  });

  it('a query string on the agent listener is refused (and journaled by reason only); elsewhere 404/503 stay first', () => {
    const run = (enabled: boolean, port: number) => {
      const { uses, refusedReasons } = listener(enabled);
      const out = { status: 0, next: false };
      const res = { status(code: number) { out.status = code; return res; }, json: () => undefined, setHeader: () => undefined };
      uses[0].fns[0]({ path, url: `${path}?token=secret`, headers: { [DB_READER_INGRESS_HEADER]: 's'.repeat(32) }, socket: { localPort: port } },
        res, () => { out.next = true; });
      return { ...out, refusedReasons };
    };
    expect(run(true, 3004)).toEqual({ status: 400, next: false, refusedReasons: ['query_string'] });
    // before the ingress stamp is verified only the socket peer counts, not a forwarded address
    const { uses, refusedReasons } = listener(true);
    const addresses: string[] = [];
    void refusedReasons;
    const forged = listener(true);
    void forged;
    const res = { status: () => res, json: () => undefined, setHeader: () => undefined };
    const seen: string[] = [];
    const appUses: Array<{ fns: Mw[] }> = [];
    mountDbReaderHttp({ use: (...args: unknown[]) => { if (typeof args[0] !== 'string') appUses.push({ fns: args as Mw[] }); } } as never, {
      enabled: true, port: 3004, ingressSecrets: ['s'.repeat(32)],
      onIngressDenied: ({ clientIp }) => seen.push(clientIp), onRefused: ({ clientIp }) => addresses.push(clientIp),
    });
    appUses[0].fns[0]({ path, url: `${path}?x=1`, headers: { 'x-real-ip': '8.8.8.8' }, socket: { localPort: 3004, remoteAddress: '172.19.0.5' } }, res, () => undefined);
    appUses[0].fns[0]({ path, url: path, headers: { 'x-real-ip': '8.8.8.8', [DB_READER_INGRESS_HEADER]: 'wrong' }, socket: { localPort: 3004, remoteAddress: '172.19.0.5' } }, res, () => undefined);
    expect(addresses).toEqual(['172.19.0.5']);
    expect(seen).toEqual(['172.19.0.5']);
    void uses;
    expect(run(true, 3000).status).toBe(404);
    expect(run(false, 3004).status).toBe(503);
  });

  it('every body parser error is answered on the agent path (unsupported charset → 415), never passed on', () => {
    const { uses } = listener(true);
    const handler = uses.find((use) => use.path === '/api/integration/db-reader/v1')!.fns[2] as unknown as
      (error: unknown, req: unknown, res: unknown, next: (e?: unknown) => void) => void;
    const answer = (error: unknown) => {
      const out = { status: 0, passed: false };
      const res = { status(code: number) { out.status = code; return res; }, json: () => undefined, setHeader: () => undefined };
      handler(error, {}, res, () => { out.passed = true; });
      return out;
    };
    expect(answer({ type: 'charset.unsupported', status: 415 })).toEqual({ status: 415, passed: false });
    expect(answer({ type: 'entity.too.large', status: 413 })).toEqual({ status: 413, passed: false });
    expect(answer({ type: 'something.else', status: 500 })).toEqual({ status: 400, passed: false });
  });
});
