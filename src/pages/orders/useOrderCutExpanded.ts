import { message } from 'antd';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { authSession } from '../../api/authSession';
import { currentPreferencesUserId, profileApi } from '../../api/profileApi';
import { useAppActivitySnapshot } from '../../performance/appActivityCoordinator';

// Show and edit can be mounted at the same time. Share the optimistic value and
// the save queue, but never carry either across a login (even of the same user).
function createMode(userId: string, generation: number) {
  const listeners = new Set<() => void>();
  const current = () => authSession.getSessionGeneration() === generation && currentPreferencesUserId() === userId;
  let expanded = false;
  let revision = 0;
  let saving: Promise<void> | null = null;
  let refreshAfterSave = false;
  let activeViews = 0;

  function set(value: boolean) {
    if (expanded === value) return;
    expanded = value;
    listeners.forEach((notify) => notify());
  }

  async function load(force: boolean) {
    if (!current()) return;
    if (saving) {
      refreshAfterSave ||= force;
      return;
    }
    const read = ++revision;
    try {
      const { preferences } = await profileApi.getPreferences({ force });
      if (current() && read === revision && typeof preferences.orderCutExpanded === 'boolean') {
        set(preferences.orderCutExpanded);
      }
    } catch {
      // Older servers and offline tabs can still use the compact link or the last local choice.
    }
  }

  function toggle() {
    if (!current()) return;
    const next = !expanded;
    const change = ++revision;
    set(next);
    const queued = (saving ?? Promise.resolve()).then(async () => {
      if (!current()) return;
      const { preferences } = await profileApi.updatePreferences({ orderCutExpanded: next });
      if (!current()) return;
      if (preferences.orderCutExpanded !== next) throw new Error('Unsupported cut view preference');
      channel?.postMessage({ userId });
    }).catch(() => {
      if (current() && revision === change) message.warning('Не удалось сохранить вид колонки «Раскрой» в профиле');
    }).finally(() => {
      if (saving !== queued) return;
      saving = null;
      if (refreshAfterSave) {
        refreshAfterSave = false;
        void load(true);
      }
    });
    saving = queued;
  }

  return {
    current, userId, toggle,
    activate(force: boolean) {
      activeViews += 1;
      // Another tab could have saved while this session had no order view listening yet.
      void load(force || revision === 0);
      return () => { activeViews -= 1; };
    },
    invalidate() {
      profileApi.invalidatePreferences();
      if (activeViews) void load(true);
    },
    snapshot: () => expanded,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

let mode: ReturnType<typeof createMode> | null = null;
let channel: BroadcastChannel | null = null;

function listenForChanges() {
  if (channel || typeof BroadcastChannel === 'undefined') return;
  channel = new BroadcastChannel('erp-order-cut-view');
  channel.addEventListener('message', (event) => {
    if (mode?.current() && event.data?.userId === mode.userId) mode.invalidate();
  });
}

function sessionMode() {
  if (mode?.current()) return mode;
  const userId = currentPreferencesUserId();
  mode = userId ? createMode(userId, authSession.getSessionGeneration()) : null;
  return mode;
}

const noSubscription = () => () => {};
const collapsed = () => false;

export function useOrderCutExpanded(active: boolean) {
  const view = useSyncExternalStore(authSession.subscribe, sessionMode, () => null);
  const expanded = useSyncExternalStore(view?.subscribe ?? noSubscription, view?.snapshot ?? collapsed, collapsed);
  const { activationRevision } = useAppActivitySnapshot();
  const activation = useRef(activationRevision);

  useEffect(() => {
    if (!view) return;
    listenForChanges();
    if (!active) return;
    const focus = activation.current !== activationRevision;
    activation.current = activationRevision;
    return view.activate(focus);
  }, [active, view, activationRevision]);

  return { expanded, toggle: useCallback(() => view?.toggle(), [view]) };
}
