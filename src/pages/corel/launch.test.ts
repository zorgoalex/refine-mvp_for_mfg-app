import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { afterCorelSso, beforeCorelSso, captureCorelLaunch, clearLaunch, corelReturnTarget, currentLaunch, rebindCorelSso } from './launch';

const data = new Map<string, string>();
const replaceState = vi.fn();
const link = '/corel-connect';
const authUrl = 'https://example.invalid/login?state=sso-state';
function open(hash: string, pathname = '/corel-connect', search = '') {
  vi.stubGlobal('window', { location: { pathname, search, hash }, history: { replaceState, state: null } });
  captureCorelLaunch();
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('sessionStorage', {
    setItem: (key: string, value: string) => data.set(key, value),
    getItem: (key: string) => data.get(key),
    removeItem: (key: string) => data.delete(key),
  });
});
afterEach(() => {
  clearLaunch();
  data.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('scrubs the fragment before routing, with one return after password login', () => {
  open('#pair=ABCDE12345');
  expect(replaceState).toHaveBeenCalledWith(null, '', '/corel-connect');
  expect(currentLaunch()?.code).toBe('ABCDE12345');
  expect(data.size).toBe(0);
  expect(corelReturnTarget('/')).toBe(link);
  expect(corelReturnTarget('/orders')).toBe('/orders');
});

it('keeps SSO routing tab-local, one-shot and tied to the matching login state', () => {
  open('#pair=ABCDE12345');
  beforeCorelSso(authUrl);
  clearLaunch();
  expect(afterCorelSso('sso-state')).toBe(link);
  expect(afterCorelSso('sso-state')).toBe('/');
  open('#pair=ABCDE12345');
  beforeCorelSso(authUrl);
  expect(afterCorelSso('other')).toBe('/');
  expect(data.size).toBe(0);
});

it('does not redirect a login after 120 seconds or without tab storage', () => {
  open('#pair=ABCDE12345');
  beforeCorelSso(authUrl);
  vi.advanceTimersByTime(120000);
  expect(afterCorelSso('sso-state')).toBe('/');
  expect(corelReturnTarget('/orders')).toBe('/orders');
  vi.stubGlobal('sessionStorage', undefined);
  open('#pair=ABCDE12345');
  beforeCorelSso(authUrl);
  expect(afterCorelSso('sso-state')).toBe('/');
});

it('does not consume unrelated fragments or accept extra parameters', () => {
  open('#token=any', '/login');
  expect(replaceState).not.toHaveBeenCalled();
  for (const hash of ['', '#pair=abcde12345', '#pair=ABCDE12345&x', '#pair=' + 'A'.repeat(64)]) {
    open(hash);
    expect(currentLaunch()).toBeUndefined();
  }
  open('#pair=ABCDE12345', '/corel-connect', '?next=elsewhere');
  expect(currentLaunch()).toBeUndefined();
});

it.each(['password', 'sso'])('consumes one clean %s return without extending the original deadline', mode => {
  open('#pair=ABCDE12345');
  const original = currentLaunch();
  if (mode === 'sso') {
    beforeCorelSso(authUrl);
    open('', '/callback');
  }
  vi.advanceTimersByTime(110000);
  expect(mode === 'sso' ? afterCorelSso('sso-state') : corelReturnTarget('/')).toBe(link);
  open('');
  expect(currentLaunch()).toEqual(original);
  expect(data.size).toBe(0);
  vi.advanceTimersByTime(10000);
  expect(currentLaunch()).toBeUndefined();
  open('');
  expect(currentLaunch()).toBeUndefined();
});

it('rejects replay, delayed reload and cross-flow account selection', () => {
  open('#pair=ABCDE12345');
  corelReturnTarget('/');
  open('');
  open('');
  expect(currentLaunch()).toBeUndefined();
  open('#pair=ABCDE12345');
  beforeCorelSso(authUrl);
  rebindCorelSso('different', authUrl + '2');
  expect(afterCorelSso('sso-state2')).toBe('/');
  corelReturnTarget('/');
  vi.advanceTimersByTime(120000);
  open('');
  expect(currentLaunch()).toBeUndefined();
});
