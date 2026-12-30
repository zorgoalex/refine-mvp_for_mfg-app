import { describe, expect, it } from 'vitest';
import { isQuickGroupingActive, nextQuickGrouping, QUICK_GROUPINGS } from './QuickGroupingButtons';

describe('QuickGroupingButtons', () => {
  it('offers millings, materials and films', () => {
    expect(QUICK_GROUPINGS.map((item) => item.field)).toEqual(['milling', 'material', 'film']);
  });

  it('groups by the field, a second click returns the plain list', () => {
    expect(nextQuickGrouping({ field: null, showSeparation: true }, 'milling')).toBe('milling');
    expect(nextQuickGrouping({ field: 'film', showSeparation: true }, 'milling')).toBe('milling');
    expect(nextQuickGrouping({ field: 'milling', showSeparation: true }, 'milling')).toBeNull();
  });

  it('is off while the separation is switched off, and a click splits the list again', () => {
    const state = { field: 'film' as const, showSeparation: false };
    expect(isQuickGroupingActive(state, 'film')).toBe(false);
    expect(nextQuickGrouping(state, 'film')).toBe('film');
  });
});
