import { describe, expect, it } from 'vitest';
import { resolveCardColumn, resolveOrderColumn, type MdfCardColumnInput } from './mdf-ledger-columns';
import { parseMdfLedgerMode } from './mdf-ledger-mode';

const PACKED = 50;
const ISSUED = 90;
const base: MdfCardColumnInput = {
  kind: 'packet', hasProductionPositions: true, compositionComplete: true, memberRanks: [10, 10],
  thresholds: { packed: PACKED, issued: ISSUED }, cutConfirmed: false, manualColumn: null, held: null,
};
const bathInput = (bath: MdfCardColumnInput['bath'], extra: Partial<MdfCardColumnInput> = {}): MdfCardColumnInput =>
  ({ ...base, kind: 'bath', bath, ...extra });
const blocked = { column: null, reason: 'blocked' };

describe('resolveCardColumn', () => {
  it('packet: awaiting cut → parsed; confirmed by the ledger → completed; all issued → completed_laminated', () => {
    expect(resolveCardColumn(base).column).toBe('parsed');
    expect(resolveCardColumn({ ...base, cutConfirmed: true }).column).toBe('completed');
    expect(resolveCardColumn({ ...base, memberRanks: [ISSUED, ISSUED] }).column).toBe('completed_laminated');
  });

  it('a bath not ready awaits its set', () => {
    expect(resolveCardColumn(bathInput({ ready: false, laminated: false }))).toEqual({ column: 'baths', reason: 'awaiting_set' });
  });

  it('bath lamination comes from its laminated rows, not from ranks', () => {
    expect(resolveCardColumn(bathInput({ ready: true, laminated: true })).column).toBe('baths_laminated');
    expect(resolveCardColumn(bathInput({ ready: true, laminated: false }, { memberRanks: [30, 30] })).column).toBe('baths_ready');
    expect(resolveCardColumn(bathInput({ ready: true, laminated: false }, { memberRanks: [PACKED, PACKED] })).column).toBe('completed_baths');
  });

  it('a manual `baths_ready` without the full set does not apply', () => {
    expect(resolveCardColumn(bathInput({ ready: false, laminated: false }, { manualColumn: 'baths_ready' })))
      .toEqual({ column: 'baths', reason: 'awaiting_set' });
    expect(resolveCardColumn(bathInput({ ready: true, laminated: false }, { manualColumn: 'baths_laminated' })))
      .toMatchObject({ column: 'baths_laminated', reason: 'manual' });
  });

  it('a manual column only promotes; an overtaken one does not apply and terminal facts stay', () => {
    expect(resolveCardColumn({ ...base, manualColumn: 'completed' })).toMatchObject({ column: 'completed', reason: 'manual' });
    expect(resolveCardColumn({ ...base, memberRanks: [ISSUED, ISSUED], manualColumn: 'completed' }))
      .toEqual({ column: 'completed_laminated', reason: 'all_issued' });
    expect(resolveCardColumn({ ...base, manualColumn: 'baths' })).toEqual(blocked);
  });

  it('a held card: the column it froze in, or the one it was moved to during the hold', () => {
    const issued = { ...base, memberRanks: [ISSUED, ISSUED] };
    expect(resolveCardColumn({ ...issued, held: { column: 'completed', manualColumn: null } })).toMatchObject({ column: 'completed', reason: 'held' });
    expect(resolveCardColumn({ ...base, held: { column: 'completed', manualColumn: 'completed_laminated' } }).column).toBe('completed_laminated');
    expect(resolveCardColumn({ ...base, held: { column: 'baths_ready', manualColumn: null } })).toEqual(blocked);
  });

  it('a card without production positions is a visual card, not a broken composition', () => {
    expect(resolveCardColumn({ ...base, hasProductionPositions: false, memberRanks: [], compositionComplete: false }))
      .toMatchObject({ column: 'parsed', reason: 'no_production_positions' });
    expect(resolveCardColumn({ ...base, hasProductionPositions: false, memberRanks: [], manualColumn: 'completed' }).column).toBe('completed');
  });

  it('blocks an incomplete composition and a missing threshold', () => {
    expect(resolveCardColumn({ ...base, compositionComplete: false })).toEqual(blocked);
    expect(resolveCardColumn({ ...base, thresholds: { packed: null, issued: ISSUED } })).toEqual(blocked);
    expect(resolveCardColumn({ ...base, kind: 'bath' })).toEqual(blocked);
  });
});

describe('resolveOrderColumn', () => {
  const partial = { required: 2, displayRemaining: 1 };
  it('issued and finished → orders_issued; an open round keeps a ready order out of orders_ready', () => {
    expect(resolveOrderColumn({ statusName: 'Выдан', hasOpenRound: true, coverage: partial })).toBe('orders_issued');
    expect(resolveOrderColumn({ statusName: 'Завершён', hasOpenRound: false, coverage: partial })).toBe('orders_issued');
    expect(resolveOrderColumn({ statusName: 'Готов к выдаче', hasOpenRound: false, coverage: partial })).toBe('orders_ready');
    expect(resolveOrderColumn({ statusName: 'Готов', hasOpenRound: true, coverage: partial })).toBe('orders');
    expect(resolveOrderColumn({ statusName: 'В производстве', hasOpenRound: false, coverage: partial })).toBe('orders');
    expect(resolveOrderColumn({ statusName: 'Новый', hasOpenRound: true, coverage: null })).toBeNull();
  });

  it('«Переделка» stays in orders; other statuses follow coverage; the detail stage counts on display', () => {
    const full = { required: 2, displayRemaining: 0 };
    expect(resolveOrderColumn({ statusName: 'Переделка', hasOpenRound: true, coverage: full })).toBe('orders');
    expect(resolveOrderColumn({ statusName: 'Новый', hasOpenRound: false, coverage: full })).toBe('orders_ready');
    expect(resolveOrderColumn({ statusName: 'Новый', hasOpenRound: true, coverage: full })).toBe('orders');
    expect(resolveOrderColumn({ statusName: 'Новый', hasOpenRound: false, coverage: { required: 2, displayRemaining: 1 } })).toBe('orders');
    expect(resolveOrderColumn({ statusName: 'Новый', hasOpenRound: false, coverage: { required: 0, displayRemaining: 0 } })).toBe('orders');
    expect(resolveOrderColumn({ statusName: 'Выдан', hasOpenRound: false, coverage: null })).toBeNull();
  });
});

describe('mode', () => {
  it('mode is fail-closed: unknown or missing reads as read_only', () => {
    expect(parseMdfLedgerMode('shadow')).toBe('shadow');
    expect(parseMdfLedgerMode(undefined)).toBe('read_only');
    expect(parseMdfLedgerMode('ACTIVE')).toBe('read_only');
  });
});
