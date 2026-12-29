import { Tooltip } from '../../../../ui/tooltipDelay';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Checkbox, Modal, Space, message } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined, HolderOutlined, SettingOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { profileApi } from '../../../../api/profileApi';
import type { OrderDetailColumnPreference } from '../../../../api/types/profileApi.types';

export interface OrderDetailColumnDefinition {
  key: string;
  label: string;
  lockVisible?: boolean;
  lockPosition?: 'start' | 'end';
  defaultAfter?: string;
}

export interface OrderDetailColumnSettingsButtonProps {
  loadSettings: () => Promise<OrderDetailColumnPreference>;
  definitions: OrderDetailColumnDefinition[];
  defaultOrder: string[];
  settings: OrderDetailColumnPreference;
  onChange: (settings: OrderDetailColumnPreference) => void;
}

export function normalizeOrderDetailColumnSettings(
  defaultOrder: string[],
  definitions: OrderDetailColumnDefinition[],
  value?: Partial<OrderDetailColumnPreference> | null,
): OrderDetailColumnPreference {
  const allowed = new Set(definitions.map((definition) => definition.key));
  const locked = new Set(definitions.filter((definition) => definition.lockVisible).map((definition) => definition.key));
  const storedOrder = uniqueKnownKeys(value?.order ?? [], allowed);
  const normalizedOrder = uniqueKnownKeys([...storedOrder, ...defaultOrder], allowed);
  const storedKeys = new Set(storedOrder);
  for (const definition of definitions) {
    if (!definition.defaultAfter || storedKeys.has(definition.key)) continue;
    const keyIndex = normalizedOrder.indexOf(definition.key);
    const anchorIndex = normalizedOrder.indexOf(definition.defaultAfter);
    if (keyIndex < 0 || anchorIndex < 0) continue;
    normalizedOrder.splice(keyIndex, 1);
    const currentAnchorIndex = normalizedOrder.indexOf(definition.defaultAfter);
    normalizedOrder.splice(currentAnchorIndex + 1, 0, definition.key);
  }
  const pinnedStart = definitions.filter((definition) => definition.lockPosition === 'start').map((definition) => definition.key);
  const pinnedEnd = definitions.filter((definition) => definition.lockPosition === 'end').map((definition) => definition.key);
  const pinned = new Set([...pinnedStart, ...pinnedEnd]);
  const order = [...pinnedStart, ...normalizedOrder.filter((key) => !pinned.has(key)), ...pinnedEnd];
  const hidden = uniqueKnownKeys(value?.hidden ?? [], allowed).filter((key) => !locked.has(key));

  return { order, hidden };
}

export function applyOrderDetailColumnSettings<T>(
  columns: ColumnsType<T>,
  settings: OrderDetailColumnPreference,
): ColumnsType<T> {
  const columnsByKey = new Map<string, ColumnsType<T>[number]>();
  const unknownColumns: ColumnsType<T> = [];

  for (const column of columns) {
    const key = String(column.key ?? '');
    if (!key) {
      unknownColumns.push(column);
      continue;
    }
    columnsByKey.set(key, column);
  }

  const hidden = new Set(settings.hidden);
  const ordered: ColumnsType<T> = [];
  for (const key of settings.order) {
    const column = columnsByKey.get(key);
    if (!column || hidden.has(key)) continue;
    ordered.push(column);
    columnsByKey.delete(key);
  }

  for (const [key, column] of columnsByKey.entries()) {
    if (!hidden.has(key)) ordered.push(column);
  }

  const visibleColumns = [...ordered, ...unknownColumns];
  const fixedRightColumns = visibleColumns.filter((column) => column.fixed === 'right');
  return [
    ...visibleColumns.filter((column) => column.fixed !== 'right'),
    ...fixedRightColumns,
  ];
}

const COLUMN_SETTINGS_CACHE_PREFIX = 'erp.columnSettings.';

function readCachedColumnSettings(cacheKey: string | undefined): Partial<OrderDetailColumnPreference> | null {
  if (!cacheKey) return null;
  try {
    const raw = window.localStorage.getItem(COLUMN_SETTINGS_CACHE_PREFIX + cacheKey);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && Array.isArray(parsed.order) && Array.isArray(parsed.hidden) ? parsed : null;
  } catch {
    return null;
  }
}

function writeCachedColumnSettings(cacheKey: string | undefined, value: OrderDetailColumnPreference | undefined): void {
  if (!cacheKey) return;
  try {
    if (value) window.localStorage.setItem(COLUMN_SETTINGS_CACHE_PREFIX + cacheKey, JSON.stringify(value));
    else window.localStorage.removeItem(COLUMN_SETTINGS_CACHE_PREFIX + cacheKey);
  } catch {
    // the cache only spares a flash of the default layout on reload
  }
}

/**
 * `cacheKey` (optional, per user and table): the last saved layout is remembered in this browser,
 * so a reload draws the table in that layout at once instead of showing the default one until
 * the profile preferences arrive. The server copy stays the source of truth.
 */
export function useOrderDetailColumnPreferences(
  tableKey: string,
  defaultOrder: string[],
  definitions: OrderDetailColumnDefinition[],
  options: { cacheKey?: string } = {},
) {
  const { cacheKey } = options;
  const saveRevision = useRef(0);
  const [settings, setSettings] = useState(() => (
    normalizeOrderDetailColumnSettings(defaultOrder, definitions, readCachedColumnSettings(cacheKey))
  ));
  const confirmed = useRef(settings);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let alive = true;
    setReady(false);
    const initialRevision = saveRevision.current;
    profileApi.getTableColumns({ force: false })
      .then((nextAll) => {
        if (!alive || initialRevision !== saveRevision.current) return;
        confirmed.current = normalizeOrderDetailColumnSettings(defaultOrder, definitions, nextAll[tableKey]);
        setSettings(confirmed.current);
        writeCachedColumnSettings(cacheKey, nextAll[tableKey]);
      })
      .catch((error) => {
        if (alive && initialRevision === saveRevision.current && error?.name !== 'AbortError') {
          confirmed.current = normalizeOrderDetailColumnSettings(defaultOrder, definitions, readCachedColumnSettings(cacheKey));
          setSettings(confirmed.current);
        }
      })
      .finally(() => { if (alive) setReady(true); });
    return () => {
      alive = false;
    };
  }, [cacheKey, defaultOrder, definitions, tableKey]);

  // Opening the dialog can discover a newer layout saved in another tab. It is
  // the rollback point even if the very first change in this dialog fails.
  const loadSettings = useCallback(async () => {
    const revision = saveRevision.current;
    const columns = await profileApi.getTableColumns();
    if (revision !== saveRevision.current) throw new DOMException('Layout changed', 'AbortError');
    saveRevision.current += 1;
    const latest = normalizeOrderDetailColumnSettings(defaultOrder, definitions, columns[tableKey]);
    confirmed.current = latest;
    setSettings(latest);
    writeCachedColumnSettings(cacheKey, columns[tableKey]);
    return latest;
  }, [cacheKey, defaultOrder, definitions, tableKey]);

  const saveSettings = useCallback(async (next: OrderDetailColumnPreference) => {
    const revision = ++saveRevision.current;
    const normalized = normalizeOrderDetailColumnSettings(defaultOrder, definitions, next);
    setSettings(normalized);

    try {
      const response = await profileApi.updateTableColumns(tableKey, normalized);
      // Saves run in order. Even an intermediate success is the rollback point if the next one fails.
      const saved = response.preferences.orderDetailColumns?.[tableKey] ?? normalized;
      confirmed.current = normalizeOrderDetailColumnSettings(defaultOrder, definitions, saved);
      writeCachedColumnSettings(cacheKey, saved);
    } finally {
      if (revision === saveRevision.current) setSettings(confirmed.current);
    }
  }, [cacheKey, defaultOrder, definitions, tableKey]);

  return { settings, ready, loadSettings, saveSettings };
}

function isAbortError(error: unknown): boolean {
  return error != null && typeof error === 'object' && 'name' in error && error.name === 'AbortError';
}

export const OrderDetailColumnSettingsButton: React.FC<OrderDetailColumnSettingsButtonProps> = ({
  loadSettings,
  defaultOrder,
  definitions,
  settings,
  onChange,
}) => {
  const [open, setOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const latestDraft = useRef(0);
  const [draft, setDraft] = useState(settings);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);
  const hasHiddenColumns = settings.hidden.length > 0;

  const definitionByKey = useMemo(
    () => new Map(definitions.map((definition) => [definition.key, definition])),
    [definitions],
  );

  // The dialog edits the full layout of this table. Defaults must never replace
  // a custom order/hidden set while the initial profile read is still pending.
  const openSettings = async () => {
    setOpening(true);
    try {
      setDraft(await loadSettings());
      setSaveError(false);
      setOpen(true);
    } catch (error) {
      if (isAbortError(error)) return;
      message.error('Не удалось загрузить настройки колонок. Попробуйте ещё раз.');
    } finally {
      setOpening(false);
    }
  };

  const rows = useMemo(
    () => draft.order.map((key) => definitionByKey.get(key)).filter(Boolean) as OrderDetailColumnDefinition[],
    [definitionByKey, draft.order],
  );

  const hidden = useMemo(() => new Set(draft.hidden), [draft.hidden]);

  const saveDraft = useCallback(async (next: OrderDetailColumnPreference) => {
    const revision = ++latestDraft.current;
    setSaving(true);
    setSaveError(false);
    try {
      await onChange(next);
    } catch (error) {
      if (revision !== latestDraft.current || isAbortError(error)) return;
      setSaveError(true);
      message.error('Не удалось сохранить настройки колонок');
    } finally {
      if (revision === latestDraft.current) setSaving(false);
    }
  }, [onChange]);

  useEffect(() => {
    if (saveError && !saving) setDraft(settings);
  }, [saveError, saving, settings]);

  const updateDraft = useCallback((next: OrderDetailColumnPreference) => {
    const normalized = normalizeOrderDetailColumnSettings(defaultOrder, definitions, next);
    setDraft(normalized);
    void saveDraft(normalized);
  }, [defaultOrder, definitions, saveDraft]);

  const move = (key: string, direction: -1 | 1) => {
    const index = draft.order.indexOf(key);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= draft.order.length) return;
    const nextOrder = [...draft.order];
    [nextOrder[index], nextOrder[nextIndex]] = [nextOrder[nextIndex], nextOrder[index]];
    updateDraft({ ...draft, order: nextOrder });
  };

  const moveTo = (fromKey: string, toKey: string) => {
    if (fromKey === toKey) return;
    const fromIndex = draft.order.indexOf(fromKey);
    const toIndex = draft.order.indexOf(toKey);
    if (fromIndex < 0 || toIndex < 0) return;

    const nextOrder = [...draft.order];
    const [moved] = nextOrder.splice(fromIndex, 1);
    nextOrder.splice(toIndex, 0, moved);
    updateDraft({ ...draft, order: nextOrder });
  };

  const toggleVisible = (key: string, checked: boolean) => {
    const definition = definitionByKey.get(key);
    if (definition?.lockVisible) return;

    const nextHidden = new Set(draft.hidden);
    if (checked) nextHidden.delete(key);
    else nextHidden.add(key);
    updateDraft({ ...draft, hidden: Array.from(nextHidden) });
  };

  const reset = () => {
    setDragKey(null);
    setDragOverKey(null);
    updateDraft(normalizeOrderDetailColumnSettings(defaultOrder, definitions));
  };

  return (
    <>
      <Tooltip
        title={
          hasHiddenColumns
            ? 'Есть скрытые колонки. Нажмите, чтобы настроить видимость и порядок колонок'
            : 'Настроить вид списка: показать или скрыть колонки и изменить их порядок для вашего пользователя'
        }
      >
        <Button
          aria-label="Настроить колонки деталей"
          size="small"
          icon={<SettingOutlined style={{ color: hasHiddenColumns ? '#ff4d4f' : undefined }} />}
          loading={opening}
          onClick={openSettings}
        />
      </Tooltip>
      <Modal
        title="Настройка колонок деталей"
        open={open}
        onCancel={() => setOpen(false)}
        afterClose={() => {
          setDragKey(null);
          setDragOverKey(null);
        }}
        width={520}
        footer={(
          <Space style={{ width: '100%', justifyContent: 'space-between' }}>
            <Button onClick={reset}>Сбросить по умолчанию</Button>
            <Space>
              <span style={{ color: saveError ? '#ff4d4f' : 'var(--app-text-muted)', fontSize: 12 }}>
                {saveError ? 'Ошибка сохранения' : saving ? 'Сохранение...' : 'Сохраняется автоматически'}
              </span>
              <Button onClick={() => setOpen(false)}>Закрыть</Button>
            </Space>
          </Space>
        )}
      >
        <div style={{ display: 'grid', gap: 6 }}>
          {rows.map((definition, index) => (
            <div
              key={definition.key}
              draggable={!definition.lockPosition}
              onDragStart={(event) => {
                setDragKey(definition.key);
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', definition.key);
              }}
              onDragEnter={(event) => {
                event.preventDefault();
                if (dragKey && dragKey !== definition.key) {
                  setDragOverKey(definition.key);
                }
              }}
              onDragOver={(event) => {
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
              }}
              onDrop={(event) => {
                event.preventDefault();
                const fromKey = event.dataTransfer.getData('text/plain') || dragKey;
                if (fromKey) {
                  moveTo(fromKey, definition.key);
                }
                setDragKey(null);
                setDragOverKey(null);
              }}
              onDragEnd={() => {
                setDragKey(null);
                setDragOverKey(null);
              }}
              style={{
                display: 'grid',
                gridTemplateColumns: '24px 1fr auto',
                alignItems: 'center',
                gap: 8,
                padding: '6px 8px',
                border: dragOverKey === definition.key
                  ? '1px solid #1677ff'
                  : '1px solid var(--app-border)',
                borderRadius: 6,
                background: hidden.has(definition.key) ? 'var(--app-surface-muted)' : 'var(--app-surface)',
                cursor: definition.lockPosition ? 'default' : 'grab',
                opacity: dragKey === definition.key ? 0.45 : 1,
              }}
            >
              <Tooltip title="Зажмите левую кнопку мыши и перетащите строку выше или ниже, чтобы изменить порядок колонок">
                <HolderOutlined
                  aria-label="Перетащить колонку"
                  style={{ color: 'var(--app-text-muted)', cursor: definition.lockPosition ? 'default' : 'grab' }}
                />
              </Tooltip>
              <Checkbox
                checked={!hidden.has(definition.key)}
                disabled={definition.lockVisible}
                onClick={(event) => event.stopPropagation()}
                onChange={(event) => toggleVisible(definition.key, event.target.checked)}
              >
                {definition.label}
              </Checkbox>
              <Space size={4}>
                <Button
                  size="small"
                  icon={<ArrowUpOutlined />}
                  disabled={index === 0 || Boolean(definition.lockPosition)}
                  onClick={() => move(definition.key, -1)}
                />
                <Button
                  size="small"
                  icon={<ArrowDownOutlined />}
                  disabled={index === rows.length - 1 || Boolean(definition.lockPosition)}
                  onClick={() => move(definition.key, 1)}
                />
              </Space>
            </div>
          ))}
        </div>
      </Modal>
    </>
  );
};

function uniqueKnownKeys(keys: string[], allowed: Set<string>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const key of keys) {
    if (!allowed.has(key) || seen.has(key)) continue;
    seen.add(key);
    result.push(key);
  }
  return result;
}
