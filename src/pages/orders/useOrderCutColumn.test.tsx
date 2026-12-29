import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cutApi } from '../../api/cutApi';
import { profileApi } from '../../api/profileApi';
import { useOrderDetailColumnPreferences } from './components/tables/OrderDetailColumnSettings';
import { ordersApi } from '../../api/ordersApi';
import type { OrderDto } from '../../api/types/orderApi.types';
import { buildCutJobReadyPayload, type CutJobReadyEventPayload } from '../cut/cutJobEvents';
import { hdfCutBalance, useEditorHdfLinks, useOrderCutColumn } from './useOrderCutColumn';

const state = vi.hoisted(() => ({
  actor: 'one', visible: true, preferenceActive: false, onReady: null as null | ((event: CutJobReadyEventPayload) => void),
}));
vi.mock('../cut/cutJobEvents', async (importOriginal) => ({
  ...await importOriginal<typeof import('../cut/cutJobEvents')>(),
  subscribeCutJobReady(listener: (event: CutJobReadyEventPayload) => void) {
    state.onReady = listener;
    return () => { state.onReady = null; };
  },
}));
vi.mock('../../api/profileApi', () => ({ profileApi: { getTableColumns: vi.fn() } }));
vi.mock('../../api/ordersApi', () => ({ ordersApi: { getById: vi.fn() } }));
vi.mock('../../api/cutApi', () => ({ cutApi: { listOrderDistribution: vi.fn() } }));
vi.mock('../../query/authCacheNamespace', () => ({ useAuthCacheNamespace: () => state.actor }));
vi.mock('../../query/orderLifecycleQueries', () => ({ useOrderLifecycleReadActive: () => true }));
vi.mock('../../performance/appActivityCoordinator', () => ({
  useAppActivitySnapshot: () => ({ documentVisible: state.visible }),
}));
vi.mock('./useOrderCutExpanded', () => ({
  useOrderCutExpanded(active: boolean) {
    state.preferenceActive = active;
    return { expanded: true, toggle: vi.fn() };
  },
}));

const details = [{ detail_id: 1, quantity: 4 }];
const distribution = vi.mocked(cutApi.listOrderDistribution);
const placement = {
  orderDetailId: 1, cutJobId: 8, resultNo: 1, name: 'Тест', cutNumber: '02', quantity: 3, inBasket: true,
};

function Probe({ enabled, active, orderId, hdfOnly }: {
  enabled: boolean; active: boolean; orderId: number | null; hdfOnly: boolean;
}) {
  const view = useOrderCutColumn({ enabled, active, orderId, details, hdfOnly });
  return <span data-ordinary={!!view.rows} data-hdf={view.hdfJobs?.get(1)?.[0]?.quantity}>{view.visiblePlacements?.[0]?.quantity ?? '—'}</span>;
}

describe('order distribution read scope', () => {
  const client = new QueryClient({ defaultOptions: { queries: { keepPreviousData: true } } });
  let renderer: ReactTestRenderer | undefined;
  const render = async (enabled: boolean, orderId: number | null, active = true, hdfOnly = false) => {
    const tree = <QueryClientProvider client={client}><Probe enabled={enabled} active={active} orderId={orderId} hdfOnly={hdfOnly} /></QueryClientProvider>;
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
    vi.mocked(ordersApi.getById).mockReset();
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

  it('reads only HDF presentation data on mobile without activating the ordinary column preference', async () => {
    distribution.mockResolvedValue({
      placements: [placement],
      hdfPlacements: [{ orderHdfDetailId: 1, cutJobId: 7, name: 'Тест', resultNo: 1, cutNumber: '17', quantity: 2, inBasket: true }],
    });
    await render(true, 7, true, true);
    await vi.waitFor(() => expect(renderer?.root.findByType('span').props['data-hdf']).toBe(2));
    expect(state.preferenceActive).toBe(false);
    expect(renderer?.root.findByType('span').props['data-ordinary']).toBe(false);
    expect(value()).toBe('—');
  });

  it('waits for the initial layout, honors hidden sets and recovers a draft once per matching version', async () => {
    const order = ['bazis_cut_sets'];
    const columns = [{ key: order[0], label: 'Базис' }];
    const parts: never[] = [];
    const get = vi.mocked(ordersApi.getById);
    get.mockResolvedValue({
      header: { orderId: 7 }, version: 3, hdfDetails: [
        { id: 8, sourceOrderDetailId: 1, bazisCutSets: [{ bazisCutSetId: 12, name: 'Тест', quantity: 3 }] },
      ],
    } as OrderDto);
    let resolve!: (value: Awaited<ReturnType<typeof profileApi.getTableColumns>>) => void;
    vi.mocked(profileApi.getTableColumns).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    function Draft({ version, forceShow }: { version: number; forceShow: boolean }) {
      const { ready, settings } = useOrderDetailColumnPreferences('orderEdit', order, columns);
      const visible = ready && (forceShow || !settings.hidden.includes(order[0]));
      const rows = useEditorHdfLinks(parts, 7, version, visible, true);
      return <span>{rows[0]?.bazis_cut_sets?.[0]?.quantity ?? '—'}</span>;
    }
    const renderDraft = async (version: number, forceShow = false) => {
      const tree = <Draft {...{ version, forceShow }} />;
      await act(async () => { if (renderer) renderer.update(tree); else renderer = create(tree); });
    };
    await renderDraft(3);
    expect(get).not.toHaveBeenCalled();
    await act(async () => resolve({ orderEdit: { order, hidden: order } }));
    expect(get).not.toHaveBeenCalled();
    await renderDraft(2, true);
    expect(value()).toBe('—');
    await renderDraft(3, true);
    expect(value()).toBe('3');
    state.visible = false;
    await renderDraft(3, true);
    state.visible = true;
    await renderDraft(3, true);
    expect(get).toHaveBeenCalledTimes(2);
    expect(parts).toEqual([]);
  });

  it('fills missing creation and inclusion fields in a partially upgraded snapshot', async () => {
    const set = { bazisCutSetId: 1, name: 'Тест', quantity: 5 };
    const parts = [{ order_hdf_detail_id: 8, source_order_detail_id_snapshot: 6, status: 'ok', area_m2: 1, version: 1, bazis_cut_sets: [set] }];
    vi.mocked(ordersApi.getById).mockResolvedValue({
      header: { orderId: 7 }, version: 1, hdfDetails: [
        { id: 8, bazisCutSets: [{ ...set, quantity: 10, cutEnabled: false, createdAtMs: 42 }] },
      ],
    } as OrderDto);
    function PartialSet() {
      const current = useEditorHdfLinks(parts, 7, 1, true)[0]?.bazis_cut_sets?.[0];
      return <span>{JSON.stringify(current)}</span>;
    }
    await act(async () => { renderer = create(<PartialSet />); });
    expect(JSON.parse(String(value()))).toMatchObject({ quantity: 5, cutEnabled: false, createdAtMs: 42 });
  });

  it('restores quantities only for visible current memberships, including another snapshot at the same version', async () => {
    const set = { bazisCutSetId: 12, name: 'Тест' };
    const other = { bazisCutSetId: 13, name: 'Тест ещё' };
    const get = vi.mocked(ordersApi.getById);
    const response = (quantity: number) => ({
      header: { orderId: 7 }, version: 2, hdfDetails: [
        { id: 8, bazisCutSets: [{ ...set, quantity }, { ...other, quantity: 5 }] },
      ],
    } as OrderDto);
    get.mockResolvedValue(response(3));
    const part = { order_hdf_detail_id: 8, source_order_detail_id_snapshot: 1, status: 'ok', area_m2: 1, version: 1 };
    type Props = { version: number; visible: boolean; sets: Array<typeof set & { quantity?: number; createdAtMs?: number; cutEnabled?: boolean }> };
    function Editor({ version, visible, sets }: Props) {
      const current = React.useMemo(() => [{ ...part, bazis_cut_sets: sets }], [sets]);
      const parts = useEditorHdfLinks(current, 7, version, visible);
      return <span>{parts[0]?.bazis_cut_sets?.map((s) => s.quantity ?? '—').join(',')}</span>;
    }
    const edit = async (version: number, sets: Props['sets'], visible = true) => {
      const tree = <Editor {...{ version, visible, sets }} />;
      await act(async () => { if (renderer) renderer.update(tree); else renderer = create(tree); });
    };
    await edit(1, [{ ...set, quantity: 2, createdAtMs: 1, cutEnabled: true }]);
    expect(value()).toBe('2');
    await edit(2, [set, other], false);
    expect(get).not.toHaveBeenCalled();
    await edit(2, [set, other]);
    expect(value()).toBe('3,5');
    get.mockResolvedValue(response(4));
    await edit(2, [set]);
    expect(value()).toBe('4');
    expect(get).toHaveBeenCalledTimes(2);
    await edit(3, [set]);
    expect(value()).toBe('—');
    let complete!: (order: OrderDto) => void;
    get.mockReturnValueOnce(new Promise((resolve) => { complete = resolve; }));
    await edit(2, [set]);
    const pending = get.mock.calls.at(-1)?.[1]?.signal;
    state.actor = 'two';
    get.mockResolvedValue({ ...response(9), header: { ...response(9).header, orderId: 9 } });
    await edit(2, [set]);
    expect(pending?.aborted).toBe(true);
    await act(async () => complete(response(6)));
    expect(value()).toBe('—');
  });

  it('marks only excess pieces of later HDF jobs and never assumes an unknown target is zero', () => {
    const first = { orderHdfDetailId: 1, cutJobId: 71, name: 'Тест', resultNo: 1, cutNumber: '17', quantity: 2, inBasket: true };
    const jobs = [first, { ...first, cutJobId: 72 }];
    expect(hdfCutBalance(3, jobs).jobs.map((j) => j.excess)).toEqual([0, 1]);
    for (const invalid of [null, 0, -1, 0.5, Number.NaN]) {
      expect(hdfCutBalance(invalid, jobs).jobs.map((j) => j.excess)).toEqual([0, 0]);
    }
  });

  it('keeps HDF quantities out of ordinary rows and refreshes a job removed from the HDF basket', async () => {
    const hdf = {
      orderHdfDetailId: 1, cutJobId: 71, name: 'Тест ХДФ', resultNo: 1, cutNumber: '17', quantity: 2, inBasket: false,
    };
    const hdfValue = () => renderer?.root.findByType('span').props['data-hdf'];
    distribution.mockResolvedValueOnce({ placements: [placement], hdfPlacements: [hdf] })
      .mockResolvedValueOnce({ placements: [placement], hdfPlacements: [] });
    await render(true, 7);
    await vi.waitFor(() => expect(hdfValue()).toBe(2));
    expect(value()).toBe('3');
    await act(async () => state.onReady?.({ cutJobId: 71, name: 'Тест', orderIds: [9], detailIds: [] }));
    await vi.waitFor(() => expect(hdfValue()).toBeUndefined());
    expect(distribution).toHaveBeenCalledTimes(2);
    expect(value()).toBe('3');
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
