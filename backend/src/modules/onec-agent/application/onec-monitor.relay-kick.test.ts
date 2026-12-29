import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OnecMonitorService } from './onec-monitor.service';
import { OnecOutboxRelayKick } from './onec-outbox-relay-kick';

/** The outbox is relayed right after a command result, not only at the monitor's tick. */
function build(options: { owner?: string; lock?: boolean } = {}) {
  const claims: Array<() => void> = [];
  let hold = false;
  let lockFree = options.lock !== false;
  const repository = {
    nextOutboxRetryInMs: vi.fn(async (): Promise<number | null> => null),
    transaction: vi.fn(async () => { throw new Error('lock wait'); }),
    markOutboxRetry: vi.fn(async () => undefined),
    releaseOutboxEvent: vi.fn(async () => undefined),
    claimOutboxEvents: vi.fn(() => (hold ? new Promise<never[]>((resolve) => { claims.push(() => resolve([])); }) : Promise.resolve([]))),
  };
  const database = {
    withAdvisoryLock: vi.fn(async (_key: string, handler: () => Promise<unknown>) => (lockFree ? handler() : null)),
  };
  const runtime = { get: () => ({ enabled: true, monitorOwner: options.owner ?? 'in_process', monitorIntervalMs: 3_600_000 }) };
  const kick = new OnecOutboxRelayKick();
  const service = new OnecMonitorService(
    runtime as never, repository as never, database as never, {} as never, {} as never, {} as never, {} as never, {} as never,
    undefined, undefined, undefined, kick,
  );
  return { service, kick, repository, database, setLock: (free: boolean) => { lockFree = free; }, holdClaims: (value: boolean) => { hold = value; }, releaseClaim: () => claims.shift()?.() };
}

describe('monitor: the outbox relay asked for by a command result', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('one pass under the monitor lock for requests that come together', async () => {
    const { service, kick, repository, database } = build();
    service.onModuleInit();
    kick.request(); kick.request(); kick.request();
    expect(repository.claimOutboxEvents).not.toHaveBeenCalled(); // the caller is never made to wait
    await vi.advanceTimersByTimeAsync(60);
    expect(database.withAdvisoryLock).toHaveBeenCalledTimes(1);
    expect(database.withAdvisoryLock.mock.calls[0][0]).toBe('onec-agent-monitor');
    expect(repository.claimOutboxEvents).toHaveBeenCalledTimes(1);
    service.onModuleDestroy();
  });

  it('a request during a running pass gets one more pass after it (its event may have missed the claim)', async () => {
    const { service, kick, repository, holdClaims, releaseClaim } = build();
    service.onModuleInit();
    holdClaims(true);
    kick.request();
    await vi.advanceTimersByTimeAsync(60);
    expect(repository.claimOutboxEvents).toHaveBeenCalledTimes(1);
    kick.request(); kick.request();
    await vi.advanceTimersByTimeAsync(60);
    expect(repository.claimOutboxEvents).toHaveBeenCalledTimes(1); // still one relay at a time
    holdClaims(false);
    releaseClaim();
    await vi.advanceTimersByTimeAsync(60);
    expect(repository.claimOutboxEvents).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(600);
    expect(repository.claimOutboxEvents).toHaveBeenCalledTimes(2);
    service.onModuleDestroy();
  });

  it('another process holds the monitor lock: nothing is claimed here; the relay asks again a bounded number of times', async () => {
    const { service, kick, repository, database, setLock } = build({ lock: false });
    service.onModuleInit();
    kick.request();
    await vi.advanceTimersByTimeAsync(60);
    expect(database.withAdvisoryLock).toHaveBeenCalledTimes(1);
    expect(repository.claimOutboxEvents).not.toHaveBeenCalled();
    // the other process may have claimed before our event was committed: when it lets go, the event is relayed here
    await vi.advanceTimersByTimeAsync(2000);
    expect(database.withAdvisoryLock).toHaveBeenCalledTimes(2);
    setLock(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(repository.claimOutboxEvents).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20000);
    expect(database.withAdvisoryLock).toHaveBeenCalledTimes(3);

    // never free: five more tries, then the tick of the owner is the only way (as before the change)
    setLock(false);
    kick.request();
    await vi.advanceTimersByTimeAsync(60000);
    expect(database.withAdvisoryLock).toHaveBeenCalledTimes(3 + 6);
    service.onModuleDestroy();
  });

  it('an event put off for a retry gets a pass when it becomes eligible — whatever else is asked meanwhile', async () => {
    const { service, kick, repository, database } = build();
    repository.nextOutboxRetryInMs.mockResolvedValueOnce(2000); // the hook's transaction failed: eligible in 2 s by the database
    service.onModuleInit();
    kick.request();
    await vi.advanceTimersByTimeAsync(60);
    // another result comes right away: its own pass does not cancel the owed one (the database still names the same deadline)
    repository.nextOutboxRetryInMs.mockResolvedValueOnce(1900);
    kick.request();
    await vi.advanceTimersByTimeAsync(60);
    expect(database.withAdvisoryLock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1800);
    expect(database.withAdvisoryLock).toHaveBeenCalledTimes(2); // not before the event is eligible
    // it fails again and is put off by 4 s: the next pass waits for that, not for a fixed step
    repository.nextOutboxRetryInMs.mockResolvedValueOnce(4000);
    await vi.advanceTimersByTimeAsync(400);
    expect(database.withAdvisoryLock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(4000);
    expect(database.withAdvisoryLock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(300);
    expect(database.withAdvisoryLock).toHaveBeenCalledTimes(4); // applied now: nothing more is owed
    await vi.advanceTimersByTimeAsync(60000);
    expect(database.withAdvisoryLock).toHaveBeenCalledTimes(4);
    service.onModuleDestroy();
  });

  it('two events with different retry times: a pass for each deadline, the later one is not forgotten', async () => {
    const { service, kick, repository, database } = build();
    repository.nextOutboxRetryInMs.mockResolvedValueOnce(2000); // B in 2 s, A in 4 s: the earliest
    service.onModuleInit();
    kick.request();
    await vi.advanceTimersByTimeAsync(60);
    repository.nextOutboxRetryInMs.mockResolvedValueOnce(1750); // B applied by that pass; A is still 1.75 s away
    await vi.advanceTimersByTimeAsync(2250);
    expect(database.withAdvisoryLock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(database.withAdvisoryLock).toHaveBeenCalledTimes(3);
    service.onModuleDestroy();
  });

  it('an event that fails in an early pass is let go untouched: the tick sees it as if the early pass never tried', async () => {
    const { service, kick, repository, database } = build();
    const event = [{ eventId: '1', eventType: 'onec.command.completed', payload: { data: {} }, attempts: 0 }] as never;
    repository.claimOutboxEvents.mockResolvedValueOnce(event).mockResolvedValueOnce(event);
    repository.nextOutboxRetryInMs.mockResolvedValue(0); // as the database answers: the event let go is due at once
    service.onModuleInit();
    kick.request();
    await vi.advanceTimersByTimeAsync(60);
    expect(repository.releaseOutboxEvent).toHaveBeenCalledTimes(1);
    expect(repository.markOutboxRetry).not.toHaveBeenCalled(); // no attempt counted, no retry time pushed
    // it is tried again after a pause (not hammered), within the budget of the request
    await vi.advanceTimersByTimeAsync(1900);
    expect(database.withAdvisoryLock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(database.withAdvisoryLock).toHaveBeenCalledTimes(2);
    expect(repository.releaseOutboxEvent).toHaveBeenCalledTimes(2);
    // the regular relay of the tick keeps the durable accounting
    repository.claimOutboxEvents.mockResolvedValueOnce(event);
    await service.relayOutbox();
    expect(repository.markOutboxRetry).toHaveBeenCalledTimes(1);
    service.onModuleDestroy();
  });

  it('an event that became due while the pass worked gets the next pass at once', async () => {
    const { service, kick, repository, database } = build();
    repository.nextOutboxRetryInMs.mockResolvedValueOnce(0);
    service.onModuleInit();
    kick.request();
    await vi.advanceTimersByTimeAsync(60);
    expect(database.withAdvisoryLock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60);
    expect(database.withAdvisoryLock).toHaveBeenCalledTimes(2);
    service.onModuleDestroy();
  });

  it('a retry that comes due while the loop is busy runs when it is free, and spends no budget on waiting', async () => {
    const { service, kick, repository, holdClaims, releaseClaim } = build();
    repository.nextOutboxRetryInMs.mockResolvedValueOnce(2000);
    service.onModuleInit();
    kick.request();
    await vi.advanceTimersByTimeAsync(60); // pass 1: one retry is owed in 2.25 s (4 of 5 left)
    // a long pass holds the loop over the retry time and well beyond
    holdClaims(true);
    void service.relayNow();
    await vi.advanceTimersByTimeAsync(5000);
    expect(repository.claimOutboxEvents).toHaveBeenCalledTimes(2);
    repository.nextOutboxRetryInMs.mockResolvedValue(1000); // from now on something always waits for a retry
    holdClaims(false);
    releaseClaim();
    await vi.advanceTimersByTimeAsync(60);
    expect(repository.claimOutboxEvents).toHaveBeenCalledTimes(3); // the owed pass, right after the loop is free
    // the budget was not spent while waiting: the four remaining retries are all served, then nothing
    await vi.advanceTimersByTimeAsync(60000);
    expect(repository.claimOutboxEvents).toHaveBeenCalledTimes(3 + 4);
    service.onModuleDestroy();
  });

  it('an event that keeps failing gets a bounded number of early passes; then the tick alone, as before', async () => {
    const { service, kick, repository, database } = build();
    repository.nextOutboxRetryInMs.mockResolvedValue(2000);
    service.onModuleInit();
    kick.request();
    await vi.advanceTimersByTimeAsync(600000);
    expect(database.withAdvisoryLock).toHaveBeenCalledTimes(1 + 5);
    service.onModuleDestroy();
  });

  it('a tick that comes due during a relay runs right after it, not a whole interval later', async () => {
    const { service, kick, holdClaims, releaseClaim } = build();
    const tick = vi.spyOn(service, 'tick');
    service.onModuleInit();
    holdClaims(true);
    kick.request();
    await vi.advanceTimersByTimeAsync(60);
    await service.tick(); // the interval fires while the relay holds the loop
    expect(tick).toHaveBeenCalledTimes(1);
    holdClaims(false);
    releaseClaim();
    await vi.advanceTimersByTimeAsync(10);
    expect(tick).toHaveBeenCalledTimes(2);
    service.onModuleDestroy();
  });

  it('a stopped monitor starts nothing more, even with a pass pending behind a running one', async () => {
    const { service, kick, repository, database, holdClaims, releaseClaim } = build();
    service.onModuleInit();
    holdClaims(true);
    kick.request();
    await vi.advanceTimersByTimeAsync(60);
    kick.request();
    await vi.advanceTimersByTimeAsync(60); // the follow-up is pending behind the held claim
    service.onModuleDestroy();
    holdClaims(false);
    releaseClaim();
    await vi.advanceTimersByTimeAsync(60000);
    expect(repository.claimOutboxEvents).toHaveBeenCalledTimes(1);
    expect(database.withAdvisoryLock).toHaveBeenCalledTimes(1);
  });

  it('the monitor is not owned by this process, or is stopped: a request does nothing', async () => {
    const other = build({ owner: 'none' });
    other.service.onModuleInit();
    other.kick.request();
    await vi.advanceTimersByTimeAsync(60);
    expect(other.database.withAdvisoryLock).not.toHaveBeenCalled();

    const stopped = build();
    stopped.service.onModuleInit();
    stopped.kick.request();
    stopped.service.onModuleDestroy();
    stopped.kick.request();
    await vi.advanceTimersByTimeAsync(60);
    expect(stopped.database.withAdvisoryLock).not.toHaveBeenCalled();
  });

  it('a failing listener never reaches the caller', () => {
    const kick = new OnecOutboxRelayKick();
    kick.listen(() => { throw new Error('boom'); });
    expect(() => kick.request()).not.toThrow();
  });
});
