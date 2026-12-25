import { describe, expect, it, vi } from 'vitest';
import { ClientCounterpartyAutocreateService } from './client-counterparty-creation.service';

function service(options: { mode?: string; permissions?: string[]; lock?: boolean; complete?: boolean; allowance?: number; refs?: string[]; autolink?: { mode: string; finishedAt: string | null } } = {}) {
  const env: Record<string, unknown> = {
    BACKEND_CLIENT_COUNTERPARTY_AUTOCREATE: options.mode ?? 'on', BACKEND_CLIENT_COUNTERPARTY_AUTOCREATE_MAX_TOTAL: 5,
    BACKEND_CLIENT_COUNTERPARTY_AUTOLINK_ACTOR_USER_ID: 50, BACKEND_ONEC_ORDER_NUMBER_SERIES: 'Ф25',
  };
  const database = { transaction: vi.fn(async (handler: (tx: unknown) => Promise<unknown>) => handler({ query: async () => ({ rows: [{ ok: options.lock ?? true }] }) })) };
  const repository = {
    available: vi.fn(async () => true), autoAllowance: vi.fn(async () => options.allowance ?? 5),
    list: vi.fn(async () => ({ available: true, complete: options.complete ?? true, candidates: [...(options.refs ?? ['a', 'b']).map((refKey1c) => ({ refKey1c, autoEligible: true })), { refKey1c: 'no', autoEligible: false }] })),
    autoCreate: vi.fn(async (ref: string) => ({ refKey1c: ref, status: 'created', clientId: ref.charCodeAt(0), clientName: ref })),
  };
  const permissions = { loadUserAuthorization: vi.fn(async () => ({
    userId: '50', username: 'client_autolink_service', isActive: true, isServiceAccount: true, roleIsActive: true, roleCode: 'client_autolink_service',
    permissions: options.permissions ?? ['clients.view', 'clients.create', 'clients.update', 'clients.onec_data.view'],
  })) };
  const contacts = { syncClientsSoon: vi.fn() };
  const autolink = { mode: () => options.autolink?.mode ?? 'off', lastReport: () => ({ finishedAt: options.autolink?.finishedAt ?? null }) };
  const svc = new ClientCounterpartyAutocreateService({ get: (key: string) => env[key] } as never, database as never, repository as never, permissions as never, autolink as never, contacts as never);
  return { svc, repository, contacts, permissions };
}
const run = async (svc: ClientCounterpartyAutocreateService) => {
  vi.useFakeTimers();
  try {
    const pass = svc.pass();
    await vi.runAllTimersAsync();
    return await pass;
  } finally { vi.useRealTimers(); }
};

describe('clients from 1C counterparties: background', () => {
  it('off reads nothing', async () => {
    const { svc, repository } = service({ mode: 'off' });
    await run(svc);
    expect(repository.available).not.toHaveBeenCalled();
  });

  it('dry_run counts and writes nothing', async () => {
    const { svc, repository } = service({ mode: 'dry_run' });
    expect(await run(svc)).toMatchObject({ mode: 'dry_run', eligible: 2, created: 0, skipped: null });
    expect(repository.autoCreate).not.toHaveBeenCalled();
  });

  it('on creates only the eligible and syncs their 1C contacts', async () => {
    const { svc, repository, contacts } = service();
    expect(await run(svc)).toMatchObject({ eligible: 2, created: 2, failed: 0 });
    expect(repository.autoCreate.mock.calls.map(([ref]) => ref)).toEqual(['a', 'b']);
    expect(contacts.syncClientsSoon).toHaveBeenCalledTimes(2);
  });

  it('stops: no right, another runner, incomplete data, no allowance', async () => {
    for (const [options, skipped] of [
      [{ permissions: ['clients.view', 'clients.update', 'clients.onec_data.view'] }, 'actor_without_rights'], [{ lock: false }, 'another_runner'],
      [{ complete: false }, 'onec_incomplete'], [{ allowance: 0 }, 'limit'],
    ] as const) {
      const { svc, repository } = service(options as never);
      expect(await run(svc)).toMatchObject({ skipped, created: 0 });
      expect(repository.autoCreate).not.toHaveBeenCalled();
    }
  });

  it('a refusal of the command ends the pass, busy only postpones, an unexpected failure ends it', async () => {
    for (const [status, expected, calls] of [
      ['limit', { skipped: 'limit' }, 1], ['forbidden', { skipped: 'actor_without_rights' }, 1], ['onec_incomplete', { skipped: 'onec_incomplete' }, 1], ['busy', { postponed: 2, skipped: null }, 2],
    ] as const) {
      const { svc, repository } = service();
      repository.autoCreate.mockResolvedValue({ refKey1c: 'a', status, clientId: null, clientName: null } as never);
      expect(await run(svc)).toMatchObject(expected);
      expect(repository.autoCreate).toHaveBeenCalledTimes(calls);
    }
    const { svc, repository } = service();
    repository.autoCreate.mockRejectedValue(new Error('boom'));
    expect(await run(svc)).toMatchObject({ failed: 1, created: 0 });
    expect(repository.autoCreate).toHaveBeenCalledTimes(1);
  });

  it('tick: waits after the start, stays out of the 1C windows, lets the automatic links go first', async () => {
    vi.useFakeTimers({ now: new Date('2027-01-10T08:00:00Z'), toFake: ['Date'] });
    try {
    const at = (iso: string) => new Date(iso);
    const later = '2027-01-10T10:30:00Z';
    const waiting = service({ autolink: { mode: 'on', finishedAt: null }, refs: [] });
    await waiting.svc.tick(at(later));
    expect(waiting.repository.available).not.toHaveBeenCalled();
    const ready = service({ autolink: { mode: 'on', finishedAt: '2027-01-10T09:00:00Z' }, refs: [] });
    await ready.svc.tick(new Date());
    await ready.svc.tick(at('2027-01-10T10:03:00Z'));
    expect(ready.repository.available).not.toHaveBeenCalled();
    await ready.svc.tick(at(later));
    expect(ready.repository.available).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it('a pass that broke says so in its report', async () => {
    const { svc, repository } = service();
    repository.list.mockRejectedValue(new Error('Database connect timed out'));
    await expect(svc.pass()).rejects.toThrow('Database connect');
    expect(svc.lastReport()).toMatchObject({ failed: 1, created: 0 });
    expect(svc.lastReport().finishedAt).not.toBeNull();
    const unread = service();
    unread.permissions.loadUserAuthorization.mockRejectedValue(new Error('Database connect timed out'));
    await expect(unread.svc.pass()).rejects.toThrow('Database connect');
    expect(unread.svc.lastReport()).toMatchObject({ failed: 1, skipped: null }); // not «the account has no rights»
  });
});
