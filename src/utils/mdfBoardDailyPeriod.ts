// MDF board: the period filter («1 день / 1нед / 2нед / 1м») is remembered per user.
// The date starts from today on every opening and every new day; the period stays as the user left it.
// Used by the shell as well: only a type may come from the board model, or the model would load with the first screen.
import type { CncOrderSearchPeriod } from '../pages/orderStatusBoard/model';

const STORAGE_PREFIX = 'erp.mdfBoard.period.';
const PERIOD_DAYS: Record<CncOrderSearchPeriod, number> = { '1d': 1, '1w': 7, '2w': 14, '1m': 31 };

const keyOf = (userId: unknown): string => `${STORAGE_PREFIX}${userId ?? 'anonymous'}`;

/** The period named by a URL or a stored value; `undefined` for anything else. */
export function parseMdfBoardPeriod(value: unknown): CncOrderSearchPeriod | undefined {
  return typeof value === 'string' && Object.hasOwn(PERIOD_DAYS, value) ? value as CncOrderSearchPeriod : undefined;
}

/** The period the user picked last, or `null` when nothing was picked yet. */
export function readMdfBoardPeriod(userId: unknown): CncOrderSearchPeriod | null {
  try {
    const raw = window.localStorage.getItem(keyOf(userId));
    const parsed = raw ? JSON.parse(raw) as { period?: unknown } : null;
    return parseMdfBoardPeriod(parsed?.period) ?? null;
  } catch {
    return null; // no storage or a broken value: the board uses its default period
  }
}

/** Remembers the user's choice. */
export function writeMdfBoardPeriod(userId: unknown, period: CncOrderSearchPeriod): void {
  try {
    window.localStorage.setItem(keyOf(userId), JSON.stringify({ period }));
  } catch {
    // the choice then lives only in the page address until the tab is reopened
  }
}

/** The period the board settles on when it opens: the one the user left wins over the URL's, except for
 * «planned today», which keeps its own. */
export function mdfOpeningPeriod(
  stored: CncOrderSearchPeriod | null,
  current: CncOrderSearchPeriod | undefined,
  plannedTodayOnly: boolean,
): CncOrderSearchPeriod | undefined {
  return plannedTodayOnly ? current : stored ?? current;
}

/** Days shown for a period. */
export const mdfBoardPeriodDays = (period: CncOrderSearchPeriod): number => PERIOD_DAYS[period];
