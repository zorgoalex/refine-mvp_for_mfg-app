import { describe, expect, it, vi } from 'vitest';
import type { ClaimedRecord } from './duplicate-engine.repository';
import { DUPLICATE_RULES, ONEC_RULES } from './duplicate-rules';
import { IntegrationDuplicatesService } from './integration-duplicates.service';

/** The background of the journal reads less and never back to back (user request 03.12.2026: CPU load on stage). */
const T0 = new Date('2026-12-03T10:00:00Z');
const at = (ms: number) => new Date(T0.getTime() + ms);
const record = (recordKey: string, requestedAt: Date, id: number, entityKind = 'onec_counterparty'): ClaimedRecord => ({
  ref: { system: entityKind === 'client' ? 'erp' : 'onec', entityKind: entityKind as ClaimedRecord['ref']['entityKind'], recordKey },
  requestIds: [id], via: 'onec_publication', authorUserId: null, correlationId: null, lastRequestedAt: requestedAt,
});

function service(records: ClaimedRecord[] = []) {
  let now = at(10 * 60_000);
  let quiet: number | null = 10 * 60_000;
  const engine = {
    setRestFactor: vi.fn(),
    ensureKey: vi.fn(async () => undefined),
    claim: vi.fn(async () => ({ leaseId: 'lease', records })),
    checkRecord: vi.fn(async () => 0),
    fullPass: vi.fn(async () => ({ changed: 0, failed: 0, lastError: null as string | null })),
    acknowledge: vi.fn(async () => undefined),
    release: vi.fn(async () => undefined),
    postpone: vi.fn(async () => undefined),
    dbNow: vi.fn(async () => now),
    publicationQuietMs: vi.fn(async () => quiet),
    installed: vi.fn(async () => true),
    sourceStates: vi.fn(async () => [] as Array<{ caseId: number; state: string; standing: boolean }>),
    purgeCase: vi.fn(async () => false),
    enqueueOnecPass: vi.fn(async () => true),
    dropStaleRequests: vi.fn(async () => 0),
  };
  const config = { get: () => true };
  const events = { onEntitiesPublished: vi.fn(() => () => undefined) };
  const svc = new IntegrationDuplicatesService(config as never, engine as never, events as never);
  return { engine, svc, setNow: (d: Date) => { now = d; }, setQuiet: (ms: number | null) => { quiet = ms; } };
}

describe('integration duplicates: background schedule', () => {
  it('queued records are still checked one by one (the same check as before)', async () => {
    const { engine, svc } = service([record('1', at(0), 1, 'client'), record('2', at(0), 2, 'client')]);
    expect(await svc.drain()).toBe(2);
    expect(engine.checkRecord).toHaveBeenCalledTimes(2);
    expect(engine.fullPass).not.toHaveBeenCalled();
    expect(engine.acknowledge).toHaveBeenCalledTimes(2);
  });

  it('a publication waits for the quiet after the newest publication request of all, the postponed ones too', async () => {
    const { engine, svc, setQuiet } = service([record('*', at(0), 7)]);
    // Its own request is old, but another publication was written 60 s ago (postponed, not in this claim).
    setQuiet(60_000);
    expect(await svc.drain()).toBe(0);
    expect(engine.fullPass).not.toHaveBeenCalled();
    expect(engine.postpone).toHaveBeenCalledWith('lease', [7], 120);
  });

  it('a successful pass covers publications requested before it started (database clock); later ones get their own', async () => {
    const { engine, svc, setNow } = service([record('*', at(0), 8)]);
    setNow(at(10 * 60_000));
    expect(await svc.drain()).toBe(1);
    expect(engine.fullPass).toHaveBeenCalledWith(ONEC_RULES, expect.anything());

    engine.claim.mockResolvedValueOnce({ leaseId: 'lease2', records: [record('*', at(9 * 60_000), 9)] });
    expect(await svc.drain()).toBe(1);
    expect(engine.fullPass).toHaveBeenCalledTimes(1);
    expect(engine.acknowledge).toHaveBeenLastCalledWith('lease2', [9], expect.anything());

    engine.claim.mockResolvedValueOnce({ leaseId: 'lease3', records: [record('*', at(11 * 60_000), 10)] });
    setNow(at(20 * 60_000));
    expect(await svc.drain()).toBe(1);
    expect(engine.fullPass).toHaveBeenCalledTimes(2);
  });

  it('a pass with failures or an error covers nothing: the publication is released and the next one runs a pass again', async () => {
    const { engine, svc } = service([record('*', at(0), 11)]);
    engine.fullPass.mockResolvedValueOnce({ changed: 0, failed: 1, lastError: 'DATABASE_TIMEOUT' });
    expect(await svc.drain()).toBe(0);
    expect(engine.release).toHaveBeenCalledWith('lease', [11], expect.anything(), 'DATABASE_TIMEOUT');
    expect(engine.acknowledge).not.toHaveBeenCalled();

    engine.fullPass.mockRejectedValueOnce(Object.assign(new Error('boom'), { code: 'DATABASE_TIMEOUT' }));
    expect(await svc.drain()).toBe(0);
    expect(engine.release).toHaveBeenCalledTimes(2);

    expect(await svc.drain()).toBe(1);
    expect(engine.fullPass).toHaveBeenCalledTimes(3);
  });

  it('the hourly pass of the 1C rules is skipped only right after a successful one', async () => {
    const { engine, svc, setNow } = service();
    const hourly = () => (svc as unknown as { hourly(): Promise<void> }).hourly();
    const nightly = new Date().getUTCHours() === 2;
    if (nightly) return; // the nightly hour runs the nightly pass instead; covered below
    engine.fullPass.mockResolvedValueOnce({ changed: 0, failed: 1, lastError: 'X' });
    await svc.pass(ONEC_RULES, 'hourly');
    await hourly();
    expect(engine.fullPass).toHaveBeenCalledTimes(2); // the failed pass covered nothing
    setNow(at(30 * 60_000));
    await hourly();
    expect(engine.fullPass).toHaveBeenCalledTimes(2); // fresh successful pass
    setNow(at(10 * 60_000 + 46 * 60_000));
    await hourly();
    expect(engine.fullPass).toHaveBeenCalledTimes(3);
  });

  it('a pass that finds the lane busy waits and runs when the queue round ends', async () => {
    const { engine, svc } = service([record('1', at(0), 1, 'client')]);
    let finish!: () => void;
    engine.checkRecord.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(0); }));
    const round = svc.drain();
    await vi.waitFor(() => expect(engine.checkRecord).toHaveBeenCalled());
    expect(await svc.pass(DUPLICATE_RULES, 'start')).toBe(false);
    expect(engine.fullPass).not.toHaveBeenCalled();
    finish();
    await round;
    await vi.waitFor(() => expect(engine.fullPass).toHaveBeenCalledWith(DUPLICATE_RULES, expect.anything()));
  });

  it('an hourly tick whose database read fails is logged and the next tick works', async () => {
    const { engine, svc } = service();
    if (new Date().getUTCHours() === 2) return;
    await svc.pass(ONEC_RULES, 'start');
    engine.dbNow.mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'DATABASE_UNAVAILABLE' }));
    const hourly = () => (svc as unknown as { hourly(): Promise<void> }).hourly();
    await expect(hourly()).resolves.toBeUndefined();
    await expect(hourly()).resolves.toBeUndefined();
  });

  it('an hourly pass that waited for the lane is dropped when the pass it waited for succeeded, kept when it failed', async () => {
    if (new Date().getUTCHours() === 2) return;
    for (const failed of [0, 1]) {
      const { engine, svc, setNow } = service();
      setNow(at(0));
      await svc.pass(ONEC_RULES, 'start'); // an old successful pass: the hourly one is due
      setNow(at(60 * 60_000));
      let finish!: () => void;
      engine.fullPass.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({ changed: 0, failed, lastError: failed ? 'X' : null }); }));
      const publication = svc.pass(ONEC_RULES, 'start');
      await vi.waitFor(() => expect(engine.fullPass).toHaveBeenCalledTimes(2));
      await (svc as unknown as { hourly(): Promise<void> }).hourly(); // finds the lane busy: waits
      finish();
      await publication;
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(engine.fullPass).toHaveBeenCalledTimes(failed ? 3 : 2);
    }
  });

  it('a new 1C snapshot of standing cases queues one pass of the 1C rules; of resolved or merged ones, nothing', async () => {
    const { engine, svc } = service();
    engine.sourceStates.mockResolvedValueOnce([
      { caseId: 1, state: 'replaced', standing: false }, { caseId: 2, state: 'replaced', standing: false },
    ]);
    await svc.maintenance();
    expect(engine.enqueueOnecPass).not.toHaveBeenCalled();
    expect(engine.purgeCase).not.toHaveBeenCalled();

    engine.sourceStates.mockResolvedValueOnce([
      { caseId: 1, state: 'replaced', standing: true }, { caseId: 2, state: 'replaced', standing: true },
      { caseId: 3, state: 'current', standing: true }, { caseId: 4, state: 'revoked', standing: true },
    ]);
    await svc.maintenance();
    expect(engine.enqueueOnecPass).toHaveBeenCalledTimes(1);
    expect(engine.purgeCase).toHaveBeenCalledTimes(1);
    expect(engine.purgeCase.mock.calls[0][0]).toBe(4);
  });

  it('the service asks the engine to rest after heavy reads', () => {
    const { engine, svc } = service();
    svc.onModuleInit();
    expect(engine.setRestFactor).toHaveBeenCalledWith(1);
    svc.onModuleDestroy();
  });
});
