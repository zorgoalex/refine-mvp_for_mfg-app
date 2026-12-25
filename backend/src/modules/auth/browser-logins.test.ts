import { describe, expect, it, vi } from 'vitest';
import { BrowserLogins } from './browser-logins';
import { REFRESH_COOKIE_NAME } from './refresh-cookie';
import { TokenService } from './token.service';

const actor = { id: '42', sessionId: 'current-session' };
const token = 'synthetic-cookie';
const pepper = 'test-only-pepper';
const header = 'other=value; ' + REFRESH_COOKIE_NAME + '=' + token;

function fixture(secret: string | undefined) {
  const tokens = new TokenService();
  const query = vi.fn(async (_sql: string, _args: string[]) => ({ rows: [{}] }));
  const get = vi.fn((name: string) => name === 'REFRESH_TOKEN_PEPPER' ? secret : undefined);
  const browser = new BrowserLogins({ query } as never, tokens, { get } as never);
  return { browser, query, tokens };
}

describe('BrowserLogins.matches', () => {
  it('only accepts a live cookie bound to this session and user without rotating it', async () => {
    const { browser, query, tokens } = fixture(pepper);
    await expect(browser.matches(header, actor)).resolves.toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, args] = query.mock.calls[0];
    expect(sql.replace(/\s+/g, ' ').trim()).toBe(
      'SELECT 1 FROM refresh_tokens WHERE token_hash = $1 AND session_id = $2 AND user_id = $3 ' +
      'AND revoked_at IS NULL AND expires_at > clock_timestamp() LIMIT 1',
    );
    expect(args).toEqual([tokens.hashRefreshToken(token, pepper), actor.sessionId, actor.id]);
    expect(JSON.stringify(query.mock.calls)).not.toContain(token);
    expect(JSON.stringify(query.mock.calls)).not.toContain(pepper);
    query.mockResolvedValueOnce({ rows: [] });
    await expect(browser.matches(header, actor)).resolves.toBe(false);
  });

  it.each([
    [undefined, header], ['', header], [pepper, undefined], [pepper, 'other=value'],
    [pepper, REFRESH_COOKIE_NAME + '='], [pepper, REFRESH_COOKIE_NAME + '=%XX'],
  ])('refuses invalid input before querying the database (case %#)', async (secret, cookie) => {
    const { browser, query } = fixture(secret);
    await expect(browser.matches(cookie, actor)).resolves.toBe(false);
    expect(query).not.toHaveBeenCalled();
  });

  it('propagates a failed lookup so access is never silently granted', async () => {
    const { browser, query } = fixture(pepper);
    query.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(browser.matches(header, actor)).rejects.toThrow('database unavailable');
  });
});
