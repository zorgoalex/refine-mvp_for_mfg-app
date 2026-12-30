import { z } from 'zod';
import type { MattermostChannel } from './mattermost.client';

export interface MessengerRecipient {
  kind: 'channel' | 'person';
  id: string;
  name: string;
}

export interface MessengerRecipients {
  /** Channels of the sender, the last used first. */
  channels: MessengerRecipient[];
  /** People the sender wrote with lately. */
  recent: MessengerRecipient[];
  /** Everybody else in the chat, by name. */
  people: MessengerRecipient[];
}

const RECENT_PEOPLE = 5;
const id = z.string().regex(/^[a-z0-9]{26}$/);

export const messengerShareSchema = z.object({
  to: z.object({ kind: z.enum(['channel', 'person']), id }).strict(),
  message: z.string().trim().min(1).max(4000),
}).strict();

/** The text fields beside a picture; the text itself may be missing. */
export const messengerSharePictureSchema = z.object({
  kind: z.enum(['channel', 'person']),
  id,
  message: z.string().trim().max(4000).default(''),
}).strict().transform(({ kind, id: to, message }) => ({ to: { kind, id: to }, message }));

/** Told by the first bytes: the browser may call the file anything. */
export function pictureExtension(file: Buffer): 'png' | 'jpg' | null {
  if (file.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'png';
  if (file.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpg';
  return null;
}

/** Whom a person can write to. `people` — the accounts of the active ERP users. */
export function messengerRecipients(
  accountId: string,
  channels: readonly MattermostChannel[],
  people: ReadonlyMap<string, string>,
): MessengerRecipients {
  const living = channels.filter((channel) => channel.delete_at === 0).sort((a, b) => b.last_post_at - a.last_post_at);
  const recentIds = living
    .filter((channel) => channel.type === 'D' && channel.last_post_at > 0)
    .map((channel) => channel.name.split('__').find((part) => part !== accountId))
    .filter((other): other is string => other !== undefined && people.has(other))
    .slice(0, RECENT_PEOPLE);
  const person = (other: string): MessengerRecipient => ({ kind: 'person', id: other, name: people.get(other)! });
  return {
    channels: living
      .filter((channel) => channel.type === 'O' || channel.type === 'P')
      .map((channel) => ({ kind: 'channel', id: channel.id, name: channel.display_name })),
    recent: recentIds.map(person),
    people: [...people.keys()]
      .filter((other) => other !== accountId && !recentIds.includes(other))
      .map(person)
      .sort((a, b) => a.name.localeCompare(b.name, 'ru')),
  };
}
