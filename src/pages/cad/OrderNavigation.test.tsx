import React from 'react';
import { act, create } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { OrderArrival, ReturnToOrder } from './OrderNavigation';
import { createTransfer } from './orderEntry';

const ctx = vi.hoisted(() => ({
  active: false,
  key: '',
  navigate: vi.fn(),
  warning: vi.fn(),
  tabs: [{ key: '/orders/show/3', path: '/orders/show/3?highlightDetail=8' }],
}));
vi.mock('antd', () => ({ Button: 'button', message: { warning: ctx.warning } }));
vi.mock('../../utils/permissions', () => ({ can: () => true }));
vi.mock('../../hooks/useDeviceTier', () => ({ useDeviceTier: () => 'desktop' }));
vi.mock('../../ui-variant/UiVariantProvider', () => ({ useOptionalUiVariant: () => ({ variant: 'evolution' }) }));
vi.mock('../../components/workspace/KeepAliveContext', () => ({
  useKeepAlive: () => ({ isActive: ctx.active, tabKey: '/cad/orders/3' }),
}));
vi.mock('../../workspace/workspaceStateNamespace', () => ({ getWorkspaceStateNamespace: () => 'scope' }));
vi.mock('../../stores/tabStore', () => ({ useTabStore: { getState: () => ctx } }));
vi.mock('react-router-dom', () => ({
  useNavigate: () => ctx.navigate,
  useNavigationType: () => 'PUSH',
  useLocation: () => ({ pathname: '/cad/orders/3', state: { cadTransfer: ctx.key } }),
}));

it('delivers once after activation and source validation, and discards a rejected arrival before retry', () => {
  const send = () =>
    createTransfer({
      mode: 'jobs',
      owner: 'scope',
      orderId: 3,
      rows: [{ id: 8, pos: 1, n: 2, w: 300, h: 400, stock: 1 }],
    });
  const receive = vi.fn();
  ctx.key = send();
  const root = create(<OrderArrival receive={receive} />);
  ctx.active = true;
  act(() => root.update(<OrderArrival wait receive={receive} />));
  expect(receive).not.toHaveBeenCalled();
  act(() => root.update(<OrderArrival receive={receive} />));
  act(() => root.update(<OrderArrival receive={receive} />));
  expect(receive).toHaveBeenCalledTimes(1);
  ctx.key = send();
  act(() => root.update(<OrderArrival reason="Планирование недоступно" />));
  expect(ctx.warning).toHaveBeenCalledOnce();
  act(() => root.update(<OrderArrival receive={receive} />));
  expect(receive).toHaveBeenCalledTimes(1);
  act(() => root.unmount());
});

it('uses the existing tab path or opens a closed participant by its canonical path', () => {
  const orders = [
    { id: 3, name: '3339' },
    { id: 4, name: '3349' },
  ];
  const root = create(<ReturnToOrder orders={orders} />);
  const select = root.root.findByType('select');
  for (const value of ['3', '4', '7']) select.props.onChange({ target: { value } });
  expect(ctx.navigate.mock.calls).toEqual([['/orders/show/3?highlightDetail=8'], ['/orders/show/4']]);
  root.unmount();
});
