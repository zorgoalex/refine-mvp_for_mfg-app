import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../../api/apiError';
import { bazisSawOrdersApi } from '../../api/bazisSawOrdersApi';
import { labelPrintApi } from '../../api/labelPrintApi';
import { can } from '../../utils/permissions';
import { toPartRows } from '../bazisSawOrders/bazisSawOrderDocument';
import { requestGate } from './labelPrintModel';
import { partLabelsOf, sawnPieces, type SawOrderPieces } from './sawOrderPrintsModel';

/** More folders than a set ever has: a set name that matches more is not read (and the column says nothing). */
const SET_FOLDERS_MAX = 20;

const isUnavailable = (caught: unknown): boolean =>
  caught instanceof ApiError && (caught.code === 'LABEL_PRINT_DISABLED' || caught.code === 'BAZIS_SAW_ORDERS_DISABLED'
    || caught.status === 403 || caught.status === 404 || caught.status === 503);

export interface CutSetSawnState {
  /** False: no right to the saw orders or to label printing, or one of them is off — the column is not shown. */
  available: boolean;
  loading: boolean;
  error: string | null;
  /** The saw orders of the folders of the set, each with the pieces sawn; null until read. */
  orders: SawOrderPieces[] | null;
}

/**
 * «Распилено» of the positions of a «Базис-раскрой» set: the saw orders whose folder is of the set («БР-137-МДФ»
 * for «БР-137», the way the list of saw orders links them), their documents and the label prints of each.
 */
export function useCutSetSawn(setId: number | null, setName: string | null, reloadKey: unknown = 0): CutSetSawnState {
  const allowed = can('label_print.view') && can('bazis_saw_orders.view');
  const [off, setOff] = useState(false);
  const [orders, setOrders] = useState<SawOrderPieces[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gate = useRef(requestGate()).current;

  useEffect(() => { setOrders(null); setError(null); setOff(false); }, [setId]);

  useEffect(() => {
    const token = gate.start();
    const name = setName?.trim();
    if (!allowed || setId === null || !name) { setOrders(null); setLoading(false); return; }
    setLoading(true);
    void (async () => {
      try {
        const page = await bazisSawOrdersApi.list({ page: 1, pageSize: 100, q: name });
        const ofSet = page.items.filter((item) => item.cutSet && 'cutSetId' in item.cutSet && item.cutSet.cutSetId === setId);
        if (ofSet.length > SET_FOLDERS_MAX) throw new Error('Слишком много папок распила с именем набора');
        const read = await Promise.all(ofSet.map(async (item): Promise<SawOrderPieces | null> => {
          const [whole, prints] = await Promise.all([bazisSawOrdersApi.document(item.orderId), labelPrintApi.sawOrderPrints(item.orderId)]);
          // The document and the prints of different versions of the order are not laid over each other.
          if (typeof whole.orderVersion === 'number' && whole.orderVersion !== prints.orderVersion) return null;
          const all = toPartRows(whole.document);
          const inactive = new Set(whole.inactiveMaterialKeys ?? []);
          const parts = all.filter((part) => !part.materialKey || !inactive.has(part.materialKey));
          return { parts, pieces: sawnPieces(prints.prints, partLabelsOf(all)) };
        }));
        if (!gate.isLatest(token)) return;
        setOff(false);
        setError(null);
        setOrders(read.filter((order): order is SawOrderPieces => order !== null));
      } catch (caught) {
        if (!gate.isLatest(token)) return;
        setOrders(null);
        if (isUnavailable(caught)) { setOff(true); setError(null); }
        else setError(caught instanceof Error ? caught.message : 'Не удалось загрузить отметки распила');
      } finally {
        if (gate.isLatest(token)) setLoading(false);
      }
    })();
  }, [allowed, setId, setName, gate, reloadKey]);

  return useMemo(() => ({ available: allowed && !off, loading, error, orders }), [allowed, off, loading, error, orders]);
}
