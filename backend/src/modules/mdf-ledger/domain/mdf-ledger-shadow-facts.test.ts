import { describe, expect, it } from 'vitest';
import { cardKey, deriveShadowProofs, packetCompositionAt, type HeldAt } from './mdf-ledger-shadow-facts';
import { shadowProgressRows } from './mdf-ledger-shadow-rows';
import { row } from './mdf-ledger.test-helpers';
import type { ShadowBazisSet, ShadowConfirmation, ShadowDetail, ShadowFact, ShadowManualMove, ShadowPacket, ShadowSnapshot, ShadowSourceState } from './mdf-ledger-shadow-types';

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
const confirmation = (qty: number, factId: string, at: string): ShadowConfirmation =>
  ({ qty, factId, at, steps: [{ qty, factId, at, source: 'auto' }] });
const never: HeldAt = () => false;
const proofOf = (s: ShadowSnapshot, states = new Map<string, ShadowSourceState>(), heldAt = never) =>
  deriveShadowProofs(s, states, heldAt).cards.get(cardKey('packet', 'P'))!;

describe('deriveShadowProofs', () => {
  it('a 👍 binds the composition of the version in force at its server registration', () => {
    const p = packet({ items: [{ detailId: 1, quantity: 10 }, { detailId: 2, quantity: 5 }], sourceVersion: 2, completed: true,
      versions: [{ sourceVersion: 1, at: '2026-12-01T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] },
        { sourceVersion: 2, at: '2026-12-05T00:00:00Z', items: [{ detailId: 1, quantity: 10 }, { detailId: 2, quantity: 5 }] }] });
    const facts: ShadowFact[] = [{ kind: 'signal_applied', factId: 's1', packetId: 'P', registeredAt: '2026-12-02T00:00:00Z', at: '2026-12-06T00:00:00Z' }];
    const proof = proofOf(snapshot({ packets: [p], facts }));
    expect([...proof.confirmed].map(([d, v]) => [d, v.qty])).toEqual([[1, 10]]);
    expect(proof.unprovable).toBe(false);
  });

  it('composition growth without a new confirmation does not raise the proven quantity', () => {
    const states = new Map([[cardKey('packet', 'P'), { confirmed: { 1: confirmation(10, 's1', '2026-12-02T00:00:00Z') }, completed: true }]]);
    const p = packet({ items: [{ detailId: 1, quantity: 12 }], completed: true });
    const proof = proofOf(snapshot({ packets: [p] }), states);
    expect(proof.confirmed.get(1)?.qty).toBe(10);
  });

  it('a retained completion across versions is not a new confirmation; off → on is', () => {
    const p = packet({ sourceVersion: 3, items: [{ detailId: 1, quantity: 12 }], completed: true,
      versions: [{ sourceVersion: 2, at: '2026-12-03T00:00:00Z', items: [{ detailId: 1, quantity: 12 }] },
        { sourceVersion: 3, at: '2026-12-04T00:00:00Z', items: [{ detailId: 1, quantity: 12 }] }] });
    const states = new Map([[cardKey('packet', 'P'), { confirmed: { 1: confirmation(10, 'i1', '2026-12-01T00:00:00Z') }, completed: true }]]);
    const retained: ShadowFact[] = [{ kind: 'ingest', factId: 'i2', packetId: 'P', sourceVersion: 2, completed: true, at: '2026-12-03T00:00:00Z' }];
    expect(proofOf(snapshot({ packets: [p], facts: retained }), states).confirmed.get(1)?.qty).toBe(10);
    const toggled: ShadowFact[] = [...retained,
      { kind: 'ingest', factId: 'i3', packetId: 'P', sourceVersion: 3, completed: false, at: '2026-12-04T00:00:00Z' },
      { kind: 'ingest', factId: 'i4', packetId: 'P', sourceVersion: 3, completed: true, at: '2026-12-04T01:00:00Z' }];
    expect(proofOf(snapshot({ packets: [p], facts: toggled }), states).confirmed.get(1)?.qty).toBe(12);
  });

  it('a return to «parsed» revokes; completed_laminated → completed keeps the cut', () => {
    const states = new Map([[cardKey('packet', 'P'), { confirmed: { 1: confirmation(10, 's1', '2026-12-02T00:00:00Z') }, completed: true }]]);
    const keep: ShadowFact[] = [{ kind: 'production_return', factId: 'r1', cardKind: 'packet', cardId: 'P', target: 'completed', at: '2026-12-07T00:00:00Z' }];
    expect(proofOf(snapshot({ packets: [packet({ completed: true })], facts: keep }), states).confirmed.get(1)?.qty).toBe(10);
    const revoke: ShadowFact[] = [{ kind: 'production_return', factId: 'r2', cardKind: 'packet', cardId: 'P', target: 'parsed', at: '2026-12-07T00:00:00Z' }];
    const proof = proofOf(snapshot({ facts: revoke }), states);
    expect(proof.confirmed.size).toBe(0);
  });

  it('a manual move while the card is held is only a temporary placement', () => {
    const facts: ShadowFact[] = [{ kind: 'manual_move', factId: 'a1', cardKind: 'packet', cardId: 'P', target: 'completed', at: '2026-12-07T00:00:00Z' }];
    const proof = proofOf(snapshot({ facts }), new Map(), () => true);
    expect(proof.confirmed.size).toBe(0);
  });

  it('a changed compatibility fingerprint revokes the work of that detail', () => {
    const states = new Map<string, ShadowSourceState>([[cardKey('packet', 'P'), { confirmed: { 1: confirmation(10, 's1', '2026-12-02T00:00:00Z') }, completed: true }],
      ['detail:1', { confirmed: {}, fingerprint: 'f0' }]]);
    const proof = proofOf(snapshot(), states);
    expect(proof.confirmed.size).toBe(0);
  });

  it('a Bazis set edited after its move is not confirmed: what the move confirmed is unknown', () => {
    const s = snapshot({ packets: [], bazisSets: [{ setId: 'B', createdAt: '2026-12-01T00:00:00Z', items: [{ detailId: 1, quantity: 12 }], disabledDetailIds: [], unresolvedCount: 0 }],
      facts: [{ kind: 'manual_move', factId: 'm1', cardKind: 'bazisCutSet', cardId: 'B', target: 'completed', at: '2026-12-07T00:00:00Z' },
        { kind: 'bazis_detail_updated', factId: 'u1', setId: 'B', detailId: 1, incompatible: false, quantityChanged: true, at: '2026-12-08T00:00:00Z' }],
      manualMoves: [{ cardKind: 'bazisCutSet', cardId: 'B', target: 'completed', at: '2026-12-07T00:00:00Z' }] });
    const proof = deriveShadowProofs(s, new Map(), never).cards.get(cardKey('bazisCutSet', 'B'))!;
    expect(proof.confirmed.size).toBe(0);
    expect(proof.unprovable).toBe(true);
  });

  it('a packet first seen completed without a journal fact takes its current composition, not checkable', () => {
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
    const set = { setId: 'B', createdAt: '2026-12-01T00:00:00Z', items: [{ detailId: 1, quantity: 2 }], disabledDetailIds: [], unresolvedCount: 0 };
    const states = new Map([[cardKey('bazisCutSet', 'B'), { confirmed: { 1: confirmation(2, 'm1', '2026-12-02T00:00:00Z') } }]]);
    const gone = deriveShadowProofs(snapshot({ packets: [], bazisSets: [set] }), states, never).cards.get(cardKey('bazisCutSet', 'B'))!;
    expect(gone.confirmed.size).toBe(0);
    const kept = deriveShadowProofs(snapshot({ packets: [], bazisSets: [set],
      manualMoves: [{ cardKind: 'bazisCutSet', cardId: 'B', target: 'completed', at: 'x' }] }), states, never)
      .cards.get(cardKey('bazisCutSet', 'B'))!;
    expect(kept.confirmed.get(1)?.qty).toBe(2);
  });

  it('a live move made while held is not a first-sight confirmation', () => {
    const s = snapshot({ manualMoves: [{ cardKind: 'packet', cardId: 'P', target: 'completed', at: '2026-12-07T00:00:00Z' }] });
    expect(proofOf(s, new Map(), () => true).confirmed.size).toBe(0);
    expect(proofOf(s).confirmed.get(1)?.qty).toBe(10);
  });

  it('a position that left the packet forgets its proof (a return needs a new confirmation)', () => {
    const states = new Map([[cardKey('packet', 'P'), { confirmed: { 2: { qty: 5, factId: 's1', at: '2026-12-02T00:00:00Z', steps: [] } }, completed: true }]]);
    const proof = proofOf(snapshot({ packets: [packet({ completed: true })] }), states);
    expect(proof.confirmed.has(2)).toBe(false);
  });

  it('a delayed 👍 keeps the moment of its registration for the round', () => {
    const p = packet({ completed: true });
    const facts: ShadowFact[] = [{ kind: 'signal_applied', factId: 's1', packetId: 'P', registeredAt: '2026-12-02T00:00:00Z', at: '2026-12-09T00:00:00Z' }];
    expect(proofOf(snapshot({ packets: [p], facts })).confirmed.get(1)?.steps[0]?.at).toBe('2026-12-02T00:00:00Z');
  });

  it('removing a manual move revokes only what the move alone proved', () => {
    const states = new Map([[cardKey('packet', 'P'), { completed: true, confirmed: { 1: { qty: 12, factId: 'm1', at: 'x',
      steps: [{ qty: 10, factId: 'i1', at: 'x', source: 'auto' as const }, { qty: 12, factId: 'm1', at: 'x', source: 'manual' as const }] } } }]]);
    const proof = proofOf(snapshot({ packets: [packet({ completed: true, items: [{ detailId: 1, quantity: 12 }] })],
      facts: [{ kind: 'manual_move_deleted', factId: 'd1', cardKind: 'packet', cardId: 'P', at: '2026-12-08T00:00:00Z' }] }), states);
    expect(proof.confirmed.get(1)?.qty).toBe(10);
    expect(proof.confirmed.get(1)?.steps).toHaveLength(1);
  });

  it('a «весь заказ» declaration is fixed at a confirmation of the current version only', () => {
    const details = new Map([[1, detail(1)], [3, detail(3, { orderId: 2, quantity: 4 })], [4, detail(4, { orderId: 2, mdf: false })]]);
    const current = packet({ completed: true, wholeOrderIds: [2] });
    const facts: ShadowFact[] = [{ kind: 'ingest', factId: 'i1', packetId: 'P', sourceVersion: 1, completed: true, at: '2026-12-02T00:00:00Z' }];
    const proof = proofOf(snapshot({ details, packets: [current], facts }));
    expect([...proof.wholeOrder!]).toEqual([[3, 4]]);
    // A packet the reconstructor had not observed before — declared from the present, not checkable.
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

  it('a revocation keeps the increment of a normally closed round as its own step', () => {
    const rounds = [{ roundId: 2, addedAt: '2026-12-04T00:00:00Z', closedAt: '2026-12-06T00:00:00Z', closeReason: 'ready' }];
    const states = new Map([[cardKey('packet', 'P'), { completed: true, confirmed: { 1: { qty: 12, factId: 'b', at: 'x', steps: [
      { qty: 10, factId: 'a', at: '2026-12-01T00:00:00Z', source: 'auto' as const },
      { qty: 12, factId: 'b', at: '2026-12-05T00:00:00Z', source: 'auto' as const }] } } }]]);
    const proof = proofOf(snapshot({ details: new Map([[1, detail(1, { rounds })]]), packets: [packet({ completed: true })],
      facts: [{ kind: 'production_return', factId: 'r', cardKind: 'packet', cardId: 'P', target: 'parsed', at: '2026-12-08T00:00:00Z' }] }), states);
    expect(proof.confirmed.get(1)?.steps).toMatchObject([{ qty: 2, at: '2026-12-05T00:00:00Z' }]);
  });

  it('a position missing from a packet version between runs departed (no old proof)', () => {
    const states = new Map([[cardKey('packet', 'P'), { completed: true, sourceVersion: 1,
      confirmed: { 1: { qty: 10, factId: 's', at: 'x', steps: [{ qty: 10, factId: 's', at: 'x', source: 'auto' as const }] } } }]]);
    const p = packet({ completed: true, sourceVersion: 3, versions: [{ sourceVersion: 1, at: '2026-12-01T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] },
      { sourceVersion: 2, at: '2026-12-02T00:00:00Z', items: [] }, { sourceVersion: 3, at: '2026-12-03T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] }] });
    const proof = proofOf(snapshot({ packets: [p] }), states);
    expect(proof.confirmed.has(1)).toBe(false);
  });

  it('a detail changed and confirmed again in the same interval keeps the fresh confirmation', () => {
    const states = new Map<string, ShadowSourceState>([[cardKey('packet', 'P'), { completed: false, confirmed: { 1: { qty: 10, factId: 's0', at: 'x',
      steps: [{ qty: 10, factId: 's0', at: 'x', source: 'auto' }] } } }], ['detail:1', { confirmed: {}, fingerprint: 'f0' }]]);
    const facts: ShadowFact[] = [{ kind: 'ingest', factId: 'i2', packetId: 'P', sourceVersion: 1, completed: true, at: '2026-12-08T00:00:00Z' }];
    const proof = proofOf(snapshot({ packets: [packet({ completed: true })], facts }), states);
    expect(proof.confirmed.get(1)?.factId).toBe('i2');
  });

  it('an empty registration version is not replaced by an older one', () => {
    const p = packet({ completed: true, sourceVersion: 3, versions: [{ sourceVersion: 1, at: '2026-12-01T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] },
      { sourceVersion: 2, at: '2026-12-02T00:00:00Z', items: [] }, { sourceVersion: 3, at: '2026-12-04T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] }] });
    const facts: ShadowFact[] = [{ kind: 'signal_applied', factId: 's', packetId: 'P', registeredAt: '2026-12-03T00:00:00Z', at: '2026-12-05T00:00:00Z' }];
    expect(proofOf(snapshot({ packets: [p], facts })).confirmed.size).toBe(0);
  });

  it('a move updated during a hold does not revoke the proof made before it', () => {
    const set = { setId: 'B', createdAt: '2026-12-01T00:00:00Z', items: [{ detailId: 1, quantity: 2 }], disabledDetailIds: [], unresolvedCount: 0 };
    const states = new Map([[cardKey('bazisCutSet', 'B'), { confirmed: { 1: confirmation(2, 'm1', '2026-12-02T00:00:00Z') } }]]);
    const s = snapshot({ packets: [], bazisSets: [set], manualMoves: [{ cardKind: 'bazisCutSet', cardId: 'B', target: 'completed_laminated', at: '2026-12-09T00:00:00Z' }] });
    expect(deriveShadowProofs(s, states, () => true).cards.get(cardKey('bazisCutSet', 'B'))!.confirmed.get(1)?.qty).toBe(2);
  });

  it('a confirmation after the re-entry survives the departure', () => {
    const states = new Map([[cardKey('packet', 'P'), { completed: true, sourceVersion: 1,
      confirmed: { 1: { qty: 10, factId: 's', at: '2026-12-01T00:00:00Z', steps: [{ qty: 10, factId: 's', at: '2026-12-01T00:00:00Z', source: 'auto' as const }] } } }]]);
    const p = packet({ completed: true, sourceVersion: 3, items: [{ detailId: 1, quantity: 12 }], versions: [
      { sourceVersion: 1, at: '2026-12-01T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] }, { sourceVersion: 2, at: '2026-12-02T00:00:00Z', items: [] },
      { sourceVersion: 3, at: '2026-12-03T00:00:00Z', items: [{ detailId: 1, quantity: 12 }] }] });
    const facts: ShadowFact[] = [{ kind: 'ingest', factId: 'i2', packetId: 'P', sourceVersion: 2, completed: false, at: '2026-12-02T00:00:00Z' },
      { kind: 'ingest', factId: 'i3', packetId: 'P', sourceVersion: 3, completed: true, at: '2026-12-03T00:00:00Z' }];
    const proof = proofOf(snapshot({ packets: [p], facts }), states);
    expect(proof.confirmed.get(1)).toMatchObject({ qty: 12, factId: 'i3' });
  });

  it('re-entry confirmed with the same quantity keeps that confirmation', () => {
    const states = new Map([[cardKey('packet', 'P'), { completed: true, sourceVersion: 1,
      confirmed: { 1: { qty: 10, factId: 's', at: '2026-12-01T00:00:00Z', steps: [{ qty: 10, factId: 's', at: '2026-12-01T00:00:00Z', source: 'auto' as const }] } } }]]);
    const p = packet({ completed: true, sourceVersion: 3, versions: [
      { sourceVersion: 1, at: '2026-12-01T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] }, { sourceVersion: 2, at: '2026-12-02T00:00:00Z', items: [] },
      { sourceVersion: 3, at: '2026-12-03T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] }] });
    const facts: ShadowFact[] = [{ kind: 'ingest', factId: 'i2', packetId: 'P', sourceVersion: 2, completed: false, at: '2026-12-02T00:00:00Z' },
      { kind: 'ingest', factId: 'i3', packetId: 'P', sourceVersion: 3, completed: true, at: '2026-12-03T00:00:00Z' }];
    expect(proofOf(snapshot({ packets: [p], facts }), states).confirmed.get(1)).toMatchObject({ qty: 10, factId: 'i3' });
  });

  it('on first sight a departure in the version history drops the old proof', () => {
    const p = packet({ completed: true, sourceVersion: 3, versions: [
      { sourceVersion: 1, at: '2026-12-01T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] }, { sourceVersion: 2, at: '2026-12-02T00:00:00Z', items: [] },
      { sourceVersion: 3, at: '2026-12-03T00:00:00Z', items: [{ detailId: 1, quantity: 10 }] }] });
    const facts: ShadowFact[] = [{ kind: 'ingest', factId: 'i1', packetId: 'P', sourceVersion: 1, completed: true, at: '2026-12-01T00:00:00Z' }];
    expect(proofOf(snapshot({ packets: [p], facts })).confirmed.size).toBe(0);
  });

  it('an incompatible edit ends the declaration of the detail; a transfer to another order does not', () => {
    const states = new Map<string, ShadowSourceState>([[cardKey('packet', 'P'), { completed: true, confirmed: {},
      wholeOrder: { 3: 4, 5: 1 } }], ['detail:3', { confirmed: {}, fingerprint: 'old' }]]);
    const details = new Map([[1, detail(1)], [3, detail(3, { orderId: 2 })], [5, detail(5, { orderId: 7 })]]);
    const proof = proofOf(snapshot({ details, packets: [packet({ completed: true, wholeOrderIds: [2] })] }), states);
    expect([...proof.wholeOrder!]).toEqual([[5, 1]]);
  });

  it('withdrawing a corroborated manual source keeps the steps (and their round split)', () => {
    const states = new Map([[cardKey('packet', 'P'), { completed: true, confirmed: { 1: { qty: 12, factId: 'a', at: 'x', steps: [
      { qty: 10, factId: 'm', at: '2026-12-01T00:00:00Z', source: 'manual' as const }, { qty: 12, factId: 'a', at: '2026-12-05T00:00:00Z', source: 'auto' as const }] } } }]]);
    const proof = proofOf(snapshot({ packets: [packet({ completed: true, items: [{ detailId: 1, quantity: 12 }] })],
      facts: [{ kind: 'manual_move_deleted', factId: 'd', cardKind: 'packet', cardId: 'P', at: '2026-12-08T00:00:00Z' }] }), states);
    expect(proof.confirmed.get(1)?.steps.map((st) => st.qty)).toEqual([10, 12]);
  });

  it('a manual move of a packet without the version at the move is not checkable', () => {
    const p = packet({ versions: [] });
    const facts: ShadowFact[] = [{ kind: 'manual_move', factId: 'm', cardKind: 'packet', cardId: 'P', target: 'completed', at: '2026-12-07T00:00:00Z' }];
    const live = [{ cardKind: 'packet' as const, cardId: 'P', target: 'completed' as const, at: '2026-12-07T00:00:00Z' }];
    expect(proofOf(snapshot({ packets: [p], facts, manualMoves: live })).unprovable).toBe(true);
  });

  it('ingests of a packet are taken in source_version order', () => {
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

describe('«весь заказ» declared by a manual move', () => {
  const details = new Map([[1, detail(1)], [3, detail(3, { orderId: 2, quantity: 4 })]]);
  const marked = packet({ items: [], versions: [{ sourceVersion: 1, at: '2026-12-01T00:00:00Z', items: [] }], wholeOrderIds: [2] });
  const move: ShadowManualMove = { cardKind: 'packet', cardId: 'P', target: 'completed', at: '2026-12-07T00:00:00Z' };
  const moved: ShadowFact = { kind: 'manual_move', factId: 'm', cardKind: 'packet', cardId: 'P', target: 'completed', at: move.at };
  const seen = new Map<string, ShadowSourceState>([[cardKey('packet', 'P'), { confirmed: {}, completed: false }]]);
  const declared = new Map<string, ShadowSourceState>([[cardKey('packet', 'P'), { confirmed: {}, completed: false, wholeOrder: { 3: 4 } }]]);

  it('the first confirmation by hand declares the order; a later 👍 changes nothing', () => {
    const facts: ShadowFact[] = [moved, { kind: 'signal_applied', factId: 's', packetId: 'P', registeredAt: '2026-12-08T00:00:00Z', at: '2026-12-08T00:00:00Z' }];
    for (const run of [[moved], facts]) {
      const proof = proofOf(snapshot({ details, packets: [marked], facts: run, manualMoves: [move] }), seen);
      expect([...proof.wholeOrder!]).toEqual([[3, 4]]);
      expect(proof.wholeOrderUnprovable).toBeUndefined();
    }
  });

  it('a later growth of the order does not grow the declaration', () => {
    const grown = new Map([[3, detail(3, { orderId: 2, quantity: 9 })]]);
    expect([...proofOf(snapshot({ details: grown, packets: [marked], manualMoves: [move] }), declared).wholeOrder!]).toEqual([[3, 4]]);
  });

  it('a return, or a move that is gone, takes the declaration back', () => {
    expect(proofOf(snapshot({ details, packets: [marked] }), declared).wholeOrder).toBeUndefined();
    const facts: ShadowFact[] = [{ kind: 'production_return', factId: 'r', cardKind: 'packet', cardId: 'P', target: 'parsed', at: '2026-12-09T00:00:00Z' }];
    expect(proofOf(snapshot({ details, packets: [marked], facts }), declared).wholeOrder).toBeUndefined();
  });

  it('a move removed and made again between two runs declares the quantity of the new move', () => {
    const grown = new Map([[3, detail(3, { orderId: 2, quantity: 12 })]]);
    const facts: ShadowFact[] = [{ kind: 'manual_move_deleted', factId: 'd', cardKind: 'packet', cardId: 'P', at: '2026-12-06T00:00:00Z' }, moved];
    expect([...proofOf(snapshot({ details: grown, packets: [marked], facts, manualMoves: [move] }), declared).wholeOrder!]).toEqual([[3, 12]]);
  });

  it('the round at the mark decides, not the one open at the run', () => {
    const wholeOrder = (addedAt: string, closedAt: string | null, closeReason: string | null) => {
      const inRound = new Map([[3, detail(3, { orderId: 2, quantity: 4, rounds: [{ roundId: 5, addedAt, closedAt, closeReason }] })]]);
      return [...proofOf(snapshot({ details: inRound, packets: [marked], facts: [moved], manualMoves: [move] }), seen).wholeOrder!];
    };
    expect(wholeOrder('2026-12-08T00:00:00Z', null, null)).toEqual([[3, 4]]);
    expect(wholeOrder('2026-12-06T00:00:00Z', '2026-12-08T00:00:00Z', 'ready')).toEqual([]);
    expect(wholeOrder('2026-12-06T00:00:00Z', '2026-12-08T00:00:00Z', 'false_positive')).toEqual([[3, 4]]);
  });
});

describe('the doubt about a file whose only confirmation is removed', () => {
  // Written by hand, not every item matched: the composition at the move is unknown.
  const file = packet({ versions: [], unresolvedCount: 1, wholeOrderIds: [1] });
  const moved: ShadowFact = { kind: 'manual_move', factId: 'm', cardKind: 'packet', cardId: 'P', target: 'completed', at: '2026-12-05T00:00:00Z' };
  const removed: ShadowFact = { kind: 'manual_move_deleted', factId: 'd', cardKind: 'packet', cardId: 'P', at: '2026-12-06T00:00:00Z' };
  const known = packet({ completed: true });
  const thumb: ShadowFact = { kind: 'signal_applied', factId: 's', packetId: 'P', registeredAt: '2026-12-07T00:00:00Z', at: '2026-12-07T00:00:00Z' };
  const doubts = (proof: ReturnType<typeof proofOf>) => [proof.confirmed.size, proof.unprovable, !!proof.wholeOrderUnprovable];

  it('goes with it, in the same run and in a later one, with and without the journal of the removal', () => {
    const live: ShadowManualMove[] = [{ cardKind: 'packet', cardId: 'P', target: 'completed', at: moved.at }];
    const first = proofOf(snapshot({ packets: [file], manualMoves: live, facts: [moved] }));
    expect(doubts(first)).toEqual([1, true, true]);
    const states = new Map<string, ShadowSourceState>([[cardKey('packet', 'P'), { confirmed: Object.fromEntries(first.confirmed),
      unprovable: true, wholeOrderUnprovable: true }]]);
    expect(doubts(proofOf(snapshot({ packets: [file], facts: [moved, removed] })))).toEqual([0, false, false]);
    expect(doubts(proofOf(snapshot({ packets: [file], facts: [removed] }), states))).toEqual([0, false, false]);
    expect(doubts(proofOf(snapshot({ packets: [file] }), states))).toEqual([0, false, false]);
    // stored by a run before this rule
    expect(doubts(proofOf(snapshot({ packets: [file] }), new Map([[cardKey('packet', 'P'), { confirmed: {}, unprovable: true, wholeOrderUnprovable: true }]]))))
      .toEqual([0, false, false]);
  });

  it('a later confirmation of a known version is checkable', () => {
    expect(doubts(proofOf(snapshot({ packets: [known], facts: [removed, thumb] }), new Map([[cardKey('packet', 'P'),
      { confirmed: { 1: { ...confirmation(10, 'm', moved.at), steps: [{ qty: 10, factId: 'm', at: moved.at, source: 'manual' as const }] } }, unprovable: true }]]))))
      .toEqual([1, false, false]);
  });
});

describe('a 👍 that was held for a decision', () => {
  const applied = (at: string, factId = 's2', registeredAt = '2026-12-02T00:00:00Z'): ShadowFact =>
    ({ kind: 'signal_applied', factId, packetId: 'P', registeredAt, at });
  const items = [{ detailId: 1, quantity: 10 }, { detailId: 2, quantity: 5 }];
  const twoRows = packet({ completed: true, items, versions: [{ sourceVersion: 1, at: '2026-12-01T00:00:00Z', items }] });
  const confirmed = (proof: ReturnType<typeof proofOf>) => [...proof.confirmed].map(([d, c]) => [d, c.qty]);
  /** Both positions were confirmed; detail 2 changed: seen now (`fingerprint` differs) or by an earlier run (`changedAt`). */
  const states = (detail2: ShadowSourceState, own: Record<string, ShadowConfirmation>) => new Map<string, ShadowSourceState>([
    [cardKey('packet', 'P'), { confirmed: own, completed: true, sourceVersion: 1 }], ['detail:1', { confirmed: {}, fingerprint: 'f1' }], ['detail:2', detail2]]);
  const first = confirmation(10, 's1', '2026-12-01T12:00:00Z');
  const earlier = states({ confirmed: {}, fingerprint: 'f1', changedAt: '2026-12-05T00:00:00Z' }, { 1: first });

  it('does not bring back a detail edited after its registration, seen in an earlier run or in this one', () => {
    const run = (s: Map<string, ShadowSourceState>) => proofOf(snapshot({ packets: [twoRows], facts: [applied('2026-12-09T00:00:00Z')] }), s);
    expect(confirmed(run(earlier))).toEqual([[1, 10]]);
    const now = states({ confirmed: {}, fingerprint: 'f0' }, { 1: first, 2: confirmation(5, 's1', '2026-12-01T12:00:00Z') });
    expect(confirmed(run(now))).toEqual([[1, 10]]);
  });

  it('a signal registered after the edit, or applied at once, confirms the detail as it is now', () => {
    const run = (fact: ShadowFact) => proofOf(snapshot({ packets: [twoRows], facts: [fact] }), earlier);
    expect(confirmed(run(applied('2026-12-09T00:00:00Z', 's2', '2026-12-06T00:00:00Z')))).toEqual([[1, 10], [2, 5]]);
    expect(confirmed(run(applied('2026-12-02T00:10:00Z')))).toEqual([[1, 10], [2, 5]]);
  });

  it('does not prove the order of the marker as it is now, nor declare its edited detail', () => {
    const details = new Map([[1, detail(1)], [3, detail(3, { orderId: 2, quantity: 4 })], [4, detail(4, { orderId: 2, quantity: 6 })]]);
    const observed = new Map<string, ShadowSourceState>([[cardKey('packet', 'P'), { confirmed: {}, completed: false }],
      ['detail:4', { confirmed: {}, fingerprint: 'f1', changedAt: '2026-12-02T12:00:00Z' }]]);
    const run = (at: string) => proofOf(snapshot({ details, packets: [packet({ completed: true, wholeOrderIds: [2] })], facts: [applied(at)] }), observed);
    const prompt = run('2026-12-02T00:10:00Z');
    expect(prompt.wholeOrderUnprovable).toBeUndefined();
    expect([...prompt.wholeOrder!]).toEqual([[3, 4], [4, 6]]);
    const late = run('2026-12-04T00:00:00Z');
    expect(late.wholeOrderUnprovable).toBe(true);
    expect([...late.wholeOrder!]).toEqual([[3, 4]]);
    // The rows of the file itself stay proven.
    expect(confirmed(late)).toEqual([[1, 10]]);
  });
});

describe('«не кроить» on a Bazis position', () => {
  const live: ShadowManualMove = { cardKind: 'bazisCutSet', cardId: 'B', target: 'completed', at: '2026-12-02T00:00:00Z' };
  const key = cardKey('bazisCutSet', 'B');
  const run = (items: ShadowBazisSet['items'], states: Map<string, ShadowSourceState>, unresolvedCount = 0, facts: ShadowFact[] = []) => {
    const s = snapshot({ packets: [], bazisSets: [{ setId: 'B', createdAt: '2026-12-01T00:00:00Z', items, disabledDetailIds: [], unresolvedCount }], manualMoves: [live], facts });
    return deriveShadowProofs(s, states, never).cards.get(key)!;
  };
  const step = (qty: number) => ({ qty, factId: 'm', at: live.at, steps: [{ qty, factId: 'm', at: live.at, source: 'manual' as const }] });
  const stateOf = (proof: ReturnType<typeof run>) => new Map<string, ShadowSourceState>([[key, { confirmed: Object.fromEntries(proof.confirmed) }]]);

  it('switched off, the position loses its work; switched on again, it needs a new confirmation', () => {
    const states = new Map<string, ShadowSourceState>([[key, { confirmed: { 1: step(6), 2: step(3) } }]]);
    const both = [{ detailId: 1, quantity: 6 }, { detailId: 2, quantity: 3 }];
    expect(run(both, states).confirmed.get(1)?.qty).toBe(6);
    const off = run([both[1]!], states);
    expect([...off.confirmed.keys()]).toEqual([2]);
    expect([...run(both, stateOf(off)).confirmed.keys()]).toEqual([2]);
  });

  it('the same for the only position of a set', () => {
    const states = new Map<string, ShadowSourceState>([[key, { confirmed: { 1: step(6) } }]]);
    const off = run([], states);
    expect(off.confirmed.size).toBe(0);
    expect(run([{ detailId: 1, quantity: 6 }], stateOf(off)).confirmed.size).toBe(0);
  });

  it('removed and added again while the set was off the board, it needs a new confirmation', () => {
    const states = new Map<string, ShadowSourceState>([[key, { confirmed: { 1: step(6) }, absent: true }]]);
    const removed: ShadowFact = { kind: 'bazis_composition_changed', factId: 'r1', setId: 'B', at: '2026-12-05T00:00:00Z', removedDetailIds: [1] };
    expect(run([{ detailId: 1, quantity: 6 }], states, 0, [removed]).confirmed.size).toBe(0);
  });

  describe('a position added to a moved set', () => {
    const both = [{ detailId: 1, quantity: 6 }, { detailId: 2, quantity: 3 }];
    const moved = (factId: string, at: string): ShadowFact => ({ kind: 'manual_move', factId, cardKind: 'bazisCutSet', cardId: 'B', target: 'completed', at });
    const added: ShadowFact = { kind: 'bazis_composition_changed', factId: 'a1', setId: 'B', at: '2026-12-03T00:00:00Z' };
    const m1 = moved('m1', '2026-12-02T00:00:00Z'), m2 = moved('m2', '2026-12-04T00:00:00Z');

    it('is confirmed by the next move, which also ends the doubt about the set', () => {
      const doubtful = run(both, new Map(), 0, [m1, added]);
      expect([doubtful.confirmed.size, doubtful.unprovable]).toEqual([0, true]);
      const confirmedBy = (proof: typeof doubtful) => [...proof.confirmed].map(([d, c]) => [d, c.qty, c.factId]);
      const together = run(both, new Map(), 0, [m1, added, m2]);
      expect([confirmedBy(together), together.unprovable]).toEqual([[[1, 6, 'm2'], [2, 3, 'm2']], false]);
      const later = run(both, new Map([[key, { confirmed: {}, unprovable: true }]]), 0, [m2]);
      expect([confirmedBy(later), later.unprovable]).toEqual([[[1, 6, 'm2'], [2, 3, 'm2']], false]);
    });

    it('a move that is not in the journal confirms nothing', () => {
      const proof = run(both, new Map());
      expect([proof.confirmed.size, proof.unprovable]).toEqual([0, true]);
    });
  });

  it('a position that does not resolve (its order detail deleted) has not left the set', () => {
    const states = new Map<string, ShadowSourceState>([[key, { confirmed: { 1: step(6) } }]]);
    expect(run([], states, 1).confirmed.get(1)?.qty).toBe(6);
  });
});

describe('deriveBathProofs', () => {
  const bath = { bathId: '7', createdAt: '2026-12-01T00:00:00Z', complete: true, items: [{ detailId: 1, orderId: 1, quantity: 1 }] };
  const laminated = (cardId: string, qty: number) => row({ cardKind: 'bath', cardId, kind: 'laminated', detailId: 1, qty });
  const bathOf = (s: ShadowSnapshot) => deriveShadowProofs(s, new Map(), never).baths.get('7')!;

  it('a cascade lamination of the detail is unprovable; a manual one counts; a direct move always counts', () => {
    expect(bathOf(snapshot({ baths: [bath], details: new Map([[1, detail(1, { stageRank: 30, laminatedBy: 'cascade' })]]) })))
      .toEqual({ laminated: true, unprovable: true, withdrawn: false, autoReserveBlocked: false });
    expect(bathOf(snapshot({ baths: [bath], details: new Map([[1, detail(1, { stageRank: 30, laminatedBy: 'manual' })]]) })))
      .toMatchObject({ laminated: true, unprovable: false });
    expect(bathOf(snapshot({ baths: [bath], manualMoves: [{ cardKind: 'bath', cardId: '7', target: 'baths_laminated', at: '2026-12-02T00:00:00Z' }] })))
      .toMatchObject({ laminated: true, unprovable: false });
  });

  it('a bath moved back to `baths` blocks automatic reservation', () => {
    expect(bathOf(snapshot({ baths: [bath], manualMoves: [{ cardKind: 'bath', cardId: '7', target: 'baths', at: '2026-12-02T00:00:00Z' }] })))
      .toMatchObject({ autoReserveBlocked: true, laminated: false });
  });

  it('the stage rule applies only to a bath ready on the legacy board', () => {
    const details = new Map([[1, detail(1, { stageRank: 30, laminatedBy: 'manual' as const })]]);
    expect(bathOf(snapshot({ baths: [{ ...bath, legacyReady: false }], details })).laminated).toBe(false);
    expect(bathOf(snapshot({ baths: [{ ...bath, legacyReady: true }], details })).laminated).toBe(true);
  });

  it('one piece of stage lamination is credited to one bath (the oldest)', () => {
    const details = new Map([[1, detail(1, { quantity: 1, stageRank: 30, laminatedBy: 'manual' as const })]]);
    const two = [{ ...bath, legacyReady: true, items: [{ detailId: 1, orderId: 1, quantity: 1 }] },
      { bathId: '8', createdAt: '2026-12-02T00:00:00Z', complete: true, legacyReady: true, items: [{ detailId: 1, orderId: 1, quantity: 1 }] }];
    const proofs = deriveShadowProofs(snapshot({ baths: two, details }), new Map(), never).baths;
    expect([proofs.get('7')!.laminated, proofs.get('8')!.laminated]).toEqual([true, false]);
  });

  it('packing a laminated bath is not a withdrawal; a move back or a stage below «Закатан» is', () => {
    const packed = new Map([[1, detail(1, { stageRank: 50, laminatedBy: 'manual' as const })]]);
    expect(bathOf(snapshot({ baths: [bath], details: packed }))).toMatchObject({ laminated: false, withdrawn: false });
    const below = new Map([[1, detail(1, { stageRank: 20 })]]);
    expect(bathOf(snapshot({ baths: [bath], details: below })).withdrawn).toBe(true);
    expect(bathOf(snapshot({ baths: [bath], details: packed,
      manualMoves: [{ cardKind: 'bath', cardId: '7', target: 'baths_ready', at: '2026-12-02T00:00:00Z' }] })).withdrawn).toBe(true);
  });

  it('a bath move made while held asserts nothing', () => {
    const s = snapshot({ baths: [bath], manualMoves: [{ cardKind: 'bath', cardId: '7', target: 'baths_laminated', at: '2026-12-02T00:00:00Z' }] });
    expect(deriveShadowProofs(s, new Map(), () => true).baths.get('7')).toMatchObject({ laminated: false });
  });

  it('a lamination already recorded keeps its piece when an older bath becomes eligible', () => {
    const details = new Map([[1, detail(1, { quantity: 1, stageRank: 30, laminatedBy: 'manual' as const })]]);
    const two = [{ ...bath, legacyReady: true, items: [{ detailId: 1, orderId: 1, quantity: 1 }] },
      { bathId: '8', createdAt: '2026-12-02T00:00:00Z', complete: true, legacyReady: true, items: [{ detailId: 1, orderId: 1, quantity: 1 }] }];
    const proofs = deriveShadowProofs(snapshot({ baths: two, details }), new Map(), never, [laminated('8', 1)]).baths;
    expect([proofs.get('7')!.laminated, proofs.get('8')!.laminated]).toEqual([false, true]);
  });

  it('a direct move displaces a recorded stage lamination of the same piece', () => {
    const details = new Map([[1, detail(1, { quantity: 1, stageRank: 30, laminatedBy: 'manual' as const })]]);
    const two = [{ ...bath, legacyReady: true, items: [{ detailId: 1, orderId: 1, quantity: 1 }] },
      { bathId: '8', createdAt: '2026-12-02T00:00:00Z', complete: true, legacyReady: true, items: [{ detailId: 1, orderId: 1, quantity: 1 }] }];
    const s = snapshot({ baths: two, details, manualMoves: [{ cardKind: 'bath', cardId: '8', target: 'baths_laminated', at: '2026-12-03T00:00:00Z' }] });
    const proofs = deriveShadowProofs(s, new Map(), never, [laminated('7', 1)]).baths;
    expect(proofs.get('7')).toMatchObject({ laminated: false, withdrawn: true });
    expect(proofs.get('8')).toMatchObject({ laminated: true });
  });

  it('a lower order quantity alone never withdraws a recorded lamination', () => {
    const details = new Map([[1, detail(1, { quantity: 1, stageRank: 50, laminatedBy: 'manual' as const })]]);
    const proofs = deriveShadowProofs(snapshot({ baths: [{ ...bath, legacyReady: true, items: [{ detailId: 1, orderId: 1, quantity: 2 }] }], details }),
      new Map(), never, [laminated('7', 2)]).baths;
    expect(proofs.get('7')).toMatchObject({ withdrawn: false });
  });

  it('a bath off the board keeps its lamination and its pieces until a move back or a direct assertion of another bath', () => {
    const details = new Map([[1, detail(1, { quantity: 1, stageRank: 30, laminatedBy: 'manual' as const })]]);
    const proofs = (fields: Partial<ShadowSnapshot>) =>
      deriveShadowProofs(snapshot({ details, ...fields }), new Map(), never, [laminated('9', 1)]).baths;
    const move = (cardId: string, target: ShadowManualMove['target']): ShadowManualMove => ({ cardKind: 'bath', cardId, target, at: '2026-12-03T00:00:00Z' });
    expect(proofs({}).get('9')).toEqual({ laminated: false, unprovable: false, withdrawn: false, autoReserveBlocked: false });
    expect(proofs({ manualMoves: [move('9', 'baths')] }).get('9')).toMatchObject({ withdrawn: true });
    const next = proofs({ baths: [{ ...bath, legacyReady: true }] });
    expect([next.get('7')!.laminated, next.get('9')!.withdrawn]).toEqual([false, false]);
    const direct = proofs({ baths: [bath], manualMoves: [move('7', 'baths_laminated')] });
    expect([direct.get('7')!.laminated, direct.get('9')!.withdrawn]).toEqual([true, true]);
  });

  /** The rows a run leaves and the rows of the next run over the same data. */
  const twoRuns = (s: ShadowSnapshot, stored: ReturnType<typeof laminated>[]) => {
    const rowsAfter = (rows: typeof stored) => shadowProgressRows({ snapshot: s, proofs: deriveShadowProofs(s, new Map(), never, rows), stored: rows })
      .sort((a, b) => a.cardId.localeCompare(b.cardId) || a.detailId - b.detailId);
    const first = rowsAfter(stored);
    return [first, rowsAfter(first)];
  };

  it('the pieces of a withdrawn bath go to the next one in the same run', () => {
    const details = new Map([[1, detail(1, { quantity: 1, stageRank: 30, laminatedBy: 'manual' as const })],
      [2, detail(2, { quantity: 1, stageRank: 10 })]]);
    const s = snapshot({ details, baths: [
      { ...bath, legacyReady: true, items: [{ detailId: 1, orderId: 1, quantity: 1 }, { detailId: 2, orderId: 1, quantity: 1 }] },
      { bathId: '8', createdAt: '2026-12-02T00:00:00Z', complete: true, legacyReady: true, items: [{ detailId: 1, orderId: 1, quantity: 1 }] }] });
    const [first, second] = twoRuns(s, [laminated('7', 1), row({ cardKind: 'bath', cardId: '7', kind: 'laminated', detailId: 2, qty: 1 })]);
    expect(first).toEqual([laminated('8', 1)]);
    expect(second).toEqual(first);
  });

  it('a piece of an issued co-owner is credited to one bath only, also after its order is open again', () => {
    const laminatedDetail = (detailId: number, orderOpen = true) => [detailId,
      detail(detailId, { quantity: 1, stageRank: 30, laminatedBy: 'manual' as const, orderOpen, orderId: detailId })] as const;
    const items = (...ids: number[]) => ids.map((detailId) => ({ detailId, orderId: detailId, quantity: 1 }));
    const baths = [{ ...bath, legacyReady: true, items: items(1, 3) },
      { bathId: '8', createdAt: '2026-12-02T00:00:00Z', complete: true, legacyReady: true, items: items(2, 3) }];
    const of = (issuedOpen: boolean) => snapshot({ baths, details: new Map([laminatedDetail(1), laminatedDetail(2), laminatedDetail(3, issuedOpen)]) });
    const expected = [1, 3].map((detailId) => row({ cardKind: 'bath', cardId: '7', kind: 'laminated', detailId, qty: 1 }));
    const [first, second] = twoRuns(of(false), []);
    expect([first, second]).toEqual([expected, expected]);
    expect(twoRuns(of(true), second!)).toEqual([expected, expected]);
  });

  it('a direct bath is counted with its composition of this run, not the recorded one', () => {
    const details = new Map([[1, detail(1, { quantity: 2, stageRank: 30, laminatedBy: 'manual' as const })]]);
    const s = snapshot({ details, manualMoves: [{ cardKind: 'bath', cardId: '7', target: 'baths_laminated', at: '2026-12-03T00:00:00Z' }], baths: [
      { ...bath, legacyReady: true, items: [{ detailId: 1, orderId: 1, quantity: 2 }] },
      { bathId: '8', createdAt: '2026-12-02T00:00:00Z', complete: true, legacyReady: true, items: [{ detailId: 1, orderId: 1, quantity: 1 }] }] });
    const [first, second] = twoRuns(s, [laminated('7', 1)]);
    expect(first).toEqual([laminated('7', 2)]);
    expect(second).toEqual(first);
  });

  it('all packed without lamination is not lamination', () => {
    expect(bathOf(snapshot({ baths: [bath], details: new Map([[1, detail(1, { stageRank: 50, laminatedBy: 'cascade' })]]) })).laminated).toBe(false);
  });
});
