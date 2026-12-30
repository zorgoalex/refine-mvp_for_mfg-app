import { randomBytes } from 'node:crypto';
import { Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { z } from 'zod';
import { ApiError } from '../../common/errors/api-error';
import type { DatabaseService } from '../../database/database.service';
import type { CurrentUser } from '../../permissions/current-user';
import type { RateLimitService } from '../../rate-limit/rate-limit.service';
import { AUTH_USER_FULL_NAME_SQL } from '../auth/adapters/pg-auth-user-repository';
import { MattermostApiError, type MattermostClient, type MattermostSession, type MattermostUser } from './mattermost.client';
import { MESSENGER_FILES } from './messenger-files';
import {
  type ErpMessengerUser,
  erpUserIdFromEmail,
  fallbackUsername,
  messengerDisplayName,
  messengerEmail,
  messengerPassword,
  messengerUsername,
} from './messenger-identity';
import { type MessengerRecipients, messengerRecipients, messengerSharePictureSchema, messengerShareSchema, pictureExtension } from './messenger-share';
import { type MessengerStatus, MessengerStatusReader, NOTHING_NEW } from './messenger-status';
import type { MessengerStorageLimit } from './messenger-storage-limit';
import { mattermostTheme, type MessengerPalette, messengerPaletteSchema } from './messenger-theme';

export interface MessengerSettings {
  enabled: boolean;
  publicUrl: string | undefined;
  team: string;
  userSecret: string | undefined;
  /** AUTH_SESSION_TTL_SECONDS: an ERP session lives until the earlier of its expires_at and created_at + this. */
  sessionTtlSeconds: number;
}

type MessengerDatabase = Pick<DatabaseService, 'query'>;
type UserRow = { user_id: string | number; username: string; full_name: string | null } & QueryResultRow;

const ENTRY_CODE_TTL_MS = 30_000;
/** A chat session with less than this left is not handed out again. */
const SESSION_RESERVE_MS = 60 * 60_000;
/** Kept with the account in the messenger, so the choice follows the person to another computer. */
const SIDEBAR_PREFERENCE = { category: 'erp_panel', name: 'sidebar' };
const panelSchema = z.object({ sidebar: z.boolean() }).strict();
const SYNC_INTERVAL_MS = 5 * 60_000;
export const MESSENGER_ENTRY_PATH = '/erp-enter';

export interface MessengerEntry {
  /** A one-time address: the chat opens on the last talk, which counts as read. */
  url: string;
  /** The same entry for a chat started ahead, which nobody looks at yet: it stops at a page without messages. */
  quietUrl: string;
  sidebar: boolean;
}

const ACTIVE_USERS_SQL = `SELECT u.user_id, u.username, ${AUTH_USER_FULL_NAME_SQL} AS full_name
   FROM users u LEFT JOIN employees e ON e.employee_id = u.employee_id
  WHERE u.is_active AND NOT u.is_service_account`;

/**
 * «Чат»: Mattermost inside the ERP, signed in with the ERP account. The messenger keeps ordinary accounts whose
 * address and password are derived from the ERP user id and a secret of this backend, so nothing is stored here.
 *
 * Entry: the signed-in user asks for a session → the backend signs in to the messenger for them and answers with a
 * one-time address on the messenger host → the frame opens it, and that same backend sets the messenger's cookies there.
 * The codes live in the memory of the process: one is spent within a second, after a restart the page asks again.
 *
 * One ERP session has one chat session, so an ERP sign-out ends the chat in that browser and nowhere else. Which is
 * whose is also kept in memory only.
 */
export class MessengerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MessengerService.name);
  private readonly entries = new Map<string, { session: MattermostSession; expiresAt: number }>();
  private readonly sessions = new Map<string, { session: MattermostSession; expiresAt: number }>();
  private readonly startedAt: number;
  private readonly accountIds = new Map<number, string>();
  /** The accounts of the active ERP users and their names. */
  private people: ReadonlyMap<string, string> = new Map();
  private readonly statusReader: MessengerStatusReader;
  private teamId: Promise<string> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private syncing: Promise<void> | null = null;

  constructor(
    private readonly database: MessengerDatabase,
    private readonly rateLimits: Pick<RateLimitService, 'assertAllowed'>,
    private readonly client: MattermostClient,
    private readonly settings: MessengerSettings,
    private readonly storageLimit: Pick<MessengerStorageLimit, 'assertRoom'> | null = null,
    private readonly now: () => number = Date.now,
  ) {
    this.startedAt = now();
    this.statusReader = new MessengerStatusReader(client, now);
  }

  onModuleInit(): void {
    if (!this.settings.enabled) return;
    void this.syncQuietly();
    this.timer = setInterval(() => { void this.syncQuietly(); }, SYNC_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async openSession(currentUser: CurrentUser | undefined, body: unknown): Promise<MessengerEntry> {
    const user = this.requireUser(currentUser);
    const palette = this.palette(body);
    await this.limit('messenger_session', user.id, 20);
    const erpUser = await this.loadSignedInUser(user);

    const { session, sidebar } = await this.available(async () => {
      const account = await this.ensureAccount(erpUser);
      const [choice] = await Promise.all([
        this.client.preference(account.id, SIDEBAR_PREFERENCE.category, SIDEBAR_PREFERENCE.name),
        this.saveLook(account.id, palette, true),
      ]);
      return { session: await this.sessionOf(user.sessionId!, erpUser.id, account.id), sidebar: choice !== 'false' };
    });

    this.dropExpiredEntries();
    const code = randomBytes(32).toString('base64url');
    this.entries.set(code, { session, expiresAt: this.now() + ENTRY_CODE_TTL_MS });
    const url = new URL(MESSENGER_ENTRY_PATH, this.publicUrl());
    url.searchParams.set('code', code);
    const quietUrl = new URL(url);
    quietUrl.searchParams.set('quiet', '1');
    return { url: url.toString(), quietUrl: quietUrl.toString(), sidebar };
  }

  /** The ERP theme was switched while the chat is open: the messenger repaints its open pages by itself. */
  async updateLook(currentUser: CurrentUser | undefined, body: unknown): Promise<void> {
    const user = this.requireUser(currentUser);
    const palette = this.palette(body);
    await this.limit('messenger_look', user.id, 30);
    await this.available(async () => {
      const account = await this.client.findUserByEmail(messengerEmail(this.secret(), Number(user.id)));
      if (account) await this.saveLook(account.id, palette, false);
    });
  }

  /** Whether the chat over a screen opens with the list of talks. */
  async updatePanel(currentUser: CurrentUser | undefined, body: unknown): Promise<void> {
    const user = this.requireUser(currentUser);
    const parsed = panelSchema.safeParse(body);
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Неверные настройки чата');
    await this.limit('messenger_panel', user.id, 30);
    await this.available(async () => {
      const accountId = await this.accountIdOf(user);
      if (!accountId) return;
      await this.client.savePreferences(accountId, [
        { user_id: accountId, ...SIDEBAR_PREFERENCE, value: String(parsed.data.sidebar) },
      ]);
    });
  }

  /** What an ERP page may fetch ahead, before the chat is opened there for the first time. */
  files(currentUser: CurrentUser | undefined): { urls: string[] } {
    this.requireUser(currentUser);
    return { urls: MESSENGER_FILES.map((name) => new URL(`/static/${name}`, this.publicUrl()).toString()) };
  }

  /** What is new in the chat for the status bar. Asked every few seconds by every open ERP page, so it stays light. */
  async status(currentUser: CurrentUser | undefined): Promise<MessengerStatus> {
    const user = this.requireUser(currentUser);
    return this.available(async () => {
      const accountId = await this.accountIdOf(user);
      if (!accountId) return NOTHING_NEW;
      return this.statusReader.read(accountId, await this.resolveTeamId());
    });
  }

  async recipients(currentUser: CurrentUser | undefined): Promise<MessengerRecipients> {
    const user = this.requireUser(currentUser);
    return this.available(async () => {
      if (this.people.size === 0) await this.sync();
      const accountId = await this.accountIdOf(user);
      if (!accountId) return { channels: [], recent: [], people: [] };
      return messengerRecipients(accountId, await this.client.channels(accountId, await this.resolveTeamId()), this.people);
    });
  }

  /** A message from an ERP screen, written by the user themself: the messenger checks their rights. */
  async share(currentUser: CurrentUser | undefined, body: unknown): Promise<{ postId: string }> {
    const user = this.requireUser(currentUser);
    const parsed = messengerShareSchema.safeParse(body);
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Выберите получателя и проверьте текст сообщения');
    return this.write(user, parsed.data);
  }

  /** The same with a picture, such as a screenshot of an ERP page. It counts towards the limit of the attachments. */
  async sharePicture(currentUser: CurrentUser | undefined, body: unknown, file: Buffer | undefined): Promise<{ postId: string }> {
    const user = this.requireUser(currentUser);
    const parsed = messengerSharePictureSchema.safeParse(body);
    const extension = file && pictureExtension(file);
    if (!parsed.success || !extension) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'Выберите получателя и приложите картинку PNG или JPEG');
    }
    return this.write(user, parsed.data, { name: `screenshot.${extension}`, file });
  }

  private async write(
    user: CurrentUser,
    { to, message }: { to: { kind: 'channel' | 'person'; id: string }; message: string },
    picture?: { name: string; file: Buffer },
  ): Promise<{ postId: string }> {
    await this.limit('messenger_share', user.id, 20);
    const erpUser = await this.loadSignedInUser(user);
    return this.available(async () => {
      // the proxy, which asks for it otherwise, is not on this way
      if (picture) await this.storageLimit?.assertRoom();
      const account = await this.ensureAccount(erpUser);
      const { token } = await this.sessionOf(user.sessionId!, erpUser.id, account.id);
      try {
        const channelId = to.kind === 'channel' ? to.id : await this.client.directChannel(token, [account.id, to.id]);
        const files = picture && [await this.client.uploadFile(token, channelId, picture.name, picture.file)];
        return { postId: (await this.client.post(token, channelId, message, files)).id };
      } catch (error) {
        if (!(error instanceof MattermostApiError) || ![400, 403, 404].includes(error.status)) throw error;
        throw new ApiError(422, 'MESSENGER_RECIPIENT_REFUSED', 'Этому получателю написать нельзя. Выберите другого.');
      }
    });
  }

  /** The one-time code → the messenger session, only on the messenger host. */
  enter(host: string | undefined, code: unknown): MattermostSession | null {
    this.assertMessengerHost(host);
    if (typeof code !== 'string') return null;
    const entry = this.entries.get(code);
    this.entries.delete(code);
    return entry && entry.expiresAt > this.now() ? entry.session : null;
  }

  /** A page of the chat without messages: opening it marks nothing as read. */
  quietPath(): string {
    return `/${this.settings.team}/drafts`;
  }

  assertMessengerHost(host: string | undefined): void {
    this.assertEnabled();
    if (host !== this.publicUrl().host) throw notFound();
  }

  /** The proxy asks before it lets an upload through to the messenger. Answers only people signed in to the chat. */
  async admitUpload(sessionToken: string | undefined): Promise<void> {
    this.assertEnabled();
    if (!this.storageLimit) return;
    await this.available(async () => {
      if (!sessionToken || !await this.client.isSignedIn(sessionToken)) {
        throw new ApiError(401, 'AUTH_REQUIRED', 'Сеанс чата завершён. Откройте чат из ERP ещё раз.');
      }
      await this.storageLimit!.assertRoom();
    });
  }

  isSecure(): boolean {
    return this.publicUrl().protocol === 'https:';
  }

  /**
   * ERP sign-out ends the chat of the same ERP session. Chat sessions older than this process belong to nobody knows
   * which ERP session: they end too, and where the ERP is still open the chat signs in again by itself.
   * Never fails the sign-out; the chat session also ends by its own lifetime.
   */
  async endSession(user: Pick<CurrentUser, 'id' | 'sessionId'>): Promise<void> {
    if (!this.settings.enabled) return;
    const own = this.sessions.get(user.sessionId ?? '');
    this.sessions.delete(user.sessionId ?? '');
    try {
      if (own) await this.client.logout(own.session.token);
      const account = await this.client.findUserByEmail(messengerEmail(this.secret(), Number(user.id)));
      if (!account) return;
      for (const session of await this.client.sessions(account.id)) {
        if (session.create_at < this.startedAt) await this.client.revokeSession(account.id, session.id);
      }
    } catch (error) {
      this.logger.warn(`Chat session was not ended on ERP sign-out: ${describe(error)}`);
    }
  }

  /**
   * Brings the accounts of the messenger to the ERP users: everyone can be written to before they first open the chat,
   * a switched-off ERP user loses the chat within SYNC_INTERVAL_MS. Accounts not created by the ERP are left alone.
   */
  sync(): Promise<void> {
    this.syncing ??= this.runSync().finally(() => { this.syncing = null; });
    return this.syncing;
  }

  private async runSync(): Promise<void> {
    // the accounts first: a user created in between is then not taken for a removed one
    const accounts = new Map<number, MattermostUser>();
    for (const account of await this.client.listUsers()) {
      const erpId = erpUserIdFromEmail(account.email);
      if (erpId === null) continue;
      accounts.set(erpId, account);
      this.accountIds.set(erpId, account.id);
      if (account.first_name) this.statusReader.rememberName(account.id, account.first_name);
    }
    const active = new Map((await this.database.query<UserRow>(ACTIVE_USERS_SQL)).rows
      .map((row) => [Number(row.user_id), erpUserFromRow(row)] as const));

    this.people = new Map([...accounts]
      .filter(([erpId, account]) => active.has(erpId) && account.delete_at === 0)
      .map(([erpId, account]) => [account.id, messengerDisplayName(active.get(erpId)!)]));

    for (const [erpId, account] of accounts) {
      if (!active.has(erpId) && account.delete_at === 0) await this.client.setUserActive(account.id, false);
    }
    for (const [erpId, user] of active) {
      const account = accounts.get(erpId);
      if (account && account.delete_at === 0 && account.first_name === messengerDisplayName(user)) continue;
      try {
        await this.ensureAccount(user, account);
      } catch (error) {
        this.logger.warn(`Chat account of ERP user ${erpId} was not prepared: ${describe(error)}`);
      }
    }
  }

  private async accountIdOf(user: CurrentUser): Promise<string | undefined> {
    const accountId = this.accountIds.get(Number(user.id))
      ?? (await this.client.findUserByEmail(messengerEmail(this.secret(), Number(user.id))))?.id;
    if (accountId) this.accountIds.set(Number(user.id), accountId);
    return accountId;
  }

  private async syncQuietly(): Promise<void> {
    try {
      await this.sync();
    } catch (error) {
      this.logger.warn(`Chat accounts were not synchronised: ${describe(error)}`);
    }
  }

  private async ensureAccount(user: ErpMessengerUser, known?: MattermostUser): Promise<MattermostUser> {
    const email = messengerEmail(this.secret(), user.id);
    const name = messengerDisplayName(user);
    const account = known ?? await this.client.findUserByEmail(email) ?? await this.createAccount(user, email, name);
    if (account.delete_at !== 0) await this.client.setUserActive(account.id, true);
    if (account.first_name !== name) await this.client.renameUser(account.id, name);
    await this.client.addTeamMember(await this.resolveTeamId(), account.id);
    return account;
  }

  private async createAccount(user: ErpMessengerUser, email: string, name: string): Promise<MattermostUser> {
    const create = (username: string) => this.client.createUser({
      username, email, password: messengerPassword(this.secret(), user.id), first_name: name,
    });
    try {
      return await create(messengerUsername(user));
    } catch (error) {
      if (!(error instanceof MattermostApiError) || error.status !== 400) throw error;
      // created by a parallel request, or the name is taken by an account of another origin
      return await this.client.findUserByEmail(email) ?? await create(fallbackUsername(user.id));
    }
  }

  /** Two tabs of one browser share the cookies of the chat, hence its session as well. */
  private async sessionOf(erpSessionId: string, erpUserId: number, accountId: string): Promise<MattermostSession> {
    const known = this.sessions.get(erpSessionId);
    if (known && known.expiresAt - this.now() > SESSION_RESERVE_MS && await this.client.isSignedIn(known.session.token)) {
      return { ...known.session, maxAgeSeconds: Math.floor((known.expiresAt - this.now()) / 1000) };
    }
    const session = await this.signIn(erpUserId, accountId);
    for (const [id, entry] of this.sessions) if (entry.expiresAt <= this.now()) this.sessions.delete(id);
    this.sessions.set(erpSessionId, { session, expiresAt: this.now() + session.maxAgeSeconds * 1000 });
    return session;
  }

  private async signIn(erpUserId: number, accountId: string): Promise<MattermostSession> {
    const email = messengerEmail(this.secret(), erpUserId);
    const password = messengerPassword(this.secret(), erpUserId);
    try {
      return await this.client.login(email, password);
    } catch (error) {
      if (!(error instanceof MattermostApiError) || error.status !== 401) throw error;
      // the password was changed by an administrator, or wrong attempts locked the account: setting it clears both
      await this.client.setPassword(accountId, password);
      return this.client.login(email, password);
    }
  }

  private async saveLook(accountId: string, palette: MessengerPalette, withDefaults: boolean): Promise<void> {
    const preference = (category: string, name: string, value: string) => ({ user_id: accountId, category, name, value });
    await this.client.savePreferences(accountId, [
      preference('theme', '', JSON.stringify(mattermostTheme(palette))),
      ...(withDefaults ? [
        preference('display_settings', 'name_format', 'full_name'),
        preference('display_settings', 'use_military_time', 'true'),
      ] : []),
    ]);
  }

  private resolveTeamId(): Promise<string> {
    this.teamId ??= this.client.teamIdByName(this.settings.team).catch((error: unknown) => {
      this.teamId = null;
      throw error;
    });
    return this.teamId;
  }

  /** The access token may outlive the session: the session and the user are checked in the database. */
  private async loadSignedInUser(user: CurrentUser): Promise<ErpMessengerUser> {
    const result = await this.database.query<UserRow>(
      `${ACTIVE_USERS_SQL} AND u.user_id = $1
         AND EXISTS (SELECT 1 FROM auth_sessions s
                      WHERE s.session_id::text = $2 AND s.user_id = u.user_id AND s.status = 'active' AND s.revoked_at IS NULL
                        AND least(s.expires_at, s.created_at + ($3::int * interval '1 second')) > now())`,
      [Number(user.id), user.sessionId ?? '', this.settings.sessionTtlSeconds],
    );
    const row = result.rows[0];
    if (!row) throw new ApiError(403, 'MESSENGER_ACCESS_DENIED', 'Чат недоступен: войдите в ERP заново');
    return erpUserFromRow(row);
  }

  private async available<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      this.logger.error(`Messenger request failed: ${describe(error)}`);
      throw new ApiError(503, 'MESSENGER_UNAVAILABLE', 'Чат временно недоступен');
    }
  }

  private limit(feature: string, userId: string, maxRequests: number): Promise<void> {
    return this.rateLimits.assertAllowed({ rule: { feature, maxRequests, windowMs: 60_000 }, subject: { route: feature, userId } });
  }

  private palette(body: unknown): MessengerPalette {
    const parsed = messengerPaletteSchema.safeParse(body);
    if (!parsed.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Неверные цвета оформления чата');
    return parsed.data;
  }

  private requireUser(user: CurrentUser | undefined): CurrentUser {
    this.assertEnabled();
    if (!user) throw new ApiError(401, 'AUTH_REQUIRED', 'Authentication required');
    return user;
  }

  private assertEnabled(): void {
    if (!this.settings.enabled) throw notFound();
  }

  private publicUrl(): URL {
    return new URL(this.settings.publicUrl!);
  }

  private secret(): string {
    return this.settings.userSecret!;
  }

  private dropExpiredEntries(): void {
    for (const [code, entry] of this.entries) if (entry.expiresAt <= this.now()) this.entries.delete(code);
  }
}

function erpUserFromRow(row: UserRow): ErpMessengerUser {
  return { id: Number(row.user_id), username: row.username, fullName: row.full_name };
}

function notFound(): ApiError {
  return new ApiError(404, 'NOT_FOUND', 'Not found');
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
