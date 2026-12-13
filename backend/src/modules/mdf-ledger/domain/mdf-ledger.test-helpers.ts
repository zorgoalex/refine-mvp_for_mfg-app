import type { MdfBathSnapshot, MdfLedgerAllocation, MdfLedgerBalance } from './mdf-ledger-types';

let nextProgressId = 1000;

/** An ordinary open cut balance of a packet card; override what the example needs. */
export function balance(fields: Partial<MdfLedgerBalance> & Pick<MdfLedgerBalance, 'detailId' | 'doneQty'>): MdfLedgerBalance {
  return {
    progressId: nextProgressId++, cardKind: 'packet', cardId: 'P', orderId: 1, scope: 'position',
    membershipGeneration: 1, membershipOpen: true, stage: 'cut', roundId: null, isRework: false, ...fields,
  };
}

export function bath(bathId: string, createdAt: string, items: Array<[detailId: number, quantity: number, orderId?: number, orderOpen?: boolean]>,
  fields: Partial<MdfBathSnapshot> = {}): MdfBathSnapshot {
  return {
    bathId, createdAt, complete: true, frozen: false, autoReserveBlocked: false,
    items: items.map(([detailId, quantity, orderId = 1, orderOpen = true]) => ({ detailId, quantity, orderId, orderOpen })),
    ...fields,
  };
}

export function allocation(fields: Partial<MdfLedgerAllocation> & Pick<MdfLedgerAllocation, 'allocationId' | 'progressId' | 'detailId' | 'bathId' | 'qty'>): MdfLedgerAllocation {
  return { orderId: 1, state: 'reserved', ...fields };
}

export const none = new Set<number>();

// Packet classification fixtures: run through the TS predicate and through the generated SQL.
export const PACKET_FIXTURES: Array<{ name: string; args: [string | null, string | null, string | null, string[]]; mdf: boolean }> = [
  { name: 'MDF header, neutral program', args: ['МДФ 16мм', 'job_16.nc', 'k1', []], mdf: true },
  { name: 'R2.1 7 → 0: MDF header, plywood program', args: ['МДФ 16мм', 'fanera_18.nc', 'k1', []], mdf: false },
  { name: 'R4.2: the same file with an LDSP header', args: ['ЛДСП 16мм', 'job_16.nc', 'k1', []], mdf: false },
  { name: 'non-MDF marker in a comment', args: ['MDF 19', 'job.nc', 'k2', ['лист ХДФ']], mdf: false },
  { name: 'non-MDF marker in the external key', args: ['MDF 19', 'job.nc', 'dsp-17', []], mdf: false },
  { name: 'empty header', args: [null, 'mdf.nc', null, []], mdf: false },
];
