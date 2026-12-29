import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/httpClient';
import { authSession } from '../api/authSession';
import type {
  BackendNotificationDto,
  NotificationListResponse,
} from '../api/types/notificationApi.types';

const notificationsApiMock = vi.hoisted(() => ({
  list: vi.fn(),
  markRead: vi.fn(),
  markAllRead: vi.fn(),
  delete: vi.fn(),
}));

const reactHarness = vi.hoisted(() => {
  type EffectSlot = { deps: unknown[] | undefined; cleanup?: void | (() => void) };
  type MemoSlot = { deps: unknown[] | undefined; value: unknown };

  let stateSlots: unknown[] = [];
  let refSlots: Array<{ current: unknown }> = [];
  let effectSlots: EffectSlot[] = [];
  let memoSlots: MemoSlot[] = [];
  let pendingEffects: Array<{ index: number; effect: () => void | (() => void) }> = [];
  let stateCursor = 0;
  let refCursor = 0;
  let effectCursor = 0;
  let memoCursor = 0;
  let mounted = false;
  let stateUpdatesAfterUnmount = 0;

  const depsChanged = (current: unknown[] | undefined, previous: unknown[] | undefined) => {
    if (!current || !previous || current.length !== previous.length) {
      return true;
    }

    return current.some((value, index) => !Object.is(value, previous[index]));
  };

  const beginRender = () => {
    mounted = true;
    stateCursor = 0;
    refCursor = 0;
    effectCursor = 0;
    memoCursor = 0;
    pendingEffects = [];
  };

  const flushEffects = () => {
    for (const { index, effect } of pendingEffects) {
      effectSlots[index]?.cleanup?.();
      const cleanup = effect();
      effectSlots[index] = { ...effectSlots[index], cleanup };
    }
    pendingEffects = [];
  };

  const reset = () => {
    stateSlots = [];
    refSlots = [];
    effectSlots = [];
    memoSlots = [];
    pendingEffects = [];
    mounted = false;
    stateUpdatesAfterUnmount = 0;
    beginRender();
  };

  const unmount = () => {
    for (const effectSlot of effectSlots) {
      effectSlot.cleanup?.();
      effectSlot.cleanup = undefined;
    }
    mounted = false;
  };

  return {
    beginRender,
    flushEffects,
    reset,
    unmount,
    getStateUpdatesAfterUnmount: () => stateUpdatesAfterUnmount,
    module: {
      useCallback<T>(callback: T, deps: unknown[]): T {
        const index = memoCursor++;
        const previous = memoSlots[index];
        if (!previous || depsChanged(deps, previous.deps)) {
          memoSlots[index] = { deps, value: callback };
          return callback;
        }

        return previous.value as T;
      },
      useEffect(effect: () => void | (() => void), deps?: unknown[]) {
        const index = effectCursor++;
        const previous = effectSlots[index];
        if (!previous || depsChanged(deps, previous.deps)) {
          effectSlots[index] = { deps, cleanup: previous?.cleanup };
          pendingEffects.push({ index, effect });
        }
      },
      useMemo<T>(factory: () => T, deps?: unknown[]): T {
        const index = memoCursor++;
        const previous = memoSlots[index];
        if (!previous || depsChanged(deps, previous.deps)) {
          const value = factory();
          memoSlots[index] = { deps, value };
          return value;
        }

        return previous.value as T;
      },
      useRef<T>(initialValue: T): { current: T } {
        const index = refCursor++;
        if (!refSlots[index]) {
          refSlots[index] = { current: initialValue };
        }

        return refSlots[index] as { current: T };
      },
      useState<T>(initialValue: T | (() => T)): [T, (value: T | ((current: T) => T)) => void] {
        const index = stateCursor++;
        if (stateSlots.length <= index) {
          stateSlots[index] =
            typeof initialValue === 'function' ? (initialValue as () => T)() : initialValue;
        }

        const setState = (value: T | ((current: T) => T)) => {
          if (!mounted) {
            stateUpdatesAfterUnmount += 1;
          }
          stateSlots[index] =
            typeof value === 'function'
              ? (value as (current: T) => T)(stateSlots[index] as T)
              : value;
        };

        return [stateSlots[index] as T, setState];
      },
    },
  };
});

vi.mock('../api/notificationsApi', () => ({
  notificationsApi: notificationsApiMock,
}));

vi.mock('react', () => reactHarness.module);

import {
  type BackendNotificationsState,
  removeNotificationById,
  replaceNotificationById,
  toPanelNotification,
  useBackendNotifications,
} from './useBackendNotifications';

describe('useBackendNotifications helpers', () => {
  it('maps backend rows to panel notifications', () => {
    expect(toPanelNotification(createBackendNotification())).toEqual({
      id: '11111111-1111-4111-8111-111111111111',
      message: 'Deadline is near',
      level: 'warning',
      timestamp: Date.parse('2026-05-23T09:00:00.000Z'),
      read: false,
      title: 'Deadline warning',
      sourceType: 'deadline',
      sourceId: '22222222-2222-4222-8222-222222222222',
      deletable: true,
    });
    // Обязательный балун ещё не показан — строку нельзя удалить (план 2026-10-19 §2.7).
    expect(toPanelNotification({ ...createBackendNotification(), balloonMode: 'mandatory', balloonPending: true }).deletable).toBe(false);
  });

  it('replaces a notification after mark-read mutation', () => {
    const unread = toPanelNotification(createBackendNotification());
    const read = toPanelNotification(
      createBackendNotification({ readAt: '2026-05-23T10:00:00.000Z' }),
    );

    expect(replaceNotificationById([unread], read)).toEqual([read]);
  });

  it('removes a notification after delete mutation', () => {
    const row = toPanelNotification(createBackendNotification());

    expect(removeNotificationById([row], row.id)).toEqual([]);
  });
});

describe('useBackendNotifications hook', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    reactHarness.reset();
  });

  it('loads initial notifications while enabled', async () => {
    notificationsApiMock.list.mockResolvedValueOnce(
      createListResponse([createBackendNotification()], 1),
    );

    renderHook(true);
    await flushPromises();
    const state = renderHook(true);

    expect(notificationsApiMock.list).toHaveBeenCalledWith({
      page: 1,
      pageSize: 50,
      unreadOnly: false,
    });
    expect(state.notifications).toEqual([toPanelNotification(createBackendNotification())]);
    expect(state.unreadCount).toBe(1);
    expect(state.loading).toBe(false);
    expect(state.error).toBeNull();
  });

  it('clears notifications, loading, and errors while disabled', async () => {
    const error = new Error('network failed');
    notificationsApiMock.list.mockRejectedValueOnce(error);

    renderHook(true);
    await flushPromises();
    let state = renderHook(true);

    expect(state.error).toBe(error);

    renderHook(false);
    await flushPromises();
    state = renderHook(false);

    expect(notificationsApiMock.list).toHaveBeenCalledTimes(1);
    expect(state.notifications).toEqual([]);
    expect(state.unreadCount).toBe(0);
    expect(state.loading).toBe(false);
    expect(state.error).toBeNull();
  });

  it('stores refresh errors', async () => {
    const error = new Error('network failed');
    notificationsApiMock.list.mockRejectedValueOnce(error);

    renderHook(true);
    await flushPromises();
    const state = renderHook(true);

    expect(state.error).toBe(error);
    expect(state.loading).toBe(false);
  });

  it('updates mark-read count from current state for unread and already-read rows', async () => {
    const unread = createBackendNotification();
    const alreadyRead = createBackendNotification({
      notificationId: '33333333-3333-4333-8333-333333333333',
      readAt: '2026-05-23T10:00:00.000Z',
    });
    notificationsApiMock.list.mockResolvedValueOnce(createListResponse([unread, alreadyRead], 1));
    notificationsApiMock.markRead
      .mockResolvedValueOnce({
        notification: { ...unread, readAt: '2026-05-23T10:01:00.000Z' },
      })
      .mockResolvedValueOnce({ notification: alreadyRead });

    renderHook(true);
    await flushPromises();
    const loaded = renderHook(true);

    await loaded.markAsRead([unread.notificationId, alreadyRead.notificationId]);
    const state = renderHook(true);

    expect(state.notifications.every((notification) => notification.read)).toBe(true);
    expect(state.unreadCount).toBe(0);
  });

  it('does not double-decrement overlapping mark-read mutations', async () => {
    const first = createBackendNotification();
    const second = createBackendNotification({
      notificationId: '33333333-3333-4333-8333-333333333333',
    });
    notificationsApiMock.list.mockResolvedValueOnce(createListResponse([first, second], 2));
    notificationsApiMock.markRead
      .mockResolvedValueOnce({
        notification: { ...first, readAt: '2026-05-23T10:01:00.000Z' },
      })
      .mockResolvedValueOnce({
        notification: { ...first, readAt: '2026-05-23T10:02:00.000Z' },
      });

    renderHook(true);
    await flushPromises();
    const loaded = renderHook(true);

    await Promise.all([loaded.markAsRead(first.notificationId), loaded.markAsRead(first.notificationId)]);
    const state = renderHook(true);

    expect(state.unreadCount).toBe(1);
  });

  it('updates delete count per successful item', async () => {
    const unread = createBackendNotification();
    const alreadyRead = createBackendNotification({
      notificationId: '33333333-3333-4333-8333-333333333333',
      readAt: '2026-05-23T10:00:00.000Z',
    });
    notificationsApiMock.list.mockResolvedValueOnce(createListResponse([unread, alreadyRead], 1));
    notificationsApiMock.delete
      .mockResolvedValueOnce({ notificationId: unread.notificationId, deleted: true })
      .mockRejectedValueOnce(new Error('delete failed'));

    renderHook(true);
    await flushPromises();
    const loaded = renderHook(true);

    await expect(
      loaded.deleteNotification([unread.notificationId, alreadyRead.notificationId]),
    ).rejects.toThrow('delete failed');
    const state = renderHook(true);

    expect(state.notifications).toEqual([toPanelNotification(alreadyRead)]);
    expect(state.unreadCount).toBe(0);
  });

  it('ignores stale refresh responses when a newer refresh wins', async () => {
    const first = createDeferred<NotificationListResponse>();
    const second = createDeferred<NotificationListResponse>();
    const stale = createBackendNotification();
    const fresh = createBackendNotification({
      notificationId: '33333333-3333-4333-8333-333333333333',
      message: 'Fresh notification',
    });
    notificationsApiMock.list.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    renderHook(true);
    const loadingState = renderHook(true);
    const refreshPromise = loadingState.refresh();
    second.resolve(createListResponse([fresh], 1));
    await refreshPromise;
    let state = renderHook(true);

    expect(state.notifications).toEqual([toPanelNotification(fresh)]);

    first.resolve(createListResponse([stale], 1));
    await flushPromises();
    state = renderHook(true);

    expect(state.notifications).toEqual([toPanelNotification(fresh)]);
  });

  it('ignores stale refresh responses after disabling the hook', async () => {
    const deferred = createDeferred<NotificationListResponse>();
    notificationsApiMock.list.mockReturnValueOnce(deferred.promise);

    renderHook(true);
    let state = renderHook(false);

    expect(state.notifications).toEqual([]);
    expect(state.unreadCount).toBe(0);

    deferred.resolve(createListResponse([createBackendNotification()], 1));
    await flushPromises();
    state = renderHook(false);

    expect(state.notifications).toEqual([]);
    expect(state.unreadCount).toBe(0);
    expect(state.loading).toBe(false);
  });

  it('ignores stale refresh responses after unmount', async () => {
    const deferred = createDeferred<NotificationListResponse>();
    notificationsApiMock.list.mockReturnValueOnce(deferred.promise);

    renderHook(true);
    reactHarness.unmount();

    deferred.resolve(createListResponse([createBackendNotification()], 1));
    await flushPromises();

    expect(reactHarness.getStateUpdatesAfterUnmount()).toBe(0);
  });

  it('ignores stale refresh responses after mark-all-read succeeds', async () => {
    const unread = createBackendNotification();
    const staleRefresh = createDeferred<NotificationListResponse>();
    notificationsApiMock.list
      .mockResolvedValueOnce(createListResponse([unread], 1))
      .mockReturnValueOnce(staleRefresh.promise);
    notificationsApiMock.markAllRead.mockResolvedValueOnce({ updatedCount: 1 });

    renderHook(true);
    await flushPromises();
    const loaded = renderHook(true);
    const refreshPromise = loaded.refresh();

    await loaded.markAllAsRead([unread.notificationId]);
    let state = renderHook(true);

    expect(state.notifications).toEqual([{ ...toPanelNotification(unread), read: true }]);
    expect(state.unreadCount).toBe(0);

    staleRefresh.resolve(createListResponse([unread], 1));
    await refreshPromise;
    state = renderHook(true);

    expect(state.notifications).toEqual([{ ...toPanelNotification(unread), read: true }]);
    expect(state.unreadCount).toBe(0);
  });

  it('marks as read only the unread notifications shown in the list', async () => {
    const shownUnread = createBackendNotification();
    const shownRead = { ...createBackendNotification(), notificationId: '33333333-3333-4333-8333-333333333333', readAt: '2026-10-27T10:00:00.000Z' };
    notificationsApiMock.list.mockResolvedValueOnce(createListResponse([shownUnread, shownRead], 2));
    notificationsApiMock.markAllRead.mockResolvedValueOnce({ updatedCount: 1 });

    renderHook(true);
    await flushPromises();
    // The panel passes what it displays; an id it does not display (another unread one) must not be sent.
    await renderHook(true).markAllAsRead([shownUnread.notificationId, shownRead.notificationId]);
    const state = renderHook(true);

    expect(notificationsApiMock.markAllRead).toHaveBeenCalledWith([shownUnread.notificationId]);
    expect(state.unreadCount).toBe(1);
    expect(state.notifications.every((notification) => notification.read)).toBe(true);
  });

  it('does not call the server when nothing shown is unread', async () => {
    notificationsApiMock.list.mockResolvedValueOnce(createListResponse([], 0));

    renderHook(true);
    await flushPromises();
    await renderHook(true).markAllAsRead([]);

    expect(notificationsApiMock.markAllRead).not.toHaveBeenCalled();
  });

  it('does not mark a loaded unread notification the panel did not display', async () => {
    const displayed = createBackendNotification();
    const hidden = createBackendNotification({ notificationId: '44444444-4444-4444-8444-444444444444' });
    notificationsApiMock.list.mockResolvedValueOnce(createListResponse([displayed, hidden], 2));
    notificationsApiMock.markAllRead.mockResolvedValueOnce({ updatedCount: 1 });

    renderHook(true);
    await flushPromises();
    await renderHook(true).markAllAsRead([displayed.notificationId]);
    const state = renderHook(true);

    expect(notificationsApiMock.markAllRead).toHaveBeenCalledWith([displayed.notificationId]);
    expect(state.notifications.find((n) => n.id === hidden.notificationId)?.read).toBe(false);
    expect(state.unreadCount).toBe(1);
  });

  it('reconciles the unread count from the server after mark-all (marked row displaced beyond the page)', async () => {
    const a = createBackendNotification();
    const b = createBackendNotification({ notificationId: '66666666-6666-4666-8666-666666666666' });
    const markAllRead = createDeferred<{ updatedCount: number }>();
    notificationsApiMock.list
      .mockResolvedValueOnce(createListResponse([a], 1))
      // refresh before the PATCH commits: B is new, A fell beyond the first page, server count 2
      .mockResolvedValueOnce(createListResponse([b], 2))
      // reconciliation after the PATCH: authoritative count 1
      .mockResolvedValueOnce(createListResponse([b], 1));
    notificationsApiMock.markAllRead.mockReturnValueOnce(markAllRead.promise);

    renderHook(true);
    await flushPromises();
    const loaded = renderHook(true);
    const markAllPromise = loaded.markAllAsRead([a.notificationId]);
    await flushPromises();
    await loaded.refresh();
    markAllRead.resolve({ updatedCount: 1 });
    await markAllPromise;
    await flushPromises();

    expect(renderHook(true).unreadCount).toBe(1);
  });

  it('does not subtract twice when a refresh lands before the mark-all response', async () => {
    const a = createBackendNotification();
    const b = createBackendNotification({ notificationId: '55555555-5555-4555-8555-555555555555' });
    const markAllRead = createDeferred<{ updatedCount: number }>();
    notificationsApiMock.list
      .mockResolvedValueOnce(createListResponse([a], 1))
      .mockResolvedValueOnce(createListResponse([b, { ...a, readAt: '2026-10-27T10:00:00.000Z' }], 1));
    notificationsApiMock.markAllRead.mockReturnValueOnce(markAllRead.promise);

    renderHook(true);
    await flushPromises();
    const loaded = renderHook(true);
    const markAllPromise = loaded.markAllAsRead([a.notificationId]);
    await flushPromises();
    // A refresh started after the mutation (e.g. a balloon event) already shows A read and B unread.
    await loaded.refresh();
    markAllRead.resolve({ updatedCount: 1 });
    await markAllPromise;
    const state = renderHook(true);

    expect(state.unreadCount).toBe(1);
    expect(state.notifications.find((n) => n.id === a.notificationId)?.read).toBe(true);
  });

  it('ignores stale refresh responses after delete succeeds', async () => {
    const deleted = createBackendNotification();
    const staleRefresh = createDeferred<NotificationListResponse>();
    notificationsApiMock.list
      .mockResolvedValueOnce(createListResponse([deleted], 1))
      .mockReturnValueOnce(staleRefresh.promise);
    notificationsApiMock.delete.mockResolvedValueOnce({
      notificationId: deleted.notificationId,
      deleted: true,
    });

    renderHook(true);
    await flushPromises();
    const loaded = renderHook(true);
    const refreshPromise = loaded.refresh();

    await loaded.deleteNotification(deleted.notificationId);
    let state = renderHook(true);

    expect(state.notifications).toEqual([]);
    expect(state.unreadCount).toBe(0);

    staleRefresh.resolve(createListResponse([deleted], 1));
    await refreshPromise;
    state = renderHook(true);

    expect(state.notifications).toEqual([]);
    expect(state.unreadCount).toBe(0);
  });

  it('ignores refresh responses that started during mark-all-read mutation', async () => {
    const unread = createBackendNotification();
    const markAllRead = createDeferred<{ updatedCount: number }>();
    const staleRefresh = createDeferred<NotificationListResponse>();
    notificationsApiMock.list
      .mockResolvedValueOnce(createListResponse([unread], 1))
      .mockReturnValueOnce(staleRefresh.promise);
    notificationsApiMock.markAllRead.mockReturnValueOnce(markAllRead.promise);

    renderHook(true);
    await flushPromises();
    const loaded = renderHook(true);
    const markAllPromise = loaded.markAllAsRead([unread.notificationId]);
    const refreshPromise = loaded.refresh();

    markAllRead.resolve({ updatedCount: 1 });
    await markAllPromise;
    let state = renderHook(true);

    expect(state.notifications).toEqual([{ ...toPanelNotification(unread), read: true }]);
    expect(state.unreadCount).toBe(0);

    staleRefresh.resolve(createListResponse([unread], 1));
    await refreshPromise;
    state = renderHook(true);

    expect(state.notifications).toEqual([{ ...toPanelNotification(unread), read: true }]);
    expect(state.unreadCount).toBe(0);
  });

  it('ignores refresh responses that started during mark-read mutation', async () => {
    const unread = createBackendNotification();
    const markRead = createDeferred<{ notification: BackendNotificationDto }>();
    const staleRefresh = createDeferred<NotificationListResponse>();
    notificationsApiMock.list
      .mockResolvedValueOnce(createListResponse([unread], 1))
      .mockReturnValueOnce(staleRefresh.promise);
    notificationsApiMock.markRead.mockReturnValueOnce(markRead.promise);

    renderHook(true);
    await flushPromises();
    const loaded = renderHook(true);
    const markReadPromise = loaded.markAsRead(unread.notificationId);
    const refreshPromise = loaded.refresh();

    markRead.resolve({
      notification: { ...unread, readAt: '2026-05-23T10:01:00.000Z' },
    });
    await markReadPromise;
    let state = renderHook(true);

    expect(state.notifications).toEqual([{ ...toPanelNotification(unread), read: true }]);
    expect(state.unreadCount).toBe(0);

    staleRefresh.resolve(createListResponse([unread], 1));
    await refreshPromise;
    state = renderHook(true);

    expect(state.notifications).toEqual([{ ...toPanelNotification(unread), read: true }]);
    expect(state.unreadCount).toBe(0);
  });

  it('ignores refresh responses that started during delete mutation', async () => {
    const deleted = createBackendNotification();
    const deleteResponse = createDeferred<{ notificationId: string; deleted: true }>();
    const staleRefresh = createDeferred<NotificationListResponse>();
    notificationsApiMock.list
      .mockResolvedValueOnce(createListResponse([deleted], 1))
      .mockReturnValueOnce(staleRefresh.promise);
    notificationsApiMock.delete.mockReturnValueOnce(deleteResponse.promise);

    renderHook(true);
    await flushPromises();
    const loaded = renderHook(true);
    const deletePromise = loaded.deleteNotification(deleted.notificationId);
    const refreshPromise = loaded.refresh();

    deleteResponse.resolve({ notificationId: deleted.notificationId, deleted: true });
    await deletePromise;
    let state = renderHook(true);

    expect(state.notifications).toEqual([]);
    expect(state.unreadCount).toBe(0);

    staleRefresh.resolve(createListResponse([deleted], 1));
    await refreshPromise;
    state = renderHook(true);

    expect(state.notifications).toEqual([]);
    expect(state.unreadCount).toBe(0);
  });

  it.each(['read', 'delete'] as const)('a list answer dropped by a %s is asked for again: the new notification in it is not lost', async (action) => {
    const known = createBackendNotification();
    const arrived = createBackendNotification({ notificationId: '22222222-2222-4222-8222-222222222222' });
    const mutation = createDeferred<unknown>();
    const dropped = createDeferred<NotificationListResponse>();
    notificationsApiMock.list
      .mockResolvedValueOnce(createListResponse([known], 1))
      .mockReturnValueOnce(dropped.promise)
      .mockResolvedValueOnce(createListResponse([arrived], 1));
    if (action === 'read') notificationsApiMock.markRead.mockReturnValueOnce(mutation.promise);
    else notificationsApiMock.delete.mockReturnValueOnce(mutation.promise);

    renderHook(true);
    await flushPromises();
    const loaded = renderHook(true);
    const callsBefore = notificationsApiMock.list.mock.calls.length;
    const mutated = action === 'read' ? loaded.markAsRead(known.notificationId) : loaded.deleteNotification(known.notificationId);
    const refreshed = loaded.refresh(); // the stream signal of the new notification
    mutation.resolve(action === 'read'
      ? { notification: { ...known, readAt: '2026-05-23T10:01:00.000Z' } } : { notificationId: known.notificationId, deleted: true });
    await mutated;
    dropped.resolve(createListResponse([arrived, known], 2));
    await refreshed;
    await flushPromises();

    expect(notificationsApiMock.list.mock.calls.length).toBe(callsBefore + 2);
    expect(renderHook(true).notifications.map((item) => item.id)).toContain(arrived.notificationId);
  });

  it('a failed «Все прочитаны» that dropped a list answer asks for the list again', async () => {
    const known = createBackendNotification();
    const arrived = createBackendNotification({ notificationId: '22222222-2222-4222-8222-222222222222' });
    let failBulk!: (error: Error) => void;
    const bulk = new Promise<never>((_resolve, reject) => { failBulk = reject; });
    const dropped = createDeferred<NotificationListResponse>();
    notificationsApiMock.list
      .mockResolvedValueOnce(createListResponse([known], 1))
      .mockReturnValueOnce(dropped.promise)
      .mockResolvedValueOnce(createListResponse([arrived, known], 2));
    notificationsApiMock.markAllRead.mockReturnValueOnce(bulk);
    renderHook(true);
    await flushPromises();
    const loaded = renderHook(true);
    const refreshed = loaded.refresh();
    const marked = loaded.markAllAsRead([known.notificationId]);
    failBulk(new Error('network'));
    await expect(marked).rejects.toThrow('network');
    dropped.resolve(createListResponse([arrived, known], 2));
    await refreshed;
    await flushPromises();
    expect(renderHook(true).notifications.map((item) => item.id)).toContain(arrived.notificationId);
  });

  it('another user signed in: the previous list and its late answer disappear, the new list is read', async () => {
    const theirs = createBackendNotification();
    const mine = createBackendNotification({ notificationId: '33333333-3333-4333-8333-333333333333' });
    const late = createDeferred<NotificationListResponse>();
    notificationsApiMock.list
      .mockResolvedValueOnce(createListResponse([theirs], 1))
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce(createListResponse([mine], 1));
    authSession.setUser({ id: '1', username: 'a', role: 'admin' });
    renderHook(true);
    await flushPromises();
    expect(renderHook(true).notifications).toHaveLength(1);
    const pending = renderHook(true).refresh();
    authSession.setUser({ id: '2', username: 'b', role: 'admin' });
    expect(renderHook(true).notifications).toEqual([]);
    late.resolve(createListResponse([theirs], 1));
    await pending;
    await flushPromises();
    expect(renderHook(true).notifications.map((item) => item.id)).toEqual([mine.notificationId]);
    authSession.clear();
    expect(renderHook(true).notifications).toEqual([]);
  });

  it('a delete refused because another user signed in is not taken for a pending balloon', async () => {
    const known = createBackendNotification();
    notificationsApiMock.list.mockResolvedValue(createListResponse([known], 1));
    notificationsApiMock.delete.mockRejectedValue(new ApiError({ code: 'AUTH_IDENTITY_CHANGED', message: 'other', status: 409 }));
    renderHook(true);
    await flushPromises();
    await expect(renderHook(true).deleteNotification([known.notificationId, 'x'])).rejects.toMatchObject({ code: 'AUTH_IDENTITY_CHANGED' });
    expect(notificationsApiMock.delete).toHaveBeenCalledTimes(1);
  });

  it('a read with no list request in flight asks for nothing extra', async () => {
    const known = createBackendNotification();
    notificationsApiMock.list.mockResolvedValueOnce(createListResponse([known], 1));
    notificationsApiMock.markRead.mockResolvedValueOnce({ notification: { ...known, readAt: '2026-05-23T10:01:00.000Z' } });
    renderHook(true);
    await flushPromises();
    const callsBefore = notificationsApiMock.list.mock.calls.length;
    await renderHook(true).markAsRead(known.notificationId);
    await flushPromises();
    expect(notificationsApiMock.list.mock.calls.length).toBe(callsBefore);
  });
});

function createBackendNotification(
  overrides: Partial<BackendNotificationDto> = {},
): BackendNotificationDto {
  return {
    notificationId: '11111111-1111-4111-8111-111111111111',
    userId: '42',
    level: 'warning',
    title: 'Deadline warning',
    message: 'Deadline is near',
    entityType: 'order',
    entityId: '1001',
    sourceType: 'deadline',
    sourceId: '22222222-2222-4222-8222-222222222222',
    readAt: null,
    createdAt: '2026-05-23T09:00:00.000Z',
    ...overrides,
  };
}

function createListResponse(
  data: BackendNotificationDto[],
  unreadCount: number,
): NotificationListResponse {
  return {
    data,
    pagination: {
      page: 1,
      pageSize: 50,
      total: data.length,
      totalPages: 1,
    },
    unreadCount,
  };
}

function renderHook(enabled: boolean): BackendNotificationsState {
  reactHarness.beginRender();
  const state = useBackendNotifications(enabled);
  reactHarness.flushEffects();
  return state;
}

async function flushPromises(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((promiseResolve) => {
    resolve = promiseResolve;
  });

  return { promise, resolve };
}
