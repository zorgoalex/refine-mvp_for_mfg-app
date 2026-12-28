import { describe, expect, it } from 'vitest';
import { computeCoverage } from './mdf-ledger-coverage';
import { compareShadow, type ShadowCompareInput } from './mdf-ledger-shadow-compare';
import type { ShadowBazisSet, ShadowDetail, ShadowSnapshot } from './mdf-ledger-shadow-types';
import type { ShadowLedgerCardView } from './mdf-ledger-shadow-view';
import { row } from './mdf-ledger.test-helpers';
import { detailTotals, type MdfProgressRow } from './mdf-ledger-types';

const detail = (detailId: number, fields: Partial<ShadowDetail> = {}): ShadowDetail => ({
  detailId, orderId: 1, orderOpen: true, quantity: 2, stageRank: 10, laminatedBy: null, fingerprint: 'f', mdf: true, rounds: [], ...fields,
});
const packet = { packetId: 'P', sourceVersion: 1, createdAt: '2026-12-01T00:00:00Z', rework: false, items: [{ detailId: 1, quantity: 2 }],
  unresolvedCount: 0, wholeOrderIds: [], completed: true, returned: false, versions: [] };
const bath = { bathId: '7', createdAt: '2026-12-02T00:00:00Z', complete: true, items: [{ detailId: 1, orderId: 1, quantity: 2 }] };
const snapshot = (fields: Partial<ShadowSnapshot> = {}): ShadowSnapshot => ({
  snapshotAt: '2026-12-16T00:00:00Z', details: new Map([[1, detail(1)], [2, detail(2)]]), packets: [packet], bazisSets: [], baths: [bath],
  manualMoves: [], facts: [], thresholds: { packed: 50, laminated: 30, issued: 90 }, ...fields,
});
const compare = (fields: Partial<ShadowCompareInput>) => compareShadow({ snapshot: snapshot(), cards: [], coverage: new Map(), rows: [], totals: new Map(),
  short: [], legacyCards: [], legacyRemaining: new Map(), legacyOrderColumns: new Map(), orders: [], ...fields });
const view = (card: ShadowLedgerCardView['card'], column: ShadowLedgerCardView['column'], reason: string): ShadowLedgerCardView =>
  ({ card, column, reason, notCheckable: null, affected: [1], uncertain: [] });

describe('card columns', () => {
  it('equal → nothing, outside the legacy scope → expected, held → expected, otherwise unexpected', () => {
    const cards = [view('packet:P', 'completed', 'cut_confirmed'), view('bath:7', 'baths', 'awaiting_set')];
    expect(compare({ cards, legacyCards: [{ kind: 'packet', id: 'P', column: 'completed' }, { kind: 'bath', id: 'cut-result:7', column: 'baths' }] })).toEqual([]);
    expect(compare({ cards, legacyCards: [{ kind: 'packet', id: 'P', column: 'parsed' }] }).map((m) => [m.cardId, m.class, m.reason])).toEqual([
      ['P', 'unexpected', 'ledger_cut_confirmed'], ['7', 'expected', 'outside_legacy_scope']]);
    expect(compare({ cards: [{ ...cards[0]!, reason: 'held' }], legacyCards: [{ kind: 'packet', id: 'P', column: 'parsed' }] })[0])
      .toMatchObject({ class: 'expected', reason: 'held_by_round' });
  });

  it('expected by design: terminal over a manual column, superseded/non-MDF legacy cards, legacy window, shared bath piece', () => {
    const terminal = compare({ snapshot: snapshot({ manualMoves: [{ cardKind: 'packet', cardId: 'P', target: 'completed', at: 'x' }] }),
      cards: [view('packet:P', 'completed_laminated', 'all_packed')], legacyCards: [{ kind: 'packet', id: 'P', column: 'completed' }] });
    expect(terminal.map((m) => m.reason)).toEqual(['terminal_over_manual_column']);
    const missing = compare({ legacyCards: [
      { kind: 'bath', id: 'cut-result:9', column: 'completed_baths', superseded: true }, { kind: 'bazisCutSet', id: 'H', column: 'parsed', mdf: false },
      { kind: 'packet', id: 'Q', column: 'completed', mdf: true }] });
    expect(missing.map((m) => [m.cardId, m.class, m.reason])).toEqual([
      ['9', 'expected', 'legacy_shows_superseded_result'], ['H', 'expected', 'not_mdf_card'], ['Q', 'unexpected', 'missing_in_ledger']]);
    const window = compare({ snapshot: snapshot({ packets: [{ ...packet, createdAt: '2026-09-01T00:00:00Z' }] }),
      cards: [view('bath:7', 'baths_ready', 'bath_ready')], legacyCards: [{ kind: 'bath', id: 'cut-result:7', column: 'baths' }] });
    expect(window[0]).toMatchObject({ class: 'expected', reason: 'legacy_window_excludes_supply' });
    const piece = compare({ snapshot: snapshot({ baths: [bath, { ...bath, bathId: '8' }] }), cards: [view('bath:7', 'baths', 'awaiting_set')],
      legacyCards: [{ kind: 'bath', id: 'cut-result:7', column: 'baths_ready' }, { kind: 'bath', id: 'cut-result:8', column: 'baths_ready' }] });
    expect(piece.find((m) => m.cardId === '7')).toMatchObject({ class: 'expected', reason: 'one_piece_one_bath' });
    // The other bath left the board; the pieces it laminated are used.
    expect(compare({ cards: [view('bath:7', 'baths', 'awaiting_set')], legacyCards: [{ kind: 'bath', id: 'cut-result:7', column: 'baths_ready' }],
      rows: [row({ cardKind: 'bath', cardId: '9', detailId: 1, qty: 2, kind: 'laminated' })] })).toMatchObject([{ class: 'expected', reason: 'one_piece_one_bath' }]);
  });

  it('laminated on the legacy board only: expected when other baths laminated the pieces it lacks', () => {
    const differ = (rows: MdfProgressRow[]) => compare({ cards: [view('bath:7', 'baths_ready', 'bath_ready')], rows,
      legacyCards: [{ kind: 'bath', id: 'cut-result:7', column: 'baths_laminated' }] }).map((m) => [m.class, m.reason]);
    const other = (qty: number, detailId = 1) => row({ cardKind: 'bath', cardId: '9', detailId, qty, kind: 'laminated' });
    expect(differ([other(1)])).toEqual([['expected', 'one_piece_one_bath']]);
    expect(differ([])).toEqual([['unexpected', 'ledger_bath_ready']]);
    expect(differ([other(2, 2)])).toEqual([['unexpected', 'ledger_bath_ready']]);
  });
});

describe('coverage and order columns', () => {
  /** Detail 1 as the ledger covers it, against the legacy board: by default 0 missing pieces and a ready order. */
  const differ = (rows: MdfProgressRow[], live = detail(1), fields: Partial<ShadowSnapshot> = {}, legacyRemaining = 0) => {
    const totals = detailTotals(rows);
    const coverage = new Map([[1, computeCoverage({ required: live.quantity, ...(totals.get(1) ?? { cut: 0, laminated: 0 }), detailStageReached: false })]]);
    return compare({ snapshot: snapshot({ details: new Map([[1, live]]), ...fields }), rows, totals, coverage, legacyRemaining: new Map([[1, legacyRemaining]]),
      legacyOrderColumns: new Map([[live.orderId, legacyRemaining ? 'orders' : 'orders_ready']]), orders: [{ orderId: live.orderId, statusName: 'Новый', hasNonMdfDetails: false }] })
      .map((m) => [m.kind, m.class, m.reason, m.ledgerValue]);
  };

  it('an unexplained difference is unexpected', () => {
    expect(differ([])).toEqual([
      ['detail_coverage_server', 'unexpected', 'remaining_differs', '2'], ['order_column_client_port', 'unexpected', 'order_column_differs', 'orders']]);
  });

  it('more laminated than sawn: required 10, laminated 8 → 2 missing, expected', () => {
    expect(differ([row({ cardKind: 'bath', cardId: '7', detailId: 1, qty: 8, kind: 'laminated' })], detail(1, { quantity: 10 }))).toEqual([
      ['detail_coverage_server', 'expected', 'lamination_without_cut', '2'], ['order_column_client_port', 'expected', 'lamination_without_cut', 'orders']]);
  });

  it('declared 10, then the detail moved to another order and grew to 12: the 10 stay, the difference is the declaration', () => {
    expect(differ([row({ detailId: 1, qty: 10, kind: 'cut_whole_order' })], detail(1, { orderId: 5, quantity: 12 }))).toEqual([
      ['detail_coverage_server', 'expected', 'whole_order_quantity', '2'], ['order_column_client_port', 'expected', 'whole_order_quantity', 'orders']]);
  });

  const explained = (reason: string) => [
    ['detail_coverage_server', 'expected', reason, '2'], ['order_column_client_port', 'expected', reason, 'orders']];

  it('work the legacy board counts and the ledger does not supply: a closed round, a rework file', () => {
    const rounds = [{ roundId: 7, addedAt: '2026-12-01T00:00:00Z', closedAt: '2026-12-05T00:00:00Z', closeReason: 'ready' }];
    expect(differ([row({ detailId: 1, qty: 2, roundId: 7 })], detail(1, { rounds }))).toEqual(explained('rework_round'));
    expect(differ([row({ detailId: 1, qty: 2, kind: 'cut_rework' })])).toEqual(explained('rework_file'));
    // It explains only pieces the legacy board has and the ledger lacks.
    expect(differ([row({ detailId: 1, qty: 2 }), row({ detailId: 1, qty: 1, kind: 'cut_rework' })], detail(1), {}, 1)[0])
      .toEqual(['detail_coverage_server', 'unexpected', 'remaining_differs', '0']);
  });

  it('the legacy board counts a moved Bazis set as it is now: positions switched off or on again, raised, lowered', () => {
    const set = (fields: Partial<ShadowBazisSet>): Partial<ShadowSnapshot> => ({ packets: [],
      bazisSets: [{ setId: 'B', createdAt: '2026-12-01T00:00:00Z', items: [], disabledDetailIds: [], unresolvedCount: 0, ...fields }],
      manualMoves: [{ cardKind: 'bazisCutSet', cardId: 'B', target: 'completed', at: '2026-12-02T00:00:00Z' }] });
    expect(differ([], detail(1), set({ disabledDetailIds: [1] }))).toEqual(explained('bazis_position_unconfirmed'));
    expect(differ([], detail(1), set({ items: [{ detailId: 1, quantity: 2 }] }))).toEqual(explained('bazis_position_unconfirmed'));
    expect(differ([], detail(1), { ...set({ disabledDetailIds: [1] }), manualMoves: [] })[0]![1]).toBe('unexpected');
    // Moved with 2 pieces, then raised to 4.
    const cut = [row({ cardKind: 'bazisCutSet', cardId: 'B', detailId: 1, qty: 2 })];
    expect(differ(cut, detail(1, { quantity: 4 }), set({ items: [{ detailId: 1, quantity: 4 }] }))).toEqual(explained('bazis_position_unconfirmed'));
    expect(differ(cut, detail(1, { quantity: 4 }), set({ items: [{ detailId: 1, quantity: 2 }] }))[0]![1]).toBe('unexpected');
    // Moved with 4 pieces, then lowered to 3: explains only pieces the ledger has and the legacy board lacks.
    const cut4 = [row({ cardKind: 'bazisCutSet', cardId: 'B', detailId: 1, qty: 4 })];
    const lowered = set({ items: [{ detailId: 1, quantity: 3 }] });
    expect(differ(cut4, detail(1, { quantity: 4 }), lowered, 1)).toEqual([
      ['detail_coverage_server', 'expected', 'bazis_position_reduced', '0'],
      ['order_column_client_port', 'expected', 'bazis_position_reduced', 'orders_ready']]);
    expect(differ(cut4, detail(1, { quantity: 5 }), lowered)[0]![1]).toBe('unexpected');
    expect(differ(cut4, detail(1, { quantity: 4 }), set({ items: [{ detailId: 1, quantity: 4 }] }), 1).map((m) => m[1])).toEqual(['unexpected', 'unexpected']);
  });

  it('a non-MDF detail in an open round keeps the order out of «ready»', () => {
    const rounds = [{ roundId: 9, addedAt: '2026-12-01T00:00:00Z', closedAt: null, closeReason: null }];
    expect(compare({ snapshot: snapshot({ details: new Map([[1, detail(1)], [4, detail(4, { mdf: false, rounds })]]) }),
      coverage: new Map([[1, computeCoverage({ required: 2, cut: 2, laminated: 0, detailStageReached: false })]]),
      legacyOrderColumns: new Map([[1, 'orders']]), orders: [{ orderId: 1, statusName: 'Новый', hasNonMdfDetails: true }] })).toEqual([]);
  });
});
