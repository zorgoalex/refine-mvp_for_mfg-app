import { afterEach, describe, expect, it, vi } from 'vitest';

/** Web Locks as the tabs of one browser see them: one holder at a time, FIFO. */
function sharedLocks() {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    request: vi.fn((_name: string, run: () => Promise<unknown>) => {
      const mine = tail.catch(() => undefined).then(run);
      tail = mine;
      return mine;
    }),
  };
}

/** The server side of the refresh cookie: single use, a used one revokes the session. */
function refreshServer(userOf: () => string = () => '1') {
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
    return new Response(JSON.stringify({ accessToken: `token-${state.cookie}`, user: { id: userOf(), username: 'u', role: 'admin', permissions: [] } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  return { state, fetchMock, respond: () => pending.shift()?.() };
}

async function openTab() {
  vi.resetModules();
  const { refreshAuthSession, httpClient } = await import('./httpClient');
  const { authSession } = await import('./authSession');
  authSession.setAccessToken('expiring');
  authSession.setUser({ id: '1', username: 'u', role: 'admin' });
  const expired = vi.fn();
  authSession.subscribeExpired(expired);
  return { refresh: refreshAuthSession, httpClient, authSession, expired };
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

  it('a holder answered after a minute: the waiter keeps waiting, nothing is rotated beside it', async () => {
    vi.useFakeTimers();
    const server = refreshServer();
    vi.stubGlobal('navigator', { locks: sharedLocks() });
    vi.stubGlobal('fetch', server.fetchMock);
    const a = await openTab();
    const b = await openTab();
    const both = Promise.all([a.refresh(), b.refresh()]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.state.calls).toBe(1);
    server.respond();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.state.calls).toBe(2);
    server.respond();
    await both;
    expect(server.state.reuse).toBe(0);
    expect(b.expired).not.toHaveBeenCalled();
  });

  it('locks refused by the browser: the refresh still works', async () => {
    const server = refreshServer();
    vi.stubGlobal('navigator', { locks: { request: () => Promise.reject(new DOMException('denied', 'SecurityError')) } });
    vi.stubGlobal('fetch', server.fetchMock);
    const tab = await openTab();
    const refreshed = tab.refresh();
    await vi.waitFor(() => expect(server.state.calls).toBe(1));
    server.respond();
    await expect(refreshed).resolves.toMatchObject({ accessToken: 'token-2' });
  });

  it.each(['before the request', 'after its 401'])('another user signed in in the other tab: a payment (%s) never leaves under their name', async (moment) => {
    const server = refreshServer(() => '2');
    const payments: Array<string | null> = [];
    const expiresIn = moment === 'before the request' ? 30 : 600;
    const jwt = `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + expiresIn })).toString('base64url')}.s`;
    vi.stubGlobal('navigator', { locks: sharedLocks() });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/refresh')) { const answer = server.fetchMock(); await Promise.resolve(); server.respond(); return answer; }
      payments.push(new Headers(init?.headers).get('Authorization'));
      return new Response(JSON.stringify({ error: { code: 'AUTH_REQUIRED', message: 'expired' } }), { status: 401, headers: { 'Content-Type': 'application/json' } });
    }));
    const tab = await openTab();
    tab.authSession.setAccessToken(jwt);
    await expect(tab.httpClient.post('/api/v1/payments', { amount: 1 })).rejects.toMatchObject({ code: 'AUTH_IDENTITY_CHANGED', status: 409 });
    expect(payments).toEqual(moment === 'before the request' ? [] : [`Bearer ${jwt}`]);
    // The tab openly becomes the user whose session the browser holds; it is not thrown out.
    expect(tab.authSession.getUser()?.id).toBe('2');
    expect(tab.expired).not.toHaveBeenCalled();
  });

  it('an explicit refresh before a command stops it when the session is another user\'s, not when the refresh fails', async () => {
    vi.stubGlobal('navigator', { locks: sharedLocks() });
    const answer = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', answer(200, { accessToken: 'theirs', user: { id: '2', username: 'b', role: 'admin', permissions: [] } }));
    const other = await openTab();
    const { refreshBeforeCommand: stopped } = await import('./httpClient');
    await expect(stopped()).rejects.toMatchObject({ code: 'AUTH_IDENTITY_CHANGED' });
    expect(other.authSession.getUser()?.id).toBe('2');

    vi.stubGlobal('fetch', answer(503, { error: { code: 'UNAVAILABLE', message: 'later' } }));
    await openTab();
    const { refreshBeforeCommand: goesOn } = await import('./httpClient');
    await expect(goesOn()).resolves.toBeUndefined();
  });

  it('logout while a command waits for its refresh: the command is refused, whoever signs in next', async () => {
    const server = refreshServer(() => '2');
    const sent: string[] = [];
    vi.stubGlobal('navigator', { locks: sharedLocks() });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/auth/refresh')) return server.fetchMock();
      sent.push(url);
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
    const holder = await openTab();
    const tab = await openTab();
    const { refreshBeforeCommand } = await import('./httpClient');
    const held = holder.refresh().catch(() => undefined);
    const save = refreshBeforeCommand().then(() => tab.httpClient.patch('/api/v1/users/5/sso', {}));
    const refused = expect(save).rejects.toMatchObject({ code: 'AUTH_IDENTITY_CHANGED' });
    await settle();
    tab.authSession.clear();
    server.respond();
    await held;
    await refused;
    expect(sent).toEqual([]);
  });

  it('a command of a tab without a known user yet goes on after the refresh', async () => {
    const server = refreshServer(() => '2');
    const sent: Array<string | null> = [];
    vi.stubGlobal('navigator', { locks: sharedLocks() });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/refresh')) { const answer = server.fetchMock(); await Promise.resolve(); server.respond(); return answer; }
      const token = new Headers(init?.headers).get('Authorization');
      sent.push(token);
      return new Response('{}', { status: token === 'Bearer token-2' ? 200 : 401, headers: { 'Content-Type': 'application/json' } });
    }));
    const tab = await openTab();
    tab.authSession.clear();
    await expect(tab.httpClient.post('/api/v1/notifications/balloons/claim', {})).resolves.toEqual({});
    expect(sent.at(-1)).toBe('Bearer token-2');
  });

  it('a request of a tab without a known user yet (cookie-only start) goes on after the refresh', async () => {
    const server = refreshServer(() => '2');
    const sent: Array<string | null> = [];
    vi.stubGlobal('navigator', { locks: sharedLocks() });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/refresh')) { const answer = server.fetchMock(); await Promise.resolve(); server.respond(); return answer; }
      const token = new Headers(init?.headers).get('Authorization');
      sent.push(token);
      return new Response('{}', { status: token === 'Bearer token-2' ? 200 : 401, headers: { 'Content-Type': 'application/json' } });
    }));
    const tab = await openTab();
    tab.authSession.clear();
    await expect(tab.httpClient.get('/api/v1/auth/me')).resolves.toEqual({});
    expect(sent.at(-1)).toBe('Bearer token-2');
  });
});
