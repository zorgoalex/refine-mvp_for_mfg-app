import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ openSession: vi.fn(), updateLook: vi.fn() }));
vi.mock('../../api/messengerApi', () => ({ messengerApi: api }));
vi.mock('../../theme/ThemeProvider', () => ({ useAppTheme: () => ({ mode: 'light' }) }));
vi.mock('./messengerPalette', () => ({ messengerPalette: () => ({ dark: false }) }));
vi.mock('./messenger.css', () => ({}));
vi.mock('antd', () => {
  const React = require('react') as typeof import('react');
  return {
    theme: { useToken: () => ({ token: {} }) },
    message: { info: vi.fn() },
    Spin: () => React.createElement('span', { id: 'loading' }),
    Button: (props: Record<string, any>) => React.createElement('button', { onClick: props.onClick }, props.children),
    Result: (props: Record<string, any>) => React.createElement('div', { id: 'failed' }, props.subTitle, props.extra),
  };
});

import { MessengerFrame } from './MessengerFrame';

const ORIGIN = 'https://chat.example.test';
const frame = { postMessage: vi.fn() };
const openPath = vi.fn();
let events: EventTarget;
let page: ReactTestRenderer;

async function open() {
  await act(async () => {
    page = create(<MessengerFrame onOpenPath={openPath} />, { createNodeMock: (element) => (element.type === 'iframe' ? { contentWindow: frame } : null) });
  });
}

async function say(type: string, origin = ORIGIN, source: unknown = frame, more: Record<string, unknown> = {}) {
  const event = Object.assign(new Event('message'), { origin, source, data: { source: 'erp-look', type, ...more } });
  await act(async () => { events.dispatchEvent(event); });
}

const ready = () => page.root.findAllByType('iframe').some((node) => node.props['data-ready'] === true);

beforeEach(() => {
  vi.useFakeTimers();
  events = new EventTarget();
  vi.stubGlobal('window', Object.assign(events, { setTimeout, clearTimeout, location: { origin: 'https://erp.example.test' } }));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let code = 0;
  api.openSession.mockReset().mockImplementation(async () => ({ url: `${ORIGIN}/erp-enter?code=${++code}` }));
});

afterEach(() => {
  act(() => page.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('MessengerFrame', () => {
  it('shows the chat when it reports itself, and listens to its frame only', async () => {
    await open();
    await say('ready', 'https://evil.test');
    await say('ready', ORIGIN, {});
    expect(ready()).toBe(false);
    await say('ready');
    expect(ready()).toBe(true);
  });

  it('introduces the ERP to the chat and opens its links to ERP screens, no others', async () => {
    await open();
    await say('ready');
    expect(frame.postMessage).toHaveBeenCalledWith({ source: 'erp', type: 'hello' }, ORIGIN);
    openPath.mockClear();
    await say('open', 'https://evil.test', frame, { path: '/orders/show/5' });
    await say('open', ORIGIN, frame, { path: '//evil.test' });
    expect(openPath).not.toHaveBeenCalled();
    await say('open', ORIGIN, frame, { path: '/orders/show/5' });
    expect(openPath).toHaveBeenCalledWith('/orders/show/5');
  });

  it('signs in again when the chat session has ended', async () => {
    await open();
    await say('ready');
    vi.advanceTimersByTime(60_000);
    await say('signed-out');
    expect(api.openSession).toHaveBeenCalledTimes(2);
    expect(page.root.findByType('iframe').props.src).toContain('code=2');
  });

  it('does not sign in forever when the session is lost right after the entry', async () => {
    await open();
    for (let i = 0; i < 5; i += 1) await say('signed-out');
    expect(api.openSession).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(page.toJSON())).toContain('Сеанс чата завершён');
    await act(async () => { page.root.findByType('button').props.onClick(); });
    expect(api.openSession).toHaveBeenCalledTimes(4);
  });

  it('offers to try again when the chat does not answer', async () => {
    api.openSession.mockRejectedValueOnce(new Error('503'));
    await open();
    expect(page.root.findAllByProps({ id: 'failed' }).length).toBeGreaterThan(0);
    await act(async () => { page.root.findByType('button').props.onClick(); });
    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(JSON.stringify(page.toJSON())).toContain('Чат не ответил вовремя');
  });

  describe('started ahead', () => {
    const show = (shown: boolean) => act(async () => { page.update(<MessengerFrame onOpenPath={openPath} shown={shown} />); });
    const startAhead = () => act(async () => {
      page = create(<MessengerFrame onOpenPath={openPath} shown={false} />, { createNodeMock: (element) => (element.type === 'iframe' ? { contentWindow: frame, blur: vi.fn() } : null) });
    });
    const wakes = () => frame.postMessage.mock.calls.filter(([data]) => data.type === 'wake').length;

    beforeEach(() => {
      frame.postMessage.mockClear();
      api.openSession.mockImplementation(async () => ({ url: `${ORIGIN}/erp-enter?code=1`, quietUrl: `${ORIGIN}/erp-enter?code=1&quiet=1` }));
    });

    it('waits on the page without messages until somebody looks, and goes on once', async () => {
      await startAhead();
      expect(page.root.findByType('iframe').props.src).toContain('quiet=1');
      await say('ready');
      expect(wakes()).toBe(0);
      await show(true);
      expect(wakes()).toBe(1);
      await show(false);
      await show(true);
      expect(wakes()).toBe(1);
      expect(api.openSession).toHaveBeenCalledTimes(1);
    });

    it('goes on as soon as it is ready when it was opened during the start', async () => {
      await startAhead();
      await show(true);
      expect(wakes()).toBe(0);
      await say('ready');
      expect(wakes()).toBe(1);
    });

    it('tries again for the person what did not work ahead', async () => {
      api.openSession.mockRejectedValueOnce(new Error('503'));
      await startAhead();
      await show(true);
      expect(api.openSession).toHaveBeenCalledTimes(2);
      expect(page.root.findByType('iframe').props.src).not.toContain('quiet');
    });
  });
});
