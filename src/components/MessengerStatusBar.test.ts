import { describe, expect, it } from 'vitest';
import { messengerStatusLine } from './MessengerStatusBar';

const last = { postId: 'p', author: 'Марат', channel: 'Снабжение', text: 'Плёнку привезли' };

describe('messengerStatusLine', () => {
  it('says who writes and whether somebody waits', () => {
    expect(messengerStatusLine({ unread: 0, waiting: 0, last: null })).toBe('Новых сообщений нет');
    expect(messengerStatusLine({ unread: 3, waiting: 0, last })).toBe('Новых сообщений: 3 · Снабжение, Марат: Плёнку привезли');
    expect(messengerStatusLine({ unread: 3, waiting: 1, last: { ...last, channel: null } })).toBe('Ждут ответа: 1 · Марат: Плёнку привезли');
  });
});
