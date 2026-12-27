import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cutApi } from '../../api/cutApi';
import { buildCutJobReadyPayload, type CutJobReadyEventPayload } from '../cut/cutJobEvents';
import { useOrderCutColumn } from './useOrderCutColumn';

const state = vi.hoisted(() => ({
  actor: 'one', visible: true, onReady: null as null | ((event: CutJobReadyEventPayload) => void),
}));
vi.mock('../cut/cutJobEvents', async (importOriginal) => ({
  ...await importOriginal<typeof import('../cut/cutJobEvents')>(),
  subscribeCutJobReady(listener: (event: CutJobReadyEventPayload) => void) {
    state.onReady = listener;
    return () => { state.onReady = null; };
  },
}));
vi.mock('../../api/cutApi', () => ({ cutApi: { listOrderDistribution: vi.fn() } }));
vi.mock('../../query/authCacheNamespace', () => ({ useAuthCacheNamespace: () => state.actor }));
vi.mock('../../query/orderLifecycleQueries', () => ({ useOrderLifecycleReadActive: () => true }));
vi.mock('../../performance/appActivityCoordinator', () => ({
  useAppActivitySnapshot: () => ({ documentVisible: state.visible }),
}));
vi.mock('./useOrderCutExpanded', () => ({ useOrderCutExpanded: () => ({ expanded: true, toggle: vi.fn() }) }));

const details = [{ detail_id: 1, quantity: 4 }];
const distribution = vi.mocked(cutApi.listOrderDistribution);
const placement = {
  orderDetailId: 1, cutJobId: 8, resultNo: 1, name: 'Тест', cutNumber: '02', quantity: 3, inBasket: true,
};

function Probe({ enabled, active, orderId }: { enabled: boolean; active: boolean; orderId: number | null }) {
  const view = useOrderCutColumn({ enabled, active, orderId, details });
  return <span>{view.visiblePlacements?.[0]?.quantity ?? '—'}</span>;
}

describe('order distribution read scope', () => {
  const client = new QueryClient({ defaultOptions: { queries: { keepPreviousData: true } } });
  let renderer: ReactTestRenderer | undefined;
  const render = async (enabled: boolean, orderId: number | null, active = true) => {
    const tree = <QueryClientProvider client={client}><Probe enabled={enabled} active={active} orderId={orderId} /></QueryClientProvider>;
    await act(async () => {
      if (renderer) renderer.update(tree);
      else renderer = create(tree);
    });
  };
  const value = () => renderer?.root.findByType('span').children[0];
  afterEach(async () => {
    await act(async () => renderer?.unmount());
    renderer = undefined;
    client.clear();
    distribution.mockReset();
    state.visible = true;
    state.actor = 'one';
  });

  it('does not read or poll for hidden columns, hidden documents or unsaved orders', async () => {
    distribution.mockResolvedValue({ placements: [placement] });
    await render(false, 7);
    await render(true, null);
    state.visible = false;
    await render(true, 7);
    expect(distribution).not.toHaveBeenCalled();
    state.visible = true;
    await render(true, 7);
    await vi.waitFor(() => expect(value()).toBe('3'));
    await render(false, 7);
    expect(value()).toBe('—');
    expect(client.getQueryCache().findAll({ type: 'active' })).toHaveLength(0);
    expect(distribution).toHaveBeenCalledOnce();
  });

  it('keeps earlier placements for the issues panel while pausing background reads', async () => {
    distribution.mockResolvedValue({ placements: [placement] });
    await render(true, 7);
    await vi.waitFor(() => expect(value()).toBe('3'));
    await render(true, 7, false);
    expect(value()).toBe('3');
    expect(state.onReady).toBeNull();
    expect(client.getQueryCache().findAll({ type: 'active' })).toHaveLength(0);
    expect(distribution).toHaveBeenCalledOnce();
  });

  it('restarts an initial read after a new result and ignores the earlier response', async () => {
    let finish!: (data: { placements: typeof placement[] }) => void;
    distribution.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce({ placements: [{ ...placement, quantity: 5 }] });
    await render(true, 7);
    const first = distribution.mock.calls[0][1]?.signal;
    const event = { cutJobId: 8, name: 'Тест', orderIds: [9], detailIds: [] };
    await act(async () => state.onReady?.(event));
    expect(first?.aborted).toBe(false);
    await act(async () => state.onReady?.({ ...event, orderIds: [7] }));
    expect(first?.aborted).toBe(true);
    await vi.waitFor(() => expect(value()).toBe('5'));
    await act(async () => finish({ placements: [placement] }));
    expect(value()).toBe('5');
    expect(distribution).toHaveBeenCalledTimes(2);
  });

  it('drops removed placements when only the other order remains in the ready event', async () => {
    distribution.mockResolvedValueOnce({ placements: [{ ...placement, inBasket: false }] })
      .mockResolvedValueOnce({ placements: [] });
    await render(true, 7);
    await vi.waitFor(() => expect(value()).toBe('3'));
    await act(async () => state.onReady?.({ cutJobId: placement.cutJobId, name: 'Тест', orderIds: [9], detailIds: [2] }));
    await vi.waitFor(() => expect(value()).toBe('—'));
    expect(distribution).toHaveBeenCalledTimes(2);
  });

  it('restores quantities from a reselected historical result even after the order left the basket', async () => {
    distribution.mockResolvedValueOnce({ placements: [] }).mockResolvedValue({ placements: [{ ...placement, inBasket: false }] });
    await render(true, 7);
    await vi.waitFor(() => expect(client.isFetching()).toBe(0));
    const shared = { cutJobId: placement.cutJobId, name: 'Тест', items: [] };
    const basket = { orderIds: [9], detailIds: [2] };
    await act(async () => state.onReady?.(buildCutJobReadyPayload(shared, basket)));
    expect(distribution).toHaveBeenCalledOnce();
    expect(value()).toBe('—');
    await act(async () => state.onReady?.(buildCutJobReadyPayload(shared, { ...basket, currentResultChanged: true })));
    await vi.waitFor(() => expect(value()).toBe('3'));
    expect(distribution).toHaveBeenCalledTimes(2);
  });

  it('re-checks a shared job dropped from another order during the first GET before publishing any count', async () => {
    let finish!: (data: { placements: typeof placement[] }) => void;
    let fresh!: (data: { placements: typeof placement[] }) => void;
    distribution.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { fresh = resolve; }));
    await render(true, 7);
    await act(async () => state.onReady?.({ cutJobId: placement.cutJobId, name: 'Тест', orderIds: [9], detailIds: [2] }));
    await act(async () => finish({ placements: [{ ...placement, inBasket: false }] }));
    expect(distribution).toHaveBeenCalledTimes(2);
    expect(value()).toBe('—');
    await act(async () => fresh({ placements: [] }));
    await vi.waitFor(() => expect(client.isFetching()).toBe(0));
    expect(value()).toBe('—');
  });

  it('cancels the in-flight GET as soon as the last copy of the column is hidden', async () => {
    distribution.mockReturnValue(new Promise(() => {}));
    await render(true, 7);
    const first = distribution.mock.calls[0][1]?.signal;
    expect(first?.aborted).toBe(false);
    await render(false, 7);
    expect(first?.aborted).toBe(true);
    expect(state.onReady).toBeNull();
  });

  it('never shows the previous order or actor while the new query is pending', async () => {
    let signal: AbortSignal | undefined;
    distribution.mockResolvedValueOnce({ placements: [placement] }).mockImplementation((_id, opts) => {
      signal = opts?.signal;
      return new Promise(() => {});
    });
    await render(true, 7);
    await vi.waitFor(() => expect(value()).toBe('3'));
    await render(true, 8);
    const pending = signal;
    expect(value()).toBe('—');
    state.actor = 'two';
    await render(true, 7);
    expect(pending?.aborted).toBe(true);
    expect(value()).toBe('—');
    expect(distribution).toHaveBeenCalledTimes(3);
  });
});
