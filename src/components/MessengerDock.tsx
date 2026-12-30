import React, { lazy, Suspense, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { MessageOutlined } from '@ant-design/icons';
import { Badge, Button } from 'antd';
import { useLocation } from 'react-router-dom';
import { messengerApi } from '../api/messengerApi';
import { isMessengerActive } from '../config/messengerAccess';
import { isTabletTier, useDeviceTier } from '../hooks/useDeviceTier';
import { useSendToChat } from '../stores/sendToChatStore';
import { useMessengerPanel } from '../stores/messengerPanelStore';
import './messengerDock.css';

const MessengerPanel = lazy(() => import('../pages/messenger/MessengerPanel'));
const SendToChatDialog = lazy(() => import('./SendToChatDialog'));

/** An open chat reports news by itself, at once (MessengerFrame onActivity). */
const STATUS_INTERVAL_MS = 15_000;

/** After the ERP screen has loaded its own data. */
const PREFETCH_DELAY_MS = 8_000;

/** Who has used the chat in this browser gets it started ahead; for the others only the files are fetched. */
const USED_KEY = 'erp.messengerPanel.used';
const START_AHEAD_DELAY_MS = 5_000;

const savesData = () => (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;

/** Runs once the page has been in sight for a while and is idle; a background tab waits for its turn. */
function whenIdleInSight(run: () => void, delay: number): () => void {
  let timer: number | undefined;
  let idle: number | undefined;
  const arm = () => {
    window.clearTimeout(timer);
    if (document.visibilityState !== 'visible') return;
    timer = window.setTimeout(() => {
      document.removeEventListener('visibilitychange', arm);
      if (typeof window.requestIdleCallback === 'function') idle = window.requestIdleCallback(run, { timeout: 5_000 });
      else run();
    }, delay);
  };
  document.addEventListener('visibilitychange', arm);
  arm();
  return () => {
    document.removeEventListener('visibilitychange', arm);
    window.clearTimeout(timer);
    if (idle !== undefined) window.cancelIdleCallback(idle);
  };
}

/** The first chat takes megabytes: the browser fetches them at its lowest priority and keeps them in its cache. */
function prefetchChat(): void {
  if (savesData()) return;
  messengerApi.files().then(({ urls }) => {
    for (const href of urls) {
      const link = document.createElement('link');
      link.rel = 'prefetch';
      link.href = href;
      document.head.append(link);
    }
  }, () => undefined);
}

/**
 * The chat over any screen. Its button is in the status bar (MessengerStatusBar) and in the bottom bar of a phone. Where
 * they are not in sight — on tablets, under a dialog, on a full-screen drawing — a round button takes their place.
 */
export const MessengerDock: React.FC = () => {
  const { open, status, toggle, close, refreshStatus, reset } = useMessengerPanel();
  const { link: linkToSend, close: closeSending } = useSendToChat();
  const { pathname } = useLocation();
  const tier = useDeviceTier();
  const [loaded, setLoaded] = useState(false);
  const active = isMessengerActive();
  const onChatPage = pathname === '/messenger';

  useEffect(() => {
    if (!open && !onChatPage) return;
    setLoaded(true);
    localStorage.setItem(USED_KEY, '1');
  }, [onChatPage, open]);
  // the page shows the same chat
  useEffect(() => { if (onChatPage && open) close(); }, [close, onChatPage, open]);
  useEffect(() => () => { reset(); closeSending(); }, [closeSending, reset]);

  useEffect(() => {
    if (!active) return undefined;
    const refresh = () => { if (document.visibilityState === 'visible') refreshStatus(); };
    refresh();
    const timer = window.setInterval(refresh, STATUS_INTERVAL_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [active, refreshStatus]);

  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setTimeout(prefetchChat, PREFETCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [active]);

  useEffect(() => {
    // a phone has little memory to keep a chat nobody may open
    if (!active || loaded || tier === 'phone' || savesData() || localStorage.getItem(USED_KEY) !== '1') return undefined;
    return whenIdleInSight(() => setLoaded(true), START_AHEAD_DELAY_MS);
  }, [active, loaded, tier]);

  if (!active) return null;
  return createPortal(
    <>
      {open || onChatPage || tier === 'phone' ? null : (
        <Badge className="messenger-fab" count={status?.unread ?? 0} data-always={isTabletTier(tier)} size="small">
          <Button
            aria-label="Открыть чат"
            icon={<MessageOutlined />}
            onClick={toggle}
            shape="circle"
            size="large"
            title="Чат"
            type="primary"
          />
        </Badge>
      )}
      {loaded ? <Suspense fallback={null}><MessengerPanel /></Suspense> : null}
      {linkToSend ? (
        <Suspense fallback={null}>
          <SendToChatDialog key={linkToSend.path} link={linkToSend} onClose={closeSending} />
        </Suspense>
      ) : null}
    </>,
    document.body,
  );
};
