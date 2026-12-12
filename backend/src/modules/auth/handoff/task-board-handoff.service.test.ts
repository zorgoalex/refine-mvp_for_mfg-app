import { afterEach, describe, expect, it, vi } from 'vitest';
import { auditService } from '../../../common/audit/audit.service';
import type { DatabaseService } from '../../../database/database.service';
import type { CurrentUser } from '../../../permissions/current-user';
import { sha256 } from './handoff-codes';
import { TaskBoardHandoffService, type TaskBoardHandoffSettings } from './task-board-handoff.service';

const SECRET = 's'.repeat(40);
const STATE = 'A'.repeat(43);
const CODE = 'C'.repeat(43);
const SESSION = '11111111-2222-4333-8444-555555555555';

const settings = (overrides: Partial<TaskBoardHandoffSettings> = {}): TaskBoardHandoffSettings => ({
  enabled: true,
  boardUrl: 'https://tasks-dev.mebelkz.app/app/?x=1#frag/',
  secret: SECRET,
  ttlSeconds: 30,
  sessionTtlSeconds: 172800,
  ...overrides,
});

const user = (overrides: Partial<CurrentUser> = {}): CurrentUser => ({
  id: '42', username: 'alice', role: 'manager', roleId: 10, permissions: [], sessionId: SESSION, ...overrides,
});

interface FakeState {
  userRow?: Record<string, unknown> | null;
  sessionAlive?: boolean;
  codeRow?: { handoff_code_id: string; user_id: string } | null;
  consumeRows?: number;
}

function fakeDatabase(state: FakeState) {
  const queries: string[] = [];
  const params: unknown[][] = [];
  const tx = {
    async query(text: string, values: unknown[] = []) {
      const sql = text.replace(/\s+/g, ' ').trim();
      queries.push(sql);
      params.push(values);
      if (sql.includes('FROM users u LEFT JOIN employees e')) {
        return { rows: state.userRow === null ? [] : [state.userRow ?? {
          username: 'alice', role_id: 10, is_active: true, is_service_account: false, employee_id: '7', full_name: 'Алиса Иванова',
        }], rowCount: 1 };
      }
      if (sql.startsWith('SELECT session_id FROM auth_sessions')) return { rows: [{ session_id: SESSION }], rowCount: 1 };
      if (sql.startsWith('SELECT 1 FROM auth_sessions')) return { rows: [], rowCount: state.sessionAlive === false ? 0 : 1 };
      if (sql.startsWith('INSERT INTO auth_handoff_codes')) {
        return { rows: [{ handoff_code_id: '5', expires_at: new Date('2026-12-11T10:00:30Z') }], rowCount: 1 };
      }
      if (sql.startsWith('SELECT handoff_code_id, user_id FROM auth_handoff_codes')) {
        return { rows: state.codeRow === null ? [] : [state.codeRow ?? { handoff_code_id: '5', user_id: '42' }], rowCount: 1 };
      }
      if (sql.startsWith('SELECT 1 FROM auth_handoff_codes')) return { rows: [], rowCount: 1 };
      if (sql.startsWith('UPDATE auth_handoff_codes')) {
        const n = state.consumeRows ?? 1;
        return { rows: n ? [{ consumed_at: new Date('2026-12-11T10:00:10Z') }] : [], rowCount: n };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  const database = {
    query: vi.fn(async (text: string) => { queries.push(text.replace(/\s+/g, ' ').trim()); return { rows: [], rowCount: 0 }; }),
    transaction: vi.fn(async (handler: (client: typeof tx) => Promise<unknown>) => handler(tx)),
  } as unknown as DatabaseService;
  return { database, queries, params };
}

const allowAll = { assertAllowed: vi.fn(async () => undefined) };
const context = { requestId: 'req-1', userAgent: 'test', ipAddress: '10.0.0.1' };
const body = (overrides: Record<string, unknown> = {}) => ({ target: 'task-board', state: STATE, expect: '42', ...overrides });

afterEach(() => vi.restoreAllMocks());

describe('TaskBoardHandoffService — flag', () => {
  it('answers 404 on both routes when off (or without a secret)', async () => {
    for (const s of [settings({ enabled: false }), settings({ secret: undefined })]) {
      const { database } = fakeDatabase({});
      const service = new TaskBoardHandoffService(database, allowAll, s);
      await expect(service.issue({ currentUser: user(), body: body() }, context)).rejects.toMatchObject({ statusCode: 404 });
      await expect(service.exchange(SECRET, { code: CODE, state: STATE }, context)).rejects.toMatchObject({ statusCode: 404 });
    }
  });
});

describe('TaskBoardHandoffService.issue', () => {
  it('issues a code bound to the state; the board address comes from the setting origin, not the request', async () => {
    const record = vi.spyOn(auditService, 'record').mockResolvedValue('audit-1');
    const { database, queries, params } = fakeDatabase({});
    const service = new TaskBoardHandoffService(database, allowAll, settings());
    const result = await service.issue({ currentUser: user(), body: body() }, context);

    const url = new URL(result.url);
    expect(url.origin + url.pathname).toBe('https://tasks-dev.mebelkz.app/auth/erp');
    expect(url.searchParams.get('state')).toBe(STATE);
    const code = url.searchParams.get('code')!;
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.expiresAt).toBe('2026-12-11T10:00:30.000Z');
    // lock order: user → session → insert; hashes only
    const userIdx = queries.findIndex((q) => q.includes('FOR SHARE OF u'));
    const sessionIdx = queries.findIndex((q) => q.startsWith('SELECT 1 FROM auth_sessions'));
    const insertIdx = queries.findIndex((q) => q.startsWith('INSERT INTO auth_handoff_codes'));
    expect(userIdx).toBeGreaterThanOrEqual(0);
    expect(sessionIdx).toBeGreaterThan(userIdx);
    expect(insertIdx).toBeGreaterThan(sessionIdx);
    expect(queries[sessionIdx]).toContain("least(expires_at, created_at + ($3::int * interval '1 second')) > clock_timestamp()");
    expect(queries[sessionIdx]).not.toContain('FOR SHARE');
    const sessionLockIdx = queries.findIndex((q) => q.startsWith('SELECT session_id FROM auth_sessions') && q.endsWith('FOR SHARE'));
    expect(sessionLockIdx).toBeGreaterThan(userIdx);
    expect(sessionIdx).toBeGreaterThan(sessionLockIdx);
    const insertParams = params[insertIdx]!;
    expect(insertParams[0]).toEqual(sha256(code));
    expect(insertParams[1]).toEqual(sha256(STATE));
    expect(JSON.stringify(insertParams)).not.toContain(code);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]![1]).toMatchObject({
      event: 'auth.handoff.issued', entityType: 'auth_handoff', entityId: 5, relatedUserId: 42, actorUserId: 42,
    });
    expect(JSON.stringify(record.mock.calls[0]![1])).not.toContain(code);
    // cleanup after commit, best-effort
    expect(queries.some((q) => q.includes('FOR UPDATE SKIP LOCKED'))).toBe(true);
  });

  it('refuses invalid parameters with 422 and no code work, counted in the limit and audited without the parameters', async () => {
    const record = vi.spyOn(auditService, 'record').mockResolvedValue('audit-1');
    const limits = { assertAllowed: vi.fn(async () => undefined) };
    const { database } = fakeDatabase({});
    const service = new TaskBoardHandoffService(database, limits, settings());
    const bads = [body({ target: 'other' }), body({ state: 'short' }), body({ expect: '0' }), body({ expect: 'x' })];
    for (const bad of bads) {
      await expect(service.issue({ currentUser: user(), body: bad }, context)).rejects.toMatchObject({ statusCode: 422 });
    }
    expect(database.transaction).not.toHaveBeenCalled();
    expect(limits.assertAllowed.mock.calls.filter((call) => (call[0] as { rule: { feature: string } }).rule.feature === 'auth_handoff_issue'))
      .toHaveLength(bads.length);
    expect(record.mock.calls.map((call) => call[1].statusCode)).toEqual(bads.map(() => 'invalid_parameters'));
    expect(JSON.stringify(record.mock.calls)).not.toContain('short');
  });

  it('refuses another signed-in user (expect ≠ token user) with 409 and audits the refusal', async () => {
    const record = vi.spyOn(auditService, 'record').mockResolvedValue('audit-1');
    const { database } = fakeDatabase({});
    const service = new TaskBoardHandoffService(database, allowAll, settings());
    await expect(service.issue({ currentUser: user(), body: body({ expect: '99' }) }, context))
      .rejects.toMatchObject({ statusCode: 409, code: 'HANDOFF_IDENTITY_MISMATCH' });
    expect(database.transaction).not.toHaveBeenCalled();
    expect(allowAll.assertAllowed).toHaveBeenCalledWith(expect.objectContaining({ rule: expect.objectContaining({ feature: 'auth_handoff_issue' }) }));
    expect(record.mock.calls[0]![1]).toMatchObject({
      event: 'auth.handoff.issue_denied', statusField: 'denied', statusCode: 'identity_mismatch', metadata: { reason: 'identity_mismatch' },
    });
  });

  it('refuses a revoked/expired session and a token without a session id (401, no code)', async () => {
    const record = vi.spyOn(auditService, 'record').mockResolvedValue('audit-1');
    const revoked = fakeDatabase({ sessionAlive: false });
    await expect(new TaskBoardHandoffService(revoked.database, allowAll, settings())
      .issue({ currentUser: user(), body: body() }, context)).rejects.toMatchObject({ statusCode: 401, code: 'HANDOFF_SESSION_REVOKED' });
    expect(revoked.queries.some((q) => q.startsWith('INSERT INTO auth_handoff_codes'))).toBe(false);

    const noSession = fakeDatabase({});
    await expect(new TaskBoardHandoffService(noSession.database, allowAll, settings())
      .issue({ currentUser: user({ sessionId: 'not-a-uuid' }), body: body() }, context)).rejects.toMatchObject({ statusCode: 401 });
    expect(noSession.database.transaction).not.toHaveBeenCalled();
    expect(record.mock.calls.map((call) => (call[1].metadata as { reason: string }).reason)).toEqual(['session_revoked', 'session_revoked']);
  });

  it('refuses an inactive user or a service account with 403', async () => {
    const record = vi.spyOn(auditService, 'record').mockResolvedValue('audit-1');
    for (const [row, reason] of [
      [{ username: 'a', role_id: 10, is_active: false, is_service_account: false, employee_id: null, full_name: null }, 'inactive_user'],
      [{ username: 'a', role_id: 10, is_active: true, is_service_account: true, employee_id: null, full_name: null }, 'service_account'],
    ] as const) {
      const { database } = fakeDatabase({ userRow: row });
      await expect(new TaskBoardHandoffService(database, allowAll, settings())
        .issue({ currentUser: user(), body: body() }, context)).rejects.toMatchObject({ statusCode: 403, code: 'USER_INACTIVE' });
      expect(record.mock.calls.at(-1)![1]).toMatchObject({ event: 'auth.handoff.issue_denied', metadata: { reason } });
    }
  });

  it('a flood of mismatching `expect` hits the per-user limit (429, throttled audit), not unlimited 409 rows', async () => {
    const record = vi.spyOn(auditService, 'record').mockResolvedValue('audit-1');
    const { ApiError } = await import('../../../common/errors/api-error');
    let issueCalls = 0;
    let auditAllowed = true;
    const limits = {
      assertAllowed: vi.fn(async (input: { rule: { feature: string } }) => {
        if (input.rule.feature === 'auth_handoff_issue' && ++issueCalls > 1) throw new ApiError(429, 'RATE_LIMIT_EXCEEDED', 'Rate limit exceeded');
        if (input.rule.feature !== 'auth_handoff_issue') {
          if (!auditAllowed) throw new ApiError(429, 'RATE_LIMIT_EXCEEDED', 'Rate limit exceeded');
          auditAllowed = false;
        }
      }),
    };
    const { database } = fakeDatabase({});
    const service = new TaskBoardHandoffService(database, limits, settings());
    await expect(service.issue({ currentUser: user(), body: body({ expect: '99' }) }, context)).rejects.toMatchObject({ statusCode: 409 });
    for (let i = 0; i < 3; i += 1) {
      await expect(service.issue({ currentUser: user(), body: body({ expect: '99' }) }, context)).rejects.toMatchObject({ statusCode: 429 });
    }
    expect(record).toHaveBeenCalledTimes(2);
  });

  it('rate-limited issuance answers 429 and audits at most once a minute', async () => {
    const record = vi.spyOn(auditService, 'record').mockResolvedValue('audit-1');
    const { ApiError } = await import('../../../common/errors/api-error');
    let auditAllowed = true;
    const limits = {
      assertAllowed: vi.fn(async (input: { rule: { feature: string } }) => {
        if (input.rule.feature === 'auth_handoff_issue') throw new ApiError(429, 'RATE_LIMIT_EXCEEDED', 'Rate limit exceeded');
        if (!auditAllowed) throw new ApiError(429, 'RATE_LIMIT_EXCEEDED', 'Rate limit exceeded');
        auditAllowed = false;
      }),
    };
    const { database } = fakeDatabase({});
    const service = new TaskBoardHandoffService(database, limits, settings());
    await expect(service.issue({ currentUser: user(), body: body() }, context)).rejects.toMatchObject({ statusCode: 429 });
    await expect(service.issue({ currentUser: user(), body: body() }, context)).rejects.toMatchObject({ statusCode: 429 });
    expect(record).toHaveBeenCalledTimes(1);
  });
});

describe('TaskBoardHandoffService.exchange', () => {
  it('without or with a wrong secret: 401, an «unknown» actor audit (throttled), no database lookup', async () => {
    const record = vi.spyOn(auditService, 'record').mockResolvedValue('audit-1');
    const { database } = fakeDatabase({});
    const service = new TaskBoardHandoffService(database, allowAll, settings());
    await expect(service.exchange(undefined, { code: CODE, state: STATE }, context)).rejects.toMatchObject({ statusCode: 401, code: 'HANDOFF_UNAUTHORIZED' });
    await expect(service.exchange('wrong-secret', { code: CODE, state: STATE }, context)).rejects.toMatchObject({ statusCode: 401 });
    expect(database.transaction).not.toHaveBeenCalled();
    expect(record.mock.calls[0]![1]).toMatchObject({ event: 'auth.handoff.denied', actorUserId: null, actorUsername: 'unknown', metadata: { reason: 'unauthorized' } });
  });

  it('a rate-limited exchange answers 429, records a throttled denial and touches no code', async () => {
    const record = vi.spyOn(auditService, 'record').mockResolvedValue('audit-1');
    const { ApiError } = await import('../../../common/errors/api-error');
    let auditAllowed = true;
    const limits = {
      assertAllowed: vi.fn(async (input: { rule: { feature: string } }) => {
        if (input.rule.feature === 'auth_handoff_exchange') throw new ApiError(429, 'RATE_LIMIT_EXCEEDED', 'Rate limit exceeded');
        if (!auditAllowed) throw new ApiError(429, 'RATE_LIMIT_EXCEEDED', 'Rate limit exceeded');
        auditAllowed = false;
      }),
    };
    const { database } = fakeDatabase({});
    const service = new TaskBoardHandoffService(database, limits, settings());
    await expect(service.exchange(SECRET, { code: CODE, state: STATE }, context)).rejects.toMatchObject({ statusCode: 429 });
    await expect(service.exchange(SECRET, { code: CODE, state: STATE }, context)).rejects.toMatchObject({ statusCode: 429 });
    expect(database.transaction).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]![1]).toMatchObject({
      event: 'auth.handoff.denied', requestId: 'req-1', statusCode: 'rate_limited', metadata: { reason: 'rate_limited' },
    });
  });

  it('carries the number of throttled unauthorized refusals into the next audit row', async () => {
    const record = vi.spyOn(auditService, 'record').mockResolvedValue('audit-1');
    const { ApiError } = await import('../../../common/errors/api-error');
    let open = true;
    const limits = { assertAllowed: vi.fn(async () => { if (!open) throw new ApiError(429, 'RATE_LIMIT_EXCEEDED', 'x'); }) };
    const { database } = fakeDatabase({});
    const service = new TaskBoardHandoffService(database, limits, settings());
    await expect(service.exchange('wrong', { code: CODE, state: STATE }, context)).rejects.toMatchObject({ statusCode: 401 });
    open = false;
    await expect(service.exchange('wrong', { code: CODE, state: STATE }, context)).rejects.toMatchObject({ statusCode: 401 });
    await expect(service.exchange('wrong', { code: CODE, state: STATE }, context)).rejects.toMatchObject({ statusCode: 401 });
    open = true;
    await expect(service.exchange('wrong', { code: CODE, state: STATE }, context)).rejects.toMatchObject({ statusCode: 401 });
    expect(record.mock.calls.map((call) => (call[1].metadata as { suppressedSinceLast: number }).suppressedSinceLast)).toEqual([0, 2]);
  });

  it('answers who it is, locking user before code and consuming against clock_timestamp()', async () => {
    const record = vi.spyOn(auditService, 'record').mockResolvedValue('audit-1');
    const { database, queries, params } = fakeDatabase({});
    const service = new TaskBoardHandoffService(database, allowAll, settings());
    await expect(service.exchange(SECRET, { code: CODE, state: STATE }, context)).resolves.toEqual({
      user: { id: '42', username: 'alice', employeeId: 7, fullName: 'Алиса Иванова', role: 'manager' },
    });
    const userIdx = queries.findIndex((q) => q.includes('FOR SHARE OF u'));
    const codeLockIdx = queries.findIndex((q) => q.startsWith('SELECT 1 FROM auth_handoff_codes') && q.endsWith('FOR UPDATE'));
    const updateIdx = queries.findIndex((q) => q.startsWith('UPDATE auth_handoff_codes'));
    expect(userIdx).toBeGreaterThan(-1);
    expect(codeLockIdx).toBeGreaterThan(userIdx);
    expect(updateIdx).toBeGreaterThan(codeLockIdx);
    expect(queries[updateIdx]).toContain('expires_at > clock_timestamp()');
    expect(queries[updateIdx]).toContain('state_hash = $4');
    expect(params[updateIdx]![3]).toEqual(sha256(STATE));
    expect(record.mock.calls[0]![1]).toMatchObject({
      event: 'auth.handoff.exchanged', entityType: 'auth_handoff', entityId: 5, relatedUserId: 42, actorUserId: null,
    });
  });

  it('refuses an unknown, used/expired/other-state code or an inactive user with the same 400', async () => {
    const record = vi.spyOn(auditService, 'record').mockResolvedValue('audit-1');
    const cases: Array<[FakeState, string]> = [
      [{ codeRow: null }, 'invalid_code'],
      [{ consumeRows: 0 }, 'invalid_code'],
      [{ userRow: { username: 'a', role_id: 10, is_active: false, is_service_account: false, employee_id: null, full_name: null } }, 'inactive_user'],
    ];
    for (const [state, reason] of cases) {
      const { database } = fakeDatabase(state);
      await expect(new TaskBoardHandoffService(database, allowAll, settings()).exchange(SECRET, { code: CODE, state: STATE }, context))
        .rejects.toMatchObject({ statusCode: 400, code: 'HANDOFF_CODE_INVALID' });
      expect(record.mock.calls.at(-1)![1]).toMatchObject({ event: 'auth.handoff.denied', metadata: { reason } });
    }
    // malformed input: refused before the database
    const { database } = fakeDatabase({});
    await expect(new TaskBoardHandoffService(database, allowAll, settings()).exchange(SECRET, { code: 'x', state: STATE }, context))
      .rejects.toMatchObject({ statusCode: 400 });
    expect(database.transaction).not.toHaveBeenCalled();
  });
});
