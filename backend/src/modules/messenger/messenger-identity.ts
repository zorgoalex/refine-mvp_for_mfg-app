import { createHmac } from 'node:crypto';

/** What the messenger needs to know about an ERP user. */
export interface ErpMessengerUser {
  id: number;
  username: string;
  fullName: string | null;
}

/** `.invalid` never resolves: the messenger has no way to send a letter to these addresses. */
const EMAIL_DOMAIN = 'messenger.invalid';
const EMAIL_PATTERN = /^erp-([1-9]\d*)-[0-9a-f]{24}@messenger\.invalid$/;
const USERNAME_PATTERN = /^[a-z][a-z0-9._-]{2,21}$/;
/** Names Mattermost refuses or gives a meaning of its own. */
const RESERVED_USERNAMES = new Set(['all', 'channel', 'here', 'matterbot', 'system', 'admin']);
const NAME_MAX_LENGTH = 64;

const derive = (secret: string, purpose: string, userId: number): string =>
  createHmac('sha256', secret).update(`${purpose}:${userId}`, 'utf8').digest('hex');

/**
 * The link between the two accounts: the ERP id is read back from the address, so no table is needed. The tail cannot
 * be guessed without the secret, so nobody can lock an account by typing wrong passwords for it.
 */
export function messengerEmail(secret: string, userId: number): string {
  return `erp-${userId}-${derive(secret, 'email', userId).slice(0, 24)}@${EMAIL_DOMAIN}`;
}

export function erpUserIdFromEmail(email: string): number | null {
  const match = EMAIL_PATTERN.exec(email);
  return match ? Number(match[1]) : null;
}

/** Known to the ERP backend only; the prefix satisfies any password policy of the messenger. */
export function messengerPassword(secret: string, userId: number): string {
  return `Aa1!${derive(secret, 'password', userId)}`;
}

/** The ERP login when the messenger accepts it as a name, else `user<id>`. */
export function messengerUsername(user: ErpMessengerUser): string {
  const name = user.username.trim().toLowerCase();
  return USERNAME_PATTERN.test(name) && !RESERVED_USERNAMES.has(name) ? name : fallbackUsername(user.id);
}

export function fallbackUsername(userId: number): string {
  return `user${userId}`;
}

export function messengerDisplayName(user: ErpMessengerUser): string {
  return (user.fullName?.trim() || user.username.trim()).slice(0, NAME_MAX_LENGTH);
}
