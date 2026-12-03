import { describe, expect, it } from 'vitest';
import { compareValues, filterParts, plainText, sumBy, toPartRows, toSheetRows } from './bazisSawOrderDocument';

const document = {
  schema: 'bazis-order/v1',
  materials: [{ materialKey: 'm1', name: 'ЛДСП Белый', sheets: [{ index: 0, count: 2, length: 2750, width: 1830, trim: 10, cutLengthM: 4.5, labels: [1, 2], freeAreas: [] }] }],
  parts: [
    {
      partId: 'a', position: '14', name: 'Бок левый', materialKey: 'm1', thickness: 16, length: 2765, width: 500, quantity: 2, areaM2: 1.3825,
      edges: { l1: { name: 'Egger 0.8/19', thickness: 0.8, lengthMm: 2765 }, w2: { designation: '0.4' } },
      facing: { front: [], back: [{ name: 'Пластик' }] },
      machining: { holesFace: 36, holesThrough: 12, holesEdge: 0, nonRectangular: true, futureCounter: 3 },
      placements: [{ sheetNumber: 2, mapNumber: 1, label: 5, x: 10, y: 20.5 }, { sheetNumber: 1 }, { sheetNumber: 2 }],
      labels: [5, 6], customProperties: { Присадка: 'да' }, joint: 'ус', raw: [{ 'N п/п': '1' }],
    },
    { name: 'Полка', materialKey: 'unknown', quantity: 1, areaM2: 0.5 },
    'мусор',
  ],
};

describe('bazis saw order document', () => {
  it('reads every known field of a part and keeps the unknown ones', () => {
    const [side, shelf] = toPartRows(document);
    expect(toPartRows(document)).toHaveLength(2);
    expect(side).toMatchObject({
      position: '14', name: 'Бок левый', materialName: 'ЛДСП Белый', length: 2765, quantity: 2, edgeCount: 2,
      holesTotal: 48, sheets: '1, 2', labels: '5, 6', customProperties: 'Присадка: да', facingFront: '', facingBack: 'name: Пластик',
      other: 'joint: ус', machiningOther: 'futureCounter: 3',
    });
    expect(side!.edges.l1).toMatchObject({ name: 'Egger 0.8/19', thickness: 0.8 });
    expect(side!.edges.l2).toBeNull();
    expect(side!.machining.nonRectangular).toBe(true);
    expect(side!.raw).toEqual([{ 'N п/п': '1' }]);
    // A material the document does not describe is shown by its key; a part without machining has no hole count.
    expect(shelf).toMatchObject({ materialName: 'unknown', holesTotal: null, edgeCount: 0, sheets: '' });
  });

  it('survives a missing or broken document', () => {
    expect(toPartRows(null)).toEqual([]);
    expect(toPartRows({ parts: 'x' })).toEqual([]);
    expect(toSheetRows({ materials: [{ sheets: null }] })).toEqual([]);
  });

  it('lists the sheets of every material', () => {
    expect(toSheetRows(document)).toMatchObject([{ materialName: 'ЛДСП Белый', index: 0, count: 2, length: 2750, labels: '1, 2', freeAreas: '' }]);
  });

  it('filters by material and text and sums what is shown', () => {
    const rows = toPartRows(document);
    expect(filterParts(rows, 'm1', '')).toHaveLength(1);
    expect(filterParts(rows, null, 'полк')).toHaveLength(1);
    expect(filterParts(rows, 'm1', 'полк')).toHaveLength(0);
    expect(sumBy(rows, (row) => row.quantity)).toBe(3);
  });

  it('turns any value into text', () => {
    expect(plainText({ a: 1, b: [true, 'x'], c: null })).toBe('a: 1; b: да, x');
    expect(plainText(undefined)).toBe('');
  });
});

describe('several cuttings: what counts', () => {
  it('sums parts the way the agent does and leaves hidden materials out', async () => {
    const { activeMaterialKeys, ofActiveMaterials, partTotals } = await import('./bazisSawOrderDocument');
    const rows = toPartRows(document);
    // Бок: 2 шт., 48 отверстий, кромка 2765 мм на L1; полка: 1 шт. без обработки.
    expect(partTotals(rows)).toEqual({ partCount: 2, pieceCount: 3, partsAreaM2: 3.265, edgeLengthM: 5.53, holes: 96 });
    expect(partTotals([])).toEqual({ partCount: 0, pieceCount: 0, partsAreaM2: 0, edgeLengthM: 0, holes: 0 });
    expect([...activeMaterialKeys([{ materialKey: 'a' }, { materialKey: 'b', isActive: false }, { materialKey: null }])]).toEqual(['a']);
    const offcuts = [{ materialKey: 'a' }, { materialKey: 'b' }, { name: 'без материала' }];
    expect(ofActiveMaterials(offcuts, new Set(['b']))).toEqual([offcuts[0], offcuts[2]]);
    expect(ofActiveMaterials(offcuts, new Set())).toBe(offcuts);
  });
});

describe('compareValues', () => {
  it('sorts positions the natural way and keeps the empty ones last', () => {
    expect(['10', '2', null, '1'].sort(compareValues)).toEqual(['1', '2', '10', null]);
    expect([3, null, 1.5].sort(compareValues)).toEqual([1.5, 3, null]);
  });
});
