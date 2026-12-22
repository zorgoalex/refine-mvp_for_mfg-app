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
/** Pages of 100 saw orders searched by the name of the set. */
const SET_SEARCH_PAGES_MAX = 10;

const numberOrNull = (value: unknown): number | null => {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value.replace(',', '.')) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
};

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
  /** The labels printed in the folders of the set (for the positions no saw order tells about); null until read. */
  labels: SetPrintedLabel[] | null;
}

/**
 * «Распилено» of the positions of a «Базис-раскрой» set: the saw orders whose folder is of the set («БР-137-МДФ»
 * for «БР-137», the way the list of saw orders links them), their documents and the label prints of each; and the
 * labels printed in the folders of the set that have no saw order (the server picks them by the rule of the journal).
 */
export function useCutSetSawn(setId: number | null, setName: string | null, reloadKey: unknown = 0): CutSetSawnState {
  // The saw orders are needed too: without them a position a saw order tells about would be sawn by labels of another
  // folder for one reader and not for another.
  const allowed = can('label_print.view') && can('bazis_saw_orders.view');
  const [off, setOff] = useState(false);
  const [orders, setOrders] = useState<SawOrderPieces[] | null>(null);
  const [labels, setLabels] = useState<SetPrintedLabel[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gate = useRef(requestGate()).current;

  // A result is of the set it was read for: another set, or the set renamed, shows nothing until read again.
  useEffect(() => { setOrders(null); setLabels(null); setError(null); setOff(false); }, [setId, setName]);

  useEffect(() => {
    const token = gate.start();
    const name = setName?.trim();
    if (!allowed || setId === null || !name) { setOrders(null); setLabels(null); setLoading(false); return; }
    setLoading(true);
    void (async () => {
      try {
        const { orders: read, labels: printed } = await readCutSetSawn(setId, name);
        if (!gate.isLatest(token)) return;
        setOff(false);
        setError(null);
        setOrders(read);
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
  }, [allowed, setId, setName, gate, reloadKey]);

  return useMemo(() => ({ available: allowed && !off, loading, error, orders, labels }), [allowed, off, loading, error, orders, labels]);
}

/** Saw-order pieces and labels of a set, read the way the «Распилено» column of the set reads them; throws on a partial read. */
export async function readCutSetSawn(setId: number, name: string): Promise<{ orders: SawOrderPieces[]; labels: SetPrintedLabel[] }> {
  // Every page of the search: an order of the set on a later page would leave its positions to the labels.
  const found: Awaited<ReturnType<typeof bazisSawOrdersApi.list>>['items'] = [];
  for (let pageNo = 1; ; pageNo += 1) {
    const page = await bazisSawOrdersApi.list({ page: pageNo, pageSize: 100, q: name });
    found.push(...page.items);
    if (page.items.length < 100 || found.length >= page.total) break;
    if (pageNo >= SET_SEARCH_PAGES_MAX) throw new Error('Слишком много заказов распила с именем набора');
  }
  const ofSet = found.filter((item) => item.cutSet && 'cutSetId' in item.cutSet && item.cutSet.cutSetId === setId);
  if (ofSet.length > SET_FOLDERS_MAX) throw new Error('Слишком много папок распила с именем набора');
  const read = await Promise.all(ofSet.map(async (item): Promise<SawOrderPieces> => {
    const [whole, prints] = await Promise.all([bazisSawOrdersApi.document(item.orderId), labelPrintApi.sawOrderPrints(item.orderId)]);
    // The document and the prints of different versions of the order are not laid over each other, and a part of
    // the prints is not a count: the status is then not known (the next read tries again).
    if ((typeof whole.orderVersion === 'number' && whole.orderVersion !== prints.orderVersion) || prints.orderVersion !== item.version) {
      throw new Error('Заказ распила изменился во время чтения');
    }
    if (prints.truncated) throw new Error('Бирок заказа распила больше, чем читается за раз');
    const all = toPartRows(whole.document);
    const inactive = new Set(whole.inactiveMaterialKeys ?? []);
    const parts = all.filter((part) => !part.materialKey || !inactive.has(part.materialKey));
    return { parts, pieces: sawnPieces(prints.prints, partLabelsOf(all)), known: all };
  }));
  // The labels of a set with no saw order at all (the server checks it too); a reader without the right to the
  // sets, or an older backend, gets none.
  const readLabels = (): Promise<SetPrintedLabel[]> => labelPrintApi.cutSetLabels(setId).then(
    (answer): SetPrintedLabel[] => {
      // A part of the labels would show a sawn position as not sawn: the status is then not known.
      if (answer.truncated) throw new Error('Бирок набора больше, чем читается за раз');
      return answer.labels.map((label) => ({ ...label, thickness: numberOrNull(label.thickness) }));
    },
    (caught: unknown): SetPrintedLabel[] => {
      if (caught instanceof ApiError && (caught.status === 403 || caught.status === 404)) return [];
      throw caught;
    });
  const labels = ofSet.length ? [] : await readLabels();
  return { orders: read, labels };
}

/** True when an error of {@link readCutSetSawn} means «no right / module off», not a failure. */
export const isCutSetSawnUnavailable = (caught: unknown): boolean => isUnavailable(caught);
