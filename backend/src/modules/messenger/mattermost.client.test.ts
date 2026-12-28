import { describe, expect, it, vi } from 'vitest';
import { MattermostClient } from './mattermost.client';

const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), init);

function client(answer: (url: string, init: RequestInit) => Response) {
  const fetchImpl = vi.fn(async (url: unknown, init?: RequestInit) => answer(String(url), init ?? {}));
  return { fetchImpl, client: new MattermostClient({ baseUrl: 'http://messenger:8065/', adminToken: 'admin-token', fetchImpl: fetchImpl as typeof fetch }) };
}

describe('MattermostClient', () => {
  it('reads all pages of users', async () => {
    const page = Array.from({ length: 200 }, (_, index) => ({ id: String(index) }));
    const { client: api, fetchImpl } = client((url) => json(url.includes('page=0') ? page : [{ id: 'last' }]));
    expect(await api.listUsers()).toHaveLength(201);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('answers null for an unknown address and throws on other failures without personal data', async () => {
    expect(await client(() => json({ id: 'missing' }, { status: 404 })).client.findUserByEmail('a@b.c')).toBeNull();
    await expect(client(() => json({ id: 'app.error', message: 'erp-1@x' }, { status: 500 })).client.findUserByEmail('erp-1@x'))
      .rejects.toThrow(/^Mattermost GET \/users: 500 app\.error$/);
  });

  it('signs a user in without the administrator token and takes the session from the cookies', async () => {
    const headers = new Headers();
    for (const line of ['MMAUTHTOKEN=tok=en; Path=/; Max-Age=43200; HttpOnly', 'MMUSERID=u1; Path=/', 'MMCSRF=c1; Path=/']) {
      headers.append('Set-Cookie', line);
    }
    const { client: api, fetchImpl } = client(() => json({}, { headers }));
    expect(await api.login('mail', 'pass')).toEqual({ token: 'tok=en', userId: 'u1', csrf: 'c1', maxAgeSeconds: 43200 });
    const sent = fetchImpl.mock.calls[0]![1]!.headers as Record<string, string>;
    expect(sent.Authorization).toBeUndefined();
    expect(sent['X-Requested-With']).toBe('XMLHttpRequest');
  });

  it('answers null for a preference never saved', async () => {
    expect(await client(() => json([{ name: 'other', value: '1' }, { name: 'sidebar', value: 'false' }])).client.preference('u', 'c', 'sidebar')).toBe('false');
    expect(await client(() => json([])).client.preference('u', 'c', 'sidebar')).toBeNull();
    expect(await client(() => json({ id: 'x' }, { status: 404 })).client.preference('u', 'c', 'sidebar')).toBeNull();
  });

  it('writes to a direct talk under the session of the sender', async () => {
    const { client: api, fetchImpl } = client((url) => json({ id: url.endsWith('/posts') ? 'post' : 'talk' }));
    const channel = await api.directChannel('tok', ['a', 'b']);
    expect(await api.post('tok', channel, 'Заказ')).toEqual({ id: 'post' });
    for (const [, init] of fetchImpl.mock.calls) expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(fetchImpl.mock.calls[1]![1]!.body).toBe(JSON.stringify({ channel_id: 'talk', message: 'Заказ' }));
  });

  it('checks a session with its own token', async () => {
    const { client: api, fetchImpl } = client(() => json({ id: 'u1' }));
    expect(await api.isSignedIn('tok')).toBe(true);
    expect((fetchImpl.mock.calls[0]![1]!.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(await client(() => json({ id: 'expired' }, { status: 401 })).client.isSignedIn('tok')).toBe(false);
    await expect(client(() => json({ id: 'x' }, { status: 500 })).client.isSignedIn('tok')).rejects.toMatchObject({ status: 500 });
  });

  it('refuses a sign-in without the session cookies', async () => {
    await expect(client(() => json({})).client.login('mail', 'pass')).rejects.toMatchObject({ code: 'session_cookies_missing' });
  });
});
