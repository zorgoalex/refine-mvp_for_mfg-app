import { beforeEach, describe, expect, it, vi } from 'vitest';

const audit = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
const perms = vi.hoisted(() => ({ fresh: ['db_reader.manage'] as string[] | null, locks: [] as string[], session: true }));

vi.mock('../../common/audit/audit.service', () => ({
  auditService: { record: async (_tx: unknown, event: Record<string, unknown>) => { audit.calls.push(event); return 'a1'; } },
}));
vi.mock('../../permissions/user-authorization-snapshot', () => ({
  loadEvaluationUserWith: async () => (perms.fresh === null ? null : { id: '7', permissions: perms.fresh }),
}));
vi.mock('../../permissions/authorization-command-guard', () => ({
  lockAuthorizationState: async (_tx: unknown, mode: string) => { perms.locks.push(mode); return 1; },
}));

import { DbReaderAdminService, newAgentKey, parseIssueBody } from './db-reader-admin';
import { sha256 } from './db-reader-agents';

const user = { id: '7', username: 'boss', role: 'superadmin', roleId: 2, permissions: ['db_reader.manage'], sessionId: '99999999-8888-4777-8666-555555555555' } as never;
const AGENT = '11111111-2222-4333-8444-555555555555';

function fakeDb() {
  const idem = new Map<string, { hash: string; response: unknown; actor: number | null }>();
  const agents = new Map<string, { name: string; revoked_at: string | null; key: Buffer; epoch: string }>();
  const statements: Array<{ text: string; params: unknown[] }> = [];
  const tx = {
    query: async (text: string, params: unknown[] = []) => {
      statements.push({ text, params });
      if (text.startsWith('SELECT session_id FROM auth_sessions')) return { rows: [{}], rowCount: 1 };
      if (text.includes('FROM auth_sessions')) return { rows: perms.session ? [{}] : [], rowCount: perms.session ? 1 : 0 };
      if (text.startsWith('INSERT INTO command_idempotency_keys')) {
        if (idem.has(params[0] as string)) return { rows: [], rowCount: 0 };
        idem.set(params[0] as string, { hash: params[5] as string, response: null, actor: params[2] as number | null });
        return { rows: [{}], rowCount: 1 };
      }
      if (text.startsWith('SELECT request_hash')) {
        const row = idem.get(params[0] as string)!;
        return { rows: [{ request_hash: row.hash, response_json: row.response, status: row.response ? 'completed' : 'processing', actor_user_id: row.actor }], rowCount: 1 };
      }
      if (text.startsWith('UPDATE command_idempotency_keys')) {
        idem.get(params[0] as string)!.response = JSON.parse(params[1] as string);
        return { rows: [], rowCount: 1 };
      }
      if (text.startsWith('INSERT INTO db_reader.agents')) {
        agents.set(params[0] as string, { name: params[1] as string, revoked_at: null, key: params[2] as Buffer, epoch: params[3] as string });
        return { rows: [], rowCount: 1 };
      }
      if (text.startsWith('SELECT revoked_at, name')) {
        const row = agents.get((params[0] as string).toLowerCase());
        return { rows: row ? [{ revoked_at: row.revoked_at, name: row.name, agent_id: (params[0] as string).toLowerCase() }] : [], rowCount: row ? 1 : 0 };
      }
      if (text.startsWith('UPDATE db_reader.agents')) {
        agents.get((params[0] as string).toLowerCase())!.revoked_at = '2026-12-17T10:00:00Z';
        return { rows: [], rowCount: 1 };
      }
      if (text.includes('FROM db_reader.agents a') && text.includes('ORDER BY')) {
        const rows = [...agents.entries()].map(([id, row]) => ({ agentId: id, name: row.name, note: null, createdAt: '2026-12-17T09:00:00Z',
          createdBy: 'boss', lastUsedAt: null, revokedAt: row.revoked_at, revokedBy: null, revokedReason: null, epoch: row.epoch }));
        return { rows, rowCount: rows.length };
      }
      if (text.includes('FROM db_reader.agents a')) {
        const id = (params[0] as string).toLowerCase(); // uuid: the database answers the canonical form
        const row = agents.get(id)!;
        return { rows: [{ agentId: id, name: row.name, note: null, createdAt: '2026-12-17T09:00:00Z', createdBy: 'boss',
          lastUsedAt: null, revokedAt: row.revoked_at, revokedBy: row.revoked_at ? 'boss' : null,
          revokedReason: row.revoked_at ? 'manual' : null, epoch: row.epoch }], rowCount: 1 };
      }
      throw new Error(`unexpected: ${text}`);
    },
  };
  return { db: { transaction: async <T>(work: (t: typeof tx) => Promise<T>) => work(tx), query: tx.query }, agents, statements, idem };
}

function service(epoch = 'e1') {
  const fake = fakeDb();
  const canceled: string[] = [];
  const admin = new DbReaderAdminService(fake.db as never, { keyEpoch: epoch, enabled: true } as never,
    { cancelAgent: (id: string) => canceled.push(id) } as never, { get: () => 172800 } as never);
  return { admin, canceled, ...fake };
}

beforeEach(() => { audit.calls.length = 0; perms.fresh = ['db_reader.manage']; perms.locks.length = 0; perms.session = true; });

describe('DB reader agents administration', () => {
  it('issue: the key is shown once, only its SHA-256 is stored, the audit never sees the key; a repeat answers without it', async () => {
    const { admin, agents, idem, statements } = service();
    const first = await admin.issue(user, 'r1', 'key-00000001', { name: ' Аналитик ', note: '' });
    // what is persisted for a repeat carries neither the key nor its hash
    const persisted = JSON.stringify([...idem.values()].map((row) => row.response));
    expect(persisted).toContain('"key":null');
    expect(persisted).not.toContain(first.key!);
    expect(persisted).not.toContain(sha256(first.key!).toString('hex'));
    expect(JSON.stringify(statements.filter((st) => !st.text.startsWith('INSERT INTO db_reader.agents')))).not.toContain(first.key!);
    expect(first.key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.agent).toMatchObject({ name: 'Аналитик', active: true, revokedAt: null });
    const stored = [...agents.values()][0];
    expect(stored.key.equals(sha256(first.key!))).toBe(true);
    expect(perms.locks).toEqual(['share']);
    expect(audit.calls).toHaveLength(1);
    expect(audit.calls[0]).toMatchObject({ event: 'db_reader.agent.created', entityType: 'db_reader_agent', source: 'db_reader_screen' });
    expect(JSON.stringify(audit.calls)).not.toContain(first.key!);

    const again = await admin.issue(user, 'r2', 'key-00000001', { name: 'Аналитик', note: null });
    expect(again.key).toBeNull();
    expect(again.agent.agentId).toBe(first.agent.agentId);
    expect(agents.size).toBe(1);
    expect(audit.calls).toHaveLength(1);
  });

  it('issue: the same Idempotency-Key with another body is refused 409', async () => {
    const { admin } = service();
    await admin.issue(user, 'r1', 'key-00000002', { name: 'A' });
    await expect(admin.issue(user, 'r2', 'key-00000002', { name: 'B' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
  });

  it('issue: the permission is checked again on fresh data inside the transaction', async () => {
    const { admin, agents } = service();
    perms.fresh = ['users.view'];
    await expect(admin.issue(user, 'r1', 'key-00000003', { name: 'A' })).rejects.toMatchObject({ statusCode: 403, code: 'PERMISSION_DENIED' });
    expect(agents.size).toBe(0);
    expect(audit.calls).toHaveLength(0);
  });

  it('issue: a repeat after the right was taken away is 403, not the stored answer', async () => {
    const { admin } = service();
    await admin.issue(user, 'r1', 'key-00000007', { name: 'A' });
    perms.fresh = ['users.view'];
    await expect(admin.issue(user, 'r2', 'key-00000007', { name: 'A' })).rejects.toMatchObject({ statusCode: 403 });
  });

  it('issue and revoke: a session ended while the command waited (logout) is 401 and nothing is written', async () => {
    const { admin, agents } = service();
    perms.session = false;
    await expect(admin.issue(user, 'r1', 'key-00000008', { name: 'A' })).rejects.toMatchObject({ statusCode: 401, code: 'AUTH_SESSION_REVOKED' });
    expect(agents.size).toBe(0);
    await expect(admin.revoke(user, 'r1', AGENT)).rejects.toMatchObject({ statusCode: 401 });
    expect(audit.calls).toHaveLength(0);
  });

  it('revoke by an upper-case id cancels the running requests by the canonical id', async () => {
    const { admin, canceled } = service();
    const { agent } = await admin.issue(user, 'r1', 'key-00000009', { name: 'A' });
    audit.calls.length = 0;
    await admin.revoke(user, 'r2', agent.agentId.toUpperCase());
    expect(canceled).toEqual([agent.agentId]);
    // the audit row carries the canonical id: the agent's history stays in one place
    expect(audit.calls[0]).toMatchObject({ entityId: agent.agentId });
  });

  it('issue: without a key epoch on the server no key is issued', async () => {
    const { admin } = service('');
    await expect(admin.issue(user, 'r1', 'key-00000004', { name: 'A' })).rejects.toMatchObject({ code: 'DB_READER_NOT_CONFIGURED' });
  });

  it('revoke: audited once, running requests of the agent are canceled; a repeat changes nothing', async () => {
    const { admin, canceled } = service();
    const { agent } = await admin.issue(user, 'r1', 'key-00000005', { name: 'A' });
    audit.calls.length = 0;
    const revoked = await admin.revoke(user, 'r2', agent.agentId);
    expect(revoked).toMatchObject({ active: false, revokedReason: 'manual' });
    expect(audit.calls).toEqual([expect.objectContaining({ event: 'db_reader.agent.revoked', entityId: agent.agentId })]);
    expect(canceled).toEqual([agent.agentId]);
    await admin.revoke(user, 'r3', agent.agentId);
    expect(audit.calls).toHaveLength(1);
    // a repeat does not write again but cancels again (the first answer may have been lost after the commit)
    expect(canceled).toEqual([agent.agentId, agent.agentId]);
  });

  it('revoke: an unknown or malformed agent is 404; without the permission now — 403 and nothing changes', async () => {
    const { admin, canceled } = service();
    await expect(admin.revoke(user, 'r1', 'not-a-uuid')).rejects.toMatchObject({ statusCode: 404 });
    await expect(admin.revoke(user, 'r1', AGENT)).rejects.toMatchObject({ statusCode: 404 });
    perms.fresh = null;
    await expect(admin.revoke(user, 'r1', AGENT)).rejects.toMatchObject({ statusCode: 403 });
    expect(canceled).toHaveLength(0);
  });

  it('list: an unrevoked key of an older epoch is shown as not active, one of the current epoch as active', async () => {
    const { admin, agents } = service();
    const old = await admin.issue(user, 'r1', 'key-00000006', { name: 'Old' });
    const cur = await admin.issue(user, 'r2', 'key-00000010', { name: 'Current' });
    agents.get(old.agent.agentId)!.epoch = 'old';
    perms.locks.length = 0;
    const { agents: listed } = await admin.list(user);
    expect(perms.locks).toEqual(['share']);
    expect(listed.find((a) => a.agentId === old.agent.agentId)).toMatchObject({ revokedAt: null, active: false });
    expect(listed.find((a) => a.agentId === cur.agent.agentId)).toMatchObject({ revokedAt: null, active: true });
  });

  it('list: a logged-out session (token still valid) sees nothing — 401', async () => {
    const { admin } = service();
    perms.session = false;
    await expect(admin.list(user)).rejects.toMatchObject({ statusCode: 401 });
  });

  it('revoke whose transaction throws (e.g. a lost COMMIT acknowledgement) still cancels the running reads', async () => {
    const fake = fakeDb();
    const canceled: string[] = [];
    const admin = new DbReaderAdminService(fake.db as never, { keyEpoch: 'e1', enabled: true } as never,
      { cancelAgent: (id: string) => canceled.push(id) } as never, { get: () => 172800 } as never);
    const { agent } = await admin.issue(user, 'r1', 'key-00000011', { name: 'A' });
    const original = fake.db.transaction;
    fake.db.transaction = (async (work: never) => { await original(work); throw new Error('connection lost at COMMIT'); }) as never;
    await expect(admin.revoke(user, 'r2', agent.agentId)).rejects.toThrow(/COMMIT/);
    expect(canceled).toEqual([agent.agentId]);
  });

  it('input: name 1..120 characters, note up to 500; keys are 43 url-safe characters', () => {
    expect(() => parseIssueBody({ name: '   ' })).toThrow();
    expect(() => parseIssueBody({ name: 'x'.repeat(121) })).toThrow();
    expect(() => parseIssueBody({ name: 'x', note: 'y'.repeat(501) })).toThrow();
    expect(() => parseIssueBody({ name: 'x', note: 12345 })).toThrow();
    expect(() => parseIssueBody({ name: 'x', note: ['tag'] })).toThrow();
    expect(parseIssueBody({ name: 'x', note: '  ' })).toEqual({ name: 'x', note: null });
    expect(newAgentKey()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});
