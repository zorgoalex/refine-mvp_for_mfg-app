import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Checkbox, DatePicker, Empty, Input, Select, Space, Spin, Tag, Typography } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import {
  labelPrintApi, type LabelPrintOrder, type LabelPrintOrderLabel, type LabelPrintOrderMap, type LabelPrintOrderMaps,
  type LabelPrintOrdersPage, type LabelPrintOrderState, type LabelPrintStation,
} from '../../api/labelPrintApi';
import { Table, Tooltip } from '../../ui/tooltipDelay';
import { formatDateTime } from '../../utils/dateFormat';
import { FolderLinks } from './FolderLinks';
import { LABEL_PRINT_DISABLED_TEXT, LABEL_PRINT_PAGE_SIZE, classifyLabelPrintFailure, partSize, requestGate } from './labelPrintModel';
import {
  MAP_KIND_HINTS, ORDER_STATE_VIEWS, ORDER_STATES, incompleteReason, labelRanges, labelsText, mapLabelsText, missingText,
} from './labelPrintOrdersModel';

const REFRESH_MS = 60_000;
/** The limit of the server: a longer period is refused. */
const PERIOD_MAX_DAYS = 31;
const PERIODS = [7, 14, 30];
const DAY = 'YYYY-MM-DD';
const lastDays = (days: number) => ({ dateFrom: dayjs().subtract(days - 1, 'day').format(DAY), dateTo: dayjs().format(DAY) });

const failureText = (caught: unknown): string => {
  const failure = classifyLabelPrintFailure(caught);
  return failure.kind === 'error' ? failure.message : LABEL_PRINT_DISABLED_TEXT;
};

/** «Заказы»: how far the labels of every order folder of the saw centre are printed, like the utility's own screen. */
export function LabelPrintOrders({ stations }: { stations: LabelPrintStation[] }) {
  /** Days back from today, or the dates chosen by hand: the page may stay open past midnight. */
  const [period, setPeriod] = useState<number | { dateFrom: string; dateTo: string }>(30);
  const [stationId, setStationId] = useState<number | undefined>(undefined);
  const [state, setState] = useState<LabelPrintOrderState | undefined>(undefined);
  const [unfinished, setUnfinished] = useState(false);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState<string | undefined>(undefined);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<LabelPrintOrdersPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Grows with every answer: a late print may change an opened order without moving its last print. */
  const [revision, setRevision] = useState(0);
  const gate = useRef(requestGate()).current;

  // Typing searches after a short pause.
  useEffect(() => {
    if ((q ?? '') === search.trim()) return undefined;
    const timer = setTimeout(() => { setQ(search.trim() || undefined); setPage(1); }, 400);
    return () => clearTimeout(timer);
  }, [search, q]);

  const load = useCallback(async (quiet = false) => {
    const token = gate.start();
    if (!quiet) setLoading(true);
    try {
      const answer = await labelPrintApi.orders({ ...(typeof period === 'number' ? lastDays(period) : period), tzOffset: dayjs().utcOffset(),
        stationId, q, state, unfinished, page, pageSize: LABEL_PRINT_PAGE_SIZE });
      if (!gate.isLatest(token)) return;
      // The list got shorter: the page asked for is no more, the last one is read instead.
      if (answer.items.length === 0 && answer.total > 0) { setPage(Math.ceil(answer.total / LABEL_PRINT_PAGE_SIZE)); return; }
      setData(answer);
      setRevision((value) => value + 1);
      setError(null);
    } catch (caught) {
      if (!gate.isLatest(token)) return;
      setError(failureText(caught));
      // The rows of the filters before must not stand under the new ones.
      if (!quiet) setData(null);
    } finally {
      if (gate.isLatest(token)) setLoading(false);
    }
  }, [period, stationId, q, state, unfinished, page, gate]);

  useEffect(() => { void load(); }, [load]);
  // Re-read once a minute, only while the browser tab is seen.
  useEffect(() => {
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(true); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  /** A changed filter starts from the first page, in one request. */
  const change = (apply: () => void) => { apply(); setPage(1); };
  const chooseDates = (from: Dayjs, to: Dayjs) => {
    if (to.startOf('day').diff(from.startOf('day'), 'day') >= PERIOD_MAX_DAYS) setError(`Период — не больше ${PERIOD_MAX_DAYS} дней. Числа заказа всегда за всю его историю`);
    else change(() => setPeriod({ dateFrom: from.format(DAY), dateTo: to.format(DAY) }));
  };
  const range: [Dayjs, Dayjs] = typeof period === 'number' ? [dayjs().subtract(period - 1, 'day'), dayjs()] : [dayjs(period.dateFrom), dayjs(period.dateTo)];
  const severalStations = stations.length > 1;

  const columns = [
    { title: 'Заказ', dataIndex: 'orderFolder', width: 200, render: (value: string, row: LabelPrintOrder) => <FolderLinks folder={value} event={row} /> },
    // Also when the list of stations did not load: rows of one name must differ.
    ...(severalStations || new Set(data?.items.map((item) => item.stationId)).size > 1 ? [{ title: 'Станок', dataIndex: 'stationTitle', width: 160 }] : []),
    { title: 'Состояние', dataIndex: 'state', width: 210, render: (value: LabelPrintOrderState) => {
      const view = ORDER_STATE_VIEWS[value];
      return view ? <Tooltip title={view.hint}><Tag color={view.color} style={{ marginInlineEnd: 0 }}>{view.text}</Tag></Tooltip> : '—';
    } },
    { title: 'Детали (бирки)', width: 210, render: (_: unknown, row: LabelPrintOrder) => {
      const reason = incompleteReason(row);
      return <span>{labelsText(row)}{reason ? <Typography.Text type="secondary" style={{ display: 'block', fontSize: 12 }}>{reason}</Typography.Text> : null}</span>;
    } },
    { title: 'Карты', width: 100, render: (_: unknown, row: LabelPrintOrder) => (row.mapsTotal > 0 ? `${row.mapsDone} из ${row.mapsTotal}` : '—') },
    { title: 'Не хватает', width: 230, render: (_: unknown, row: LabelPrintOrder) => missingText(row) },
    { title: <Tooltip title="Сколько раз бирки печатали повторно и сколько раз бирку открывали, но не печатали">Повторы / не напеч.</Tooltip>, width: 130,
      render: (_: unknown, row: LabelPrintOrder) => `${row.reprints} / ${row.openedNotPrinted}` },
    { title: 'Первая печать', dataIndex: 'firstPrintAt', width: 140, render: (value: string | null) => (value ? formatDateTime(value) : '—') },
    { title: 'Последняя печать', dataIndex: 'lastPrintAt', width: 140, render: (value: string | null) => (value ? formatDateTime(value) : '—') },
  ];

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap>
        {PERIODS.map((days) => (
          <Button key={days} type={period === days ? 'primary' : 'default'} onClick={() => change(() => setPeriod(days))}>{days} дней</Button>
        ))}
        <DatePicker.RangePicker value={range} format="DD.MM.YYYY" allowClear={false}
          onChange={(value) => { if (value?.[0] && value[1]) chooseDates(value[0], value[1]); }} />
        {severalStations ? (
          <Select style={{ width: 220 }} value={stationId ?? 0} onChange={(value) => change(() => setStationId(value || undefined))}
            options={[{ value: 0, label: 'Все станки' }, ...stations.map((station) => ({ value: station.stationId, label: station.title }))]} />
        ) : null}
        <Input.Search allowClear placeholder="Папка заказа…" style={{ width: 240, maxWidth: '100%' }} value={search}
          onChange={(event) => setSearch(event.target.value)} onSearch={(value) => change(() => setQ(value.trim() || undefined))} />
        <Checkbox checked={unfinished} onChange={(event) => change(() => setUnfinished(event.target.checked))}>только незаконченные</Checkbox>
        <Button icon={<ReloadOutlined />} onClick={() => { void load(); }} aria-label="Обновить" />
      </Space>
      <Space size={[8, 8]} wrap>
        {[undefined, ...ORDER_STATES].map((item) => (
          <Button key={item ?? 'all'} size="small" type={state === item ? 'primary' : 'default'} aria-pressed={state === item}
            onClick={() => change(() => setState(item))}>
            {item ? ORDER_STATE_VIEWS[item].text : 'все'}: {data?.counts[item ?? 'all'] ?? 0}
          </Button>
        ))}
      </Space>
      {error ? <Alert type="error" showIcon message={error} /> : null}
      <Table<LabelPrintOrder>
        rowKey={(row) => `${row.stationId}:${row.orderFolder}`} size="small" loading={loading} columns={columns} scroll={{ x: 1300 }}
        dataSource={data?.items ?? []}
        expandable={{ expandedRowRender: (row, _index, _indent, expanded) => (expanded ? <OrderMaps order={row} revision={revision} /> : null) }}
        locale={{ emptyText: <Empty description="Заказов с такими условиями нет" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
        pagination={{ current: page, pageSize: LABEL_PRINT_PAGE_SIZE, total: data?.total ?? 0, showSizeChanger: false,
          showTotal: (total) => `Заказов: ${total}`, onChange: setPage }}
      />
    </Space>
  );
}

const LABEL_COLUMNS = [
  { title: '№ бирки', dataIndex: 'labelNo', width: 90 },
  { title: 'Деталь', render: (_: unknown, row: LabelPrintOrderLabel) => [row.partName, row.position].filter(Boolean).join(' · ') || '—' },
  { title: 'Размер', width: 170, render: (_: unknown, row: LabelPrintOrderLabel) => partSize(row) ?? '—' },
  { title: 'Напечатана', dataIndex: 'lastPrintAt', width: 150, render: (value: string) => formatDateTime(value) },
  { title: 'Раз', dataIndex: 'prints', width: 70 },
];

/** The maps of an opened order. Read again with every answer of the list. */
function OrderMaps({ order, revision }: { order: LabelPrintOrder; revision: number }) {
  const { stationId, orderFolder } = order;
  const [data, setData] = useState<LabelPrintOrderMaps | null>(null);
  /** The answer of the list the maps were read for: until the next one comes they are marked as being read. */
  const [shown, setShown] = useState(-1);
  const [error, setError] = useState<string | null>(null);
  const gate = useRef(requestGate()).current;

  useEffect(() => {
    const token = gate.start();
    labelPrintApi.orderMaps(stationId, orderFolder).then(
      (answer) => { if (gate.isLatest(token)) { setData(answer); setShown(revision); setError(null); } },
      (caught: unknown) => { if (gate.isLatest(token)) setError(failureText(caught)); });
  }, [stationId, orderFolder, revision, gate]);

  if (error) return <Alert type="error" showIcon message={error} />;
  if (!data) return <Spin size="small" />;
  const columns = [
    { title: 'Карта (материал)', dataIndex: 'mapFolder', render: (value: string, row: LabelPrintOrderMap) => (
      <span>{value}{MAP_KIND_HINTS[row.kind] ? <Typography.Text type="secondary" style={{ display: 'block', fontSize: 12 }}>{MAP_KIND_HINTS[row.kind]}</Typography.Text> : null}</span>
    ) },
    { title: 'Бирки', width: 220, render: (_: unknown, row: LabelPrintOrderMap) => (
      <span>{mapLabelsText(row)}{row.bazis ? (
        <Typography.Text type="secondary" style={{ display: 'block', fontSize: 12 }} title="Бирки деталей без остатков. Сводка со станка считает и бирки остатков">
          ≈ {row.bazis.printed} из {row.bazis.labels} деталей по данным Базиса
        </Typography.Text>) : null}</span>
    ) },
    { title: 'Не напечатаны, №', render: (_: unknown, row: LabelPrintOrderMap) => (
      <span>{labelRanges(row.missingLabels) || '—'}{row.extraLabels.length > 0 ? (
        <Typography.Text type="secondary" style={{ display: 'block', fontSize: 12 }}>не из ведомости: {labelRanges(row.extraLabels)}</Typography.Text>) : null}</span>
    ) },
    { title: 'Повторы', dataIndex: 'reprints', width: 90 },
    { title: 'Последняя печать', dataIndex: 'lastPrintAt', width: 150, render: (value: string | null) => (value ? formatDateTime(value) : '—') },
  ];
  return (
    <Space direction="vertical" size="small" style={{ width: '100%' }}>
      {data.truncated ? <Alert type="info" showIcon message="Показаны первые 5000 напечатанных бирок. Числа посчитаны по всем" /> : null}
      <Table<LabelPrintOrderMap>
        rowKey="mapFolder" size="small" loading={shown !== revision} columns={columns} dataSource={data.maps} pagination={false}
        locale={{ emptyText: 'Карт пока нет' }}
        expandable={{
          rowExpandable: (row) => row.lastPrintAt !== null,
          expandedRowRender: (row) => (
            <Table<LabelPrintOrderLabel> rowKey="labelNo" size="small" columns={LABEL_COLUMNS}
              dataSource={data.labels.filter((label) => label.mapFolder === row.mapFolder)}
              pagination={{ pageSize: 50, showSizeChanger: false, hideOnSinglePage: true }} />
          ),
        }}
      />
    </Space>
  );
}
