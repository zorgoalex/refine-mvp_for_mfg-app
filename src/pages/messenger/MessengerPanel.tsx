import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CloseOutlined, FullscreenOutlined, LinkOutlined } from '@ant-design/icons';
import { Button, Dropdown, type MenuProps } from 'antd';
import { useLocation, useNavigate } from 'react-router-dom';
import { useIsMobile } from '../../hooks/useDeviceTier';
import { useMessengerPanel } from '../../stores/messengerPanelStore';
import { useTabStore } from '../../stores/tabStore';
import { resolveTabLabel } from '../../utils/tabLabels';
import { erpLinkMarkdown, erpLinkOfTab, type ErpLink } from './erpLinks';
import { MessengerFrame, type MessengerFrameHandle } from './MessengerFrame';
import './messenger.css';

const WIDTH_KEY = 'erp.messengerPanel.width';
const MIN_WIDTH = 360;
const DEFAULT_WIDTH = 440;
const KEYBOARD_STEP = 24;

const clampWidth = (width: number) => Math.round(Math.min(Math.max(width, MIN_WIDTH), Math.max(MIN_WIDTH, window.innerWidth - 80)));

function storedWidth(): number {
  return Number(localStorage.getItem(WIDTH_KEY)) || DEFAULT_WIDTH;
}

/**
 * The chat over the current screen. Closing only hides it: the message being written and the place in the talk stay.
 * Not modal — the screen under it goes on working.
 */
export const MessengerPanel: React.FC = () => {
  const { open, close, post, postShown, refreshStatus } = useMessengerPanel();
  const tabs = useTabStore((state) => state.tabs);
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const frameRef = useRef<MessengerFrameHandle | null>(null);
  const [ready, setReady] = useState(false);
  const [width, setWidth] = useState(storedWidth);

  const links = useMemo(() => {
    const current = tabs.find((tab) => tab.key === pathname)
      ?? { key: pathname, path: `${pathname}${search}`, label: resolveTabLabel(pathname) };
    const found = [current, ...tabs].map(erpLinkOfTab).filter((link): link is ErpLink => link !== null);
    return found.filter((link, index) => found.findIndex((other) => other.path === link.path) === index);
  }, [pathname, search, tabs]);

  const openPath = useCallback((path: string) => {
    navigate(path);
    // on a phone the chat covers the whole screen
    if (isMobile) close();
  }, [close, isMobile, navigate]);

  useEffect(() => {
    if (!ready || !post) return;
    frameRef.current?.openPost(post);
    postShown();
  }, [post, postShown, ready]);

  const resize = (next: number) => {
    const value = clampWidth(next);
    setWidth(value);
    localStorage.setItem(WIDTH_KEY, String(value));
  };

  const menu: MenuProps = {
    items: [{
      key: 'open',
      type: 'group',
      label: 'Вставить ссылку на открытое в ERP',
      children: links.map((link) => ({ key: link.path, label: link.label })),
    }],
    onClick: ({ key }) => {
      const link = links.find(({ path }) => path === key);
      if (link) frameRef.current?.insertText(erpLinkMarkdown(link));
    },
  };

  return (
    <section aria-label="Чат" className="messenger-panel" hidden={!open} style={{ width: isMobile ? undefined : clampWidth(width) }}>
      <div
        aria-label="Ширина чата"
        aria-orientation="vertical"
        aria-valuemin={MIN_WIDTH}
        aria-valuenow={clampWidth(width)}
        className="messenger-panel__resizer"
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft') resize(width + KEYBOARD_STEP);
          if (event.key === 'ArrowRight') resize(width - KEYBOARD_STEP);
        }}
        onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) resize(window.innerWidth - event.clientX);
        }}
        role="separator"
        tabIndex={0}
      />
      <header className="messenger-panel__header">
        <strong>Чат</strong>
        <Dropdown
          disabled={!ready || links.length === 0}
          menu={menu}
          overlayClassName="messenger-panel__links"
          placement="bottomRight"
          trigger={['click']}
        >
          <Button icon={<LinkOutlined />} size="small">Ссылка</Button>
        </Dropdown>
        <Button
          aria-label="Открыть чат на весь экран"
          icon={<FullscreenOutlined />}
          onClick={() => { close(); navigate('/messenger'); }}
          size="small"
          title="На весь экран"
          type="text"
        />
        <Button aria-label="Закрыть чат" icon={<CloseOutlined />} onClick={close} size="small" title="Закрыть" type="text" />
      </header>
      <div className="messenger-panel__body">
        <MessengerFrame handle={frameRef} onActivity={refreshStatus} onOpenPath={openPath} onReadyChange={setReady} />
      </div>
    </section>
  );
};

export default MessengerPanel;
