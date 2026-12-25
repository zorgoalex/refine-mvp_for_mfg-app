import { afterEach, describe, expect, it, vi } from 'vitest';
import { CorelSessions, credentialKey } from './corel.sessions';

const alice = { id: '1', sessionId: 'parent', username: 'test', role: 'manager' };
const ok = async () => {};
const failed = async () => { throw Error('audit'); };
const pairKey = (secret: string) => credentialKey('CorelPair ' + secret, 'CorelPair');
const sessionKey = (token: string) => credentialKey('Corel ' + token, 'Corel');
const begin = async (store: CorelSessions) => {
  const { code, secret } = await store.start(ok);
  await store.approve(code, alice, ok);
  return pairKey(secret);
};

describe('Corel sessions', () => {
  afterEach(() => vi.useRealTimers());
  it('blocks stale approvals and invalidates pending and in-flight exchanges on browser replacement', async () => {
    const store = new CorelSessions();
    const confirmed = await begin(store);
    const exchanging = await begin(store);
    const pending = await store.start(ok);
    const stale = await store.start(ok);
    const approval = store.approve(pending.code, alice, ok);
    const exchange = store.exchange(exchanging, ok);
    void store.replaceParent(alice.sessionId, 'successor', 172800000, ok);
    await expect(exchange).rejects.toMatchObject({ statusCode: 401 });
    await expect(approval).rejects.toMatchObject({ statusCode: 401 });
    await expect(store.exchange(confirmed, ok)).rejects.toMatchObject({ statusCode: 401 });
    await expect(store.approve(stale.code, alice, ok)).rejects.toMatchObject({ statusCode: 401 });
    await expect(store.approve(stale.code, { ...alice, sessionId: 'new' }, ok)).resolves.toEqual({ approved: true });
  });
  it('binds a non-sliding 24h grant to one approval and leaves other pairs at 30 minutes', async () => {
    vi.useFakeTimers();
    const store = new CorelSessions();
    const first = await store.start(ok);
    await store.approve(first.code, alice, ok, true);
    const second = await begin(store);
    vi.advanceTimersByTime(60000);
    const long = sessionKey((await store.exchange(pairKey(first.secret), ok)).token);
    const short = sessionKey((await store.exchange(second, ok)).token);
    vi.advanceTimersByTime(1800000 - 1);
    expect(store.require(short).active).toBe(true);
    vi.advanceTimersByTime(1);
    expect(() => store.require(short)).toThrow();
    expect(store.require(long).active).toBe(true);
    vi.advanceTimersByTime(86400000 - 1800000 - 1);
    expect(store.require(long).active).toBe(true);
    vi.advanceTimersByTime(1);
    expect(() => store.require(long)).toThrow();
  });

  it('does not extend the two minute pairing window or allow a second approval to upgrade it', async () => {
    vi.useFakeTimers();
    const store = new CorelSessions();
    const p = await store.start(ok);
    await store.approve(p.code, alice, ok, true);
    vi.advanceTimersByTime(120000);
    await expect(store.exchange(pairKey(p.secret), ok)).rejects.toMatchObject({ statusCode: 401 });
    const next = await store.start(ok);
    await store.approve(next.code, alice, ok, false);
    await expect(store.approve(next.code, alice, ok, true)).rejects.toMatchObject({ statusCode: 409 });
    const key = sessionKey((await store.exchange(pairKey(next.secret), ok)).token);
    vi.advanceTimersByTime(1800000);
    expect(() => store.require(key)).toThrow();
  });

  it('only exchanges after approval, once, and revokes immediately', async () => {
    const store = new CorelSessions();
    const p = await store.start(ok);
    const k = pairKey(p.secret);
    await expect(store.exchange(k, ok)).rejects.toMatchObject({ statusCode: 409 });
    const first = store.approve(p.code, alice, ok);
    await expect(store.approve(p.code, alice, ok)).rejects.toThrow();
    await first;
    const issued = store.exchange(k, ok);
    await expect(store.exchange(k, ok)).rejects.toThrow();
    const { token } = await issued;
    expect(() => credentialKey('Bearer ' + token, 'Corel')).toThrow();
    expect(store.require(sessionKey(token))).toMatchObject({ actor: alice });
    await store.revoke(sessionKey(token), ok);
    expect(() => store.require(sessionKey(token))).toThrow();
  });

  it('cannot cancel a claimed request and fails closed on cancellation audit failure', async () => {
    const store = new CorelSessions();
    const pair = await store.start(ok);
    const approval = store.approve(pair.code, alice, ok, true);
    await expect(store.cancel(pair.code, alice, ok)).rejects.toMatchObject({ statusCode: 409 });
    await approval;
    await expect(store.cancel(pair.code, alice, ok)).rejects.toMatchObject({ statusCode: 409 });
    const other = await store.start(ok);
    await expect(store.cancel(other.code, alice, failed)).rejects.toThrow('audit');
    await expect(store.exchange(pairKey(other.secret), ok)).rejects.toMatchObject({ statusCode: 401 });
  });

  it('allows only a retry of the original cancellation after the parent was replaced', async () => {
    const store = new CorelSessions();
    const first = await store.start(ok);
    const second = await store.start(ok);
    await expect(store.cancel(first.code, alice, failed)).rejects.toThrow('audit');
    await store.replaceParent(alice.sessionId, 'successor', 172800000, ok);
    await expect(store.cancel(second.code, alice, ok)).rejects.toMatchObject({ statusCode: 401 });
    await expect(store.cancel(first.code, alice, ok)).resolves.toEqual({ approved: false });
    await expect(store.approve(second.code, { ...alice, sessionId: 'other' }, ok)).resolves.toEqual({ approved: true });
  });

  it('blocks approval during cancellation, retries the original trace only for that login and expires it', async () => {
    vi.useFakeTimers();
    const store = new CorelSessions();
    const started = vi.fn(async (_trace: string) => {});
    const pair = await store.start(started);
    const first = store.cancel(pair.code, alice, failed);
    const parallel = store.approve(pair.code, alice, ok);
    await expect(first).rejects.toThrow('audit');
    await expect(parallel).rejects.toMatchObject({ statusCode: 409 });
    await expect(store.approve(pair.code, alice, ok)).rejects.toMatchObject({ statusCode: 409 });
    const retry = vi.fn(ok);
    for (const actor of [{ ...alice, id: '2' }, { ...alice, sessionId: 'other' }]) {
      await expect(store.cancel(pair.code, actor, retry)).rejects.toMatchObject({ statusCode: 409 });
    }
    await Promise.all([store.cancel(pair.code, alice, retry), store.cancel(pair.code, alice, retry)]);
    await expect(store.cancel(pair.code, alice, retry)).resolves.toEqual({ approved: false });
    expect(retry).toHaveBeenCalledExactlyOnceWith(started.mock.calls[0][0], expect.any(String), expect.any(String));
    await expect(store.exchange(pairKey(pair.secret), ok)).rejects.toMatchObject({ statusCode: 401 });
    vi.advanceTimersByTime(120000);
    await expect(store.cancel(pair.code, alice, retry)).rejects.toMatchObject({ statusCode: 409 });
  });

  it('reserves one freed slot across concurrent exchanges and checks expiry after cleanup', async () => {
    vi.useFakeTimers();
    const store = new CorelSessions();
    for (let n = 0; n < 4; n++) await store.exchange(await begin(store), ok);
    const one = await begin(store);
    const two = await begin(store);
    let abandoned: string | undefined;
    const cleanup = async (key: string) => {
      abandoned ??= key;
      await Promise.resolve();
      if (abandoned === key) await store.revoke(key, ok);
    };
    const first = store.exchange(one, ok, cleanup);
    const replay = store.exchange(one, ok, cleanup);
    const second = store.exchange(two, ok, cleanup);
    await expect(replay).rejects.toMatchObject({ statusCode: 401 });
    const results = await Promise.allSettled([first, second]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ statusCode: 429 }) });
    await expect(store.exchange(await begin(store), ok, async () => {
      vi.advanceTimersByTime(120000);
    })).rejects.toMatchObject({ statusCode: 401 });
  });

  it('does not publish a pair or token after audit failure', async () => {
    const store = new CorelSessions();
    const pair = await store.start(ok);
    await expect(store.approve(pair.code, alice, failed)).rejects.toThrow('audit');
    await expect(store.exchange(pairKey(pair.secret), ok)).rejects.toMatchObject({ statusCode: 401 });
    await expect(store.start(failed)).rejects.toThrow('audit');
    const k = await begin(store);
    await expect(store.exchange(k, failed)).rejects.toThrow('audit');
    await expect(store.exchange(k, ok)).rejects.toThrow();
  });

  it('enforces expiry even while waiting for audit and authorization', async () => {
    vi.useFakeTimers();
    const store = new CorelSessions();
    await expect(store.exchange(await begin(store), async () => {
      vi.advanceTimersByTime(120000);
    })).rejects.toThrow();
    const { token } = await store.exchange(await begin(store), ok);
    vi.advanceTimersByTime(1800000);
    const log = vi.fn(ok);
    await store.revoke(sessionKey(token), log);
    expect(log).not.toHaveBeenCalled();
    expect(() => store.require(sessionKey(token))).toThrow();
  });

  it('reserves the fourth slot before asynchronous work', async () => {
    const store = new CorelSessions();
    for (let i = 0; i < 3; i++) await store.exchange(await begin(store), ok);
    const k = await begin(store);
    const other = await begin(store);
    const fourth = store.exchange(k, ok);
    await expect(store.exchange(other, ok)).rejects.toMatchObject({ statusCode: 429 });
    await fourth;
  });
});
