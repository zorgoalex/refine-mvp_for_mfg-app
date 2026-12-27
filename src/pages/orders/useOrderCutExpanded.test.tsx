import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authSession } from '../../api/authSession';
import { profileApi } from '../../api/profileApi';
import type { UserPreferencesResponse } from '../../api/types/profileApi.types';
import { useOrderCutExpanded } from './useOrderCutExpanded';

vi.mock('../../performance/appActivityCoordinator', () => ({ useAppActivitySnapshot: () => ({ activationRevision: 0 }) }));
vi.mock('antd', () => ({ message: { warning: vi.fn() } }));

function preferences(orderCutExpanded?: boolean): UserPreferencesResponse {
  return { preferences: { themeMode: 'light', uiSize: 'default', orderDetailColumns: {}, orderCutExpanded } };
}
function actor(id: string) {
  authSession.setUser({ id, username: 'Тест', role: 'manager', permissions: [] });
}
function pending() {
  let resolve!: (response: UserPreferencesResponse) => void;
  const promise = new Promise<UserPreferencesResponse>((ok) => { resolve = ok; });
  return { resolve, promise };
}
function Probe() {
  const { expanded, toggle } = useOrderCutExpanded(true);
  return <button aria-expanded={expanded} onClick={toggle} />;
}

describe('shared order cut view', () => {
  const channel = new EventTarget();
  let renderer: ReactTestRenderer;
  const render = async () => {
    await act(async () => { renderer = create(<><Probe /><Probe /></>); });
  };
  const buttons = () => renderer.root.findAllByType('button');
  const toggle = async (index = 0) => { await act(async () => buttons()[index].props.onClick()); };
  const values = () => buttons().map((button) => button.props['aria-expanded']);
  beforeEach(() => {
    actor('7');
    vi.stubGlobal('BroadcastChannel', class {
      addEventListener = channel.addEventListener.bind(channel);
      removeEventListener = channel.removeEventListener.bind(channel);
      postMessage() {}
    });
  });
  afterEach(async () => {
    await act(async () => renderer?.unmount());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    authSession.clear();
  });

  it('shares optimistic toggles, ignores stale reads and serializes quick changes', async () => {
    const read = pending();
    const first = pending();
    vi.spyOn(profileApi, 'getPreferences').mockReturnValue(read.promise);
    const save = vi.spyOn(profileApi, 'updatePreferences')
      .mockReturnValueOnce(first.promise).mockResolvedValueOnce(preferences(false));
    await render();
    await toggle();
    await act(async () => read.resolve(preferences(false)));
    expect(values()).toEqual([true, true]);
    await toggle(1);
    expect(values()).toEqual([false, false]);
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => first.resolve(preferences(true)));
    expect(save.mock.calls).toEqual([[{ orderCutExpanded: true }], [{ orderCutExpanded: false }]]);
    expect(values()).toEqual([false, false]);
  });

  it('never sends queued writes under the next user', async () => {
    const first = pending();
    vi.spyOn(profileApi, 'getPreferences').mockResolvedValue(preferences(false));
    const save = vi.spyOn(profileApi, 'updatePreferences').mockReturnValue(first.promise);
    await render();
    await toggle();
    await toggle();
    await act(async () => actor('8'));
    await act(async () => first.resolve(preferences(true)));
    expect(values()).toEqual([false, false]);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('reads the saved mode on the first order even if the cached profile predates a change in another tab', async () => {
    const get = vi.spyOn(profileApi, 'getPreferences').mockResolvedValue(preferences(true));
    await render();
    expect(get).toHaveBeenNthCalledWith(1, { force: true });
    expect(values()).toEqual([true, true]);
  });

  it('does not undo a toggle on an old backend and reconciles only this user’s external changes', async () => {
    const get = vi.spyOn(profileApi, 'getPreferences').mockResolvedValue(preferences());
    vi.spyOn(profileApi, 'updatePreferences').mockResolvedValue(preferences());
    await render();
    await toggle();
    expect(values()).toEqual([true, true]);
    get.mockResolvedValue(preferences(false));
    const invalidate = async (userId: string) => {
      await act(async () => { channel.dispatchEvent(new MessageEvent('message', { data: { userId } })); });
    };
    await invalidate('8');
    expect(values()).toEqual([true, true]);
    await invalidate('7');
    expect(values()).toEqual([false, false]);
  });
});
