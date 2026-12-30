import { describe, expect, it } from 'vitest';
import { cardKey, type ShadowBathProof, type ShadowCardProof, type ShadowProofs } from './mdf-ledger-shadow-facts';
import { shadowProgressRows } from './mdf-ledger-shadow-rows';
import type { ShadowDetail, ShadowPacket, ShadowSnapshot, ShadowStep } from './mdf-ledger-shadow-types';
import { row } from './mdf-ledger.test-helpers';
import { detailTotals, type MdfProgressRow } from './mdf-ledger-types';

const detail = (detailId: number, fields: Partial<ShadowDetail> = {}): ShadowDetail => ({
  detailId, orderId: 1, orderOpen: true, quantity: 10, stageRank: 10, laminatedBy: null, fingerprint: 'f', mdf: true, rounds: [], ...fields,
});
const packet: ShadowPacket = { packetId: 'P', sourceVersion: 1, createdAt: '2026-12-01T00:00:00Z', rework: false,
  items: [{ detailId: 1, quantity: 12 }], unresolvedCount: 0, wholeOrderIds: [], completed: true, returned: false, versions: [] };
const snapshot = (fields: Partial<ShadowSnapshot> = {}): ShadowSnapshot => ({
  snapshotAt: '2026-12-16T00:00:00Z', details: new Map([[1, detail(1)]]), packets: [packet], bazisSets: [], baths: [], manualMoves: [], facts: [],
  thresholds: { packed: 50, laminated: 30, issued: 90 }, ...fields,
});
const step = (qty: number, day: number, source: ShadowStep['source'] = 'auto'): ShadowStep =>
  ({ qty, factId: `f${day}`, at: `2026-12-${String(day).padStart(2, '0')}T00:00:00Z`, source });
const proven = (steps: ShadowStep[], fields: Partial<ShadowCardProof> = {}): ShadowProofs => ({
  cards: new Map([[cardKey('packet', 'P'), { confirmed: new Map([[1, { qty: Math.max(...steps.map((s) => s.qty)), factId: 'f', at: 'x', steps }]]),
    unprovable: false, ...fields }]]),
  baths: new Map(),
});
const rowsOf = (proofs: ShadowProofs, fields: Partial<ShadowSnapshot> = {}, stored: MdfProgressRow[] = []) =>
  shadowProgressRows({ snapshot: snapshot(fields), proofs, stored });
const supply = (rows: MdfProgressRow[]) => detailTotals(rows).get(1)?.cut ?? 0;

// The round is open 4–6 December.
const round = (closeReason: string | null) => new Map([[1, detail(1, { rounds: [{ roundId: 2, addedAt: '2026-12-04T00:00:00Z',
  closedAt: closeReason ? '2026-12-06T00:00:00Z' : null, closeReason }] })]]);

describe('shadowProgressRows: cut', () => {
  it('the proven quantity is the row, whatever the composition is now', () => {
    expect(rowsOf(proven([step(10, 1)]))).toEqual([row({ detailId: 1, qty: 10 })]);
  });

  it('a position of another material gets no row', () => {
    expect(rowsOf(proven([step(10, 1)]), { details: new Map([[1, detail(1, { mdf: false })]]) })).toEqual([]);
  });

  it('a second proof of the same work adds nothing', () => {
    expect(rowsOf(proven([step(10, 1, 'manual'), step(10, 2)]))).toEqual([row({ detailId: 1, qty: 10 })]);
  });

  it('each increment goes to the round of its moment', () => {
    const steps = [step(10, 1), step(12, 5)];
    expect(rowsOf(proven(steps), { details: round('ready') })).toEqual([row({ detailId: 1, qty: 10 }), row({ detailId: 1, qty: 2, roundId: 2 })]);
    expect(rowsOf(proven(steps), { details: round(null) })).toEqual([row({ detailId: 1, qty: 10 }), row({ detailId: 1, qty: 2, roundId: 2 })]);
    expect(rowsOf(proven(steps), { details: round('false_positive') })).toEqual([row({ detailId: 1, qty: 12 })]);
  });

  it('round work is not supply unless the round was a false positive', () => {
    const steps = [step(5, 1), step(7, 5)];
    expect(supply(rowsOf(proven(steps), { details: round(null) }))).toBe(5);
    expect(supply(rowsOf(proven(steps), { details: round('ready') }))).toBe(5);
    expect(supply(rowsOf(proven(steps), { details: round('false_positive') }))).toBe(7);
  });

  it('a step kept from a closed round after a revocation gives only the round row', () => {
    expect(rowsOf(proven([step(2, 5)]), { details: round('ready') })).toEqual([row({ detailId: 1, qty: 2, roundId: 2 })]);
  });

  it('a rework file is never supply: without a round, in one, or in a false positive', () => {
    const packets = [{ ...packet, rework: true }];
    expect(rowsOf(proven([step(3, 1)]), { packets })).toEqual([row({ detailId: 1, qty: 3, kind: 'cut_rework' })]);
    for (const reason of [null, 'ready', 'false_positive']) {
      const rows = rowsOf(proven([step(3, 5)]), { packets, details: round(reason) });
      expect(rows).toEqual([row({ detailId: 1, qty: 3, kind: 'cut_rework', roundId: 2 })]);
      expect(supply(rows)).toBe(0);
    }
  });

  it('a «весь заказ» declaration is its own row', () => {
    expect(rowsOf(proven([step(2, 1)], { wholeOrder: new Map([[1, 10]]) })))
      .toEqual([row({ detailId: 1, qty: 2 }), row({ detailId: 1, qty: 10, kind: 'cut_whole_order' })]);
  });

  it('a detail that does not exist any more has no rows', () => {
    expect(rowsOf(proven([step(2, 1)], { wholeOrder: new Map([[1, 10]]) }), { details: new Map() })).toEqual([]);
  });
});

describe('shadowProgressRows: lamination', () => {
  const bath = { bathId: '7', createdAt: '2026-12-01T00:00:00Z', complete: true,
    items: [{ detailId: 1, orderId: 1, quantity: 2 }, { detailId: 2, orderId: 2, quantity: 3 }] };
  const details = new Map([[1, detail(1)], [2, detail(2, { orderId: 2, orderOpen: false })]]);
  const laminated = (detailId: number, qty: number) => row({ cardKind: 'bath', cardId: '7', kind: 'laminated', detailId, qty });
  const none: ShadowBathProof = { laminated: false, unprovable: false, withdrawn: false, autoReserveBlocked: false };
  const run = (proof: Partial<ShadowBathProof>, stored: MdfProgressRow[] = [], baths = [bath]) =>
    rowsOf({ cards: new Map(), baths: new Map([['7', { ...none, ...proof }]]) }, { details, baths, packets: [] }, stored);

  it('a laminated bath laminates its whole set, the pieces of an issued co-owner too', () => {
    expect(run({ laminated: true })).toEqual([laminated(1, 2), laminated(2, 3)]);
  });

  it('a recorded lamination stays until it is withdrawn', () => {
    const stored = [laminated(1, 2)];
    expect(run({}, stored)).toEqual(stored);
    expect(run({ withdrawn: true }, stored)).toEqual([]);
  });

  it('an unverified lamination writes nothing new and keeps what is recorded', () => {
    expect(run({ laminated: true, unprovable: true })).toEqual([]);
    expect(run({ laminated: true, unprovable: true }, [laminated(1, 1)])).toEqual([laminated(1, 1)]);
  });

  it('a bath no longer on the board keeps its recorded lamination until it is withdrawn', () => {
    const stored = [laminated(1, 2)];
    expect(run({}, stored, [])).toEqual(stored);
    expect(run({ withdrawn: true }, stored, [])).toEqual([]);
  });
});
