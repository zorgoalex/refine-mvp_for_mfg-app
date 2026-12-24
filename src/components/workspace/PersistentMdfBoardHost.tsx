import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { MDF_BOARD_PREFETCH_EVENT } from '../../utils/siderMenuItems';
import { authSession } from '../../api/authSession';
import {
  isMdfBoardSnapshotReady,
  MDF_BOARD_SNAPSHOT_READY_EVENT,
  rememberMdfBoardOpened,
} from '../../utils/mdfBoardPrewarm';

const MdfWorkBoardPage = lazy(async () => ({
  default: (await import('../../pages/orderStatusBoard')).MdfWorkBoardPage,
}));

const MDF_ROUTE = '/mdf-work-board';

export const PersistentMdfBoardHost: React.FC<{ fallback: React.ReactNode }> = ({ fallback }) => {
  const location = useLocation();
  const active = location.pathname === MDF_ROUTE;
  const [mounted, setMounted] = useState(active);
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!active) return;
    setMounted(true);
    // habitual board users get its data warmed right after the next sign-in (App)
    rememberMdfBoardOpened(authSession.getUser()?.id);
  }, [active]);

  useEffect(() => {
    let idleId: number | null = null;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    const mountWhenIdle = () => {
      if (mounted) return;
      const idleWindow = window as Window & {
        requestIdleCallback?: (callback: IdleRequestCallback, options?: IdleRequestOptions) => number;
      };
      if (typeof idleWindow.requestIdleCallback === 'function') {
        idleId = idleWindow.requestIdleCallback(() => setMounted(true), { timeout: 30_000 });
      } else {
        timerId = globalThis.setTimeout(() => setMounted(true), 5_000);
      }
    };
    if (isMdfBoardSnapshotReady()) mountWhenIdle();
    window.addEventListener(MDF_BOARD_SNAPSHOT_READY_EVENT, mountWhenIdle);
    return () => {
      window.removeEventListener(MDF_BOARD_SNAPSHOT_READY_EVENT, mountWhenIdle);
      if (idleId !== null) window.cancelIdleCallback(idleId);
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [mounted]);

  useEffect(() => {
    const revealBeforeNavigation = () => {
      if (hostRef.current && mounted) hostRef.current.hidden = false;
    };
    window.addEventListener(MDF_BOARD_PREFETCH_EVENT, revealBeforeNavigation);
    return () => window.removeEventListener(MDF_BOARD_PREFETCH_EVENT, revealBeforeNavigation);
  }, [mounted]);

  if (!mounted) return null;
  return (
    <div ref={hostRef} hidden={!active} data-persistent-mdf-board="true">
      {/* Its own boundary: warming the hidden board must not hide the screen the user is on. */}
      <Suspense fallback={fallback}>
        <MdfWorkBoardPage active={active} />
      </Suspense>
    </div>
  );
};
