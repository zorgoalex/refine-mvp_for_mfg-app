import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Checkbox, DatePicker, Empty, Form, Input, Modal, Select, Space, Spin, Switch, Tag, Typography } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { Table } from '../../ui/tooltipDelay';
import { cncSawnSignalsApi } from '../../api/cncSawnSignalsApi';
import { ApiError } from '../../api/httpClient';
import type {
  CncSawnApplyConfirmResult,
  CncSawnApplyPreviewItem,
  CncSawnSignalItem,
  CncSawnSignalSettings,
  CncSawnSignalsQuery,
} from '../../api/types/cncSawnSignals.types';
import { can } from '../../utils/permissions';
import {
  buildSawnConfirmItems,
  buildSawnSignalsQuery,
  collectSawnCandidates,
  sawnCandidateLabel,
  sawnChunks,
  sawnIdsToPreview,
  SAWN_CANDIDATE_STATES,
  SAWN_PREVIEW_BATCH,
  type SawnCandidate,
  sawnReactionsText,
  sawnReactorText,
  SAWN_APPLY_RESULT_COLORS,
  SAWN_APPLY_RESULT_LABELS,
  SAWN_APPLY_STATE_COLORS,
  SAWN_APPLY_STATE_LABELS,
  SAWN_APPLY_STATE_OPTIONS,
  SAWN_BLOCKED_REASON_LABELS,
  SAWN_ORIGIN_LABELS,
  SAWN_ROLE_LABELS,
  type SawnFilterValues,
} from './sawnSignals';

const { Text } = Typography;

function formatDateTime(value: string | null | undefined): string {
  return value ? dayjs(value).format('DD.MM.YYYY HH:mm:ss') : '—';
}

function errorText(caught: unknown, fallback: string): string {
  if (caught instanceof ApiError && caught.status === 403) return 'Недостаточно прав.';
  return caught instanceof Error ? caught.message : fallback;
}

function PreviewEffect({ item }: { item: CncSawnApplyPreviewItem }) {
  const { details, orders, events } = item.effect;
  return (
    <Space direction="vertical" size={2} style={{ width: '100%' }}>
      {details.map((d) => (
        <Text key={d.detailId} className="tg-audit-num">
          Заказ {d.orderName}, деталь {d.detailNumber ?? '—'}: {d.statusBefore ?? '—'} → {d.statusAfter ?? '—'}
        </Text>
      ))}
      {orders.map((o) => (
        <Text key={`o${o.orderId}`} type="secondary" className="tg-audit-num">
          Заказ {o.orderName}: статус {o.orderStatusBefore ?? '—'} → {o.orderStatusAfter ?? '—'}; производство {o.productionStatusBefore ?? '—'} → {o.productionStatusAfter ?? '—'}
        </Text>
      ))}
      {events.length > 0 && <Text type="secondary">События: {events.join(', ')}</Text>}
      {details.length === 0 && orders.length === 0 && <Text type="secondary">Изменений деталей нет</Text>}
    </Space>
  );
}

type ApplyRow = SawnCandidate & { preview: CncSawnApplyPreviewItem | null };

async function loadSawnCandidates(): Promise<SawnCandidate[]> {
  const items: CncSawnSignalItem[] = [];
  for (const applyState of SAWN_CANDIDATE_STATES) {
    for (let page = 1; ; page += 1) {
      const response = await cncSawnSignalsApi.list({ applyState, page, pageSize: 200 });
      items.push(...response.items);
      if (response.items.length === 0 || page * 200 >= response.total) break;
    }
  }
  return collectSawnCandidates(items);
}

/**
 * «Применить накопленные»: the list of accumulated packets comes first, without any preview. The user ticks the
 * packets, previews only them (in small batches: each preview replays the whole apply and rolls it back) and applies
 * the previewed ones. A changed selection never applies a packet that was not previewed.
 */
function ApplyPendingModal({ open, onClose, onApplied }: { open: boolean; onClose: () => void; onApplied: () => void }) {
  const [candidates, setCandidates] = useState<SawnCandidate[]>([]);
  const [previews, setPreviews] = useState<Record<number, CncSawnApplyPreviewItem>>({});
  const [selected, setSelected] = useState<number[]>([]);
  const [results, setResults] = useState<CncSawnApplyConfirmResult[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);

  const loadList = useCallback(async () => {
    const generation = ++run.current;
    setLoading(true); setProgress(null); setError(null); setResults(null);
    setCandidates([]); setPreviews({}); setSelected([]);
    try {
      const list = await loadSawnCandidates();
      if (generation === run.current) setCandidates(list);
    } catch (caught) {
      if (generation === run.current) setError(errorText(caught, 'Не удалось получить накопленные сигналы.'));
    } finally {
      if (generation === run.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void loadList();
    else run.current += 1;
  }, [open, loadList]);

  const previewSelected = async (fresh: boolean) => {
    const previewed = new Set(fresh ? [] : Object.keys(previews).map(Number));
    const ids = sawnIdsToPreview(candidates, selected, previewed);
    if (ids.length === 0) return;
    const generation = ++run.current;
    setError(null);
    setProgress({ done: 0, total: ids.length });
    try {
      for (const chunk of sawnChunks(ids, SAWN_PREVIEW_BATCH)) {
        const response = await cncSawnSignalsApi.applyPreview(chunk);
        if (generation !== run.current) return;
        setPreviews((current) => {
          const next = { ...current };
          for (const item of response.items) next[item.packetSignalId] = item;
          return next;
        });
        setProgress((current) => current && { ...current, done: current.done + chunk.length });
      }
    } catch (caught) {
      if (generation === run.current) setError(errorText(caught, 'Не удалось получить предпросмотр.'));
    } finally {
      if (generation === run.current) setProgress(null);
    }
  };

  const previewing = progress !== null;
  const previewItems = candidates.map((c) => previews[c.packetSignalId]).filter((p): p is CncSawnApplyPreviewItem => Boolean(p));
  const confirmItems = buildSawnConfirmItems(previewItems, selected);
  const toPreview = sawnIdsToPreview(candidates, selected, new Set(Object.keys(previews).map(Number)));
  const rows: ApplyRow[] = candidates.map((c) => ({ ...c, preview: previews[c.packetSignalId] ?? null }));
  const apply = async () => {
    if (confirmItems.length === 0) return;
    run.current += 1; setProgress(null);
    setApplying(true); setError(null);
    try {
      const response = await cncSawnSignalsApi.applyConfirm(confirmItems);
      setResults(response.results);
      onApplied();
    } catch (caught) {
      setError(errorText(caught, 'Не удалось применить сигналы.'));
    } finally { setApplying(false); }
  };
  const resultById = new Map((results ?? []).map((r) => [r.packetSignalId, r]));
  const busy = loading || previewing || applying;

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title="Применить накопленные сигналы «Распилено»"
      width={1180}
      destroyOnClose
      footer={[
        <Button key="clear" onClick={() => setSelected([])} disabled={selected.length === 0 || busy || results !== null}>
          Снять отметки
        </Button>,
        <Button key="refresh" icon={<ReloadOutlined />} onClick={() => void loadList()} disabled={busy}>Обновить список</Button>,
        <Button key="preview" onClick={() => void previewSelected(false)} loading={previewing}
          disabled={toPreview.length === 0 || loading || applying || results !== null}>
          Предпросмотр выбранных{toPreview.length > 0 ? ` (${toPreview.length})` : ''}
        </Button>,
        <Button key="close" onClick={onClose}>Закрыть</Button>,
        <Button key="apply" type="primary" loading={applying} disabled={confirmItems.length === 0 || previewing || results !== null} onClick={() => void apply()}>
          Применить{confirmItems.length > 0 ? ` (${confirmItems.length})` : ''}
        </Button>,
      ]}
    >
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 12 }} />}
      <Space style={{ marginBottom: 8 }} wrap>
        {(loading || previewing) && <Spin size="small" />}
        <Text type="secondary">
          {loading
            ? 'Загружаем накопленные сигналы…'
            : previewing
              ? `Предпросмотр: ${progress.done} из ${progress.total}…`
              : `Раскроев: ${candidates.length}. Отмечено: ${selected.length}, с предпросмотром к применению: ${confirmItems.length}. `
                + 'Отметьте раскрои и нажмите «Предпросмотр выбранных»; применяются только просмотренные.'}
        </Text>
      </Space>
      <Table<ApplyRow>
        rowKey="packetSignalId"
        size="small"
        loading={loading}
        dataSource={rows}
        pagination={false}
        scroll={{ y: 420 }}
        locale={{ emptyText: <Empty description={loading ? 'Загрузка…' : 'Накопленных сигналов нет'} /> }}
        columns={[
          {
            title: '', key: 'select', width: 44,
            render: (_, row) => (
              <Checkbox
                disabled={results !== null || previewing || (row.preview !== null && !row.preview.eligible)}
                checked={selected.includes(row.packetSignalId)}
                onChange={(event) => setSelected((current) => event.target.checked
                  ? [...current, row.packetSignalId]
                  : current.filter((id) => id !== row.packetSignalId))}
                aria-label={sawnCandidateLabel(row)}
              />
            ),
          },
          {
            title: '№ раскроя', key: 'seq', width: 100,
            render: (_, row) => <Text className="tg-audit-num">{row.cutJobDisplayNumber ?? '—'}</Text>,
          },
          {
            title: 'Файл', key: 'program', width: 190,
            render: (_, row) => <Text>{row.programName ?? '—'}</Text>,
          },
          {
            title: 'Отправлен в чат', key: 'sentAt', width: 150,
            render: (_, row) => <Text className="tg-audit-num">{formatDateTime(row.sentAt)}</Text>,
          },
          {
            title: 'Состояние', key: 'state', width: 180,
            render: (_, row) => {
              const state = row.preview?.applyState ?? row.applyState;
              return <Tag color={SAWN_APPLY_STATE_COLORS[state]}>{SAWN_APPLY_STATE_LABELS[state] ?? state}</Tag>;
            },
          },
          {
            title: 'Что изменится', key: 'effect',
            render: (_, row) => {
              if (!row.preview) return <Text type="secondary">Нет предпросмотра</Text>;
              return row.preview.eligible
                ? <PreviewEffect item={row.preview} />
                : <Text type="danger">{row.preview.blockedReason ? SAWN_BLOCKED_REASON_LABELS[row.preview.blockedReason] ?? row.preview.blockedReason : 'Нельзя применить'}</Text>;
            },
          },
          {
            title: 'Результат', key: 'result', width: 160,
            render: (_, row) => {
              const result = resultById.get(row.packetSignalId);
              if (!result) return null;
              return (
                <Space direction="vertical" size={0}>
                  <Tag color={SAWN_APPLY_RESULT_COLORS[result.result]}>{SAWN_APPLY_RESULT_LABELS[result.result] ?? result.result}</Tag>
                  {result.reason && <Text type="secondary">{SAWN_BLOCKED_REASON_LABELS[result.reason] ?? result.reason}</Text>}
                </Space>
              );
            },
          },
        ]}
      />
    </Modal>
  );
}

export const TelegramSawnSignals: React.FC = () => {
  const [form] = Form.useForm<SawnFilterValues>();
  const [query, setQuery] = useState<CncSawnSignalsQuery>(() => buildSawnSignalsQuery({}));
  const [data, setData] = useState<CncSawnSignalItem[]>([]);
  const [settings, setSettings] = useState<CncSawnSignalSettings | null>(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applyOpen, setApplyOpen] = useState(false);
  const canManage = can('cut.manage');

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const response = await cncSawnSignalsApi.list(query);
      setData(response.items); setTotal(response.total); setSettings(response.settings);
    } catch (caught) {
      setData([]); setTotal(0);
      setError(errorText(caught, 'Не удалось загрузить сигналы.'));
    } finally { setLoading(false); }
  }, [query]);
  useEffect(() => { void load(); }, [load]);

  return (
    <div style={{ padding: '0 8px 16px' }}>
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        {settings && (
          <Alert
            type={settings.applyToPacket ? 'success' : 'info'}
            showIcon
            message={`Перенос в «Распилено» по реакции (${(settings.reactions ?? ['👍']).join(' ')}): ${settings.applyToPacket ? 'включён' : 'выключен'}`}
            description="Сигнал из чата фиксируется в журнале всегда. Переключатель и реакции — в «Настройки → Автостатусы»."
          />
        )}
        {error && <Alert type="error" showIcon message={error} />}
        <Form
          form={form}
          layout="inline"
          className="tg-audit-controls"
          initialValues={{ openOnly: false }}
          onFinish={(values) => setQuery(buildSawnSignalsQuery(values, 1, query.pageSize ?? 50))}
        >
          <Form.Item name="period"><DatePicker.RangePicker allowClear /></Form.Item>
          <Form.Item name="cutJobDisplayNumber"><Input allowClear maxLength={64} placeholder="№ раскроя" style={{ width: 130 }} /></Form.Item>
          <Form.Item name="applyState"><Select allowClear placeholder="Применение" style={{ width: 280 }} options={SAWN_APPLY_STATE_OPTIONS} /></Form.Item>
          <Form.Item name="openOnly" valuePropName="checked" label="Только открытые"><Switch /></Form.Item>
          <Form.Item>
            <Space wrap>
              <Button type="primary" htmlType="submit">Показать</Button>
              <Button icon={<ReloadOutlined />} onClick={() => void load()}>Обновить</Button>
              {canManage && <Button onClick={() => setApplyOpen(true)}>Применить накопленные…</Button>}
            </Space>
          </Form.Item>
        </Form>
        <Table<CncSawnSignalItem>
          rowKey="signalId"
          size="middle"
          loading={loading}
          dataSource={data}
          scroll={{ x: 1390 }}
          locale={{ emptyText: <Empty description="Сигналов нет" /> }}
          pagination={{ current: query.page ?? 1, pageSize: query.pageSize ?? 50, total, showSizeChanger: true }}
          onChange={(next) => setQuery((current) => ({ ...current, page: next.current ?? 1, pageSize: next.pageSize ?? 50 }))}
          columns={[
            { title: 'ERP увидела', dataIndex: 'firstObservedAt', key: 'firstObservedAt', width: 150, render: (v: string) => <Text className="tg-audit-num">{formatDateTime(v)}</Text> },
            {
              title: '№ раскроя', key: 'seq', width: 110,
              render: (_, r) => <Text className="tg-audit-num">{r.cutJobDisplayNumber ?? '—'}</Text>,
            },
            {
              title: 'Сообщение', key: 'message', width: 120,
              render: (_, r) => <Tag>{SAWN_ROLE_LABELS[r.messageRole] ?? r.messageRole}</Tag>,
            },
            { title: 'Реакция', key: 'reactions', width: 90, render: (_, r) => <Text>{sawnReactionsText(r.reactions)}</Text> },
            { title: 'Кто', key: 'reactor', width: 180, render: (_, r) => r.reactor ? <Text>{sawnReactorText(r.reactor)}</Text> : <Text type="secondary">скрыто Telegram</Text> },
            { title: 'Первая реакция', key: 'reactedAt', width: 160, render: (_, r) => r.reactedAt ? <Text className="tg-audit-num">{formatDateTime(r.reactedAt)}</Text> : <Text type="secondary">≈ при наблюдении</Text> },
            { title: 'Снят (замечено)', dataIndex: 'clearedObservedAt', key: 'clearedObservedAt', width: 150, render: (v: string | null) => <Text className="tg-audit-num">{formatDateTime(v)}</Text> },
            { title: 'Сообщение удалено', dataIndex: 'messageMissingObservedAt', key: 'messageMissingObservedAt', width: 150, render: (v: string | null) => <Text className="tg-audit-num">{formatDateTime(v)}</Text> },
            { title: 'Источник', dataIndex: 'origin', key: 'origin', width: 110, render: (v: CncSawnSignalItem['origin']) => <Tag>{SAWN_ORIGIN_LABELS[v] ?? v}</Tag> },
            {
              title: 'Применение', key: 'apply', width: 260,
              render: (_, r) => r.packetSignal ? (
                <Space size={4} wrap>
                  <Tag color={SAWN_APPLY_STATE_COLORS[r.packetSignal.applyState]}>{SAWN_APPLY_STATE_LABELS[r.packetSignal.applyState] ?? r.packetSignal.applyState}</Tag>
                  {r.packetSignal.freshness === 'late' && <Tag color="orange">поздний</Tag>}
                  {r.packetSignal.appliedAt && <Text type="secondary" className="tg-audit-num">{formatDateTime(r.packetSignal.appliedAt)}</Text>}
                </Space>
              ) : <Text type="secondary">—</Text>,
            },
          ]}
        />
      </Space>
      {canManage && <ApplyPendingModal open={applyOpen} onClose={() => setApplyOpen(false)} onApplied={() => void load()} />}
    </div>
  );
};
