import React, { useLayoutEffect } from 'react';
import { Button, message } from 'antd';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { useKeepAlive } from '../../components/workspace/KeepAliveContext';
import { useDeviceTier } from '../../hooks/useDeviceTier';
import { useTabStore } from '../../stores/tabStore';
import { useOptionalUiVariant } from '../../ui-variant/UiVariantProvider';
import { can } from '../../utils/permissions';
import { getWorkspaceStateNamespace } from '../../workspace/workspaceStateNamespace';
import { supportsCadEntry, takeTransfer } from './orderEntry';

export function useCadDesktop() {
  const ui = useOptionalUiVariant();
  const tier = useDeviceTier();
  return supportsCadEntry(ui?.variant) && tier === 'desktop';
}

type Order = { id: number; name: string };
export function ReturnToOrder({ orders, leave }: { orders: Order[]; leave?: (go: () => void) => void }) {
  const navigate = useNavigate();
  function open(id: number) {
    const go = () => {
      if (!can('orders.view') || !orders.some((o) => o.id === id)) return;
      const key = `/orders/show/${id}`;
      const path = useTabStore.getState().tabs.find((t) => t.key === key)?.path;
      navigate(path || key);
    };
    if (leave) leave(go);
    else go();
  }
  if (!orders.length || !can('orders.view')) return null;
  if (orders.length === 1)
    return (
      <Button size="small" onClick={() => open(orders[0].id)}>
        К заказу №{orders[0].name || '—'}
      </Button>
    );
  return (
    <select aria-label="К заказу" value="" onChange={(e) => open(Number(e.target.value))}>
      <option disabled value="">
        К заказу…
      </option>
      {orders.map((o) => (
        <option key={o.id} value={o.id}>
          №{o.name || '—'}
        </option>
      ))}
    </select>
  );
}

type Intent = NonNullable<ReturnType<typeof takeTransfer>>;

// Cached workspaces also receive the active location. Only the visible route may consume this click.
type ArrivalProps = {
  wait?: boolean;
  receive?: (intent: Intent) => void;
  reason?: string;
};
export function OrderArrival(props: ArrivalProps) {
  return useCadDesktop() ? <ActiveArrival {...props} /> : null;
}

function ActiveArrival({ wait, receive, reason }: ArrivalProps) {
  const { isActive, tabKey } = useKeepAlive();
  const location = useLocation();
  const navigation = useNavigationType();
  useLayoutEffect(() => {
    const key = location.state?.cadTransfer;
    if (!key || wait || !isActive || (tabKey && tabKey !== location.pathname)) return;
    const match = /^\/cad\/orders\/(\d+)$/.exec(location.pathname);
    if (!match) return;
    const intent = takeTransfer(key, getWorkspaceStateNamespace(), Number(match[1]), navigation);
    if (!intent) return;
    if (receive) receive(intent);
    else message.warning(reason ?? 'Выбор не передан. Проверьте доступ к планированию и повторите выбор в заказе.');
  }, [location, navigation, tabKey, isActive, wait, receive, reason]);
  return null;
}
