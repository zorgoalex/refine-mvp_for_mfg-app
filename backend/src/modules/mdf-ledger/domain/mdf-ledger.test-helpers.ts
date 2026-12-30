import type { MdfProgressRow } from './mdf-ledger-types';

/** Ordinary cut work of a packet card; override what the example needs. */
export function row(fields: Partial<MdfProgressRow> & Pick<MdfProgressRow, 'detailId' | 'qty'>): MdfProgressRow {
  return { cardKind: 'packet', cardId: 'P', kind: 'cut', roundId: null, ...fields };
}

// Packet classification fixtures: run through the generated SQL.
export const PACKET_FIXTURES: Array<{ name: string; args: [string | null, string | null, string | null, string[]]; mdf: boolean }> = [
  { name: 'MDF header, neutral program', args: ['МДФ 16мм', 'job_16.nc', 'k1', []], mdf: true },
  { name: 'MDF header, plywood program', args: ['МДФ 16мм', 'fanera_18.nc', 'k1', []], mdf: false },
  { name: 'the same file with an LDSP header', args: ['ЛДСП 16мм', 'job_16.nc', 'k1', []], mdf: false },
  { name: 'non-MDF marker in a comment', args: ['MDF 19', 'job.nc', 'k2', ['лист ХДФ']], mdf: false },
  { name: 'non-MDF marker in the external key', args: ['MDF 19', 'job.nc', 'dsp-17', []], mdf: false },
  { name: 'empty header', args: [null, 'mdf.nc', null, []], mdf: false },
];
