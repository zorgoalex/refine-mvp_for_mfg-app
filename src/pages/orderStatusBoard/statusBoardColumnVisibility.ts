import type { OrderDetailColumnDefinition } from '../orders/components/tables/OrderDetailColumnSettings';
import { CNC_COLUMN_KEYS, CNC_COLUMNS, isCncTerminalColumnKey, type OrderStatusBoardVisualFlow } from './model';

export const STATUS_BOARD_COLUMN_PREFERENCE_KEYS: Record<
  OrderStatusBoardVisualFlow,
  string
> = {
  order: 'statusBoardOrder',
  production: 'statusBoardProduction',
  cnc_today: 'statusBoardCnc',
};

export const STATUS_BOARD_LABELS: Record<OrderStatusBoardVisualFlow, string> = {
  order: 'Статусы заказов',
  production: 'Производство',
  cnc_today: 'МДФ-работы',
};

export const CNC_STATUS_BOARD_COLUMN_DEFINITIONS: OrderDetailColumnDefinition[] = CNC_COLUMN_KEYS
  .filter((key) => !isCncTerminalColumnKey(key))
  .map((key) => ({ key, label: CNC_COLUMNS[key].title }));

export const CNC_TERMINAL_COLUMN_DEFINITIONS = (['completed_laminated', 'completed_baths'] as const)
  .map((key) => ({ key, label: CNC_COLUMNS[key].title }));

export function filterVisibleStatusBoardColumns<T extends { key: string }>(
  columns: readonly T[],
  hiddenKeys: readonly string[],
  revealedKeys: readonly string[] = [],
): T[] {
  const hidden = new Set(hiddenKeys);
  const revealed = new Set(revealedKeys);
  return columns.filter((column) => !hidden.has(column.key) || revealed.has(column.key));
}
