import { useLayoutEffect, useMemo, useRef } from 'react';
import type { SheetProject } from '@shared/cad-sheets';
import { bazisCutApi, type BazisCutOrderMembershipsResponse } from '../../../api/bazisCutApi';
import { cadApi } from '../../../api/cadApi';
import { featureFlags } from '../../../config/featureFlags';
import { getAuthCacheNamespace, useAuthCacheNamespace } from '../../../query/authCacheNamespace';
import { canAll } from '../../../utils/permissions';

type Mark = 'pending' | 'unknown' | 'used' | 'none';
type Options = {
  data: SheetProject;
  owner: string;
  channel?: MessagePort;
  enabled: boolean;
  activationRevision: number;
  openedAt: number;
  // Direct order tabs already verify their source. The project picker has no such check.
  source: 'checking' | 'invalid' | 'verified' | 'project';
};

function readMarks(response: BazisCutOrderMembershipsResponse, orderId: number, ids: number[]) {
  if (response.orderId !== orderId || !Array.isArray(response.details)) throw new Error('Invalid membership');
  const rows = new Map<number, Mark>();
  for (const { detailId, bazisCutSets } of response.details) {
    const valid = Array.isArray(bazisCutSets) && bazisCutSets.every(s =>
      Number.isSafeInteger(s?.bazisCutSetId) && s.bazisCutSetId > 0 && typeof s.name === 'string');
    rows.set(detailId, !valid || rows.has(detailId) ? 'unknown' : bazisCutSets.length ? 'used' : 'none');
  }
  return ids.map(id => rows.get(id) ?? 'unknown');
}

export function useBazisMembership({ data, owner, channel, enabled, activationRevision, openedAt, source }: Options) {
  const scope = useAuthCacheNamespace('cad');
  const allowed = featureFlags.bazisCut && owner === scope && canAll(['orders.view', 'cad.view', 'cad.edit', 'cut.view']);
  const orders = useMemo(() => data.source.orders.map(order => ({
    id: order.id,
    ids: order.details.filter(row => /^(модерн|modern)$/iu.test(row.milling?.trim())).map(row => row.id),
  })).filter(order => order.ids.length), [data.source]);
  const needsCheck = useRef(false);

  useLayoutEffect(() => {
    if (!enabled) needsCheck.current = true;
    if (!enabled || !channel || !allowed || !orders.length) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && getAuthCacheNamespace('cad') === owner;
    const marks: Record<number, Mark> = {};
    function publish(state?: Mark) {
      if (!current()) return;
      if (state) for (const order of orders) for (const id of order.ids) marks[id] = state;
      channel!.postMessage({ type: 'bazisMembership', marks: { ...marks } });
    }
    let next = 0;
    async function worker() {
      while (current() && next < orders.length) {
        const { id, ids } = orders[next++];
        try {
          const response = await bazisCutApi.orderMemberships(id, controller.signal);
          if (!current()) return;
          const values = readMarks(response, id, ids);
          ids.forEach((detailId, i) => { marks[detailId] = values[i]; });
        } catch {
          if (!current()) return;
          for (const detailId of ids) marks[detailId] = 'unknown';
        }
        publish();
      }
    }
    async function load() {
      if (data.stale || source === 'invalid') return publish('unknown');
      publish('pending');
      if (source === 'checking') {
        needsCheck.current = false;
        return;
      }
      if (needsCheck.current || (source === 'project' && activationRevision !== openedAt)) {
        try {
          if (!current()) return;
          const fresh = await cadApi.sheetPrepare(data.source.orders.map(o => o.id));
          if (!current()) return;
          if (fresh.sourceHash !== data.sourceHash) return publish('unknown');
          needsCheck.current = false;
        } catch {
          return publish('unknown');
        }
      }
      await Promise.all(orders.slice(0, 3).map(worker));
    }
    void load();
    return () => {
      controller.abort();
      channel.postMessage({ type: 'bazisMembership', marks: {} });
    };
  }, [channel, data, owner, allowed, enabled, orders, activationRevision, openedAt, source]);

  return enabled && allowed && orders.length > 0;
}
