import type {
  MattermostChannel,
  MattermostChannelMember,
  MattermostClient,
  MattermostPost,
} from './mattermost.client';

export interface MessengerLastMessage {
  postId: string;
  author: string;
  /** null — a direct message. */
  channel: string | null;
  text: string;
}

export interface MessengerStatus {
  /** New messages, and talks with new replies. */
  unread: number;
  /** Of them those that wait for this person: direct messages and mentions. */
  waiting: number;
  last: MessengerLastMessage | null;
}

type StatusClient = Pick<MattermostClient, 'channels' | 'channelMembers' | 'threads' | 'channelPosts' | 'threadPosts' | 'userName'>;

export const NOTHING_NEW: MessengerStatus = { unread: 0, waiting: 0, last: null };
const TEXT_LENGTH = 200;
/** Several windows of one person ask at the same time. */
const KEEP_MS = 2_000;

/** What is new in the chat for a person, for the status bar of the ERP. */
export class MessengerStatusReader {
  private readonly answers = new Map<string, { at: number; status: Promise<MessengerStatus> }>();
  private readonly messages = new Map<string, { key: string; message: MessengerLastMessage | null }>();
  private readonly names = new Map<string, string>();

  constructor(private readonly client: StatusClient, private readonly now: () => number) {}

  read(accountId: string, teamId: string): Promise<MessengerStatus> {
    const known = this.answers.get(accountId);
    if (known && this.now() - known.at < KEEP_MS) return known.status;
    const status = this.load(accountId, teamId);
    this.answers.set(accountId, { at: this.now(), status });
    status.catch(() => this.answers.delete(accountId));
    return status;
  }

  /** The names come with the regular synchronisation of the accounts. */
  rememberName(accountId: string, name: string): void {
    this.names.set(accountId, name);
  }

  private async load(accountId: string, teamId: string): Promise<MessengerStatus> {
    const [channels, members, threads] = await Promise.all([
      this.client.channels(accountId, teamId),
      this.client.channelMembers(accountId, teamId),
      this.client.threads(accountId, teamId),
    ]);
    const membership = new Map(members.map((member) => [member.channel_id, member]));
    const unread = channels
      .map((channel) => ({ channel, ...unreadIn(channel, membership.get(channel.id)) }))
      .filter(({ messages, mentions }) => messages > 0 || mentions > 0);
    const status = {
      unread: unread.reduce((sum, { messages, mentions }) => sum + Math.max(messages, mentions), threads.total_unread_threads),
      waiting: unread.reduce((sum, { mentions }) => sum + mentions, threads.total_unread_mentions),
    };
    const newest = unread.map(({ channel }) => channel).sort((a, b) => b.last_root_post_at - a.last_root_post_at)[0];
    const thread = threads.total_unread_threads > 0 ? threads.threads?.[0] : undefined;
    if (!newest && !thread) return { ...status, last: null };

    const fromThread = thread !== undefined && thread.last_reply_at > (newest?.last_root_post_at ?? 0);
    const key = fromThread ? `${thread.id}:${thread.last_reply_at}` : `${newest!.id}:${newest!.last_root_post_at}`;
    const known = this.messages.get(accountId);
    if (known?.key === key) return { ...status, last: known.message };

    const posts = fromThread ? await this.client.threadPosts(thread.id) : await this.client.channelPosts(newest!.id);
    const post = posts
      .filter((candidate) => candidate.type === '' && candidate.user_id !== accountId)
      .sort((a, b) => b.create_at - a.create_at)[0];
    const channel = channels.find(({ id }) => id === post?.channel_id);
    const message = post ? {
      postId: post.id,
      author: await this.nameOf(post.user_id),
      channel: channel && channel.type !== 'D' && channel.type !== 'G' ? channel.display_name : null,
      text: plainText(post),
    } : null;
    this.messages.set(accountId, { key, message });
    return { ...status, last: message };
  }

  private async nameOf(accountId: string): Promise<string> {
    const known = this.names.get(accountId);
    if (known) return known;
    const name = await this.client.userName(accountId);
    this.names.set(accountId, name);
    return name;
  }
}

/** The chat shows replies under their first message, so a channel counts the first messages only. */
function unreadIn(channel: MattermostChannel, member: MattermostChannelMember | undefined) {
  if (!member) return { messages: 0, mentions: 0 };
  const muted = member.notify_props?.mark_unread === 'mention';
  return {
    messages: muted ? 0 : Math.max(0, channel.total_msg_count_root - member.msg_count_root),
    mentions: member.mention_count_root,
  };
}

/** One line without the marks of the formatting. */
export function plainText(post: Pick<MattermostPost, 'message' | 'file_ids'>): string {
  const text = post.message
    .replace(/!?\[((?:\\.|[^\]\\])*)\]\([^)\s]*\)/g, '$1')
    .replace(/\\([\\[\]*_~`<>|])/g, '$1')
    .replace(/[*`~]+|^\s*(?:#{1,6}|>)\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return post.file_ids?.length ? 'Файл' : 'Новое сообщение';
  const letters = [...text];
  return letters.length > TEXT_LENGTH ? `${letters.slice(0, TEXT_LENGTH).join('')}…` : text;
}
