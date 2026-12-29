import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { cutApi } from '../../api/cutApi';
import { ordersApi } from '../../api/ordersApi';
import type { OrderDetailBazisCutSetRefDto } from '../../api/types/orderApi.types';
import type { OrderHdfDetail } from '../../types/orders';
import type { CutDetailLastReadyJobRef, CutOrderHdfPlacement, CutOrderPlacement } from '../../api/types/cutApi.types';
import { isWorkspaceOrdinaryReadActive, useKeepAlive } from '../../components/workspace/KeepAliveContext';
import { useAppActivitySnapshot } from '../../performance/appActivityCoordinator';
import { useAuthCacheNamespace } from '../../query/authCacheNamespace';
import { useOrderLifecycleReadActive } from '../../query/orderLifecycleQueries';
import { cutJobReadyAffects, subscribeCutJobReady } from '../cut/cutJobEvents';
import { resolveOrderShowHdfDetails } from './orderShowHdfDetails';
import { useOrderCutExpanded } from './useOrderCutExpanded';

type Detail = { detail_id?: number | null; quantity?: number | null };
type Placement = CutOrderPlacement | CutOrderHdfPlacement;
export type CutRow<T extends Placement = Placement> = {
  target: number | null;
  assigned: number;
  jobs: Array<T & { excess: number }>;
};

// Jobs arrive in creation order. Never combine allowance across details or material kinds.
function addPlacement<T extends Placement>(row: CutRow<T>, job: T) {
  const remaining = row.target == null ? job.quantity : Math.max(0, row.target - row.assigned);
  row.jobs.push({ ...job, excess: Math.max(0, job.quantity - remaining) });
  row.assigned += job.quantity;
}

export function hdfCutBalance(target: number | null, jobs: readonly CutOrderHdfPlacement[]) {
  const valid = target != null && Number.isSafeInteger(target) && target > 0;
  const row: CutRow<CutOrderHdfPlacement> = { target: valid ? target : null, assigned: 0, jobs: [] };
  for (const job of jobs) addPlacement(row, job);
  return row;
}

export function orderCutBalances(details: readonly Detail[], placements: readonly CutOrderPlacement[]) {
  const rows = new Map<number, CutRow<CutOrderPlacement>>();
  for (const { detail_id: id, quantity } of details) {
    if (id && id > 0 && quantity != null && Number.isSafeInteger(quantity) && quantity >= 0) {
      rows.set(id, { target: quantity, assigned: 0, jobs: [] });
    }
  }
  for (const job of placements) {
    const row = rows.get(job.orderDetailId);
    if (row) addPlacement(row, job);
  }
  return rows;
}

// Save, transfer and HDF recalculation omit protected set quantities. A new
// store snapshot can have the same order version but different memberships.
export function useEditorHdfLinks(
  parts: OrderHdfDetail[], orderId: number | undefined, version: number, enabled: boolean, restoreHdf = false,
) {
  const scope = useAuthCacheNamespace('order-hdf-links');
  const workspace = useKeepAlive();
  const active = useOrderLifecycleReadActive();
  const { documentVisible } = useAppActivitySnapshot();
  const read = enabled && active && documentVisible && isWorkspaceOrdinaryReadActive(workspace);
  const snapshot = useMemo(() => ({ parts, orderId, version, scope, enabled, restoreHdf }),
    [parts, orderId, version, scope, enabled, restoreHdf]);
  const [loaded, setLoaded] = useState<{ snapshot: typeof snapshot; parts: OrderHdfDetail[] }>();
  useEffect(() => {
    if (!read || loaded?.snapshot === snapshot || !orderId || !Number.isSafeInteger(orderId) || orderId < 1) return;
    const recover = restoreHdf && !parts.length;
    if (!recover && !parts.some((part) => part.bazis_cut_sets?.some((set) =>
      set.quantity == null || set.cutEnabled == null || set.createdAtMs == null))) return;
    const controller = new AbortController();
    const { signal } = controller;
    void ordersApi.getById(orderId, { signal }).then((order) => {
      if (signal.aborted || order.header.orderId !== orderId || order.version !== version) return;
      if (recover) {
        setLoaded({ snapshot, parts: resolveOrderShowHdfDetails(order) });
        return;
      }
      const setsByPart = new Map<number, Map<number, OrderDetailBazisCutSetRefDto>>();
      for (const part of order.hdfDetails ?? []) {
        const sets = new Map<number, OrderDetailBazisCutSetRefDto>();
        for (const set of part.bazisCutSets ?? []) {
          sets.set(set.bazisCutSetId, set);
        }
        setsByPart.set(part.id, sets);
      }
      // Only enrich existing pairs. A supplemental read cannot restore
      // removed links, replace a job or overwrite editable draft fields.
      const enriched = parts.map((part) => ({
        ...part,
        bazis_cut_sets: part.bazis_cut_sets?.map((set) => {
          const doc = setsByPart.get(part.order_hdf_detail_id)?.get(set.bazisCutSetId);
          if (!doc) return set;
          return {
            ...set, quantity: set.quantity ?? doc.quantity, cutEnabled: set.cutEnabled ?? doc.cutEnabled,
            createdAtMs: set.createdAtMs ?? doc.createdAtMs,
          };
        }),
      }));
      setLoaded({ snapshot, parts: enriched });
    }).catch(() => { /* Keep the saved membership links if quantities are unavailable. */ });
    return () => controller.abort();
  }, [read, orderId, version, parts, snapshot, loaded, restoreHdf]);
  return loaded?.snapshot === snapshot ? loaded.parts : parts;
}

interface CutColumnOptions {
  enabled: boolean;
  /** Phone cards display only the HDF breakdown, independent of the desktop preference. */
  hdfOnly?: boolean;
  active?: boolean;
  orderId?: number | null;
  details: readonly Detail[];
  latest?: ReadonlyMap<number, CutDetailLastReadyJobRef>;
}

export function useOrderCutColumn({ enabled, hdfOnly = false, active: panelActive = true, orderId, details, latest }: CutColumnOptions) {
  const scope = useAuthCacheNamespace('order-cut-distribution');
  const workspace = useKeepAlive();
  const lifecycleActive = useOrderLifecycleReadActive();
  const { documentVisible } = useAppActivitySnapshot();
  const available = enabled && Number.isSafeInteger(orderId) && (orderId ?? 0) > 0;
  const active = available && panelActive && lifecycleActive && isWorkspaceOrdinaryReadActive(workspace) && documentVisible;
  const { expanded: showAll, toggle } = useOrderCutExpanded(active && !hdfOnly);
  const expanded = !hdfOnly && showAll;
  const detailIds = useMemo(() => details.flatMap((d) => d.detail_id && d.detail_id > 0 ? [d.detail_id] : []), [details]);
  // A new current result must never inherit an old red marker. Include the latest refs supplied by
  // the existing order realtime stream, and refresh older jobs independently of the last one.
  const refs = useMemo(() => detailIds.map((id) => {
    const ref = latest?.get(id);
    return ref ? `${id}:${ref.cutJobId}:${ref.resultNo}` : String(id);
  }).sort().join('|'), [detailIds, latest]);
  const read = active && detailIds.length > 0;
  const client = useQueryClient();
  const pendingEvents = useRef<Set<number> | null>(null);
  const queryKey = useMemo(() => ['order-cut-distribution', scope, orderId, refs], [scope, orderId, refs]);
  const { data, isError } = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      // Only a response can tell us if a newly recalculated shared job used to
      // include this order. Never publish that job's pre-event placements.
      const changed = new Set<number>();
      pendingEvents.current = changed;
      try {
        for (;;) {
          changed.clear();
          const result = await cutApi.listOrderDistribution(orderId!, { signal });
          if (signal?.aborted || (!result.placements.some((p) => changed.has(p.cutJobId))
            && !result.hdfPlacements?.some((p) => changed.has(p.cutJobId)))) return result;
        }
      } finally {
        if (pendingEvents.current === changed) pendingEvents.current = null;
      }
    },
    enabled: read,
    keepPreviousData: false,
    retry: false,
    refetchInterval: read ? 60_000 : false,
  });
  useEffect(() => {
    if (!read) {
      // A second view of this order can still be active and own the same read.
      void client.cancelQueries({ queryKey, exact: true, type: 'inactive' });
      return;
    }
    return subscribeCutJobReady((event) => {
      // Selecting a historical result can restore placements for an order that is
      // absent from both baskets and from the previously selected result.
      if (event.currentResultChanged !== true && !cutJobReadyAffects(event, { orderId, detailIds })
        && !data?.placements.some((p) => p.cutJobId === event.cutJobId)
        && !data?.hdfPlacements?.some((p) => p.cutJobId === event.cutJobId)) {
        pendingEvents.current?.add(event.cutJobId);
        return;
      }
      // Without cancellation, a refetch during the first GET can reuse its pre-calculation response.
      const filter = { queryKey, exact: true };
      void client.cancelQueries(filter).then(() => client.invalidateQueries(filter));
    });
  }, [client, queryKey, read, orderId, detailIds, data]);

  const placements = available && !hdfOnly && !isError ? data?.placements : undefined;
  const hdfPlacements = available && !isError ? data?.hdfPlacements : undefined;
  const hdfJobs = useMemo(() => {
    if (!hdfPlacements) return undefined;
    const byPart = new Map<number, CutOrderHdfPlacement[]>();
    for (const job of hdfPlacements) {
      const jobs = byPart.get(job.orderHdfDetailId);
      if (jobs) jobs.push(job);
      else byPart.set(job.orderHdfDetailId, [job]);
    }
    return byPart;
  }, [hdfPlacements]);
  const rows = useMemo(() => placements && orderCutBalances(details, placements), [details, placements]);
  return useMemo(() => ({
    available, expanded: available && expanded, toggle, latest, rows, hdfJobs, isError,
    awaitingDistribution: available && detailIds.length > 0 && !data && !isError,
    visiblePlacements: expanded && rows ? placements?.filter((p) => rows.has(p.orderDetailId)) : undefined,
  }), [available, expanded, toggle, latest, rows, hdfJobs, isError, placements, data, detailIds.length]);
}
