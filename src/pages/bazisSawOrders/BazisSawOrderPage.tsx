import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Alert, Button, Card, Checkbox, Descriptions, Input, Select, Space, Spin, Switch, Tabs, Tag, Typography, message } from 'antd';
import { ArrowLeftOutlined, ReloadOutlined } from '@ant-design/icons';
import type { ColumnType, ColumnsType } from 'antd/es/table';
import { Table, Tooltip } from '../../ui/tooltipDelay';
import { bazisSawOrdersApi, type SawMaterial, type SawOrderCard, type SawOrderDocument, type SawSource } from '../../api/bazisSawOrdersApi';
import { SawOrderPrintsTab } from '../labelPrint/SawOrderPrints';
import {
  SAWN_STATUS_TEXT, SAWN_UNKNOWN_HINTS, cardSawn, cardSawnText, isSawn, partLabelsOf, partPieceLabels, partSawn, sawnOfLabels, sawnPieces, sawnReadiness,
} from '../labelPrint/sawOrderPrintsModel';
import { useSawOrderPrints } from '../labelPrint/useSawOrderPrints';
import { BazisSawOrderOnec } from './BazisSawOrderOnec';
import { ClientLinks, CutSetBlock, CutSetLink } from './BazisSawOrderRefs';
import { useTabStore } from '../../stores/tabStore';
import { formatDate, formatDateTime } from '../../utils/dateFormat';
import { formatNumber } from '../../utils/numberFormat';
import {
  EDGE_SIDES, asNumber, compareValues, asObjects, asText, edgeLabel, filterParts, isObject, ofActiveMaterials, partTotals, plainText, sumBy,
  toPartRows, toSheetRows,
  type EdgeSide, type Loose, type PartRow, type SheetRow,
} from './bazisSawOrderDocument';
import {
  DATE_SOURCE_LABELS, DISABLED_TEXT, ROLE_LABELS, buildHistory, classifyFailure, onecStateText, orderDateParts, primarySource, requestGate, toRow,
  workplaceLines, workplaces,
} from './bazisSawOrdersModel';

const DASH = '—';
const NO_KEYS: ReadonlySet<string> = new Set();
const num = (value: number | null | undefined, precision = 0): string => (value === null || value === undefined ? DASH : formatNumber(value, precision));
/** Sizes come whole or with a tenth («2763,4»): no trailing zeroes. */
const size = (value: number | null): string => (value === null ? DASH : formatNumber(value, Number.isInteger(value) ? 0 : 1));
const pair = (a: number | null, b: number | null): string => (a === null && b === null ? DASH : `${size(a)} × ${size(b)}`);
const text = (value: string | null | undefined): ReactNode => (value ? value : DASH);
const count = (value: number | boolean | null): string => (typeof value === 'number' ? (value ? formatNumber(value) : '') : '');
const flag = (value: number | boolean | null): string => (value === true ? 'да' : '');

const EDGE_TITLES: Record<typeof EDGE_SIDES[number], string> = { l1: 'L1', l2: 'L2', w1: 'W1', w2: 'W2' };

function edgeCell(edge: EdgeSide | null): ReactNode {
  if (!edge) return '';
  const details = [
    edge.designation ? `обозначение: ${edge.designation}` : null,
    edge.thickness !== null ? `толщина: ${edge.thickness} мм` : null,
    edge.allowance !== null ? `припуск: ${edge.allowance} мм` : null,
    edge.lengthMm !== null ? `длина: ${formatNumber(edge.lengthMm)} мм` : null,
    edge.order !== null ? `порядок: ${edge.order}` : null,
  ].filter(Boolean).join('; ');
  return <Tooltip title={details}><span>{edgeLabel(edge)}</span></Tooltip>;
}

type PartColumn = ColumnType<PartRow> & { sortBy?: (row: PartRow) => unknown; children?: PartColumn[] };

const PART_COLUMNS: PartColumn[] = [
  { title: '№', dataIndex: 'rowNo', width: 56, fixed: 'left', align: 'right', defaultSortOrder: 'ascend' },
  { title: 'Позиция', dataIndex: 'position', width: 96, fixed: 'left', render: text },
  { title: 'Наименование', dataIndex: 'name', width: 180, fixed: 'left', render: text },
  { title: 'Длина', dataIndex: 'length', width: 80, align: 'right', render: size },
  { title: 'Ширина', dataIndex: 'width', width: 80, align: 'right', render: size },
  { title: 'Кол-во', dataIndex: 'quantity', width: 70, align: 'right', render: (value: number | null) => num(value) },
  { title: 'Толщ.', dataIndex: 'thickness', width: 60, align: 'right', render: (value: number | null) => num(value) },
  { title: 'Материал', dataIndex: 'materialName', width: 240, render: text },
  { title: 'м² (1 шт)', dataIndex: 'areaM2', width: 90, align: 'right', render: (value: number | null) => num(value, 3) },
  { title: 'Периметр, м', dataIndex: 'perimeterM', width: 100, align: 'right', render: (value: number | null) => num(value, 3) },
  {
    title: 'Размеры', children: [
      { title: 'Пильный', width: 120, sortBy: (row) => row.sawLength, render: (_: unknown, row) => pair(row.sawLength, row.sawWidth) },
      { title: 'Заготовка', width: 120, sortBy: (row) => row.blankLength, render: (_: unknown, row) => pair(row.blankLength, row.blankWidth) },
      { title: 'Без кромки', width: 130, sortBy: (row) => row.lengthWithoutEdge, render: (_: unknown, row) => pair(row.lengthWithoutEdge, row.widthWithoutEdge) },
    ],
  },
  { title: 'Кромка', children: EDGE_SIDES.map((side): PartColumn => ({ title: EDGE_TITLES[side], width: 170, sortBy: (row) => edgeLabel(row.edges[side]), render: (_: unknown, row: PartRow) => edgeCell(row.edges[side]) })) },
  {
    title: 'Облицовка', children: [
      { title: 'Лицо', dataIndex: 'facingFront', width: 140 },
      { title: 'Тыл', dataIndex: 'facingBack', width: 140 },
    ],
  },
  {
    title: 'Отверстия', children: [
      { title: 'Всего', dataIndex: 'holesTotal', width: 70, align: 'right', render: (value: number | null) => (value ? formatNumber(value) : '') },
      { title: 'Пласть', width: 70, align: 'right', sortBy: (row) => row.machining.holesFace, render: (_: unknown, row) => count(row.machining.holesFace) },
      { title: 'верх', width: 60, align: 'right', sortBy: (row) => row.machining.holesFaceTop, render: (_: unknown, row) => count(row.machining.holesFaceTop) },
      { title: 'низ', width: 60, align: 'right', sortBy: (row) => row.machining.holesFaceBottom, render: (_: unknown, row) => count(row.machining.holesFaceBottom) },
      { title: 'Сквозные', width: 85, align: 'right', sortBy: (row) => row.machining.holesThrough, render: (_: unknown, row) => count(row.machining.holesThrough) },
      { title: 'Торец', width: 70, align: 'right', sortBy: (row) => row.machining.holesEdge, render: (_: unknown, row) => count(row.machining.holesEdge) },
    ],
  },
  {
    title: 'Обработка', children: [
      { title: 'Пазы прям.', width: 95, align: 'right', sortBy: (row) => row.machining.straightGrooves, render: (_: unknown, row) => count(row.machining.straightGrooves) },
      { title: 'Пазы кривол.', width: 105, align: 'right', sortBy: (row) => row.machining.curvedGrooves, render: (_: unknown, row) => count(row.machining.curvedGrooves) },
      { title: 'Вырезы', width: 75, align: 'right', sortBy: (row) => row.machining.cutouts, render: (_: unknown, row) => count(row.machining.cutouts) },
      { title: 'Непрямоуг.', width: 95, sortBy: (row) => row.machining.nonRectangular, render: (_: unknown, row) => flag(row.machining.nonRectangular) },
      { title: 'Гнутая', width: 70, sortBy: (row) => row.machining.bent, render: (_: unknown, row) => flag(row.machining.bent) },
      { title: 'Пластик', width: 75, sortBy: (row) => row.machining.plastic, render: (_: unknown, row) => flag(row.machining.plastic) },
    ],
  },
  {
    title: 'Контур', children: [
      { title: 'Отрезки', width: 80, align: 'right', sortBy: (row) => row.machining.contourSegments, render: (_: unknown, row) => count(row.machining.contourSegments) },
      { title: 'Дуги', width: 60, align: 'right', sortBy: (row) => row.machining.contourArcs, render: (_: unknown, row) => count(row.machining.contourArcs) },
      { title: 'Окружн.', width: 80, align: 'right', sortBy: (row) => row.machining.contourCircles, render: (_: unknown, row) => count(row.machining.contourCircles) },
    ],
  },
  { title: 'Текстура', dataIndex: 'textureOrientation', width: 100, render: (value: string | null) => value ?? '' },
  { title: 'Повёрнута', dataIndex: 'rotated', width: 95, render: (value: boolean | null) => (value ? 'да' : '') },
  { title: 'Листы', dataIndex: 'sheets', width: 90 },
  { title: 'Изделие', dataIndex: 'product', width: 140, render: (value: string | null) => value ?? '' },
  { title: 'Модель', dataIndex: 'modelName', width: 140, render: (value: string | null) => value ?? '' },
  { title: 'Поз. в изделии', dataIndex: 'positionInProduct', width: 130, render: (value: string | null) => value ?? '' },
  { title: 'Обозначение', dataIndex: 'designation', width: 150, render: (value: string | null) => value ?? '' },
  { title: 'Обозн. в изделии', dataIndex: 'designationInProduct', width: 150, render: (value: string | null) => value ?? '' },
  { title: 'Свойства', dataIndex: 'customProperties', width: 220 },
  { title: 'Эскиз', dataIndex: 'sketchFile', width: 260, render: (value: string | null) => value ?? '' },
  { title: 'Прочее', width: 240, sortBy: (row) => [row.machiningOther, row.other].filter(Boolean).join('; '), render: (_: unknown, row) => [row.machiningOther, row.other].filter(Boolean).join('; ') },
  { title: 'ID детали', dataIndex: 'partId', width: 300, render: (value: string | null) => value ?? '' },
];


const NAME_MIN = 110;
const NAME_MAX = 640;

/** Width of the «Наименование» column: the longest name of the order, measured in the page font. */
function nameColumnWidth(rows: PartRow[]): number {
  let longest = 'Наименование';
  for (const row of rows) if (row.name && row.name.length > longest.length) longest = row.name;
  let width = longest.length * 8;
  try {
    const context = window.document.createElement('canvas').getContext('2d');
    if (context) {
      const style = window.getComputedStyle(window.document.body);
      context.font = `${style.fontSize} ${style.fontFamily}`;
      width = Math.max(...rows.map((row) => context.measureText(row.name ?? '').width), context.measureText('Наименование').width + 24);
    }
  } catch { /* the estimate by length stays */ }
  return Math.min(NAME_MAX, Math.max(NAME_MIN, Math.ceil(width) + 20));
}

/** Every column sorts both ways by a click on its header. */
function sortable(columns: PartColumn[], nameWidth: number): PartColumn[] {
  return columns.map((column) => {
    if (column.children) return { ...column, children: sortable(column.children, nameWidth) };
    const { sortBy, ...rest } = column;
    const key = typeof rest.dataIndex === 'string' ? rest.dataIndex as keyof PartRow : null;
    const pick = sortBy ?? (key ? (row: PartRow) => row[key] : null);
    return {
      ...rest, showSorterTooltip: false,
      ...(rest.dataIndex === 'name' ? { width: nameWidth } : {}),
      ...(pick ? { sorter: (a: PartRow, b: PartRow) => compareValues(pick(a), pick(b)) } : {}),
    };
  });
}

const widthOf = (columns: PartColumn[]): number =>
  columns.reduce((sum, column) => sum + (column.children ? widthOf(column.children) : Number(column.width) || 0), 0);


/** Under a part: where it lies on the sheets and the row of the Bazis file as it was read. */
function PartExpanded({ row }: { row: PartRow }) {
  return (
    <Space direction="vertical" size="small" style={{ width: '100%' }}>
      {row.placements.length ? (
        <div>
          <Typography.Text strong>Раскладка: </Typography.Text>
          {row.placements.map((placement, index) => (
            <Tag key={index}>
              лист {placement.sheetNumber ?? DASH}{placement.mapNumber !== null ? `, карта ${placement.mapNumber}` : ''}
              {placement.label !== null ? `, бирка ${placement.label}` : ''} · X {size(placement.x)}, Y {size(placement.y)}
            </Tag>
          ))}
        </div>
      ) : null}
      {row.raw.map((raw, index) => (
        <Descriptions key={index} size="small" bordered column={{ xs: 1, sm: 2, lg: 4 }} title={row.raw.length > 1 ? `Строка Базиса ${index + 1}` : 'Строка Базиса'}>
          {Object.entries(raw).map(([key, value]) => <Descriptions.Item key={key} label={key}>{plainText(value) || DASH}</Descriptions.Item>)}
        </Descriptions>
      ))}
    </Space>
  );
}

const SUMMARY_STYLE = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 32px', padding: '8px 12px', border: '1px solid var(--ant-color-border-secondary, #f0f0f0)', borderRadius: 8 } as const;

/** One fact of the order summary line: the value and a quiet line under it, as in the summary of an MDF order. */
function Fact({ main, sub, right }: { main: ReactNode; sub: ReactNode; right?: boolean }) {
  return (
    <div style={{ display: 'grid', minWidth: 0, ...(right ? { marginLeft: 'auto', textAlign: 'right' as const } : {}) }}>
      <strong>{main}</strong>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>{sub}</Typography.Text>
    </div>
  );
}

const simpleColumns = (columns: [string, string, ('right' | undefined)?][]): ColumnsType<Loose> =>
  columns.map(([title, key, align]) => ({
    title, align, render: (_: unknown, row: Loose) => {
      const value = row[key];
      return typeof value === 'number' ? formatNumber(value, Number.isInteger(value) ? 0 : 3) : plainText(value) || DASH;
    },
  }));

/** One order of «Заказы Базис-распила» as a full page: the header, every part, materials, sheets and the folder history. */
export function BazisSawOrderPage() {
  const { id } = useParams();
  const orderId = Number(id);
  const valid = Number.isSafeInteger(orderId) && orderId > 0;
  const navigate = useNavigate();
  const setTabTitle = useTabStore((state) => state.setTabTitle);
  const [card, setCard] = useState<SawOrderCard | null>(null);
  const [whole, setWhole] = useState<SawOrderDocument | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [partsError, setPartsError] = useState<string | null>(null);
  const [materialFilter, setMaterialFilter] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  const [allCuttings, setAllCuttings] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [showSawn, setShowSawn] = useState(true);
  const gate = useRef(requestGate()).current;

  useEffect(() => {
    if (!valid) { setError('Заказ не найден'); return; }
    const token = gate.start();
    setLoading(true);
    setError(null);
    setPartsError(null);
    const fail = (caught: unknown, target: (message: string) => void) => {
      if (!gate.isLatest(token)) return;
      const failure = classifyFailure(caught);
      if (failure.kind === 'merged') { navigate(`/bazis-saw-orders/show/${failure.orderId}`, { replace: true }); return; }
      target(failure.kind === 'disabled' ? DISABLED_TEXT : failure.message);
    };
    // The card and the document are independent reads: a slow or failed document must not hide the header.
    const cardRead = bazisSawOrdersApi.row(orderId).then((answer) => { if (gate.isLatest(token)) setCard(answer); })
      .catch((caught) => fail(caught, setError));
    const documentRead = bazisSawOrdersApi.document(orderId).then((answer) => { if (gate.isLatest(token)) setWhole(answer); })
      .catch((caught) => fail(caught, setPartsError));
    void Promise.all([cardRead, documentRead]).finally(() => { if (gate.isLatest(token)) setLoading(false); });
  }, [orderId, valid, gate, navigate, reloadTick]);

  // The card and the document were read at different order versions: read both again (a few times at most).
  const settleTries = useRef(0);
  useEffect(() => {
    if (!card || !whole || whole.orderVersion === null || whole.orderVersion === undefined) return;
    if (whole.orderVersion === card.version) { settleTries.current = 0; return; }
    if (settleTries.current >= 3) return;
    settleTries.current += 1;
    setReloadTick((tick) => tick + 1);
  }, [card, whole]);
  const unsettled = Boolean(card && whole && typeof whole.orderVersion === 'number' && whole.orderVersion !== card.version);

  useEffect(() => {
    if (valid && card?.folderName) setTabTitle(`/bazis-saw-orders/show/${orderId}`, card.folderName);
  }, [card?.folderName, orderId, setTabTitle, valid]);

  const document = whole?.document ?? null;
  const header: Loose = isObject(document?.header) ? document.header : {};
  // A material folder with several cuttings: only one of them counts. Everything below shows the counted ones
  // unless the reader asks for all.
  // The marks come with the document (one snapshot on the server), not from the card: a revision arriving between
  // the two reads must not mix the parts of one revision with the marks of another.
  const inactiveKeys = useMemo(() => new Set(whole?.inactiveMaterialKeys
    ?? (card?.materials ?? []).filter((material) => material.isActive === false).map((material) => material.materialKey).filter((key): key is string => Boolean(key))),
  [whole, card]);
  const hasChoice = inactiveKeys.size > 0;
  const hidden = allCuttings ? NO_KEYS : inactiveKeys;
  // Rows are numbered in the order of their positions («2» before «10»): the number stays with the row when the
  // table is sorted by another column.
  const allParts = useMemo(() => [...toPartRows(document)].sort((a, b) => compareValues(a.position, b.position))
    .map((row, index) => ({ ...row, rowNo: index + 1 })), [document]);
  const parts = useMemo(() => allParts.filter((part) => !part.materialKey || !hidden.has(part.materialKey)), [allParts, hidden]);
  const sheets = useMemo(() => toSheetRows(document).filter((sheet) => !sheet.materialKey || !hidden.has(sheet.materialKey)), [document, hidden]);
  // «Распилено»: label prints of the saw centre, read apart from the order (and again when its version changes).
  const prints = useSawOrderPrints(valid ? orderId : null, `${reloadTick}:${card?.version ?? ''}`);
  // Offcuts of a sheet have labels in the same row of numbers: only the labels of the parts of the document are pieces.
  // The prints are laid over the parts only when both are of one version of the order and every print is there.
  const sawnState = sawnReadiness({ orderId, cardVersion: card?.version, documentVersion: whole ? whole.orderVersion ?? card?.version : undefined, prints: prints.data, loading: prints.loading || loading, error: prints.error });
  const partLabels = useMemo(() => (whole && sawnState !== 'stale' && sawnState !== 'loading' ? partLabelsOf(allParts) : null), [whole, allParts, sawnState]);
  const sawnAt = useMemo(() => sawnPieces(sawnState === 'ready' ? prints.data?.prints ?? [] : [], partLabels), [prints.data, partLabels, sawnState]);
  // A new version of the order arrived between the requests: read everything again (a few times at most).
  const sawnTries = useRef(0);
  useEffect(() => {
    if (sawnState === 'ready') { sawnTries.current = 0; return; }
    if (sawnState !== 'stale' || sawnTries.current >= 3) return;
    sawnTries.current += 1;
    setReloadTick((tick) => tick + 1);
  }, [sawnState]);
  const partColumns = useMemo(() => {
    if (!prints.available) return sortable(PART_COLUMNS, nameColumnWidth(allParts));
    const at = PART_COLUMNS.findIndex((column) => column.dataIndex === 'quantity') + 1;
    const insert = (columns: PartColumn[]) => sortable([...PART_COLUMNS.slice(0, at), ...columns, ...PART_COLUMNS.slice(at)], nameColumnWidth(allParts));
    if (sawnState !== 'ready') {
      const unknown = (title: string): PartColumn => ({ title, width: title === 'Статус' ? 110 : 104, align: title === 'Статус' ? undefined : 'right', render: () => <Tooltip title={SAWN_UNKNOWN_HINTS[sawnState]}><Typography.Text type="secondary">{sawnState === 'loading' ? '…' : '?'}</Typography.Text></Tooltip> });
      return insert(showSawn ? [unknown('Статус'), unknown('Распилено')] : [unknown('Статус')]);
    }
    // A piece of a part is one placement on a sheet with its own label number.
    const sawnOf = (row: PartRow) => sawnOfLabels(sawnAt, row.materialKey, partPieceLabels(row).labels);
    // «Распилено» as the status of the position, the way an ERP order shows the status of a detail: the label of
    // every piece of it was printed on the saw centre.
    const statusColumn: PartColumn = {
      title: 'Статус', width: 110, sortBy: (row) => (isSawn(partSawn(row, sawnAt)) ? 1 : 0),
      render: (_: unknown, row) => {
        const sawn = partSawn(row, sawnAt);
        if (!isSawn(sawn)) return null;
        return <Tooltip title={`Бирки всех деталей напечатаны${sawn!.lastAt ? `, последняя ${formatDateTime(sawn!.lastAt)}` : ''}`}><Tag color="orange" style={{ marginInlineEnd: 0 }}>{SAWN_STATUS_TEXT}</Tag></Tooltip>;
      },
    };
    if (!showSawn) return insert([statusColumn]);
    const sawnColumn: PartColumn = {
      title: 'Распилено', width: 104, align: 'right', sortBy: (row) => sawnOf(row).sawn,
      render: (_: unknown, row) => {
        const own = partPieceLabels(row);
        // The document has no label number for every piece of this part: which labels are its pieces is not known.
        if (!own.complete) return <Tooltip title="В документе заказа нет номеров бирок этой детали"><Typography.Text type="secondary">?</Typography.Text></Tooltip>;
        const { sawn, lastAt } = sawnOf(row);
        const pieces = own.labels.size;
        if (!sawn) return <Typography.Text type="secondary">0 из {pieces}</Typography.Text>;
        return <Tooltip title={lastAt ? `Последняя бирка: ${formatDateTime(lastAt)}` : ''}><span>{sawn >= pieces ? <Tag color="green" style={{ marginInlineEnd: 0 }}>{sawn} из {pieces}</Tag> : `${sawn} из ${pieces}`}</span></Tooltip>;
      },
    };
    return insert([statusColumn, sawnColumn]);
  }, [allParts, prints.available, showSawn, sawnAt, sawnState]);
  const shownParts = useMemo(() => filterParts(parts, materialFilter, search), [parts, materialFilter, search]);
  const history = useMemo(() => (card ? buildHistory(card) : []), [card]);
  const materialOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const part of parts) if (part.materialKey && !seen.has(part.materialKey)) seen.set(part.materialKey, part.materialName ?? part.materialKey);
    return [...seen].map(([value, label]) => ({ value, label }));
  }, [parts]);

  const onec = card?.onec && card.onec.kind === 'linked' ? card.onec : null;
  const notInOnec = card?.onec?.kind === 'not_in_onec';
  const row = card ? toRow(card) : null;
  const primary = card ? primarySource(card) : null;
  // With a cutting left out the totals of the document count it twice: they are summed over the counted parts then.
  const documentTotals: Loose = isObject(document?.totals) ? document.totals : (card?.totals ?? {});
  const totals: Loose = hasChoice
    ? { ...(card?.activeTotals ?? {}), ...(whole ? partTotals(allParts.filter((part) => !part.materialKey || !inactiveKeys.has(part.materialKey))) : {}) }
    : documentTotals;
  const total = (key: string, precision = 0): string => num(asNumber(totals[key]), precision);
  const offcuts = ofActiveMaterials(asObjects(document?.offcuts), hidden);
  const services = ofActiveMaterials(asObjects(document?.services), hidden);
  const shownMaterials = (card?.materials ?? []).filter((material) => allCuttings || material.isActive !== false);

  const choose = async (folder: string, materialKey: string | null) => {
    if (!card) return;
    setChoosing(true);
    try {
      await bazisSawOrdersApi.chooseCutting(orderId, { folder, materialKey, version: card.version });
      void message.success(materialKey === null ? 'Действует самый поздний раскрой' : 'Действующий раскрой изменён');
    } catch (caught) {
      const failure = classifyFailure(caught);
      void message.error(failure.kind === 'error' ? failure.message : DISABLED_TEXT);
    } finally {
      setChoosing(false);
      setReloadTick((tick) => tick + 1);
    }
  };
  const orderDateText = card ? orderDateParts(card.orderDate, card.orderCreatedAt) : null;
  const orderDateNode = orderDateText ? (
    <>{orderDateText.date}{orderDateText.time ? <Typography.Text type="secondary" style={{ marginLeft: 6, opacity: 0.7, fontWeight: 400 }}>{orderDateText.time}</Typography.Text> : null}</>
  ) : DASH;
  const products = asObjects(header.products);
  const files = asObjects(document?.sourceFiles);
  const warnings = asObjects(document?.warnings);
  const modelFiles = plainText(header.modelFiles);

  const tabs = [
    {
      key: 'parts', label: `Детали (${parts.length})`,
      children: (
        <Space direction="vertical" size="small" style={{ width: '100%' }}>
          <Space wrap>
            <Select allowClear placeholder="Материал: все" style={{ width: 360, maxWidth: '100%' }} options={materialOptions}
              value={materialFilter} onChange={(value) => setMaterialFilter(value ?? null)} />
            <Input.Search allowClear placeholder="Наименование, номер, изделие…" style={{ width: 300, maxWidth: '100%' }}
              value={search} onChange={(event) => setSearch(event.target.value)} />
            <Typography.Text type="secondary">
              Позиций: {formatNumber(shownParts.length)} · Кол-во: {formatNumber(sumBy(shownParts, (part) => part.quantity))} ·
              {' '}м²: {formatNumber(sumBy(shownParts, (part) => (part.areaM2 ?? 0) * (part.quantity ?? 1)), 2)}
            </Typography.Text>
            {prints.available ? <Checkbox checked={showSawn} onChange={(event) => setShowSawn(event.target.checked)}>колонка «Распилено»</Checkbox> : null}
            {prints.available && showSawn && (sawnState === 'error' || sawnState === 'stale' || sawnState === 'partial') ? <Typography.Text type="warning">{SAWN_UNKNOWN_HINTS[sawnState]}</Typography.Text> : null}
          </Space>
          {partsError ? <Alert type="error" showIcon message={`Детали не загружены: ${partsError}`} /> : null}
          <Table<PartRow>
            size="small" bordered rowKey="key" columns={partColumns} dataSource={shownParts} scroll={{ x: widthOf(partColumns) + 48, y: '60vh' }}
            loading={loading && !whole}
            expandable={{ expandedRowRender: (part) => <PartExpanded row={part} />, rowExpandable: (part) => part.raw.length > 0 || part.placements.length > 0 }}
            pagination={{ defaultPageSize: 100, pageSizeOptions: [50, 100, 200, 500], showSizeChanger: true, showTotal: (value) => `Позиций: ${value}` }}
          />
        </Space>
      ),
    },
    ...(prints.available ? [{
      key: 'sawing', label: prints.data ? `Распил (${cardSawnText(cardSawn(prints.data, partLabels))})` : 'Распил',
      children: <SawOrderPrintsTab state={prints} partLabels={partLabels} />,
    }] : []),
    {
      key: 'info', label: 'Сведения',
      children: card ? (
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Descriptions size="small" bordered title="Заказ" column={{ xs: 1, md: 2, xl: 4 }}>
            <Descriptions.Item label="Папка">{card.folderName}</Descriptions.Item>
            <Descriptions.Item label="Номер в Базисе">{text(card.bazisOrderNumber)}</Descriptions.Item>
            <Descriptions.Item label="Дата">{orderDateNode}&nbsp;<Typography.Text type="secondary">({DATE_SOURCE_LABELS[card.orderDateSource]})</Typography.Text></Descriptions.Item>
            <Descriptions.Item label="Рабочие места" span={2}>
              {card.sources.length ? (
                <Space direction="vertical" size={0}>
                  {workplaceLines(card).map((line) => (
                    <span key={line.sourceId}>{line.text}{line.revoked ? <Tag style={{ marginLeft: 6 }}>отключено</Tag> : null}</span>
                  ))}
                </Space>
              ) : DASH}
            </Descriptions.Item>
            <Descriptions.Item label="Менеджер">{text(primary?.managerName)}</Descriptions.Item>
            <Descriptions.Item label="Модель">{modelFiles || DASH}</Descriptions.Item>
            <Descriptions.Item label="Версия загрузки">{whole?.revisionNo ?? DASH}{whole?.receivedAt ? ` от ${formatDateTime(whole.receivedAt)}` : ''}</Descriptions.Item>
            <Descriptions.Item label="Программа раскроя">{text(asText(header.optimizerVersion))}</Descriptions.Item>
          </Descriptions>
          <BazisSawOrderOnec card={card} onChanged={() => setReloadTick((tick) => tick + 1)} />
          {card.cutSet ? <CutSetBlock cutSet={card.cutSet} /> : null}
          <Descriptions size="small" bordered title="Итоги раскроя" column={{ xs: 2, md: 4, xl: 8 }}>
            <Descriptions.Item label="Материалов">{formatNumber(card.materialCount)}</Descriptions.Item>
            <Descriptions.Item label="Листов">{total('sheetCount')}</Descriptions.Item>
            <Descriptions.Item label="Позиций">{total('partCount')}</Descriptions.Item>
            <Descriptions.Item label="Кол-во">{total('pieceCount')}</Descriptions.Item>
            <Descriptions.Item label="Детали, м²">{total('partsAreaM2', 2)}</Descriptions.Item>
            <Descriptions.Item label="Кромка, м">{total('edgeLengthM', 1)}</Descriptions.Item>
            <Descriptions.Item label="Отверстий">{total('holes')}</Descriptions.Item>
            <Descriptions.Item label="Обрезков">{formatNumber(offcuts.length)}</Descriptions.Item>
          </Descriptions>
        </Space>
      ) : null,
    },
    {
      key: 'materials', label: `Материалы (${shownMaterials.length})`,
      children: (
        <Table<SawMaterial>
          size="small" pagination={false} rowKey={(material, index) => material.materialKey ?? `m${index}`} dataSource={shownMaterials} scroll={{ x: 900 }}
          columns={[
            { title: 'Материал', dataIndex: 'name', render: (value: string | null) => value ?? DASH },
            ...(hasChoice ? [{
              title: 'Раскрой', render: (_: unknown, material: SawMaterial) => {
                if (!material.activeBasis || !material.cuttingFolder) return '';
                const folder = material.cuttingFolder;
                const file = [material.cuttingSourceFile, material.cuttingModifiedAt ? formatDateTime(material.cuttingModifiedAt) : null].filter(Boolean).join(' · ');
                return (
                  <Space size={4} wrap>
                    {material.isActive === false ? <Tag>не действует</Tag>
                      : <Tag color="green">{material.activeBasis === 'manual' ? 'действует (выбран вручную)' : 'действует (самый поздний)'}</Tag>}
                    <Typography.Text type="secondary">{file}</Typography.Text>
                    {card?.canManage && material.isActive === false && material.materialKey ? (
                      <Button size="small" loading={choosing} onClick={() => { void choose(folder, material.materialKey); }}>Сделать действующим</Button>
                    ) : null}
                    {card?.canManage && material.isActive !== false && material.activeBasis === 'manual' ? (
                      <Button size="small" loading={choosing} onClick={() => { void choose(folder, null); }}>Вернуть автовыбор</Button>
                    ) : null}
                  </Space>
                );
              },
            }] : []),
            { title: 'Толщина', dataIndex: 'thickness', align: 'right', render: (value: number | null) => num(value) },
            { title: 'Лист', render: (_: unknown, material) => (material.sheetLength && material.sheetWidth ? `${num(material.sheetLength)} × ${num(material.sheetWidth)}` : DASH) },
            { title: 'Листов', dataIndex: 'sheetsUsed', align: 'right', render: (value: number | null) => num(value) },
            { title: 'Позиций', dataIndex: 'partCount', align: 'right', render: (value: number | null) => num(value) },
            { title: 'Кол-во', dataIndex: 'pieceCount', align: 'right', render: (value: number | null) => num(value) },
            { title: 'Площадь листов, м²', dataIndex: 'sheetsAreaM2', align: 'right', render: (value: number | null) => num(value, 2) },
            { title: 'Площадь деталей, м²', dataIndex: 'partsAreaM2', align: 'right', render: (value: number | null) => num(value, 2) },
            { title: 'Отход, %', dataIndex: 'wastePercent', align: 'right', render: (value: number | null) => num(value, 1) },
            { title: 'Длина реза, м', dataIndex: 'cutLengthM', align: 'right', render: (value: number | null) => num(value, 1) },
          ]}
        />
      ),
    },
    {
      key: 'sheets', label: `Листы (${sheets.length})`,
      children: (
        <Table<SheetRow>
          size="small" pagination={false} rowKey="key" dataSource={sheets} scroll={{ x: 900 }}
          columns={[
            { title: 'Материал', dataIndex: 'materialName' },
            { title: 'Карта', dataIndex: 'index', align: 'right', render: (value: number | null) => (value === null ? DASH : value + 1) },
            { title: 'Листов по карте', dataIndex: 'count', align: 'right', render: (value: number | null) => num(value) },
            { title: 'Размер', render: (_: unknown, sheet) => pair(sheet.length, sheet.width) },
            { title: 'Обрезь края', dataIndex: 'trim', align: 'right', render: size },
            { title: 'Длина реза, м', dataIndex: 'cutLengthM', align: 'right', render: (value: number | null) => num(value, 3) },
            { title: 'Бирки', dataIndex: 'labels' },
            { title: 'Свободные области', dataIndex: 'freeAreas' },
          ]}
        />
      ),
    },
    {
      key: 'offcuts', label: `Обрезки (${offcuts.length})`,
      children: <Table<Loose> size="small" pagination={false} rowKey={(_, index) => `o${index}`} dataSource={offcuts} scroll={{ x: 700 }}
        columns={simpleColumns([['Материал', 'materialKey'], ['Лист', 'sheetNumber', 'right'], ['Бирка', 'label', 'right'], ['Длина', 'length', 'right'], ['Ширина', 'width', 'right'], ['Толщина', 'thickness', 'right']])} />,
    },
    {
      key: 'services', label: `Услуги (${services.length})`,
      children: <Table<Loose> size="small" pagination={false} rowKey={(_, index) => `s${index}`} dataSource={services} scroll={{ x: 700 }}
        columns={simpleColumns([['Услуга', 'name'], ['Материал', 'materialKey'], ['Толщина', 'thickness', 'right'], ['Количество', 'quantity', 'right'], ['Ед.', 'unit'], ['Позиций', 'partCount', 'right']])} />,
    },
    {
      key: 'products', label: `Изделия (${products.length})`,
      children: <Table<Loose> size="small" pagination={false} rowKey={(_, index) => `p${index}`} dataSource={products} scroll={{ x: 700 }}
        columns={simpleColumns([['Изделие', 'name'], ['Модель', 'modelName'], ['Проект', 'project'], ['Позиций', 'partCount', 'right'], ['Кол-во', 'pieceCount', 'right']])} />,
    },
    {
      key: 'folders', label: 'Папки и файлы',
      children: (
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Table<SawSource>
            size="small" pagination={false} rowKey="sourceId" dataSource={card?.sources ?? []} scroll={{ x: 800 }}
            columns={[
              {
                title: 'Рабочее место', render: (_: unknown, source) => (
                  <span title={source.technicalName && source.technicalName !== source.machineName ? `Техническое имя: ${source.technicalName}` : undefined}>
                    {source.machineName}{source.managerName ? ` (${source.managerName})` : ''}
                  </span>
                ),
              },
              { title: 'Роль', render: (_: unknown, source) => ROLE_LABELS[source.role] ?? source.role },
              { title: 'Папка', render: (_: unknown, source) => [source.rootPath, source.folderName].filter(Boolean).join(' / ') },
              { title: 'Версия', dataIndex: 'latestRevisionNo', align: 'right', render: (value: number | null) => value ?? DASH },
              { title: <Tooltip title="Самое раннее время изменения файлов папки на этом компьютере (копирование его сохраняет)">Дата файлов</Tooltip>, dataIndex: 'filesModifiedAt', render: (value: string | null | undefined) => (value ? formatDateTime(value) : DASH) },
              { title: 'Поступила в ERP', dataIndex: 'firstSeenAt', render: (value: string | null) => (value ? formatDateTime(value) : DASH) },
              { title: 'Последняя загрузка', dataIndex: 'lastSeenAt', render: (value: string | null) => (value ? formatDateTime(value) : DASH) },
              {
                title: 'Состояние', render: (_: unknown, source) => (
                  <Space size={4} wrap>
                    <Tag color={source.folderState === 'removed' ? 'red' : 'green'}>{source.folderState === 'removed' ? 'папка удалена' : 'на месте'}</Tag>
                    {source.agentRevoked ? <Tag>рабочее место отключено</Tag> : null}
                    {source.role === 'workshop_copy' && source.pairingState === 'ambiguous' ? <Tag color="orange">требуется проверка</Tag> : null}
                    {!source.primary && source.copyState === 'differs' ? <Tag color="gold">состав отличается</Tag> : null}
                  </Space>
                ),
              },
            ]}
          />
          <Table<Loose> size="small" pagination={false} rowKey={(_, index) => `f${index}`} dataSource={files} scroll={{ x: 800 }}
            title={() => 'Файлы раскроя'}
            columns={simpleColumns([['Файл', 'relativePath'], ['Размер, байт', 'size', 'right'], ['SHA-256', 'sha256']])} />
        </Space>
      ),
    },
    {
      key: 'history', label: `История (${history.length})`,
      children: history.length ? (
        <Space direction="vertical" size={2}>
          {history.map((item) => <div key={item.key}><Typography.Text type="secondary">{item.at ? formatDateTime(item.at) : DASH}</Typography.Text> {item.text}</div>)}
        </Space>
      ) : <Typography.Text type="secondary">Записей нет</Typography.Text>,
    },
    ...(warnings.length ? [{
      key: 'warnings', label: `Замечания (${warnings.length})`,
      children: <Table<Loose> size="small" pagination={{ defaultPageSize: 50 }} rowKey={(_, index) => `w${index}`} dataSource={warnings}
        columns={[{ title: 'Код', render: (_: unknown, warning: Loose) => asText(warning.code) ?? DASH },
          { title: 'Подробности', render: (_: unknown, warning: Loose) => plainText(Object.fromEntries(Object.entries(warning).filter(([key]) => key !== 'code'))) }]} />,
    }] : []),
  ];

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%', padding: 16 }}>
      <Space wrap align="center">
        <Link to="/bazis-saw-orders"><Button icon={<ArrowLeftOutlined />}>К списку</Button></Link>
        <Typography.Title level={4} style={{ margin: 0 }}>{card?.folderName ?? 'Заказ Базис-распила'}</Typography.Title>
        {row?.workshopCopy ? <Tag color="blue">передан в новый цех</Tag> : null}
        {row?.folderRemoved ? <Tag color="red">папка удалена</Tag> : null}
        {row?.copyDiffers ? <Tag color="gold">состав отличается</Tag> : null}
        {row?.copyAmbiguous ? <Tag color="orange">требуется проверка</Tag> : null}
        <Button icon={<ReloadOutlined />} aria-label="Обновить" onClick={() => setReloadTick((tick) => tick + 1)} />
        {loading ? <Spin size="small" /> : null}
      </Space>
      {error ? <Alert type="error" showIcon message={error} /> : null}
      {unsettled ? <Alert type="info" showIcon message="Заказ обновляется: пришла новая версия папки. Нажмите «Обновить», если данные не совпадают." /> : null}
      {hasChoice ? (
        <Alert type="warning" showIcon
          message="В папке материала несколько раскроев"
          description="Действующим считается самый поздний по времени файла; остальные в итоги и список деталей не входят. Выбрать другой можно на вкладке «Материалы»."
          action={<Space>показывать все раскрои <Switch checked={allCuttings} onChange={setAllCuttings} /></Space>} />
      ) : null}
      {card ? (
        <>
          <div style={SUMMARY_STYLE} aria-label="Сводка заказа">
            <Fact main={row?.clients.length ? <ClientLinks clients={row.clients} /> : text(onec?.counterpartyName)} sub={onec ? `Заказ 1С № ${onec.number ?? DASH}` : onecStateText(card.onecState ?? (notInOnec ? 'not_in_onec' : 'not_found'))} />
            {row?.cutSet || row?.cutSetTwins ? <Fact main={<CutSetLink cutSet={row.cutSet} twins={row.cutSetTwins} />} sub="Базис-раскрой" /> : null}
            <Fact main={orderDateNode} sub={[workplaces(card), primary?.managerName].filter(Boolean).join(' · ') || DASH} />
            <Fact main={`${formatNumber(card.materialCount)} матер. · ${total('sheetCount')} лист.`}
              sub={`${total('partCount')} поз. · ${total('pieceCount')} шт. · ${total('partsAreaM2', 2)} м²`} />
            {card.canViewFinancials ? <Fact right main={row?.amount ?? DASH} sub={`Оплачено ${card.onecPayments?.paid ? formatNumber(Number(card.onecPayments.paid), 2) : DASH}`} /> : null}
          </div>
          <Card size="small"><Tabs defaultActiveKey="parts" items={tabs} /></Card>
        </>
      ) : null}
    </Space>
  );
}
