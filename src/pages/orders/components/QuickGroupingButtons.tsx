import React from 'react';
import { Button } from 'antd';
import { Tooltip } from '../../../ui/tooltipDelay';
import type { GroupField } from '../detailGrouping';
import type { DetailGroupingState } from '../useDetailGrouping';

/** The most used groupings of the details, one click away from the «Группировать по…» menu. */
export const QUICK_GROUPINGS: ReadonlyArray<{ field: GroupField; label: string; hint: string }> = [
  { field: 'milling', label: 'Фрезеровки', hint: 'Разделить детали по фрезеровкам' },
  { field: 'material', label: 'Материалы', hint: 'Разделить детали по материалам' },
  { field: 'film', label: 'Плёнки', hint: 'Разделить детали по плёнкам' },
];

/** On only while the details are really split by the field: the separation can be switched off apart. */
export function isQuickGroupingActive(state: DetailGroupingState, field: GroupField): boolean {
  return state.field === field && state.showSeparation;
}

/** A second click on the active button returns the plain list. */
export function nextQuickGrouping(state: DetailGroupingState, field: GroupField): GroupField | null {
  return isQuickGroupingActive(state, field) ? null : field;
}

export const QuickGroupingButtons: React.FC<{
  state: DetailGroupingState;
  onFieldChange: (field: GroupField | null) => void;
}> = ({ state, onFieldChange }) => (
  <span className="order-quick-grouping" role="group" aria-label="Быстрое разделение деталей">
    {QUICK_GROUPINGS.map(({ field, label, hint }) => {
      const active = isQuickGroupingActive(state, field);
      return (
        <Tooltip key={field} title={active ? 'Убрать разделение' : hint}>
          <Button
            size="small"
            type={active ? 'primary' : 'default'}
            ghost={active}
            aria-pressed={active}
            onClick={() => onFieldChange(nextQuickGrouping(state, field))}
          >
            {label}
          </Button>
        </Tooltip>
      );
    })}
  </span>
);
