import { describe, expect, it } from 'vitest';
import { orderBarNeedsTwoRows, orderBarQuickFits, shortOrderMaterialName, shortOrderMaterials } from './orderBarModel';

describe('order bar: short material names', () => {
  it('shortens a plain board to its kind and thickness', () => {
    expect(shortOrderMaterialName('МДФ 16 мм')).toBe('МДФ-16');
    expect(shortOrderMaterialName('МДФ 18мм')).toBe('МДФ-18');
    expect(shortOrderMaterialName('MDF 16')).toBe('MDF-16');
    expect(shortOrderMaterialName('ХДФ 3,2 мм')).toBe('ХДФ-3,2');
  });

  it('keeps what makes a material different', () => {
    expect(shortOrderMaterialName('ЛДСП Egger  W980 16 мм')).toBe('ЛДСП Egger W980 16 мм');
    expect(shortOrderMaterialName('МДФ черновой 16мм')).toBe('МДФ черновой 16мм');
  });

  it('lists each material once', () => {
    expect(shortOrderMaterials(['МДФ 16 мм', 'МДФ 18 мм', 'МДФ 16мм', ' '])).toBe('МДФ-16, МДФ-18');
  });
});

describe('order bar: rows', () => {
  it('takes the second row only when the items do not fit', () => {
    expect(orderBarNeedsTwoRows([100, 200, 300], 10, 620)).toBe(false);
    expect(orderBarNeedsTwoRows([100, 200, 300], 10, 619)).toBe(true);
    expect(orderBarNeedsTwoRows([100, 0, 300], 10, 410)).toBe(false);
  });
});

describe('orderBarQuickFits', () => {
  it('shows the quick buttons only in the room left by one row', () => {
    expect(orderBarQuickFits([[100, 200], [300]], 10, 920, 300, false)).toBe(true);
    expect(orderBarQuickFits([[100, 200], [300]], 10, 919, 300, false)).toBe(false);
  });

  it('with two rows, the longer row decides', () => {
    expect(orderBarQuickFits([[100, 200], [400]], 10, 700, 300, true)).toBe(true);
    expect(orderBarQuickFits([[100, 200], [400]], 10, 699, 300, true)).toBe(false);
  });

  it('has nothing to show without the buttons', () => {
    expect(orderBarQuickFits([[100]], 10, 900, 0, false)).toBe(false);
  });
});
