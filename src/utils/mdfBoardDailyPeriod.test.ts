import { beforeEach, describe, expect, it } from 'vitest';
import {
  mdfBoardPeriodDays,
  mdfOpeningPeriod,
  parseMdfBoardPeriod,
  readMdfBoardPeriod,
  writeMdfBoardPeriod,
} from './mdfBoardDailyPeriod';

const store = new Map<string, string>();

beforeEach(() => {
  store.clear();
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
    },
  };
});

describe('MDF board remembered period', () => {
  it('has no choice until the user picks one', () => {
    expect(readMdfBoardPeriod(7)).toBeNull();
  });

  it('keeps the last choice, also the one saved with a day by the previous version', () => {
    writeMdfBoardPeriod(7, '2w');
    expect(readMdfBoardPeriod(7)).toBe('2w');
    store.set('erp.mdfBoard.period.7', '{"day":"2026-10-04","period":"1m"}');
    expect(readMdfBoardPeriod(7)).toBe('1m');
  });

  it('is kept per user and ignores a broken value', () => {
    writeMdfBoardPeriod(7, '1m');
    expect(readMdfBoardPeriod(8)).toBeNull();
    store.set('erp.mdfBoard.period.9', '{"period":"5y"}');
    expect(readMdfBoardPeriod(9)).toBeNull();
    store.set('erp.mdfBoard.period.9', 'not json');
    expect(readMdfBoardPeriod(9)).toBeNull();
  });

  it('knows the four periods of the filter and their days', () => {
    expect((['1d', '1w', '2w', '1m'] as const).map(mdfBoardPeriodDays)).toEqual([1, 7, 14, 31]);
    expect(['1d', '1m', '5y', 'toString', '', null, 7].map(parseMdfBoardPeriod))
      .toEqual(['1d', '1m', undefined, undefined, undefined, undefined, undefined]);
  });

  it('opens on the period the user left', () => {
    expect(mdfOpeningPeriod('1m', '1d', false)).toBe('1m'); // bookmark ?period=1d, 1m left
    expect(mdfOpeningPeriod(null, '1d', false)).toBe('1d');
    expect(mdfOpeningPeriod('1m', '1d', true)).toBe('1d'); // «planned today» keeps its own
  });
});
