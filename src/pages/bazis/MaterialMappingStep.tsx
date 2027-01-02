import { Table } from '../../ui/tooltipDelay';
import { suggestFuzzyMatch } from '../../utils/fuzzyMatch';
import React, { useEffect, useMemo, useRef } from 'react';
import { useList } from '@refinedev/core';
import { Alert, Select, Space, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { createBackendSelectProps, useOrderFormData, type ReferenceOption, type SheetMaterialTypeOption } from '../../hooks/useOrderFormData';

const { Text } = Typography;

export interface MaterialMappingValue {
  targetKind: 'sheet' | 'film' | 'edge' | 'milling' | 'ignore' | null;
  targetId: number | null;
}

export interface UnmappedMaterialRow {
  name: string;
  kindGuess: string;
  usageCount: number;
}

/**
 * Ключ строки/state — пара (контекст, имя), как ключ маппинга в БД
 * (source_kind, lower(bazis_name)): одинаковое имя в разных контекстах
 * маппится независимо (Critic 2026-07-08 finding 1).
 */
const KIND_GUESS_LABELS_RU: Record<string, string> = {
  sheet: 'Лист',
  film: 'Плёнка',
  edge: 'Кромка',
  milling: 'Фрезеровка',
  hardware: 'Фурнитура',
};

export function materialMappingKey(row: Pick<UnmappedMaterialRow, 'name' | 'kindGuess'>): string {
  return `${row.kindGuess}:${row.name.toLowerCase()}`;
}

interface MaterialMappingStepProps {
  items: UnmappedMaterialRow[];
  /** Keyed by materialMappingKey(row) — НЕ по одному имени. */
  values: Record<string, MaterialMappingValue>;
  /** `auto` — the value was picked by likeness of the names, not by the person. */
  onChange: (mappingKey: string, nextValue: MaterialMappingValue, meta?: { auto: boolean }) => void;
  /** Rows whose value was picked automatically and not confirmed or changed yet. */
  autoKeys?: ReadonlySet<string>;
}

interface SheetMaterialRecord {
  sheet_material_type_id: number;
  name: string;
  is_cuttable: boolean | null;
}

interface FilmRecord {
  film_id: number;
  film_name: string;
}

interface EdgeTypeRecord {
  edge_type_id: number;
  edge_type_name: string;
}

interface MillingTypeRecord {
  milling_type_id: number;
  milling_type_name: string;
}

export const MaterialMappingStep: React.FC<MaterialMappingStepProps> = ({
  items,
  values,
  onChange,
  autoKeys,
}) => {
  const orderFormData = useOrderFormData();
  const useBackendReferences = orderFormData.enabled;

  const { data: sheetMaterialTypesData } = useList<SheetMaterialRecord>({
    resource: 'sheet_material_types',
    pagination: { pageSize: 10000 },
    filters: [{ field: 'is_active', operator: 'eq', value: true }],
    meta: { fields: ['sheet_material_type_id', 'name', 'is_cuttable'] },
    queryOptions: { enabled: !useBackendReferences },
  });

  const { data: filmsData } = useList<FilmRecord>({
    resource: 'films',
    pagination: { pageSize: 10000 },
    filters: [{ field: 'is_active', operator: 'eq', value: true }],
    queryOptions: { enabled: !useBackendReferences },
  });

  const { data: edgeTypesData } = useList<EdgeTypeRecord>({
    resource: 'edge_types',
    pagination: { pageSize: 10000 },
    filters: [{ field: 'is_active', operator: 'eq', value: true }],
    queryOptions: { enabled: !useBackendReferences },
  });

  const { data: millingTypesData } = useList<MillingTypeRecord>({
    resource: 'milling_types',
    pagination: { pageSize: 10000 },
    filters: [{ field: 'is_active', operator: 'eq', value: true }],
    queryOptions: { enabled: !useBackendReferences },
  });

  const sheetOptions = useMemo(() => {
    if (useBackendReferences) {
      return orderFormData.references.sheetMaterialTypes
        .filter((item) => item.isCuttable)
        .map(toOption);
    }

    return (sheetMaterialTypesData?.data ?? [])
      .filter((item) => item.is_cuttable !== false)
      .map((item) => ({ value: item.sheet_material_type_id, label: item.name }));
  }, [
    orderFormData.references.sheetMaterialTypes,
    sheetMaterialTypesData?.data,
    useBackendReferences,
  ]);

  const filmOptions = useMemo(() => {
    if (useBackendReferences) {
      return orderFormData.references.films;
    }

    return (filmsData?.data ?? []).map((item) => ({ value: item.film_id, label: item.film_name }));
  }, [filmsData?.data, orderFormData.references.films, useBackendReferences]);

  const edgeOptions = useMemo(() => {
    if (useBackendReferences) {
      return orderFormData.references.edgeTypes;
    }

    return (edgeTypesData?.data ?? []).map((item) => ({ value: item.edge_type_id, label: item.edge_type_name }));
  }, [edgeTypesData?.data, orderFormData.references.edgeTypes, useBackendReferences]);

  const millingOptions = useMemo(() => {
    if (useBackendReferences) {
      return (orderFormData.references.millingTypes ?? []).map(toOption);
    }

    return (millingTypesData?.data ?? []).map((item) => ({
      value: item.milling_type_id,
      label: item.milling_type_name,
    }));
  }, [millingTypesData?.data, orderFormData.references.millingTypes, useBackendReferences]);

  // A row without a value gets the reference entry whose name is the most alike (once per row, when its list is
  // loaded): the person checks it instead of searching the list.
  const suggestedKeysRef = useRef(new Set<string>());
  useEffect(() => {
    const optionsByKind = { sheet: sheetOptions, film: filmOptions, edge: edgeOptions, milling: millingOptions };
    for (const item of items) {
      const key = materialMappingKey(item);
      const sourceKind = normalizeKind(item.kindGuess);
      if (sourceKind == null || suggestedKeysRef.current.has(key)) continue;
      const options = optionsByKind[sourceKind];
      if (options.length === 0) continue;
      suggestedKeysRef.current.add(key);
      if (values[key] != null) continue;
      const match = suggestFuzzyMatch(
        item.name,
        options.map((option) => ({ value: Number(option.value), label: String(option.label ?? '') })),
      );
      if (match && Number.isInteger(match.value)) {
        onChange(key, { targetKind: sourceKind, targetId: match.value }, { auto: true });
      }
    }
  }, [edgeOptions, filmOptions, items, millingOptions, onChange, sheetOptions, values]);

  const columns = useMemo<ColumnsType<UnmappedMaterialRow>>(
    () => [
      {
        title: 'Материал Базиса',
        dataIndex: 'name',
        key: 'name',
      },
      {
        title: 'Тип',
        dataIndex: 'kindGuess',
        key: 'kindGuess',
        width: 110,
        render: (value: string) => KIND_GUESS_LABELS_RU[value] ?? value,
      },
      {
        title: 'Использований',
        dataIndex: 'usageCount',
        key: 'usageCount',
        width: 120,
      },
      {
        title: 'Цель',
        key: 'target',
        render: (_, record) => {
          const sourceKind = normalizeKind(record.kindGuess);
          const options = sourceKind === 'sheet'
            ? sheetOptions
            : sourceKind === 'film'
              ? filmOptions
              : sourceKind === 'edge'
                ? edgeOptions
                : sourceKind === 'milling'
                  ? millingOptions
                  : [];
          const currentValue = values[materialMappingKey(record)];

          if (sourceKind == null) {
            return <Text type="warning">Неизвестный kindGuess: {record.kindGuess}</Text>;
          }

          return (
            <Space direction="vertical" size={2} style={{ width: '100%' }}>
            <Select
              style={{ width: '100%' }}
              showSearch
              optionFilterProp="label"
              placeholder="Выберите соответствие"
              value={currentValue?.targetKind === 'ignore' ? 'ignore' : currentValue?.targetId ?? undefined}
              options={[
                {
                  value: 'ignore',
                  // Фрезеровку нельзя «не указать»: пропуск = фрезеровка по умолчанию.
                  label: sourceKind === 'milling' ? 'Пропустить (фрезеровка по умолчанию)' : 'Пропустить',
                },
                ...options,
              ]}
              onChange={(value) => {
                if (value === 'ignore') {
                  onChange(materialMappingKey(record), { targetKind: 'ignore', targetId: null });
                  return;
                }

                const numericValue = Number(value);
                onChange(materialMappingKey(record), {
                  targetKind: sourceKind,
                  targetId: Number.isInteger(numericValue) ? numericValue : null,
                });
              }}
            />
            {autoKeys?.has(materialMappingKey(record)) ? (
              <Text type="secondary" style={{ fontSize: 12 }}>Подобрано автоматически — проверьте</Text>
            ) : null}
            </Space>
          );
        },
      },
    ],
    [autoKeys, edgeOptions, filmOptions, millingOptions, onChange, sheetOptions, values],
  );

  if (useBackendReferences && orderFormData.error) {
    return <Alert type="warning" showIcon message={orderFormData.error.message} />;
  }

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Alert
        type="info"
        showIcon
        message="Сопоставьте материалы и фрезеровки Базиса со справочниками ERP или явно пропустите ненужные позиции. Похожие по названию позиции справочника подставлены автоматически — проверьте их."
      />
      <Table
        rowKey={(record) => materialMappingKey(record)}
        pagination={false}
        columns={columns}
        dataSource={items}
      />
    </Space>
  );
};

function toOption(item: ReferenceOption | SheetMaterialTypeOption): Pick<ReferenceOption, 'label' | 'value'> {
  return {
    label: item.label,
    value: item.value,
  };
}

function normalizeKind(value: string): 'sheet' | 'film' | 'edge' | 'milling' | null {
  if (value === 'sheet' || value === 'film' || value === 'edge' || value === 'milling') {
    return value;
  }

  return null;
}
