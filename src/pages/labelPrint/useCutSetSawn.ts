import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../../api/apiError';
import { bazisSawOrdersApi } from '../../api/bazisSawOrdersApi';
import { labelPrintApi } from '../../api/labelPrintApi';
import { can } from '../../utils/permissions';
import { toPartRows } from '../bazisSawOrders/bazisSawOrderDocument';
import { requestGate } from './labelPrintModel';
import { partLabelsOf, sawnPieces, type SawOrderPieces, type SetPrintedLabel } from './sawOrderPrintsModel';

/** More folders than a set ever has: a set name that matches more is not read (and the column says nothing). */
const SET_FOLDERS_MAX = 20;
/** Pages of 200 labels read for one set: more labels than a set ever has. */
const SET_LABEL_PAGES_MAX = 15;

const numberOrNull = (value: unknown): number | null => {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value.replace(',', '.')) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
};

const isUnavailable = (caught: unknown): boolean =>
  caught instanceof ApiError && (caught.code === 'LABEL_PRINT_DISABLED' || caught.code === 'BAZIS_SAW_ORDERS_DISABLED'
    || caught.status === 403 || caught.status === 404 || caught.status === 503);

export interface CutSetSawnState {
  /** False: no right to label printing, or it is off — the column is not shown. */
  available: boolean;
  loading: boolean;
  error: string | null;
  /** The saw orders of the folders of the set, each with the pieces sawn; null until read. */
  orders: SawOrderPieces[] | null;
  /** The labels printed in the folders of the set (for the positions no saw order tells about); null until read. */
  labels: SetPrintedLabel[] | null;
}

/**
 * «Распилено» of the positions of a «Базис-раскрой» set: the saw orders whose folder is of the set («БР-137-МДФ»
 * for «БР-137», the way the list of saw orders links them), their documents and the label prints of each; and the
 * labels printed in the folders of the set, for a folder that has no saw order (the journal links them to the set).
 * The saw orders are read only by a reader of them.
 */
export function useCutSetSawn(setId: number | null, setName: string | null, reloadKey: unknown = 0): CutSetSawnState {
  const allowed = can('label_print.view');
  const sawOrdersAllowed = can('bazis_saw_orders.view');
  const [off, setOff] = useState(false);
  const [orders, setOrders] = useState<SawOrderPieces[] | null>(null);
  const [labels, setLabels] = useState<SetPrintedLabel[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gate = useRef(requestGate()).current;

  useEffect(() => { setOrders(null); setLabels(null); setError(null); setOff(false); }, [setId]);

  useEffect(() => {
    const token = gate.start();
    const name = setName?.trim();
    if (!allowed || setId === null || !name) { setOrders(null); setLabels(null); setLoading(false); return; }
    setLoading(true);
    void (async () => {
      try {
        const readLabels = async (): Promise<SetPrintedLabel[]> => {
          const found: SetPrintedLabel[] = [];
          for (let pageNo = 1; pageNo <= SET_LABEL_PAGES_MAX; pageNo += 1) {
            const page = await labelPrintApi.events({ page: pageNo, pageSize: 200, types: ['label_printed'], q: name });
            for (const event of page.items) {
              if (event.cutSet?.cutSetId !== setId) continue;
              found.push({ orderFolder: event.orderFolder, mapFolder: event.mapFolder, labelNo: event.labelNo, position: event.position,
                thickness: numberOrNull(event.thickness), occurredAt: event.occurredAt });
            }
            if (page.items.length < 200 || pageNo * 200 >= page.total) return found;
          }
          throw new Error('Слишком много бирок с именем набора');
        };
        const labelsRead = readLabels();
        // Awaited below; a failure meanwhile is not an unhandled rejection.
        labelsRead.catch(() => undefined);
        if (!sawOrdersAllowed) {
          const onlyLabels = await labelsRead;
          if (!gate.isLatest(token)) return;
          setOff(false);
          setError(null);
          setOrders([]);
          setLabels(onlyLabels);
          return;
        }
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
        const printed = await labelsRead;
        if (!gate.isLatest(token)) return;
        setOff(false);
        setError(null);
        setOrders(read.filter((order): order is SawOrderPieces => order !== null));
        setLabels(printed);
      } catch (caught) {
        if (!gate.isLatest(token)) return;
        setOrders(null);
        setLabels(null);
        if (isUnavailable(caught)) { setOff(true); setError(null); }
        else setError(caught instanceof Error ? caught.message : 'Не удалось загрузить отметки распила');
      } finally {
        if (gate.isLatest(token)) setLoading(false);
      }
    })();
  }, [allowed, sawOrdersAllowed, setId, setName, gate, reloadKey]);

  return useMemo(() => ({ available: allowed && !off, loading, error, orders, labels }), [allowed, off, loading, error, orders, labels]);
}
