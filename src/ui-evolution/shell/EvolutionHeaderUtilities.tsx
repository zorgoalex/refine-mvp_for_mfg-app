import { Tooltip } from '../../ui/tooltipDelay';
import React from 'react';
import { Avatar, Button, Dropdown, Space, Switch, Typography } from 'antd';
import {
  DownOutlined,
  LogoutOutlined,
  MenuOutlined,
  MoonOutlined,
  QrcodeOutlined,
  SearchOutlined,
  SettingOutlined,
  SunOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useGetIdentity, useLogout } from '@refinedev/core';
import { useKBar } from '@refinedev/kbar';
import { useNavigate } from 'react-router-dom';
import { authSession } from '../../api/authSession';
import { GlobalSvgCutUploadAction } from '../../components/GlobalSvgCutUploadAction';
import { NotificationBell } from '../../components/NotificationBell';
import { ScreenshotToChatButton } from '../../components/ScreenshotToChatButton';
import { SendCurrentToChatButton } from '../../components/SendCurrentToChatButton';
import { ClientScreenGlobalIndicator } from '../../pages/clientScreen/ClientScreenGlobalIndicator';
import { featureFlags } from '../../config/featureFlags';
import { useAppTheme } from '../../theme/ThemeProvider';
import type { UserIdentity } from '../../types/auth';
import { authStorage } from '../../utils/auth';
import { canViewNavigationResource } from '../../utils/navigationPermissions';

const ROLE_NAMES: Record<string, string> = {
  admin: 'Администратор',
  manager: 'Менеджер',
  top_manager: 'Топ-менеджер',
  operator: 'Оператор',
  worker: 'Работник',
  packer: 'Упаковщик',
  viewer: 'Наблюдатель',
  onec_operator: 'Оператор интеграции 1С',
};

export interface EvolutionHeaderUtilitiesProps {
  onOpenSider?: () => void;
  searchLabel?: string;
  leadingClassName?: string;
  actionsClassName?: string;
  operational?: boolean;
  tablet?: boolean;
  /** «NewLine» keeps quick search in the sidebar, so the top bar holds only the actions. */
  hideSearch?: boolean;
}

export const EvolutionHeaderUtilities: React.FC<EvolutionHeaderUtilitiesProps> = ({
  onOpenSider,
  searchLabel = 'Быстрый переход',
  leadingClassName = '',
  actionsClassName = '',
  operational = false,
  tablet = false,
  hideSearch = false,
}) => {
  const { data: identity } = useGetIdentity<UserIdentity>();
  const { mutate: logout } = useLogout();
  const { query } = useKBar();
  const navigate = useNavigate();
  const { mode, setMode } = useAppTheme();
  const username = identity?.username || 'Пользователь';
  const roleName = ROLE_NAMES[identity?.role || ''] || identity?.role || '';
  const currentUser = featureFlags.useBackendPermissions ? authSession.getUser() : authStorage.getUser();
  const canScan =
    featureFlags.labels &&
    canViewNavigationResource('scan', currentUser, featureFlags.useBackendPermissions);
  const leadingClass = `evolution-header__leading${leadingClassName ? ` ${leadingClassName}` : ''}`;
  const actionsClass = `evolution-header__actions${actionsClassName ? ` ${actionsClassName}` : ''}`;

  return (
    <>
      <div className={leadingClass}>
        {onOpenSider ? (
          <Button
            aria-label="Открыть меню навигации"
            className="evolution-header__menu"
            icon={<MenuOutlined />}
            onClick={onOpenSider}
            type="text"
          />
        ) : null}
        {!tablet ? (
          hideSearch ? null : (
          <Button
            aria-label="Открыть быстрый переход"
            className="evolution-header__search"
            icon={<SearchOutlined />}
            onClick={() => query.toggle()}
            type="default"
          >
            <span>{searchLabel}</span>
            <kbd>Ctrl K</kbd>
          </Button>
          )
        ) : null}
      </div>

      <Space align="center" className={actionsClass} size={8}>
        {identity && operational ? (
          <span className="evolution-header__sync-state">
            <i aria-hidden="true" />
            Все изменения сохранены
          </span>
        ) : null}
        {/* the other variants have it beside the tabs */}
        {identity && operational ? <><ScreenshotToChatButton /><SendCurrentToChatButton /></> : null}
        {identity && !tablet ? <GlobalSvgCutUploadAction /> : null}
        {identity && canScan && !operational && !tablet ? (
          <Tooltip title="Сканер бирок">
            <Button
              aria-label="Сканер бирок"
              icon={<QrcodeOutlined />}
              onClick={() => navigate('/scan')}
              type="text"
            />
          </Tooltip>
        ) : null}
        {identity && !tablet ? <NotificationBell /> : null}
        {identity ? <ClientScreenGlobalIndicator /> : null}
        {identity && !operational && !tablet ? (
          <Tooltip title={mode === 'dark' ? 'Темная тема' : 'Светлая тема'}>
            <Switch
              aria-label="Переключить тему"
              checked={mode === 'dark'}
              checkedChildren={<MoonOutlined />}
              onChange={(checked) => setMode(checked ? 'dark' : 'light')}
              unCheckedChildren={<SunOutlined />}
            />
          </Tooltip>
        ) : null}
        {identity && !tablet ? (
          <Dropdown
            menu={{
              items: [
                {
                  key: 'user-info',
                  disabled: true,
                  label: (
                    <div className="evolution-header__identity-menu">
                      <strong>{username}</strong>
                      <span>{roleName}</span>
                    </div>
                  ),
                },
                { type: 'divider' },
                {
                  key: 'profile',
                  icon: <SettingOutlined />,
                  label: 'Личный кабинет',
                  onClick: () => navigate('/profile'),
                },
                { type: 'divider' },
                {
                  key: 'logout',
                  icon: <LogoutOutlined />,
                  label: 'Выйти',
                  onClick: () => logout(),
                },
              ],
            }}
            trigger={['click']}
          >
            <Button aria-label={`Меню пользователя ${username}`} className="evolution-header__identity" type="text">
              <Avatar icon={<UserOutlined />}>{username.slice(0, 1).toUpperCase()}</Avatar>
              <span className="evolution-header__identity-copy">
                <Typography.Text strong>{username}</Typography.Text>
                <Typography.Text type="secondary">{roleName}</Typography.Text>
              </span>
              <DownOutlined />
            </Button>
          </Dropdown>
        ) : null}
      </Space>
    </>
  );
};
