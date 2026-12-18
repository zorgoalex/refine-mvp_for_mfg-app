import { describe, expect, it } from 'vitest';
import { cardKey, deriveShadowProofs, packetCompositionAt, type HeldAt } from './mdf-ledger-shadow-facts';
import type { ShadowDetail, ShadowFact, ShadowPacket, ShadowSnapshot, ShadowSourceState } from './mdf-ledger-shadow-types';

const detail = (detailId: number, fields: Partial<ShadowDetail> = {}): ShadowDetail => ({
  detailId, orderId: 1, orderOpen: true, quantity: 10, stageRank: 10, laminatedBy: null, fingerprint: 'f1', mdf: true, rounds: [], ...fields,
});
const packet = (fields: Partial<ShadowPacket> = {}): ShadowPacket => ({
  packetId: 'P', sourceVersion: 1, createdAt: '2026-12-01T00:00:00Z', rework: false, items: [{ detailId: 1, quantity: 10 }],
  unresolvedCount: 0, wholeOrderIds: [], completed: false, returned: false,
  versions: [{ sourceVersion: 1, at: '2026-12-01T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] }], ...fields,
});
const snapshot = (fields: Partial<ShadowSnapshot> = {}): ShadowSnapshot => ({
  snapshotAt: '2026-12-16T00:00:00Z', details: new Map([[1, detail(1)], [2, detail(2)]]), packets: [packet()], bazisSets: [],
  baths: [], manualMoves: [], facts: [], thresholds: { packed: 50, laminated: 30, issued: 90 }, ...fields,
});
const never: HeldAt = () => false;
const proofOf = (s: ShadowSnapshot, states = new Map<string, ShadowSourceState>(), heldAt = never) =>
  deriveShadowProofs(s, states as never, heldAt).cards.get(cardKey('packet', 'P'))!;

describe('deriveShadowProofs (R3.1 / R4.1)', () => {
  it('a 👍 binds the composition of the version in force at its server registration', () => {
    const p = packet({ items: [{ detailId: 1, quantity: 10 }, { detailId: 2, quantity: 5 }], sourceVersion: 2, completed: true,
      versions: [{ sourceVersion: 1, at: '2026-12-01T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] },
        { sourceVersion: 2, at: '2026-12-05T00:00:00Z', items: [{ detailId: 1, quantity: 10 }, { detailId: 2, quantity: 5 }] }] });
    const facts: ShadowFact[] = [{ kind: 'signal_applied', factId: 's1', packetId: 'P', registeredAt: '2026-12-02T00:00:00Z', at: '2026-12-06T00:00:00Z' }];
    const proof = proofOf(snapshot({ packets: [p], facts }));
    expect([...proof.confirmed].map(([d, v]) => [d, v.qty])).toEqual([[1, 10]]);
    expect(proof.unprovable).toBe(false);
  });

  it('Codex r1-1: composition growth without a new confirmation does not raise the proven quantity', () => {
    const states = new Map([[cardKey('packet', 'P'), { confirmed: { 1: { qty: 10, factId: 's1', at: '2026-12-02T00:00:00Z' } }, completed: true }]]);
    const p = packet({ items: [{ detailId: 1, quantity: 12 }], completed: true });
    const proof = proofOf(snapshot({ packets: [p] }), states);
    expect(proof.confirmed.get(1)?.qty).toBe(10);
  });

  it('Codex r2-2 / r3-4: a retained completion across versions is not a new confirmation; off → on is', () => {
    const p = packet({ sourceVersion: 3, items: [{ detailId: 1, quantity: 12 }], completed: true,
      versions: [{ sourceVersion: 2, at: '2026-12-03T00:00:00Z', items: [{ detailId: 1, quantity: 12 }] },
        { sourceVersion: 3, at: '2026-12-04T00:00:00Z', items: [{ detailId: 1, quantity: 12 }] }] });
    const states = new Map([[cardKey('packet', 'P'), { confirmed: { 1: { qty: 10, factId: 'i1', at: '2026-12-01T00:00:00Z' } }, completed: true }]]);
    const retained: ShadowFact[] = [{ kind: 'ingest', factId: 'i2', packetId: 'P', sourceVersion: 2, completed: true, at: '2026-12-03T00:00:00Z' }];
    expect(proofOf(snapshot({ packets: [p], facts: retained }), states).confirmed.get(1)?.qty).toBe(10);
    const toggled: ShadowFact[] = [...retained,
      { kind: 'ingest', factId: 'i3', packetId: 'P', sourceVersion: 3, completed: false, at: '2026-12-04T00:00:00Z' },
      { kind: 'ingest', factId: 'i4', packetId: 'P', sourceVersion: 3, completed: true, at: '2026-12-04T01:00:00Z' }];
    expect(proofOf(snapshot({ packets: [p], facts: toggled }), states).confirmed.get(1)?.qty).toBe(12);
  });

  it('R4.4: a return to «parsed» revokes; completed_laminated → completed keeps the cut', () => {
    const states = new Map([[cardKey('packet', 'P'), { confirmed: { 1: { qty: 10, factId: 's1', at: '2026-12-02T00:00:00Z' } }, completed: true }]]);
    const keep: ShadowFact[] = [{ kind: 'production_return', factId: 'r1', cardKind: 'packet', cardId: 'P', target: 'completed', at: '2026-12-07T00:00:00Z' }];
    expect(proofOf(snapshot({ packets: [packet({ completed: true })], facts: keep }), states).confirmed.get(1)?.qty).toBe(10);
    const revoke: ShadowFact[] = [{ kind: 'production_return', factId: 'r2', cardKind: 'packet', cardId: 'P', target: 'parsed', at: '2026-12-07T00:00:00Z' }];
    const proof = proofOf(snapshot({ facts: revoke }), states);
    expect(proof.confirmed.size).toBe(0);
    expect(proof.revoked.get(1)).toBe('r2');
  });

  it('R4.3: a manual move while the card is held is only a temporary placement', () => {
    const facts: ShadowFact[] = [{ kind: 'manual_move', factId: 'a1', cardKind: 'packet', cardId: 'P', target: 'completed', at: '2026-12-07T00:00:00Z' }];
    const proof = proofOf(snapshot({ facts }), new Map(), () => true);
    expect(proof.confirmed.size).toBe(0);
    expect(proof.heldManualColumn).toBe('completed');
  });

  it('R4.2: a changed compatibility fingerprint revokes the work of that detail', () => {
    const states = new Map<string, ShadowSourceState>([[cardKey('packet', 'P'), { confirmed: { 1: { qty: 10, factId: 's1', at: '2026-12-02T00:00:00Z' } }, completed: true }],
      ['detail:1', { confirmed: {}, fingerprint: 'f0' }]]);
    const proof = proofOf(snapshot(), states);
    expect(proof.confirmed.size).toBe(0);
    expect(proof.revoked.has(1)).toBe(true);
  });

  it('R3.1: a Bazis set edited after its manual move in the same window is unprovable, never raised above what is proven', () => {
    const s = snapshot({ packets: [], bazisSets: [{ setId: 'B', createdAt: '2026-12-01T00:00:00Z', items: [{ detailId: 1, quantity: 12 }], unresolvedCount: 0 }],
      facts: [{ kind: 'manual_move', factId: 'm1', cardKind: 'bazisCutSet', cardId: 'B', target: 'completed', at: '2026-12-07T00:00:00Z' },
        { kind: 'bazis_detail_updated', factId: 'u1', setId: 'B', detailId: 1, incompatible: false, at: '2026-12-08T00:00:00Z' }],
      manualMoves: [{ cardKind: 'bazisCutSet', cardId: 'B', target: 'completed', auditId: 'm1', at: '2026-12-07T00:00:00Z' }] });
    const proof = deriveShadowProofs(s, new Map(), never).cards.get(cardKey('bazisCutSet', 'B'))!;
    expect(proof.unprovable).toBe(true);
  });

  it('R4.1: a packet first seen completed without a journal fact takes its current composition, not checkable', () => {
    const proof = proofOf(snapshot({ packets: [packet({ completed: true })] }));
    expect(proof.confirmed.get(1)?.qty).toBe(10);
    expect(proof.unprovable).toBe(true);
    expect(proof.completed).toBe(true);
    // A returned packet, or one the reconstructor has seen before, is not first sight.
    expect(proofOf(snapshot({ packets: [packet({ completed: true, returned: true })] })).confirmed.size).toBe(0);
    const seen = new Map([[cardKey('packet', 'P'), { confirmed: {} }]]);
    expect(proofOf(snapshot({ packets: [packet({ completed: true })] }), seen).confirmed.size).toBe(0);
  });

  it('a manual confirmation ends with its move, even when the move vanished without a `deleted` audit', () => {
    const set = { setId: 'B', createdAt: '2026-12-01T00:00:00Z', items: [{ detailId: 1, quantity: 2 }], unresolvedCount: 0 };
    const states = new Map([[cardKey('bazisCutSet', 'B'), { confirmed: { 1: { qty: 2, factId: 'm1', at: '2026-12-02T00:00:00Z' } } }]]);
    const gone = deriveShadowProofs(snapshot({ packets: [], bazisSets: [set] }), states, never).cards.get(cardKey('bazisCutSet', 'B'))!;
    expect(gone.confirmed.size).toBe(0);
    expect(gone.revoked.get(1)).toBe('move-gone:bazisCutSet:B');
    const kept = deriveShadowProofs(snapshot({ packets: [], bazisSets: [set],
      manualMoves: [{ cardKind: 'bazisCutSet', cardId: 'B', target: 'completed', auditId: 'a', at: 'x' }] }), states, never)
      .cards.get(cardKey('bazisCutSet', 'B'))!;
    expect(kept.confirmed.get(1)?.qty).toBe(2);
  });

  it('codex r1-3: a live move made while held is not a first-sight confirmation', () => {
    const s = snapshot({ manualMoves: [{ cardKind: 'packet', cardId: 'P', target: 'completed', auditId: 'a', at: '2026-12-07T00:00:00Z' }] });
    expect(proofOf(s, new Map(), () => true).confirmed.size).toBe(0);
    expect(proofOf(s).confirmed.get(1)?.qty).toBe(10);
  });

  it('codex r1-4: a position that left the packet forgets its proof (a return needs a new confirmation)', () => {
    const states = new Map([[cardKey('packet', 'P'), { confirmed: { 2: { qty: 5, factId: 's1', at: '2026-12-02T00:00:00Z', steps: [] } }, completed: true }]]);
    const proof = proofOf(snapshot({ packets: [packet({ completed: true })] }), states);
    expect(proof.confirmed.has(2)).toBe(false);
  });

  it('codex r1-9: a delayed 👍 keeps the moment of its registration for the round', () => {
    const p = packet({ completed: true });
    const facts: ShadowFact[] = [{ kind: 'signal_applied', factId: 's1', packetId: 'P', registeredAt: '2026-12-02T00:00:00Z', at: '2026-12-09T00:00:00Z' }];
    expect(proofOf(snapshot({ packets: [p], facts })).confirmed.get(1)?.steps[0]?.at).toBe('2026-12-02T00:00:00Z');
  });

  it('codex r1-11: removing a manual move revokes only what the move alone proved', () => {
    const states = new Map([[cardKey('packet', 'P'), { completed: true, confirmed: { 1: { qty: 12, factId: 'm1', at: 'x',
      steps: [{ qty: 10, factId: 'i1', at: 'x', source: 'auto' as const }, { qty: 12, factId: 'm1', at: 'x', source: 'manual' as const }] } } }]]);
    const proof = proofOf(snapshot({ packets: [packet({ completed: true, items: [{ detailId: 1, quantity: 12 }] })],
      facts: [{ kind: 'manual_move_deleted', factId: 'd1', cardKind: 'packet', cardId: 'P', at: '2026-12-08T00:00:00Z' }] }), states);
    expect(proof.confirmed.get(1)?.qty).toBe(10);
    expect(proof.revoked.get(1)).toBe('d1');
  });

  it('R3.4 / codex r1-5: a «весь заказ» declaration is fixed at a confirmation of the current version only', () => {
    const details = new Map([[1, detail(1)], [3, detail(3, { orderId: 2, quantity: 4 })], [4, detail(4, { orderId: 2, mdf: false })]]);
    const current = packet({ completed: true, wholeOrderIds: [2] });
    const facts: ShadowFact[] = [{ kind: 'ingest', factId: 'i1', packetId: 'P', sourceVersion: 1, completed: true, at: '2026-12-02T00:00:00Z' }];
    const proof = proofOf(snapshot({ details, packets: [current], facts }));
    expect([...proof.wholeOrder!]).toEqual([[3, { orderId: 2, qty: 4 }]]);
    // codex r2-10: a packet the reconstructor had not observed before — declared from the present, not checkable.
    expect(proof.wholeOrderUnprovable).toBe(true);
    const observed = proofOf(snapshot({ details, packets: [current], facts }), new Map([[cardKey('packet', 'P'), { confirmed: {}, completed: false }]]));
    expect(observed.wholeOrderUnprovable).toBeUndefined();
    // The confirmation was of version 1, the marker came with version 2: not provable, no declaration.
    const later = packet({ completed: true, wholeOrderIds: [2], sourceVersion: 2,
      versions: [...current.versions, { sourceVersion: 2, at: '2026-12-05T00:00:00Z', items: current.items }] });
    const unproven = proofOf(snapshot({ details, packets: [later], facts }));
    expect(unproven.wholeOrder).toBeUndefined();
    expect(unproven.wholeOrderUnprovable).toBe(true);
  });

  it('codex r2-3: a revocation keeps the increment of a normally closed round as its own step', () => {
    const rounds = [{ roundId: 2, addedAt: '2026-12-04T00:00:00Z', closedAt: '2026-12-06T00:00:00Z', closeReason: 'ready' }];
    const states = new Map([[cardKey('packet', 'P'), { completed: true, confirmed: { 1: { qty: 12, factId: 'b', at: 'x', steps: [
      { qty: 10, factId: 'a', at: '2026-12-01T00:00:00Z', source: 'auto' as const },
      { qty: 12, factId: 'b', at: '2026-12-05T00:00:00Z', source: 'auto' as const }] } } }]]);
    const proof = proofOf(snapshot({ details: new Map([[1, detail(1, { rounds })]]), packets: [packet({ completed: true })],
      facts: [{ kind: 'production_return', factId: 'r', cardKind: 'packet', cardId: 'P', target: 'parsed', at: '2026-12-08T00:00:00Z' }] }), states);
    expect(proof.confirmed.get(1)?.steps).toMatchObject([{ qty: 2, at: '2026-12-05T00:00:00Z' }]);
    expect(proof.revoked.get(1)).toBe('r');
  });

  it('codex r2-6: a position missing from a packet version between runs departed (new generation, no old proof)', () => {
    const states = new Map([[cardKey('packet', 'P'), { completed: true, sourceVersion: 1,
      confirmed: { 1: { qty: 10, factId: 's', at: 'x', steps: [{ qty: 10, factId: 's', at: 'x', source: 'auto' as const }] } } }]]);
    const p = packet({ completed: true, sourceVersion: 3, versions: [{ sourceVersion: 1, at: '2026-12-01T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] },
      { sourceVersion: 2, at: '2026-12-02T00:00:00Z', items: [] }, { sourceVersion: 3, at: '2026-12-03T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] }] });
    const proof = proofOf(snapshot({ packets: [p] }), states);
    expect(proof.confirmed.has(1)).toBe(false);
    expect(proof.departed?.has(1)).toBe(true);
  });

  it('codex r2-7: a detail changed and confirmed again in the same interval keeps the fresh confirmation', () => {
    const states = new Map<string, ShadowSourceState>([[cardKey('packet', 'P'), { completed: false, confirmed: { 1: { qty: 10, factId: 's0', at: 'x',
      steps: [{ qty: 10, factId: 's0', at: 'x', source: 'auto' }] } } }], ['detail:1', { confirmed: {}, fingerprint: 'f0' }]]);
    const facts: ShadowFact[] = [{ kind: 'ingest', factId: 'i2', packetId: 'P', sourceVersion: 1, completed: true, at: '2026-12-08T00:00:00Z' }];
    const proof = proofOf(snapshot({ packets: [packet({ completed: true })], facts }), states);
    expect(proof.revoked.has(1)).toBe(true);
    expect(proof.confirmed.get(1)?.factId).toBe('i2');
  });

  it('codex r2-9: an empty registration version is not replaced by an older one', () => {
    const p = packet({ completed: true, sourceVersion: 3, versions: [{ sourceVersion: 1, at: '2026-12-01T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] },
      { sourceVersion: 2, at: '2026-12-02T00:00:00Z', items: [] }, { sourceVersion: 3, at: '2026-12-04T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] }] });
    const facts: ShadowFact[] = [{ kind: 'signal_applied', factId: 's', packetId: 'P', registeredAt: '2026-12-03T00:00:00Z', at: '2026-12-05T00:00:00Z' }];
    expect(proofOf(snapshot({ packets: [p], facts })).confirmed.size).toBe(0);
  });

  it('codex r2-11: a move updated during a hold does not revoke the proof made before it', () => {
    const set = { setId: 'B', createdAt: '2026-12-01T00:00:00Z', items: [{ detailId: 1, quantity: 2 }], unresolvedCount: 0 };
    const states = new Map([[cardKey('bazisCutSet', 'B'), { confirmed: { 1: { qty: 2, factId: 'm1', at: 'x', steps: [{ qty: 2, factId: 'm1', at: 'x', source: 'manual' as const }] } } }]]);
    const s = snapshot({ packets: [], bazisSets: [set], manualMoves: [{ cardKind: 'bazisCutSet', cardId: 'B', target: 'completed_laminated', auditId: 'a', at: '2026-12-09T00:00:00Z' }] });
    expect(deriveShadowProofs(s, states, () => true).cards.get(cardKey('bazisCutSet', 'B'))!.confirmed.get(1)?.qty).toBe(2);
  });

  it('codex r3-1: a confirmation after the re-entry survives the departure', () => {
    const states = new Map([[cardKey('packet', 'P'), { completed: true, sourceVersion: 1,
      confirmed: { 1: { qty: 10, factId: 's', at: '2026-12-01T00:00:00Z', steps: [{ qty: 10, factId: 's', at: '2026-12-01T00:00:00Z', source: 'auto' as const }] } } }]]);
    const p = packet({ completed: true, sourceVersion: 3, items: [{ detailId: 1, quantity: 12 }], versions: [
      { sourceVersion: 1, at: '2026-12-01T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] }, { sourceVersion: 2, at: '2026-12-02T00:00:00Z', items: [] },
      { sourceVersion: 3, at: '2026-12-03T00:00:00Z', items: [{ detailId: 1, quantity: 12 }] }] });
    const facts: ShadowFact[] = [{ kind: 'ingest', factId: 'i2', packetId: 'P', sourceVersion: 2, completed: false, at: '2026-12-02T00:00:00Z' },
      { kind: 'ingest', factId: 'i3', packetId: 'P', sourceVersion: 3, completed: true, at: '2026-12-03T00:00:00Z' }];
    const proof = proofOf(snapshot({ packets: [p], facts }), states);
    expect(proof.confirmed.get(1)).toMatchObject({ qty: 12, factId: 'i3' });
    expect(proof.departed?.has(1)).toBe(true);
  });

  it('codex r4-4: re-entry confirmed with the same quantity keeps that confirmation', () => {
    const states = new Map([[cardKey('packet', 'P'), { completed: true, sourceVersion: 1,
      confirmed: { 1: { qty: 10, factId: 's', at: '2026-12-01T00:00:00Z', steps: [{ qty: 10, factId: 's', at: '2026-12-01T00:00:00Z', source: 'auto' as const }] } } }]]);
    const p = packet({ completed: true, sourceVersion: 3, versions: [
      { sourceVersion: 1, at: '2026-12-01T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] }, { sourceVersion: 2, at: '2026-12-02T00:00:00Z', items: [] },
      { sourceVersion: 3, at: '2026-12-03T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] }] });
    const facts: ShadowFact[] = [{ kind: 'ingest', factId: 'i2', packetId: 'P', sourceVersion: 2, completed: false, at: '2026-12-02T00:00:00Z' },
      { kind: 'ingest', factId: 'i3', packetId: 'P', sourceVersion: 3, completed: true, at: '2026-12-03T00:00:00Z' }];
    expect(proofOf(snapshot({ packets: [p], facts }), states).confirmed.get(1)).toMatchObject({ qty: 10, factId: 'i3' });
  });

  it('codex r3-2: on first sight a departure in the version history drops the old proof', () => {
    const p = packet({ completed: true, sourceVersion: 3, versions: [
      { sourceVersion: 1, at: '2026-12-01T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] }, { sourceVersion: 2, at: '2026-12-02T00:00:00Z', items: [] },
      { sourceVersion: 3, at: '2026-12-03T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] }] });
    const facts: ShadowFact[] = [{ kind: 'ingest', factId: 'i1', packetId: 'P', sourceVersion: 1, completed: true, at: '2026-12-01T00:00:00Z' }];
    expect(proofOf(snapshot({ packets: [p], facts })).confirmed.size).toBe(0);
  });

  it('codex r3-3/r3-4: an incompatible edit or a transfer ends a declaration for good', () => {
    const states = new Map<string, ShadowSourceState>([[cardKey('packet', 'P'), { completed: true, confirmed: {},
      wholeOrder: { 3: { orderId: 2, qty: 4 }, 5: { orderId: 2, qty: 1 } } }], ['detail:3', { confirmed: {}, fingerprint: 'old' }]]);
    const details = new Map([[1, detail(1)], [3, detail(3, { orderId: 2 })], [5, detail(5, { orderId: 7 })]]);
    const proof = proofOf(snapshot({ details, packets: [packet({ completed: true, wholeOrderIds: [2] })] }), states);
    expect(proof.wholeOrder?.size).toBe(0);
    expect(proof.revoked.has(3)).toBe(true);
  });

  it('codex r3-8: withdrawing a corroborated manual source keeps the steps (and their round split)', () => {
    const states = new Map([[cardKey('packet', 'P'), { completed: true, confirmed: { 1: { qty: 12, factId: 'a', at: 'x', steps: [
      { qty: 10, factId: 'm', at: '2026-12-01T00:00:00Z', source: 'manual' as const }, { qty: 12, factId: 'a', at: '2026-12-05T00:00:00Z', source: 'auto' as const }] } } }]]);
    const proof = proofOf(snapshot({ packets: [packet({ completed: true, items: [{ detailId: 1, quantity: 12 }] })],
      facts: [{ kind: 'manual_move_deleted', factId: 'd', cardKind: 'packet', cardId: 'P', at: '2026-12-08T00:00:00Z' }] }), states);
    expect(proof.confirmed.get(1)?.steps.map((st) => st.qty)).toEqual([10, 12]);
    expect(proof.revoked.size).toBe(0);
  });

  it('codex r3-11: a manual move of a packet without the version at the move is not checkable', () => {
    const p = packet({ versions: [] });
    const facts: ShadowFact[] = [{ kind: 'manual_move', factId: 'm', cardKind: 'packet', cardId: 'P', target: 'completed', at: '2026-12-07T00:00:00Z' }];
    const live = [{ cardKind: 'packet' as const, cardId: 'P', target: 'completed' as const, auditId: 'm', at: '2026-12-07T00:00:00Z' }];
    expect(proofOf(snapshot({ packets: [p], facts, manualMoves: live })).unprovable).toBe(true);
  });

  it('codex r3-12: ingests of a packet are taken in source_version order', () => {
    const p = packet({ sourceVersion: 3, completed: true, versions: [{ sourceVersion: 2, at: '2026-12-02T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] },
      { sourceVersion: 3, at: '2026-12-03T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] }] });
    // Version 3's transaction started first (earlier audit time), version 2 completed the packet before it.
    const facts: ShadowFact[] = [{ kind: 'ingest', factId: 'i3', packetId: 'P', sourceVersion: 3, completed: true, at: '2026-12-02T00:00:00Z' },
      { kind: 'ingest', factId: 'i2', packetId: 'P', sourceVersion: 2, completed: false, at: '2026-12-02T00:00:01Z' }];
    const proof = proofOf(snapshot({ packets: [p], facts }));
    expect(proof.confirmed.get(1)?.factId).toBe('i3');
    expect(proof.sourceVersion).toBe(3);
  });

  it('packetCompositionAt picks the latest version at or before the moment', () => {
    const p = packet({ versions: [{ sourceVersion: 1, at: '2026-12-01T00:00:00Z', items: [] }, { sourceVersion: 2, at: '2026-12-03T00:00:00Z', items: [{ detailId: 2, quantity: 1 }] }] });
    expect(packetCompositionAt(p, '2026-12-02T00:00:00Z')).toEqual([]);
    expect(packetCompositionAt(p, '2026-11-01T00:00:00Z')).toBeNull();
  });
});

describe('deriveBathProofs (R2.3 / R4.5)', () => {
  const bath = { bathId: '7', createdAt: '2026-12-01T00:00:00Z', complete: true, items: [{ detailId: 1, orderId: 1, quantity: 1 }] };
  const bathOf = (s: ShadowSnapshot) => deriveShadowProofs(s, new Map(), never).baths.get('7')!;

  it('a cascade lamination of the detail is unprovable; a manual one counts; a direct move always counts', () => {
    expect(bathOf(snapshot({ baths: [bath], details: new Map([[1, detail(1, { stageRank: 30, laminatedBy: 'cascade' })]]) })))
      .toEqual({ laminated: true, unprovable: true, withdrawn: false, autoReserveBlocked: false });
    expect(bathOf(snapshot({ baths: [bath], details: new Map([[1, detail(1, { stageRank: 30, laminatedBy: 'manual' })]]) })))
      .toMatchObject({ laminated: true, unprovable: false });
    expect(bathOf(snapshot({ baths: [bath], manualMoves: [{ cardKind: 'bath', cardId: '7', target: 'baths_laminated', auditId: 'a', at: '2026-12-02T00:00:00Z' }] })))
      .toMatchObject({ laminated: true, unprovable: false });
  });

  it('A.13: a bath moved back to `baths` blocks automatic reservation', () => {
    expect(bathOf(snapshot({ baths: [bath], manualMoves: [{ cardKind: 'bath', cardId: '7', target: 'baths', auditId: 'a', at: '2026-12-02T00:00:00Z' }] })))
      .toMatchObject({ autoReserveBlocked: true, laminated: false });
  });

  it('R2.3: the stage rule applies only to a bath ready on the legacy board', () => {
    const details = new Map([[1, detail(1, { stageRank: 30, laminatedBy: 'manual' as const })]]);
    expect(bathOf(snapshot({ baths: [{ ...bath, legacyReady: false }], details })).laminated).toBe(false);
    expect(bathOf(snapshot({ baths: [{ ...bath, legacyReady: true }], details })).laminated).toBe(true);
  });

  it('codex r1-6: one piece of stage lamination is credited to one bath (the oldest)', () => {
    const details = new Map([[1, detail(1, { quantity: 1, stageRank: 30, laminatedBy: 'manual' as const })]]);
    const two = [{ ...bath, legacyReady: true, items: [{ detailId: 1, orderId: 1, quantity: 1 }] },
      { bathId: '8', createdAt: '2026-12-02T00:00:00Z', complete: true, legacyReady: true, items: [{ detailId: 1, orderId: 1, quantity: 1 }] }];
    const proofs = deriveShadowProofs(snapshot({ baths: two, details }), new Map(), never).baths;
    expect([proofs.get('7')!.laminated, proofs.get('8')!.laminated]).toEqual([true, false]);
  });

  it('agy r1-1: packing a laminated bath is not a withdrawal; a move back or a stage below «Закатан» is', () => {
    const packed = new Map([[1, detail(1, { stageRank: 50, laminatedBy: 'manual' as const })]]);
    expect(bathOf(snapshot({ baths: [bath], details: packed }))).toMatchObject({ laminated: false, withdrawn: false });
    const below = new Map([[1, detail(1, { stageRank: 20 })]]);
    expect(bathOf(snapshot({ baths: [bath], details: below })).withdrawn).toBe(true);
    expect(bathOf(snapshot({ baths: [bath], details: packed,
      manualMoves: [{ cardKind: 'bath', cardId: '7', target: 'baths_ready', auditId: 'a', at: '2026-12-02T00:00:00Z' }] })).withdrawn).toBe(true);
  });

  it('codex r1-3: a bath move made while held asserts nothing', () => {
    const s = snapshot({ baths: [bath], manualMoves: [{ cardKind: 'bath', cardId: '7', target: 'baths_laminated', auditId: 'a', at: '2026-12-02T00:00:00Z' }] });
    expect(deriveShadowProofs(s, new Map(), () => true).baths.get('7')).toMatchObject({ laminated: false });
  });

  it('codex r2-8: a lamination already recorded keeps its piece when an older bath becomes eligible', () => {
    const details = new Map([[1, detail(1, { quantity: 1, stageRank: 30, laminatedBy: 'manual' as const })]]);
    const two = [{ ...bath, legacyReady: true, items: [{ detailId: 1, orderId: 1, quantity: 1 }] },
      { bathId: '8', createdAt: '2026-12-02T00:00:00Z', complete: true, legacyReady: true, items: [{ detailId: 1, orderId: 1, quantity: 1 }] }];
    const proofs = deriveShadowProofs(snapshot({ baths: two, details }), new Map(), never, new Map([['8', new Map([[1, 1]])]])).baths;
    expect([proofs.get('7')!.laminated, proofs.get('8')!.laminated]).toEqual([false, true]);
  });

  it('codex r3-6: a direct move displaces a recorded stage lamination of the same piece', () => {
    const details = new Map([[1, detail(1, { quantity: 1, stageRank: 30, laminatedBy: 'manual' as const })]]);
    const two = [{ ...bath, legacyReady: true, items: [{ detailId: 1, orderId: 1, quantity: 1 }] },
      { bathId: '8', createdAt: '2026-12-02T00:00:00Z', complete: true, legacyReady: true, items: [{ detailId: 1, orderId: 1, quantity: 1 }] }];
    const s = snapshot({ baths: two, details, manualMoves: [{ cardKind: 'bath', cardId: '8', target: 'baths_laminated', auditId: 'a', at: '2026-12-03T00:00:00Z' }] });
    const proofs = deriveShadowProofs(s, new Map(), never, new Map([['7', new Map([[1, 1]])]])).baths;
    expect(proofs.get('7')).toMatchObject({ laminated: false, withdrawn: true });
    expect(proofs.get('8')).toMatchObject({ laminated: true });
  });

  it('codex r4-3: a lower order quantity alone never withdraws a recorded lamination', () => {
    const details = new Map([[1, detail(1, { quantity: 1, stageRank: 50, laminatedBy: 'manual' as const })]]);
    const proofs = deriveShadowProofs(snapshot({ baths: [{ ...bath, legacyReady: true, items: [{ detailId: 1, orderId: 1, quantity: 2 }] }], details }),
      new Map(), never, new Map([['7', new Map([[1, 2]])]])).baths;
    expect(proofs.get('7')).toMatchObject({ withdrawn: false });
    expect(proofs.get('7')!.displaced).toBeUndefined();
  });

  it('A.12: all packed without lamination is not lamination', () => {
    expect(bathOf(snapshot({ baths: [bath], details: new Map([[1, detail(1, { stageRank: 50, laminatedBy: 'cascade' })]]) })).laminated).toBe(false);
  });
});
