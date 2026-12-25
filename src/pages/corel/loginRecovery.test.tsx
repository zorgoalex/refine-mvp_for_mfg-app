import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authSession } from '../../api/authSession';
import { authApi } from '../../api/authApi';
import { refreshAuthSession } from '../../api/httpClient';
import { AuthSessionExpiryBridge } from '../../components/AuthSessionExpiryBridge';
import { LoginPage } from '../login';
import { markWorkosInvitationIntent, markWorkosLinkIntent, WorkosCallbackPage } from '../login/WorkosCallback';
import { captureCorelLaunch, clearLaunch, currentLaunch, launchExpired } from './launch';

let params: URLSearchParams;
const navigate = vi.fn();
const login = vi.fn();
vi.mock('react-router-dom', () => ({ useNavigate: () => navigate, useSearchParams: () => [params] }));
vi.mock('@refinedev/core', () => ({
  useLogin: ({ mutationOptions }: { mutationOptions: { onSuccess: (value: {success: boolean}) => void } }) => ({
    mutate: () => { login(); mutationOptions.onSuccess({ success: true }); },
  }),
}));
vi.mock('../../authProvider', () => ({ SSO_LOGOUT_WARNING_KEY: 'logout' }));
vi.mock('../../config/featureFlags', () => ({ featureFlags: { workosAuth: true } }));
vi.mock('../../ui-variant/UiVariantProvider', () => ({ useOptionalUiVariant: () => null }));
vi.mock('antd', () => ({
  Card: 'section', Spin: 'span', Typography: { Title: 'h1', Text: 'p' }, Button: 'button', Alert: 'aside',
  Input: Object.assign(() => null, { Password: 'input' }),
  Form: Object.assign(({ children, onFinish }: React.PropsWithChildren<{onFinish: () => void}>) =>
    <form onSubmit={onFinish}>{children}</form>, { Item: 'div' }),
}));
vi.mock('@ant-design/icons', () => ({
  SwapOutlined: 'i', UserOutlined: 'i', LockOutlined: 'i', LoginOutlined: 'i',
}));

const location = { pathname: '', search: '', hash: '', origin: 'https://example.invalid', assign: vi.fn(), replace: vi.fn() };
const storage = new Map<string, string>();
let view: ReactTestRenderer | undefined;
function open(pathname: string, hash = '') {
  Object.assign(location, { pathname, hash });
  captureCorelLaunch();
}
async function render(element: React.ReactElement) {
  await act(async () => { view?.unmount(); view = create(element); });
  return view!.root;
}
beforeEach(() => {
  location.search = '';
  vi.useFakeTimers();
  authSession.setAccessToken('previous');
  authSession.clear();
  vi.stubGlobal('window', { location, history: { replaceState: vi.fn() } });
  vi.stubGlobal('sessionStorage', {
    setItem: (key: string, value: string) => storage.set(key, value),
    getItem: (key: string) => storage.get(key) ?? null,
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
});
afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  authSession.clear();
  clearLaunch();
  storage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

it.each([true, false])('distinguishes an expired r8 return from a manual login after early 401 (r8=%s)', async modern => {
  open('/corel-connect', modern ? '#pair=ABCDEF1234' : '');
  await expect(refreshAuthSession()).rejects.toMatchObject({ status: 401 });
  await render(<AuthSessionExpiryBridge />);
  // SPA redirect, no second captureCorelLaunch until the full post-login navigation.
  Object.assign(location, { pathname: '/login', search: '?to=%2Fcorel-connect', hash: '' });
  const page = await render(<LoginPage />);
  vi.advanceTimersByTime(120001);
  await act(async () => { page.findByType('form').props.onSubmit({}); });
  expect(location.assign).toHaveBeenCalledExactlyOnceWith(modern ? '/corel-connect#expired' : '/corel-connect');
  location.search = '';
  open('/corel-connect', new URL(location.assign.mock.calls[0][0], location.origin).hash);
  expect(currentLaunch()).toBeUndefined();
  expect(launchExpired()).toBe(modern);
  expect(storage.size).toBe(0);
});

it.each(['password', 'sso'])('recovers once after refresh 401 and %s login with original expiry', async mode => {
  open('/corel-connect', '#pair=ABCDEF1234');
  const original = currentLaunch();
  expect(original?.code).toBe('ABCDEF1234');
  await render(<AuthSessionExpiryBridge />);
  await act(async () => { await expect(refreshAuthSession()).rejects.toMatchObject({ status: 401 }); });
  expect(location.replace).toHaveBeenCalledExactlyOnceWith('/login');
  expect(currentLaunch()).toBeUndefined();
  vi.advanceTimersByTime(60000);
  open('/login');
  expect(currentLaunch()).toEqual(original);
  expect(storage.size).toBe(0);
  const page = await render(<LoginPage />);
  if (mode === 'password') {
    await act(async () => { page.findByType('form').props.onSubmit({}); });
    expect(location.assign).toHaveBeenCalledExactlyOnceWith('/corel-connect');
  } else {
    const url = 'https://example.invalid/sso?state=from-refresh';
    vi.spyOn(authApi, 'workosAuthorizeUrl').mockResolvedValue(url);
    const button = page.findAllByType('button').find(b => b.props.onClick);
    await act(async () => { await button!.props.onClick(); });
    expect(location.assign).toHaveBeenCalledExactlyOnceWith(url);
    open('/callback');
    params = new URLSearchParams({ state: 'from-refresh', code: 'fresh-401' });
    vi.spyOn(authApi, 'workosCallback').mockResolvedValueOnce(undefined as never);
    await render(<WorkosCallbackPage />);
    expect(location.replace).toHaveBeenLastCalledWith('/corel-connect');
  }
  vi.advanceTimersByTime(50000);
  open('/corel-connect');
  expect(currentLaunch()).toEqual(original);
  expect(storage.size).toBe(0);
  vi.advanceTimersByTime(10000);
  expect(currentLaunch()).toBeUndefined();
  open('/login');
  expect(currentLaunch()).toBeUndefined();
});

it('keeps login usable with denied tab storage, but never starts link or invitation without it', async () => {
  const denied = () => { throw new DOMException('denied', 'SecurityError'); };
  vi.stubGlobal('sessionStorage', { getItem: denied, setItem: denied, removeItem: denied });
  open('/login');
  const page = await render(<LoginPage />);
  await act(async () => { page.findByType('form').props.onSubmit({}); });
  expect(login).toHaveBeenCalledOnce();
  expect(location.assign).toHaveBeenCalledExactlyOnceWith('/');
  expect(() => markWorkosLinkIntent('state')).toThrow('denied');
  expect(() => markWorkosInvitationIntent('state')).toThrow('denied');
  params = new URLSearchParams({ state: 'normal-login', code: 'denied-tab' });
  const normal = vi.spyOn(authApi, 'workosCallback').mockResolvedValueOnce(undefined as never);
  const link = vi.spyOn(authApi, 'workosLinkCallback');
  const invitation = vi.spyOn(authApi, 'workosInvitationCallback');
  await render(<WorkosCallbackPage />);
  expect(normal).toHaveBeenCalledExactlyOnceWith('denied-tab', 'normal-login');
  expect(link).not.toHaveBeenCalled();
  expect(invitation).not.toHaveBeenCalled();
  expect(location.replace).toHaveBeenCalledExactlyOnceWith('/');
});
