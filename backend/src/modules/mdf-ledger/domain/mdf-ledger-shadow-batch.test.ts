import { describe, expect, it } from 'vitest';
import {
  bathLaminationWrites, cardStateTargets, desiredCards, episodeDecisions, factCardKey, ledgerView, obligationInput, sourceStateUpdates, unappliedFacts,
  type ShadowLedgerSlice,
} from './mdf-ledger-shadow-batch';
import { compareShadow } from './mdf-ledger-shadow-compare';
import { shadowBatches, shadowComponents } from './mdf-ledger-shadow-components';
import type { ShadowProofs } from './mdf-ledger-shadow-facts';
import type { ShadowDetail, ShadowSnapshot } from './mdf-ledger-shadow-types';

const detail = (detailId: number, fields: Partial<ShadowDetail> = {}): ShadowDetail => ({
  detailId, orderId: 1, orderOpen: true, quantity: 2, stageRank: 10, laminatedBy: null, fingerprint: 'f', mdf: true, rounds: [], ...fields,
});
const snapshot = (fields: Partial<ShadowSnapshot> = {}): ShadowSnapshot => ({
  snapshotAt: '2026-12-16T00:00:00Z', details: new Map([[1, detail(1)], [2, detail(2)], [3, detail(3, { orderId: 2 })]]),
  packets: [{ packetId: 'P', sourceVersion: 1, createdAt: '2026-12-01T00:00:00Z', rework: false, items: [{ detailId: 1, quantity: 2 }],
    unresolvedCount: 0, wholeOrderIds: [], completed: true, returned: false, versions: [] }],
  bazisSets: [], baths: [{ bathId: '7', createdAt: '2026-12-02T00:00:00Z', complete: true, items: [{ detailId: 1, orderId: 1, quantity: 2 }] }],
  manualMoves: [], facts: [], thresholds: { packed: 50, laminated: 30, issued: 90 }, ...fields,
});
const empty: ShadowLedgerSlice = { memberships: [], balances: [], allocations: [], cardStates: new Map(), episodes: new Map(),
  quarantine: [], sourceStates: new Map() };
const proofs = (fields: Partial<ShadowProofs> = {}): ShadowProofs => ({
  cards: new Map([['packet:P', { confirmed: new Map([[1, { qty: 2, factId: 's1', at: '2026-12-03T00:00:00Z',
    steps: [{ qty: 2, factId: 's1', at: '2026-12-03T00:00:00Z', source: 'auto' as const }] }]]), revoked: new Map(),
    unprovable: false, completed: true }]]),
  baths: new Map([['7', { laminated: false, unprovable: false, withdrawn: false, autoReserveBlocked: false }]]), ...fields,
});

describe('shadow components (R2.6)', () => {
  it('ties cards through shared details and keeps unrelated cards apart; a stored membership is an edge too', () => {
    const s = snapshot({ bazisSets: [{ setId: 'B', createdAt: '2026-12-01T00:00:00Z', items: [{ detailId: 3, quantity: 1 }], unresolvedCount: 0 }] });
    const components = shadowComponents(s, [{ card: 'packet:Q', detailId: 3 }]);
    expect(components.map((c) => c.cards)).toEqual([['bath:7', 'packet:P'], ['bazisCutSet:B', 'packet:Q']]);
    expect(shadowBatches(components, 1).length).toBe(2);
    expect(shadowBatches(components, 500).length).toBe(1);
  });
});

describe('shadow batch decisions', () => {
  it('facts already applied to a card are skipped', () => {
    const facts = [{ kind: 'signal_applied' as const, factId: 's1', packetId: 'P', registeredAt: 'x', at: '2026-12-03T00:00:00Z' }];
    expect(factCardKey(facts[0])).toBe('packet:P');
    expect(unappliedFacts(facts, new Map([['packet:P', { confirmed: {}, appliedFacts: { s1: '2026-12-03T00:00:00Z' } }]]))).toEqual([]);
    expect(unappliedFacts(facts, new Map())).toHaveLength(1);
  });

  it('R2.2 / R3.4: a rework packet declares no «весь заказ»; an ordinary confirmed one declares the named order', () => {
    const s = snapshot({ packets: [{ ...snapshot().packets[0]!, wholeOrderIds: [2] }] });
    const p = proofs();
    p.cards.get('packet:P')!.wholeOrder = new Map([[3, { orderId: 2, qty: 2 }]]);
    const component = { cards: ['packet:P' as const], detailIds: [1, 3] };
    expect([...desiredCards(s, p, component)[0]!.wholeOrder!]).toEqual([[3, 2]]);
    const rework = snapshot({ packets: [{ ...s.packets[0]!, rework: true }] });
    expect(desiredCards(rework, p, component)[0]!.wholeOrder!.size).toBe(0);
    // codex r2-1: the declared detail moved to another order — no longer declared.
    const moved = snapshot({ ...s, details: new Map([...s.details, [3, detail(3, { orderId: 5 })]]) });
    expect(desiredCards(moved, p, component)[0]!.wholeOrder!.size).toBe(0);
  });

  it('R2.3 / R4.4: a provable lamination sets the laminated balance; its withdrawal returns it, released when moved to «baths»', () => {
    const m = { cardKind: 'bath' as const, cardId: '7', detailId: 1, scope: 'position' as const, generation: 1, orderId: 1, isRework: false, balanceGeneration: 1 };
    const component = { cards: ['bath:7' as const], detailIds: [1] };
    const laminated = proofs({ baths: new Map([['7', { laminated: true, unprovable: false, withdrawn: false, autoReserveBlocked: false }]]) });
    const set = bathLaminationWrites(snapshot(), laminated, component, { ...empty, memberships: [m] }, 5);
    expect(set.writes).toMatchObject([{ doneQty: 2, previous: 0, evidence: { kind: 'lamination_confirm' } }]);
    expect(set.laminatedBathIds).toEqual(['7']);
    const row = { progressId: 9, cardKind: 'bath' as const, cardId: '7', detailId: 1, orderId: 1, scope: 'position' as const,
      membershipGeneration: 1, membershipOpen: true, stage: 'laminated' as const, roundId: null, isRework: false, doneQty: 2 };
    const back = proofs({ baths: new Map([['7', { laminated: false, unprovable: false, withdrawn: true, autoReserveBlocked: true }]]) });
    const withdrawn = bathLaminationWrites(snapshot(), back, component, { ...empty, memberships: [m], balances: [row] }, 6);
    expect(withdrawn.writes).toMatchObject([{ progressId: 9, doneQty: 0, evidence: { kind: 'revoke' } }]);
    expect(withdrawn.returns).toEqual([{ bathId: '7', to: 'released' }]);
    // A cascade (unprovable) changes nothing.
    const cascade = proofs({ baths: new Map([['7', { laminated: true, unprovable: true, withdrawn: false, autoReserveBlocked: false }]]) });
    expect(bathLaminationWrites(snapshot(), cascade, component, { ...empty, memberships: [m], balances: [row] }, 7).writes).toEqual([]);
    // agy r1-1 / r1-8: packed after lamination — not asserted any more, not withdrawn: the balance stays, still attributed.
    const packed = proofs({ baths: new Map([['7', { laminated: false, unprovable: false, withdrawn: false, autoReserveBlocked: false }]]) });
    const kept = bathLaminationWrites(snapshot(), packed, component, { ...empty, memberships: [m], balances: [row] }, 8);
    expect(kept).toMatchObject({ writes: [], returns: [], laminatedBathIds: ['7'] });
    // codex r2-2: after a reset the recorded lamination is carried into the new generation.
    const carriedWrites = bathLaminationWrites(snapshot(), packed, component, { ...empty, memberships: [m] }, 9, new Map([['7', new Map([[1, 2]])]]));
    expect(carriedWrites.writes).toMatchObject([{ doneQty: 2, previous: 0 }]);
    // codex r4-1: a displaced lamination releases its consumption (the direct bath needs the piece).
    const displaced = proofs({ baths: new Map([['7', { laminated: false, unprovable: false, withdrawn: true, displaced: true, autoReserveBlocked: false }]]) });
    expect(bathLaminationWrites(snapshot(), displaced, component, { ...empty, memberships: [m], balances: [row] }, 11).returns)
      .toEqual([{ bathId: '7', to: 'released' }]);
    // codex r3-7: also when the current source is unprovable (cascade) — nothing new, the carried one is restored.
    const unprovable = proofs({ baths: new Map([['7', { laminated: true, unprovable: true, withdrawn: false, autoReserveBlocked: false }]]) });
    expect(bathLaminationWrites(snapshot(), unprovable, component, { ...empty, memberships: [m] }, 10, new Map([['7', new Map([[1, 2]])]])))
      .toMatchObject({ writes: [{ doneQty: 2 }], laminatedBathIds: ['7'] });
  });

  it('A.13 / R4.3: card states follow live manual moves, a held card keeps its stored state', () => {
    const component = { cards: ['bath:7' as const, 'packet:P' as const], detailIds: [1] };
    const s = snapshot({ manualMoves: [{ cardKind: 'bath', cardId: '7', target: 'baths', auditId: 'a', at: 'x' },
      { cardKind: 'packet', cardId: 'P', target: 'completed', auditId: 'b', at: 'x' }] });
    expect(cardStateTargets(s, component, empty)).toEqual([
      { card: 'bath:7', manualColumn: null, autoReserveBlocked: true }, { card: 'packet:P', manualColumn: 'completed', autoReserveBlocked: false }]);
    const held = { ...empty, episodes: new Map([['packet:P', { episodeId: 1, heldColumn: 'parsed', heldManualColumn: null }]]) };
    expect(cardStateTargets(s, component, held).map((t) => t.card)).toEqual(['bath:7']);
  });

  it('R2.2 / R3.7: an episode opens with the last column when the card becomes held, and closes after the round', () => {
    const round = [{ roundId: 4, addedAt: '2026-12-10T00:00:00Z', closedAt: null, closeReason: null }];
    const s = snapshot({ details: new Map([[1, detail(1, { rounds: round })]]) });
    const component = { cards: ['packet:P' as const], detailIds: [1] };
    const view = { cards: [{ card: 'packet:P' as const, column: 'parsed' as const, reason: 'awaiting_cut', notCheckable: null }], coverage: new Map() };
    const withState = { ...empty, sourceStates: new Map([['packet:P', { confirmed: {}, column: 'completed' }]]) };
    expect(episodeDecisions(s, proofs(), component, withState, view)).toEqual([
      { card: 'packet:P', op: 'open', heldColumn: 'completed', heldManualColumn: null, reasons: [{ orderId: 1, roundId: 4, detailId: 1 }] }]);
    const open = { ...empty, episodes: new Map([['packet:P', { episodeId: 3, heldColumn: 'completed', heldManualColumn: null }]]) };
    expect(episodeDecisions(snapshot(), proofs(), component, open, view)).toEqual([{ card: 'packet:P', op: 'close', episodeId: 3 }]);
    // codex r4-10: opened without a known column before the hold — marked for the whole episode.
    expect(episodeDecisions(s, proofs(), component, empty, view)[0]).toMatchObject({ op: 'open', columnUnknown: true });
    // codex r3-13: a move of an earlier round is not the placement of the current hold.
    const oldMove = snapshot({ details: new Map([[1, detail(1, { rounds: round })]]),
      manualMoves: [{ cardKind: 'packet', cardId: 'P', target: 'completed', auditId: 'a', at: '2026-12-01T00:00:00Z' }] });
    expect(episodeDecisions(oldMove, proofs(), component, withState, view, new Set(['packet:P']))[0]).toMatchObject({ op: 'open', heldManualColumn: null });
    // codex r2-12: the held placement was removed while still held — cleared.
    const placed = { ...empty, episodes: new Map([['packet:P', { episodeId: 4, heldColumn: 'parsed', heldManualColumn: 'completed' }]]) };
    expect(episodeDecisions(s, proofs(), component, placed, view)).toEqual([{ card: 'packet:P', op: 'held_manual', episodeId: 4, heldManualColumn: null }]);
  });

  it('codex r5-2: a manual move expires when the card composition changed since it was made', () => {
    const component = { cards: ['packet:P' as const], detailIds: [1] };
    const s = snapshot({ manualMoves: [{ cardKind: 'packet', cardId: 'P', target: 'completed', auditId: 'a', at: '2026-12-05T00:00:00Z' }] });
    const stale = { ...empty, sourceStates: new Map([['packet:P', { confirmed: {}, manual: { at: '2026-12-05T00:00:00Z', composition: '[[1,1]]' } }]]),
      cardStates: new Map([['packet:P', { manualColumn: 'completed', autoReserveBlocked: false }]]) };
    expect(cardStateTargets(s, component, stale)).toEqual([{ card: 'packet:P', manualColumn: null, autoReserveBlocked: false }]);
    const same = { ...stale, sourceStates: new Map([['packet:P', { confirmed: {}, manual: { at: '2026-12-05T00:00:00Z', composition: '[[1,2]]' } }]]) };
    expect(cardStateTargets(s, component, same)).toEqual([]);
  });

  it('agy r5-2: a switched-off Bazis row ties its detail into the component', () => {
    const s = snapshot({ bazisSets: [{ setId: 'B', createdAt: 'x', items: [], unresolvedCount: 0, disabledDetailIds: [3] }] });
    expect(shadowComponents(s, []).find((c) => c.cards.includes('bazisCutSet:B'))?.detailIds).toEqual([3]);
  });

  it('codex r4-7: a replaced bath with a stale episode is not frozen once its round is closed', () => {
    const m = { cardKind: 'bath' as const, cardId: '9', detailId: 1, scope: 'position' as const, generation: 1, orderId: 1, isRework: false, balanceGeneration: 1 };
    const before = { ...empty, memberships: [m], episodes: new Map([['bath:9', { episodeId: 1, heldColumn: 'baths', heldManualColumn: null }]]) };
    const component = { cards: ['bath:9' as const, 'bath:7' as const], detailIds: [1] };
    const input = obligationInput({ snapshot: snapshot(), proofs: proofs(), component, ledger: empty, before, laminationReturns: [], laminatedBathIds: [], balanceChanges: [] });
    expect(input.removedBaths).toMatchObject([{ bathId: '9', frozen: false }]);
  });

  it('ledger view: a cut-confirmed packet is «completed»; an unprovable one is not checkable', () => {
    const component = { cards: ['packet:P' as const], detailIds: [1] };
    const balance = { progressId: 1, cardKind: 'packet' as const, cardId: 'P', detailId: 1, orderId: 1, scope: 'position' as const,
      membershipGeneration: 1, membershipOpen: true, stage: 'cut' as const, roundId: null, isRework: false, doneQty: 2 };
    const view = ledgerView(snapshot(), proofs(), component, { ...empty, balances: [balance] }, { readyBathIds: [], bathProgress: [] });
    expect(view.cards).toEqual([{ card: 'packet:P', column: 'completed', reason: 'cut_confirmed', notCheckable: null, affected: [1] }]);
    expect(view.coverage.get(1)?.remaining).toBe(0);
    const p = proofs();
    p.cards.get('packet:P')!.unprovable = true;
    expect(ledgerView(snapshot(), p, component, { ...empty, balances: [balance] }, { readyBathIds: [], bathProgress: [] }).cards[0]!.notCheckable)
      .toBe('composition_at_confirmation_unknown');
  });

  it('source state keeps the proof, every applied fact (codex r1-8: a replay never applies one twice) and the last column', () => {
    const component = { cards: ['packet:P' as const], detailIds: [1] };
    const prior = { ...empty, sourceStates: new Map([['packet:P', { confirmed: {}, appliedFacts: { old: '2026-01-01T00:00:00Z', kept: '2026-12-15T00:00:00Z' } }]]) };
    const view = { cards: [{ card: 'packet:P' as const, column: 'completed' as const, reason: 'cut_confirmed', notCheckable: null }], coverage: new Map() };
    const facts = [{ kind: 'signal_applied' as const, factId: 's1', packetId: 'P', registeredAt: 'x', at: '2026-12-15T12:00:00Z' }];
    const updates = sourceStateUpdates(snapshot(), proofs(), component, prior, view, facts, '2026-12-14T00:00:00Z', []);
    expect(updates[0]).toMatchObject({ kind: 'packet', id: 'P', state: { confirmed: { 1: { qty: 2, factId: 's1' } }, column: 'completed',
      appliedFacts: { old: '2026-01-01T00:00:00Z', kept: '2026-12-15T00:00:00Z', s1: '2026-12-15T12:00:00Z' } } });
    expect(updates[1]).toEqual({ kind: 'detail', id: '1', state: { confirmed: {}, fingerprint: 'f' } });
  });
});

describe('compareShadow (R2.7)', () => {
  const base = { snapshot: snapshot(), coverage: new Map(), excludedDetailIds: new Set<number>(), legacyRemaining: new Map<number, number>(),
    legacyOrderColumns: new Map<number, string>(), orders: [], wholeOrderDetailIds: new Set<number>(), quarantinedDetailIds: new Set<number>() };

  it('classifies card columns: equal → nothing, outside the legacy scope → expected, held → expected, otherwise unexpected', () => {
    const cards = [{ card: 'packet:P' as const, column: 'completed' as const, reason: 'cut_confirmed', notCheckable: null },
      { card: 'bath:7' as const, column: 'baths' as const, reason: 'awaiting_set', notCheckable: null }];
    const same = compareShadow({ ...base, cards, legacyCards: [{ kind: 'packet', id: 'P', column: 'completed' }, { kind: 'bath', id: 'cut-result:7', column: 'baths' }] });
    expect(same.filter((m) => m.kind === 'card_column')).toEqual([]);
    const differ = compareShadow({ ...base, cards, legacyCards: [{ kind: 'packet', id: 'P', column: 'parsed' }] });
    expect(differ.filter((m) => m.kind === 'card_column').map((m) => [m.cardId, m.class, m.reason])).toEqual([
      ['P', 'unexpected', 'ledger_cut_confirmed'], ['7', 'expected', 'outside_legacy_scope']]);
    const held = compareShadow({ ...base, cards: [{ ...cards[0]!, reason: 'held' }], legacyCards: [{ kind: 'packet', id: 'P', column: 'parsed' }] });
    expect(held[0]).toMatchObject({ class: 'expected', reason: 'held_by_round' });
  });

  it('expected by design: terminal over a manual column, superseded/non-MDF legacy cards, legacy window, shared bath piece', () => {
    const withMove = snapshot({ manualMoves: [{ cardKind: 'packet', cardId: 'P', target: 'completed', auditId: 'a', at: 'x' }] });
    const terminal = compareShadow({ ...base, snapshot: withMove,
      cards: [{ card: 'packet:P', column: 'completed_laminated', reason: 'all_packed', notCheckable: null }],
      legacyCards: [{ kind: 'packet', id: 'P', column: 'completed' }] });
    expect(terminal.map((m) => m.reason)).toEqual(['terminal_over_manual_column']);
    const missing = compareShadow({ ...base, cards: [], legacyCards: [
      { kind: 'bath', id: 'cut-result:9', column: 'completed_baths', superseded: true }, { kind: 'bazisCutSet', id: 'H', column: 'parsed', mdf: false },
      { kind: 'packet', id: 'Q', column: 'completed', mdf: true }] });
    expect(missing.map((m) => [m.cardId, m.class, m.reason])).toEqual([
      ['9', 'expected', 'legacy_shows_superseded_result'], ['H', 'expected', 'not_mdf_card'], ['Q', 'unexpected', 'missing_in_ledger']]);
    const old = snapshot({ packets: [{ ...snapshot().packets[0]!, createdAt: '2026-09-01T00:00:00Z' }] });
    const window = compareShadow({ ...base, snapshot: old, cards: [{ card: 'bath:7', column: 'baths_ready', reason: 'bath_ready', notCheckable: null }],
      legacyCards: [{ kind: 'bath', id: 'cut-result:7', column: 'baths' }] });
    expect(window[0]).toMatchObject({ class: 'expected', reason: 'legacy_window_excludes_supply' });
    const shared = snapshot({ baths: [...snapshot().baths, { bathId: '8', createdAt: 'x', complete: true, items: [{ detailId: 1, orderId: 1, quantity: 2 }] }] });
    const piece = compareShadow({ ...base, snapshot: shared, cards: [{ card: 'bath:7', column: 'baths', reason: 'awaiting_set', notCheckable: null }],
      legacyCards: [{ kind: 'bath', id: 'cut-result:7', column: 'baths_ready' }, { kind: 'bath', id: 'cut-result:8', column: 'baths_ready' }] });
    expect(piece.filter((m) => m.cardId === '7')[0]).toMatchObject({ class: 'expected', reason: 'one_piece_one_bath' });
  });

  it('codex r2-15: a non-MDF detail in an open round keeps the order out of «ready»', () => {
    const round = [{ roundId: 9, addedAt: '2026-12-01T00:00:00Z', closedAt: null, closeReason: null }];
    const s2 = snapshot({ details: new Map([[1, detail(1)], [4, detail(4, { mdf: false, rounds: round })]]) });
    const covered = new Map([[1, { totalCut: 2, totalRolled: 0, creditedRolled: 0, creditedCut: 2, remaining: 0, excessCut: 0, excessRolled: 0,
      roundCut: 0, closedGenerationCut: 0, displayRemaining: 0 }]]);
    const out = compareShadow({ ...base, snapshot: s2, cards: [], legacyCards: [], coverage: covered,
      legacyOrderColumns: new Map([[1, 'orders']]), orders: [{ orderId: 1, statusName: 'Новый', hasNonMdfDetails: true }] });
    expect(out).toEqual([]);
  });

  it('classifies coverage and order columns; failed components are excluded', () => {
    const coverage = new Map([[1, { totalCut: 0, totalRolled: 0, creditedRolled: 0, creditedCut: 0, remaining: 2, excessCut: 0, excessRolled: 0,
      roundCut: 0, closedGenerationCut: 0, displayRemaining: 2 }]]);
    const out = compareShadow({ ...base, cards: [], legacyCards: [], coverage, legacyRemaining: new Map([[1, 0]]),
      legacyOrderColumns: new Map([[1, 'orders_ready']]), orders: [{ orderId: 1, statusName: 'Новый', hasNonMdfDetails: false }] });
    expect(out.map((m) => [m.kind, m.class, m.reason])).toEqual([
      ['detail_coverage_server', 'unexpected', 'remaining_differs'], ['order_column_client_port', 'unexpected', 'order_column_differs']]);
    expect(compareShadow({ ...base, cards: [], legacyCards: [], coverage, legacyRemaining: new Map([[1, 0]]),
      excludedDetailIds: new Set([1]) })).toEqual([]);
  });
});
