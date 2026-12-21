import { Tooltip } from '../../ui/tooltipDelay';
import React, { useEffect, useState } from 'react';
import { Tag, Typography } from 'antd';
import { bazisCutApi, type BazisCutSetDetailDto } from '../../api/bazisCutApi';
import { can } from '../../utils/permissions';
import { isCutSetSawnUnavailable, readCutSetSawn } from '../labelPrint/useCutSetSawn';
import { SAWN_STATUS_TEXT, cutSetDetailsSawn, cutSetSawnSummary, type SetSawnSummary } from '../labelPrint/sawOrderPrintsModel';
import { buildBazisCutQrCode } from './bazisCutDetailPresentation';

const { Text } = Typography;

/** The keys the «Распилено» of a position is matched by (its QR code and thickness), as the set card reads them. */
export const cutSetSawnKeys = (details: readonly BazisCutSetDetailDto[]) => details.map((detail) => ({
  id: detail.bazisCutSetDetailId, key: buildBazisCutQrCode(detail),
  thickness: Number.isFinite(detail.thicknessMm) ? detail.thicknessMm : null, quantity: detail.quantity,
}));

/** Whether this reader sees «Распилено» at all: the saw orders and label printing are both readable. */
export const canReadCutSetSawn = (): boolean => can('label_print.view') && can('bazis_saw_orders.view');

export type SetSawnState =
  | { state: 'loading' }
  | { state: 'error'; hint: string }
  | { state: 'ready'; summary: SetSawnSummary };

const dateTime = (value: string) => new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));

/** «Распилено» — every piece of the set sawn; «X из Y» — how many of the pieces are; «—» — a set with no pieces. */
export const SetSawnValue: React.FC<{ value: SetSawnState }> = ({ value }) => {
  if (value.state === 'loading') return <Tooltip title="Статус распила загружается"><Text type="secondary">…</Text></Tooltip>;
  if (value.state === 'error') return <Tooltip title={`Статус распила не загружен: ${value.hint}`}><Text type="secondary">?</Text></Tooltip>;
  const { pieces, sawn, lastAt } = value.summary;
  if (pieces === 0) return <Text type="secondary">—</Text>;
  const last = lastAt ? `, последняя бирка ${dateTime(lastAt)}` : '';
  if (sawn >= pieces) {
    return <Tooltip title={`Бирки всех деталей набора напечатаны на пильном центре${last}`}>
      <Tag color="orange" style={{ marginInlineEnd: 0 }}>{SAWN_STATUS_TEXT}</Tag>
    </Tooltip>;
  }
  return <Tooltip title={sawn > 0 ? `Распилено деталей: ${sawn} из ${pieces}${last}` : 'Бирки деталей набора ещё не печатались на пильном центре'}>
    <Text type={sawn > 0 ? undefined : 'secondary'} style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{sawn} из {pieces}</Text>
  </Tooltip>;
};

// The list reads the sets of a page one or two at a time: every set is a search of the saw orders, a document and the
// prints of each of its folders, and the set itself.
const LIST_READS_AT_ONCE = 2;
const LIST_CACHE_MS = 60_000;
type ListResult = SetSawnSummary | 'off';
const cache = new Map<string, { at: number; result: Promise<ListResult> }>();
const queue: (() => void)[] = [];
let running = 0;

function enqueue<T>(work: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      running += 1;
      work().then(resolve, reject).finally(() => { running -= 1; queue.shift()?.(); });
    };
    if (running < LIST_READS_AT_ONCE) run(); else queue.push(run);
  });
}

async function readListSummary(setId: number): Promise<ListResult> {
  try {
    const set = await bazisCutApi.get(setId);
    const name = set.name?.trim();
    if (!name) return { pieces: 0, sawn: 0, lastAt: null };
    const { orders, labels } = await readCutSetSawn(setId, name);
    const keys = cutSetSawnKeys(set.details ?? []);
    return cutSetSawnSummary(keys, cutSetDetailsSawn(keys, orders, labels));
  } catch (caught) {
    if (isCutSetSawnUnavailable(caught)) return 'off';
    throw caught;
  }
}

/** «Распилено» of a set in the list, read in the background for a set of this version; cached for a minute. */
export function useListSetSawn(setId: number, version: number): SetSawnState | null {
  const [value, setValue] = useState<SetSawnState | null>({ state: 'loading' });
  useEffect(() => {
    let alive = true;
    const key = `${setId}:${version}`;
    const now = Date.now();
    let entry = cache.get(key);
    if (!entry || now - entry.at > LIST_CACHE_MS) {
      for (const [old, kept] of cache) if (now - kept.at > LIST_CACHE_MS) cache.delete(old);
      entry = { at: now, result: enqueue(() => readListSummary(setId)) };
      cache.set(key, entry);
      // A failed read is not kept: the next showing of the list tries again.
      entry.result.catch(() => { if (cache.get(key) === entry) cache.delete(key); });
    }
    setValue({ state: 'loading' });
    entry.result.then(
      (result) => { if (alive) setValue(result === 'off' ? null : { state: 'ready', summary: result }); },
      (caught: unknown) => { if (alive) setValue({ state: 'error', hint: caught instanceof Error ? caught.message : 'ошибка чтения' }); },
    );
    return () => { alive = false; };
  }, [setId, version]);
  return value;
}

export const ListSetSawnCell: React.FC<{ setId: number; version: number }> = ({ setId, version }) => {
  const value = useListSetSawn(setId, version);
  return value ? <SetSawnValue value={value} /> : null;
};
