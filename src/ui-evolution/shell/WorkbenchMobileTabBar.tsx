import React from 'react';
import {
  AppstoreOutlined,
  CalendarOutlined,
  FileTextOutlined,
  MessageOutlined,
  QrcodeOutlined,
  TableOutlined,
} from '@ant-design/icons';
import { Badge } from 'antd';
import { useLocation, useNavigate } from 'react-router-dom';
import { isMessengerActive } from '../../config/messengerAccess';
import { useMessengerPanel } from '../../stores/messengerPanelStore';
import { useTabStore } from '../../stores/tabStore';
import { useEvolutionNavigation } from './useEvolutionNavigation';
import { isWorkbenchMobileTabActive, resolveWorkbenchMobileTabs, workbenchMobileTabTarget } from './workbenchMobileTabs';

const TAB_ICONS: Record<string, React.ReactNode> = {
  orders_view: <FileTextOutlined />,
  calendar: <CalendarOutlined />,
  'mdf-work-board': <TableOutlined />,
  scan: <QrcodeOutlined />,
};

export interface WorkbenchMobileTabBarProps {
  onOpenMore: () => void;
  moreOpen: boolean;
}

/** NewLine на телефоне: нижняя панель разделов; «Ещё» открывает полное меню. */
export const WorkbenchMobileTabBar: React.FC<WorkbenchMobileTabBarProps> = ({ onOpenMore, moreOpen }) => {
  const { canViewNavigation, resources } = useEvolutionNavigation();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const unread = useMessengerPanel((state) => state.status?.unread ?? 0);
  const openChat = useMessengerPanel((state) => state.toggle);
  const tabs = React.useMemo(
    () => resolveWorkbenchMobileTabs(new Set(resources.map((resource) => resource.name)), canViewNavigation),
    [canViewNavigation, resources],
  );

  return (
    <nav
      className="wb-mtabbar"
      aria-label="Основные разделы"
      data-has-scan={tabs.some((tab) => tab.resource === 'scan') || undefined}
    >
      {tabs.map((tab) => {
        const active = !moreOpen && isWorkbenchMobileTabActive(tab.route, pathname);
        return (
          <a
            key={tab.resource}
            href={tab.route}
            aria-current={active ? 'page' : undefined}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
              event.preventDefault();
              // раздел уже открыт вкладкой — вернуться туда же, с её поиском и фильтрами (?q= на МДФ-доске и т. п.)
              navigate(workbenchMobileTabTarget(tab.route, useTabStore.getState().tabs));
            }}
          >
            <span className="wb-mtabbar__icon" aria-hidden="true">{TAB_ICONS[tab.resource]}</span>
            {tab.label}
          </a>
        );
      })}
      {isMessengerActive() ? (
        <button type="button" onClick={pathname === '/messenger' ? undefined : openChat} data-active={(!moreOpen && pathname === '/messenger') || undefined}>
          <span className="wb-mtabbar__icon" aria-hidden="true">
            <Badge count={unread} size="small"><MessageOutlined style={{ color: 'inherit', fontSize: 20 }} /></Badge>
          </span>
          Чат
        </button>
      ) : null}
      <button type="button" aria-expanded={moreOpen} onClick={onOpenMore} data-active={moreOpen || undefined}>
        <span className="wb-mtabbar__icon" aria-hidden="true"><AppstoreOutlined /></span>
        Ещё
      </button>
    </nav>
  );
};
