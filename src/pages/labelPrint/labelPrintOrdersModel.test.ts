import { describe, expect, it } from 'vitest';
import { labelPrintOrdersSearch } from '../../api/labelPrintApi';
import { ORDER_STATES, ORDER_STATE_VIEWS, incompleteReason, labelRanges, labelsText, mapLabelsText, mapsText, missingText } from './labelPrintOrdersModel';

describe('«Заказы» of «Печать бирок»', () => {
  it('every state has a filter and a name', () => {
    expect([...ORDER_STATES].sort()).toEqual(Object.keys(ORDER_STATE_VIEWS).sort());
  });

  it('shows no percent while a map is not known, and no share while none is', () => {
    expect(labelsText({ labels: 120, printed: 40, percent: 33, labelsPrinted: 40 })).toBe('40 из 120 · 33 %');
    expect(labelsText({ labels: 10, printed: 10, percent: null, labelsPrinted: 12 })).toBe('10 из 10');
    expect(labelsText({ labels: 0, printed: 0, percent: null, labelsPrinted: 7 })).toBe('напечатано 7');
    expect(labelsText({ labels: 0, printed: 0, percent: null, labelsPrinted: 0 })).toBe('—');
    expect(mapLabelsText({ labels: null, printed: 3 })).toBe('напечатано 3');
    expect(mapLabelsText({ labels: 5, printed: 3 })).toBe('3 из 5');
  });

  it('says what is missing and why the data is not full', () => {
    expect(missingText({ labels: 30, printed: 10, mapsStarted: 1, mapsNotStarted: 2 })).toBe('20 (не начато: 2 карты, начато: 1 карта)');
    expect(missingText({ labels: 30, printed: 30, mapsStarted: 0, mapsNotStarted: 0 })).toBe('—');
    expect(incompleteReason({ ambiguous: false, mapsWithoutFile: 0, mapsWithoutSummary: 0 })).toBeNull();
    expect(incompleteReason({ ambiguous: false, mapsWithoutFile: 2, mapsWithoutSummary: 1 })).toBe('по 1 карте сводка со станка ещё не пришла; по 2 картам нет файла .xbir');
    expect(incompleteReason({ ambiguous: true, mapsWithoutFile: 0, mapsWithoutSummary: 0 })).toBe('на станке были две папки с таким именем, проверьте заказ вручную');
    expect([1, 3, 5, 11, 21, 112].map(mapsText)).toEqual(['1 карта', '3 карты', '5 карт', '11 карт', '21 карта', '112 карт']);
  });

  it('writes label numbers as ranges', () => {
    expect(labelRanges([1, 2, 3, 5, 8, 9])).toBe('1–3, 5, 8–9');
    expect(labelRanges([])).toBe('');
  });

  it('sends only the filters that are set', () => {
    expect(labelPrintOrdersSearch({ page: 1, pageSize: 50 })).toBe('page=1&pageSize=50');
    expect(labelPrintOrdersSearch({ page: 2, pageSize: 50, state: 'idle', unfinished: true, q: 'БР' })).toContain('state=idle&unfinished=true');
  });
});
