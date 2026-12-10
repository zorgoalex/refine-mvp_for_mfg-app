import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Button, DatePicker, Empty, Input, Select, Space, Tabs, Tag, Typography } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import {
  labelPrintApi, type LabelPrintDay, type LabelPrintEvent, type LabelPrintEventType, type LabelPrintEventsPage,
  type LabelPrintEventsQuery, type LabelPrintStation,
} from '../../api/labelPrintApi';
import { featureFlags } from '../../config/featureFlags';
import { Table } from '../../ui/tooltipDelay';
import { formatDate, formatDateTime, formatDateTimeFull } from '../../utils/dateFormat';
import { formatNumber } from '../../utils/numberFormat';
import { can } from '../../utils/permissions';
import { LabelPrintStations } from './LabelPrintStations';
import {
  EVENT_TYPE_COLORS, EVENT_TYPE_LABELS, LABEL_PRINT_DISABLED_TEXT, LABEL_PRINT_EMPTY_TEXT, LABEL_PRINT_PAGE_SIZE,
  STATION_STATE_COLORS, STATION_STATE_LABELS, batchPosition, classifyLabelPrintFailure, eventDetails, folderLinks, requestGate, stationState,
} from './labelPrintModel';

const TYPE_OPTIONS = (Object.keys(EVENT_TYPE_LABELS) as LabelPrintEventType[]).map((type) => ({ value: type, label: EVENT_TYPE_LABELS[type] }));
/** The stations are few and their state matters while the page is open: it is re-read once a minute. */
const STATIONS_REFRESH_MS = 60_000;

type Period = Pick<LabelPrintEventsQuery, 'dateFrom' | 'dateTo' | 'stationId'>;

/**
 * «Печать бирок»: what the utility on the saw centre computer reports — every label sent to the label printer,
 * print jobs without a label, errors — with daily totals and the state of the station.
 */
export function LabelPrintPage() {
  const [tab, setTab] = useState('journal');
  const [period, setPeriod] = useState<Period>({});
  const [stations, setStations] = useState<LabelPrintStation[]>([]);
  const [disabled, setDisabled] = useState(false);
  const [stationsError, setStationsError] = useState<string | null>(null);
  const canManage = can('label_print.agents.manage');

  const loadStations = useCallback(async () => {
    try {
      const answer = await labelPrintApi.stations();
      setStations(answer.stations);
      setStationsError(null);
      setDisabled(false);
    } catch (caught) {
      const failure = classifyLabelPrintFailure(caught);
      if (failure.kind === 'disabled') setDisabled(true);
      else setStationsError(failure.message);
    }
  }, []);

  useEffect(() => {
    void loadStations();
    const timer = setInterval(() => { void loadStations(); }, STATIONS_REFRESH_MS);
    return () => clearInterval(timer);
  }, [loadStations]);

  const range: [Dayjs | null, Dayjs | null] = [period.dateFrom ? dayjs(period.dateFrom) : null, period.dateTo ? dayjs(period.dateTo) : null];
  const stationOptions = [{ value: 0, label: 'Все станки' }, ...stations.map((station) => ({ value: station.stationId, label: station.title }))];

  const filters = (
    <>
      <DatePicker.RangePicker value={range} format="DD.MM.YYYY" allowEmpty={[true, true]}
        onChange={(value) => setPeriod((current) => ({ ...current, dateFrom: value?.[0]?.format('YYYY-MM-DD'), dateTo: value?.[1]?.format('YYYY-MM-DD') }))} />
      {stations.length > 1 ? (
        <Select style={{ width: 220 }} value={period.stationId ?? 0} options={stationOptions}
          onChange={(value) => setPeriod((current) => ({ ...current, stationId: value || undefined }))} />
      ) : null}
    </>
  );

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Space style={{ width: '100%', justifyContent: 'space-between' }} wrap>
        <Typography.Title level={4} style={{ margin: 0 }}>Печать бирок</Typography.Title>
        <Space size={[8, 4]} wrap>
          {stations.map((station) => {
            const state = stationState(station);
            return (
              <Tag key={station.stationId} color={STATION_STATE_COLORS[state]}
                title={station.lastHeartbeatAt ? `Последний сигнал: ${formatDateTimeFull(station.lastHeartbeatAt)}` : undefined}>
                {station.title}: {STATION_STATE_LABELS[state]}
              </Tag>
            );
          })}
        </Space>
      </Space>
      {disabled ? <Alert type="info" showIcon message={LABEL_PRINT_DISABLED_TEXT} /> : (
        <>
          {stationsError ? <Alert type="error" showIcon message={stationsError} /> : null}
          <Tabs activeKey={tab} onChange={setTab} destroyInactiveTabPane items={[
            { key: 'journal', label: 'Журнал', children: <Journal period={period} filters={filters} /> },
            { key: 'daily', label: 'Итоги за день', children: <Daily period={period} filters={filters} stations={stations} /> },
            { key: 'stations', label: 'Станки', children: <LabelPrintStations stations={stations} canManage={canManage} onChanged={loadStations} /> },
          ]} />
        </>
      )}
    </Space>
  );
}

function Journal({ period, filters }: { period: Period; filters: React.ReactNode }) {
  const [page, setPage] = useState(1);
  const [types, setTypes] = useState<LabelPrintEventType[]>([]);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState<string | undefined>(undefined);
  const [data, setData] = useState<LabelPrintEventsPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gate = useRef(requestGate()).current;

  // A changed filter starts from the first page.
  useEffect(() => { setPage(1); }, [period, types, q]);
  // Typing searches after a short pause.
  useEffect(() => {
    if ((q ?? '') === search.trim()) return undefined;
    const timer = setTimeout(() => setQ(search.trim() || undefined), 400);
    return () => clearTimeout(timer);
  }, [search, q]);

  const load = useCallback(async () => {
    const token = gate.start();
    setLoading(true);
    try {
      const answer = await labelPrintApi.events({ ...period, page, pageSize: LABEL_PRINT_PAGE_SIZE, types, q, tzOffset: dayjs().utcOffset() });
      if (!gate.isLatest(token)) return;
      setData(answer);
      setError(null);
    } catch (caught) {
      if (!gate.isLatest(token)) return;
      const failure = classifyLabelPrintFailure(caught);
      setError(failure.kind === 'error' ? failure.message : LABEL_PRINT_DISABLED_TEXT);
    } finally {
      if (gate.isLatest(token)) setLoading(false);
    }
  }, [period, page, types, q, gate]);

  useEffect(() => { void load(); }, [load]);

  const columns = [
    { title: 'Время', dataIndex: 'occurredAt', width: 150, render: (value: string) => formatDateTimeFull(value) },
    { title: 'Станок', dataIndex: 'stationTitle', width: 160 },
    {
      title: 'Событие', dataIndex: 'type', width: 190, render: (value: LabelPrintEventType, row: LabelPrintEvent) => (
        <Space size={4} wrap>
          <Tag color={EVENT_TYPE_COLORS[value]}>{EVENT_TYPE_LABELS[value]}</Tag>
          {(row.reprintNo ?? 0) > 0 ? <Tag color="purple">повтор {row.reprintNo}</Tag> : null}
          {row.recovered ? <Tag color="gold" title="Утилита не увидела бирку в момент печати и нашла её позже, по времени последнего чтения файла бирки. Время печати точное, бирка определена с точностью до часа">восстановлена</Tag> : null}
        </Space>
      ),
    },
    // The folder name as the machine's computer sees it. It leads to the saw order and the «Базис-раскрой» set the
    // server found for it (only one of each, and only for a reader of those screens).
    { title: 'Папка заказа', dataIndex: 'orderFolder', width: 170, render: (value: string | null, row: LabelPrintEvent) => <FolderLinks folder={value} event={row} /> },
    { title: 'Карта (материал)', dataIndex: 'mapFolder', ellipsis: true, render: (value: string | null) => value ?? '—' },
    { title: '№ бирки', dataIndex: 'labelNo', width: 90, align: 'right' as const, render: (value: number | null) => value ?? '—' },
    { title: 'Деталь', render: (_: unknown, row: LabelPrintEvent) => eventDetails(row) || '—' },
    {
      title: 'Задание', width: 110, render: (_: unknown, row: LabelPrintEvent) => {
        const batch = batchPosition(row);
        return row.printJobId === null ? '—' : <span>№ {row.printJobId}{batch ? <Typography.Text type="secondary"> · {batch}</Typography.Text> : null}</span>;
      },
    },
    {
      title: 'Ведомость', width: 150, render: (_: unknown, row: LabelPrintEvent) => (row.type !== 'label_printed' ? null
        : row.hasXbirHash ? <Tag color="green">проверяется</Tag>
          : <Tag color="orange" title="Утилита не прислала контрольную сумму ведомости: бирка не будет засчитана в прогресс заказа">без контрольной суммы</Tag>),
    },
  ];

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap>
        {filters}
        <Select<LabelPrintEventType[]> mode="multiple" allowClear placeholder="Все события" style={{ minWidth: 240 }} maxTagCount="responsive"
          value={types} options={TYPE_OPTIONS} onChange={setTypes} />
        <Input.Search allowClear placeholder="Папка заказа…" style={{ width: 240, maxWidth: '100%' }}
          value={search} onChange={(event) => setSearch(event.target.value)} onSearch={(value) => setQ(value.trim() || undefined)} />
        <Button icon={<ReloadOutlined />} onClick={() => { void load(); }} aria-label="Обновить" />
      </Space>
      {error ? <Alert type="error" showIcon message={error} /> : null}
      <Table<LabelPrintEvent>
        rowKey={(row) => `${row.stationId}:${row.eventId}`} size="small" loading={loading} columns={columns} scroll={{ x: 1400 }}
        dataSource={data?.items ?? []}
        locale={{ emptyText: <Empty description={LABEL_PRINT_EMPTY_TEXT} image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
        pagination={{
          current: page, pageSize: LABEL_PRINT_PAGE_SIZE, total: data?.total ?? 0, showSizeChanger: false,
          showTotal: (total) => `Событий: ${total}`, onChange: setPage,
        }}
      />
    </Space>
  );
}

function Daily({ period, filters, stations }: { period: Period; filters: React.ReactNode; stations: LabelPrintStation[] }) {
  const [days, setDays] = useState<LabelPrintDay[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gate = useRef(requestGate()).current;

  const load = useCallback(async () => {
    const token = gate.start();
    setLoading(true);
    try {
      const answer = await labelPrintApi.daily({ ...period, tzOffset: dayjs().utcOffset() });
      if (!gate.isLatest(token)) return;
      setDays(answer.days);
      setError(null);
    } catch (caught) {
      if (!gate.isLatest(token)) return;
      const failure = classifyLabelPrintFailure(caught);
      setError(failure.kind === 'error' ? failure.message : LABEL_PRINT_DISABLED_TEXT);
    } finally {
      if (gate.isLatest(token)) setLoading(false);
    }
  }, [period, gate]);

  useEffect(() => { void load(); }, [load]);

  const titles = new Map(stations.map((station) => [station.stationId, station.title]));
  const count = (value: number) => (value > 0 ? formatNumber(value, 0) : '—');
  const time = (value: string | null) => (value ? formatDateTime(value).split(' ').pop() : '—');
  const columns = [
    { title: 'День', dataIndex: 'day', width: 110, render: (value: string) => formatDate(value) },
    { title: 'Станок', dataIndex: 'stationId', render: (value: number) => titles.get(value) ?? '—' },
    { title: 'Бирок напечатано', dataIndex: 'labelsPrinted', align: 'right' as const, render: count },
    { title: 'из них повторно', dataIndex: 'reprints', align: 'right' as const, render: count },
    { title: 'из них восстановлено', dataIndex: 'labelsRecovered', align: 'right' as const, render: (value: number | undefined) => count(value ?? 0) },
    { title: 'Заказов', dataIndex: 'orderFolders', align: 'right' as const, render: count },
    { title: 'Заданий без бирки', dataIndex: 'jobsWithoutLabel', align: 'right' as const, render: count },
    { title: 'Открыто, не напечатано', dataIndex: 'labelsOpenedNotPrinted', align: 'right' as const, render: count },
    { title: 'Ошибок печати', dataIndex: 'printErrors', align: 'right' as const, render: (value: number) => (value > 0 ? <Typography.Text type="danger">{value}</Typography.Text> : '—') },
    { title: 'Первая бирка', dataIndex: 'firstPrintAt', width: 120, render: time },
    { title: 'Последняя бирка', dataIndex: 'lastPrintAt', width: 130, render: time },
  ];

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap>
        {filters}
        <Button icon={<ReloadOutlined />} onClick={() => { void load(); }} aria-label="Обновить" />
      </Space>
      {error ? <Alert type="error" showIcon message={error} /> : null}
      <Table<LabelPrintDay>
        rowKey={(row) => `${row.day}:${row.stationId}`} size="small" loading={loading} columns={columns} scroll={{ x: 1100 }}
        dataSource={days} pagination={{ pageSize: 31, showSizeChanger: false, hideOnSinglePage: true }}
        locale={{ emptyText: <Empty description="За выбранный период печати не было" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
      />
    </Space>
  );
}

/** The folder of a journal row: a link to its saw order, and to its «Базис-раскрой» set when the folder is of the «БР» series. */
function FolderLinks({ folder, event }: { folder: string | null; event: LabelPrintEvent }) {
  if (!folder) return <>—</>;
  const { sawOrderId, cutSet } = folderLinks(event, { sawOrders: can('bazis_saw_orders.view'), cutSets: featureFlags.bazisCut && can('cut.view') });
  const name = <Typography.Text strong style={{ color: 'inherit' }}>{folder}</Typography.Text>;
  if (sawOrderId === null && cutSet === null) return <Typography.Text strong>{folder}</Typography.Text>;
  if (sawOrderId === null) return <Link to={`/bazis-cut/${cutSet!.cutSetId}`} title="Открыть набор «Базис-раскрой»">{name}</Link>;
  return (
    <span>
      <Link to={`/bazis-saw-orders/show/${sawOrderId}`} title="Открыть заказ Базис-распила">{name}</Link>
      {cutSet ? <Typography.Text type="secondary" style={{ display: 'block', fontSize: 12 }}>
        <Link to={`/bazis-cut/${cutSet.cutSetId}`} title="Открыть набор «Базис-раскрой»">{cutSet.name}</Link>
      </Typography.Text> : null}
    </span>
  );
}
