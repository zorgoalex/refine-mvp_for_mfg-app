import { useEffect, useMemo, useRef, useState } from 'react';
import { labelPrintApi, type SawOrderPrintMark, type SawOrderPrints } from '../../api/labelPrintApi';
import { ApiError } from '../../api/apiError';
import { can } from '../../utils/permissions';
import { requestGate } from './labelPrintModel';

/** The section is switched off, not deployed yet or not allowed: the screens of the saw orders simply show nothing. */
const isUnavailable = (caught: unknown): boolean =>
  caught instanceof ApiError && (caught.code === 'LABEL_PRINT_DISABLED' || caught.status === 403 || caught.status === 404 || caught.status === 503);

/**
 * «Распилено» for a page of the list of saw orders: a second request with the ids the page shows. `available` is
 * false without the right to see label printing or while the section is off — the column is not shown then.
 */
export function useSawOrderMarks(orderIds: number[], reloadKey: unknown = 0): { available: boolean; marks: Map<number, SawOrderPrintMark> } {
  const allowed = can('label_print.view');
  const [off, setOff] = useState(false);
  const [marks, setMarks] = useState<Map<number, SawOrderPrintMark>>(new Map());
  const gate = useRef(requestGate()).current;
  const idsKey = orderIds.join(',');

  // Asked again with every page and every refresh: a refusal during a deploy does not hide the column for good.
  useEffect(() => {
    const token = gate.start();
    setMarks(new Map());
    if (!allowed || !idsKey) return;
    labelPrintApi.sawOrderMarks(idsKey.split(',').map(Number)).then((answer) => {
      if (!gate.isLatest(token)) return;
      setOff(false);
      setMarks(new Map(answer.marks.map((mark) => [mark.orderId, mark])));
    }).catch((caught) => {
      if (gate.isLatest(token) && isUnavailable(caught)) setOff(true);
    });
  }, [allowed, idsKey, gate, reloadKey]);

  return useMemo(() => ({ available: allowed && !off, marks }), [allowed, off, marks]);
}

export interface SawOrderPrintsState {
  /** False: no right, the section is off or the backend has no such route — nothing about sawing is shown. */
  available: boolean;
  data: SawOrderPrints | null;
  loading: boolean;
  error: string | null;
}

/** Label prints of one saw order for its card; read again whenever `reloadKey` changes. */
export function useSawOrderPrints(orderId: number | null, reloadKey: unknown = 0): SawOrderPrintsState {
  const allowed = can('label_print.view');
  const [off, setOff] = useState(false);
  const [data, setData] = useState<SawOrderPrints | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gate = useRef(requestGate()).current;

  // Another order starts from nothing: the prints of the previous one are never shown under it.
  useEffect(() => { setData(null); setError(null); setOff(false); }, [orderId]);

  // Asked again with every refresh of the card: a refusal during a deploy does not hide the marks for good.
  useEffect(() => {
    const token = gate.start();
    if (!allowed || orderId === null) { setData(null); setLoading(false); return; }
    setLoading(true);
    labelPrintApi.sawOrderPrints(orderId).then((answer) => {
      if (!gate.isLatest(token)) return;
      setOff(false);
      setData(answer);
      setError(null);
    }).catch((caught) => {
      if (!gate.isLatest(token)) return;
      setData(null);
      if (isUnavailable(caught)) { setOff(true); setError(null); }
      else setError(caught instanceof Error ? caught.message : 'Не удалось загрузить отметки распила');
    }).finally(() => { if (gate.isLatest(token)) setLoading(false); });
  }, [allowed, orderId, gate, reloadKey]);

  return useMemo(() => ({ available: allowed && !off, data, loading, error }), [allowed, off, data, loading, error]);
}
