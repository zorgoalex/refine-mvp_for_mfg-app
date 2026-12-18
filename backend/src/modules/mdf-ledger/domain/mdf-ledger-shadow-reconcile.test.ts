import { describe, expect, it } from 'vitest';
import type { ShadowCardProof } from './mdf-ledger-shadow-facts';
import { reconcileShadowComponent, roundAt, type ShadowMembership, type ShadowReconcileInput } from './mdf-ledger-shadow-reconcile';
import type { ShadowDetail } from './mdf-ledger-shadow-types';
import { balance } from './mdf-ledger.test-helpers';

const detail = (fields: Partial<ShadowDetail> = {}): ShadowDetail => ({
  detailId: 1, orderId: 1, orderOpen: true, quantity: 10, stageRank: 10, laminatedBy: null, fingerprint: 'f', mdf: true, rounds: [], ...fields,
});
const proof = (qty: number, at = '2026-12-05T00:00:00Z', fields: Partial<ShadowCardProof> = {}): ShadowCardProof => ({
  confirmed: new Map(qty > 0 ? [[1, { qty, factId: 'f1', at, steps: [{ qty, factId: 'f1', at, source: 'auto' as const }] }]] : []),
  revoked: new Map(), unprovable: false, ...fields,
});
const steps = (...list: Array<[number, string]>): ShadowCardProof => ({ revoked: new Map(), unprovable: false,
  confirmed: new Map([[1, { qty: list[list.length - 1]![0], factId: 'f', at: list[list.length - 1]![1],
    steps: list.map(([qty, at], i) => ({ qty, factId: `f${i}`, at, source: 'auto' as const })) }]]) });
const membership = (fields: Partial<ShadowMembership> = {}): ShadowMembership => ({
  cardKind: 'packet', cardId: 'P', detailId: 1, scope: 'position', generation: 1, orderId: 1, isRework: false, balanceGeneration: 1, ...fields,
});
const input = (fields: Partial<ShadowReconcileInput> = {}): ShadowReconcileInput => ({
  cards: [{ cardKind: 'packet', cardId: 'P', isRework: false, composition: new Map([[1, 10]]), proof: proof(10) }],
  details: new Map([[1, detail()]]), memberships: [], balances: [], owners: new Map(), ...fields,
});

describe('reconcileShadowComponent', () => {
  it('first sight: owner, membership generation 1, seeded balance with a unique evidence key', () => {
    const plan = reconcileShadowComponent(input());
    expect(plan.writes.map((w) => w.op)).toEqual(['owner', 'open_membership', 'progress']);
    expect(plan.writes[2]).toMatchObject({ op: 'progress', doneQty: 10, roundId: null,
      evidence: { kind: 'seed', originKey: 'shadow:packet:P:1:1:seed:f1', asserted: 10 } });
  });

  it('is idempotent: the same proof on the stored ledger writes nothing', () => {
    const stored = balance({ detailId: 1, doneQty: 10 });
    const plan = reconcileShadowComponent(input({ memberships: [membership()], owners: new Map([[1, 1]]),
      balances: [{ ...stored, cardId: 'P', cardKind: 'packet' }] }));
    expect(plan.writes).toEqual([]);
  });

  it('A.4 / 10 → 12 without confirmation: the proof stays 10, nothing grows', () => {
    const stored = { ...balance({ detailId: 1, doneQty: 10 }), cardId: 'P' };
    const plan = reconcileShadowComponent(input({ memberships: [membership()], owners: new Map([[1, 1]]), balances: [stored],
      cards: [{ cardKind: 'packet', cardId: 'P', isRework: false, composition: new Map([[1, 12]]), proof: proof(10) }] }));
    expect(plan.writes).toEqual([]);
  });

  it('a revocation zeroes the balance in a new balance generation; a later proof re-seeds it with a new key', () => {
    const stored = { ...balance({ detailId: 1, doneQty: 10 }), cardId: 'P' };
    const revoked = proof(0, undefined, { revoked: new Map([[1, 'r1']]) });
    const plan = reconcileShadowComponent(input({ memberships: [membership()], owners: new Map([[1, 1]]), balances: [stored],
      cards: [{ cardKind: 'packet', cardId: 'P', isRework: false, composition: new Map([[1, 10]]), proof: revoked }] }));
    expect(plan.writes.map((w) => w.op)).toEqual(['bump_balance_generation', 'progress']);
    expect(plan.writes[1]).toMatchObject({ doneQty: 0, evidence: { kind: 'revoke', originKey: 'shadow:packet:P:1:2:revoke:r1' } });
  });

  it('R3.3 / A.7: a confirmation inside a round that closed normally before the run goes to the round row', () => {
    const stored = { ...balance({ detailId: 1, doneQty: 10 }), cardId: 'P' };
    const rounds = [{ roundId: 2, addedAt: '2026-12-04T00:00:00Z', closedAt: '2026-12-06T00:00:00Z', closeReason: 'ready' }];
    const plan = reconcileShadowComponent(input({ memberships: [membership()], owners: new Map([[1, 1]]), balances: [stored],
      details: new Map([[1, detail({ rounds })]]),
      cards: [{ cardKind: 'packet', cardId: 'P', isRework: false, composition: new Map([[1, 12]]), proof: proof(12, '2026-12-05T00:00:00Z') }] }));
    expect(plan.writes).toMatchObject([{ op: 'progress', roundId: 2, doneQty: 2 }]);
    // The same inside a round closed as a false positive merges into ordinary work.
    const fp = [{ ...rounds[0]!, closeReason: 'false_positive' }];
    const merged = reconcileShadowComponent(input({ memberships: [membership()], owners: new Map([[1, 1]]), balances: [stored],
      details: new Map([[1, detail({ rounds: fp })]]),
      cards: [{ cardKind: 'packet', cardId: 'P', isRework: false, composition: new Map([[1, 12]]), proof: proof(12, '2026-12-05T00:00:00Z') }] }));
    expect(merged.writes).toMatchObject([{ op: 'progress', roundId: null, doneQty: 12 }]);
  });

  it('a rework designation change closes the generation and opens the next one', () => {
    const plan = reconcileShadowComponent(input({ memberships: [membership()], owners: new Map([[1, 1]]),
      cards: [{ cardKind: 'packet', cardId: 'P', isRework: true, composition: new Map([[1, 10]]), proof: proof(10) }] }));
    expect(plan.writes.slice(0, 2)).toMatchObject([{ op: 'close_membership', reason: 'rework_changed' },
      { op: 'open_membership', m: { generation: 2, isRework: true } }]);
  });

  it('a position that left its card closes its generation; a moved detail gets an owner transfer', () => {
    const left = reconcileShadowComponent(input({ memberships: [membership(), membership({ detailId: 2 })], owners: new Map([[1, 1]]),
      balances: [{ ...balance({ detailId: 1, doneQty: 10 }), cardId: 'P' }] }));
    expect(left.writes).toMatchObject([{ op: 'close_membership', m: { detailId: 2 }, reason: 'left_card' }]);
    const moved = reconcileShadowComponent(input({ owners: new Map([[1, 9]]) }));
    expect(moved.writes[0]).toEqual({ op: 'owner', detailId: 1, orderId: 1, transfer: true });
  });

  it('codex r1-1: a round closed as a false positive after its increment was stored merges into ordinary work', () => {
    const rounds = [{ roundId: 2, addedAt: '2026-12-04T00:00:00Z', closedAt: '2026-12-10T00:00:00Z', closeReason: 'false_positive' }];
    const stored = [{ ...balance({ detailId: 1, doneQty: 10, progressId: 1 }), cardId: 'P' },
      { ...balance({ detailId: 1, doneQty: 2, progressId: 2, roundId: 2 }), cardId: 'P' }];
    const plan = reconcileShadowComponent(input({ memberships: [membership()], owners: new Map([[1, 1]]), balances: stored,
      details: new Map([[1, detail({ rounds })]]),
      cards: [{ cardKind: 'packet', cardId: 'P', isRework: false, composition: new Map([[1, 12]]), proof: proof(12, '2026-12-05T00:00:00Z') }] }));
    expect(plan.writes).toMatchObject([
      { op: 'progress', progressId: 2, doneQty: 0, evidence: { kind: 'transfer_out' } },
      { op: 'progress', progressId: 1, doneQty: 12, evidence: { kind: 'transfer_in' } }]);
  });

  it('codex r1-2: revocation keeps a normally closed round; the re-confirmation of 12 restores exactly 10 ordinary', () => {
    const rounds = [{ roundId: 2, addedAt: '2026-12-04T00:00:00Z', closedAt: '2026-12-06T00:00:00Z', closeReason: 'ready' }];
    const stored = [{ ...balance({ detailId: 1, doneQty: 10, progressId: 1 }), cardId: 'P' },
      { ...balance({ detailId: 1, doneQty: 2, progressId: 2, roundId: 2 }), cardId: 'P' }];
    const revoked = { ...proof(12, '2026-12-08T00:00:00Z'), revoked: new Map([[1, 'r1']]) };
    const plan = reconcileShadowComponent(input({ memberships: [membership()], owners: new Map([[1, 1]]), balances: stored,
      details: new Map([[1, detail({ rounds })]]),
      cards: [{ cardKind: 'packet', cardId: 'P', isRework: false, composition: new Map([[1, 12]]), proof: revoked }] }));
    expect(plan.writes).toMatchObject([{ op: 'bump_balance_generation', to: 2 },
      { op: 'progress', progressId: 1, doneQty: 0, evidence: { kind: 'revoke' } },
      { op: 'progress', progressId: 1, doneQty: 10, evidence: { kind: 'reconfirm' } }]);
  });

  it('codex r1-2: a revocation also zeroes the row of an OPEN round', () => {
    const rounds = [{ roundId: 2, addedAt: '2026-12-04T00:00:00Z', closedAt: null, closeReason: null }];
    const stored = [{ ...balance({ detailId: 1, doneQty: 10, progressId: 1 }), cardId: 'P' },
      { ...balance({ detailId: 1, doneQty: 2, progressId: 2, roundId: 2 }), cardId: 'P' }];
    const plan = reconcileShadowComponent(input({ memberships: [membership()], owners: new Map([[1, 1]]), balances: stored,
      details: new Map([[1, detail({ rounds })]]),
      cards: [{ cardKind: 'packet', cardId: 'P', isRework: false, composition: new Map([[1, 12]]),
        proof: { confirmed: new Map(), revoked: new Map([[1, 'r1']]), unprovable: false } }] }));
    expect(plan.writes.filter((w) => w.op === 'progress').map((w) => w.op === 'progress' && [w.progressId, w.doneQty]))
      .toEqual([[1, 0], [2, 0]]);
  });

  it('agy r1-4: re-seeding (after a reset) replays the steps, each in its own round', () => {
    const rounds = [{ roundId: 2, addedAt: '2026-12-04T00:00:00Z', closedAt: '2026-12-06T00:00:00Z', closeReason: 'ready' }];
    const plan = reconcileShadowComponent(input({ details: new Map([[1, detail({ rounds })]]),
      cards: [{ cardKind: 'packet', cardId: 'P', isRework: false, composition: new Map([[1, 12]]),
        proof: steps([10, '2026-12-01T00:00:00Z'], [12, '2026-12-05T00:00:00Z']) }] }));
    expect(plan.writes.filter((w) => w.op === 'progress').map((w) => w.op === 'progress' && [w.roundId, w.doneQty]))
      .toEqual([[null, 10], [2, 2]]);
  });

  it('R3.2 / agy r1-7: a Bazis row switched off keeps its membership and loses its work in a new balance generation', () => {
    const stored = [{ ...balance({ detailId: 1, doneQty: 10, progressId: 1 }), cardId: 'B', cardKind: 'bazisCutSet' as const }];
    const plan = reconcileShadowComponent(input({ memberships: [membership({ cardKind: 'bazisCutSet', cardId: 'B' })],
      owners: new Map([[1, 1]]), balances: stored,
      cards: [{ cardKind: 'bazisCutSet', cardId: 'B', isRework: false, composition: new Map(), kept: [1],
        proof: { confirmed: new Map(), revoked: new Map([[1, 'off']]), unprovable: false } }] }));
    expect(plan.writes.map((w) => w.op)).toEqual(['bump_balance_generation', 'progress']);
  });

  it('codex r2-4: a false-positive merge creating the ordinary row is revoked in the same run', () => {
    const rounds = [{ roundId: 2, addedAt: '2026-12-01T00:00:00Z', closedAt: '2026-12-10T00:00:00Z', closeReason: 'false_positive' }];
    const stored = [{ ...balance({ detailId: 1, doneQty: 10, progressId: 2, roundId: 2 }), cardId: 'P' }];
    const plan = reconcileShadowComponent(input({ memberships: [membership()], owners: new Map([[1, 1]]), balances: stored,
      details: new Map([[1, detail({ rounds })]]),
      cards: [{ cardKind: 'packet', cardId: 'P', isRework: false, composition: new Map([[1, 10]]),
        proof: { confirmed: new Map(), revoked: new Map([[1, 'edit']]), unprovable: false } }] }));
    const progress = plan.writes.filter((w) => w.op === 'progress').map((w) => w.op === 'progress' && [w.progressId, w.roundId, w.doneQty, w.evidence.kind]);
    expect(progress).toEqual([[2, 2, 0, 'transfer_out'], [null, null, 10, 'transfer_in'], [null, null, 0, 'revoke']]);
  });

  it('codex r2-6: a departed and returned position closes its generation and opens the next', () => {
    const plan = reconcileShadowComponent(input({ memberships: [membership()], owners: new Map([[1, 1]]),
      cards: [{ cardKind: 'packet', cardId: 'P', isRework: false, composition: new Map([[1, 10]]),
        proof: { confirmed: new Map(), revoked: new Map(), unprovable: false, departed: new Set([1]) } }] }));
    expect(plan.writes.slice(0, 2)).toMatchObject([{ op: 'close_membership', reason: 'left_card' }, { op: 'open_membership', m: { generation: 2 } }]);
  });

  it('roundAt: membership interval and closing reason', () => {
    const d = detail({ rounds: [{ roundId: 3, addedAt: '2026-12-10T00:00:00Z', closedAt: null, closeReason: null }] });
    expect(roundAt(d, '2026-12-09T00:00:00Z')).toBeNull();
    expect(roundAt(d, '2026-12-11T00:00:00Z')).toEqual({ roundId: 3, status: 'open' });
  });
});
