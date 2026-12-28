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
    revokeSessions: vi.fn(async () => undefined),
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
    await service.endSessions('42');
    service.onModuleInit();
    for (const call of Object.values(client)) expect(call).not.toHaveBeenCalled();
  });

  it('gives a one-time address on the messenger host', async () => {
    const { service, client } = setup();
    const { url } = await service.openSession(currentUser, palette);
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

  it('ends the chat sessions on ERP sign-out and never rejects', async () => {
    const { service, client } = setup();
    await service.endSessions('42');
    expect(client.revokeSessions).toHaveBeenCalledWith('mm42');
    client.findUserByEmail.mockRejectedValue(new Error('away'));
    await expect(service.endSessions('42')).resolves.toBeUndefined();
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
