import { describe, expect, it } from 'vitest';
import {
  chooseKeeper, choosePrimary, planPairing, resolveNewSource, sameOrder, type PairingOrder, type PairingSource,
} from './bazis-source-pairing';

let nextSource = 100;
const src = (role: PairingSource['role'], fingerprint: string | null, pairing: Partial<PairingSource> = {}): PairingSource =>
  ({ sourceId: nextSource++, role, fingerprint, pairingBasis: null, pairingState: null, ...pairing });
const order = (orderId: number, sources: PairingSource[], extra: Partial<PairingOrder> = {}): PairingOrder => ({
  orderId, orderDay: 20_000, sources, history: new Set(sources.flatMap((s) => (s.fingerprint ? [s.fingerprint] : []))),
  hasManualOnecDecision: false, ...extra,
});
const F1 = 'f1'; const F2 = 'f2';

describe('a new key goes to the order of the same content, whatever computer sends it', () => {
  it('joins an order whose history holds its set of parts: an original, a copy, an order of copies only', () => {
    expect(resolveNewSource({ fingerprint: F1, day: 20_001 }, [order(1, [src('intake', F1)])])).toBe(1);
    expect(resolveNewSource({ fingerprint: F1, day: 20_000 }, [order(5, [src('workshop_copy', F1)])])).toBe(5);
    // A second copy of an order that already has a copy (a replaced computer of the new workshop).
    expect(resolveNewSource({ fingerprint: F1, day: 20_000 }, [order(3, [src('intake', F1), src('workshop_copy', F1)])])).toBe(3);
  });

  it('is recognised by a past revision, not only by the current one', () => {
    expect(resolveNewSource({ fingerprint: F1, day: 20_000 }, [order(1, [src('intake', F2)], { history: new Set([F1, F2]) })])).toBe(1);
  });

  it('never joins by the folder name alone, without a set of parts, or outside the date window', () => {
    expect(resolveNewSource({ fingerprint: F1, day: 20_000 }, [order(1, [src('intake', F2)])])).toBeNull();
    expect(resolveNewSource({ fingerprint: null, day: 20_000 }, [order(1, [src('intake', F1)])])).toBeNull();
    expect(resolveNewSource({ fingerprint: F1, day: 20_061 }, [order(1, [src('intake', F1)])])).toBeNull();
  });

  it('of several matching orders picks the one that stays: a manual 1C decision, else an original, else the oldest', () => {
    const copies = order(1, [src('workshop_copy', F1)]);
    const original = order(2, [src('intake', F1)]);
    expect(resolveNewSource({ fingerprint: F1, day: 20_000 }, [copies, original])).toBe(2);
    expect(resolveNewSource({ fingerprint: F1, day: 20_000 }, [copies, order(3, [src('workshop_copy', F1)])])).toBe(1);
    expect(resolveNewSource({ fingerprint: F1, day: 20_000 }, [copies, original, order(4, [src('workshop_copy', F1)], { hasManualOnecDecision: true })])).toBe(4);
  });
});

describe('orders of the same content become one', () => {
  it('the case of production: an original and two copies of two computers of the new workshop — one order, the original stays', () => {
    const copyOld = order(567, [src('workshop_copy', F1)]);
    const copyNew = order(711, [src('workshop_copy', F1)]);
    const original = order(849, [src('intake', F1)]);
    for (const orders of [[copyOld, copyNew, original], [original, copyNew, copyOld]]) {
      expect(planPairing(orders).merges).toEqual([{ fromOrderId: 567, toOrderId: 849 }, { fromOrderId: 711, toOrderId: 849 }]);
    }
  });

  it('two copies without an original become one order, the oldest stays', () => {
    expect(planPairing([order(9, [src('workshop_copy', F1)]), order(4, [src('workshop_copy', F1)])]).merges)
      .toEqual([{ fromOrderId: 9, toOrderId: 4 }]);
  });

  it('two originals of the same content on two intake computers are one order too', () => {
    expect(planPairing([order(1, [src('intake', F1)]), order(2, [src('intake', F1)])]).merges).toEqual([{ fromOrderId: 2, toOrderId: 1 }]);
  });

  it('a copy of an earlier version joins the order whose history holds it', () => {
    const copy = order(5, [src('workshop_copy', F1)]);
    const original = order(1, [src('intake', F2)], { history: new Set([F2, F1]) });
    expect(planPairing([copy, original]).merges).toEqual([{ fromOrderId: 5, toOrderId: 1 }]);
  });

  it('groups transitively: A is B, B is C — one order', () => {
    const a = order(1, [src('intake', F1)]);
    const b = order(2, [src('workshop_copy', F2)], { history: new Set([F1, F2]) });
    const c = order(3, [src('workshop_copy', F2)]);
    expect(planPairing([c, b, a]).merges).toEqual([{ fromOrderId: 2, toOrderId: 1 }, { fromOrderId: 3, toOrderId: 1 }]);
  });

  it('keeps apart: other parts, no parts, the date window, two manual 1C decisions', () => {
    expect(planPairing([order(1, [src('intake', F1)]), order(2, [src('intake', F2)])]).merges).toEqual([]);
    expect(planPairing([order(1, [src('intake', null)]), order(2, [src('workshop_copy', null)])]).merges).toEqual([]);
    expect(planPairing([order(1, [src('intake', F1)]), order(2, [src('workshop_copy', F1)], { orderDay: 20_061 })]).merges).toEqual([]);
    expect(planPairing([order(1, [src('intake', F1)], { hasManualOnecDecision: true }),
      order(2, [src('workshop_copy', F1)], { hasManualOnecDecision: true })]).merges).toEqual([]);
  });

  it('an order with a manual 1C decision is never merged away: the others join it', () => {
    expect(planPairing([order(1, [src('intake', F1)]), order(2, [src('workshop_copy', F1)], { hasManualOnecDecision: true })]).merges)
      .toEqual([{ fromOrderId: 1, toOrderId: 2 }]);
  });

  it('confirms the pairings the earlier rules left «не подтверждено», and leaves settled ones alone', () => {
    const ambiguous = src('workshop_copy', F1, { pairingBasis: 'auto', pairingState: 'ambiguous' });
    expect(planPairing([order(1, [src('intake', F1), ambiguous])]).states).toEqual([{ sourceId: ambiguous.sourceId, orderId: 1 }]);
    const settled = src('workshop_copy', F1, { pairingBasis: 'auto', pairingState: 'confirmed' });
    expect(planPairing([order(1, [src('intake', F1), settled])]).states).toEqual([]);
  });

  it('an order whose current revision has no set of parts is never brought together by an earlier one', () => {
    const withoutGuid = order(1, [src('intake', null)], { history: new Set([F1]) });
    expect(resolveNewSource({ fingerprint: F1, day: 20_000 }, [withoutGuid])).toBeNull();
    expect(planPairing([withoutGuid, order(2, [src('workshop_copy', F1)])]).merges).toEqual([]);
  });

  it('a new folder matching two orders with a manual 1C decision each makes its own order', () => {
    const a = order(1, [src('workshop_copy', F1)], { hasManualOnecDecision: true });
    const b = order(2, [src('intake', F1)], { hasManualOnecDecision: true });
    expect(resolveNewSource({ fingerprint: F1, day: 20_000 }, [a, b])).toBeNull();
  });

  it('confirms a «не подтверждено» pairing on the order that stays, not only on the merged one', () => {
    const ambiguous = src('workshop_copy', F1, { pairingBasis: 'auto', pairingState: 'ambiguous' });
    const plan = planPairing([order(1, [src('intake', F1), ambiguous]), order(2, [src('intake', F1)])]);
    expect(plan.merges).toEqual([{ fromOrderId: 2, toOrderId: 1 }]);
    expect(plan.states).toEqual([{ sourceId: ambiguous.sourceId, orderId: 1 }]);
  });

  it('sameOrder and chooseKeeper', () => {
    expect(sameOrder(order(1, [src('intake', F1)]), order(2, [src('workshop_copy', F1)]))).toBe(true);
    expect(sameOrder(order(1, [src('intake', F1)]), order(2, [src('workshop_copy', F2)]))).toBe(false);
    expect(chooseKeeper([order(3, [src('workshop_copy', F1)]), order(5, [src('intake', F1)])])?.orderId).toBe(5);
    expect(chooseKeeper([order(1, [], { hasManualOnecDecision: true }), order(2, [], { hasManualOnecDecision: true })])).toBeNull();
  });
});

describe('primary source', () => {
  it('is the intake source, else the oldest one', () => {
    expect(choosePrimary([{ sourceId: 9, role: 'workshop_copy' }, { sourceId: 12, role: 'intake' }])).toBe(12);
    expect(choosePrimary([{ sourceId: 9, role: 'workshop_copy' }, { sourceId: 7, role: 'workshop_copy' }])).toBe(7);
    expect(choosePrimary([])).toBeNull();
  });
});
