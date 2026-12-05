import { useState } from 'react';
import { Alert, Button, Descriptions, Input, Popconfirm, Space, Tag, Typography, message } from 'antd';
import { Table } from '../../ui/tooltipDelay';
import { bazisSawOrdersApi, type SawOnecCandidate, type SawOrderCard } from '../../api/bazisSawOrdersApi';
import { formatDate, formatDateTime } from '../../utils/dateFormat';
import { formatNumber } from '../../utils/numberFormat';
import { DISABLED_TEXT, classifyFailure, onecStateText } from './bazisSawOrdersModel';
import { ClientLinks } from './BazisSawOrderRefs';

const DASH = '—';
const money = (value: string | number | null | undefined, currency?: string | null): string => {
  if (value === null || value === undefined || value === '') return DASH;
  const number = Number(value);
  return Number.isFinite(number) ? `${formatNumber(number, 2)}${currency ? ` ${currency}` : ''}` : String(value);
};

/** The 1C order of a saw order: what is linked, what 1C says about payment, and the manual decisions. */
export function BazisSawOrderOnec({ card, onChanged }: { card: SawOrderCard; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<SawOnecCandidate[] | null>(null);
  const onec = card.onec?.kind === 'linked' ? card.onec : null;
  const notInOnec = card.onec?.kind === 'not_in_onec';
  const state = card.onecState ?? (onec ? 'linked' : notInOnec ? 'not_in_onec' : 'not_found');
  const decidedByPerson = notInOnec || onec?.origin === 'manual';

  const run = async (action: () => Promise<{ changed: boolean }>, done: string) => {
    setBusy(true);
    try {
      const result = await action();
      void message.success(result.changed ? done : 'Изменений нет');
      setFound(null);
      setQuery('');
    } catch (caught) {
      const failure = classifyFailure(caught);
      void message.error(failure.kind === 'error' ? failure.message : DISABLED_TEXT);
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  const search = async () => {
    const text = query.trim();
    if (text.length < 2) { void message.info('Введите не меньше двух знаков номера'); return; }
    setBusy(true);
    try {
      setFound((await bazisSawOrdersApi.searchOnec(card.orderId, text)).items);
    } catch (caught) {
      const failure = classifyFailure(caught);
      void message.error(failure.kind === 'error' ? failure.message : DISABLED_TEXT);
    } finally {
      setBusy(false);
    }
  };

  const paid = card.onecPayments?.paid ?? null;
  const amount = onec?.amount ?? null;
  const rest = paid !== null && amount !== null && amount !== '' && Number.isFinite(Number(amount)) && Number.isFinite(Number(paid))
    ? Number(amount) - Number(paid) : null;
  const candidates = found ?? card.onecCandidates ?? [];

  return (
    <Space direction="vertical" size="small" style={{ width: '100%' }}>
      <Descriptions size="small" bordered column={{ xs: 1, md: 2, xl: 4 }}
        title={(
          <Space wrap>
            Заказ 1С
            {notInOnec ? <Tag>не заказ 1С</Tag>
              : onec ? <Tag color="green">{onec.origin === 'manual' ? 'привязан вручную' : 'привязан автоматически'}</Tag>
                : <Tag color={state === 'ambiguous' ? 'orange' : undefined}>{onecStateText(state)}</Tag>}
            {onec?.numberChanged ? <Tag color="orange">номер папки изменился — проверьте связь</Tag> : null}
          </Space>
        )}>
        <Descriptions.Item label="Номер заказа 1С">{onec?.number ?? DASH}</Descriptions.Item>
        <Descriptions.Item label="Дата заказа 1С">{onec?.date ? formatDate(onec.date) : DASH}</Descriptions.Item>
        <Descriptions.Item label="Контрагент 1С">{onec?.counterpartyName ?? DASH}</Descriptions.Item>
        <Descriptions.Item label="Клиент ERP">
          {onec?.clients?.length ? <ClientLinks clients={onec.clients} />
            : onec?.clients ? <Typography.Text type="secondary">контрагент не связан с клиентом ERP</Typography.Text> : DASH}
        </Descriptions.Item>
        <Descriptions.Item label="Состояние в 1С">
          {!onec ? DASH : onec.deletedInOnec ? <Tag color="red">удалён в 1С</Tag> : onec.posted === false ? <Tag>не проведён</Tag>
            : <Space size={4}>{onec.posted ? <Tag color="green">проведён</Tag> : null}{onec.stateName ?? ''}</Space>}
        </Descriptions.Item>
        <Descriptions.Item label="Отгрузка">{onec?.shipmentDate ? formatDate(onec.shipmentDate) : DASH}</Descriptions.Item>
        <Descriptions.Item label="Привязан">
          {card.onec?.linkedAt ? `${formatDateTime(card.onec.linkedAt)}${card.onec.linkedBy ? `, ${card.onec.linkedBy}` : ''}` : DASH}
        </Descriptions.Item>
        {card.canViewFinancials ? (
          <>
            <Descriptions.Item label="Сумма заказа">{money(amount, onec?.currency)}</Descriptions.Item>
            <Descriptions.Item label="Оплачено">{money(paid, onec?.currency)}</Descriptions.Item>
            <Descriptions.Item label="Остаток">{rest === null ? DASH : money(rest, onec?.currency)}</Descriptions.Item>
            <Descriptions.Item label="Статус оплаты">{onec?.paymentStatus ?? DASH}</Descriptions.Item>
          </>
        ) : null}
      </Descriptions>
      {!card.onec && card.matchingEnabled === false
        ? <Alert type="info" showIcon message="Автоматическое сопоставление с 1С выключено. Заказ 1С можно привязать вручную." /> : null}
      {!card.onec && card.matchingEnabled !== false ? (
        <Typography.Text type="secondary">
          {state === 'ambiguous'
            ? 'В 1С несколько заказов с этим номером — выберите нужный.'
            : 'Заказа с таким номером в 1С пока нет. Поиск повторяется после каждой выгрузки 1С и раз в час.'}
        </Typography.Text>
      ) : null}
      {card.canManage ? (
        <Space wrap>
          <Input.Search allowClear placeholder="Найти заказ 1С по номеру" style={{ width: 280 }} value={query} loading={busy}
            onChange={(event) => { setQuery(event.target.value); if (!event.target.value) setFound(null); }} onSearch={() => { void search(); }} />
          {!notInOnec ? (
            <Popconfirm title="У этой папки нет заказа в 1С? Автоматический поиск для неё прекратится." okText="Да" cancelText="Нет"
              onConfirm={() => { void run(() => bazisSawOrdersApi.notInOnec(card.orderId, card.version), 'Отмечено: не заказ 1С'); }}>
              <Button loading={busy}>Не заказ 1С</Button>
            </Popconfirm>
          ) : null}
          {decidedByPerson ? (
            <Button loading={busy} onClick={() => { void run(() => bazisSawOrdersApi.unlinkOnec(card.orderId, card.version), 'Заказ возвращён автоматическому поиску'); }}>
              Вернуть автоматический поиск
            </Button>
          ) : null}
        </Space>
      ) : null}
      {candidates.length ? (
        <Table<SawOnecCandidate>
          size="small" pagination={false} rowKey={(item) => `${item.sourceId}:${item.refKey}`} dataSource={candidates} scroll={{ x: 760 }}
          title={() => (found ? 'Найдено в 1С' : 'Заказы 1С с этим номером')}
          columns={[
            { title: 'Номер', dataIndex: 'number', render: (value: string | null) => value ?? DASH },
            { title: 'Дата', dataIndex: 'date', render: (value: string | null) => (value ? formatDate(value) : DASH) },
            { title: 'Клиент', dataIndex: 'counterpartyName', render: (value: string | null) => value ?? DASH },
            ...(card.canViewFinancials ? [{ title: 'Сумма', align: 'right' as const, render: (_: unknown, item: SawOnecCandidate) => money(item.amount, item.currency) }] : []),
            { title: '', render: (_: unknown, item: SawOnecCandidate) => (item.automatic ? null : <Tag>другая серия</Tag>) },
            ...(card.canManage ? [{
              title: '', render: (_: unknown, item: SawOnecCandidate) => (
                <Button size="small" loading={busy}
                  onClick={() => { void run(() => bazisSawOrdersApi.linkOnec(card.orderId, { sourceId: item.sourceId, refKey: item.refKey, version: card.version }), 'Заказ 1С привязан'); }}>
                  Привязать
                </Button>
              ),
            }] : []),
          ]}
        />
      ) : found ? <Typography.Text type="secondary">В 1С ничего не найдено</Typography.Text> : null}
    </Space>
  );
}
