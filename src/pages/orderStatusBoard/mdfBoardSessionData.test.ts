import { describe, expect, it } from 'vitest';
import { keepsShownMdfBoard, mdfShownDataKey } from './mdfBoardSessionData';

describe('MDF board data across auth sessions', () => {
  it('keeps the shown board on return only for the same dataset, session and existing data', () => {
    const shown = mdfShownDataKey('ds', 1);
    expect(keepsShownMdfBoard(shown, mdfShownDataKey('ds', 1), true)).toBe(true);
    expect(keepsShownMdfBoard(shown, mdfShownDataKey('ds', 2), true)).toBe(false); // re-login / new scope
    expect(keepsShownMdfBoard(shown, mdfShownDataKey('other', 1), true)).toBe(false); // another day/period
    expect(keepsShownMdfBoard(shown, mdfShownDataKey('ds', 1), false)).toBe(false); // nothing loaded (failed read)
  });
});
