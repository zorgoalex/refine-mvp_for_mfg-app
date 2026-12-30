import { describe, expect, it } from 'vitest';
import { classifyMdfDetail } from './mdf-ledger-classification';

describe('MDF classification (one source)', () => {
  it('detail: the sheet type wins over the material name', () => {
    expect(classifyMdfDetail('МДФ 16', 'ЛДСП белый')).toBe(true);
    expect(classifyMdfDetail('ЛДСП 16', 'МДФ')).toBe(false);
    expect(classifyMdfDetail(null, 'MDF 19мм')).toBe(true);
    expect(classifyMdfDetail(null, null)).toBe(false);
    expect(classifyMdfDetail('МДФ/ХДФ', null)).toBe(false);
  });
});
