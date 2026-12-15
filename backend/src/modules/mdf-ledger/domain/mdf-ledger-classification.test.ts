import { describe, expect, it } from 'vitest';
import { classifyMdfBazisRow, classifyMdfDetail, classifyMdfPacket, classifyMdfPacketItem } from './mdf-ledger-classification';
import { PACKET_FIXTURES } from './mdf-ledger.test-helpers';

describe('MDF classification (one source)', () => {
  it.each(PACKET_FIXTURES)('packet: $name', ({ args, mdf }) => {
    expect(classifyMdfPacket(...args)).toBe(mdf);
  });

  it('detail: the sheet type wins over the material name', () => {
    expect(classifyMdfDetail('МДФ 16', 'ЛДСП белый')).toBe(true);
    expect(classifyMdfDetail('ЛДСП 16', 'МДФ')).toBe(false);
    expect(classifyMdfDetail(null, 'MDF 19мм')).toBe(true);
    expect(classifyMdfDetail(null, null)).toBe(false);
    expect(classifyMdfPacketItem('МДФ/ХДФ', null)).toBe(false);
  });

  it('Bazis row: a typed HDF row is never MDF', () => {
    expect(classifyMdfBazisRow('МДФ 16', false)).toBe(true);
    expect(classifyMdfBazisRow('МДФ 16', true)).toBe(false);
    expect(classifyMdfBazisRow('ДВП 3', false)).toBe(false);
  });
});
