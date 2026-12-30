export interface MattermostUser {
  id: string;
  username: string;
  email: string;
  first_name: string;
  delete_at: number;
}

export interface MattermostSession {
  userId: string;
  token: string;
  csrf: string;
  maxAgeSeconds: number;
}

export interface MattermostPreference {
  user_id: string;
  category: string;
  name: string;
  value: string;
}

export interface MattermostChannel {
  id: string;
  /** O and P — channels, D and G — direct messages. */
  type: string;
  /** Of a direct message: the ids of the two people, `a__b`. */
  name: string;
  display_name: string;
  total_msg_count_root: number;
  last_root_post_at: number;
  last_post_at: number;
  delete_at: number;
}

export interface MattermostChannelMember {
  channel_id: string;
  msg_count_root: number;
  mention_count_root: number;
  notify_props?: { mark_unread?: string };
}

export interface MattermostThreads {
  total_unread_threads: number;
  total_unread_mentions: number;
  threads: { id: string; last_reply_at: number }[] | null;
}

export interface MattermostPost {
  id: string;
  user_id: string;
  channel_id: string;
  create_at: number;
  message: string;
  /** Empty for what people write; the messenger's own notes have a type. */
  type: string;
  file_ids?: string[];
}

export interface MattermostClientOptions {
  baseUrl: string;
  adminToken: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** An answer of the messenger other than 2xx. `code` is its error id; the body may hold personal data and is dropped. */
export class MattermostApiError extends Error {
  constructor(readonly status: number, readonly code: string, operation: string) {
    super(`Mattermost ${operation}: ${status} ${code}`);
  }
}

const PAGE_SIZE = 200;
/** The messenger answers after the file is in the storage and its preview is made. */
const UPLOAD_TIMEOUT_MS = 30_000;
/** The sign-in sets cookies only for a request of a web page. */
const WEB_PAGE = { 'X-Requested-With': 'XMLHttpRequest' };

/** The few calls of the Mattermost REST API v4 the ERP needs. */
export class MattermostClient {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: MattermostClientOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  async findUserByEmail(email: string): Promise<MattermostUser | null> {
    try {
      return await this.json<MattermostUser>('GET', `/users/email/${encodeURIComponent(email)}`);
    } catch (error) {
      if (error instanceof MattermostApiError && error.status === 404) return null;
      throw error;
    }
  }

  async listUsers(): Promise<MattermostUser[]> {
    const users: MattermostUser[] = [];
    for (let page = 0; ; page += 1) {
      const batch = await this.json<MattermostUser[]>('GET', `/users?page=${page}&per_page=${PAGE_SIZE}`);
      users.push(...batch);
      if (batch.length < PAGE_SIZE) return users;
    }
  }

  createUser(input: { username: string; email: string; password: string; first_name: string }): Promise<MattermostUser> {
    return this.json<MattermostUser>('POST', '/users', { ...input, locale: 'ru' });
  }

  async renameUser(userId: string, firstName: string): Promise<void> {
    await this.send('PUT', `/users/${userId}/patch`, { first_name: firstName, last_name: '' });
  }

  /** Switching off also ends every session of the user. */
  async setUserActive(userId: string, active: boolean): Promise<void> {
    await this.send('PUT', `/users/${userId}/active`, { active });
  }

  async setPassword(userId: string, password: string): Promise<void> {
    await this.send('PUT', `/users/${userId}/password`, { new_password: password });
  }

  async teamIdByName(name: string): Promise<string> {
    return (await this.json<{ id: string }>('GET', `/teams/name/${encodeURIComponent(name)}`)).id;
  }

  /** Already a member — the messenger answers success as well. */
  async addTeamMember(teamId: string, userId: string): Promise<void> {
    await this.send('POST', `/teams/${teamId}/members`, { team_id: teamId, user_id: userId });
  }

  async savePreferences(userId: string, preferences: MattermostPreference[]): Promise<void> {
    await this.send('PUT', `/users/${userId}/preferences`, preferences);
  }

  /** null — never saved. */
  async preference(userId: string, category: string, name: string): Promise<string | null> {
    try {
      // the whole category: asked by name, a missing one answers 400 like any other failure
      const saved = await this.json<MattermostPreference[]>('GET', `/users/${userId}/preferences/${category}`);
      return saved.find((preference) => preference.name === name)?.value ?? null;
    } catch (error) {
      if (error instanceof MattermostApiError && error.status === 404) return null;
      throw error;
    }
  }

  channels(userId: string, teamId: string): Promise<MattermostChannel[]> {
    return this.json('GET', `/users/${userId}/teams/${teamId}/channels`);
  }

  channelMembers(userId: string, teamId: string): Promise<MattermostChannelMember[]> {
    return this.json('GET', `/users/${userId}/teams/${teamId}/channels/members`);
  }

  /** The totals and the talk with the newest unread reply. */
  threads(userId: string, teamId: string): Promise<MattermostThreads> {
    return this.json('GET', `/users/${userId}/teams/${teamId}/threads?unread=true&per_page=1`);
  }

  async channelPosts(channelId: string): Promise<MattermostPost[]> {
    return posts(await this.json('GET', `/channels/${channelId}/posts?per_page=10`));
  }

  async threadPosts(rootId: string): Promise<MattermostPost[]> {
    return posts(await this.json('GET', `/posts/${rootId}/thread`));
  }

  async userName(userId: string): Promise<string> {
    const user = await this.json<MattermostUser>('GET', `/users/${userId}`);
    return user.first_name || user.username;
  }

  /** The talk of two people; made when they have none yet. */
  async directChannel(sessionToken: string, userIds: [string, string]): Promise<string> {
    const response = await this.send('POST', '/channels/direct', userIds, { Authorization: `Bearer ${sessionToken}` });
    return (await response.json() as { id: string }).id;
  }

  /** A file for a message of this channel that is about to be written. */
  async uploadFile(sessionToken: string, channelId: string, name: string, file: Buffer): Promise<string> {
    const form = new FormData();
    form.append('channel_id', channelId);
    form.append('files', new Blob([new Uint8Array(file)]), name);
    const response = await this.send('POST', '/files', form, { Authorization: `Bearer ${sessionToken}` });
    return (await response.json() as { file_infos: [{ id: string }] }).file_infos[0].id;
  }

  /** Written by the owner of the session, within their rights. */
  async post(sessionToken: string, channelId: string, message: string, fileIds?: string[]): Promise<{ id: string }> {
    const body = { channel_id: channelId, message, ...(fileIds ? { file_ids: fileIds } : {}) };
    const response = await this.send('POST', '/posts', body, { Authorization: `Bearer ${sessionToken}` });
    return await response.json() as { id: string };
  }

  /** Whether the token belongs to a living session of the messenger. */
  async isSignedIn(sessionToken: string): Promise<boolean> {
    try {
      await this.send('GET', '/users/me', undefined, { Authorization: `Bearer ${sessionToken}` });
      return true;
    } catch (error) {
      if (error instanceof MattermostApiError && error.status === 401) return false;
      throw error;
    }
  }

  /** Ends the session of this token alone. */
  async logout(sessionToken: string): Promise<void> {
    await this.send('POST', '/users/logout', undefined, { Authorization: `Bearer ${sessionToken}` });
  }

  sessions(userId: string): Promise<{ id: string; create_at: number }[]> {
    return this.json('GET', `/users/${userId}/sessions`);
  }

  async revokeSession(userId: string, sessionId: string): Promise<void> {
    await this.send('POST', `/users/${userId}/sessions/revoke`, { session_id: sessionId });
  }

  /** An ordinary web session: the same three values the messenger gives a browser after its own sign-in form. */
  async login(email: string, password: string): Promise<MattermostSession> {
    const response = await this.send('POST', '/users/login', { login_id: email, password }, WEB_PAGE);
    const cookies = new Map(response.headers.getSetCookie().map((line) => {
      const [pair = ''] = line.split(';');
      const separator = pair.indexOf('=');
      return [pair.slice(0, separator), { value: pair.slice(separator + 1), line }] as const;
    }));
    const token = cookies.get('MMAUTHTOKEN');
    const userId = cookies.get('MMUSERID');
    const csrf = cookies.get('MMCSRF');
    const maxAge = /;\s*max-age=(\d+)/i.exec(token?.line ?? '');
    if (!token?.value || !userId?.value || !csrf?.value || !maxAge) {
      throw new MattermostApiError(502, 'session_cookies_missing', 'POST /users/login');
    }
    return { token: token.value, userId: userId.value, csrf: csrf.value, maxAgeSeconds: Number(maxAge[1]) };
  }

  private async json<T>(method: string, path: string, body?: unknown): Promise<T> {
    return await (await this.send(method, path, body)).json() as T;
  }

  private async send(
    method: string,
    path: string,
    body?: unknown,
    identity: Record<string, string> = { Authorization: `Bearer ${this.options.adminToken}` },
  ): Promise<Response> {
    // a form names its own type, with the boundary of its parts
    const form = body instanceof FormData ? body : null;
    const response = await this.fetchImpl(`${this.options.baseUrl.replace(/\/+$/, '')}/api/v4${path}`, {
      method,
      headers: form ? identity : { 'Content-Type': 'application/json', ...identity },
      body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
      signal: AbortSignal.timeout(form ? UPLOAD_TIMEOUT_MS : this.timeoutMs),
    });
    if (!response.ok) {
      const answer = await response.json().catch(() => null) as { id?: unknown } | null;
      // the path without ids and addresses: the message goes to the log
      const operation = `${method} ${path.split('?')[0]!.split('/').slice(0, 2).join('/')}`;
      throw new MattermostApiError(response.status, typeof answer?.id === 'string' ? answer.id : 'unknown', operation);
    }
    return response;
  }
}

function posts(list: { posts: Record<string, MattermostPost> | null }): MattermostPost[] {
  return Object.values(list.posts ?? {});
}
