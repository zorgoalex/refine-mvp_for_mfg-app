import React, { useEffect, useRef } from 'react';
import { Button, Space, Tag, message } from 'antd';
import { DesktopOutlined, EyeInvisibleOutlined } from '@ant-design/icons';
import { Tooltip } from '../../ui/tooltipDelay';
import { getClientScreenPresenter, useClientScreenView } from './clientScreenInstance';
import type { ClientScreenOrderProvider } from './clientScreenPresenter';
import { clientScreenControlModel } from './clientScreenControlModel';
import type { PublisherLoss } from './clientScreenPublisherCore';

/**
 * Customer screen controls in the order header: present this order, hide, and the way back after an
 * emergency switch-off. The emergency switch-off itself and the preview of the customer's screen are
 * in the app header (ClientScreenGlobalIndicator), visible while something is presented. Renders
 * nothing when the feature is off for the deployment.
 */
const LOSS_TEXT: Partial<Record<PublisherLoss, { type: 'info' | 'warning' | 'error'; text: string }>> = {
  taken: { type: 'info', text: 'Показ клиенту перехвачен в другой вкладке' },
  'no-answer': { type: 'warning', text: 'Окно клиента не отвечает. Разрешите всплывающие окна для сайта и нажмите «Показать клиенту» ещё раз' },
  policy: { type: 'warning', text: 'Экран клиента выключен в настройках организации' },
  error: { type: 'error', text: 'Экран клиента отключён из-за ошибки. Покажите клиенту свой экран: Win+P → «Повторяющийся»' },
};

const compact: React.CSSProperties = { height: '27px', fontSize: '13px', padding: '0 12px' };

interface ClientScreenControlProps {
  orderKey: string;
  provider: ClientScreenOrderProvider;
  referencesReady: boolean;
  /** A repeat of the control as one icon button with a hint; it does not announce a lost presentation. */
  iconOnly?: boolean;
}

export const ClientScreenControl: React.FC<ClientScreenControlProps> = ({ orderKey, provider, referencesReady, iconOnly = false }) => {
  const view = useClientScreenView();
  const announced = useRef<PublisherLoss | null>(null);

  useEffect(() => {
    if (view.lost === announced.current) return;
    announced.current = view.lost;
    const note = view.lost ? LOSS_TEXT[view.lost] : undefined;
    if (note && !iconOnly) void message[note.type](note.text, note.type === 'info' ? 4 : 8);
  }, [iconOnly, view.lost]);

  if (!view.available) return null;
  const presenter = getClientScreenPresenter();
  if (!presenter) return null;
  const model = clientScreenControlModel(view, orderKey, referencesReady);

  if (iconOnly) {
    if (model.mode === 'workstation-off') {
      return (
        <Tooltip title="Экран клиента отключён. Включить">
          <Button aria-label="Включить экран клиента" icon={<DesktopOutlined />} onClick={() => void presenter.enableWorkstation().catch(() => undefined)} />
        </Tooltip>
      );
    }
    if (model.mode === 'presenting') {
      return (
        <Tooltip title={`${model.waiting ? 'Открываем экран клиента…' : 'Клиент видит этот заказ.'} Скрыть от клиента`}>
          <Button aria-label="Скрыть от клиента" type="primary" ghost icon={<EyeInvisibleOutlined />} onClick={() => presenter.hide(orderKey)} />
        </Tooltip>
      );
    }
    return (
      <Tooltip title={model.canPresent ? model.label : model.hint}>
        <Button aria-label={model.label} icon={<DesktopOutlined />} disabled={!model.canPresent} onClick={() => presenter.present(orderKey, provider)} />
      </Tooltip>
    );
  }

  if (model.mode === 'workstation-off') {
    return (
      <Space size={6}>
        <Tag>Экран клиента отключён</Tag>
        <Button style={compact} onClick={() => void presenter.enableWorkstation().catch(() => undefined)}>Включить</Button>
      </Space>
    );
  }

  if (model.mode === 'presenting') {
    return (
      <Space size={6}>
        <Tag color={model.waiting ? 'default' : 'green'}>{model.waiting ? 'Открываем экран клиента…' : 'Клиент видит этот заказ'}</Tag>
        <Button style={compact} icon={<EyeInvisibleOutlined />} onClick={() => presenter.hide(orderKey)}>Скрыть от клиента</Button>
      </Space>
    );
  }

  return (
    <Space size={6}>
      <Tooltip title={model.hint}>
        <Button style={compact} icon={<DesktopOutlined />} disabled={!model.canPresent} onClick={() => presenter.present(orderKey, provider)}>
          {model.label}
        </Button>
      </Tooltip>
    </Space>
  );
};
