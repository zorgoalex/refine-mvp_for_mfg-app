import React from 'react';
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({
  pathname: '/', active: true, shoot: vi.fn(), message: { loading: vi.fn(), destroy: vi.fn(), error: vi.fn() },
}));
vi.mock('react-router-dom', () => ({ useLocation: () => ({ pathname: env.pathname, search: '' }) }));
vi.mock('../config/messengerAccess', () => ({ isMessengerActive: () => env.active }));
vi.mock('../utils/pageScreenshot', () => ({ takePageScreenshot: env.shoot }));
vi.mock('antd', () => ({ Button: 'button', message: env.message }));

import { useSendToChat } from '../stores/sendToChatStore';
import { useTabStore } from '../stores/tabStore';
import { ScreenshotToChatButton } from './ScreenshotToChatButton';

const render = (pathname: string) => {
  env.pathname = pathname;
  let root!: ReturnType<typeof create>;
  act(() => { root = create(<ScreenshotToChatButton />); });
  return root.root.findAllByType('button' as never)[0];
};
const picture = new Blob(['x']);

describe('ScreenshotToChatButton', () => {
  beforeEach(() => {
    env.active = true;
    env.shoot.mockReset().mockResolvedValue(picture);
    env.message.error.mockClear();
    useSendToChat.setState({ parcel: null });
    useTabStore.setState({ tabs: [] });
  });

  it('offers the picture with a link to the screen', async () => {
    const button = render('/payments');
    await act(async () => { button.props.onClick(); });
    expect(useSendToChat.getState().parcel).toEqual({ label: 'Платежи', link: { path: '/payments', label: 'Платежи' }, picture });
  });

  it('works on a form of a new record, which has no link yet', async () => {
    const button = render('/clients/create');
    await act(async () => { button.props.onClick(); });
    expect(useSendToChat.getState().parcel).toMatchObject({ link: null, picture });
  });

  it('takes one picture at a time and tells about a failure', async () => {
    env.shoot.mockRejectedValue(new Error('no'));
    const button = render('/payments');
    await act(async () => { button.props.onClick(); button.props.onClick(); });
    expect(env.shoot).toHaveBeenCalledTimes(1);
    expect(env.message.error).toHaveBeenCalledTimes(1);
    expect(useSendToChat.getState().parcel).toBeNull();
  });

  it('is hidden on the screen of the chat and with the chat turned off', () => {
    expect(render('/messenger')).toBeUndefined();
    env.active = false;
    expect(render('/payments')).toBeUndefined();
  });
});
