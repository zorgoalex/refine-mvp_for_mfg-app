import React, { memo } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { StaticRouter } from 'react-router-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CutOrderPlacement } from '../../api/types/cutApi.types';
import { OrderCutBreakdown, OrderCutCell, OrderCutColumn, OrderCutColumnHeader } from './OrderCutColumn';
import { orderCutBalances } from './useOrderCutColumn';
import { buildOrderDetailLiveStateMaps } from './useOrderDetailLiveState';

// Icon effects inject styles into document, which is absent in this renderer.
vi.mock('@ant-design/icons', () => ({ PlusOutlined: () => null, MinusOutlined: () => null }));

const job = (id: number, quantity: number, detail = 1): CutOrderPlacement => ({
  orderDetailId: detail, cutJobId: id, quantity, resultNo: 1, name: `Тест ${id}`, cutNumber: '02', inBasket: true,
});
const ref = (id: number, resultNo = 1) => ({
  ...job(id, 1), resultNo, cutNumber: '02', paramProfileId: null, profileIsActive: null, profileName: null,
});

function content(node: ReactTestInstance): string {
  return node.children.map((child) => typeof child === 'string' ? child : content(child)).join('');
}

describe('order cut quantities', () => {
  it('allocates only the excess in each later job, independently for each detail', () => {
    const details = [1, 2, 3, 4].map((detail_id) => ({ detail_id, quantity: 4 }));
    const rows = orderCutBalances(details, [
      job(11, 2), job(8, 2), job(9, 1), job(10, 3),
      job(11, 3, 2), job(8, 3, 2), job(11, 3, 3), job(11, 5, 5),
    ]);
    expect(rows.size).toBe(4);
    expect(rows.get(1)?.jobs.map((j) => [j.quantity, j.excess])).toEqual([[2, 0], [2, 0], [1, 1], [3, 3]]);
    expect(rows.get(2)?.jobs.map((j) => j.excess)).toEqual([0, 2]);
    expect(rows.get(3)).toMatchObject({ assigned: 3, target: 4 });
    expect(rows.get(4)).toMatchObject({ assigned: 0, target: 4, jobs: [] });
  });

  it('does not expose ids for missing numbers or claim an unplaced balance on failure', async () => {
    const placements = [null, '', '  '].map((cutNumber, i) => ({ ...job(8100 + i, 1), name: '', cutNumber }));
    const rows = orderCutBalances([{ detail_id: 1, quantity: 4 }], placements);
    const render = (available: boolean, fail: boolean) => (
      <StaticRouter location="/">
        <OrderCutColumn.Provider value={{
          hdfJobs: undefined, awaitingDistribution: false,
          available, expanded: true, toggle: vi.fn(), latest: new Map(), rows: fail ? undefined : rows,
          isError: fail, visiblePlacements: undefined,
        }}>
          <OrderCutColumnHeader />
          <OrderCutCell detailId={1} />
        </OrderCutColumn.Provider>
      </StaticRouter>
    );
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(render(true, false)); });
    const text = content(renderer.root);
    expect(text).toContain('—');
    expect(text).not.toMatch(/810[012]/);
    expect(renderer.root.findByType('table').props.title).toBe('3 из 4 · Без раскроя 1 шт.');
    expect(renderer.root.findAllByType('th').map(content)).toEqual(['—', '—', '—']);
    expect(renderer.root.findAllByType('td').map(content)).toEqual(['1', '1', '1']);
    await act(async () => { renderer.update(render(true, true)); });
    expect(content(renderer.root)).toContain('Нет данных');
    expect(renderer.root.findAllByType('table')).toHaveLength(0);
    expect(content(renderer.root)).not.toContain('Без раскроя');
    await act(async () => { renderer.update(render(false, true)); });
    expect(renderer.root.findAllByType('button')).toHaveLength(0);
    await act(async () => { renderer.unmount(); });
  });

  it.each([null, '8100'])('shows only the business number (%s) in realtime compact and expanded links', async (cutNumber) => {
    const name = 'Тест повтор_001.nc';
    const cutJob = { ...ref(8100), name, cutNumber: cutNumber ?? '—' };
    const latest = buildOrderDetailLiveStateMaps({
      orderId: 7, orderVersion: 1, streamEnabled: true, streamCursor: 'cursor', cutRefsAccess: 'allowed',
      details: [{ detailId: 1, productionStatusId: null, cutJob, bathCutJob: null }],
    }).cutJobByDetailId;
    const rows = orderCutBalances([{ detail_id: 1, quantity: 1 }], [{ ...job(8100, 2), name, cutNumber }]);
    const render = (expanded: boolean) => (
      <StaticRouter location="/">
        <OrderCutColumn.Provider value={{
          hdfJobs: undefined, awaitingDistribution: false,
          available: true, expanded, toggle: vi.fn(), latest, rows, isError: false, visiblePlacements: undefined,
        }}>
          <OrderCutCell detailId={1} />
        </OrderCutColumn.Provider>
      </StaticRouter>
    );
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(render(false)); });
    const link = () => renderer.root.findByType('a');
    expect(content(link())).toBe(cutNumber ?? '—');
    expect(link().props['aria-label']).toBe(`${cutNumber ?? '—'}, сверх 1 шт.`);
    expect(JSON.stringify(renderer.toJSON())).not.toContain(name);
    await act(async () => { renderer.update(render(true)); });
    expect(content(link())).toBe(cutNumber ?? '—');
    expect(link().props.title).toContain('Сверх 1 шт.');
    expect(content(renderer.root.findByType('td'))).toBe('2');
    expect(JSON.stringify(renderer.toJSON())).not.toContain(name);
    expect(link().props.href).toBe('/cut?job=8100&result=1');
    await act(async () => { renderer.unmount(); });
  });

  it('keeps one column per job in creation order, including repeated numbers and partial excess', async () => {
    const row = orderCutBalances([{ detail_id: 1, quantity: 4 }], [
      { ...job(20, 2), cutNumber: ' 013 ', inBasket: false },
      { ...job(12, 1), cutNumber: 'Р-02' },
      { ...job(15, 3), cutNumber: '013', resultNo: 4 },
    ]).get(1)!;
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<StaticRouter location="/"><OrderCutBreakdown row={row} /></StaticRouter>);
    });
    const table = renderer.root.findByType('table');
    const rows = table.findAllByType('tr');
    expect(rows).toHaveLength(2);
    const headers = rows[0].findAllByType('th');
    expect(headers.map(content)).toEqual(['013', 'Р-02', '013']);
    expect(headers.every((cell) => cell.props.scope === 'col')).toBe(true);
    expect(rows[1].findAllByType('td').map(content)).toEqual(['2', '1', '3']);
    const links = table.findAllByType('a');
    expect(links.map((link) => link.props.href)).toEqual([
      '/cut?job=20&result=1', '/cut?job=12&result=1', '/cut?job=15&result=4',
    ]);
    expect(links[0].props.title).toContain('Убрано из корзины');
    expect(links[2].props.title).toContain('Сверх 2 шт.');
    expect(links.map((link) => link.findAllByProps({ className: 'order-cut-excess' }).length)).toEqual([0, 0, 1]);
    expect(JSON.stringify(renderer.toJSON())).not.toContain('Тест');
    await act(async () => { renderer.unmount(); });
  });

  it('updates a memoized cell when quantity or the latest result changes, even with the same map size', async () => {
    const Cell = memo(() => <OrderCutCell detailId={1} />);
    const render = (quantity: number, id: number, resultNo = 1) => (
      <StaticRouter location="/">
        <OrderCutColumn.Provider value={{
          hdfJobs: undefined, awaitingDistribution: false,
          available: true, toggle: vi.fn(), expanded: false, latest: new Map([[1, ref(id, resultNo)]]),
          rows: orderCutBalances([{ detail_id: 1, quantity }], [job(1, 3), job(2, 2)]),
          isError: false, visiblePlacements: undefined,
        }}>
          <Cell />
        </OrderCutColumn.Provider>
      </StaticRouter>
    );
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(render(5, 2)); });
    const isRed = () => renderer.root.findAllByProps({ className: 'order-cut-excess' }).length > 0;
    expect(isRed()).toBe(false);
    await act(async () => { renderer.update(render(4, 2)); });
    expect(isRed()).toBe(true);
    await act(async () => { renderer.update(render(4, 2, 3)); });
    expect(isRed()).toBe(false);
    await act(async () => { renderer.update(render(4, 1)); });
    expect(renderer.root.findByType('a').props.href).toBe('/cut?job=1&result=1');
    expect(isRed()).toBe(false);
    await act(async () => { renderer.unmount(); });
  });
});
