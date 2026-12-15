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
