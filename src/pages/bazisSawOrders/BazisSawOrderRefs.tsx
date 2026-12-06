import { Link } from 'react-router-dom';
import { Descriptions, Tag, Typography } from 'antd';
import { Tooltip } from '../../ui/tooltipDelay';
import type { SawCutSet } from '../../api/bazisSawOrdersApi';
import type { SawClientRef } from './bazisSawOrdersModel';

const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

/** The «Базис-раскрой» set of a folder as a link to the set; a click does not open the row under it. */
export function CutSetLink({ cutSet, twins }: { cutSet: { cutSetId: number; name: string } | null; twins?: number | null }) {
  if (twins) {
    return <Tooltip title={`Наборов «Базис-раскрой» с таким именем: ${twins}. Переименуйте лишние, чтобы связь стала однозначной.`}><Tag color="orange">несколько наборов</Tag></Tooltip>;
  }
  if (!cutSet) return null;
  return <Link to={`/bazis-cut/${cutSet.cutSetId}`} onClick={stop}>{cutSet.name}</Link>;
}

/** ERP clients as links to their cards; beyond `limit` only the count is shown. */
export function ClientLinks({ clients, limit = 3 }: { clients: SawClientRef[]; limit?: number }) {
  if (!clients.length) return null;
  const rest = clients.slice(limit);
  return (
    <span>
      {clients.slice(0, limit).map((client, index) => (
        <span key={client.clientId}>
          {index ? ', ' : ''}
          <Link to={`/clients/show/${client.clientId}`} onClick={stop}>{client.name}</Link>
        </span>
      ))}
      {rest.length ? (
        <Tooltip title={rest.map((client) => client.name).join(', ')}>
          <Typography.Text type="secondary"> и ещё {rest.length}</Typography.Text>
        </Tooltip>
      ) : null}
    </span>
  );
}

/** The «Базис-раскрой» set of the folder with the ERP orders its details came from. */
export function CutSetBlock({ cutSet }: { cutSet: SawCutSet }) {
  if ('count' in cutSet) {
    return (
      <Descriptions size="small" bordered column={1} title="Базис-раскрой">
        <Descriptions.Item label="Набор"><CutSetLink cutSet={null} twins={cutSet.count} /></Descriptions.Item>
      </Descriptions>
    );
  }
  return (
    <Descriptions size="small" bordered column={1} title="Базис-раскрой">
      <Descriptions.Item label="Набор"><CutSetLink cutSet={cutSet} /></Descriptions.Item>
      {cutSet.orders ? (
        <Descriptions.Item label="Заказы ERP">
          {cutSet.orders.length ? cutSet.orders.map((order) => (
            <div key={order.orderId}>
              <Link to={`/orders/show/${order.orderId}`}>{order.name?.trim() || `Заказ ${order.orderId}`}</Link>
              {typeof order.clientId === 'number'
                ? <> · <Link to={`/clients/show/${order.clientId}`}>{order.clientName ?? `Клиент ${order.clientId}`}</Link></> : null}
            </div>
          )) : '—'}
        </Descriptions.Item>
      ) : null}
    </Descriptions>
  );
}
