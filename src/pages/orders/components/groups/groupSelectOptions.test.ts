import { describe, expect, it } from 'vitest';
import { groupSelectOptions } from './GroupSelect';

describe('groupSelectOptions', () => {
  const ids = Array.from({ length: 50 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`);
  const found = ids.slice(0, 20).map((id, index) => ({ id, code: `G${index}`, name: `Группа ${index}` }));

  it('50 restored groups: the names that are known, «—» for the rest, never an id', () => {
    const options = groupSelectOptions(found, ids, new Map([[ids[20], 'G20 · Группа 20']]));
    expect(options.map((option) => option.value)).toEqual(ids);
    expect(options[0].label).toBe('G0 · Группа 0');
    expect(options[20].label).toBe('G20 · Группа 20');
    expect(options.slice(21).every((option) => option.label === '—')).toBe(true);
  });

  it('no name at all (loading or a failed lookup)', () => {
    expect(groupSelectOptions([], ids, new Map()).every((option) => option.label === '—')).toBe(true);
  });
});
