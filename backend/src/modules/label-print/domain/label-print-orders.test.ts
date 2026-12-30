import { describe, expect, it } from 'vitest';
import { mapKind, orderProgress, ordersPeriod, type FolderFacts, type MapFacts } from './label-print-orders';

const NOW = new Date('2026-12-29T12:00:00Z');
const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * 3_600_000);
const map = (mapFolder: string, extra: Partial<MapFacts> = {}): MapFacts => ({
  mapFolder, inSnapshot: true, sheet: null, sheetReplaced: false, removed: null, labelsPrinted: 0, prints: 0, reprints: 0,
  firstPrintAt: null, lastPrintAt: null, lastHashedPrintAt: null, ...extra,
});
const current = (mapFolder: string, labels: number, printed: number, last = 48) => map(mapFolder, {
  sheet: { labels, printed }, labelsPrinted: printed, prints: printed, ...(printed ? { firstPrintAt: at(last + 1), lastPrintAt: at(last) } : {}),
});
const folder = (maps: MapFacts[], extra: Partial<FolderFacts> = {}): FolderFacts => ({ snapshotAt: at(1), ambiguous: false, openedNotPrinted: 0, maps, ...extra });
const stateOf = (facts: FolderFacts) => orderProgress(facts, NOW).state;

describe('kind of a map', () => {
  const gone = at(10);
  const printedBefore = { lastPrintAt: at(12), labelsPrinted: 2, prints: 2 };
  it.each<[string, MapFacts, Date | null, string | null]>([
    ['the sheet is there', current('A', 2, 0), at(1), 'current'],
    ['nothing printed, no sheet', map('A'), at(1), null],
    ['finished, then removed', map('A', { ...printedBefore, inSnapshot: false, removed: { labels: 2, printed: 2, goneAt: gone } }), at(10), 'finished_removed'],
    ['removed unfinished', map('A', { ...printedBefore, inSnapshot: false, removed: { labels: 3, printed: 2, goneAt: gone } }), at(10), 'no_file'],
    ['finished and removed, printed again since: new folder', map('A', { ...printedBefore, inSnapshot: false, lastPrintAt: at(5), removed: { labels: 2, printed: 2, goneAt: gone } }), at(10), 'no_summary'],
    ['finished and removed, printed again, then looked at', map('A', { ...printedBefore, lastPrintAt: at(5), removed: { labels: 2, printed: 2, goneAt: gone } }), at(1), 'no_file'],
    ['no snapshot at all', map('A', { inSnapshot: false, lastPrintAt: at(5) }), null, 'no_summary'],
    ['a folder newer than the snapshot', map('A', { inSnapshot: false, lastPrintAt: at(1) }), at(5), 'no_summary'],
    ['no sheet in the snapshot, printed after it without a file', map('A', { lastPrintAt: at(1) }), at(5), 'no_file'],
    ['no sheet in the snapshot, printed after it from a file', map('A', { lastPrintAt: at(1), lastHashedPrintAt: at(1) }), at(5), 'no_summary'],
    ['no sheet in the snapshot, the file was there only before it', map('A', { lastPrintAt: at(1), lastHashedPrintAt: at(6) }), at(5), 'no_file'],
  ])('%s', (_, facts, snapshotAt, kind) => { expect(mapKind(facts, snapshotAt)).toBe(kind); });
});

describe('state of an order', () => {
  it('goes by the first rule that fits', () => {
    expect(stateOf(folder([current('A', 5, 0)], { openedNotPrinted: 2 }))).toBe('not_printed');
    expect(stateOf(folder([map('A', { lastPrintAt: at(3) })]))).toBe('no_xbir');
    expect(stateOf(folder([current('A', 5, 5, 1)]))).toBe('done');
    expect(stateOf(folder([current('A', 5, 4, 1)]))).toBe('active');
    expect(stateOf(folder([current('A', 100, 85)]))).toBe('short');
    expect(stateOf(folder([current('A', 100, 84)]))).toBe('idle');
    // 85 % is compared exactly, not after rounding.
    expect(stateOf(folder([current('A', 1000, 849)]))).toBe('idle');
  });

  it('is active for less than 24 hours since the last print', () => {
    expect(stateOf(folder([current('A', 5, 4, 23.99)]))).toBe('active');
    expect(stateOf(folder([current('A', 5, 4, 24)]))).toBe('idle');
  });

  it('is never finished without a snapshot, or with a map that is not known', () => {
    const printed = map('B', { inSnapshot: false, labelsPrinted: 2, lastPrintAt: at(48) });
    expect(orderProgress(folder([printed], { snapshotAt: null }), NOW)).toMatchObject({ state: 'incomplete', labels: 0, percent: null, mapsTotal: 1, mapsWithoutSummary: 1 });
    expect(stateOf(folder([{ ...printed, lastPrintAt: at(2) }], { snapshotAt: null }))).toBe('active');
    expect(orderProgress(folder([current('A', 5, 5), printed]), NOW)).toMatchObject({ state: 'incomplete', labels: 5, printed: 5, percent: null, mapsDone: 1, mapsTotal: 2, mapsWithoutFile: 1 });
  });

  it('is never finished after the machine had two folders of the name, whatever the sheets say', () => {
    const cleaned = map('C', { inSnapshot: false, labelsPrinted: 4, prints: 4, lastPrintAt: at(30), removed: { labels: 4, printed: 4, goneAt: at(20) } });
    const facts = folder([current('A', 5, 5), cleaned, current('B', 3, 0)], { ambiguous: true });
    expect(orderProgress(facts, NOW)).toMatchObject({ state: 'incomplete', ambiguous: true, labels: 3, printed: 0, percent: null, labelsPrinted: 9,
      mapsTotal: 3, mapsDone: 0, mapsNotStarted: 1, mapsWithoutSummary: 0, mapsWithoutFile: 0 });
    expect(orderProgress(facts, NOW).maps.map((item) => item.kind)).toEqual(['two_folders', 'two_folders', 'current']);
    // Nothing but such maps: a sheet may be there, so not «no files».
    expect(stateOf(folder([current('A', 5, 5)], { ambiguous: true }))).toBe('incomplete');
    expect(stateOf(folder([current('A', 5, 5, 1)], { ambiguous: true }))).toBe('active');
  });

  it('counts a map that was not started and one finished before its folder was cleaned', () => {
    const cleaned = map('C', { inSnapshot: false, labelsPrinted: 4, prints: 5, reprints: 1, lastPrintAt: at(30), firstPrintAt: at(31), removed: { labels: 4, printed: 4, goneAt: at(20) } });
    expect(orderProgress(folder([current('A', 10, 3, 40), current('B', 20, 0), cleaned, map('D')], { openedNotPrinted: 2 }), NOW)).toMatchObject({
      state: 'idle', labels: 34, printed: 7, percent: 20, mapsTotal: 3, mapsDone: 1, mapsStarted: 1, mapsNotStarted: 1, reprints: 1, openedNotPrinted: 2,
      firstPrintAt: at(41), lastPrintAt: at(30),
    });
    expect(stateOf(folder([cleaned], { snapshotAt: at(1) }))).toBe('done');
  });
});

describe('the period', () => {
  it('is the reader’s days as moments, 30 days by default', () => {
    expect(ordersPeriod({ tzOffset: 300 }, new Date('2026-12-28T20:00:00Z'))).toEqual({ from: new Date('2026-11-29T19:00:00Z'), to: new Date('2026-12-29T19:00:00Z') });
    expect(ordersPeriod({ dateFrom: '2026-12-01', dateTo: '2026-12-01', tzOffset: 0 }, NOW)).toEqual({ from: new Date('2026-12-01T00:00:00Z'), to: new Date('2026-12-02T00:00:00Z') });
  });
  it('refuses wrong dates, a reversed and a too long period', () => {
    for (const input of [{ dateFrom: '2026-02-30' }, { dateTo: 'x' }, { dateFrom: '2026-12-02', dateTo: '2026-12-01' }, { dateFrom: '2026-10-31', dateTo: '2026-12-01' }]) {
      expect(ordersPeriod({ ...input, tzOffset: 0 }, NOW)).toBeNull();
    }
    expect(ordersPeriod({ dateFrom: '2026-11-01', dateTo: '2026-12-01', tzOffset: 0 }, NOW)).not.toBeNull();
  });
});
