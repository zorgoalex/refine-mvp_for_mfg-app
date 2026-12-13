import { describe, expect, it } from 'vitest';
import { resolveCardColumn, resolveOrderColumn, type MdfCardColumnInput } from './mdf-ledger-columns';
import { cardHeld, manualStagesOnly } from './mdf-ledger-rounds';
import { parseMdfLedgerMode } from './mdf-ledger-mode';

const PACKED = 50;
const ISSUED = 90;
const base: MdfCardColumnInput = {
  kind: 'packet', hasProductionPositions: true, compositionComplete: true, memberRanks: [10, 10],
  thresholds: { packed: PACKED, issued: ISSUED }, cutConfirmed: false, manualColumn: null, episode: null, cardHeld: false,
};
const bathInput = (bath: MdfCardColumnInput['bath'], extra: Partial<MdfCardColumnInput> = {}): MdfCardColumnInput =>
  ({ ...base, kind: 'bath', bath, ...extra });

describe('resolveCardColumn', () => {
  it('packet: awaiting cut → parsed; confirmed by the ledger → completed; all issued → completed_laminated', () => {
    expect(resolveCardColumn(base).column).toBe('parsed');
    expect(resolveCardColumn({ ...base, cutConfirmed: true }).column).toBe('completed');
    expect(resolveCardColumn({ ...base, memberRanks: [ISSUED, ISSUED] }).column).toBe('completed_laminated');
  });

  it('A.11: a bath not ready shows its partial cut «1 / 2 (ожидает комплекта)»', () => {
    expect(resolveCardColumn(bathInput({ ready: false, laminated: false, cut: 1, required: 2 })))
      .toMatchObject({ column: 'baths', reason: 'awaiting_set', partial: { cut: 1, required: 2 } });
  });

  it('R4.7: bath lamination comes from its laminated balance, not from ranks', () => {
    expect(resolveCardColumn(bathInput({ ready: true, laminated: true, cut: 2, required: 2 })).column).toBe('baths_laminated');
    expect(resolveCardColumn(bathInput({ ready: true, laminated: false, cut: 2, required: 2 }, { memberRanks: [30, 30] })).column).toBe('baths_ready');
    expect(resolveCardColumn(bathInput({ ready: true, laminated: false, cut: 2, required: 2 }, { memberRanks: [PACKED, PACKED] })).column).toBe('completed_baths');
  });

  it('A.8: a manual `baths_ready` without the full set does not apply and expires', () => {
    expect(resolveCardColumn(bathInput({ ready: false, laminated: false, cut: 1, required: 2 }, { manualColumn: 'baths_ready' })))
      .toMatchObject({ column: 'baths', manualExpired: true });
    expect(resolveCardColumn(bathInput({ ready: true, laminated: false, cut: 2, required: 2 }, { manualColumn: 'baths_laminated' })))
      .toMatchObject({ column: 'baths_laminated', reason: 'manual' });
  });

  it('a manual column only promotes; an overtaken one expires and terminal facts stay', () => {
    expect(resolveCardColumn({ ...base, manualColumn: 'completed' })).toMatchObject({ column: 'completed', reason: 'manual' });
    expect(resolveCardColumn({ ...base, memberRanks: [ISSUED, ISSUED], manualColumn: 'completed' }))
      .toMatchObject({ column: 'completed_laminated', manualExpired: true });
    expect(resolveCardColumn({ ...base, manualColumn: 'baths' }).issues).toEqual(['INVALID_MANUAL_COLUMN']);
  });

  it('frozen card: the episode column while `cardHeld`; a stale episode is ignored and flagged', () => {
    const episode = { heldColumn: 'completed' as const, heldManualColumn: null };
    expect(resolveCardColumn({ ...base, episode, cardHeld: true, memberRanks: [ISSUED, ISSUED] })).toMatchObject({ column: 'completed', reason: 'held' });
    expect(resolveCardColumn({ ...base, episode: { ...episode, heldManualColumn: 'completed_laminated' }, cardHeld: true }).column).toBe('completed_laminated');
    expect(resolveCardColumn({ ...base, episode, cardHeld: false })).toMatchObject({ column: 'parsed', staleEpisode: true });
    expect(resolveCardColumn({ ...base, episode: { heldColumn: 'baths_ready', heldManualColumn: null }, cardHeld: true }).issues)
      .toEqual(['INVALID_HELD_COLUMN']);
  });

  it('a card without production positions is a visual card, not a broken composition', () => {
    expect(resolveCardColumn({ ...base, hasProductionPositions: false, memberRanks: [], compositionComplete: false }))
      .toMatchObject({ column: 'parsed', reason: 'no_production_positions' });
    expect(resolveCardColumn({ ...base, hasProductionPositions: false, memberRanks: [], manualColumn: 'completed' }).column).toBe('completed');
  });

  it('blocks an incomplete composition and a missing threshold', () => {
    expect(resolveCardColumn({ ...base, compositionComplete: false }).issues).toEqual(['INCOMPLETE_COMPOSITION']);
    expect(resolveCardColumn({ ...base, thresholds: { packed: null, issued: ISSUED } }).issues).toEqual(['STAGE_THRESHOLDS_MISSING']);
    expect(resolveCardColumn({ ...base, kind: 'bath' }).issues).toEqual(['ALLOCATION_BASELINE_UNKNOWN']);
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

  it('agy 1: «Переделка» stays in orders; other statuses follow coverage; the detail stage counts on display (A.12)', () => {
    const full = { required: 2, displayRemaining: 0 };
    expect(resolveOrderColumn({ statusName: 'Переделка', hasOpenRound: true, coverage: full })).toBe('orders');
    expect(resolveOrderColumn({ statusName: 'Новый', hasOpenRound: false, coverage: full })).toBe('orders_ready');
    expect(resolveOrderColumn({ statusName: 'Новый', hasOpenRound: true, coverage: full })).toBe('orders');
    expect(resolveOrderColumn({ statusName: 'Новый', hasOpenRound: false, coverage: { required: 2, displayRemaining: 1 } })).toBe('orders');
    expect(resolveOrderColumn({ statusName: 'Новый', hasOpenRound: false, coverage: { required: 0, displayRemaining: 0 } })).toBe('orders');
    expect(resolveOrderColumn({ statusName: 'Выдан', hasOpenRound: false, coverage: null })).toBeNull();
  });
});

describe('round predicates and mode', () => {
  it('cardHeld is live: any non-detached position in an open round', () => {
    expect(cardHeld([{ detailId: 1, productionRound: 2, inOpenRound: true, detached: false }])).toBe(true);
    expect(cardHeld([{ detailId: 1, productionRound: 2, inOpenRound: true, detached: true }])).toBe(false);
    expect(cardHeld([{ detailId: 1, productionRound: 2, inOpenRound: false, detached: false }])).toBe(false);
    expect(manualStagesOnly({ productionRound: 2 })).toBe(true);
    expect(manualStagesOnly({ productionRound: 1 })).toBe(false);
  });

  it('mode is fail-closed: unknown or missing reads as read_only', () => {
    expect(parseMdfLedgerMode('shadow')).toBe('shadow');
    expect(parseMdfLedgerMode(undefined)).toBe('read_only');
    expect(parseMdfLedgerMode('ACTIVE')).toBe('read_only');
  });
});
