import { describe, expect, it, vi } from 'vitest';
import { MessengerStatusReader, plainText } from './messenger-status';

const channel = (id: string, type: string, total: number, at: number, name = '') => ({
  id, type, display_name: name, total_msg_count_root: total, last_root_post_at: at,
});
const member = (channel_id: string, read: number, mentions = 0, mark_unread = 'all') => ({
  channel_id, msg_count_root: read, mention_count_root: mentions, notify_props: { mark_unread },
});
const post = (channel_id: string, user_id: string, message: string, create_at = 1, type = '') => ({
  id: `post-${message}`, channel_id, user_id, message, create_at, type,
});

function setup() {
  const clock = { now: 1_000 };
  const client = {
    channels: vi.fn(async () => [channel('supply', 'O', 5, 10, 'Снабжение'), channel('direct', 'D', 2, 20), channel('muted', 'O', 9, 30, 'Тихий')]),
    channelMembers: vi.fn(async () => [member('supply', 2), member('direct', 0, 2), member('muted', 0, 0, 'mention')]),
    threads: vi.fn(async () => ({ total_unread_threads: 0, total_unread_mentions: 0, threads: [] as { id: string; last_reply_at: number }[] })),
    channelPosts: vi.fn(async (id: string) => [post(id, 'marat', 'Привет', 1), post(id, 'marat', 'Готово?', 2), post(id, 'me', 'Да', 3), post(id, 'marat', 'вошёл', 4, 'system_join_channel')]),
    threadPosts: vi.fn(async () => [post('supply', 'marat', 'Ответ', 5)]),
    userName: vi.fn(async () => 'Марат'),
  };
  return { client, clock, reader: new MessengerStatusReader(client, () => clock.now) };
}

describe('MessengerStatusReader', () => {
  it('counts new messages, those that wait for the person, and shows the newest of another person', async () => {
    const { reader } = setup();
    expect(await reader.read('me', 'team')).toEqual({
      unread: 5, waiting: 2, last: { postId: 'post-Готово?', author: 'Марат', channel: null, text: 'Готово?' },
    });
  });

  it('shows a newer reply in a talk', async () => {
    const { reader, client } = setup();
    client.threads.mockResolvedValue({ total_unread_threads: 1, total_unread_mentions: 1, threads: [{ id: 'root', last_reply_at: 40 }] });
    expect(await reader.read('me', 'team')).toMatchObject({ unread: 6, waiting: 3, last: { channel: 'Снабжение', text: 'Ответ' } });
    expect(client.threadPosts).toHaveBeenCalledWith('root');
  });

  it('asks the messenger once for windows opened together, and for a message only when it changes', async () => {
    const { reader, client, clock } = setup();
    await Promise.all([reader.read('me', 'team'), reader.read('me', 'team')]);
    expect(client.channels).toHaveBeenCalledTimes(1);
    clock.now += 15_000;
    await reader.read('me', 'team');
    expect(client.channels).toHaveBeenCalledTimes(2);
    expect(client.channelPosts).toHaveBeenCalledTimes(1);
    expect(client.userName).toHaveBeenCalledTimes(1);
  });

  it('does not keep a failure', async () => {
    const { reader, client } = setup();
    client.channels.mockRejectedValueOnce(new Error('away'));
    await expect(reader.read('me', 'team')).rejects.toThrow('away');
    await expect(reader.read('me', 'team')).resolves.toMatchObject({ unread: 5 });
  });
});

describe('plainText', () => {
  it('makes one line without the marks', () => {
    expect(plainText({ message: '**Срочно**\n> см. [Заказ \\[3087\\]](https://erp.test/orders/show/5)' })).toBe('Срочно см. Заказ [3087]');
    expect(plainText({ message: '', file_ids: ['f'] })).toBe('Файл');
    expect([...plainText({ message: '😀'.repeat(300) })]).toHaveLength(201);
  });
});
