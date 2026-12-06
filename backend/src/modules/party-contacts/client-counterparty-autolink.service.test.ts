import { describe, expect, it, vi } from 'vitest';
import { ClientCounterpartyAutolinkService, inQuietWindow } from './client-counterparty-autolink.service';

/** The background of the automatic client ↔ 1C counterparty links (plan spec_erp/plans/client-onec-autolink/…). */
const pair = (clientId: number) => ({ clientId, refKey1c: `ref-${clientId}`, reasons: ['name', 'phone'], orderIds: [], onecDocumentIds: [] });

function service(options: { mode?: string; actorId?: number | null; permissions?: string[]; active?: boolean; serviceAccount?: boolean; candidates?: number; lock?: boolean } = {}) {
  const env: Record<string, unknown> = {
    BACKEND_CLIENT_COUNTERPARTY_AUTOLINK: options.mode ?? 'on',
    BACKEND_CLIENT_COUNTERPARTY_AUTOLINK_ACTOR_USER_ID: options.actorId === undefined ? 50 : options.actorId,
    BACKEND_ONEC_ORDER_NUMBER_SERIES: 'Ф25',
  };
  const config = { get: (key: string) => env[key] };
  const lockTx = { query: vi.fn(async () => ({ rows: [{ ok: options.lock ?? true }] })) };
  const database = { transaction: vi.fn(async (handler: (tx: unknown) => Promise<unknown>) => handler(lockTx)) };
  const repository = {
    available: vi.fn(async () => true),
    candidates: vi.fn(async () => Array.from({ length: options.candidates ?? 3 }, (_, i) => pair(i + 1))),
    autoLink: vi.fn(async () => 'linked' as const),
  };
  const permissions = {
    loadUserAuthorization: vi.fn(async () => ({
      userId: '50', username: 'client_autolink_service', isActive: options.active ?? true, isServiceAccount: options.serviceAccount ?? true,
      role: null, roleId: 33, roleCode: 'client_autolink_service', roleIsActive: true,
      permissions: options.permissions ?? ['clients.update', 'clients.onec_data.view'], scopes: {}, scopeSets: {}, version: 1,
    })),
  };
  const contacts = { syncClientsSoon: vi.fn() };
  const svc = new ClientCounterpartyAutolinkService(config as never, database as never, repository as never, permissions as never, contacts as never);
  return { svc, repository, contacts, permissions };
}

describe('client counterparty autolink: background', () => {
  it('off does nothing at all', async () => {
    const { svc, repository } = service({ mode: 'off' });
    await svc.pass();
    expect(repository.candidates).not.toHaveBeenCalled();
  });

  it('a service account without the rights, inactive, missing or a person\'s account reads and writes nothing', async () => {
    for (const options of [{ permissions: ['clients.update'] }, { active: false }, { actorId: null }, { serviceAccount: false }]) {
      const { svc, repository } = service(options);
      const report = await svc.pass();
      expect(report.skipped).toBe('actor_without_rights');
      expect(repository.candidates).not.toHaveBeenCalled();
      expect(repository.autoLink).not.toHaveBeenCalled();
    }
  });

  it('dry_run reports the pairs and writes nothing', async () => {
    const { svc, repository } = service({ mode: 'dry_run' });
    const report = await svc.pass();
    expect(report.pairs.map((p) => p.clientId)).toEqual([1, 2, 3]);
    expect(repository.autoLink).not.toHaveBeenCalled();
    expect(JSON.stringify(report)).not.toMatch(/phone":\s*"\d/);
  });

  it('on links every pair, syncs the contacts of the linked clients, and counts stale pairs', async () => {
    const { svc, repository, contacts } = service({ candidates: 3 });
    repository.autoLink.mockResolvedValueOnce('linked').mockResolvedValueOnce('stale').mockResolvedValueOnce('linked');
    const report = await svc.pass();
    expect(report).toMatchObject({ linked: 2, stale: 1, failed: 0, candidates: 3 });
    expect(contacts.syncClientsSoon).toHaveBeenCalledWith([1, 3], expect.anything(), expect.stringMatching(/^client-autolink:/));
  });

  it('rights lost inside a command stop the pass', async () => {
    const { svc, repository } = service({ candidates: 3 });
    repository.autoLink.mockResolvedValueOnce('linked').mockResolvedValueOnce('forbidden' as never);
    const report = await svc.pass();
    expect(repository.autoLink).toHaveBeenCalledTimes(2);
    expect(repository.autoLink.mock.calls[0][2]).toBe(50);
    expect(report).toMatchObject({ linked: 1, skipped: 'actor_without_rights' });
  });

  it('another runner holds the pass: nothing is read', async () => {
    const { svc, repository } = service({ lock: false });
    const report = await svc.pass();
    expect(report.skipped).toBe('another_runner');
    expect(repository.candidates).not.toHaveBeenCalled();
  });

  it('the 1C windows are skipped', () => {
    expect(inQuietWindow(new Date('2026-12-06T10:03:00Z'))).toBe(true);
    expect(inQuietWindow(new Date('2026-12-06T10:52:00Z'))).toBe(true);
    expect(inQuietWindow(new Date('2026-12-06T21:00:00Z'))).toBe(true);
    expect(inQuietWindow(new Date('2026-12-06T23:50:00Z'))).toBe(true);
    expect(inQuietWindow(new Date('2026-12-06T10:30:00Z'))).toBe(false);
  });
});
