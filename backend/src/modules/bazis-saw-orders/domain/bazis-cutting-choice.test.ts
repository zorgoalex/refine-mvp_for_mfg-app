import { describe, expect, it } from 'vitest';
import { decideCuttings } from './bazis-cutting-choice';

const plain = { materialKey: 'ХДФ', folder: null, modifiedAt: null };
const older = { materialKey: 'Дуб/Дуб$16', folder: 'Дуб', modifiedAt: '2026-11-09T14:14:00Z' };
const newer = { materialKey: 'Дуб/Дуб16', folder: 'Дуб', modifiedAt: '2026-11-09T14:47:00Z' };
const pick = (decisions: ReturnType<typeof decideCuttings>) => Object.fromEntries(decisions.map((d) => [d.materialKey, `${d.isActive}:${d.basis}`]));

describe('several cuttings in one material folder', () => {
  it('takes the latest cutting automatically and leaves single cuttings alone', () => {
    expect(pick(decideCuttings([plain, older, newer], new Map()))).toEqual({ 'ХДФ': 'true:null', 'Дуб/Дуб$16': 'false:auto', 'Дуб/Дуб16': 'true:auto' });
    // The order of rows does not matter.
    expect(pick(decideCuttings([newer, older], new Map()))).toEqual({ 'Дуб/Дуб$16': 'false:auto', 'Дуб/Дуб16': 'true:auto' });
  });

  it('a manual choice wins, also when it names the latest one', () => {
    expect(pick(decideCuttings([older, newer], new Map([['Дуб', 'Дуб/Дуб$16']])))).toEqual({ 'Дуб/Дуб$16': 'true:manual', 'Дуб/Дуб16': 'false:manual' });
    expect(pick(decideCuttings([older, newer], new Map([['Дуб', 'Дуб/Дуб16']])))).toEqual({ 'Дуб/Дуб$16': 'false:manual', 'Дуб/Дуб16': 'true:manual' });
  });

  it('a choice of a cutting that is gone, or of another folder, does not apply', () => {
    expect(pick(decideCuttings([older, newer], new Map([['Дуб', 'Дуб/нет'], ['Тэффи', 'Дуб/Дуб$16']])))).toEqual({ 'Дуб/Дуб$16': 'false:auto', 'Дуб/Дуб16': 'true:auto' });
  });

  it('a folder with one cutting has no alternative', () => {
    expect(pick(decideCuttings([older], new Map([['Дуб', 'Дуб/Дуб$16']])))).toEqual({ 'Дуб/Дуб$16': 'true:null' });
  });

  it('equal or unreadable times fall back to the greater key', () => {
    const a = { materialKey: 'П/a', folder: 'П', modifiedAt: 'не дата' };
    const b = { materialKey: 'П/b', folder: 'П', modifiedAt: null };
    const dated = { materialKey: 'П/0', folder: 'П', modifiedAt: '2026-01-01T00:00:00Z' };
    expect(pick(decideCuttings([b, a], new Map()))).toEqual({ 'П/a': 'false:auto', 'П/b': 'true:auto' });
    expect(pick(decideCuttings([b, a, dated], new Map()))['П/0']).toBe('true:auto');
  });

});

describe('what the utility reports in its signal', () => {
  it('reaches the screen as plain strings whatever was sent', async () => {
    const { normalizeProblems, normalizeQueue } = await import('../adapters/pg-bazis-agents-admin-repository');
    expect(normalizeProblems([{ code: 'ORDER_INVALID', orderKey: { value: '1800' }, sinceUtc: 5 }, 'мусор', null, ['x']]))
      .toEqual([{ code: 'ORDER_INVALID', orderKey: null, rootId: null, sinceUtc: null }]);
    expect(normalizeProblems({ code: 'x' })).toEqual([]);
    expect(normalizeQueue({ rejected: 1, odd: 'x', nested: { a: 1 } })).toEqual({ rejected: 1 });
    expect(normalizeQueue([1])).toBeNull();
  });
});
