import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Alert, Button, Checkbox, DatePicker, Empty, Input, Select, Space, Tag, Typography, message } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { Table } from '../../ui/tooltipDelay';
import { bazisSawOrdersApi, type SawListQuery, type SawOrdersPage } from '../../api/bazisSawOrdersApi';
import { formatNumber } from '../../utils/numberFormat';
import { can } from '../../utils/permissions';
import { useRefHeight, useStickyBottom } from '../../hooks/useElementHeight';
import { SawnMark } from '../labelPrint/SawOrderPrints';
import { useSawOrderMarks } from '../labelPrint/useSawOrderPrints';
import { BazisSawOrdersAgents } from './BazisSawOrdersAgents';
import { ClientLinks, CutSetLink } from './BazisSawOrderRefs';
import { DISABLED_TEXT, EMPTY_TEXT, PAGE_SIZE, classifyFailure, orderDateParts, requestGate, toRow, type SawRow } from './bazisSawOrdersModel';

/** «Заказы Базис-распила»: orders of the «Базис-Раскрой» folders collected by the utility on the managers' computers. */
export function BazisSawOrdersPage() {
  const [query, setQuery] = useState<SawListQuery>({ page: 1, pageSize: PAGE_SIZE });
  const [search, setSearch] = useState('');
  const [data, setData] = useState<SawOrdersPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [disabled, setDisabled] = useState(false);
  const navigate = useNavigate();
  const [agentsOpen, setAgentsOpen] = useState(false);
  const gate = useRef(requestGate()).current;
  // Sticky blocks: the title with the filters stays under the workspace tabs, the table header right under it.
  const headRef = useRef<HTMLDivElement>(null);
  const tabsHeight = useStickyBottom('.workspace-tabs');
  const headHeight = useRefHeight(headRef);

  const update = useCallback((patch: Partial<SawListQuery>) => setQuery((current) => ({ ...current, page: 1, ...patch })), []);

  const load = useCallback(async () => {
    const token = gate.start();
    setLoading(true);
    try {
      const page = await bazisSawOrdersApi.list({ ...query, tzOffset: dayjs().utcOffset() });
      if (!gate.isLatest(token)) return;
      setData(page);
      setError(null);
      setDisabled(false);
    } catch (caught) {
      if (!gate.isLatest(token)) return;
      const failure = classifyFailure(caught);
      if (failure.kind === 'disabled') setDisabled(true);
      else setError(failure.kind === 'error' ? failure.message : 'Не удалось загрузить заказы');
    } finally {
      if (gate.isLatest(token)) setLoading(false);
    }
  }, [query, gate]);

  useEffect(() => { void load(); }, [load]);
  // Typing searches after a short pause.
  useEffect(() => {
    if ((query.q ?? '') === search.trim()) return undefined;
    const timer = setTimeout(() => update({ q: search.trim() || undefined }), 400);
    return () => clearTimeout(timer);
  }, [search, query.q, update]);

  const financial = Boolean(data?.canViewFinancials) && can('bazis_saw_orders.view_financials');
  const canAgents = Boolean(data?.canManageAgents) && can('bazis_saw_orders.agents.manage');
  // «Распилено» comes from label printing of the saw centre: a second request with the ids of the page shown.
  const pageIds = useMemo(() => (data?.items ?? []).map((item) => item.orderId), [data]);
  const sawn = useSawOrderMarks(pageIds, data);

  const [rematching, setRematching] = useState(false);
  const rematch = async () => {
    setRematching(true);
    try {
      const result = await bazisSawOrdersApi.rematch();
      void message.success(result.skipped ? 'Сопоставление уже идёт' : `Проверено заказов: ${result.checked}, изменено связей: ${result.changed}`);
      void load();
    } catch (caught) {
      const failure = classifyFailure(caught);
      void message.error(failure.kind === 'error' ? failure.message : DISABLED_TEXT);
    } finally {
      setRematching(false);
    }
  };

  const columns = [
    { title: 'Заказ', dataIndex: 'folderName', render: (value: string) => <Typography.Text strong>{value}</Typography.Text> },
    {
      title: 'Дата', dataIndex: 'orderDate', width: 100, render: (value: string, row: SawRow) => {
        const { date, time } = orderDateParts(value, row.orderCreatedAt);
        return <>{date}{time ? <Typography.Text type="secondary" style={{ display: 'block', opacity: 0.7, fontSize: 12, lineHeight: 1.2 }}>{time}</Typography.Text> : null}</>;
      },
    },
    { title: 'Материалы', dataIndex: 'materialCount', align: 'right' as const, width: 100, render: (value: number) => formatNumber(value) },
    { title: 'Листов', dataIndex: 'sheets', align: 'right' as const, width: 90, render: (value: number | null) => (value === null ? '—' : formatNumber(value, 0)) },
    ...(sawn.available ? [{ title: 'Распилено', align: 'right' as const, width: 110, render: (_: unknown, row: SawRow) => <SawnMark mark={sawn.marks.get(row.orderId)} /> }] : []),
    {
      title: 'Рабочее место', render: (_: unknown, row: SawRow) => (
        <span>{row.machine}{row.manager ? <Typography.Text type="secondary"> · {row.manager}</Typography.Text> : null}</span>
      ),
    },
    {
      title: 'Новый цех', render: (_: unknown, row: SawRow) => (
        <Space size={4} wrap>
          {row.workshopCopy ? <Tag color="blue">передан в новый цех</Tag> : null}
          {row.copyAmbiguous ? <Tag color="orange">копия: требуется проверка</Tag> : null}
          {row.copyDiffers ? <Tag color="gold">состав отличается</Tag> : null}
          {row.multipleCuttings ? <Tag color="purple">несколько раскроев</Tag> : null}
        </Space>
      ),
    },
    { title: 'Папка', render: (_: unknown, row: SawRow) => (row.folderRemoved ? <Tag color="red">папка удалена</Tag> : null) },
    {
      title: 'Заказ 1С', render: (_: unknown, row: SawRow) => (row.onecState === 'unknown'
        ? <Typography.Text type="secondary">{row.onecText}</Typography.Text> : <span>{row.onecText}</span>),
    },
    { title: 'Клиент', render: (_: unknown, row: SawRow) => <ClientLinks clients={row.clients} /> },
    { title: 'Базис-раскрой', width: 130, render: (_: unknown, row: SawRow) => <CutSetLink cutSet={row.cutSet} twins={row.cutSetTwins} /> },
    ...(financial ? [{ title: 'Сумма', align: 'right' as const, render: (_: unknown, row: SawRow) => row.amount ?? '—' }] : []),
  ];

  const range: [Dayjs | null, Dayjs | null] = [query.dateFrom ? dayjs(query.dateFrom) : null, query.dateTo ? dayjs(query.dateTo) : null];

  return (
    <div style={{ width: '100%' }}>
      <div ref={headRef} style={{ position: 'sticky', top: tabsHeight, zIndex: 15, background: 'var(--app-bg)', display: 'flex', flexDirection: 'column', gap: 12, paddingBottom: 12 }}>
      <Space style={{ width: '100%', justifyContent: 'space-between' }} wrap>
        <Typography.Title level={4} style={{ margin: 0 }}>Заказы Базис-распила</Typography.Title>
        <Space wrap>
          {data?.canManage && can('bazis_saw_orders.manage') ? <Button loading={rematching} onClick={() => { void rematch(); }}>Сопоставить с 1С сейчас</Button> : null}
          {canAgents ? <Button onClick={() => setAgentsOpen(true)}>Рабочие места</Button> : null}
        </Space>
      </Space>
      {disabled ? <Alert type="info" showIcon message={DISABLED_TEXT} /> : (
          <Space wrap>
            <Input.Search allowClear placeholder="Название папки, номер…" style={{ width: 320, maxWidth: '100%' }}
              value={search} onChange={(event) => setSearch(event.target.value)} onSearch={(value) => update({ q: value.trim() || undefined })} />
            <Select style={{ width: 220 }} value={query.onec ?? 'all'} onChange={(value) => update({ onec: value === 'all' ? undefined : (value as 'linked' | 'unlinked') })}
              options={[{ value: 'all', label: 'Заказ 1С: все' }, { value: 'linked', label: 'Заказ 1С: привязан' }, { value: 'unlinked', label: 'Заказ 1С: не привязан' }]} />
            {can('cut.view') ? <Select style={{ width: 230 }} value={query.cutSet ?? 'all'} onChange={(value) => update({ cutSet: value === 'all' ? undefined : (value as 'linked' | 'unlinked') })}
              options={[{ value: 'all', label: 'Базис-раскрой: все' }, { value: 'linked', label: 'Базис-раскрой: найден' }, { value: 'unlinked', label: 'Базис-раскрой: не найден' }]} /> : null}
            {can('clients.view') ? <Select style={{ width: 210 }} value={query.client ?? 'all'} onChange={(value) => update({ client: value === 'all' ? undefined : (value as 'with' | 'without') })}
              options={[{ value: 'all', label: 'Клиент ERP: все' }, { value: 'with', label: 'Клиент ERP: есть' }, { value: 'without', label: 'Клиент ERP: нет' }]} /> : null}
            <Checkbox checked={Boolean(query.workshopCopy)} onChange={(event) => update({ workshopCopy: event.target.checked || undefined })}>
              только переданные в новый цех
            </Checkbox>
            <DatePicker.RangePicker value={range} format="DD.MM.YYYY" allowEmpty={[true, true]}
              onChange={(value) => update({ dateFrom: value?.[0]?.format('YYYY-MM-DD'), dateTo: value?.[1]?.format('YYYY-MM-DD') })} />
            <Button icon={<ReloadOutlined />} onClick={() => { void load(); }} aria-label="Обновить" />
          </Space>
      )}
      {!disabled && error ? <Alert type="error" showIcon message={error} /> : null}
      </div>
      {disabled ? null : (
          <Table<SawRow>
            rowKey="orderId" size="small" loading={loading} columns={columns} scroll={{ x: 1500 }}
            sticky={{ offsetHeader: tabsHeight + headHeight }}
            dataSource={(data?.items ?? []).map(toRow)}
            locale={{ emptyText: <Empty description={EMPTY_TEXT} image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
            onRow={(row) => ({ onClick: () => navigate(`/bazis-saw-orders/show/${row.orderId}`), style: { cursor: 'pointer' } })}
            pagination={{
              current: query.page, pageSize: PAGE_SIZE, total: data?.total ?? 0, showSizeChanger: false,
              showTotal: (total) => `Заказов: ${total}`, onChange: (page) => setQuery((current) => ({ ...current, page })),
            }}
          />
      )}
      {canAgents ? <BazisSawOrdersAgents open={agentsOpen} onClose={() => setAgentsOpen(false)} onRenamed={() => { void load(); }} /> : null}
    </div>
  );
}
