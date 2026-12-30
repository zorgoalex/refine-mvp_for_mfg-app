import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { BorderBottomOutlined, BorderTopOutlined, CloseOutlined, ColumnHeightOutlined, FullscreenOutlined, LinkOutlined, MenuFoldOutlined, MenuUnfoldOutlined } from '@ant-design/icons';
import { Button, Dropdown, type MenuProps } from 'antd';
import { useNavigate } from 'react-router-dom';
import { messengerApi } from '../../api/messengerApi';
import { ScreenshotToChatButton } from '../../components/ScreenshotToChatButton';
import { useIsMobile } from '../../hooks/useDeviceTier';
import { useMessengerPanel } from '../../stores/messengerPanelStore';
import { useTabStore } from '../../stores/tabStore';
import { erpLinkMarkdown, erpLinkOfTab, type ErpLink } from './erpLinks';
import { MessengerFrame, type MessengerFrameHandle } from './MessengerFrame';
import { useCurrentErpTab } from './useCurrentErpTab';
import './messenger.css';

/** The chat shows the list of talks beside the talk itself in a frame wider than 768 pixels, else over it. */
const LAYOUTS = {
  talk: { key: 'erp.messengerPanel.width', min: 360, usual: 440, max: 768 },
  sidebar: { key: 'erp.messengerPanel.sidebarWidth', min: 780, usual: 840, max: Infinity },
};
const SIDEBAR_KEY = 'erp.messengerPanel.sidebar';
/** Of the screen under the chat. */
const VISIBLE_REST = 80;
const KEYBOARD_STEP = 24;

type Dock = 'full' | 'top' | 'bottom';
const DOCKS: Record<Dock, { label: string; icon: React.ReactNode }> = {
  full: { label: 'На всю высоту', icon: <ColumnHeightOutlined /> },
  top: { label: 'Половина сверху', icon: <BorderTopOutlined /> },
  bottom: { label: 'Половина снизу', icon: <BorderBottomOutlined /> },
};
const DOCK_KEY = 'erp.messengerPanel.dock';
/** Half of a lower window has no room for a talk. */
const HALF_MIN_WINDOW = 600;

const storedDock = (): Dock => {
  const value = localStorage.getItem(DOCK_KEY);
  return value === 'top' || value === 'bottom' ? value : 'full';
};

const storedWidth = ({ key, usual }: (typeof LAYOUTS)['talk']) => Number(localStorage.getItem(key)) || usual;

function onWindowResize(listener: () => void) {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
}

/**
 * The one chat of the ERP page: over the current screen, or on its own screen in the place MessengerPage keeps for it.
 * Closing only hides it: the message being written and the place in the talk stay. Not modal — the screen under it goes
 * on working.
 */
export const MessengerPanel: React.FC = () => {
  const { open, page, close, post, postShown, refreshStatus } = useMessengerPanel();
  const tabs = useTabStore((state) => state.tabs);
  const current = useCurrentErpTab();
  const onPage = current.key === '/messenger';
  const shown = onPage ? page !== null : open;
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const frameRef = useRef<MessengerFrameHandle | null>(null);
  const [ready, setReady] = useState(false);
  const [widths, setWidths] = useState(() => ({ talk: storedWidth(LAYOUTS.talk), sidebar: storedWidth(LAYOUTS.sidebar) }));
  // the account knows better (MessengerFrame onSidebar), this is until it answers
  const [sidebar, setSidebar] = useState(() => localStorage.getItem(SIDEBAR_KEY) !== 'false');
  const [chosenDock, setChosenDock] = useState(storedDock);
  const halfFits = useSyncExternalStore(onWindowResize, () => window.innerHeight >= HALF_MIN_WINDOW);
  const dock = halfFits ? chosenDock : 'full';
  const windowWidth = useSyncExternalStore(onWindowResize, () => window.innerWidth);
  const sidebarFits = !isMobile && windowWidth >= LAYOUTS.sidebar.min + VISIBLE_REST;
  const mode = sidebar && sidebarFits ? 'sidebar' : 'talk';
  const { min, max } = LAYOUTS[mode];
  const clampWidth = (value: number) => Math.round(Math.max(min, Math.min(value, max, windowWidth - VISIBLE_REST)));
  const width = clampWidth(widths[mode]);

  const found = [current, ...tabs].map(erpLinkOfTab).filter((link): link is ErpLink => link !== null);
  const links = found.filter((link, index) => found.findIndex((other) => other.path === link.path) === index);

  const openPath = useCallback((path: string) => {
    navigate(path);
    // on a phone the chat of the full height covers the whole screen
    if (isMobile && dock === 'full') close();
  }, [close, dock, isMobile, navigate]);

  useEffect(() => {
    if (!ready || !post || !shown) return;
    frameRef.current?.openPost(post);
    postShown();
  }, [post, postShown, ready, shown]);

  const resize = (next: number) => {
    const value = clampWidth(next);
    setWidths((current) => ({ ...current, [mode]: value }));
    localStorage.setItem(LAYOUTS[mode].key, String(value));
  };

  const applySidebar = useCallback((value: boolean) => {
    setSidebar(value);
    localStorage.setItem(SIDEBAR_KEY, String(value));
  }, []);
  const toggleSidebar = () => {
    applySidebar(!sidebar);
    // not saved: this browser remembers it anyway
    messengerApi.updatePanel({ sidebar: !sidebar }).catch(() => undefined);
  };

  const dockMenu: MenuProps = {
    items: Object.entries(DOCKS).map(([key, { label, icon }]) => ({ key, label, icon })),
    selectedKeys: [dock],
    onClick: ({ key }) => {
      setChosenDock(key as Dock);
      localStorage.setItem(DOCK_KEY, key);
    },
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
    <section
      aria-label="Чат"
      className="messenger-panel"
      data-dock={onPage ? undefined : dock}
      data-page={onPage || undefined}
      data-shown={shown}
      style={onPage ? page ?? undefined : { width: isMobile ? undefined : width }}
    >
      <div
        aria-label="Ширина чата"
        aria-orientation="vertical"
        aria-valuemin={min}
        aria-valuenow={width}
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
        <Button aria-label="Закрыть чат" icon={<CloseOutlined />} onClick={close} size="small" title="Закрыть" type="text" />
        {sidebarFits ? (
          <Button
            aria-label={sidebar ? 'Скрыть список чатов' : 'Показать список чатов'}
            aria-pressed={sidebar}
            icon={sidebar ? <MenuFoldOutlined /> : <MenuUnfoldOutlined />}
            onClick={toggleSidebar}
            size="small"
            title={sidebar ? 'Скрыть список чатов' : 'Показать список чатов'}
            type="text"
          />
        ) : null}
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
        <ScreenshotToChatButton size="small" />
        {halfFits ? (
          <Dropdown menu={dockMenu} overlayClassName="messenger-panel__links" placement="bottomRight" trigger={['click']}>
            <Button
              aria-label={`Высота чата: ${DOCKS[dock].label.toLowerCase()}`}
              icon={DOCKS[dock].icon}
              size="small"
              title="Высота и положение чата"
              type="text"
            />
          </Dropdown>
        ) : null}
        <Button
          aria-label="Открыть чат на весь экран"
          icon={<FullscreenOutlined />}
          onClick={() => { close(); navigate('/messenger'); }}
          size="small"
          title="На весь экран"
          type="text"
        />
      </header>
      <div className="messenger-panel__body">
        <MessengerFrame handle={frameRef} onActivity={refreshStatus} onOpenPath={openPath} onReadyChange={setReady} onSidebar={applySidebar} shown={shown} />
      </div>
    </section>
  );
};

export default MessengerPanel;
