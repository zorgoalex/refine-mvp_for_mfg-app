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

/** The first chat takes megabytes: the browser fetches them at its lowest priority and keeps them in its cache. */
function prefetchChat(): void {
  const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } };
  if (connection?.saveData) return;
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

  useEffect(() => { if (open) setLoaded(true); }, [open]);
  // the page shows the same chat
  useEffect(() => { if (onChatPage) close(); }, [close, onChatPage]);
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
