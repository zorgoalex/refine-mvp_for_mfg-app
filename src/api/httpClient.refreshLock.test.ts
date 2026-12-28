import { afterEach, describe, expect, it, vi } from 'vitest';

/** Web Locks as the tabs of one browser see them: one holder at a time, FIFO, a waiter may give up by signal. */
function sharedLocks() {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    request: vi.fn((_name: string, options: { signal?: AbortSignal }, run: () => Promise<unknown>) => {
      const previous = tail;
      const mine = new Promise((resolve, reject) => {
        let gone = false;
        options.signal?.addEventListener('abort', () => { gone = true; reject(new DOMException('aborted', 'AbortError')); });
        void previous.catch(() => undefined).then(() => (gone ? undefined : Promise.resolve(run()).then(resolve, reject)));
      });
      tail = mine;
      return mine;
    }),
  };
}

/** The server side of the refresh cookie: single use, a used one revokes the session. */
function refreshServer() {
  const state = { cookie: 1, revoked: false, calls: 0, reuse: 0 };
  const pending: Array<() => void> = [];
  const fetchMock = vi.fn(async () => {
    const sent = state.cookie; // the browser attaches the cookie when the request leaves
    state.calls += 1;
    await new Promise<void>((resolve) => { pending.push(resolve); });
    if (state.revoked || sent !== state.cookie) {
      state.revoked = true;
      state.reuse += 1;
      return new Response(JSON.stringify({ error: { code: 'REFRESH_TOKEN_REUSE_DETECTED', message: 'reuse' } }),
        { status: 401, headers: { 'Content-Type': 'application/json' } });
    }
    state.cookie += 1;
    return new Response(JSON.stringify({ accessToken: `token-${state.cookie}`, user: { id: '1', username: 'u', role: 'admin', permissions: [] } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  return { state, fetchMock, respond: () => pending.shift()?.() };
}

async function openTab() {
  vi.resetModules();
  const { refreshAuthSession } = await import('./httpClient');
  const { authSession } = await import('./authSession');
  authSession.setAccessToken('expiring');
  authSession.setUser({ id: '1', username: 'u', role: 'admin' });
  const expired = vi.fn();
  authSession.subscribeExpired(expired);
  return { refresh: refreshAuthSession, authSession, expired };
}

const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

describe('refresh cookie rotation across tabs', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('two tabs refreshing at once: the second waits, uses the rotated cookie, both stay signed in', async () => {
    const server = refreshServer();
    vi.stubGlobal('navigator', { locks: sharedLocks() });
    vi.stubGlobal('fetch', server.fetchMock);
    const a = await openTab();
    const b = await openTab();
    const both = Promise.all([a.refresh(), b.refresh()]);
    await settle();
    expect(server.state.calls).toBe(1);
    server.respond();
    await vi.waitFor(() => expect(server.state.calls).toBe(2));
    server.respond();
    const [first, second] = await both;
    expect([first.accessToken, second.accessToken]).toEqual(['token-2', 'token-3']);
    expect(server.state.reuse).toBe(0);
    expect(a.expired).not.toHaveBeenCalled();
    expect(b.expired).not.toHaveBeenCalled();
  });

  it('control: without the lock the same race revokes the session', async () => {
    const server = refreshServer();
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('fetch', server.fetchMock);
    const a = await openTab();
    const b = await openTab();
    const both = Promise.allSettled([a.refresh(), b.refresh()]);
    await vi.waitFor(() => expect(server.state.calls).toBe(2));
    server.respond();
    server.respond();
    await both;
    expect(server.state.reuse).toBe(1);
  });

  it('a logout while waiting for the other tab sends no refresh', async () => {
    const server = refreshServer();
    vi.stubGlobal('navigator', { locks: sharedLocks() });
    vi.stubGlobal('fetch', server.fetchMock);
    const a = await openTab();
    const b = await openTab();
    const first = a.refresh();
    const second = b.refresh();
    await settle();
    b.authSession.clear();
    server.respond();
    await first;
    await expect(second).rejects.toMatchObject({ code: 'AUTH_REFRESH_SUPERSEDED' });
    expect(server.state.calls).toBe(1);
  });

  it('a tab hung with the lock does not block the others for longer than 15 seconds', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', { locks: { request: (_n: string, options: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }) } });
    const server = refreshServer();
    vi.stubGlobal('fetch', server.fetchMock);
    const tab = await openTab();
    const refreshed = tab.refresh();
    await vi.advanceTimersByTimeAsync(14_000);
    expect(server.state.calls).toBe(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(server.state.calls).toBe(1);
    server.respond();
    await expect(refreshed).resolves.toMatchObject({ accessToken: 'token-2' });
  });
});
