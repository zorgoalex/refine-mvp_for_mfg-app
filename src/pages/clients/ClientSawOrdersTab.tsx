import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Alert, Typography } from 'antd';
import { bazisSawOrdersApi, type SawOrdersPage } from '../../api/bazisSawOrdersApi';
import { Table } from '../../ui/tooltipDelay';
import { formatNumber } from '../../utils/numberFormat';
import { can } from '../../utils/permissions';
import { CutSetLink } from '../bazisSawOrders/BazisSawOrderRefs';
import { orderDateParts, requestGate, toRow, type SawRow } from '../bazisSawOrders/bazisSawOrdersModel';
import { CLIENT_SAW_EMPTY_TEXT, CLIENT_SAW_NOTE, CLIENT_SAW_PAGE_SIZE, clientSawFailure, clientSawFiltered, clientSawQuery } from './clientSawOrdersModel';

type Load =
  | { status: 'loading' }
  | { status: 'hidden' }
  | { status: 'error'; text: string }
  | { status: 'ready'; response: SawOrdersPage };

export interface ClientSawOrders {
  load: Load;
  /** A page is being read (the previous one stays on screen meanwhile). */
  busy: boolean;
  page: number;
  setPage: (page: number) => void;
}

/**
 * Заказы Базис-распила клиента для его карточки. Загрузка — в карточке, а не во вкладке: выключенный раздел прячет
 * вкладку целиком. `enabled = false` (нет прав) — запроса нет, вкладки нет. Смена `refreshKey` читает заново.
 */
export function useClientSawOrders(clientId: number | null, enabled: boolean, refreshKey = 0): ClientSawOrders {
  const [page, setPage] = useState(1);
  const [load, setLoad] = useState<Load>({ status: enabled ? 'loading' : 'hidden' });
  const [busy, setBusy] = useState(false);
  const gate = useRef(requestGate()).current;

  useEffect(() => { setPage(1); }, [clientId]);
  useEffect(() => {
    const token = gate.start();
    if (!enabled || clientId === null) { setLoad({ status: 'hidden' }); setBusy(false); return; }
    setBusy(true);
    bazisSawOrdersApi.list(clientSawQuery(clientId, page))
      .then((response) => {
        if (!gate.isLatest(token)) return;
        // A backend that did not apply the client filter: the tab is not shown at all.
        setLoad(clientSawFiltered(response, clientId) ? { status: 'ready', response } : { status: 'hidden' });
      })
      .catch((caught: unknown) => {
        if (!gate.isLatest(token)) return;
        const failure = clientSawFailure(caught);
        setLoad('text' in failure ? { status: 'error', text: failure.text } : { status: 'hidden' });
      })
      .finally(() => { if (gate.isLatest(token)) setBusy(false); });
  }, [clientId, enabled, page, refreshKey, gate]);

  return { load, busy, page, setPage };
}

/** Подпись вкладки: с числом заказов, когда оно известно. */
export function clientSawTabLabel({ load }: ClientSawOrders): string {
  return load.status === 'ready' ? `Заказы Базис-распила (${load.response.total})` : 'Заказы Базис-распила';
}

/**
 * Вкладка «Заказы Базис-распила» карточки клиента: заказы из папок «Базис-Раскрой» с компьютеров менеджеров, у
 * которых заказ 1С — заказ контрагента этого клиента (тот же клиент, что в колонке «Клиент» раздела). Строка
 * открывает заказ распила. Что видно (суммы, «Базис-раскрой»), решает backend по правам читателя.
 */
export function ClientSawOrdersTab({ orders }: { orders: ClientSawOrders }) {
  const navigate = useNavigate();
  const { load, busy, page, setPage } = orders;
  if (load.status === 'hidden') return null;
  if (load.status === 'error') return <Alert type="info" showIcon message={load.text} />;

  const response = load.status === 'ready' ? load.response : null;
  const financial = Boolean(response?.canViewFinancials) && can('bazis_saw_orders.view_financials');
  const columns = [
    { title: 'Заказ', dataIndex: 'folderName', render: (value: string) => <Typography.Text strong>{value}</Typography.Text> },
    {
      title: 'Дата', dataIndex: 'orderDate', width: 100, render: (value: string, row: SawRow) => {
        const { date, time } = orderDateParts(value, row.orderCreatedAt);
        return <>{date}{time ? <Typography.Text type="secondary" style={{ display: 'block', fontSize: 12, lineHeight: 1.2 }}>{time}</Typography.Text> : null}</>;
      },
    },
    { title: 'Материалы', dataIndex: 'materialCount', align: 'right' as const, width: 100, render: (value: number) => formatNumber(value) },
    { title: 'Листов', dataIndex: 'sheets', align: 'right' as const, width: 90, render: (value: number | null) => (value === null ? '—' : formatNumber(value, 0)) },
    {
      title: 'Рабочее место', render: (_: unknown, row: SawRow) => (
        <span>{row.machine}{row.manager ? <Typography.Text type="secondary"> · {row.manager}</Typography.Text> : null}</span>
      ),
    },
    { title: 'Заказ 1С', render: (_: unknown, row: SawRow) => row.onecText },
    { title: 'Базис-раскрой', width: 130, render: (_: unknown, row: SawRow) => <CutSetLink cutSet={row.cutSet} twins={row.cutSetTwins} /> },
    ...(financial ? [{ title: 'Сумма', align: 'right' as const, render: (_: unknown, row: SawRow) => row.amount ?? '—' }] : []),
  ];

  return (
    <>
      <Typography.Title level={5}>Заказы Базис-распила</Typography.Title>
      <Typography.Paragraph type="secondary">{CLIENT_SAW_NOTE}</Typography.Paragraph>
      <Table<SawRow>
        rowKey="orderId"
        size="small"
        loading={load.status === 'loading' || busy}
        dataSource={(response?.items ?? []).map(toRow)}
        columns={columns}
        scroll={{ x: 900 }}
        onRow={(row) => ({ onClick: () => navigate(`/bazis-saw-orders/show/${row.orderId}`), style: { cursor: 'pointer' } })}
        locale={{ emptyText: CLIENT_SAW_EMPTY_TEXT }}
        pagination={response && response.total > CLIENT_SAW_PAGE_SIZE
          ? { current: page, pageSize: CLIENT_SAW_PAGE_SIZE, total: response.total, showSizeChanger: false, onChange: setPage }
          : false}
      />
    </>
  );
}
