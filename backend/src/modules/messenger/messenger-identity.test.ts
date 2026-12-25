import { describe, expect, it } from 'vitest';
import {
  erpUserIdFromEmail, messengerDisplayName, messengerEmail, messengerPassword, messengerUsername,
} from './messenger-identity';

const SECRET = 's'.repeat(40);
const user = (username: string, fullName: string | null = null, id = 7) => ({ id, username, fullName });

describe('messenger identity', () => {
  it('reads the ERP id back from the generated address only', () => {
    const email = messengerEmail(SECRET, 42);
    expect(email).toMatch(/^erp-42-[0-9a-f]{24}@messenger\.invalid$/);
    expect(erpUserIdFromEmail(email)).toBe(42);
    for (const foreign of ['erp-service@messenger.invalid', 'erp-42@messenger.invalid', `x${email}`, `${email}.kz`]) {
      expect(erpUserIdFromEmail(foreign)).toBeNull();
    }
  });

  it('derives different values for every user, purpose and secret', () => {
    expect(messengerPassword(SECRET, 1)).toBe(messengerPassword(SECRET, 1));
    expect(messengerPassword(SECRET, 1)).not.toBe(messengerPassword(SECRET, 2));
    expect(messengerPassword(SECRET, 1)).not.toBe(messengerPassword('t'.repeat(40), 1));
    const tail = messengerEmail(SECRET, 1).split('-')[2]!.split('@')[0]!;
    expect(messengerPassword(SECRET, 1)).not.toContain(tail);
  });

  it('keeps the ERP login when the messenger accepts it, else falls back to the id', () => {
    expect(messengerUsername(user(' Aigerim '))).toBe('aigerim');
    for (const refused of ['Айгерим', 'ab', '1ivan', 'all', 'admin', 'a'.repeat(23)]) {
      expect(messengerUsername(user(refused))).toBe('user7');
    }
  });

  it('shows the full name, else the login', () => {
    expect(messengerDisplayName(user('ivan', ' Иван Петров '))).toBe('Иван Петров');
    expect(messengerDisplayName(user('ivan', '  '))).toBe('ivan');
    expect(messengerDisplayName(user('ivan', 'я'.repeat(80)))).toHaveLength(64);
  });
});
