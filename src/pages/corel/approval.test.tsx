import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authSession } from '../../api/authSession';
import { ApiError, httpClient } from '../../api/httpClient';
import { CorelConnection } from './index';
import { captureCorelLaunch, clearLaunch, corelReturnTarget } from './launch';

vi.mock('antd', () => ({
  Card: 'section', Space: 'div', Alert: 'aside', Spin: 'span', Typography: { Text: 'p' },
  Input: 'input', Checkbox: 'label', Button: 'button',
}));

const user = { id: '917223', username: 'constructor', role: 'manager', permissions: ['orders.view', 'orders.export'] };
let view: ReactTestRenderer;
beforeEach(() => {
  authSession.setUser(user);
  vi.spyOn(httpClient, 'post').mockResolvedValue({ approved: true });
  act(() => { view = create(<CorelConnection />); });
});
afterEach(() => {
  act(() => view.unmount());
  clearLaunch();
  vi.unstubAllGlobals();
  authSession.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function openFromMacro() {
  act(() => view.unmount());
  vi.stubGlobal('window', {
    location: { pathname: '/corel-connect', search: '', hash: '#pair=ABCDEF1234' },
    history: { replaceState: vi.fn() },
  });
  captureCorelLaunch();
  act(() => { view = create(<React.StrictMode><CorelConnection /></React.StrictMode>); });
}

it.each([false, true])('waits for one explicit decision without typing, cancel=%s', async cancel => {
  openFromMacro();
  expect(view.root.findAllByType('input')).toHaveLength(0);
  expect(view.root.findByType('strong').children).toContain(user.username);
  expect(view.root.findByType('div').findAllByType('div').some(d => d.children.join('') === 'ABCDE F1234')).toBe(true);
  expect(httpClient.post).not.toHaveBeenCalled();
  vi.mocked(httpClient.post).mockResolvedValue({ approved: !cancel });
  const action = view.root.findAllByType('button')[cancel ? 1 : 0].props.onClick;
  await act(async () => { await Promise.all([action(), action()]); });
  expect(httpClient.post).toHaveBeenCalledExactlyOnceWith('/api/v1/auth/corel/approve', {
    code: 'ABCDEF1234', expect: user.id, ...(cancel ? { cancel: true } : { shift: true }),
  }, { skipAuthRefresh: true, signal: expect.any(AbortSignal) });
  expect(view.root.findAllByType('button')).toHaveLength(0);
  expect(view.root.findByType('aside').props.message).toBe(cancel ? 'Подключение отменено' : 'Доступ подтверждён');
});

it('drops an incoming code if the user changes before approval', async () => {
  openFromMacro();
  const stale = view.root.findAllByType('button')[0].props.onClick;
  act(() => authSession.setUser({ ...user, id: '917224', username: 'another' }));
  await act(async () => { await stale(); });
  expect(view.root.findByType('input').props.value).toBe('');
  expect(httpClient.post).not.toHaveBeenCalled();
});

function enterCode(shift: boolean) {
  act(() => {
    view.root.findByType('input').props.onChange({ target: { value: '01abcdef89' } });
    if (shift) view.root.findByProps({ checked: false }).props.onChange({ target: { checked: true } });
  });
}

it.each([false, true])('sends the shift field only after explicit consent (shift=%s)', async shift => {
  enterCode(shift);
  expect(httpClient.post).not.toHaveBeenCalled();
  await act(async () => { await view.root.findByType('button').props.onClick(); });
  const body = { code: '01ABCDEF89', expect: user.id };
  expect(httpClient.post).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/auth/corel/approve', shift ? { ...body, shift: true } : body, { skipAuthRefresh: true, signal: expect.any(AbortSignal) });
});

it('clears the code and consent on a change of employee', () => {
  enterCode(true);
  act(() => authSession.setUser({ ...user, id: '917224', username: 'another' }));
  expect(view.root.findByType('input').props.value).toBe('');
  expect(view.root.findByProps({ checked: false })).toBeDefined();
  expect(view.root.findByType('button').props.disabled).toBe(true);
  expect(httpClient.post).not.toHaveBeenCalled();
});

it.each(['late', 'conflict', 'retryTimeout'])('warns about possible access after %s', async mode => {
  vi.useFakeTimers();
  openFromMacro();
  vi.mocked(httpClient.post).mockImplementationOnce(async () => {
    if (mode === 'late') vi.advanceTimersByTime(121000);
    if (mode === 'conflict') throw new ApiError({ status: 409, code: 'COREL_CODE', message: 'Conflict' });
    throw new Error('offline');
  });
  await act(async () => { await view.root.findAllByType('button')[mode === 'late' ? 0 : 1].props.onClick(); });
  act(() => vi.advanceTimersByTime(121000));
  const alert = view.root.findByType('aside').props;
  expect(alert.message).toBe('Результат подключения неизвестен');
  expect(alert.description).toContain('Доступ мог быть выдан');
  expect(alert.action).toBeUndefined();
});

it.each([119000, 120000])('shows expiry instead of manual input if restored at %s ms and mounted too late', elapsed => {
  vi.useFakeTimers();
  act(() => view.unmount());
  const data = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => data.get(key), setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  });
  const location = { pathname: '/corel-connect', search: '', hash: '#pair=ABCDEF1234' };
  vi.stubGlobal('window', { location, history: { replaceState: vi.fn() } });
  captureCorelLaunch();
  expect(corelReturnTarget('/')).toBe(location.pathname);
  location.hash = '';
  vi.advanceTimersByTime(elapsed);
  captureCorelLaunch();
  vi.advanceTimersByTime(1000);
  act(() => { view = create(<CorelConnection />); });
  expect(view.root.findAllByType('input')).toHaveLength(0);
  expect(view.root.findByType('aside').props.message).toContain('Запрос устарел');
  expect(httpClient.post).not.toHaveBeenCalled();
});

it.each(['3', undefined])('limits retries to cancellation within the original deadline, Retry-After=%s', async delay => {
  vi.useFakeTimers();
  openFromMacro();
  const error = (status: number) => new ApiError({ status, code: 'ERR', message: 'error' });
  vi.mocked(httpClient.post).mockRejectedValueOnce(error(503))
    .mockRejectedValueOnce(Object.assign(error(429), { retryAfter: delay })).mockResolvedValueOnce({ approved: false });
  const retry = () => view.root.findByType('aside').props.action.props;
  await act(async () => { await view.root.findAllByType('button')[1].props.onClick(); });
  if (!delay) act(() => vi.advanceTimersByTime(61000));
  await act(async () => { await retry().onClick(); });
  expect(view.root.findAllByType('button')).toHaveLength(0);
  expect(retry().disabled).toBe(true);
  await act(async () => { await retry().onClick(); });
  expect(httpClient.post).toHaveBeenCalledTimes(2);
  if (!delay) {
    act(() => vi.advanceTimersByTime(59000));
    expect(view.root.findByType('aside').props.action).toBeUndefined();
    return;
  }
  act(() => vi.advanceTimersByTime(3000));
  expect(retry().disabled).toBe(false);
  await act(async () => { await retry().onClick(); });
  expect(view.root.findByType('aside').props.message).toBe('Подключение отменено');
  expect(vi.mocked(httpClient.post).mock.calls.map(call => call[1])).toEqual(
    Array(3).fill({ code: 'ABCDEF1234', expect: user.id, cancel: true }));
});

it('shows expiry before a decision has been sent', () => {
  vi.useFakeTimers();
  openFromMacro();
  act(() => vi.advanceTimersByTime(120000));
  expect(view.root.findByType('aside').props.message).toContain('Запрос устарел');
  expect(httpClient.post).not.toHaveBeenCalled();
});

it.each(['approve', 'cancel', 'manual', 'manualShift'])('bounds an unanswered %s and ignores a late success', async mode => {
  vi.useFakeTimers();
  const manual = mode.startsWith('manual');
  if (manual) enterCode(mode === 'manualShift');
  else openFromMacro();
  act(() => vi.advanceTimersByTime(110000));
  let resolve!: (value: { approved: boolean }) => void;
  vi.mocked(httpClient.post).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const click = view.root.findAllByType('button')[mode === 'cancel' ? 1 : 0].props.onClick;
  let decision!: Promise<void>;
  act(() => { decision = click(); });
  const signal = vi.mocked(httpClient.post).mock.calls[0][2]?.signal;
  expect(signal?.aborted).toBe(false);
  await act(async () => {
    vi.advanceTimersByTime(manual ? 120000 : 10000);
    await decision;
  });
  expect(signal?.aborted).toBe(true);
  expect(view.root.findByType('aside').props.message).toBe('Результат подключения неизвестен');
  await act(async () => { resolve({ approved: mode !== 'cancel' }); });
  expect(view.root.findByType('aside').props.description).toContain('Доступ мог быть выдан');
  expect(view.root.findAllByType('button')).toHaveLength(0);
});

it.each([false, true])('warns on ambiguous manual replies, shift=%s', async shift => {
  enterCode(shift);
  vi.mocked(httpClient.post).mockRejectedValueOnce(new Error('network'));
  await act(async () => { await view.root.findByType('button').props.onClick(); });
  expect(view.root.findByType('aside').props.description).toContain('Доступ мог быть выдан');
  expect(view.root.findAllByType('input')).toHaveLength(0);
});

it.each([undefined, {}, { approved: false }, { approved: 'true' }])('checks the manual reply body %j', async reply => {
  enterCode(true);
  vi.mocked(httpClient.post).mockResolvedValueOnce(reply);
  await act(async () => { await view.root.findByType('button').props.onClick(); });
  expect(view.root.findByType('aside').props.message).toBe('Результат подключения неизвестен');
});

it.each([401, 403, 409, 422, 429, 503])('handles HTTP %s in the manual form', async status => {
  enterCode(true);
  vi.mocked(httpClient.post).mockRejectedValueOnce(new ApiError({ status, code: 'ERR', message: 'error' }));
  await act(async () => { await view.root.findByType('button').props.onClick(); });
  if (status === 503) expect(view.root.findByType('aside').props.description).toContain('Доступ мог быть выдан');
  else {
    expect(view.root.findByType('input').props.value).toBe('');
    expect(view.root.findAllByType('aside').some(a => a.props.type === 'error')).toBe(true);
  }
});

it('shows a definitive permission denial only when ERP refuses approval with 403', async () => {
  vi.useFakeTimers();
  openFromMacro();
  vi.mocked(httpClient.post).mockRejectedValueOnce(new ApiError({ status: 403, code: 'COREL_DENIED', message: 'denied' }));
  await act(async () => { await view.root.findAllByType('button')[0].props.onClick(); });
  act(() => vi.advanceTimersByTime(120001));
  const alert = view.root.findByType('aside').props;
  expect(alert.message).toBe('ERP отклонила подключение CorelDRAW');
  expect(alert.description).toContain('просмотр и экспорт заказов');
  expect(alert.description).not.toContain('Доступ мог быть выдан');
  expect(view.root.findAllByType('button')).toHaveLength(0);
  expect(httpClient.post).toHaveBeenCalledTimes(1);
});

it.each([0, 409, 500, 503])('preserves the unknown result for interrupted or ambiguous approval (%s)', async status => {
  openFromMacro();
  vi.mocked(httpClient.post).mockRejectedValueOnce(status === 0 ? new Error('offline') :
    new ApiError({ status, code: 'ERR', message: 'error' }));
  await act(async () => { await view.root.findAllByType('button')[0].props.onClick(); });
  expect(view.root.findByType('aside').props.description).toContain('Доступ мог быть выдан');
});

it.each([401, 403])('does not retry cancellation after %s', async status => {
  openFromMacro();
  vi.mocked(httpClient.post).mockRejectedValueOnce(new ApiError({ status, code: 'ERR', message: 'error' }));
  await act(async () => { await view.root.findAllByType('button')[1].props.onClick(); });
  expect(view.root.findByType('aside').props.action).toBeUndefined();
  expect(view.root.findByType('aside').props.description).toContain('Доступ мог быть выдан');
});

it('keeps only the cancellation warning visible during a retry', async () => {
  openFromMacro();
  let resolve!: (value: { approved: boolean }) => void;
  vi.mocked(httpClient.post).mockRejectedValueOnce(new Error('offline'))
    .mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await act(async () => { await view.root.findAllByType('button')[1].props.onClick(); });
  act(() => { void view.root.findByType('aside').props.action.props.onClick(); });
  expect(view.root.findAllByType('button')).toHaveLength(0);
  expect(view.root.findByType('aside').props.action.props.disabled).toBe(true);
  await act(async () => { resolve({ approved: false }); });
  expect(view.root.findByType('aside').props.message).toBe('Подключение отменено');
});

it('explains what to do when approval succeeds after the last macro poll', async () => {
  vi.useFakeTimers();
  openFromMacro();
  act(() => vi.advanceTimersByTime(119000));
  await act(async () => { await view.root.findAllByType('button')[0].props.onClick(); });
  act(() => vi.advanceTimersByTime(1000));
  expect(view.root.findByType('aside').props.description).toContain('повторите подключение');
});

it('only offers cancellation after an interrupted cancellation', async () => {
  openFromMacro();
  vi.mocked(httpClient.post).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ approved: false });
  await act(async () => { await view.root.findAllByType('button')[1].props.onClick(); });
  expect(view.root.findAllByType('button')).toHaveLength(0);
  await act(async () => { await view.root.findByType('aside').props.action.props.onClick(); });
  expect(view.root.findByType('aside').props.message).toBe('Подключение отменено');
  expect(vi.mocked(httpClient.post).mock.calls.map(call => call[1])).toEqual(
    Array(2).fill({ code: 'ABCDEF1234', expect: user.id, cancel: true }));
});
