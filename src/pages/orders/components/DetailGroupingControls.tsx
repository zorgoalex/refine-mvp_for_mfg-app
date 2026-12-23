import { Tooltip } from '../../../ui/tooltipDelay';
// src/pages/orders/components/DetailGroupingControls.tsx
import React, { useMemo } from 'react';
import { Dropdown, Button, Checkbox, Space } from 'antd';
import { ApartmentOutlined, DownOutlined, GroupOutlined } from '@ant-design/icons';
import type { MenuProps } from 'antd';
import type { GroupField } from '../detailGrouping';
import { GROUP_FIELDS } from '../detailGrouping';
import type { DetailGroupingState } from '../useDetailGrouping';
import { OrderToolbarLabel } from './OrderDetailsToolbar';

export function groupingButtonLabel(field: GroupField | null): string {
  if (!field) return 'Группировать по…';
  const def = GROUP_FIELDS.find(f => f.field === field);
  return `Группировка: ${def?.label ?? field}`;
}

export interface DetailGroupingControlsProps {
  state: DetailGroupingState;
  onFieldChange: (field: GroupField | null) => void;
  onToggleSeparation: (value: boolean) => void;
  size?: 'small' | 'middle';
  hiddenFields?: GroupField[];
  /** the scrolled order bar: the same menu and switch as icons with a hint */
  iconOnly?: boolean;
}

export const DetailGroupingControls: React.FC<DetailGroupingControlsProps> = ({
  state,
  onFieldChange,
  onToggleSeparation,
  size = 'small',
  hiddenFields = [],
  iconOnly = false,
}) => {
  const menu: MenuProps = useMemo(
    () => ({
      selectable: true,
      selectedKeys: [state.field ?? 'none'],
      items: [
        { key: 'none', label: 'Без группировки' },
        { type: 'divider' as const },
        ...GROUP_FIELDS
          .filter((field) => !hiddenFields.includes(field.field))
          .map(f => ({ key: f.field, label: f.label })),
      ],
      onClick: ({ key }) => onFieldChange(key === 'none' ? null : (key as GroupField)),
    }),
    [hiddenFields, state.field, onFieldChange],
  );

  if (iconOnly) {
    const def = GROUP_FIELDS.find((f) => f.field === state.field);
    const label = `Группировка деталей${def ? `: ${def.label}` : ''}`;
    const separationLabel = state.showSeparation ? 'Убрать разделение на группы' : 'Разделить на группы';
    return (
      <>
        <Dropdown menu={menu} trigger={['click']}>
          <Tooltip title={label}>
            <Button aria-label={label} icon={<ApartmentOutlined />} type={state.field ? 'primary' : 'default'} ghost={state.field !== null} />
          </Tooltip>
        </Dropdown>
        {state.field !== null && (
          <Tooltip title={separationLabel}>
            <Button
              aria-label={separationLabel}
              aria-pressed={state.showSeparation}
              icon={<GroupOutlined />}
              type={state.showSeparation ? 'primary' : 'default'}
              ghost={state.showSeparation}
              onClick={() => onToggleSeparation(!state.showSeparation)}
            />
          </Tooltip>
        )}
      </>
    );
  }

  return (
    <Space size="small">
      <Dropdown menu={menu} trigger={['click']}>
        <Button size={size} icon={<ApartmentOutlined />} aria-label={groupingButtonLabel(state.field)}>
          <OrderToolbarLabel>{groupingButtonLabel(state.field)}</OrderToolbarLabel> <DownOutlined />
        </Button>
      </Dropdown>
      {state.field !== null && (
        <Tooltip title="Разделение на группы">
          <Checkbox
            checked={state.showSeparation}
            onChange={e => onToggleSeparation(e.target.checked)}
            aria-label="Разделение на группы"
          >
            <OrderToolbarLabel>Разделение на группы</OrderToolbarLabel>
          </Checkbox>
        </Tooltip>
      )}
    </Space>
  );
};
