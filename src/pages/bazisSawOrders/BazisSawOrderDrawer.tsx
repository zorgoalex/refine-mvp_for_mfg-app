import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Collapse, Descriptions, Drawer, Space, Spin, Tag, Typography } from 'antd';
import { Table } from '../../ui/tooltipDelay';
import { bazisSawOrdersApi, type SawMaterial, type SawOrderCard, type SawSource } from '../../api/bazisSawOrdersApi';
import { formatDate, formatDateTime } from '../../utils/dateFormat';
import { formatNumber } from '../../utils/numberFormat';
import {
  DATE_SOURCE_LABELS, DISABLED_TEXT, ROLE_LABELS, buildHistory, classifyFailure, requestGate, toRow,
} from './bazisSawOrdersModel';

const num = (value: number | null | undefined, precision = 0) => (value === null || value === undefined ? '—' : formatNumber(value, precision));

/** The card of one order: materials, the 1C link, where the folder lies and the history. */
export function BazisSawOrderDrawer({ orderId, onClose, onOpen }: { orderId: number | null; onClose: () => void; onOpen: (orderId: number) => void }) {
  const [card, setCard] = useState<SawOrderCard | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gate = useRef(requestGate()).current;

  useEffect(() => {
    if (orderId === null) { setCard(null); setError(null); return; }
    const token = gate.start();
    setLoading(true);
    setCard(null);
    bazisSawOrdersApi.row(orderId).then((answer) => {
      if (!gate.isLatest(token)) return;
      setCard(answer);
      setError(null);
    }).catch((caught) => {
      if (!gate.isLatest(token)) return;
      const failure = classifyFailure(caught);
      if (failure.kind === 'merged') { onOpen(failure.orderId); return; }
      setError(failure.kind === 'disabled' ? DISABLED_TEXT : failure.message);
    }).finally(() => { if (gate.isLatest(token)) setLoading(false); });
  }, [orderId, gate, onOpen]);

  const history = useMemo(() => (card ? buildHistory(card) : []), [card]);
  const onec = card?.onec ?? null;
  const row = card ? toRow(card) : null;

  return (
    <Drawer open={orderId !== null} onClose={onClose} width={900} title={card?.folderName ?? 'Заказ Базис-распила'} destroyOnClose>
      {loading ? <Spin /> : null}
      {error ? <Alert type="error" showIcon message={error} /> : null}
      {card && row ? (
        <Space direction="vertical" size="large" style={{ width: '100%' }}>
          <Descriptions size="small" column={2} bordered>
            <Descriptions.Item label="Дата">{formatDate(card.orderDate)} <Typography.Text type="secondary">({DATE_SOURCE_LABELS[card.orderDateSource]})</Typography.Text></Descriptions.Item>
            <Descriptions.Item label="Материалов">{formatNumber(card.materialCount)}</Descriptions.Item>
          </Descriptions>

          <div>
            <Typography.Title level={5}>Заказ 1С</Typography.Title>
            {!onec ? <Typography.Text type="secondary">ещё не найден в 1С</Typography.Text>
              : onec.kind === 'not_in_onec' ? <Typography.Text>не заказ 1С</Typography.Text>
                : (
                  <Descriptions size="small" column={2} bordered>
                    <Descriptions.Item label="Номер">{onec.number ?? '—'}</Descriptions.Item>
                    <Descriptions.Item label="Дата">{onec.date ? formatDate(onec.date) : '—'}</Descriptions.Item>
                    <Descriptions.Item label="Контрагент">{onec.counterpartyName ?? '—'}</Descriptions.Item>
                    <Descriptions.Item label="Состояние">
                      {onec.deletedInOnec ? <Tag color="red">удалён в 1С</Tag> : onec.posted === false ? <Tag>не проведён</Tag> : onec.posted ? <Tag color="green">проведён</Tag> : '—'}
                    </Descriptions.Item>
                    {row.amount ? <Descriptions.Item label="Сумма">{row.amount}</Descriptions.Item> : null}
                    <Descriptions.Item label="Привязка">{onec.origin === 'manual' ? 'вручную' : 'автоматически'}</Descriptions.Item>
                  </Descriptions>
                )}
          </div>

          <div>
            <Typography.Title level={5}>Материалы</Typography.Title>
            <Table<SawMaterial>
              size="small" pagination={false} rowKey={(material, index) => material.materialKey ?? `m${index}`} dataSource={card.materials} scroll={{ x: 900 }}
              columns={[
                { title: 'Материал', dataIndex: 'name', render: (value: string | null) => value ?? '—' },
                { title: 'Артикул', dataIndex: 'article', render: (value: string | null) => value ?? '—' },
                { title: 'Толщина', dataIndex: 'thickness', align: 'right', render: (value: number | null) => num(value, 1) },
                { title: 'Лист', render: (_: unknown, material) => (material.sheetLength && material.sheetWidth ? `${num(material.sheetLength)} × ${num(material.sheetWidth)}` : '—') },
                { title: 'Листов', dataIndex: 'sheetsUsed', align: 'right', render: (value: number | null) => num(value, 2) },
                { title: 'Площадь деталей, м²', dataIndex: 'partsAreaM2', align: 'right', render: (value: number | null) => num(value, 2) },
                { title: 'Отход, %', dataIndex: 'wastePercent', align: 'right', render: (value: number | null) => num(value, 1) },
                { title: 'Длина реза, м', dataIndex: 'cutLengthM', align: 'right', render: (value: number | null) => num(value, 1) },
                { title: 'Деталей', dataIndex: 'partCount', align: 'right', render: (value: number | null) => num(value) },
                { title: 'Штук', dataIndex: 'pieceCount', align: 'right', render: (value: number | null) => num(value) },
              ]}
            />
          </div>

          <div>
            <Typography.Title level={5}>Где лежит папка</Typography.Title>
            <Table<SawSource>
              size="small" pagination={false} rowKey="sourceId" dataSource={card.sources} scroll={{ x: 800 }}
              columns={[
                { title: 'Компьютер', render: (_: unknown, source) => `${source.machineName}${source.managerName ? ` (${source.managerName})` : ''}` },
                { title: 'Роль', render: (_: unknown, source) => ROLE_LABELS[source.role] ?? source.role },
                { title: 'Папка', render: (_: unknown, source) => <span title={source.rootPath ?? ''}>{[source.rootPath, source.folderName].filter(Boolean).join(' / ')}</span> },
                { title: 'Версия', dataIndex: 'latestRevisionNo', align: 'right', render: (value: number | null) => value ?? '—' },
                { title: 'Был на связи', dataIndex: 'lastSeenAt', render: (value: string | null) => (value ? formatDateTime(value) : '—') },
                {
                  title: 'Состояние', render: (_: unknown, source) => (
                    <Space size={4} wrap>
                      <Tag color={source.folderState === 'removed' ? 'red' : 'green'}>{source.folderState === 'removed' ? 'папка удалена' : 'на месте'}</Tag>
                      {source.role === 'workshop_copy' && source.pairingState === 'ambiguous' ? <Tag color="orange">требуется проверка</Tag> : null}
                      {source.role === 'workshop_copy' && source.copyState === 'differs' ? <Tag color="gold">копия отличается</Tag> : null}
                    </Space>
                  ),
                },
              ]}
            />
          </div>

          <Collapse ghost>
            <Collapse.Panel key="history" header={`История (${history.length})`}>
              {history.length ? (
                <Space direction="vertical" size={2}>
                  {history.map((item) => <div key={item.key}><Typography.Text type="secondary">{item.at ? formatDateTime(item.at) : '—'}</Typography.Text> {item.text}</div>)}
                </Space>
              ) : <Typography.Text type="secondary">Записей нет</Typography.Text>}
            </Collapse.Panel>
          </Collapse>
        </Space>
      ) : null}
    </Drawer>
  );
}
