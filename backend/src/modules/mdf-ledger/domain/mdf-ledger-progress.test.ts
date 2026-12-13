import { describe, expect, it } from 'vitest';
import { applyConfirmation, applyFalsePositive, applyRevocation, type MdfConfirmationInput } from './mdf-ledger-progress';
import { balance } from './mdf-ledger.test-helpers';
import type { MdfLedgerBalance } from './mdf-ledger-types';

const membership = { open: true, generation: 1, balanceGeneration: 1 };
const confirm = (rows: MdfLedgerBalance[], asserted: number, extra: Partial<MdfConfirmationInput> = {}) =>
  applyConfirmation({ rows, membership, asserted, registeredRound: null, cardIsRework: false, ...extra });

/** Apply a confirmation result to an in-memory card × position (what the executor of stage 4 does). */
function applied(rows: MdfLedgerBalance[], result: ReturnType<typeof applyConfirmation>): MdfLedgerBalance[] {
  if (result.kind !== 'increment') return rows;
  const target = rows.find((r) => r.roundId === result.target.roundId && r.isRework === result.target.isRework);
  if (target) return rows.map((r) => (r === target ? { ...r, doneQty: result.newDone } : r));
  return [...rows, balance({ detailId: 1, doneQty: result.newDone, ...result.target })];
}
const done = (rows: MdfLedgerBalance[], roundId: number | null) => rows.filter((r) => r.roundId === roundId && !r.isRework)
  .reduce((s, r) => s + r.doneQty, 0);

describe('applyConfirmation', () => {
  it('A.3: manual move and 👍 of the same file, both orders → one balance of 1', () => {
    let rows: MdfLedgerBalance[] = [];
    rows = applied(rows, confirm(rows, 1));
    expect(confirm(rows, 1)).toMatchObject({ kind: 'noop', reason: 'ALREADY_COVERED' });
    expect(done(rows, null)).toBe(1);
  });

  it('is idempotent: the same evidence twice adds nothing', () => {
    const rows = applied([], confirm([], 5));
    expect(confirm(rows, 5).kind).toBe('noop');
    expect(confirm(rows, 3).kind).toBe('noop');
  });

  it('refuses a closed membership generation and rows outside the open one', () => {
    expect(applyConfirmation({ rows: [], membership: { ...membership, open: false }, asserted: 1, registeredRound: null, cardIsRework: false }))
      .toEqual({ kind: 'refused', reason: 'MEMBERSHIP_CLOSED' });
    expect(() => confirm([balance({ detailId: 1, doneQty: 1, membershipGeneration: 2 })], 2)).toThrow('MDF_ROWS_OUTSIDE_GENERATION');
  });

  it('evidence of an earlier balance generation adds nothing (late 👍 after a return)', () => {
    expect(applyConfirmation({ rows: [], membership: { open: true, generation: 1, balanceGeneration: 2 }, asserted: 5,
      registeredRound: null, cardIsRework: false, evidenceBalanceGeneration: 1 })).toMatchObject({ kind: 'noop', reason: 'STALE_GENERATION' });
  });

  it('A.4: set 10 → return → confirm 10 → balance 10 (new generation); growth 10 → 12 without confirmation stays 10', () => {
    let rows = applied([], confirm([], 10));
    const revoked = applyRevocation(rows, new Set());
    rows = rows.map((r) => ({ ...r, doneQty: revoked.find((c) => c.progressId === r.progressId)?.newDone ?? r.doneQty }));
    expect(done(rows, null)).toBe(0);
    rows = applied(rows, applyConfirmation({ rows, membership: { ...membership, balanceGeneration: 2 }, asserted: 10,
      registeredRound: null, cardIsRework: false, evidenceBalanceGeneration: 2 }));
    expect(done(rows, null)).toBe(10);
  });

  it('A.7: ordinary 10 → round R2 → 12 → 276 → «подтвердить заново» → ordinary 10, R2 = 2; R3 12→13 → false_positive → ordinary 11', () => {
    let rows = applied([], confirm([], 10));
    rows = applied(rows, confirm(rows, 12, { registeredRound: { roundId: 2, status: 'open' } }));
    expect([done(rows, null), done(rows, 2)]).toEqual([10, 2]);
    // R2 closed by 276; «подтвердить заново» = return of the card, then confirmation of 12.
    const revoked = applyRevocation(rows, new Set());
    rows = rows.map((r) => ({ ...r, doneQty: revoked.find((c) => c.progressId === r.progressId)?.newDone ?? r.doneQty }));
    expect([done(rows, null), done(rows, 2)]).toEqual([0, 2]);
    rows = applied(rows, confirm(rows, 12));
    expect([done(rows, null), done(rows, 2)]).toEqual([10, 2]);
    rows = applied(rows, confirm(rows, 13, { registeredRound: { roundId: 3, status: 'open' } }));
    expect(done(rows, 3)).toBe(1);
    const [merge] = applyFalsePositive(rows, 3);
    expect(merge).toMatchObject({ from: [{ previousDone: 1, newDone: 0 }], into: { previousDone: 10, newDone: 11 } });
  });

  it('R2.6: delayed 👍 keeps the round it was registered in — open, 276-closed, false positive, no round', () => {
    const base = applied([], confirm([], 10));
    expect(confirm(base, 12, { registeredRound: { roundId: 2, status: 'open' } })).toMatchObject({ target: { roundId: 2 } });
    expect(confirm(base, 12, { registeredRound: { roundId: 2, status: 'closed_276' } })).toMatchObject({ target: { roundId: 2 } });
    expect(confirm(base, 12, { registeredRound: { roundId: 2, status: 'false_positive' } })).toMatchObject({ target: { roundId: null }, newDone: 12 });
    expect(confirm(base, 12)).toMatchObject({ target: { roundId: null }, delta: 2 });
  });

  it('a rework file always goes to its rework row, which never merges on false_positive', () => {
    const result = confirm([], 4, { cardIsRework: true, registeredRound: { roundId: 2, status: 'open' } });
    expect(result).toMatchObject({ target: { roundId: 2, isRework: true }, newDone: 4 });
    expect(applyFalsePositive([balance({ detailId: 1, doneQty: 4, roundId: 2, isRework: true })], 2)).toEqual([]);
  });

  it('revocation keeps normally closed rounds and zeroes ordinary and open-round rows', () => {
    const rows = [balance({ detailId: 1, doneQty: 10 }), balance({ detailId: 1, doneQty: 2, roundId: 2 }), balance({ detailId: 1, doneQty: 1, roundId: 3 })];
    expect(applyRevocation(rows, new Set([3])).map((c) => c.previousDone)).toEqual([10, 1]);
  });

  it('R2.4: confirm 5 → position leaves → re-included (generation 2) → confirm 5 → 5 in the new generation', () => {
    const generation2 = { open: true, generation: 2, balanceGeneration: 1 };
    const result = applyConfirmation({ rows: [], membership: generation2, asserted: 5, registeredRound: null, cardIsRework: false });
    expect(result).toMatchObject({ kind: 'increment', delta: 5, newDone: 5 });
  });

  it('rejects fractional or negative quantities', () => {
    expect(() => confirm([], 1.5)).toThrow('INVALID_MDF_QUANTITY');
    expect(() => confirm([], -1)).toThrow('INVALID_MDF_QUANTITY');
  });
  it('agy 6: a return and a false positive never touch a closed membership generation', () => {
    const closed = balance({ detailId: 1, doneQty: 5, membershipOpen: false });
    const open = balance({ detailId: 1, doneQty: 5, membershipGeneration: 2 });
    expect(applyRevocation([closed, open], new Set()).map((c) => c.progressId)).toEqual([open.progressId]);
    expect(applyFalsePositive([balance({ detailId: 1, doneQty: 2, roundId: 3, membershipOpen: false })], 3)).toEqual([]);
  });

  it('agy 11: rows of different stages or scopes of one card are refused', () => {
    expect(() => confirm([balance({ detailId: 1, doneQty: 1 }), balance({ detailId: 1, doneQty: 1, stage: 'laminated' })], 3))
      .toThrow('MDF_ROWS_NOT_ONE_POSITION_STAGE');
  });
  it('Codex 7: a delayed signal of a membership generation the position has left adds nothing', () => {
    expect(applyConfirmation({ rows: [], membership: { open: true, generation: 2, balanceGeneration: 1 }, asserted: 5,
      registeredRound: null, cardIsRework: false, evidenceMembershipGeneration: 1, evidenceBalanceGeneration: 1 }))
      .toMatchObject({ kind: 'noop', reason: 'STALE_GENERATION' });
  });
});
