import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { CloseOutlined, FullscreenOutlined, LinkOutlined, MenuFoldOutlined, MenuUnfoldOutlined } from '@ant-design/icons';
import { Button, Dropdown, type MenuProps } from 'antd';
import { useLocation, useNavigate } from 'react-router-dom';
import { messengerApi } from '../../api/messengerApi';
import { useIsMobile } from '../../hooks/useDeviceTier';
import { useMessengerPanel } from '../../stores/messengerPanelStore';
import { useTabStore } from '../../stores/tabStore';
import { resolveTabLabel } from '../../utils/tabLabels';
import { erpLinkMarkdown, erpLinkOfTab, type ErpLink } from './erpLinks';
import { MessengerFrame, type MessengerFrameHandle } from './MessengerFrame';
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

const storedWidth = ({ key, usual }: (typeof LAYOUTS)['talk']) => Number(localStorage.getItem(key)) || usual;

function onWindowResize(listener: () => void) {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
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
  const [widths, setWidths] = useState(() => ({ talk: storedWidth(LAYOUTS.talk), sidebar: storedWidth(LAYOUTS.sidebar) }));
  // the account knows better (MessengerFrame onSidebar), this is until it answers
  const [sidebar, setSidebar] = useState(() => localStorage.getItem(SIDEBAR_KEY) !== 'false');
  const windowWidth = useSyncExternalStore(onWindowResize, () => window.innerWidth);
  const sidebarFits = !isMobile && windowWidth >= LAYOUTS.sidebar.min + VISIBLE_REST;
  const mode = sidebar && sidebarFits ? 'sidebar' : 'talk';
  const { min, max } = LAYOUTS[mode];
  const clampWidth = (value: number) => Math.round(Math.max(min, Math.min(value, max, windowWidth - VISIBLE_REST)));
  const width = clampWidth(widths[mode]);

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
    <section aria-label="Чат" className="messenger-panel" hidden={!open} style={{ width: isMobile ? undefined : width }}>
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
        <MessengerFrame handle={frameRef} onActivity={refreshStatus} onOpenPath={openPath} onReadyChange={setReady} onSidebar={applySidebar} />
      </div>
    </section>
  );
};

export default MessengerPanel;
