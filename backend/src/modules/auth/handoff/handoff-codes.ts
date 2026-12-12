import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** The only handoff target today: the task board (ERP-agent). */
export const HANDOFF_TARGET_TASK_BOARD = 'task-board';

/** state of the board (browser binding): base64url, 43–128 characters (≥ 32 random bytes on the board side). */
const STATE_PATTERN = /^[A-Za-z0-9_-]{43,128}$/;
/** expect — the ERP user id the menu click came from (1–20 digits). */
const EXPECT_PATTERN = /^[1-9]\d{0,19}$/;
/** The code itself: 32 random bytes in base64url = 43 characters. */
const CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function generateHandoffCode(): string {
  return randomBytes(32).toString('base64url');
}

export function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export function isValidState(value: unknown): value is string {
  return typeof value === 'string' && STATE_PATTERN.test(value);
}

export function isValidExpect(value: unknown): value is string {
  return typeof value === 'string' && EXPECT_PATTERN.test(value);
}

export function isValidCode(value: unknown): value is string {
  return typeof value === 'string' && CODE_PATTERN.test(value);
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/**
 * Compares the server-pair secret in constant time (SHA-256 of both values: equal lengths whatever was sent).
 * An absent or empty presented value never matches.
 */
export function secretMatches(presented: string | undefined, expected: string): boolean {
  if (!presented) return false;
  return timingSafeEqual(sha256(presented), sha256(expected));
}

/** `Authorization: Bearer <secret>` → the secret, else undefined. */
export function bearerFrom(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match?.[1];
}

/**
 * The board callback address: an absolute path from the ORIGIN of the configured board address (the configured
 * address may carry its own path, query and fragment — appending to it could land the code in a fragment).
 */
export function boardCallbackUrl(boardUrl: string, code: string, state: string): string {
  const url = new URL('/auth/erp', new URL(boardUrl).origin);
  url.searchParams.set('code', code);
  url.searchParams.set('state', state);
  return url.toString();
}
