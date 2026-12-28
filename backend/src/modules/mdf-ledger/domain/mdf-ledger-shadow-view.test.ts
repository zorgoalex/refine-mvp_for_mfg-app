import { describe, expect, it } from 'vitest';
import { planMdfReservations } from './mdf-ledger-planner';
import { compareShadow } from './mdf-ledger-shadow-compare';
import { deriveShadowProofs, heldAtOf, heldMoves, type ShadowCardKey, type ShadowProofs } from './mdf-ledger-shadow-facts';
import { shadowProgressRows } from './mdf-ledger-shadow-rows';
import type { ShadowBazisSet, ShadowDetail, ShadowFact, ShadowManualMove, ShadowSnapshot, ShadowSourceState } from './mdf-ledger-shadow-types';
import { cardStateTargets, factCardKey, ledgerView, plannerBaths, sourceStateUpdates, unappliedFacts } from './mdf-ledger-shadow-view';
import { row } from './mdf-ledger.test-helpers';
import { detailTotals, type MdfCardState, type MdfProgressRow, type MdfReservation } from './mdf-ledger-types';

const detail = (detailId: number, fields: Partial<ShadowDetail> = {}): ShadowDetail => ({
  detailId, orderId: 1, orderOpen: true, quantity: 2, stageRank: 10, laminatedBy: null, fingerprint: 'f', mdf: true, rounds: [], ...fields,
});
const packet = { packetId: 'P', sourceVersion: 1, createdAt: '2026-12-01T00:00:00Z', rework: false, items: [{ detailId: 1, quantity: 2 }],
  unresolvedCount: 0, wholeOrderIds: [], completed: true, returned: false, versions: [] };
const snapshot = (fields: Partial<ShadowSnapshot> = {}): ShadowSnapshot => ({
  snapshotAt: '2026-12-16T00:00:00Z', details: new Map([[1, detail(1)], [2, detail(2)], [3, detail(3, { orderId: 2 })]]),
  packets: [packet], bazisSets: [],
  baths: [{ bathId: '7', createdAt: '2026-12-02T00:00:00Z', complete: true, items: [{ detailId: 1, orderId: 1, quantity: 2 }] }],
  manualMoves: [], facts: [], thresholds: { packed: 50, laminated: 30, issued: 90 }, ...fields,
});
const proofs = ({ unprovable = false, movedBack = false } = {}): ShadowProofs => ({
  cards: new Map([['packet:P', { confirmed: new Map([[1, { qty: 2, factId: 's1', at: '2026-12-03T00:00:00Z',
    steps: [{ qty: 2, factId: 's1', at: '2026-12-03T00:00:00Z', source: 'auto' }] }]]), unprovable, completed: true }]]),
  baths: new Map([['7', { laminated: false, unprovable: false, withdrawn: false, autoReserveBlocked: movedBack }]]),
});
// Detail 1 is in a rework round open since 10 December.
const inRound = new Map([[1, detail(1, { rounds: [{ roundId: 4, addedAt: '2026-12-10T00:00:00Z', closedAt: null, closeReason: null }] })]]);
const move = (cardId: string, target: ShadowManualMove['target'], at: string): ShadowManualMove =>
  ({ cardKind: cardId === '7' ? 'bath' : 'packet', cardId, target, at });
const state = (cardId: string, fields: Partial<MdfCardState>): MdfCardState =>
  ({ cardKind: cardId === '7' ? 'bath' : 'packet', cardId, heldColumn: null, heldRoundIds: [], noRefill: false, ...fields });
const cut2 = [row({ detailId: 1, qty: 2 })];

/** The steps of one run after the proofs. */
function run({ s = snapshot(), p = proofs(), rows = [], stored = new Map(), reservations = [], sourceStates = new Map(), heldMoves = new Set() }: {
  s?: ShadowSnapshot; p?: ShadowProofs; rows?: MdfProgressRow[]; stored?: Map<string, MdfCardState>; reservations?: MdfReservation[];
  sourceStates?: Map<string, ShadowSourceState>; heldMoves?: Set<string>;
}) {
  const totals = detailTotals(rows);
  const states = cardStateTargets({ snapshot: s, proofs: p, stored, sourceStates });
  const plan = planMdfReservations({ totals, reservations, baths: plannerBaths(s, stored, states, rows) });
  const view = ledgerView({ snapshot: s, proofs: p, rows, totals, plan, states, sourceStates, heldMoves });
  const card = (key: ShadowCardKey) => view.cards.find((c) => c.card === key)!;
  return { s, p, rows, totals, plan, view, card };
}

describe('facts of the cards', () => {
  it('facts already applied to a card are skipped', () => {
    const facts = [{ kind: 'signal_applied' as const, factId: 's1', packetId: 'P', registeredAt: 'x', at: '2026-12-03T00:00:00Z' }];
    expect(factCardKey(facts[0]!)).toBe('packet:P');
    expect(unappliedFacts(snapshot({ facts }), new Map([['packet:P', { confirmed: {}, appliedFacts: { s1: '2026-12-03T00:00:00Z' } }]]))).toEqual([]);
    expect(unappliedFacts(snapshot({ facts }), new Map())).toHaveLength(1);
  });

  it('facts of a card the run did not find wait for it', () => {
    const facts = [{ kind: 'manual_move' as const, factId: 'm1', cardKind: 'bath' as const, cardId: '9', target: 'baths' as const, at: '2026-12-03T00:00:00Z' }];
    expect(unappliedFacts(snapshot({ facts }), new Map())).toEqual([]);
  });
});

describe('card states', () => {
  const targets = (s: ShadowSnapshot, stored: MdfCardState[] = [], sourceStates: Array<[string, ShadowSourceState]> = [], p = proofs()) =>
    [...cardStateTargets({ snapshot: s, proofs: p, stored: new Map(stored.map((x) => [`${x.cardKind}:${x.cardId}`, x])), sourceStates: new Map(sourceStates) }).values()];

  it('a card without a hold has no state; a bath moved back to «baths» takes no pieces', () => {
    expect(targets(snapshot())).toEqual([]);
    expect(targets(snapshot(), [], [], proofs({ movedBack: true }))).toEqual([state('7', { noRefill: true })]);
  });

  it('a hold freezes the column of the last run and keeps it to its end', () => {
    const s = snapshot({ details: inRound });
    const known: Array<[string, ShadowSourceState]> = [['packet:P', { confirmed: {}, column: 'completed' }], ['bath:7', { confirmed: {}, column: 'baths_ready' }]];
    const held = [state('P', { heldColumn: 'completed', heldRoundIds: [4] }), state('7', { heldColumn: 'baths_ready', heldRoundIds: [4] })];
    expect(targets(s, [], known)).toEqual(held);
    expect(targets(s, held, [['packet:P', { confirmed: {}, column: 'parsed' }]])).toEqual(held);
    expect(targets(snapshot(), held)).toEqual([]);
  });

  it('noRefill does not change during a hold', () => {
    const s = snapshot({ details: inRound, packets: [] });
    const blocked = state('7', { heldColumn: 'baths', heldRoundIds: [4], noRefill: true });
    expect(targets(s, [blocked])).toEqual([blocked]);
    expect(targets(s, [{ ...blocked, noRefill: false }], [], proofs({ movedBack: true }))).toEqual([{ ...blocked, noRefill: false }]);
  });
});

describe('ledger view', () => {
  it('a cut-confirmed packet is «completed» and its bath ready; an unprovable one is not checkable, nor is its bath', () => {
    const { view } = run({ rows: cut2 });
    expect(view.cards).toEqual([
      { card: 'packet:P', column: 'completed', reason: 'cut_confirmed', notCheckable: null, affected: [1], uncertain: [] },
      { card: 'bath:7', column: 'baths_ready', reason: 'bath_ready', notCheckable: null, affected: [1], uncertain: [] }]);
    expect([1, 2].map((d) => view.coverage.get(d))).toEqual([0, 2]);
    const unprovable = run({ rows: cut2, p: proofs({ unprovable: true }) });
    expect(unprovable.view.cards.map((c) => c.notCheckable)).toEqual(['composition_at_confirmation_unknown', 'depends_on_unprovable_supply']);
  });

  it('work in every round confirms the cut of the card', () => {
    const rows = [row({ detailId: 1, qty: 1 }), row({ detailId: 1, qty: 1, roundId: 9 })];
    expect(run({ rows }).card('packet:P').column).toBe('completed');
    expect(run({ rows: rows.slice(0, 1) }).card('packet:P').column).toBe('parsed');
  });

  it('a file with only the «весь заказ» marker is confirmed by its declaration', () => {
    const s = snapshot({ packets: [{ ...packet, items: [], wholeOrderIds: [2] }] });
    expect(run({ s }).card('packet:P').column).toBeNull();
    expect(run({ s, rows: [row({ detailId: 3, qty: 2, kind: 'cut_whole_order' })] }).card('packet:P')).toMatchObject({ column: 'completed', affected: [3] });
  });

  it('an unverified marker leaves the file\'s own rows, and a bath of them, checkable', () => {
    // The file cut detail 1 (order 1) itself and names order 2 (detail 3) by its marker.
    const s = snapshot({ packets: [{ ...packet, wholeOrderIds: [2] }],
      baths: [...snapshot().baths, { bathId: '8', createdAt: '2026-12-02T00:00:00Z', complete: true, items: [{ detailId: 3, orderId: 2, quantity: 2 }] }] });
    const p = proofs();
    p.cards.get('packet:P')!.wholeOrderUnprovable = true;
    const mismatches = (rows: MdfProgressRow[]) => {
      const { view, totals } = run({ s, p, rows });
      const out = compareShadow({ snapshot: s, cards: view.cards, coverage: view.coverage, rows, totals, short: [], orders: [],
        legacyCards: [{ kind: 'packet', id: 'P', column: 'parsed' }, { kind: 'bath', id: 'cut-result:7', column: 'baths' }, { kind: 'bath', id: 'cut-result:8', column: 'baths_laminated' }],
        legacyRemaining: new Map([[1, 1], [3, 1]]), legacyOrderColumns: new Map() });
      return out.map((m) => [m.cardId ?? m.detailId, m.class, m.reason, m.ledgerValue]);
    };
    const own = [['P', 'unexpected', 'ledger_cut_confirmed', 'completed'], ['7', 'unexpected', 'ledger_bath_ready', 'baths_ready']];
    expect(mismatches([...cut2, row({ detailId: 3, qty: 2, kind: 'cut_whole_order' })])).toEqual([...own,
      ['8', 'not_checkable', 'depends_on_unprovable_supply', 'baths_ready'], [1, 'unexpected', 'remaining_differs', '0'], [3, 'not_checkable', 'unprovable_supply', '0']]);
    // Nothing could be declared: the named order is just as unknown.
    expect(mismatches(cut2)).toEqual([...own,
      ['8', 'not_checkable', 'depends_on_unprovable_supply', 'baths'], [1, 'unexpected', 'remaining_differs', '0'], [3, 'not_checkable', 'unprovable_supply', '2']]);
  });

  it('an unverified marker over the file\'s own order: only what its rows do not cover is uncertain', () => {
    const s = snapshot({ packets: [{ ...packet, wholeOrderIds: [1] }] });
    const p = proofs();
    p.cards.get('packet:P')!.wholeOrderUnprovable = true;
    const declared = [row({ detailId: 1, qty: 2, kind: 'cut_whole_order' }), row({ detailId: 2, qty: 2, kind: 'cut_whole_order' })];
    expect(run({ s, p, rows: [...cut2, ...declared] }).card('packet:P')).toMatchObject({ notCheckable: null, uncertain: [2] });
    expect(run({ s, p, rows: [row({ detailId: 1, qty: 1 }), ...declared] }).card('packet:P').uncertain).toEqual([1, 2]);
  });

  it('a laminated bath: every open position has its rows', () => {
    const laminated = row({ cardKind: 'bath', cardId: '7', detailId: 1, qty: 2, kind: 'laminated' });
    expect(run({ rows: [...cut2, laminated] }).card('bath:7').column).toBe('baths_laminated');
    expect(run({ rows: [...cut2, { ...laminated, qty: 1 }] }).card('bath:7').column).toBe('baths');
  });

  it('a manual move expires when the composition of the card changed since', () => {
    const at = '2026-12-05T00:00:00Z';
    const s = snapshot({ manualMoves: [move('P', 'completed', at)] });
    const seen = (composition: string) => run({ s, sourceStates: new Map([['packet:P', { confirmed: {}, manual: { at, composition } }]]) }).card('packet:P');
    expect(seen('[[1,1]]')).toMatchObject({ column: 'parsed', moveExpired: true });
    expect(seen('[[1,2]]')).toMatchObject({ column: 'completed', reason: 'manual' });
  });
});

describe('a card held by a round', () => {
  const s = snapshot({ details: inRound });
  const completed = new Map([['packet:P', { confirmed: {}, column: 'completed' as const }]]);

  it('stays in its column; only a move made during this hold places it', () => {
    expect(run({ s, sourceStates: completed }).card('packet:P')).toMatchObject({ column: 'completed', reason: 'held', notCheckable: null });
    const placed = (at: string) => run({ s: { ...s, manualMoves: [move('P', 'completed_laminated', at)] }, sourceStates: completed,
      heldMoves: new Set(['packet:P']) }).card('packet:P').column;
    expect(placed('2026-12-11T00:00:00Z')).toBe('completed_laminated');
    expect(placed('2026-12-01T00:00:00Z')).toBe('completed');
  });

  it('an unknown column is filled by the view and stays not checkable to the end of the hold', () => {
    const first = run({ s, rows: cut2 });
    expect(first.card('packet:P')).toMatchObject({ column: 'completed', notCheckable: 'held_column_unknown', heldColumnUnknown: true });
    expect(first.view.states.get('packet:P')).toEqual(state('P', { heldColumn: 'completed', heldRoundIds: [4] }));
    const updates = sourceStateUpdates({ snapshot: s, proofs: first.p, sourceStates: new Map(), view: first.view, facts: [] });
    const next = run({ s, rows: cut2, stored: first.view.states, sourceStates: new Map(updates.map((u) => [`${u.kind}:${u.id}`, u.state])) });
    expect(next.card('packet:P')).toMatchObject({ notCheckable: 'held_column_unknown', heldColumnUnknown: true });
  });

  it('its bath is frozen from the second run; pieces it holds without supply are reported', () => {
    const reservations = [{ bathId: 7, detailId: 1, qty: 2 }];
    const first = run({ s, reservations });
    expect([first.plan.reservations, first.plan.short]).toEqual([[], []]);
    const second = run({ s, reservations, stored: new Map([['bath:7', state('7', { heldColumn: 'baths_ready', heldRoundIds: [4] })]]) });
    expect(second.plan.reservations).toEqual(reservations);
    expect(compareShadow({ snapshot: s, ...second.view, rows: [], totals: second.totals, short: second.plan.short, legacyCards: [],
      legacyRemaining: new Map(), legacyOrderColumns: new Map(), orders: [] }).filter((m) => m.class === 'diagnostic')).toEqual([
      { kind: 'component_conflict', class: 'diagnostic', reason: 'frozen_bath_short', orderId: 1, detailId: 1, ledgerValue: '2' }]);
  });
});

describe('a round that began after another one closed between two runs', () => {
  it('is a hold of its own: the column of the ended hold is not taken over, nor its freeze', () => {
    const s = snapshot({ details: inRound });
    const laminated = row({ cardKind: 'bath', cardId: '7', detailId: 1, qty: 2, kind: 'laminated' });
    const { card, view } = run({ s, rows: [...cut2, laminated], reservations: [{ bathId: 7, detailId: 1, qty: 2 }],
      stored: new Map([['bath:7', state('7', { heldColumn: 'baths_ready', heldRoundIds: [3], noRefill: true })]]),
      sourceStates: new Map([['bath:7', { confirmed: {}, column: 'baths_ready' as const }]]) });
    expect(card('bath:7')).toMatchObject({ column: 'baths_laminated', notCheckable: 'held_column_unknown' });
    expect(view.states.get('bath:7')).toEqual(state('7', { heldColumn: 'baths_laminated', heldRoundIds: [4] }));
  });

  it('the reservations of its bath follow the supply in the first run', () => {
    const reservations = [{ bathId: 7, detailId: 1, qty: 2 }];
    const { plan } = run({ s: snapshot({ details: inRound }), reservations,
      stored: new Map([['bath:7', state('7', { heldColumn: 'baths_ready', heldRoundIds: [3] })]]) });
    expect([plan.reservations, plan.short]).toEqual([[], []]);
  });
});

describe('source states', () => {
  it('keep the proof, every applied fact and the last column', () => {
    const sourceStates = new Map([['packet:P', { confirmed: {}, appliedFacts: { old: '2026-01-01T00:00:00Z', kept: '2026-12-15T00:00:00Z' } }]]);
    const facts = [{ kind: 'signal_applied' as const, factId: 's1', packetId: 'P', registeredAt: 'x', at: '2026-12-15T12:00:00Z' }];
    const { s, p, view } = run({ rows: cut2, sourceStates });
    const updates = sourceStateUpdates({ snapshot: s, proofs: p, sourceStates, view, facts });
    expect(updates.map((u) => `${u.kind}:${u.id}`)).toEqual(['packet:P', 'bath:7', 'detail:1']);
    expect(updates[0]!.state).toMatchObject({ confirmed: { 1: { qty: 2, factId: 's1' } }, column: 'completed',
      appliedFacts: { old: '2026-01-01T00:00:00Z', kept: '2026-12-15T00:00:00Z', s1: '2026-12-15T12:00:00Z' } });
    expect(updates[2]!.state).toEqual({ confirmed: {}, fingerprint: 'f' });
  });

  it('remember the run that saw an edited detail, also when nothing proves it any more', () => {
    const later = (s: ShadowSnapshot, sourceStates: Map<string, ShadowSourceState>) => {
      const { p, view } = run({ s, sourceStates });
      return sourceStateUpdates({ snapshot: s, proofs: p, sourceStates, view, facts: [] }).filter((u) => u.kind === 'detail').map((u) => [u.id, u.state]);
    };
    const s = snapshot();
    const changed = { confirmed: {}, fingerprint: 'f', changedAt: s.snapshotAt };
    const known = { confirmed: {}, fingerprint: 'f' };
    // Detail 2 has no proof.
    expect(later(s, new Map([['detail:1', known], ['detail:2', { confirmed: {}, fingerprint: 'f0' }]]))).toEqual([['2', changed]]);
    // Later runs keep it.
    expect(later({ ...s, snapshotAt: '2026-12-17T00:00:00Z' }, new Map([['detail:1', known], ['detail:2', changed]]))).toEqual([]);
  });

  it('mark a card the run did not find, once, and clear the mark when it is back', () => {
    const known: ShadowSourceState = { confirmed: {}, appliedFacts: { s1: '2026-12-03T00:00:00Z' }, column: 'completed' };
    const after = (s: ShadowSnapshot, state: ShadowSourceState) => {
      const sourceStates = new Map([['packet:P', state], ['detail:9', { confirmed: {}, fingerprint: 'f' }]]);
      const p: ShadowProofs = s.packets.length ? proofs() : { cards: new Map(), baths: new Map() };
      const { view } = run({ s, p, sourceStates });
      return sourceStateUpdates({ snapshot: s, proofs: p, sourceStates, view, facts: [] }).filter((u) => u.id === 'P' || u.id === '9');
    };
    const gone = snapshot({ packets: [], baths: [] });
    expect(after(gone, known)).toEqual([{ kind: 'packet', id: 'P', state: { ...known, absent: true } }]);
    expect(after(gone, { ...known, absent: true })).toEqual([]);
    const [back] = after(snapshot(), { ...known, absent: true });
    expect(back!.state).toMatchObject({ appliedFacts: known.appliedFacts });
    expect(back!.state).not.toHaveProperty('absent');
  });

  it('an edit of a detail while its card is off the board revokes the work before the card is back', () => {
    const at = '2026-12-03T00:00:00Z';
    const step = { qty: 2, factId: 's1', at };
    let states = new Map<string, ShadowSourceState>([['detail:1', { confirmed: {}, fingerprint: 'f' }], ['detail:3', { confirmed: {}, fingerprint: 'f' }],
      ['packet:P', { completed: true, confirmed: { 1: { ...step, steps: [{ ...step, source: 'auto' }] } }, wholeOrder: { 3: 2 }, appliedFacts: { s1: at } }]]);
    const next = (snapshotAt: string, fields: Partial<ShadowSnapshot>) => {
      const s = snapshot({ snapshotAt, baths: [], ...fields });
      const p = deriveShadowProofs(s, states, () => false);
      const { view } = run({ s, p, sourceStates: states });
      const updates = sourceStateUpdates({ snapshot: s, proofs: p, sourceStates: states, view, facts: s.facts });
      states = new Map([...states, ...updates.map((u) => [`${u.kind}:${u.id}`, u.state] as const)]);
      return updates.map((u) => `${u.kind}:${u.id}`);
    };
    const proven = () => [Object.keys(states.get('packet:P')!.confirmed), states.get('packet:P')!.wholeOrder];
    const edited = new Map([[1, detail(1, { fingerprint: 'g' })], [3, detail(3, { orderId: 2, fingerprint: 'g' })]]);
    next('2026-12-10T00:00:00Z', { packets: [] });
    expect(proven()).toEqual([['1'], { 3: 2 }]);
    expect(next('2026-12-11T00:00:00Z', { packets: [], details: edited })).toEqual(['packet:P', 'detail:1', 'detail:3']);
    expect(next('2026-12-12T00:00:00Z', { packets: [], details: edited })).toEqual([]);
    next('2026-12-13T00:00:00Z', { details: edited });
    expect(proven()).toEqual([[], {}]);
    // A new confirmation is of the detail as it is now.
    next('2026-12-14T00:00:00Z', { details: edited, packets: [{ ...packet, versions: [{ sourceVersion: 1, at: '2026-12-01T00:00:00Z', items: packet.items }] }],
      facts: [{ kind: 'signal_applied', factId: 's2', packetId: 'P', registeredAt: '2026-12-13T12:00:00Z', at: '2026-12-13T12:00:00Z' }] });
    expect(proven()[0]).toEqual(['1']);
  });

  it('keep the composition a manual move was first seen with', () => {
    const at = '2026-12-05T00:00:00Z';
    const s = snapshot({ manualMoves: [move('P', 'completed', at)] });
    const manualAfter = (sourceStates: Map<string, ShadowSourceState>) => {
      const { p, view } = run({ s, sourceStates });
      return sourceStateUpdates({ snapshot: s, proofs: p, sourceStates, view, facts: [] })[0]!.state.manual;
    };
    expect(manualAfter(new Map())).toEqual({ at, composition: '[[1,2]]' });
    expect(manualAfter(new Map([['packet:P', { confirmed: {}, manual: { at, composition: '[[1,1]]' } }]]))).toEqual({ at, composition: '[[1,1]]' });
    expect(manualAfter(new Map([['packet:P', { confirmed: {}, manual: { at: '2026-12-04T00:00:00Z', composition: '[[1,1]]' } }]])))
      .toEqual({ at, composition: '[[1,2]]' });
  });
});

describe('several runs, from the facts to the comparison', () => {
  /** Runs one after another over the same ledger; `next` returns what the run left and every difference with the board. */
  const ledger = () => {
    let sourceStates = new Map<string, ShadowSourceState>();
    let stored: MdfProgressRow[] = [];
    let reservations: MdfReservation[] = [];
    return (s: ShadowSnapshot, legacyCards: Parameters<typeof compareShadow>[0]['legacyCards'], legacyRemaining = 0) => {
      const facts = unappliedFacts(s, sourceStates);
      const heldAt = heldAtOf(s);
      const p = deriveShadowProofs({ ...s, facts }, sourceStates, heldAt, stored, s.facts);
      const rows = shadowProgressRows({ snapshot: s, proofs: p, stored });
      const { totals, plan, view } = run({ s, p, rows, reservations, sourceStates, heldMoves: heldMoves(s, heldAt) });
      const updates = sourceStateUpdates({ snapshot: s, proofs: p, sourceStates, view, facts });
      sourceStates = new Map([...sourceStates, ...updates.map((u) => [`${u.kind}:${u.id}`, u.state] as const)]);
      stored = rows;
      reservations = plan.reservations;
      const differences = compareShadow({ snapshot: s, ...view, rows, totals, short: plan.short, legacyCards, orders: [],
        legacyRemaining: new Map([...view.coverage.keys()].map((d) => [d, legacyRemaining])), legacyOrderColumns: new Map() });
      return { rows, reservations, columns: Object.fromEntries(view.cards.map((c) => [c.card, c.column])),
        differences: differences.map((m) => [m.cardId ?? m.detailId, m.class, m.reason]) };
    };
  };

  describe('a moved Bazis set', () => {
    const at = '2026-12-05T00:00:00Z', later = '2026-12-07T00:00:00Z', last = '2026-12-09T00:00:00Z';
    const moved = (factId: string, time: string, target = 'completed'): ShadowFact => ({ kind: 'manual_move', factId, cardKind: 'bazisCutSet', cardId: 'B', target, at: time });
    const live = (time: string): ShadowManualMove => ({ cardKind: 'bazisCutSet', cardId: 'B', target: 'completed', at: time });
    /** A position edited: its count by default, `'film'` — nothing the cut depends on. */
    const edited = (factId: string, time: string, what: boolean | 'film' = false): ShadowFact => ({ kind: 'bazis_detail_updated', factId, setId: 'B', detailId: 1,
      incompatible: what === true, quantityChanged: what === false, at: time });
    const changed = (factId: string, time: string, removedDetailIds: number[] = []): ShadowFact =>
      ({ kind: 'bazis_composition_changed', factId, setId: 'B', at: time, removedDetailIds });
    const set = (quantities: Record<number, number>, fields: Partial<ShadowBazisSet> = {}): ShadowBazisSet => ({ setId: 'B', createdAt: '2026-12-01T00:00:00Z',
      items: Object.entries(quantities).map(([d, quantity]) => ({ detailId: Number(d), quantity })), disabledDetailIds: [], unresolvedCount: 0, ...fields });
    /** Detail 1 in 6 pieces, all of them in bath 7. */
    const base = (fields: Partial<ShadowSnapshot>) => snapshot({ details: new Map([[1, detail(1, { quantity: 6 })]]), packets: [],
      baths: [{ bathId: '7', createdAt: '2026-12-02T00:00:00Z', complete: true, items: [{ detailId: 1, orderId: 1, quantity: 6 }] }], ...fields });
    const board = (bath: string) => [{ kind: 'bazisCutSet' as const, id: 'B', column: 'completed' }, { kind: 'bath' as const, id: 'cut-result:7', column: bath }];
    const cut = (qty: number, detailId = 1) => row({ cardKind: 'bazisCutSet', cardId: 'B', detailId, qty });
    const reserved = [{ bathId: 7, detailId: 1, qty: 6 }];
    const nothing = { rows: [], reservations: [] };
    /** The same state for two runs. */
    const twice = (next: ReturnType<typeof ledger>, s: ShadowSnapshot, bath: string, expected: object, remaining = 0) => {
      for (const _ of [1, 2]) expect(next(s, board(bath), remaining)).toMatchObject(expected);
    };

    it('edited since the move, it proves nothing until the next move', () => {
      const next = ledger();
      const facts = [moved('m1', at), changed('a1', later)];
      twice(next, base({ bazisSets: [set({ 1: 6 })], manualMoves: [live(at)], facts }), 'baths_ready', { ...nothing,
        columns: { 'bazisCutSet:B': 'completed', 'bath:7': 'baths' },
        differences: [['7', 'not_checkable', 'depends_on_unprovable_supply'], [1, 'not_checkable', 'unprovable_supply']] });
      twice(next, base({ bazisSets: [set({ 1: 6 })], manualMoves: [live(last)], facts: [...facts, moved('m2', last)] }), 'baths_ready',
        { rows: [cut(6)], reservations: reserved, columns: { 'bath:7': 'baths_ready' } });
    });

    it('an edit that waited for the move to commit is dated before it, and still counts as made since', () => {
      const before = (seconds: number) => new Date(Date.parse(at) - seconds * 1000).toISOString();
      const s = (seconds: number) => base({ bazisSets: [set({ 1: 6 })], manualMoves: [live(at)], facts: [changed('a1', before(seconds)), moved('m1', at)] });
      twice(ledger(), s(5), 'baths_ready', nothing);
      twice(ledger(), s(120), 'baths_ready', { rows: [cut(6)], reservations: reserved });
      // The same when a run saw the edit before the move committed, and the next one sees the move.
      const split = ledger();
      twice(split, base({ bazisSets: [set({ 1: 6 })], facts: [changed('a1', before(5))] }), 'baths_ready', nothing);
      twice(split, s(5), 'baths_ready', nothing);
    });

    it('an edit of the film alone, before the move or after it, leaves the move a confirmation', () => {
      const film = (seconds: number) => edited('f1', new Date(Date.parse(at) + seconds * 1000).toISOString(), 'film');
      const confirmed = { rows: [cut(6)], reservations: reserved, columns: { 'bath:7': 'baths_ready' }, differences: [] };
      for (const seconds of [-5, 5]) {
        const s = base({ bazisSets: [set({ 1: 6 })], manualMoves: [live(at)], facts: [film(seconds), moved('m1', at)] });
        twice(ledger(), s, 'baths_ready', confirmed);
        // A run between the two: first the earlier of them alone.
        const split = ledger();
        split({ ...s, manualMoves: seconds < 0 ? [] : s.manualMoves, facts: [seconds < 0 ? film(seconds) : moved('m1', at)] }, board('baths_ready'), 0);
        twice(split, s, 'baths_ready', confirmed);
      }
    });

    it('a position lowered between the runs: the ledger keeps the pieces cut, the difference is expected', () => {
      const next = ledger();
      const before = base({ bazisSets: [set({ 1: 6 })], manualMoves: [live(at)], facts: [moved('m1', at)] });
      twice(next, before, 'baths_ready', { rows: [cut(6)], reservations: reserved, differences: [] });
      // The legacy board counts the 4 pieces of now: 2 are missing.
      twice(next, { ...before, bazisSets: [set({ 1: 4 })], facts: [...before.facts, edited('u1', later)] }, 'baths', { rows: [cut(6)], reservations: reserved,
        differences: [['7', 'expected', 'bazis_position_reduced'], [1, 'expected', 'bazis_position_reduced']] }, 2);
    });

    it('a set that got the number of a deleted one inherits neither its cut nor its move', () => {
      const old = base({ bazisSets: [set({ 1: 6 })], manualMoves: [live(at)], facts: [moved('m1', at)] });
      const recreated = { ...old, bazisSets: [set({ 1: 6 }, { createdAt: last })] };
      twice(ledger(), recreated, 'baths_ready', nothing);
      const next = ledger();
      twice(next, old, 'baths_ready', { rows: [cut(6)], reservations: reserved });
      twice(next, recreated, 'baths_ready', nothing);
      const again = '2026-12-10T00:00:00Z';
      twice(next, { ...recreated, manualMoves: [live(again)], facts: [...old.facts, moved('m2', again)] }, 'baths_ready', { rows: [cut(6)], reservations: reserved });
    });

    describe('and a rework round', () => {
      const rounds = [{ roundId: 4, addedAt: '2026-12-04T00:00:00Z', closedAt: '2026-12-06T00:00:00Z', closeReason: 'ready' }];
      const withRound = (detailId: number, quantity: number) => new Map([[1, detail(1, { quantity: 6 })], [2, detail(2, { quantity: 3 })],
        [detailId, detail(detailId, { quantity, rounds })]]);

      it('a position in the round at the move, switched off since, does not make the move a confirmation', () => {
        const next = ledger();
        const s = base({ details: withRound(2, 3), bazisSets: [set({ 1: 6 }, { disabledDetailIds: [2] })], manualMoves: [live(at)],
          facts: [moved('m1', at), { ...edited('u1', later, true), detailId: 2 } as ShadowFact] });
        twice(next, s, 'baths_ready', nothing);
        // The same when an earlier run saw the move while the position was still there.
        const seen = ledger();
        twice(seen, { ...s, bazisSets: [set({ 1: 6, 2: 3 })], facts: [moved('m1', at)] }, 'baths_ready', nothing);
        twice(seen, s, 'baths_ready', nothing);
      });

      it('a position in the round at the move, its order detail deleted since, does not make the move a confirmation', () => {
        const next = ledger();
        const s = base({ bazisSets: [set({ 1: 6 }, { unresolvedCount: 1 })], manualMoves: [live(at)], facts: [moved('m1', at)] });
        twice(next, s, 'baths_ready', nothing);
        // A confirmation an earlier run made before the deletion stays.
        const seen = ledger();
        twice(seen, { ...s, bazisSets: [set({ 1: 6, 2: 3 })], details: new Map([[1, detail(1, { quantity: 6 })], [2, detail(2, { quantity: 3 })]]) },
          'baths_ready', { rows: [cut(6), cut(3, 2)] });
        twice(seen, s, 'baths_ready', { rows: [cut(6)], reservations: reserved });
      });

      it('a position added later does not take back the confirmation of the others', () => {
        const next = ledger();
        const before = base({ details: withRound(2, 3), bazisSets: [set({ 1: 6 })], manualMoves: [live(at)], facts: [moved('m1', at)] });
        twice(next, before, 'baths_ready', { rows: [cut(6)], reservations: reserved });
        twice(next, { ...before, bazisSets: [set({ 1: 6, 2: 3 })], facts: [...before.facts, changed('a1', later)] }, 'baths_ready', { rows: [cut(6)], reservations: reserved });
      });
    });

    describe('returned from «Закатаны» to «Распилены»', () => {
      const returned: ShadowFact = { kind: 'production_return', factId: 'r1', cardKind: 'bazisCutSet', cardId: 'B', target: 'completed', at };
      const history = [moved('m1', '2026-12-03T00:00:00Z', 'completed_laminated'), returned];

      it('keeps its cut', () => {
        twice(ledger(), base({ bazisSets: [set({ 1: 6 })], manualMoves: [live(at)], facts: history }), 'baths_ready', { rows: [cut(6)], reservations: reserved });
      });

      it('with no move in the journal it is not checkable, whether or not an earlier run knew the set', () => {
        const s = base({ bazisSets: [set({ 1: 6 })], manualMoves: [live(at)], facts: [returned] });
        const expected = { ...nothing, differences: [['7', 'not_checkable', 'depends_on_unprovable_supply'], [1, 'not_checkable', 'unprovable_supply']] };
        twice(ledger(), s, 'baths_ready', expected);
        const next = ledger();
        next({ ...s, manualMoves: [], facts: [] }, board('baths'), 6);
        twice(next, s, 'baths_ready', expected);
      });

      it.each([['switched off and on again', [edited('u1', later, true), edited('u2', last, true)]], ['given another size', [edited('u1', later, true)]]])(
        'a position %s since needs a new confirmation, also when the return is all the journal has', (_, edits) => {
          for (const facts of [[...history, ...edits], [returned, ...edits]]) {
            twice(ledger(), base({ bazisSets: [set({ 1: 6 })], manualMoves: [live(at)], facts }), 'baths_ready', nothing);
          }
          const next = ledger();
          const before = base({ bazisSets: [set({ 1: 6 })], manualMoves: [live(at)], facts: history });
          twice(next, before, 'baths_ready', { rows: [cut(6)] });
          twice(next, { ...before, facts: [...history, ...edits] }, 'baths_ready', nothing);
        });
    });
  });

  it('two laminated baths share a piece of an issued order: the second one is «one piece, one bath»', () => {
    const next = ledger();
    const laminated = (detailId: number, orderOpen = true) =>
      [detailId, detail(detailId, { orderId: detailId, quantity: 1, stageRank: 30, laminatedBy: 'manual', orderOpen })] as const;
    const items = (...ids: number[]) => ids.map((detailId) => ({ detailId, orderId: detailId, quantity: 1 }));
    const cut = [{ detailId: 1, quantity: 1 }, { detailId: 2, quantity: 1 }];
    const at = '2026-12-03T00:00:00Z';
    const s = snapshot({ details: new Map([laminated(1), laminated(2), laminated(3, false)]),
      packets: [{ ...packet, items: cut, versions: [{ sourceVersion: 1, at: '2026-12-01T00:00:00Z', items: cut }] }],
      facts: [{ kind: 'signal_applied', factId: 's1', packetId: 'P', registeredAt: at, at }],
      baths: [{ bathId: '7', createdAt: '2026-12-02T00:00:00Z', complete: true, legacyReady: true, items: items(1, 3) },
        { bathId: '8', createdAt: '2026-12-02T12:00:00Z', complete: true, legacyReady: true, items: items(2, 3) }] });
    const onBoard = [{ kind: 'packet' as const, id: 'P', column: 'completed' }, { kind: 'bath' as const, id: 'cut-result:7', column: 'baths_laminated' },
      { kind: 'bath' as const, id: 'cut-result:8', column: 'baths_laminated' }];
    const expected = {
      rows: [row({ detailId: 1, qty: 1 }), row({ detailId: 2, qty: 1 }),
        ...[1, 3].map((detailId) => row({ cardKind: 'bath', cardId: '7', detailId, qty: 1, kind: 'laminated' }))],
      reservations: [{ bathId: 8, detailId: 2, qty: 1 }],
      columns: { 'packet:P': 'completed', 'bath:7': 'baths_laminated', 'bath:8': 'baths_ready' },
      differences: [['8', 'expected', 'one_piece_one_bath']] };
    expect(next(s, onBoard)).toEqual(expected);
    expect(next(s, onBoard)).toEqual(expected);
  });
});
