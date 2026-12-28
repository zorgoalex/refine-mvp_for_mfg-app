import React, { lazy, Suspense, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { MessageOutlined } from '@ant-design/icons';
import { Badge, Button } from 'antd';
import { useLocation } from 'react-router-dom';
import { isMessengerActive } from '../config/messengerAccess';
import { isTabletTier, useDeviceTier } from '../hooks/useDeviceTier';
import { useMessengerPanel } from '../stores/messengerPanelStore';
import './messengerDock.css';

const MessengerPanel = lazy(() => import('../pages/messenger/MessengerPanel'));

/** An open chat reports news by itself, at once (MessengerFrame onActivity). */
const STATUS_INTERVAL_MS = 15_000;

/**
 * The chat over any screen. Its button is in the status bar (MessengerStatusBar) and in the bottom bar of a phone. Where
 * they are not in sight — on tablets, under a dialog, on a full-screen drawing — a round button takes their place.
 */
export const MessengerDock: React.FC = () => {
  const { open, status, toggle, close, refreshStatus, reset } = useMessengerPanel();
  const { pathname } = useLocation();
  const tier = useDeviceTier();
  const [loaded, setLoaded] = useState(false);
  const active = isMessengerActive();
  const onChatPage = pathname === '/messenger';

  useEffect(() => { if (open) setLoaded(true); }, [open]);
  // the page shows the same chat
  useEffect(() => { if (onChatPage) close(); }, [close, onChatPage]);
  useEffect(() => reset, [reset]);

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
    </>,
    document.body,
  );
};
