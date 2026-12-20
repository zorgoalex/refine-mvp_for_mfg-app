import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateEnv } from '../../config/env.validation';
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

function fixture(executor?: DbReaderExecutor) {
  const grant = vi.fn(async () => user);
  const register = vi.fn();
  const run = vi.fn(async (id: string, _args: unknown[], options: DbReaderRunOptions) => {
    const ev = { ...options, operationId: id };
    await options.audit.onAdmit(ev);
    const data = result(id.endsWith('details') ? parts : [summary]);
    await options.audit.onFinish(ev, { outcome: 'ok', durationMs: 1, truncated: false, rowCount: data.rows.length, errorSqlState: null });
    return data;
  });
  const reader = new CorelReader(executor ?? { register, run, startupReady: true } as never);
  const audit = vi.fn(async (_db: unknown, _event: Record<string, unknown>) => '1');
  const access = { check: grant, pilotConfigured: true };
  const service = new CorelService({ get: () => true } as never, reader,
    access as never, new CorelSessions(), { assertAllowed: vi.fn() } as never,
    { record: audit } as never, {} as never);
  service.onModuleInit();
  const res = Object.assign(new EventEmitter(), { set: vi.fn() });
  const call = (action: Parameters<CorelService['handle']>[0], auth?: string, body?: unknown) =>
    service.handle(action, { socket: {}, headers: { authorization: auth }, user, body, query: {}, params: { key: '98' },
      accessTokenExpiresAt: new Date(Date.now() + 60000) } as never, res as never);
  async function connect() {
    const pair = await call('pair') as { code: string; secret: string };
    await call('approve', 'Bearer test', { code: pair.code, expect: user.id });
    const answer = await call('exchange', 'CorelPair ' + pair.secret) as { token: string };
    return 'Corel ' + answer.token;
  }
  return { register, run, audit, grant, call, connect, res, access };
}

describe('Corel + DbReaderExecutor', () => {
  afterEach(() => vi.useRealTimers());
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
    const db = { transaction: vi.fn(fn => fn(tx)) };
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
    expect(tx.query).toHaveBeenNthCalledWith(1, 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    tx.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] });
    await expect(access.check(user)).rejects.toMatchObject({ statusCode: 401 });
  });
});
