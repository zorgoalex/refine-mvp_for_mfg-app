import type { CutOrderHdfPlacement } from '../../api/types/cutApi.types';
import type { OrderDetailBazisCutSetRefDto } from '../../api/types/orderApi.types';
import { type HdfRow, hdfStatus } from './hdfDetailRows';
import { hdfCutBalance } from './useOrderCutColumn';

export const repeatHint = 'Возможный повтор при переделке, браке или возврате. Причина в документах ХДФ не указана.';
export const coverageLabels = {
  none: 'Без раскроя',
  partial: 'С недостачей',
  exact: 'По плану',
  excess: 'С превышением',
  stale: 'Устаревшие',
  pending: 'Нет расчёта',
  unknown: 'Нет данных',
} as const;
export type CoverageState = keyof typeof coverageLabels;
type SetRef = OrderDetailBazisCutSetRefDto;
type Jobs = ReadonlyMap<number, readonly CutOrderHdfPlacement[]>;
const valid = (value: number | null | undefined): value is number =>
  value != null && Number.isSafeInteger(value) && value > 0;

// Count commitments on documents, not finished pieces. Nothing links a
// particular CNC placement to the piece requested by a Bazis set.
export function hdfCoverage(row: HdfRow, jobsByPart: Jobs | undefined, bazis: boolean) {
  const part = row.part;
  const jobs = part && jobsByPart?.get(part.order_hdf_detail_id);
  const target = valid(row.quantity) ? row.quantity : null;
  const sets = (bazis ? part?.bazis_cut_sets ?? [] : []).map((set: SetRef) => ({ ...set, excess: 0 }));
  const enabled = sets.filter((set) => set.cutEnabled !== false);
  const complete = !!part && !!jobsByPart && (!bazis || Array.isArray(part.bazis_cut_sets))
    && enabled.every((set) => set.cutEnabled === true && valid(set.quantity));
  const setCount = enabled.reduce((sum, set) => sum + (set.quantity ?? 0), 0);
  const stale = row.isStale || row.status === 'source_changed';
  // A linked part keeps the old calculated dimensions and quantity when
  // markHdfSourceChanged changes its status on save.
  const savedPlan = part?.status === 'source_changed' && valid(part.quantity)
    && (part.hdf_height_mm ?? 0) > 0 && (part.hdf_width_mm ?? 0) > 0;
  const calculated = !!part && (part.status === 'ok' || savedPlan) && target != null;
  const cnc = hdfCutBalance(calculated ? target : null, jobs ?? []);
  const assigned = cnc.assigned + setCount;
  const known = complete && calculated;
  const excess = known ? Math.max(0, assigned - target) : 0;
  const shortage = known ? Math.max(0, target - assigned) : 0;
  if (known && enabled.length) {
    // Chronological across the two sources. Stable ties put CNC before Bazis,
    // preserving the server's sequence within each source.
    const docs = [...cnc.jobs, ...enabled];
    const ordered = docs.every((doc) => Number.isFinite(doc.createdAtMs));
    if (ordered) docs.sort((a, b) => a.createdAtMs! - b.createdAtMs!);
    let remaining = target;
    for (const doc of docs) {
      // A partial upgrade may lack timestamps. Keep the overall excess
      // visible without assigning it to the wrong document.
      doc.excess = ordered ? Math.max(0, doc.quantity! - remaining) : 0;
      remaining = Math.max(0, remaining - doc.quantity!);
    }
  }
  const state: CoverageState = stale ? 'stale' : !calculated ? 'pending' : !complete ? 'unknown'
    : excess ? 'excess' : !assigned ? 'none' : shortage ? 'partial' : 'exact';
  const balance = known ? `${assigned} из ${target}` : null;
  const split = known ? `ЧПУ ${cnc.assigned} · Базис ${setCount}` : null;
  const message = excess ? `Сверх ${excess} шт.` : shortage ? `Не хватает ${shortage} шт.` : null;
  const hint = [
    hdfStatus(row) || coverageLabels[state],
    stale && balance && 'Сравнение с сохранённым планом ХДФ',
    balance && `По документам ${balance} шт.`,
    split,
    message,
    excess && repeatHint,
    excess && Number(row.detail.production_round) > 1 && 'У основной позиции есть переделка.',
  ].filter(Boolean).join('\n');
  return { row, state, cnc, sets, setCount, balance, split, message, excess, shortage, hint, known, stale };
}
export type HdfCoverage = ReturnType<typeof hdfCoverage>;

export function matchesCoverage(item: HdfCoverage, state: CoverageState) {
  return state === 'excess' ? item.excess > 0 : item.state === state;
}

export function hdfOverview(rows: ReadonlyMap<string, HdfRow>, jobs: Jobs | undefined, bazis: boolean) {
  const items = new Map<HdfRow, HdfCoverage>();
  const counts: Record<CoverageState, number> = {
    none: 0, partial: 0, exact: 0, excess: 0, stale: 0, pending: 0, unknown: 0,
  };
  let quantity = 0;
  let area = 0;
  let excess = 0;
  let withArea = 0;
  for (const row of rows.values()) {
    const item = hdfCoverage(row, jobs, bazis);
    items.set(row, item);
    counts[item.state]++;
    if (item.stale && item.excess) counts.excess++;
    if (valid(row.quantity)) quantity += row.quantity;
    if (!hdfStatus(row) && row.areaM2 > 0) {
      area += row.areaM2;
      withArea++;
    }
    excess += item.excess;
  }
  return { items, counts, quantity, area, withArea, excess };
}
