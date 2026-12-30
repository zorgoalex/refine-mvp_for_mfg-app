import React from 'react';
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ pathname: '/', active: true }));
vi.mock('react-router-dom', () => ({ useLocation: () => ({ pathname: env.pathname, search: '?page=2' }) }));
vi.mock('../config/messengerAccess', () => ({ isMessengerActive: () => env.active }));
vi.mock('antd', () => ({ Button: 'button' }));

import { useSendToChat } from '../stores/sendToChatStore';
import { useTabStore } from '../stores/tabStore';
import { SendCurrentToChatButton } from './SendCurrentToChatButton';

const render = (pathname: string) => {
  env.pathname = pathname;
  let root!: ReturnType<typeof create>;
  act(() => { root = create(<SendCurrentToChatButton />); });
  return root.root.findAllByType('button' as never)[0];
};

describe('SendCurrentToChatButton', () => {
  beforeEach(() => {
    env.active = true;
    useSendToChat.setState({ parcel: null });
    useTabStore.setState({ tabs: [
      { key: '/clients/edit/7', path: '/clients/edit/7', label: 'Клиенты · Редактирование · Лес', resource: 'clients', dirty: true },
    ] });
  });

  it('sends the card of the open record', () => {
    render('/clients/edit/7').props.onClick();
    expect(useSendToChat.getState().parcel?.link).toEqual({ path: '/clients/show/7', label: 'Клиенты · Лес' });
  });

  it('sends a screen without a tab with its filters', () => {
    render('/payments').props.onClick();
    expect(useSendToChat.getState().parcel?.link).toEqual({ path: '/payments?page=2', label: 'Платежи' });
  });

  it('is hidden for a new record, for the chat itself and with the chat turned off', () => {
    expect(render('/clients/create')).toBeUndefined();
    expect(render('/messenger')).toBeUndefined();
    env.active = false;
    expect(render('/payments')).toBeUndefined();
  });
});
