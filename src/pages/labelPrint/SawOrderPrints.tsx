import { Alert, Empty, Space, Tag, Typography } from 'antd';
import dayjs from 'dayjs';
import type { SawOrderPrintMark } from '../../api/labelPrintApi';
import { Table, Tooltip } from '../../ui/tooltipDelay';
import { formatDate, formatDateTime } from '../../utils/dateFormat';
import {
  SAW_PRINT_KIND_HINTS, SAW_PRINT_KIND_LABELS, cardSawn, cardSawnText, dayPiecesText, printSheet, printSize, printsByDay, sawnState, sawnText,
  type PartLabels, type SawPrintRow,
} from './sawOrderPrintsModel';
import type { SawOrderPrintsState } from './useSawOrderPrints';

const time = (at: string): string => dayjs(at).format('HH:mm:ss');

/** The list counts labels of parts; where the numbers of the parts are not known, offcut labels may be counted in. */
const LIST_HINT_EXACT = 'Считаются напечатанные бирки деталей; бирки остатков листа не учитываются.';
const LIST_HINT_APPROXIMATE = 'Число приблизительное: у этого заказа ещё нет номеров бирок деталей, поэтому бирки остатков листа могли попасть в счёт. Точный счёт — в карточке заказа.';

/** «12 из 40» of a saw order: green when every piece is sawn, quiet when none is. */
export function SawnMark({ mark }: { mark: SawOrderPrintMark | undefined }) {
  if (!mark) return null;
  const state = sawnState(mark);
  const exact = mark.exact === true || mark.printedCount === 0;
  const label = `${exact ? '' : '≈ '}${sawnText(mark)}`;
  const node = state === 'all' ? <Tag color="green" style={{ marginInlineEnd: 0 }}>{label}</Tag>
    : state === 'part' ? <Tag color="blue" style={{ marginInlineEnd: 0 }}>{label}</Tag>
      : <Typography.Text type="secondary">{label}</Typography.Text>;
  return mark.lastPrintedAt ? <Tooltip title={<>Последняя бирка: {formatDateTime(mark.lastPrintedAt)}<br />{exact ? LIST_HINT_EXACT : LIST_HINT_APPROXIMATE}</>}><span>{node}</span></Tooltip> : node;
}

/**
 * The tab «Распил» of a saw order: label prints of the saw centre by day, a row with its time for every label.
 * `partLabels` — label numbers of the parts from the document of the same version of the order (null when there is
 * none): with them labels of offcuts are marked and not counted. Without them — and when the answer does not carry
 * every print, or the document has no numbers for a material — the total is said to be approximate.
 */
export function SawOrderPrintsTab({ state, partLabels }: { state: SawOrderPrintsState; partLabels: PartLabels | null }) {
  const data = state.data;
  if (state.error) return <Alert type="error" showIcon message={`Отметки распила не загружены: ${state.error}`} />;
  if (!data) return <Typography.Text type="secondary">{state.loading ? 'Загрузка…' : 'Нет данных'}</Typography.Text>;
  const days = printsByDay(data.prints, partLabels);
  const sawn = cardSawn(data, partLabels);
  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Typography.Text>
        {sawn.exact ? 'Распилено кусков: ' : 'Напечатано бирок: '}<strong>{cardSawnText(sawn)}</strong>{sawn.exact ? null : ' кусков'}
        {data.lastPrintedAt ? <Typography.Text type="secondary"> · последняя бирка {formatDateTime(data.lastPrintedAt)}</Typography.Text> : null}
        <Typography.Text type="secondary"> · кусок считается распиленным, когда на пильном центре напечатана его бирка</Typography.Text>
      </Typography.Text>
      {sawn.exact ? null : (
        <Alert type="warning" showIcon message="Число приблизительное"
          description={`${data.truncated ? 'У заказа больше бирок, чем помещается в список ниже. ' : ''}Бирки остатков листа идут в том же ряду номеров, что бирки деталей, и здесь их не удалось отделить${data.truncated ? '' : ' (нет номеров бирок деталей из документа заказа той же версии)'}: распиленных кусков может быть меньше.`} />
      )}
      {days.length === 0 ? <Empty description="Бирки этого заказа ещё не печатались" image={Empty.PRESENTED_IMAGE_SIMPLE} /> : null}
      {days.map((day) => (
        <Table<SawPrintRow>
          key={day.day} size="small" bordered pagination={false} rowKey="eventId" dataSource={day.rows} scroll={{ x: 980 }}
          title={() => (
            <Space size="large" wrap>
              <strong>{formatDate(day.day)}</strong>
              <span>{dayPiecesText(day, sawn, data.truncated)}</span>
              {day.repeats ? <span>повторных бирок: {day.repeats}</span> : null}
              {day.offcuts ? <span>бирок остатков: {day.offcuts}</span> : null}
              {day.uncounted ? <span>не засчитано: {day.uncounted}</span> : null}
              <Typography.Text type="secondary">с {time(day.firstAt)} по {time(day.lastAt)}</Typography.Text>
            </Space>
          )}
          columns={[
            { title: 'Время', width: 90, render: (_: unknown, row) => time(row.occurredAt) },
            { title: 'Бирка', dataIndex: 'labelNo', width: 70, align: 'right', render: (value: number | null) => value ?? '—' },
            { title: 'Деталь', width: 220, render: (_: unknown, row) => [row.partName, row.position].filter(Boolean).join(' · ') || '—' },
            { title: 'Размеры', width: 140, render: (_: unknown, row) => printSize(row) || '—' },
            { title: 'Материал', render: (_: unknown, row) => row.materialName ?? row.material ?? row.mapFolder ?? '—' },
            { title: 'Лист', width: 130, render: (_: unknown, row) => printSheet(row) },
            {
              title: 'Отметка', width: 210, render: (_: unknown, row) => (
                <Space size={4} wrap>
                  {row.kind !== 'counted' ? <Tooltip title={SAW_PRINT_KIND_HINTS[row.kind]}><Tag color="orange">{SAW_PRINT_KIND_LABELS[row.kind]}</Tag></Tooltip> : null}
                  {row.offcut ? <Tooltip title="Бирка остатка листа, а не детали: в распиленные куски не входит"><Tag>остаток</Tag></Tooltip> : null}
                  {row.repeat ? <Tag>повтор</Tag> : null}
                </Space>
              ),
            },
            { title: 'Станок', dataIndex: 'stationCode', width: 110 },
          ]}
        />
      ))}
    </Space>
  );
}
