import type { LabelPrintOrder, LabelPrintOrderMap, LabelPrintOrderState } from '../../api/labelPrintApi';

/** In the order of the filters: what needs attention first. */
export const ORDER_STATES: LabelPrintOrderState[] = ['active', 'short', 'idle', 'incomplete', 'no_xbir', 'not_printed', 'done'];

export const ORDER_STATE_VIEWS: Record<LabelPrintOrderState, { text: string; color: string; hint: string }> = {
  active: { text: 'в работе', color: 'blue', hint: 'Последняя бирка напечатана меньше 24 часов назад' },
  short: { text: 'остановлен с недосчётом', color: 'orange', hint: 'Печати не было сутки или дольше, напечатано 85 % бирок или больше' },
  idle: { text: 'без движения', color: 'red', hint: 'Печати не было сутки или дольше, напечатано меньше 85 % бирок' },
  incomplete: { text: 'неполные данные', color: 'gold', hint: 'Печати не было сутки или дольше, и по части карт неизвестно, сколько в них бирок' },
  no_xbir: { text: 'нет файлов .xbir', color: 'default', hint: 'Бирки печатали, но утилита не нашла в папке заказа ни одной ведомости' },
  not_printed: { text: 'без печати', color: 'default', hint: 'Бирки открывали в программе станка, но ни одна не напечатана' },
  done: { text: 'закончен', color: 'green', hint: 'Напечатаны все бирки всех карт' },
};

/** «1 карта», «2 карты», «5 карт». */
export function mapsText(count: number): string {
  const tens = count % 100;
  const ones = count % 10;
  const word = tens >= 11 && tens <= 14 ? 'карт' : ones === 1 ? 'карта' : ones >= 2 && ones <= 4 ? 'карты' : 'карт';
  return `${count} ${word}`;
}

const byMaps = (count: number): string => (count % 10 === 1 && count % 100 !== 11 ? `${count} карте` : `${count} картам`);

/** Why the order has no percent; null — every map is known. */
export function incompleteReason(order: Pick<LabelPrintOrder, 'ambiguous' | 'mapsWithoutFile' | 'mapsWithoutSummary'>): string | null {
  if (order.ambiguous) return 'на станке были две папки с таким именем, проверьте заказ вручную';
  const parts = [
    order.mapsWithoutSummary > 0 ? `по ${byMaps(order.mapsWithoutSummary)} сводка со станка ещё не пришла` : null,
    order.mapsWithoutFile > 0 ? `по ${byMaps(order.mapsWithoutFile)} нет файла .xbir` : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join('; ') : null;
}

/** «40 из 120 · 33 %». While no map is known — only how many labels were printed. */
export function labelsText(order: Pick<LabelPrintOrder, 'labels' | 'printed' | 'percent' | 'labelsPrinted'>): string {
  if (order.labels === 0) return order.labelsPrinted > 0 ? `напечатано ${order.labelsPrinted}` : '—';
  const base = `${order.printed} из ${order.labels}`;
  return order.percent === null ? base : `${base} · ${order.percent} %`;
}

/** What is not printed yet, of the maps that are known. */
export function missingText(order: Pick<LabelPrintOrder, 'labels' | 'printed' | 'mapsStarted' | 'mapsNotStarted'>): string {
  const missing = order.labels - order.printed;
  if (order.labels === 0 || missing <= 0) return '—';
  const maps = [
    order.mapsNotStarted > 0 ? `не начато: ${mapsText(order.mapsNotStarted)}` : null,
    order.mapsStarted > 0 ? `начато: ${mapsText(order.mapsStarted)}` : null,
  ].filter(Boolean).join(', ');
  return `${missing} (${maps})`;
}

export const MAP_KIND_HINTS: Record<LabelPrintOrderMap['kind'], string | null> = {
  current: null,
  finished_removed: 'Все бирки напечатаны, папку карты потом убрали со станка',
  no_file: 'В папке карты нет файла .xbir: сколько в ней бирок, неизвестно',
  no_summary: 'Сводка со станка ещё не пришла: сколько в карте бирок, неизвестно',
  two_folders: 'На станке были две папки с таким именем: из какой напечатаны бирки, неизвестно',
};

export function mapLabelsText(map: Pick<LabelPrintOrderMap, 'labels' | 'printed'>): string {
  return map.labels === null ? `напечатано ${map.printed}` : `${map.printed} из ${map.labels}`;
}

/** «1–5, 8, 10–11» of a sorted list. */
export function labelRanges(numbers: number[]): string {
  const parts: string[] = [];
  for (let index = 0; index < numbers.length; index += 1) {
    const first = numbers[index]!;
    let last = first;
    while (numbers[index + 1] === last + 1) { index += 1; last = numbers[index]!; }
    parts.push(first === last ? `${first}` : `${first}–${last}`);
  }
  return parts.join(', ');
}
