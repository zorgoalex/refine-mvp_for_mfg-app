import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../common/errors/api-error';
import type { CurrentUser } from '../../permissions/current-user';
import { MattermostApiError, type MattermostClient } from './mattermost.client';
import { messengerEmail } from './messenger-identity';
import { messengerCookies } from './messenger.controller';
import { MessengerService, type MessengerSettings } from './messenger.service';

const SECRET = 's'.repeat(40);
const HOST = 'chat.example.test';
const palette = {
  dark: false, surface: '#ffffff', surfaceMuted: '#f5f7f7', text: '#1f2937', primary: '#2563eb',
  success: '#16a34a', warning: '#d97706', danger: '#dc2626', hover: '#e5e7eb',
};
const session = { userId: 'mm42', token: 'tok', csrf: 'csrf', maxAgeSeconds: 43200 };
const currentUser: CurrentUser = {
  id: '42', username: 'alice', role: 'manager', roleId: 10, permissions: [], sessionId: '11111111-2222-4333-8444-555555555555',
};
const row = (id: number, username = 'alice', full_name: string | null = 'Алиса') => ({ user_id: String(id), username, full_name });
const account = (erpId: number, overrides = {}) => ({
  id: `mm${erpId}`, username: 'alice', email: messengerEmail(SECRET, erpId), first_name: 'Алиса', delete_at: 0, ...overrides,
});

function setup(options: { rows?: unknown[]; settings?: Partial<MessengerSettings>; unlimited?: boolean } = {}) {
  const client = {
    findUserByEmail: vi.fn(async (): Promise<unknown> => account(42)),
    listUsers: vi.fn(async (): Promise<unknown[]> => []),
    createUser: vi.fn(async (input: { username: string }): Promise<unknown> => account(42, input)),
    renameUser: vi.fn(async () => undefined),
    setUserActive: vi.fn(async () => undefined),
    setPassword: vi.fn(async () => undefined),
    teamIdByName: vi.fn(async () => 'team'),
    addTeamMember: vi.fn(async () => undefined),
    savePreferences: vi.fn(async () => undefined),
    logout: vi.fn(async () => undefined),
    sessions: vi.fn(async () => [{ id: 'older', create_at: 999_999 }, { id: 'newer', create_at: 1_000_001 }]),
    revokeSession: vi.fn(async () => undefined),
    preference: vi.fn(async (): Promise<string | null> => null),
    channels: vi.fn(async (): Promise<unknown[]> => []),
    directChannel: vi.fn(async () => 'direct'),
    uploadFile: vi.fn(async () => 'file'),
    post: vi.fn(async () => ({ id: 'post' })),
    login: vi.fn(async () => session),
    isSignedIn: vi.fn(async () => true),
  };
  const database = { query: vi.fn(async () => ({ rows: options.rows ?? [row(42)], rowCount: 1 })) };
  const rateLimits = { assertAllowed: vi.fn(async () => undefined) };
  const storageLimit = { assertRoom: vi.fn(async () => undefined) };
  const clock = { now: 1_000_000 };
  const service = new MessengerService(database as never, rateLimits as never, client as unknown as MattermostClient, {
    enabled: true, publicUrl: `https://${HOST}`, team: 'erp', userSecret: SECRET, sessionTtlSeconds: 172800, ...options.settings,
  }, options.unlimited ? null : storageLimit, () => clock.now);
  return { service, client, database, rateLimits, storageLimit, clock };
}

const codeOf = (url: string) => new URL(url).searchParams.get('code');

beforeEach(() => {
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});

describe('MessengerService — entry', () => {
  it('answers 404 everywhere while the flag is off and never calls the messenger', async () => {
    const { service, client } = setup({ settings: { enabled: false, publicUrl: undefined, userSecret: undefined } });
    await expect(service.openSession(currentUser, palette)).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.updateLook(currentUser, palette)).rejects.toMatchObject({ statusCode: 404 });
    expect(() => service.enter(HOST, 'x')).toThrow(expect.objectContaining({ statusCode: 404 }));
    expect(() => service.assertMessengerHost(HOST)).toThrow(expect.objectContaining({ statusCode: 404 }));
    await service.endSession(currentUser);
    service.onModuleInit();
    for (const call of Object.values(client)) expect(call).not.toHaveBeenCalled();
  });

  it('gives a one-time address on the messenger host', async () => {
    const { service, client } = setup();
    const { url, quietUrl } = await service.openSession(currentUser, palette);
    expect(quietUrl).toBe(`${url}&quiet=1`);
    expect(url).toMatch(/^https:\/\/chat\.example\.test\/erp-enter\?code=[\w-]{43}$/);
    expect(url).not.toContain('tok');
    expect(client.savePreferences).toHaveBeenCalledWith('mm42', expect.arrayContaining([expect.objectContaining({ category: 'theme' })]));
    expect(service.enter(HOST, codeOf(url))).toEqual(session);
    expect(service.enter(HOST, codeOf(url))).toBeNull();
  });

  it('refuses an expired code, an unknown one and another host', async () => {
    const { service, clock } = setup();
    const { url } = await service.openSession(currentUser, palette);
    expect(() => service.enter('erp.example.test', codeOf(url))).toThrow(expect.objectContaining({ statusCode: 404 }));
    expect(service.enter(HOST, ['a', 'b'])).toBeNull();
    expect(service.enter(HOST, 'unknown')).toBeNull();
    clock.now += 30_000;
    expect(service.enter(HOST, codeOf(url))).toBeNull();
  });

  it('refuses without a user, with wrong colours, and when the ERP session has ended', async () => {
    const { service, client } = setup({ rows: [] });
    await expect(service.openSession(undefined, palette)).rejects.toMatchObject({ statusCode: 401 });
    await expect(service.openSession(currentUser, { ...palette, text: 'red' })).rejects.toMatchObject({ statusCode: 422 });
    await expect(service.openSession(currentUser, palette)).rejects.toMatchObject({ statusCode: 403, code: 'MESSENGER_ACCESS_DENIED' });
    expect(client.login).not.toHaveBeenCalled();
  });

  it('restores the password once when the messenger refuses it', async () => {
    const { service, client } = setup();
    client.login.mockRejectedValueOnce(new MattermostApiError(401, 'x', 'login'));
    await service.openSession(currentUser, palette);
    expect(client.setPassword).toHaveBeenCalledTimes(1);
    expect(client.login).toHaveBeenCalledTimes(2);
  });

  it('takes a fallback name when the login belongs to another account', async () => {
    const { service, client } = setup();
    client.findUserByEmail.mockResolvedValue(null);
    client.createUser.mockRejectedValueOnce(new MattermostApiError(400, 'taken', 'create'));
    await service.openSession(currentUser, palette);
    expect(client.createUser.mock.calls.map(([input]) => input.username)).toEqual(['alice', 'user42']);
  });

  it('answers 503 when the messenger is away', async () => {
    const { service, client } = setup();
    client.findUserByEmail.mockRejectedValue(new TypeError('fetch failed'));
    await expect(service.openSession(currentUser, palette)).rejects.toMatchObject({ statusCode: 503, code: 'MESSENGER_UNAVAILABLE' });
  });

  it('names the files of the chat to a signed-in user', () => {
    const { service } = setup();
    expect(() => service.files(undefined)).toThrow(expect.objectContaining({ statusCode: 401 }));
    const { urls } = service.files(currentUser);
    expect(urls.length).toBeGreaterThan(10);
    for (const url of urls) expect(url).toMatch(/^https:\/\/chat\.example\.test\/static\/[\w./-]+\.(js|css|json)$/);
  });

  it('gives one chat session to one ERP session while it lives', async () => {
    const { service, client, clock } = setup();
    await service.openSession(currentUser, palette);
    clock.now += 3_600_000;
    const { url } = await service.openSession(currentUser, palette);
    expect(client.login).toHaveBeenCalledTimes(1);
    expect(service.enter(HOST, codeOf(url))).toEqual({ ...session, maxAgeSeconds: 39_600 });
    await service.openSession({ ...currentUser, sessionId: 'another browser' }, palette);
    expect(client.login).toHaveBeenCalledTimes(2);
    client.isSignedIn.mockResolvedValueOnce(false);
    await service.openSession(currentUser, palette);
    expect(client.login).toHaveBeenCalledTimes(3);
    clock.now += 11.5 * 3_600_000;
    await service.openSession(currentUser, palette);
    expect(client.login).toHaveBeenCalledTimes(4);
  });

  it('ends the chat of the signed-out ERP session only, and the sessions from before the restart', async () => {
    const { service, client } = setup();
    await service.openSession(currentUser, palette);
    await service.endSession({ ...currentUser, sessionId: 'another browser' });
    expect(client.logout).not.toHaveBeenCalled();
    await service.endSession(currentUser);
    await service.endSession(currentUser);
    expect(client.logout.mock.calls).toEqual([['tok']]);
    expect(client.revokeSession).toHaveBeenCalledWith('mm42', 'older');
    expect(client.revokeSession).not.toHaveBeenCalledWith('mm42', 'newer');
  });

  it('never fails the ERP sign-out', async () => {
    const { service, client } = setup();
    client.findUserByEmail.mockRejectedValue(new Error('away'));
    await expect(service.endSession(currentUser)).resolves.toBeUndefined();
  });
});

describe('MessengerService — writing from ERP screens', () => {
  const id = (letter: string) => letter.repeat(26);

  it('writes under the account of the user, to a channel or to a person', async () => {
    const { service, client } = setup();
    expect(await service.share(currentUser, { to: { kind: 'channel', id: id('c') }, message: ' Заказ 5 ' })).toEqual({ postId: 'post' });
    expect(client.directChannel).not.toHaveBeenCalled();
    await service.share(currentUser, { to: { kind: 'person', id: id('p') }, message: 'Заказ 6' });
    expect(client.directChannel).toHaveBeenCalledWith('tok', ['mm42', id('p')]);
    expect(client.post.mock.calls).toEqual([['tok', id('c'), 'Заказ 5', undefined], ['tok', 'direct', 'Заказ 6', undefined]]);
    expect(client.login).toHaveBeenCalledTimes(1);
  });

  it('refuses a wrong request, a refused recipient and an ended ERP session', async () => {
    const { service, client, database } = setup();
    const to = { kind: 'channel', id: id('c') };
    await expect(service.share(undefined, { to, message: 'x' })).rejects.toMatchObject({ statusCode: 401 });
    for (const body of [{ to, message: ' ' }, { to: { kind: 'channel', id: '../x' }, message: 'x' }, { to, message: 'x'.repeat(4001) }]) {
      await expect(service.share(currentUser, body)).rejects.toMatchObject({ statusCode: 422 });
    }
    client.post.mockRejectedValueOnce(new MattermostApiError(403, 'x', 'post'));
    await expect(service.share(currentUser, { to, message: 'x' })).rejects.toMatchObject({ code: 'MESSENGER_RECIPIENT_REFUSED' });
    database.query.mockResolvedValue({ rows: [], rowCount: 0 });
    await expect(service.share(currentUser, { to, message: 'x' })).rejects.toMatchObject({ statusCode: 403 });
    expect(client.post).toHaveBeenCalledTimes(1);
  });

  it('writes a picture, with or without words, within the limit of the attachments', async () => {
    const { service, client, storageLimit } = setup();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]);
    const fields = { kind: 'person', id: id('p') };
    expect(await service.sharePicture(currentUser, fields, png)).toEqual({ postId: 'post' });
    expect(client.uploadFile).toHaveBeenCalledWith('tok', 'direct', 'screenshot.png', png);
    expect(client.post).toHaveBeenCalledWith('tok', 'direct', '', ['file']);
    for (const file of [undefined, Buffer.from('<svg/>')]) {
      await expect(service.sharePicture(currentUser, fields, file)).rejects.toMatchObject({ statusCode: 422 });
    }
    storageLimit.assertRoom.mockRejectedValueOnce(new ApiError(413, 'MESSENGER_STORAGE_FULL', 'full'));
    await expect(service.sharePicture(currentUser, fields, png)).rejects.toMatchObject({ statusCode: 413 });
    expect(client.uploadFile).toHaveBeenCalledTimes(1);
  });

  it('offers the living channels, the recent talks and the other active users', async () => {
    const { service, client } = setup({ rows: [row(42), row(1, 'bob', 'Борис'), row(2, 'vera', 'Вера')] });
    client.listUsers.mockResolvedValue([
      account(42), account(1, { first_name: 'Борис' }), account(2, { first_name: 'Вера' }), account(3, { first_name: 'Уволен' }),
    ]);
    const channel = (type: string, name: string, last_post_at: number, delete_at = 0) => (
      { id: name, type, name, display_name: name, last_post_at, delete_at });
    client.channels.mockResolvedValue([
      channel('O', 'old', 1), channel('P', 'new', 2), channel('O', 'archived', 3, 1),
      channel('D', 'mm1__mm42', 5), channel('D', 'mm42__mm2', 0), channel('D', 'mm3__mm42', 9),
    ]);
    const answer = await service.recipients(currentUser);
    expect(answer.channels.map(({ name }) => name)).toEqual(['new', 'old']);
    expect(answer.recent).toEqual([{ kind: 'person', id: 'mm1', name: 'Борис' }]);
    expect(answer.people).toEqual([{ kind: 'person', id: 'mm2', name: 'Вера' }]);
  });

  it('remembers whether the chat opens with the list of talks', async () => {
    const { service, client } = setup();
    expect((await service.openSession(currentUser, palette)).sidebar).toBe(true);
    await service.updatePanel(currentUser, { sidebar: false });
    expect(client.savePreferences).toHaveBeenLastCalledWith('mm42', [
      { user_id: 'mm42', category: 'erp_panel', name: 'sidebar', value: 'false' },
    ]);
    client.preference.mockResolvedValueOnce('false');
    expect((await service.openSession(currentUser, palette)).sidebar).toBe(false);
    await expect(service.updatePanel(currentUser, {})).rejects.toMatchObject({ statusCode: 422 });
  });
});

describe('MessengerService — status', () => {
  it('answers about the own account only, and nothing new without an account', async () => {
    const { service, client } = setup();
    Object.assign(client, {
      channels: vi.fn(async () => []), channelMembers: vi.fn(async () => []),
      threads: vi.fn(async () => ({ total_unread_threads: 0, total_unread_mentions: 0, threads: null })),
    });
    await expect(service.status(undefined)).rejects.toMatchObject({ statusCode: 401 });
    client.findUserByEmail.mockResolvedValueOnce(null);
    const nothing = { unread: 0, waiting: 0, last: null };
    expect(await service.status(currentUser)).toEqual(nothing);
    expect(await service.status(currentUser)).toEqual(nothing);
    expect((client as unknown as { channels: unknown }).channels).toHaveBeenCalledWith('mm42', 'team');
  });
});

describe('MessengerService — uploads', () => {
  it('checks the common limit for a signed-in person', async () => {
    const { service, client, storageLimit } = setup();
    await service.admitUpload('tok');
    expect(client.isSignedIn).toHaveBeenCalledWith('tok');
    expect(storageLimit.assertRoom).toHaveBeenCalledTimes(1);
  });

  it('refuses strangers and a full storage; a storage that is away is 503', async () => {
    const { service, client, storageLimit } = setup();
    await expect(service.admitUpload(undefined)).rejects.toMatchObject({ statusCode: 401 });
    client.isSignedIn.mockResolvedValueOnce(false);
    await expect(service.admitUpload('old')).rejects.toMatchObject({ statusCode: 401 });
    expect(storageLimit.assertRoom).not.toHaveBeenCalled();
    storageLimit.assertRoom.mockRejectedValueOnce(new ApiError(413, 'MESSENGER_STORAGE_FULL', 'full'));
    await expect(service.admitUpload('tok')).rejects.toMatchObject({ statusCode: 413 });
    storageLimit.assertRoom.mockRejectedValueOnce(new Error('Storage listing: 500'));
    await expect(service.admitUpload('tok')).rejects.toMatchObject({ statusCode: 503 });
  });

  it('lets everything through without a limit, and nothing while the chat is off', async () => {
    await expect(setup({ unlimited: true }).service.admitUpload(undefined)).resolves.toBeUndefined();
    await expect(setup({ settings: { enabled: false } }).service.admitUpload('tok')).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('MessengerService — accounts', () => {
  it('creates missing accounts, switches off removed users and leaves foreign accounts alone', async () => {
    const { service, client } = setup({ rows: [row(42), row(43, 'bob', 'Боб')] });
    client.listUsers.mockResolvedValue([
      account(42), account(50), account(51, { delete_at: 5 }), account(60, { email: 'erp-service@messenger.invalid' }),
    ]);
    client.findUserByEmail.mockResolvedValue(null);
    await service.sync();
    expect(client.setUserActive.mock.calls).toEqual([['mm50', false]]);
    expect(client.createUser.mock.calls.map(([input]) => input.username)).toEqual(['bob']);
  });

  it('switches a returned user on and follows a new name', async () => {
    const { service, client } = setup();
    client.listUsers.mockResolvedValue([account(42, { delete_at: 5, first_name: 'Старое' })]);
    await service.sync();
    expect(client.setUserActive).toHaveBeenCalledWith('mm42', true);
    expect(client.renameUser).toHaveBeenCalledWith('mm42', 'Алиса');
  });

  it('switches nobody off when the ERP users could not be read', async () => {
    const { service, client, database } = setup();
    client.listUsers.mockResolvedValue([account(42)]);
    database.query.mockRejectedValue(new Error('database away'));
    await expect(service.sync()).rejects.toThrow('database away');
    expect(client.setUserActive).not.toHaveBeenCalled();
  });

  it('goes on when one account fails', async () => {
    const { service, client } = setup({ rows: [row(42), row(43, 'bob', 'Боб')] });
    client.findUserByEmail.mockResolvedValue(null);
    client.createUser.mockRejectedValueOnce(new Error('boom'));
    await service.sync();
    expect(client.createUser).toHaveBeenCalledTimes(2);
  });
});

describe('messengerCookies', () => {
  it('lets the frame of another site keep the session, the token hidden from scripts', () => {
    const [token, userId, csrf] = messengerCookies(session, true);
    for (const cookie of [token, userId, csrf]) expect(cookie).toContain('Max-Age=43200; Secure; SameSite=None; Partitioned');
    expect(token).toMatch(/^MMAUTHTOKEN=tok;.*HttpOnly$/);
    expect(csrf).not.toContain('HttpOnly');
  });
});
