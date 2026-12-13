import { describe, expect, it } from 'vitest';
import { selectMdfBath, type MdfCutResultCandidate } from './mdf-ledger-bath-selection';
import { planMdfDetailTransfer } from './mdf-ledger-transfer';
import { allocation, balance } from './mdf-ledger.test-helpers';

describe('planMdfDetailTransfer (K11, R3.2/R4.8)', () => {
  const position = () => balance({ detailId: 1, doneQty: 5 });

  it('balance 5 without allocations moves to the new owner with its progress id', () => {
    const b = position();
    expect(planMdfDetailTransfer({ detailId: 1, fromOrderId: 1, toOrderId: 2, balances: [b], memberships: [], allocations: [], openHoldEpisode: false, quarantined: false }))
      .toEqual({ ok: true, moveMemberships: [{ cardKind: 'packet', cardId: 'P', membershipGeneration: 1 }], moveProgressIds: [b.progressId], closeWholeOrderCards: [] });
  });

  it('a historical released allocation does not block; a live reserved one does (409)', () => {
    const b = position();
    const released = allocation({ allocationId: 1, progressId: b.progressId, detailId: 1, bathId: 'x', qty: 1, state: 'released' });
    expect(planMdfDetailTransfer({ detailId: 1, fromOrderId: 1, toOrderId: 2, balances: [b], memberships: [], allocations: [released], openHoldEpisode: false, quarantined: false }).ok).toBe(true);
    expect(planMdfDetailTransfer({ detailId: 1, fromOrderId: 1, toOrderId: 2, balances: [b], memberships: [], openHoldEpisode: false, quarantined: false,
      allocations: [{ ...released, state: 'reserved' }] })).toEqual({ ok: false, reasons: ['LIVE_ALLOCATIONS'] });
  });

  it('an open hold episode blocks (409)', () => {
    expect(planMdfDetailTransfer({ detailId: 1, fromOrderId: 1, toOrderId: 2, balances: [position()], memberships: [], allocations: [], openHoldEpisode: true, quarantined: false }))
      .toEqual({ ok: false, reasons: ['OPEN_HOLD'] });
  });

  it('closes the old owner\'s «весь заказ» declarations of the detail; closed generations stay as history', () => {
    const declaration = balance({ detailId: 1, doneQty: 3, cardId: 'W', scope: 'whole_order', stage: 'whole_order' });
    const old = balance({ detailId: 1, doneQty: 2, cardId: 'Old', membershipOpen: false });
    const plan = planMdfDetailTransfer({ detailId: 1, fromOrderId: 1, toOrderId: 2, balances: [declaration, old], memberships: [], allocations: [], openHoldEpisode: false, quarantined: false });
    expect(plan).toEqual({ ok: true, moveMemberships: [], moveProgressIds: [], closeWholeOrderCards: [{ cardKind: 'packet', cardId: 'W', membershipGeneration: 1 }] });
  });
});

describe('planMdfDetailTransfer: memberships without balances (agy 6)', () => {
  it('an unconfirmed card\'s open membership moves too', () => {
    expect(planMdfDetailTransfer({ detailId: 1, fromOrderId: 1, toOrderId: 2, balances: [], allocations: [], openHoldEpisode: false, quarantined: false,
      memberships: [{ cardKind: 'packet', cardId: 'P1', membershipGeneration: 1, detailId: 1, orderId: 1, scope: 'position', open: true },
        { cardKind: 'packet', cardId: 'P9', membershipGeneration: 1, detailId: 9, orderId: 1, scope: 'position', open: true }] }))
      .toMatchObject({ ok: true, moveMemberships: [{ cardKind: 'packet', cardId: 'P1', membershipGeneration: 1 }], moveProgressIds: [] });
  });
});

describe('planMdfDetailTransfer: laminated work and quarantine (r4 agy 3)', () => {
  it('laminated work of a bath without consumed rows, or an open quarantine, blocks the transfer', () => {
    const lam = balance({ detailId: 1, doneQty: 1, cardKind: 'bath', cardId: '101', stage: 'laminated' });
    expect(planMdfDetailTransfer({ detailId: 1, fromOrderId: 1, toOrderId: 2, balances: [lam], memberships: [], allocations: [],
      openHoldEpisode: false, quarantined: true })).toEqual({ ok: false, reasons: ['LAMINATED_WORK', 'QUARANTINED'] });
  });
});

describe('selectMdfBath (R3.4)', () => {
  const candidate = (fields: Partial<MdfCutResultCandidate> = {}): MdfCutResultCandidate => ({
    cutResultId: 10, current: true, archived: false, isVacuum: true, projectionFresh: true, hiddenBySeed: false,
    placements: [
      { orderId: 1, detailId: 1, quantity: 1, effectiveSheet: true, hdf: false, technical: false, mdf: true },
      { orderId: 1, detailId: 1, quantity: 1, effectiveSheet: true, hdf: false, technical: false, mdf: true },
      { orderId: 1, detailId: 2, quantity: 1, effectiveSheet: false, hdf: false, technical: false, mdf: true },
      { orderId: 1, detailId: 3, quantity: 1, effectiveSheet: true, hdf: true, technical: false, mdf: true },
      { orderId: null, detailId: null, quantity: 1, effectiveSheet: true, hdf: false, technical: true, mdf: true },
    ],
    ...fields,
  });

  it('takes the current result only, its effective non-HDF non-technical placements', () => {
    expect(selectMdfBath([candidate({ cutResultId: 9, current: false }), candidate()]))
      .toEqual({ bathId: '10', complete: true, items: [{ orderId: 1, detailId: 1, quantity: 2 }] });
  });

  it('a new current result is a new bath', () => {
    expect(selectMdfBath([candidate({ current: false }), candidate({ cutResultId: 11 })])).toMatchObject({ bathId: '11' });
  });

  it('stale projection, archived, non-vacuum, hidden or no current result → no bath', () => {
    expect(selectMdfBath([candidate({ projectionFresh: false })])).toEqual({ bathId: null, reason: 'STALE_PROJECTION' });
    expect(selectMdfBath([candidate({ archived: true })])).toEqual({ bathId: null, reason: 'ARCHIVED' });
    expect(selectMdfBath([candidate({ isVacuum: false })])).toEqual({ bathId: null, reason: 'NOT_VACUUM' });
    expect(selectMdfBath([candidate({ hiddenBySeed: true })])).toEqual({ bathId: null, reason: 'HIDDEN' });
    expect(selectMdfBath([candidate({ current: false })])).toEqual({ bathId: null, reason: 'NO_CURRENT_RESULT' });
  });

  it('agy 6: a detail no longer MDF is not demand; a result with no MDF placement is no bath', () => {
    expect(selectMdfBath([candidate({ placements: [{ orderId: 1, detailId: 1, quantity: 1, effectiveSheet: true, hdf: false, technical: false, mdf: false }] })]))
      .toEqual({ bathId: null, reason: 'NO_MDF_PLACEMENTS' });
  });

  it('an unresolved production placement makes the composition incomplete', () => {
    expect(selectMdfBath([candidate({ placements: [{ orderId: null, detailId: 5, quantity: 1, effectiveSheet: true, hdf: false, technical: false, mdf: true }] })]))
      .toMatchObject({ complete: false });
  });
});
