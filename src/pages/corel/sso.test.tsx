import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/httpClient';
import { authApi } from '../../api/authApi';
import { WorkosCallbackPage } from '../login/WorkosCallback';
import { beforeCorelSso, captureCorelLaunch, clearLaunch, currentLaunch } from './launch';

let params: URLSearchParams;
const navigate = vi.fn();
vi.mock('react-router-dom', () => ({ useNavigate: () => navigate, useSearchParams: () => [params] }));
vi.mock('antd', () => ({
  Card: 'section', Spin: 'span', Typography: { Title: 'h1', Text: 'p' }, Button: 'button',
}));
vi.mock('@ant-design/icons', () => ({ SwapOutlined: 'i' }));

afterEach(() => {
  clearLaunch();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('keeps the original deadline through an unlinked WorkOS account and explicit account selection', async () => {
  vi.useFakeTimers();
  const data = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    setItem: (key: string, value: string) => data.set(key, value),
    getItem: (key: string) => data.get(key),
    removeItem: (key: string) => data.delete(key),
  });
  const location = { pathname: '/corel-connect', search: '', hash: '#pair=ABCDE12345', assign: vi.fn(), replace: vi.fn() };
  vi.stubGlobal('window', { location, history: { replaceState: vi.fn() } });
  captureCorelLaunch();
  const original = currentLaunch();
  expect(original?.code).toBe('ABCDE12345');
  beforeCorelSso('https://example.invalid/login?state=first');
  location.hash = '';
  location.pathname = '/callback';
  const next = 'https://example.invalid/login?state=second';
  vi.spyOn(authApi, 'workosAuthorizeUrl').mockResolvedValue(next);
  vi.spyOn(authApi, 'workosCallback')
    .mockRejectedValueOnce(new ApiError({ code: 'IDENTITY_NOT_LINKED', message: 'unlinked', status: 403 }))
    .mockResolvedValueOnce(undefined as never);
  let page!: ReactTestRenderer;
  async function callback(state: string) {
    captureCorelLaunch();
    params = new URLSearchParams({ state, code: 'auth-' + state });
    await act(async () => { page = create(<WorkosCallbackPage />); });
  }
  await callback('first');
  expect(location.replace).not.toHaveBeenCalled();
  vi.advanceTimersByTime(60000);
  await act(async () => { await page.root.findAllByType('button')[0].props.onClick(); });
  expect(authApi.workosAuthorizeUrl).toHaveBeenCalledWith({ selectAccount: true });
  expect(location.assign).toHaveBeenCalledWith(next);
  act(() => page.unmount());
  vi.advanceTimersByTime(50000);
  await callback('second');
  expect(location.replace).toHaveBeenCalledExactlyOnceWith('/corel-connect');
  act(() => page.unmount());
  location.pathname = '/corel-connect';
  captureCorelLaunch();
  expect(currentLaunch()).toEqual(original);
  vi.advanceTimersByTime(10000);
  expect(currentLaunch()).toBeUndefined();
  expect(data.size).toBe(0);
});
