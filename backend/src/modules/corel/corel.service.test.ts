import { EventEmitter } from 'node:events';
import { BrowserLogins } from '../auth/browser-logins';
import { TokenService } from '../auth/token.service';
import { AuthController } from '../auth/http/auth.controller';
import { WorkosAuthController } from '../auth/workos/workos-auth.controller';
import { createWorkosState, WORKOS_STATE_COOKIE_NAME } from '../auth/workos/workos-state-cookie';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateEnv } from '../../config/env.validation';
import { AuditService } from '../../common/audit/audit.service';
import { RateLimitService } from '../../rate-limit/rate-limit.service';
import { MemoryRateLimitStore } from '../../rate-limit/memory-rate-limit.store';
import { type DbReaderExecutor, DisabledDbReaderExecutor, ReplicaDbReaderExecutor } from '../db-reader/db-reader-executor';
import { DbReaderPausedError, DbReaderQueryError, DbReaderResultTooLargeError, DbReaderStaleError, type DbReaderRunOptions } from '../db-reader/db-reader.types';
import { CorelAccess, unauthorized } from './corel.access';
import { CorelReader } from './corel.reader';
import { CorelService } from './corel.service';
import { CorelSessions } from './corel.sessions';
import { missing, operations, project, searchInput, type Result } from './corel.queries';

const user = { id: '1', sessionId: 'parent', username: 'tester', role: 'manager', permissionsVersion: 3,
  policyScopeSets: { orders: { view: ['all'], export: ['own', 'assigned'] } } };
const order = { order_id: '98', order_name: 'П-023', short_name: '023', order_date: '2026-12-15', status_name: 'Готов' };
const summary = { ...order, quantity: 3, area: 0.3, positions: 3 };
const part = {
  ...order, order_version: '1', order_round: 1, detail_id: '9007199254740993', detail_version: '1',
  production_round: 1, detail_number: 3, detail_name: 'Фасад', height: 600.5, width: 300, quantity: 1,
  area: 0.18, material_name: 'МДФ', thickness_mm: 16, milling_type_name: null, edge_type_name: null,
  film_name: null, doweling: false, note: null,
};
const parts = [part, { ...part, detail_id: '112', detail_number: 5, material_name: 'ЛДСП' },
  { ...part, detail_id: '113', detail_number: 8, material_name: null }];
function result(items: object[]): Result {
  return { columns: Object.keys(items[0]).map(name => ({ name, type: 'text' })), rows: items.map(r => Object.values(r)), complete: true };
}

function fixture(executor?: DbReaderExecutor, rates?: RateLimitService) {
  const grant = vi.fn(async (_actor: { sessionId: string }) => user);
  const register = vi.fn();
  const run = vi.fn(async (id: string, _args: unknown[], options: DbReaderRunOptions) => {
    const ev = { ...options, operationId: id };
    await options.audit.onAdmit(ev);
    const data = result(id.endsWith('details') ? parts : [summary]);
    await options.audit.onFinish(ev, { outcome: 'ok', durationMs: 1, truncated: false, rowCount: data.rows.length, errorSqlState: null });
    return data;
  });
  const reader = new CorelReader(executor ?? { register, run, startupReady: true } as never);
  const audit = vi.fn(async (_db: unknown, _event: Record<string, unknown>, _stableId?: string) => '1');
  const access = { check: grant, pilotConfigured: true };
  const tokens = new TokenService();
  const hash = (session: string) => tokens.hashRefreshToken('cookie-' + session, 'fixture');
  const query = vi.fn(async (_sql: string, [digest, session]: string[]) => ({
    rows: digest === hash(session) ? [{}] : [],
  }));
  const logins = new BrowserLogins({ query } as never, tokens, { get: () => 'fixture' } as never);
  const service = new CorelService({ get: (name: string) => name === 'AUTH_SESSION_TTL_SECONDS' ? 172800 : true } as never, reader,
    access as never, new CorelSessions(), rates ?? { assertAllowed: vi.fn() } as never,
    { record: audit } as never, {} as never, logins);
  service.onModuleInit();
  const res = Object.assign(new EventEmitter(), { set: vi.fn() });
  const call = (action: Parameters<CorelService['handle']>[0], auth?: string, body?: unknown, sessionId = user.sessionId, id = user.id,
    cookie = 'erp_refresh_token=cookie-' + sessionId) =>
    service.handle(action, { socket: {}, headers: { authorization: auth, cookie }, user: { ...user, id, sessionId }, body, query: {}, params: { key: '98' },
      accessTokenExpiresAt: new Date(Date.now() + 60000) } as never, res as never);
  async function connect(shift = false, sessionId = user.sessionId) {
    const pair = await call('pair') as { code: string; secret: string };
    await call('approve', 'Bearer test', { code: pair.code, expect: user.id, shift }, sessionId);
    const answer = await call('exchange', 'CorelPair ' + pair.secret) as { token: string };
    return 'Corel ' + answer.token;
  }
  return { register, run, audit, grant, call, connect, res, access, logins, query };
}

describe('Corel + DbReaderExecutor', () => {
  afterEach(() => vi.useRealTimers());
  it.each([false, true])('requires the current browser session after a process restart (shift=%s)', async shift => {
    const before = fixture();
    const active = await before.connect(shift);
    before.logins.replaced(user.sessionId, 'successor', 'replacement');
    const after = fixture();
    await expect(after.call('search', active)).rejects.toMatchObject({ statusCode: 401 });
    const { code } = await after.call('pair') as { code: string };
    const approve = (cookie: string, session = user.sessionId) => after.call('approve', 'Bearer test',
      { code, expect: user.id, ...(shift && { shift: true }) }, session, user.id, cookie);
    const current = 'erp_refresh_token=cookie-successor';
    for (const value of ['', 'erp_refresh_token=%XX', current]) {
      await expect(approve(value)).rejects.toMatchObject({ statusCode: 401 });
    }
    after.query.mockRejectedValueOnce(Error('primary unavailable'));
    await expect(approve(current, 'successor')).rejects.toMatchObject({ statusCode: 503 });
    await expect(approve(current, 'successor')).resolves.toEqual({ approved: true });
    expect(JSON.stringify(after.audit.mock.calls)).not.toContain('cookie-successor');
  });

  it.each([
    ['password', 'WorkOS', '2'], ['WorkOS', 'password', '2'],
    ['password', 'WorkOS', '1'], ['WorkOS', 'password', '1'],
    ['password', 'password', '2'], ['WorkOS', 'WorkOS', '2'],
  ])('tracks overlapping logins finishing %s then %s for user %s', async (first, last, lastId) => {
    const f = fixture();
    const parent = await f.connect(true);
    const separate = await f.connect(true, 'separate');
    const runtime = { getFeatureFlags: () => ({ authEnabled: true, apiPrefix: '/api/v1', nodeEnv: 'test' }) } as never;
    const rates = { assertAllowed: vi.fn() } as never;
    const start = (kind: string, sessionId: string, id: string) => {
      let finish!: () => void;
      const hold = new Promise<void>(resolve => { finish = resolve; });
      const login = vi.fn(async (_input: unknown, cookie?: string) => {
        await hold;
        return { sessionId, previousSessionId: cookie === 'prior' ? user.sessionId : undefined,
          refreshToken: 'cookie-' + sessionId, refreshTokenExpiresAt: new Date(Date.now() + 86400000),
          response: { user: { id } } };
      });
      const key = 'synthetic-state-key-for-overlapping-login';
      const { state, cookieValue } = createWorkosState(key, 'login');
      const req = { requestId: 'login-' + sessionId, get: vi.fn(),
        headers: { cookie: 'erp_refresh_token=prior; ' + WORKOS_STATE_COOKIE_NAME + '=' + cookieValue } } as never;
      const res = { cookie: vi.fn() } as never;
      const done = kind === 'WorkOS'
        ? new WorkosAuthController({ loginWithCode: login } as never, null, runtime, rates, { get: () => key } as never,
          f.logins).callback(req, res, { code: 'code', state })
        : new AuthController({ login } as never, {} as never, runtime, rates, vi.fn(), f.logins)
          .login(req, res, { username: 'test', password: 'pass' });
      return { finish, done, login };
    };
    const b = start(first, 'first', user.id);
    const c = start(last, 'last', lastId);
    await Promise.resolve();
    expect(b.login.mock.calls[0][1]).toBe('prior');
    expect(c.login.mock.calls[0][1]).toBe('prior');
    b.finish();
    await b.done;
    const intermediate = await f.connect(true, 'first');
    await f.call('details', intermediate);
    const reserved = await f.call('pair') as { code: string; secret: string };
    await f.call('approve', 'Bearer test', { code: reserved.code, expect: user.id }, 'first');
    c.finish();
    await c.done;
    for (const token of [parent, intermediate]) {
      await expect(f.call('details', token)).rejects.toMatchObject({ statusCode: 401 });
    }
    await expect(f.call('exchange', 'CorelPair ' + reserved.secret)).rejects.toMatchObject({ statusCode: 401 });
    const { code } = await f.call('pair') as { code: string };
    // Even a delayed response carrying the previous cookie cannot restore the first session.
    await expect(f.call('approve', 'Bearer test', { code, expect: user.id }, 'first')).rejects.toMatchObject({ statusCode: 401 });
    await expect(f.call('approve', 'Bearer test', { code, expect: lastId }, 'last', lastId)).resolves.toEqual({ approved: true });
    await f.call('details', separate);
    const events = f.audit.mock.calls.map(c => c[1]).filter(e => e.event === 'corel.session.revoked');
    expect(events.map(e => e.requestId)).toEqual(['login-first', 'login-last']);
    expect(events[0].entityId).not.toBe(events[1].entityId);
    for (const event of events) expect(event.metadata).toMatchObject({ reason: 'browser_replaced' });
  });

  it.each(['password B', 'password A', 'WorkOS B'])('disconnects the earlier tab before logout with expired bearer: %s', async mode => {
    vi.useFakeTimers();
    const f = fixture();
    const old = await f.connect(true);
    const other = await f.connect(true, 'other');
    vi.advanceTimersByTime(31 * 60000);
    const response = { user: { id: mode.endsWith('A') ? user.id : '2' } };
    const login = vi.fn(async (_input: unknown, cookie?: string) => ({
      sessionId: 'next-login',
      previousSessionId: cookie === 'prior' ? user.sessionId : undefined,
      refreshToken: 'next', refreshTokenExpiresAt: new Date(Date.now() + 86400000), response,
    }));
    const runtime = { getFeatureFlags: () => ({ authEnabled: true, apiPrefix: '/api', nodeEnv: 'test' }) } as never;
    const rates = { assertAllowed: vi.fn() } as never;
    const logout = vi.fn(async () => ({}));
    const local = new AuthController({ login } as never, { logout } as never, runtime, rates, vi.fn(), f.logins);
    const req = (token: string) => ({ get: vi.fn(), headers: { cookie: 'erp_refresh_token=' + token },
      requestId: 'replace-login' }) as never;
    const res = { cookie: vi.fn() } as never;
    if (mode.startsWith('WorkOS')) {
      const stateKey = 'synthetic-state-key-for-controller-test';
      const { state, cookieValue } = createWorkosState(stateKey, 'login');
      const sso = new WorkosAuthController({ loginWithCode: login } as never, null, runtime, rates,
        { get: () => stateKey } as never, f.logins);
      const callback = req('prior; ' + WORKOS_STATE_COOKIE_NAME + '=' + cookieValue);
      expect(await sso.callback(callback, res, { code: 'test', state })).toEqual(response);
    } else {
      expect(await local.login(req('prior'), res, { username: 'test', password: 'test' })).toEqual(response);
    }
    expect(login.mock.calls[0][1]).toBe('prior');
    await expect(f.call('details', old)).rejects.toMatchObject({ statusCode: 401 });
    // The old bearer has expired: middleware supplies no current user. Logout sees only the new cookie.
    await local.logout(req('next'), res);
    expect(logout).toHaveBeenCalledWith(expect.objectContaining({ refreshToken: 'next', currentUser: undefined }));
    await expect(f.call('search', old)).rejects.toMatchObject({ statusCode: 401 });
    expect(f.run).not.toHaveBeenCalled();
    await f.call('details', other);
    const revocations = f.audit.mock.calls.map(c => c[1]).filter(e => e.event === 'corel.session.revoked');
    expect(revocations).toEqual([expect.objectContaining({ requestId: 'replace-login', actorUserId: user.id,
      metadata: expect.objectContaining({ reason: 'browser_replaced' }) })]);
  });
  it('does not turn an overlapping refresh into another login or restore the superseded connection', async () => {
    const f = fixture();
    const old = await f.connect(true);
    const runtime = { getFeatureFlags: () => ({ authEnabled: true, apiPrefix: '/api/v1', nodeEnv: 'test' }) } as never;
    const rates = { assertAllowed: vi.fn() } as never;
    let finish!: () => void;
    const delay = new Promise<void>(resolve => { finish = resolve; });
    const refresh = vi.fn(async () => {
      await delay;
      return { refreshToken: 'rotated', refreshTokenExpiresAt: new Date(Date.now() + 60000), response: { user } };
    });
    const controller = new AuthController({} as never, { refresh } as never, runtime, rates, vi.fn(), f.logins);
    const req = { get: vi.fn(), headers: { cookie: 'erp_refresh_token=cookie-parent' } } as never;
    const res = { cookie: vi.fn() } as never;
    const rotating = controller.refresh(req, res);
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledOnce();
    await f.call('details', old);
    f.logins.replaced(user.sessionId, 'new-login', 'password-login');
    const active = await f.connect(true, 'new-login');
    finish();
    await expect(rotating).resolves.toEqual({ user });
    await expect(f.call('details', old)).rejects.toMatchObject({ statusCode: 401 });
    await f.call('details', active);
    const { code } = await f.call('pair') as { code: string };
    await expect(f.call('approve', 'Bearer test', { code, expect: user.id })).rejects.toMatchObject({ statusCode: 401 });
    expect(f.audit.mock.calls.filter(c => c[1].event === 'corel.session.revoked')).toHaveLength(1);
  });

  it('cuts off an in-flight read even if the replacement audit fails and retries with the original identity', async () => {
    const f = fixture();
    const old = await f.connect(true);
    f.grant.mockResolvedValueOnce(user).mockImplementationOnce(async () => {
      f.audit.mockRejectedValueOnce(Error('temporary'));
      f.logins.replaced(user.sessionId, 'next-login', 'initial-login');
      return user;
    });
    await expect(f.call('details', old)).rejects.toMatchObject({ statusCode: 401 });
    await f.call('logout', old);
    const attempts = f.audit.mock.calls.filter(c => c[1].event === 'corel.session.revoked');
    expect(attempts.map(c => c[1].requestId)).toEqual(['initial-login', 'initial-login']);
    expect(attempts[1][2]).toBe(attempts[0][2]);
  });
  it.each(['cancel', 'logout'])('stores only one %s event after a lost commit reply and concurrent retries', async action => {
    const f = fixture();
    const { code, secret } = await f.call('pair') as { code: string; secret: string };
    const trace = f.audit.mock.calls[0][1].entityId;
    const auth = action === 'logout' ? await f.connect() : '';
    const retry = () => action === 'logout' ? f.call('logout', auth)
      : f.call('approve', 'Bearer test', { code, expect: user.id, cancel: true });
    const persisted = new Set<string>();
    const writer = new AuditService();
    const query = vi.fn(async (sql: string, args: string[]) => {
      if (sql.includes('SELECT audit_id')) {
        return { rows: persisted.has(args[0]) ? [{ audit_id: args[0] }] : [] };
      }
      const id = args[23];
      if (persisted.has(id) && sql.includes('ON CONFLICT (audit_id) DO NOTHING')) return { rows: [] };
      persisted.add(id);
      throw Error('timeout after commit');
    });
    f.audit.mockImplementation(async (_, event, id) => id ? writer.record({ query } as never, event as never, id) : '1');
    await expect(retry()).rejects.toMatchObject({ statusCode: 503 });
    await expect(action === 'logout' ? f.call('search', auth) : f.call('exchange', 'CorelPair ' + secret))
      .rejects.toMatchObject({ statusCode: 401 });
    if (action === 'cancel') expect(f.audit.mock.calls.at(-1)?.[1]).toMatchObject({ entityId: trace, event: 'corel.exchange.denied' });
    await Promise.all([retry(), retry()]);
    expect([...persisted]).toEqual([expect.stringMatching(/^[a-f0-9-]{36}$/)]);
    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls[0][0]).toContain('$24::uuid');
    expect(query.mock.calls[2][0]).toContain('SELECT audit_id');
    const records = f.audit.mock.calls.filter(call => call[2]);
    expect(records).toHaveLength(2);
    expect(records[1][1].requestId).toBe(records[0][1].requestId);
  });

  it('allows five employees on one IP to confirm after 110s without auditing normal polls as denials', async () => {
    vi.useFakeTimers();
    const f = fixture(undefined, new RateLimitService(new MemoryRateLimitStore()));
    const pairs = await Promise.all(Array.from({ length: 5 }, () => f.call('pair'))) as { code: string; secret: string }[];
    const poll = (pair: typeof pairs[number]) => f.call('exchange', 'CorelPair ' + pair.secret);
    // Minimum VBA intervals, without network overhead or positive jitter.
    const start = Date.now();
    for (let t = 2, delay = 4; t < 110; t += delay, delay = Math.min(10, delay + 2)) {
      vi.setSystemTime(start + t * 1000);
      for (const pair of pairs) await expect(poll(pair)).rejects.toMatchObject({ statusCode: 409, code: 'COREL_PENDING' });
    }
    expect(f.audit).toHaveBeenCalledTimes(5);
    vi.setSystemTime(start + 110000);
    for (const [i, pair] of pairs.entries()) {
      const id = String(i + 1);
      await f.call('approve', 'Bearer test', { code: pair.code, expect: id, shift: true }, 'parent-' + id, id);
    }
    vi.setSystemTime(start + 112000);
    for (const pair of pairs) await expect(poll(pair)).resolves.toHaveProperty('token');
    await expect(poll(pairs[0])).rejects.toMatchObject({ statusCode: 401 });
    expect(f.audit.mock.calls.filter(c => c[1].event === 'corel.exchange.denied')).toHaveLength(1);
  });
  it('requires explicit enablement, refuses the disabled implementation', async () => {
    expect(validateEnv({}).BACKEND_ENABLE_COREL).toBe(false);
    expect(() => validateEnv({ BACKEND_ENABLE_COREL: 'true' })).toThrow();
    expect(() => validateEnv({
      BACKEND_ENABLE_COREL: 'true', BACKEND_ENABLE_AUTH: 'true', BACKEND_ENABLE_ORDERS: 'true',
      BACKEND_ENABLE_DB_READER_INTERNAL: 'true', DB_READER_INTERACTIVE_LANE: 'false',
    })).toThrow(/Corel requires/);
    const f = fixture(new DisabledDbReaderExecutor());
    await expect(f.call('pair')).rejects.toMatchObject({ statusCode: 503 });
    expect(f.audit.mock.calls.map(c => c[1])).toEqual([expect.objectContaining({
      event: 'corel.pair.denied', entityId: expect.any(String), requestId: expect.any(String),
    })]);
  });
  it('fails closed without readiness and recovers after replica verification without registering again', async () => {
    const absent = fixture({ register: vi.fn(), run: vi.fn() });
    await expect(absent.call('pair')).rejects.toMatchObject({ statusCode: 503 });
    let ready = false;
    const execute = vi.fn(async (statement: { sql: string }, args: unknown[], opts: DbReaderRunOptions, id: string) => {
      expect(statement.sql).toBe(operations['corel.orders.search']);
      return f.run(id, args, opts);
    });
    const executor = new ReplicaDbReaderExecutor({ engine: () => ready ? { execute } : null } as never);
    expect(executor).not.toBeInstanceOf(DisabledDbReaderExecutor);
    const f = fixture(executor);
    executor.onApplicationBootstrap();
    expect(executor.startupReady).toBe(false);
    await expect(f.call('pair')).rejects.toMatchObject({ statusCode: 503 });
    expect(f.audit.mock.calls[0][1].event).toBe('corel.pair.denied');
    ready = true;
    expect(executor.startupReady).toBe(true);
    const auth = await f.connect();
    await expect(f.call('search', auth)).resolves.toMatchObject({ items: [summary] });
    expect(execute).toHaveBeenCalledTimes(1);
    ready = false;
    await expect(f.call('search', auth)).rejects.toMatchObject({ statusCode: 503 });
    await expect(f.call('logout', auth)).resolves.toEqual({ revoked: true });
    ready = true;
    await expect(f.call('search', auth)).rejects.toMatchObject({ statusCode: 401 });
  });
  it('keeps pause and query failures separate from fixed-query limits without exposing SQLSTATE', async () => {
    const f = fixture();
    const auth = await f.connect();
    f.run.mockRejectedValueOnce(new DbReaderPausedError());
    await expect(f.call('search', auth)).rejects.toMatchObject({ statusCode: 503, code: 'DB_READER_PAUSED' });
    f.run.mockRejectedValueOnce(new DbReaderResultTooLargeError());
    await expect(f.call('search', auth)).rejects.toMatchObject({ statusCode: 422 });
    expect(f.run.mock.calls[1][2]).toMatchObject({ result: 'complete', maxRows: 51 });
    f.run.mockRejectedValueOnce(new DbReaderQueryError('54000'));
    await expect(f.call('details', auth)).rejects.toMatchObject({
      statusCode: 422, code: 'COREL_LIMIT', message: 'Превышен предел запроса', details: undefined,
    });
    f.run.mockRejectedValueOnce(new DbReaderQueryError('42501'));
    await expect(f.call('details', auth)).rejects.toMatchObject({
      statusCode: 503, code: 'COREL_QUERY', message: 'Не удалось прочитать заказ', details: undefined,
    });
  });
  it('releases the slot and records revocation when the ERP session ends before or during a read', async () => {
    const f = fixture();
    for (let i = 0; i < 5; i++) {
      const key = await f.connect();
      for (let n = 0; n < i % 3; n++) f.grant.mockResolvedValueOnce(user);
      f.grant.mockRejectedValueOnce(unauthorized());
      await expect(f.call('details', key)).rejects.toMatchObject({ statusCode: 401 });
      const calls = f.grant.mock.calls.length;
      await expect(f.call('search', key)).rejects.toMatchObject({ statusCode: 401 });
      expect(f.grant).toHaveBeenCalledTimes(calls);
    }
    const events = f.audit.mock.calls.map(c => c[1].event);
    expect(events.filter(e => e === 'corel.session.revoked')).toHaveLength(5);
    expect(events.filter(e => e === 'corel.details.denied')).toHaveLength(5);
    await expect(f.connect()).resolves.toMatch(/^Corel /);
  });

  it('keeps an audit outage during parent revocation from consuming active slots', async () => {
    const f = fixture();
    for (let i = 0; i < 5; i++) {
      const auth = await f.connect();
      f.grant.mockRejectedValueOnce(unauthorized());
      f.audit.mockResolvedValueOnce('');
      await expect(f.call('details', auth)).rejects.toMatchObject({ statusCode: 503 });
      await expect(f.call('search', auth)).rejects.toMatchObject({ statusCode: 401 });
    }
    await expect(f.connect()).resolves.toMatch(/^Corel /);
  });

  it('keeps an inaccessible target in protected metadata only, without linking an order to the denial', async () => {
    const f = fixture();
    const auth = await f.connect();
    f.grant.mockRejectedValueOnce(missing());
    await expect(f.call('details', auth)).rejects.toMatchObject({ statusCode: 404 });
    expect(f.run).not.toHaveBeenCalled();
    expect(f.audit.mock.calls.at(-1)?.[1]).toMatchObject({
      event: 'corel.details.denied', relatedOrderId: null, metadata: { orderKey: '98' },
    });
  });
  it('loads both operations with strict freshness, all materials and correlated audit', async () => {
    const f = fixture();
    const auth = await f.connect();
    expect(f.register.mock.calls).toEqual(Object.entries(operations));
    expect(await f.call('search', auth)).toMatchObject({ items: [summary], before: null });
    expect(await f.call('details', auth)).toMatchObject({ count: 3, items: parts });
    expect(f.run.mock.calls[0][1]).toEqual(['1', true, false, false, false, true, true, null, '']);
    expect(f.run.mock.calls[1][2]).toMatchObject({ lane: 'interactive', freshness: 'strict', result: 'complete' });
    await f.call('logout', auth);
    const events = f.audit.mock.calls.map(c => c[1]);
    expect(new Set(events.map(e => e.entityId)).size).toBe(1);
    expect(JSON.stringify(events)).not.toContain(auth.slice(6));
    expect(events.find(e => e.relatedOrderId != null)?.relatedOrderId).toBe('98');
    expect(events.at(-1)).toMatchObject({ actorUsername: 'tester', actorRole: 'manager' });
    expect(events.map(e => e.event)).toContain('corel.read.finished');
    await expect(f.call('details', auth)).rejects.toMatchObject({ statusCode: 401 });
  });
  it('denies access before any query and checks for revocation while reading', async () => {
    const f = fixture();
    const auth = await f.connect();
    f.grant.mockRejectedValueOnce(Error('revoked'));
    await expect(f.call('details', auth)).rejects.toThrow();
    expect(f.run).not.toHaveBeenCalled();
    f.grant.mockResolvedValueOnce(user).mockRejectedValueOnce(Error('revoked'));
    await expect(f.call('details', auth)).rejects.toThrow();
    expect(f.run).toHaveBeenCalledOnce();
  });
  it('rejects a result without hooks, missing audit and stale replicas', async () => {
    const f = fixture();
    const auth = await f.connect();
    f.run.mockResolvedValueOnce(result([summary]));
    await expect(f.call('search', auth)).rejects.toMatchObject({ statusCode: 503 });
    f.audit.mockResolvedValueOnce('');
    await expect(f.call('search', auth)).rejects.toMatchObject({ statusCode: 503 });
    f.run.mockRejectedValueOnce(new DbReaderStaleError());
    await expect(f.call('search', auth)).rejects.toMatchObject({ statusCode: 503 });
    expect(f.res.set).toHaveBeenCalledWith('Retry-After', '5');
  });
  it('revokes immediately and retries a failed audit exactly once on concurrent logout', async () => {
    const f = fixture();
    const auth = await f.connect();
    f.audit.mockResolvedValueOnce('');
    await expect(f.call('logout', auth)).rejects.toMatchObject({ statusCode: 503 });
    await expect(f.call('search', auth)).rejects.toMatchObject({ statusCode: 401 });
    f.audit.mockClear();
    await Promise.all([f.call('logout', auth), f.call('logout', auth)]);
    expect(f.audit).toHaveBeenCalledTimes(1);
    expect(f.audit.mock.calls[0][1].event).toBe('corel.session.revoked');
  });
  it('accepts shift only as an explicit boolean and audits the choice without credentials', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const pair = await f.call('pair') as { code: string; secret: string };
    const approval = { code: pair.code, expect: user.id };
    for (const shift of ['true', 1, null]) {
      await expect(f.call('approve', 'Bearer test', { ...approval, shift })).rejects.toMatchObject({ statusCode: 422 });
    }
    await f.call('approve', 'Bearer test', { ...approval, shift: true });
    expect(f.audit.mock.calls.at(-1)?.[1]).toMatchObject({
      event: 'corel.pair.approval_requested', metadata: { shift: true },
    });
    const { token } = await f.call('exchange', 'CorelPair ' + pair.secret) as { token: string };
    const header = 'Corel ' + token;
    vi.advanceTimersByTime(31 * 60000);
    expect(await f.call('search', header)).toMatchObject({ items: [summary] });
    await f.call('logout', header);
    await expect(f.call('search', header)).rejects.toMatchObject({ statusCode: 401 });
    const events = JSON.stringify(f.audit.mock.calls);
    for (const value of [pair.code, pair.secret, token]) expect(events).not.toContain(value);
  });
  it('reclaims four abandoned shifts on a new login without reads by the old clients', async () => {
    const f = fixture();
    const pair = async (sessionId: string) => {
      const request = await f.call('pair') as { code: string; secret: string };
      await f.call('approve', 'Bearer test', { code: request.code, expect: user.id, shift: true }, sessionId);
      return 'CorelPair ' + request.secret;
    };
    for (let n = 0; n < 4; n++) await f.call('exchange', await pair('old-' + n));
    const next = await pair('new');
    f.grant.mockRejectedValueOnce(Error('database offline'));
    await expect(f.call('exchange', next)).rejects.toMatchObject({ statusCode: 503 });
    await expect(f.call('exchange', next)).rejects.toMatchObject({ statusCode: 429 });
    expect(f.audit.mock.calls.filter(c => c[1].event === 'corel.session.revoked')).toHaveLength(0);
    f.grant.mockImplementation(async actor => {
      if (actor.sessionId !== 'new') throw unauthorized();
      return user;
    });
    await expect(f.call('exchange', next)).resolves.toMatchObject({ token: expect.any(String) });
    const revoked = f.audit.mock.calls.filter(c => c[1].event === 'corel.session.revoked');
    expect(revoked).toHaveLength(4);
    expect(new Set(revoked.map(c => c[1].entityId)).size).toBe(4);
    expect(f.run).not.toHaveBeenCalled();
  });

  it('retries failed automatic revocation audit below quota, once across concurrent exchanges', async () => {
    const f = fixture();
    const old = await f.connect();
    const trace = f.audit.mock.calls[0][1].entityId;
    for (let i = 0; i < 3; i++) await f.connect();
    const fresh = async () => {
      const request = await f.call('pair') as { code: string; secret: string };
      await f.call('approve', 'Bearer test', { code: request.code, expect: user.id, shift: true }, 'fresh');
      return () => f.call('exchange', 'CorelPair ' + request.secret);
    };
    const first = await fresh();
    const second = await fresh();
    f.grant.mockRejectedValueOnce(unauthorized());
    f.audit.mockRejectedValueOnce(Error('write failed'));
    await expect(first()).rejects.toMatchObject({ statusCode: 503 });
    await expect(f.call('search', old)).rejects.toMatchObject({ statusCode: 401 });
    expect(f.run).not.toHaveBeenCalled();
    const results = await Promise.allSettled([first(), second()]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ statusCode: 429 }) });
    const logs = f.audit.mock.calls.map(c => c[1]).filter(e => e.event === 'corel.session.revoked');
    expect(logs).toHaveLength(2);
    for (const entry of logs) expect(entry).toMatchObject({
      entityId: trace, actorUserId: user.id, actorUsername: user.username,
      metadata: { reason: 'parent_inactive' },
    });
    await expect(f.call('search', old)).rejects.toMatchObject({ statusCode: 401 });
  });
  it('revokes a shift immediately when the parent ERP session is no longer active', async () => {
    const f = fixture();
    const pair = await f.call('pair') as { code: string; secret: string };
    await f.call('approve', 'Bearer test', { code: pair.code, expect: user.id, shift: true });
    const { token } = await f.call('exchange', 'CorelPair ' + pair.secret) as { token: string };
    f.grant.mockRejectedValueOnce(unauthorized());
    await expect(f.call('search', 'Corel ' + token)).rejects.toMatchObject({ statusCode: 401 });
    await expect(f.call('search', 'Corel ' + token)).rejects.toMatchObject({ statusCode: 401 });
    expect(f.run).not.toHaveBeenCalled();
  });
  it('leaves the request pending if the ERP login ends before the cancellation decision', async () => {
    const f = fixture();
    const { code, secret } = await f.call('pair') as { code: string; secret: string };
    const body = { code, expect: user.id, cancel: true };
    f.grant.mockRejectedValueOnce(unauthorized());
    await expect(f.call('approve', 'Bearer test', body)).rejects.toMatchObject({ statusCode: 401 });
    expect(f.grant).toHaveBeenCalledTimes(1);
    expect(f.audit.mock.calls[1][1].entityId).toBe(f.audit.mock.calls[0][1].entityId);
    expect(f.audit.mock.calls.map(c => c[1].event)).toEqual(['corel.pair.started', 'corel.approve.denied']);
    await expect(f.call('exchange', 'CorelPair ' + secret)).rejects.toMatchObject({ code: 'COREL_PENDING' });
    // The failed decision did not bind the pair to the expired parent.
    await expect(f.call('approve', 'Bearer test', body, 'fresh-parent')).resolves.toEqual({ approved: false });
    expect(f.audit.mock.calls.at(-1)?.[1]).toMatchObject({
      event: 'corel.pair.cancel_requested', entityId: f.audit.mock.calls[0][1].entityId,
    });
    await expect(f.call('exchange', 'CorelPair ' + secret)).rejects.toMatchObject({ statusCode: 401 });
  });
  it('does not attach the order to a session revocation during a details read', async () => {
    const f = fixture();
    const auth = await f.connect();
    f.grant.mockResolvedValueOnce(user).mockRejectedValueOnce(unauthorized());
    await expect(f.call('details', auth)).rejects.toMatchObject({ statusCode: 401 });
    const revoked = f.audit.mock.calls.map(c => c[1]).filter(e => e.event === 'corel.session.revoked');
    expect(revoked).toEqual([expect.objectContaining({
      relatedOrderId: null, metadata: { reason: 'parent_inactive', orderKey: undefined },
    })]);
  });
  it('cancels only a pending request under the expected identity, never issues a token', async () => {
    const f = fixture();
    const { code, secret } = await f.call('pair') as { code: string; secret: string };
    const body = { code, expect: user.id, cancel: true };
    for (const bad of [{ ...body, expect: '2' }, { ...body, shift: true }, { ...body, cancel: false }]) {
      await expect(f.call('approve', 'Bearer test', bad)).rejects.toMatchObject({ statusCode: 422 });
    }
    await expect(f.call('approve', 'Bearer test', body)).resolves.toEqual({ approved: false });
    expect(f.audit.mock.calls.at(-1)?.[1]).toMatchObject({ event: 'corel.pair.cancel_requested' });
    await expect(f.call('exchange', 'CorelPair ' + secret)).rejects.toMatchObject({ statusCode: 401 });
    await expect(f.call('approve', 'Bearer test', { code, expect: user.id })).rejects.toMatchObject({ statusCode: 409 });
    expect(f.audit.mock.calls.at(-1)?.[1].entityId).toBe(f.audit.mock.calls[0][1].entityId);
  });
  it('ties both denials of a concurrent cancellation to the original request', async () => {
    const f = fixture();
    const { code } = await f.call('pair') as { code: string };
    const cancel = () => f.call('approve', 'Bearer test', { code, expect: user.id, cancel: true });
    f.audit.mockImplementationOnce(() => new Promise((_, reject) => setImmediate(() => reject(Error('temporary')))));
    const results = await Promise.allSettled([cancel(), cancel()]);
    for (const result of results) expect(result).toMatchObject({ status: 'rejected', reason: { statusCode: 503 } });
    const trace = f.audit.mock.calls[0][1].entityId;
    expect(f.audit.mock.calls.filter(c => c[1].event === 'corel.approve.denied').map(c => c[1].entityId)).toEqual([trace, trace]);
  });
  it('persists a retried cancellation on the original trace after a failed audit', async () => {
    const f = fixture();
    const { code, secret } = await f.call('pair') as { code: string; secret: string };
    const trace = f.audit.mock.calls[0][1].entityId;
    const cancel = () => f.call('approve', 'Bearer test', { code, expect: user.id, cancel: true });
    f.audit.mockRejectedValueOnce(Error('temporary'));
    await expect(cancel()).rejects.toMatchObject({ statusCode: 503 });
    await expect(f.call('exchange', 'CorelPair ' + secret)).rejects.toMatchObject({ statusCode: 401 });
    await expect(f.call('approve', 'Bearer test', { code, expect: user.id })).rejects.toMatchObject({ statusCode: 409 });
    await expect(Promise.all([cancel(), cancel()])).resolves.toEqual([{ approved: false }, { approved: false }]);
    const attempts = f.audit.mock.calls.filter(c => c[1].event === 'corel.pair.cancel_requested');
    expect(attempts.map(c => c[1].entityId)).toEqual([trace, trace]);
  });
  it('permits only the original cancellation audit retry after the browser switched accounts', async () => {
    const f = fixture();
    const { code } = await f.call('pair') as { code: string };
    const body = { code, expect: user.id, cancel: true };
    f.audit.mockRejectedValueOnce(Error('temporary'));
    await expect(f.call('approve', 'Bearer test', body)).rejects.toMatchObject({ statusCode: 503 });
    f.logins.replaced(user.sessionId, 'other', 'new-login');
    const cancel = (request: string) => f.call('approve', 'Bearer test', { ...body, code: request },
      user.sessionId, user.id, 'erp_refresh_token=cookie-other');
    await expect(cancel(code)).resolves.toEqual({ approved: false });
    const other = await f.call('pair') as { code: string };
    await expect(cancel(other.code)).rejects.toMatchObject({ statusCode: 401 });
  });
  it('rejects stale permissions before approval', async () => {
    const f = fixture();
    const { code } = await f.call('pair') as { code: string };
    f.grant.mockResolvedValueOnce({ ...user, permissionsVersion: 4 });
    await expect(f.call('approve', 'Bearer test', { code, expect: '1' })).rejects.toMatchObject({ statusCode: 401 });
  });
  it('rejects a mismatched account before approval', async () => {
    const f = fixture();
    const { code } = await f.call('pair') as { code: string };
    await expect(f.call('approve', 'Bearer test', { code, expect: '2' })).rejects.toMatchObject({ statusCode: 422 });
    await expect(f.call('approve', 'Bearer test', { code, expect: '1' })).resolves.toEqual({ approved: true });
  });
  it('does not claim activation if the exchange expires during its final check', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.grant.mockResolvedValueOnce(user).mockResolvedValueOnce(user).mockResolvedValueOnce(user)
      .mockImplementationOnce(async () => { vi.advanceTimersByTime(120000); return user; });
    await expect(f.connect()).rejects.toMatchObject({ statusCode: 401 });
    const tail = f.audit.mock.calls.slice(-2).map(c => c[1]);
    expect(tail[0]).toMatchObject({ event: 'corel.pair.exchange_requested', after: { state: 'exchanging' } });
    expect(tail[1].event).toBe('corel.exchange.denied');
  });
  it('hides the sentinel but checks all 51 keys', () => {
    expect(searchInput.safeParse({ before: '' }).success).toBe(true);
    expect(searchInput.safeParse({}).success).toBe(true);
    const page = project(result(Array.from({ length: 51 }, (_, n) => ({ ...summary, order_id: String(100 - n) }))));
    expect(page.body.items).toHaveLength(50);
    expect(page.ids).toHaveLength(51);
    expect(page.body).toMatchObject({ before: '51' });
  });
  it('rejects incomplete or malformed results and versions quantities and lookup fields', () => {
    const source = result(parts);
    const initial = project(source, '98').body;
    expect(() => project({ ...source, complete: false }, '98')).toThrow();
    expect(() => project(source, '99')).toThrow();
    expect(() => project(result([part, part]), '98')).toThrow();
    expect(() => project(result([{ ...part, contact: 'private' }]), '98')).toThrow();
    for (const change of [{ quantity: 2 }, { film_name: 'Белая' }, { production_round: 2 }]) {
      expect(project(result([{ ...part, ...change }, ...parts.slice(1)]), '98').body)
        .not.toMatchObject({ revision: 'revision' in initial ? initial.revision : '' });
    }
  });
  it('refuses pairing and reads without a valid pilot list but permits logout', async () => {
    const f = fixture();
    const auth = await f.connect();
    f.access.pilotConfigured = false;
    await expect(f.call('pair')).rejects.toMatchObject({ statusCode: 503 });
    await expect(f.call('search', auth)).rejects.toMatchObject({ statusCode: 503 });
    expect(f.run).not.toHaveBeenCalled();
    await expect(f.call('logout', auth)).resolves.toEqual({ revoked: true });
    f.access.pilotConfigured = true;
    await expect(f.call('search', auth)).rejects.toMatchObject({ statusCode: 401 });
  });

  it.each([undefined, '', '*', '01', '-1', '0', '1,', '1,bad', '1,1', '1, 2', '1\n', ' 1', '1,9223372036854775808'])(
    'rejects the entire malformed or missing pilot list %j without breaking ERP startup', raw => {
      const cfg = validateEnv({ COREL_PILOT_USER_IDS: raw });
      expect(cfg.COREL_PILOT_USER_IDS).toBe(raw);
      const access = new CorelAccess({} as never, {} as never, { get: () => raw } as never);
      expect(access.pilotConfigured).toBe(false);
    },
  );

  it('requires an active role and both permissions in a fresh primary snapshot', async () => {
    const tx = { query: vi.fn(async () => ({ rows: [{ order_id: '98' }] })) };
    const db = { readSnapshot: vi.fn(fn => fn(tx)) };
    const auth = { userId: '1', role: 'manager', roleIsActive: true, isActive: true, isServiceAccount: false,
      scopeSets: user.policyScopeSets, permissions: ['orders.view', 'orders.export'] };
    const grants = vi.fn(async () => auth);
    let pilots = '1,9223372036854775807';
    const access = new CorelAccess(db as never, { loadUserAuthorization: grants } as never,
      { get: (name: string) => name === 'COREL_PILOT_USER_IDS' ? pilots : 1800 } as never);
    await access.check(user, ['98'], true);
    expect(grants).toHaveBeenCalledWith('1', tx);
    await expect(access.check(user, ['99'], true)).rejects.toMatchObject({ statusCode: 404 });
    await expect(access.check(user, ['98', '99'])).rejects.toMatchObject({ statusCode: 503 });
    for (const update of [{ roleIsActive: false }, { isServiceAccount: true }, { permissions: ['orders.view'] }]) {
      grants.mockResolvedValueOnce({ ...auth, ...update });
      await expect(access.check(user)).rejects.toMatchObject({ statusCode: 403 });
    }
    pilots = '11,21';
    await expect(access.check(user)).rejects.toMatchObject({ statusCode: 403 });
    pilots = '1,invalid';
    await expect(access.check(user)).rejects.toMatchObject({ statusCode: 403 });
    expect(db.readSnapshot).toHaveBeenCalled();
    tx.query.mockResolvedValueOnce({ rows: [] });
    await expect(access.check(user)).rejects.toMatchObject({ statusCode: 401 });
  });
});
