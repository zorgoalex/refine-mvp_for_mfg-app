import { useConfigurationStickyTabs } from './useConfigurationStickyTabs';
import { Tooltip, Table } from '../../ui/tooltipDelay';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Card,
  Tabs,
  Typography,
  Space,
  InputNumber,
  Input,
  Button,
  message,
  Spin,
  Checkbox,
} from 'antd';
import { useList, useResource } from '@refinedev/core';
import {
  SettingOutlined,
  FileTextOutlined,
  EyeOutlined,
  DollarOutlined,
  CheckOutlined,
  CloseOutlined,
  CameraOutlined,
  BuildOutlined,
  ClockCircleOutlined,
  BellOutlined,
  ApartmentOutlined,
  ScissorOutlined,
  TagsOutlined,
  FileExcelOutlined,
  SafetyCertificateOutlined,
  MessageOutlined,
  ShoppingOutlined,
  DesktopOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { useAppSettings, SETTING_KEYS, CurrencySettings } from '../../hooks/useAppSettings';
import { featureFlags } from '../../config/featureFlags';
import { bitrix24MenuConfig } from '../../config/bitrix24';
import { VlmConfigTab } from './VlmConfigTab';
import { ProductionWorkflowTab } from './components/ProductionWorkflowTab';
import { ReworkReasonsConfigTab } from './components/ReworkReasonsConfigTab';
import { DbReaderAgentsConfigTab } from './components/DbReaderAgentsConfigTab';
import { DeadlineTransitionRulesConfig } from './components/DeadlineTransitionRulesConfig';
import { StatusAutomationConfig } from './components/StatusAutomationConfig';
import { MessageProcessingConfig } from './components/MessageProcessingConfig';
import { NotificationsConfigTab } from './components/NotificationsConfigTab';
import { OrgStructureConfig } from './components/OrgStructureConfig';
import { CutConfigTab } from './components/CutConfigTab';
import { LabelsConfigTab } from './components/LabelsConfigTab';
import { FinancialLayerAccessMatrix } from './components/FinancialLayerAccessMatrix';
import { UserScreenVisibility } from './components/UserScreenVisibility';
import { VISIBILITY_NOT_APPLICABLE } from './components/UserScreenVisibility';
import { roleReadsVisibilitySettings } from '../../utils/resourcePermissions';
import { createVisibilityWriter, type VisibilityWriter } from '../../utils/visibilityWriter';
import { Segmented } from '../../ui/Segmented';
import { ExportTemplatesConfigTab } from './components/ExportTemplatesConfigTab';
import { ProductionThresholdsConfigTab } from './components/ProductionThresholdsConfigTab';
import { ProcurementSettingsTab } from './components/ProcurementSettingsTab';
import { ClientScreenSettingsTab } from './components/ClientScreenSettingsTab';
import {
  RolesPermissionsMatrixTab,
  canViewRolesMatrixTab,
} from './components/RolesPermissionsMatrixTab';
import {
  WhatsAppAutomationConfig,
  WhatsAppConnectionConfig,
  WhatsAppTechnicalLogsConfig,
} from './components/WhatsAppConfigTabs';
import { can } from '../../utils/permissions';
import { dailyDigestTabVisible } from './components/DailyOrderDigestConfig';
import { MessageBroadcastsTab } from './components/broadcasts/MessageBroadcastsTab';
import { authSession } from '../../api/authSession';
import { authStorage } from '../../utils/auth';
import {
  buildInitialResourceVisibility,
  canViewResourceForUser,
  getMenuResources,
  normalizeRoleKey,
  normalizeRoleVisibilityMatrix,
  type RoleVisibilityMatrix,
  type VisibilityRole,
} from '../../utils/resourceVisibility';
import { RESOURCE_LABELS } from '../../utils/tabLabels';
import {
  OperationalPageHeader,
  useOperationalUi,
} from '../../ui-operational/OperationalPrimitives';

import { useOptionalUiVariant } from '../../ui-variant/UiVariantProvider';
import {
  CONFIGURATION_SECTION_DESCRIPTIONS,
  buildConfigurationNav,
  configurationSectionHasOwnHeading,
  configurationTabVisibilityResources,
  filterConfigurationNav,
  filterConfigurationTabsByVisibility,
} from './configurationSections';

const { Text } = Typography;

const CONFIGURATION_NAV_HIDDEN_KEY = 'erp.configuration.navHidden';

const readConfigurationNavHidden = (): boolean => {
  try {
    return window.localStorage.getItem(CONFIGURATION_NAV_HIDDEN_KEY) === '1';
  } catch {
    return false;
  }
};

export const CONFIGURATION_ACTIVE_TAB_STORAGE_KEY = 'configuration:activeTab';

export const resolveConfigurationActiveTab = (
  storedKey: string | null | undefined,
  availableKeys: string[],
): string => {
  if (storedKey && availableKeys.includes(storedKey)) return storedKey;
  return availableKeys[0] ?? 'orders';
};

export const filterConfigurationTabItems = <T extends { key: string }>(
  items: T[],
  generalSettingsVisible: boolean,
  deadlineSettingsVisible: boolean,
  whatsappSettingsVisible = false,
  messageProcessingVisible = false,
  dailyDigestVisible = false,
  procurementSettingsVisible = false,
  /** «Уведомления» shows to anyone who sees at least one of its sub-items (rules, 1C alerts, WhatsApp channel). */
  notificationsVisible = false,
): T[] =>
  items.filter((item) => {
    if (item.key === 'notification-rules') return notificationsVisible;
    if (item.key === 'message-processing') return messageProcessingVisible;
    if (item.key === 'daily-order-digest') return dailyDigestVisible;
    if (item.key === 'whatsapp-connection' || item.key === 'whatsapp-automation' || item.key === 'whatsapp-technical-logs') {
      return whatsappSettingsVisible;
    }
    if (item.key === 'procurement-settings') return procurementSettingsVisible;
    // Added only for holders of references.manage (backend permissions).
    if (item.key === 'rework-reasons') return true;
    // Added only for holders of db_reader.manage (explicit grant only).
    if (item.key === 'db-reader-agents') return true;
    if (generalSettingsVisible) return true;
    if (deadlineSettingsVisible && item.key === 'production') return true;
    return false;
  });

const readStoredConfigurationActiveTab = (): string | null => {
  try {
    return window.sessionStorage.getItem(CONFIGURATION_ACTIVE_TAB_STORAGE_KEY);
  } catch {
    return null;
  }
};

const writeStoredConfigurationActiveTab = (key: string): void => {
  try {
    window.sessionStorage.setItem(CONFIGURATION_ACTIVE_TAB_STORAGE_KEY, key);
  } catch {
    // Ignore storage failures; tab selection still works for the current mount.
  }
};

interface RoleRow {
  role_id: number | string;
  role_name: string;
  is_active?: boolean;
}

// ============================================================================
// Компонент редактируемого поля настройки
// ============================================================================
interface EditableSettingFieldProps {
  label: string;
  value: string | number | null | undefined;
  onSave: (value: any) => Promise<void>;
  type?: 'number' | 'text';
  placeholder?: string;
  suffix?: string;
  emptyText?: string;
  hint?: string;
  formatter?: (value: number | string | undefined) => string;
  parser?: (value: string | undefined) => number | string;
}

const EditableSettingField: React.FC<EditableSettingFieldProps> = ({
  label,
  value,
  onSave,
  type = 'text',
  placeholder = 'не задано',
  suffix,
  emptyText = 'не задано',
  hint,
  formatter,
  parser,
}) => {
  const [isEditing, setIsEditing] = useState(false);
  const [editValue, setEditValue] = useState<any>(value);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setEditValue(value);
  }, [value]);

  const handleDoubleClick = () => {
    setEditValue(value);
    setIsEditing(true);
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await onSave(editValue);
      setIsEditing(false);
      message.success('Сохранено');
    } catch (error) {
      message.error('Ошибка сохранения');
    } finally {
      setIsSaving(false);
    }
  };

  const handleCancel = () => {
    setEditValue(value);
    setIsEditing(false);
  };

  const formatDisplayValue = (val: any): string => {
    if (val === null || val === undefined || val === '') {
      return emptyText;
    }
    if (type === 'number' && typeof val === 'number') {
      return val.toLocaleString('ru-RU') + (suffix ? ` ${suffix}` : '');
    }
    return String(val) + (suffix ? ` ${suffix}` : '');
  };

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        marginBottom: 12,
      }}
    >
      <Text strong style={{ minWidth: 200 }}>
        {label}:
      </Text>

      {isEditing ? (
        <>
          {type === 'number' ? (
            <InputNumber
              value={editValue}
              onChange={(val) => setEditValue(val)}
              min={0}
              style={{ width: 150 }}
              placeholder={placeholder}
              formatter={formatter as any}
              parser={parser as any}
              autoFocus
            />
          ) : (
            <Input
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              style={{ width: 150 }}
              placeholder={placeholder}
              autoFocus
            />
          )}
          <Tooltip title="Сохранить">
            <Button
              type="primary"
              icon={<CheckOutlined />}
              size="small"
              onClick={handleSave}
              loading={isSaving}
            />
          </Tooltip>
          <Tooltip title="Отмена">
            <Button
              icon={<CloseOutlined />}
              size="small"
              onClick={handleCancel}
              disabled={isSaving}
            />
          </Tooltip>
        </>
      ) : (
        <>
          <Tooltip title="Двойной клик для редактирования">
            <Text
              onDoubleClick={handleDoubleClick}
              style={{
                cursor: 'pointer',
                padding: '4px 8px',
                borderRadius: 4,
                backgroundColor: '#fafafa',
                border: '1px solid #d9d9d9',
                minWidth: 150,
                display: 'inline-block',
              }}
            >
              {formatDisplayValue(value)}
            </Text>
          </Tooltip>
          {hint && (value === null || value === undefined) && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              ({hint})
            </Text>
          )}
        </>
      )}
    </div>
  );
};

// ============================================================================
// Вкладка: Настройки заказов
// ============================================================================
const OrdersConfigTab: React.FC = () => {
  const { getSetting, saveSetting, isLoading } = useAppSettings();

  const minOrderAmount = getSetting<number>(SETTING_KEYS.ORDERS_MIN_TOTAL_AMOUNT);

  const handleSaveMinAmount = async (value: number | null) => {
    await saveSetting(SETTING_KEYS.ORDERS_MIN_TOTAL_AMOUNT, value, 'Минимальная сумма заказа');
  };

  if (isLoading) {
    return (
      <div style={{ padding: '32px', textAlign: 'center' }}>
        <Spin />
      </div>
    );
  }

  return (
    <div style={{ padding: '16px 0' }}>
      <EditableSettingField
        label="Минимальная сумма заказа"
        value={minOrderAmount}
        onSave={handleSaveMinAmount}
        type="number"
        suffix="₸"
        hint="ограничение отсутствует"
        formatter={(value) => (value ? `${value}`.replace(/\B(?=(\d{3})+(?!\d))/g, ' ') : '')}
        parser={(value) => Number(value?.replace(/\s/g, '') || 0)}
      />
    </div>
  );
};

// ============================================================================
// Вкладка: Настройки финансов
// ============================================================================
const FinanceConfigTab: React.FC = () => {
  const { getSetting, saveSetting, isLoading } = useAppSettings();

  const currency = getSetting<CurrencySettings>(SETTING_KEYS.APP_CURRENCY);

  const [isEditing, setIsEditing] = useState(false);
  const [editCode, setEditCode] = useState(currency?.code || 'KZT');
  const [editSymbol, setEditSymbol] = useState(currency?.symbol || '₸');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (currency) {
      setEditCode(currency.code);
      setEditSymbol(currency.symbol);
    }
  }, [currency]);

  const handleDoubleClick = () => {
    setEditCode(currency?.code || 'KZT');
    setEditSymbol(currency?.symbol || '₸');
    setIsEditing(true);
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await saveSetting(
        SETTING_KEYS.APP_CURRENCY,
        { code: editCode, symbol: editSymbol },
        'Базовая валюта приложения',
      );
      setIsEditing(false);
      message.success('Сохранено');
    } catch (error) {
      message.error('Ошибка сохранения');
    } finally {
      setIsSaving(false);
    }
  };

  const handleCancel = () => {
    setEditCode(currency?.code || 'KZT');
    setEditSymbol(currency?.symbol || '₸');
    setIsEditing(false);
  };

  if (isLoading) {
    return (
      <div style={{ padding: '32px', textAlign: 'center' }}>
        <Spin />
      </div>
    );
  }

  return (
    <div style={{ padding: '16px 0' }}>
      <Text strong style={{ display: 'block', marginBottom: 16 }}>
        Базовая валюта приложения
      </Text>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          marginBottom: 12,
        }}
      >
        <Text style={{ minWidth: 200 }}>Код валюты:</Text>

        {isEditing ? (
          <Input
            value={editCode}
            onChange={(e) => setEditCode(e.target.value.toUpperCase())}
            style={{ width: 100 }}
            maxLength={3}
            autoFocus
          />
        ) : (
          <Tooltip title="Двойной клик для редактирования">
            <Text
              onDoubleClick={handleDoubleClick}
              style={{
                cursor: 'pointer',
                padding: '4px 8px',
                borderRadius: 4,
                backgroundColor: '#fafafa',
                border: '1px solid #d9d9d9',
                minWidth: 100,
                display: 'inline-block',
              }}
            >
              {currency?.code || 'KZT'}
            </Text>
          </Tooltip>
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <Text style={{ minWidth: 200 }}>Символ валюты:</Text>

        {isEditing ? (
          <>
            <Input
              value={editSymbol}
              onChange={(e) => setEditSymbol(e.target.value)}
              style={{ width: 100 }}
              maxLength={5}
            />
            <Tooltip title="Сохранить">
              <Button
                type="primary"
                icon={<CheckOutlined />}
                size="small"
                onClick={handleSave}
                loading={isSaving}
              />
            </Tooltip>
            <Tooltip title="Отмена">
              <Button
                icon={<CloseOutlined />}
                size="small"
                onClick={handleCancel}
                disabled={isSaving}
              />
            </Tooltip>
          </>
        ) : (
          <Tooltip title="Двойной клик для редактирования">
            <Text
              onDoubleClick={handleDoubleClick}
              style={{
                cursor: 'pointer',
                padding: '4px 8px',
                borderRadius: 4,
                backgroundColor: '#fafafa',
                border: '1px solid #d9d9d9',
                minWidth: 100,
                display: 'inline-block',
              }}
            >
              {currency?.symbol || '₸'}
            </Text>
          </Tooltip>
        )}
      </div>
      <FinancialLayerAccessMatrix />
    </div>
  );
};

// ============================================================================
// Вкладка: Видимость таблиц для ролей
// ============================================================================
const TableVisibilityByRoleTab: React.FC = () => {
  const { resources } = useResource();
  const { getSetting, saveSetting, isLoading: isSettingsLoading } = useAppSettings();
  const { data: rolesData, isLoading: isRolesLoading } = useList<RoleRow>({
    resource: 'roles',
    pagination: { mode: 'off' },
    filters: [{ field: 'is_active', operator: 'in', value: [true, false] }],
    queryOptions: { refetchOnWindowFocus: false },
  });

  const roles = useMemo(
    () => (rolesData?.data ?? []).filter((role) => role.is_active !== false),
    [rolesData],
  );
  const menuResources = useMemo(
    () =>
      getMenuResources(
        resources,
        RESOURCE_LABELS,
        [
          ...(bitrix24MenuConfig
            ? [
                {
                  name: 'crm',
                  label: bitrix24MenuConfig.label,
                  route: bitrix24MenuConfig.url,
                },
              ]
            : []),
          // Вкладки «Конфигурации» — строками «Конфигурация → …» рядом с самим экраном.
          ...configurationTabVisibilityResources(),
        ],
      ),
    [resources],
  );
  const rawVisibility = getSetting<RoleVisibilityMatrix>(SETTING_KEYS.RESOURCE_VISIBILITY_BY_ROLE);
  const savedMatrix = useMemo(() => normalizeRoleVisibilityMatrix(rawVisibility), [rawVisibility]);
  const [visibilityMode, setVisibilityMode] = useState<'roles' | 'users'>('roles');
  // One writer for both modes: the setting is a single JSON value, each write builds on the
  // previous one and the controls are locked until it is stored.
  const saveSettingRef = useRef(saveSetting);
  saveSettingRef.current = saveSetting;
  const writerRef = useRef<VisibilityWriter | null>(null);
  if (!writerRef.current) {
    writerRef.current = createVisibilityWriter(savedMatrix, (next) => saveSettingRef.current(
      SETTING_KEYS.RESOURCE_VISIBILITY_BY_ROLE,
      next,
      'Видимость пунктов меню по ролям и пользователям',
    ));
  }
  const [localMatrix, setLocalMatrix] = useState(savedMatrix);
  const [visibilitySaving, setVisibilitySaving] = useState(false);
  // Nothing is written before the stored setting is loaded (a write replaces the whole value).
  const visibilityLocked = visibilitySaving || isSettingsLoading;
  useEffect(() => {
    if (writerRef.current?.sync(savedMatrix)) setLocalMatrix(savedMatrix);
  }, [savedMatrix]);
  const matrix = useMemo(
    () => buildInitialResourceVisibility(menuResources, roles, localMatrix),
    [menuResources, roles, localMatrix],
  );

  const applyVisibility = async (
    update: (current: RoleVisibilityMatrix) => RoleVisibilityMatrix,
    success: string,
  ) => {
    const writer = writerRef.current!;
    setVisibilitySaving(true);
    try {
      await writer.apply(update);
      message.success(success);
    } catch {
      message.error('Не удалось сохранить видимость');
    } finally {
      setLocalMatrix(writer.current);
      setVisibilitySaving(writer.pending > 0);
    }
  };

  const handleToggle = (resourceName: string, role: VisibilityRole, checked: boolean) => {
    const roleKey = normalizeRoleKey(role);
    return applyVisibility((current) => {
      const built = buildInitialResourceVisibility(menuResources, roles, current);
      return {
        ...built,
        [resourceName]: {
          ...(built[resourceName] ?? {}),
          [roleKey]: checked,
        },
      };
    }, 'Видимость обновлена');
  };

  const columns = [
    {
      title: 'Таблица / пункт меню',
      dataIndex: 'label',
      key: 'label',
      fixed: 'left' as const,
      width: 260,
      render: (_: string, record: { name: string; label: string; route: string }) => (
        <Space direction="vertical" size={0}>
          <Text strong>{record.label}</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {record.route}
          </Text>
        </Space>
      ),
    },
    ...roles.map((role) => {
      const roleKey = normalizeRoleKey(role);
      // A role that never reads the setting (1C integration operator): hiding would silently do nothing.
      const applies = roleReadsVisibilitySettings(roleKey);
      return {
        title: applies ? role.role_name || roleKey : (
          <span title={VISIBILITY_NOT_APPLICABLE}>{role.role_name || roleKey} · не применяется</span>
        ),
        dataIndex: roleKey,
        key: roleKey,
        align: 'center' as const,
        width: 140,
        render: (_: unknown, record: { name: string }) => (
          <span title={applies ? undefined : VISIBILITY_NOT_APPLICABLE}>
            <Checkbox
              checked={matrix[record.name]?.[roleKey] ?? true}
              disabled={visibilityLocked || !applies}
              onChange={(event) => void handleToggle(record.name, role, event.target.checked)}
            />
          </span>
        ),
      };
    }),
  ];

  return (
    <div style={{ padding: '16px 0' }}>
      <Segmented
        value={visibilityMode}
        disabled={visibilityLocked}
        onChange={(value) => setVisibilityMode(value as 'roles' | 'users')}
        options={[
          { label: 'По ролям', value: 'roles' },
          { label: 'По пользователям', value: 'users' },
        ]}
        style={{ marginBottom: 16 }}
      />
      {visibilityMode === 'roles' ? (
        <Table
          rowKey="name"
          loading={isSettingsLoading || isRolesLoading}
          dataSource={menuResources}
          columns={columns}
          pagination={false}
          size="middle"
          scroll={{ x: 'max-content' }}
        />
      ) : (
        <UserScreenVisibility
          resources={menuResources}
          matrix={localMatrix}
          loading={isSettingsLoading}
          saving={visibilityLocked}
          apply={applyVisibility}
        />
      )}
    </div>
  );
};

// ============================================================================
// Главная страница конфигурации
// ============================================================================
export const ConfigurationPage: React.FC = () => {
  const isOperational = useOperationalUi();
  const isWorkbench = useOptionalUiVariant()?.variant === 'workbench';
  const [navQuery, setNavQuery] = useState('');
  const [navHidden, setNavHidden] = useState(readConfigurationNavHidden);
  const stickyTabsRef = useConfigurationStickyTabs();
  const [activeTab, setActiveTab] = useState(() => readStoredConfigurationActiveTab() ?? 'orders');
  const { getSetting: getVisibilitySetting } = useAppSettings();
  const tabVisibilityMatrix = normalizeRoleVisibilityMatrix(getVisibilitySetting(SETTING_KEYS.RESOURCE_VISIBILITY_BY_ROLE));
  const visibilityUser = featureFlags.useBackendPermissions ? authSession.getUser() : authStorage.getUser();
  const statusAutomationVisible =
    featureFlags.statusAutomation &&
    (!featureFlags.useBackendPermissions || can('status_automation.view'));
  const deadlineSettingsVisible =
    featureFlags.useBackendDeadlines &&
    (!featureFlags.useBackendPermissions || can('deadlines.view') || can('settings.manage'));
  const generalSettingsVisible =
    !featureFlags.useBackendPermissions ||
    can('settings.view') ||
    can('settings.manage') ||
    canViewRolesMatrixTab();
  const whatsappSettingsVisible =
    featureFlags.useBackendWhatsApp &&
    (!featureFlags.useBackendPermissions || can('whatsapp.view') || can('whatsapp.manage'));
  const dailyDigestVisible = dailyDigestTabVisible(authSession.getUser()?.permissions);
  const procurementSettingsVisible =
    !featureFlags.useBackendPermissions || can('settings.manage') || can('procurement.view');
  // Same gate as the «Интеграция 1С» screen: the backend checks onec.view (implied by onec.manage/onec.commands.send).
  const onecAlertNotificationsVisible =
    featureFlags.useBackendOnec && (can('onec.view') || can('onec.manage') || can('onec.commands.send'));
  // Delivery texts of the WhatsApp notification channel: the backend checks whatsapp.manage.
  const whatsappNotificationChannelVisible =
    featureFlags.useBackendWhatsApp && (!featureFlags.useBackendPermissions || can('whatsapp.manage'));
  const notificationsSubsectionsVisible = {
    rules: generalSettingsVisible,
    onecAlerts: onecAlertNotificationsVisible,
    whatsappChannel: whatsappNotificationChannelVisible,
  };

  const allTabItems = [
    ...(can('message_signals.manage_config') ? [{ key: 'message-processing', label: 'Обработка сообщений', children: <MessageProcessingConfig /> }] : []),
    ...(whatsappSettingsVisible
      ? [
          {
            key: 'whatsapp-connection',
            label: (
              <span>
                <MessageOutlined /> WhatsApp
              </span>
            ),
            children: <WhatsAppConnectionConfig />,
          },
          {
            key: 'whatsapp-automation',
            label: (
              <span>
                <BellOutlined /> WhatsApp-правила
              </span>
            ),
            children: <WhatsAppAutomationConfig />,
          },
          {
            key: 'whatsapp-technical-logs',
            label: (
              <span>
                <FileTextOutlined /> WhatsApp-журнал
              </span>
            ),
            children: <WhatsAppTechnicalLogsConfig />,
          },
        ]
      : []),
    ...(dailyDigestVisible
      ? [{
          key: 'daily-order-digest',
          label: (
            <span>
              <BellOutlined /> Рассылка сообщений
            </span>
          ),
          children: <MessageBroadcastsTab />,
        }]
      : []),
    {
      key: 'orders',
      label: (
        <span>
          <FileTextOutlined />
          Заказы
        </span>
      ),
      children: <OrdersConfigTab />,
    },
    {
      key: 'production',
      label: (
        <span>
          <BuildOutlined />
          Этапы производства
        </span>
      ),
      children: <ProductionWorkflowTab />,
    },
    {
      key: 'production-thresholds',
      label: (
        <span>
          <BuildOutlined />
          Пороги техпроцессов
        </span>
      ),
      children: <ProductionThresholdsConfigTab />,
    },
    ...(statusAutomationVisible
      ? [
          {
            key: 'status-automation',
            label: 'Автостатусы',
            children: <StatusAutomationConfig />,
          },
        ]
      : [
          {
            key: 'deadline-rules',
            label: (
              <span>
                <ClockCircleOutlined />
                Дедлайн-правила
              </span>
            ),
            children: <DeadlineTransitionRulesConfig />,
          },
        ]),
    {
      key: 'notification-rules',
      label: (
        <span>
          <BellOutlined />
          Уведомления
        </span>
      ),
      children: <NotificationsConfigTab visible={notificationsSubsectionsVisible} active={activeTab === 'notification-rules'} />,
    },
    {
      key: 'org-structure',
      label: (
        <span>
          <ApartmentOutlined />
          Орг-структура
        </span>
      ),
      children: <OrgStructureConfig />,
    },
    {
      key: 'finance',
      label: (
        <span>
          <DollarOutlined />
          Финансы
        </span>
      ),
      children: <FinanceConfigTab />,
    },
    {
      key: 'procurement-settings',
      label: (
        <span>
          <ShoppingOutlined />
          Закупки
        </span>
      ),
      children: <ProcurementSettingsTab />,
    },
    ...(featureFlags.clientScreen
      ? [
          {
            key: 'client-screen',
            label: (
              <span>
                <DesktopOutlined />
                Экран клиента
              </span>
            ),
            children: <ClientScreenSettingsTab />,
          },
        ]
      : []),
    {
      key: 'table-visibility',
      label: (
        <span>
          <EyeOutlined />
          Видимость экранов
        </span>
      ),
      children: <TableVisibilityByRoleTab />,
    },
    ...(canViewRolesMatrixTab()
      ? [
          {
            key: 'roles-permissions',
            label: (
              <span>
                <SafetyCertificateOutlined />
                Права ролей
              </span>
            ),
            children: <RolesPermissionsMatrixTab />,
          },
        ]
      : []),
    {
      key: 'vlm',
      label: (
        <span>
          <CameraOutlined />
          Анализ фото
        </span>
      ),
      children: <VlmConfigTab />,
    },
    ...(featureFlags.useBackendCut
      ? [
          {
            key: 'cut',
            label: (
              <span>
                <ScissorOutlined />
                Раскрой
              </span>
            ),
            children: <CutConfigTab active={activeTab === 'cut'} />,
          },
        ]
      : []),
    {
      key: 'export-templates',
      label: (
        <span>
          <FileExcelOutlined />
          Шаблоны экспорта
        </span>
      ),
      children: <ExportTemplatesConfigTab />,
    },
    ...(featureFlags.labels && can('labels.view')
      ? [
          {
            key: 'labels',
            label: (
              <span>
                <TagsOutlined />
                Бирки
              </span>
            ),
            children: <LabelsConfigTab />,
          },
        ]
      : []),
    ...(featureFlags.useBackendPermissions && can('references.manage')
      ? [{ key: 'rework-reasons', label: 'Причины переделки', children: <ReworkReasonsConfigTab /> }]
      : []),
    ...(can('db_reader.manage')
      ? [{ key: 'db-reader-agents', label: 'Агенты чтения БД', children: <DbReaderAgentsConfigTab /> }]
      : []),
  ];
  const tabsByPermissions = filterConfigurationTabItems(
    allTabItems,
    generalSettingsVisible,
    deadlineSettingsVisible,
    whatsappSettingsVisible,
    can('message_signals.manage_config'),
    dailyDigestVisible,
    procurementSettingsVisible,
    notificationsSubsectionsVisible.rules || notificationsSubsectionsVisible.onecAlerts || notificationsSubsectionsVisible.whatsappChannel,
  );
  // «Видимость экранов» → строки «Конфигурация → …»: личная настройка, затем роль; только показ.
  const tabItems = filterConfigurationTabsByVisibility(tabsByPermissions, (resourceName) =>
    canViewResourceForUser(resourceName, visibilityUser, tabVisibilityMatrix));

  const availableTabKeys = tabItems.map((item) => item.key);
  const resolvedActiveTab = resolveConfigurationActiveTab(activeTab, availableTabKeys);

  useEffect(() => {
    if (resolvedActiveTab !== activeTab) {
      setActiveTab(resolvedActiveTab);
    }
    writeStoredConfigurationActiveTab(resolvedActiveTab);
  }, [activeTab, resolvedActiveTab]);

  const handleTabChange = (key: string) => {
    setActiveTab(key);
    writeStoredConfigurationActiveTab(key);
  };

  const configurationTabs = (
    <Tabs
      className="configuration-tabs-wrap"
      activeKey={resolvedActiveTab}
      onChange={handleTabChange}
      items={tabItems}
      type={isOperational ? 'line' : 'card'}
      tabBarGutter={isOperational ? 12 : 4}
      // NewLine: разделы переключает левый список, ряд вкладок не нужен; сами панели те же
      renderTabBar={isWorkbench ? () => <></> : undefined}
    />
  );

  if (isWorkbench) {
    const navGroups = buildConfigurationNav(availableTabKeys);
    const shownGroups = filterConfigurationNav(navGroups, navQuery);
    const tabLabels = new Map<string, React.ReactNode>(tabItems.map((item) => [item.key, item.label]));
    const currentItem = navGroups.flatMap((group) => group.items).find((item) => item.key === resolvedActiveTab);
    const currentGroup = navGroups.find((group) => group.items.some((item) => item.key === resolvedActiveTab));
    const currentDescription = CONFIGURATION_SECTION_DESCRIPTIONS[resolvedActiveTab];
    const toggleNav = () => {
      const next = !navHidden;
      try {
        window.localStorage.setItem(CONFIGURATION_NAV_HIDDEN_KEY, next ? '1' : '0');
      } catch {
        // список просто не запомнит выбор
      }
      setNavHidden(next);
    };
    return (
      <div className={`configuration-page wb-cfg${navHidden ? ' wb-cfg--nav-hidden' : ''}`} ref={stickyTabsRef}>
        <header className="wb-cfg-head">
          <div className="wb-cfg-head__text">
            <h1>Конфигурация</h1>
            <p>Настройки ERP по разделам.</p>
          </div>
          <div className="wb-cfg-head__tools">
            {navHidden ? null : (
              <label className="wb-cfg-nav__search">
                <SearchOutlined aria-hidden />
                <input
                  value={navQuery}
                  onChange={(event) => setNavQuery(event.target.value)}
                  placeholder="Найти раздел настроек"
                  aria-label="Найти раздел настроек"
                  autoComplete="off"
                />
              </label>
            )}
            <button
              type="button"
              className="wb-cfg-nav__toggle"
              aria-label={navHidden ? 'Показать список разделов' : 'Скрыть список разделов'}
              title={navHidden ? 'Показать список разделов' : 'Скрыть список разделов'}
              aria-expanded={!navHidden}
              onClick={toggleNav}
            >
              {navHidden ? <MenuUnfoldOutlined aria-hidden /> : <MenuFoldOutlined aria-hidden />}
            </button>
          </div>
        </header>
        <div className="wb-cfg-body">
          {navHidden ? null : (
            <nav className="wb-cfg-nav" aria-label="Разделы конфигурации">
              {shownGroups.length === 0 ? <div className="wb-cfg-nav__none">Раздел не найден</div> : null}
              {shownGroups.map((group) => (
                <div className="wb-cfg-nav__group" key={group.label}>
                  <div className="wb-cfg-nav__group-label">{group.label}</div>
                  {group.items.map((item) => (
                    <button
                      type="button"
                      key={item.key}
                      className="wb-cfg-nav__item"
                      aria-current={item.key === resolvedActiveTab ? 'true' : undefined}
                      onClick={() => {
                        handleTabChange(item.key);
                        // новый раздел открывается с начала, а не с места прокрутки прежнего
                        window.scrollTo({ top: 0 });
                      }}
                    >
                      {item.label ?? tabLabels.get(item.key)}
                    </button>
                  ))}
                </div>
              ))}
            </nav>
          )}
          <section className="wb-cfg-main" data-section={resolvedActiveTab}>
            {configurationSectionHasOwnHeading(resolvedActiveTab) ? null : (
              <div className="wb-cfg-section-head">
                {navHidden && currentGroup ? <span className="wb-cfg-section-head__group">{currentGroup.label}</span> : null}
                <h2>{currentItem?.label ?? tabLabels.get(resolvedActiveTab)}</h2>
                {currentDescription ? <p>{currentDescription}</p> : null}
              </div>
            )}
            {configurationTabs}
          </section>
        </div>
      </div>
    );
  }

  return (
    <div className="configuration-page" ref={stickyTabsRef}>
      {isOperational ? (
        <div className="configuration-operational">
          <OperationalPageHeader
            compact
            breadcrumbs="Администрирование / Конфигурация"
            title="Конфигурация"
            description="Рабочие параметры заказов, производства, уведомлений и системных модулей."
          />
          <section className="operational-panel configuration-operational__panel">
            {configurationTabs}
          </section>
        </div>
      ) : (
        <Card
          title={
            <Space>
              <SettingOutlined />
              <span>Конфигурация</span>
            </Space>
          }
        >
          {configurationTabs}
        </Card>
      )}
    </div>
  );
};

export default ConfigurationPage;
