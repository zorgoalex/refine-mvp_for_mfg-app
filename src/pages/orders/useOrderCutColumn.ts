import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef } from 'react';
import { cutApi } from '../../api/cutApi';
import type { CutDetailLastReadyJobRef, CutOrderPlacement } from '../../api/types/cutApi.types';
import { isWorkspaceOrdinaryReadActive, useKeepAlive } from '../../components/workspace/KeepAliveContext';
import { useAppActivitySnapshot } from '../../performance/appActivityCoordinator';
import { useAuthCacheNamespace } from '../../query/authCacheNamespace';
import { useOrderLifecycleReadActive } from '../../query/orderLifecycleQueries';
import { cutJobReadyAffects, subscribeCutJobReady } from '../cut/cutJobEvents';
import { useOrderCutExpanded } from './useOrderCutExpanded';

type Detail = { detail_id?: number | null; quantity?: number | null };
type CutRow = {
  target: number;
  assigned: number;
  jobs: Array<CutOrderPlacement & { excess: number }>;
};

/** Placements arrive in creation order. Allocate the remaining allowance independently for each detail. */
export function orderCutBalances(details: readonly Detail[], placements: readonly CutOrderPlacement[]) {
  const rows = new Map<number, CutRow>();
  for (const { detail_id: id, quantity } of details) {
    if (id && id > 0 && quantity != null && Number.isSafeInteger(quantity) && quantity >= 0) {
      rows.set(id, { target: quantity, assigned: 0, jobs: [] });
    }
  }
  for (const job of placements) {
    const row = rows.get(job.orderDetailId);
    if (!row) continue;
    const remaining = Math.max(0, row.target - row.assigned);
    row.jobs.push({ ...job, excess: Math.max(0, job.quantity - remaining) });
    row.assigned += job.quantity;
  }
  return rows;
}

interface CutColumnOptions {
  enabled: boolean;
  active?: boolean;
  orderId?: number | null;
  details: readonly Detail[];
  latest?: ReadonlyMap<number, CutDetailLastReadyJobRef>;
}

export function useOrderCutColumn({ enabled, active: panelActive = true, orderId, details, latest }: CutColumnOptions) {
  const scope = useAuthCacheNamespace('order-cut-distribution');
  const workspace = useKeepAlive();
  const lifecycleActive = useOrderLifecycleReadActive();
  const { documentVisible } = useAppActivitySnapshot();
  const available = enabled && Number.isSafeInteger(orderId) && (orderId ?? 0) > 0;
  const active = available && panelActive && lifecycleActive && isWorkspaceOrdinaryReadActive(workspace) && documentVisible;
  const { expanded, toggle } = useOrderCutExpanded(active);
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
          if (signal?.aborted || !result.placements.some((p) => changed.has(p.cutJobId))) return result;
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
        && !data?.placements.some((p) => p.cutJobId === event.cutJobId)) {
        pendingEvents.current?.add(event.cutJobId);
        return;
      }
      // Without cancellation, a refetch during the first GET can reuse its pre-calculation response.
      const filter = { queryKey, exact: true };
      void client.cancelQueries(filter).then(() => client.invalidateQueries(filter));
    });
  }, [client, queryKey, read, orderId, detailIds, data]);

  const placements = available && !isError ? data?.placements : undefined;
  const rows = useMemo(() => placements && orderCutBalances(details, placements), [details, placements]);
  return useMemo(() => ({
    available, expanded: available && expanded, toggle, latest, rows, isError,
    visiblePlacements: expanded && rows ? placements?.filter((p) => rows.has(p.orderDetailId)) : undefined,
  }), [available, expanded, toggle, latest, rows, isError, placements]);
}
