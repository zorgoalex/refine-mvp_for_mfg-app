import { describe, expect, it } from 'vitest';
import {
  chooseKeeper, choosePrimary, isNumberedFolderName, pairingRulesFor, planPairing, resolveNewSource, sameOrder,
  type PairingOrder, type PairingSource, type PrimaryCandidate,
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
      expect(planPairing(orders).merges).toMatchObject([{ fromOrderId: 567, toOrderId: 849 }, { fromOrderId: 711, toOrderId: 849 }]);
    }
  });

  it('two copies without an original become one order, the oldest stays', () => {
    expect(planPairing([order(9, [src('workshop_copy', F1)]), order(4, [src('workshop_copy', F1)])]).merges)
      .toMatchObject([{ fromOrderId: 9, toOrderId: 4 }]);
  });

  it('two originals of the same content on two intake computers are one order too', () => {
    expect(planPairing([order(1, [src('intake', F1)]), order(2, [src('intake', F1)])]).merges).toMatchObject([{ fromOrderId: 2, toOrderId: 1 }]);
  });

  it('a copy of an earlier version joins the order whose history holds it', () => {
    const copy = order(5, [src('workshop_copy', F1)]);
    const original = order(1, [src('intake', F2)], { history: new Set([F2, F1]) });
    expect(planPairing([copy, original]).merges).toMatchObject([{ fromOrderId: 5, toOrderId: 1 }]);
  });

  it('groups transitively: A is B, B is C — one order', () => {
    const a = order(1, [src('intake', F1)]);
    const b = order(2, [src('workshop_copy', F2)], { history: new Set([F1, F2]) });
    const c = order(3, [src('workshop_copy', F2)]);
    expect(planPairing([c, b, a]).merges).toEqual([
      { fromOrderId: 2, toOrderId: 1, basis: 'fingerprint' }, { fromOrderId: 3, toOrderId: 1, basis: 'fingerprint' }]);
    // The same through the numbered name: still by the set of parts.
    expect(planPairing([c, b, a], pairingRulesFor('1771')).merges.map((merge) => merge.basis)).toEqual(['fingerprint', 'fingerprint']);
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
      .toEqual([{ fromOrderId: 1, toOrderId: 2, basis: 'fingerprint' }]);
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
    expect(plan.merges).toMatchObject([{ fromOrderId: 2, toOrderId: 1 }]);
    expect(plan.states).toEqual([{ sourceId: ambiguous.sourceId, orderId: 1 }]);
  });

  it('sameOrder and chooseKeeper', () => {
    expect(sameOrder(order(1, [src('intake', F1)]), order(2, [src('workshop_copy', F1)]))).toBe(true);
    expect(sameOrder(order(1, [src('intake', F1)]), order(2, [src('workshop_copy', F2)]))).toBe(false);
    expect(chooseKeeper([order(3, [src('workshop_copy', F1)]), order(5, [src('intake', F1)])])?.orderId).toBe(5);
    expect(chooseKeeper([order(1, [], { hasManualOnecDecision: true }), order(2, [], { hasManualOnecDecision: true })])).toBeNull();
  });
});

describe('a folder name with an order number is one order whatever its parts', () => {
  const byName = pairingRulesFor('21423-Ясень-темный');

  it('tells a numbered name from a name without a number', () => {
    for (const name of ['21423-Ясень-темный', '9775-Белый', '188-МДФ', '1742', '21240ХДФ-Нурлан']) expect(isNumberedFolderName(name), name).toBe(true);
    for (const name of ['Новый-раскрой', 'БР-146-ХДФ', '']) expect(isNumberedFolderName(name), name).toBe(false);
    expect(pairingRulesFor('Новый-раскрой')).toEqual({ byName: false });
  });

  it('joins a new folder of other parts, or of no set of parts, to the order of the name within the window', () => {
    expect(resolveNewSource({ fingerprint: F2, day: 20_005 }, [order(1, [src('intake', F1)])], byName)).toBe(1);
    expect(resolveNewSource({ fingerprint: null, day: 20_005 }, [order(1, [src('intake', F1)])], byName)).toBe(1);
    expect(resolveNewSource({ fingerprint: F2, day: 20_061 }, [order(1, [src('intake', F1)])], byName)).toBeNull();
    expect(resolveNewSource({ fingerprint: F2, day: 20_000 }, [order(1, [src('intake', F1)])])).toBeNull();
  });

  it('merges orders of other parts by the name, keeps the window and two manual 1C decisions apart', () => {
    expect(planPairing([order(1, [src('intake', F1)]), order(2, [src('intake', F2)])], byName).merges).toEqual([{ fromOrderId: 2, toOrderId: 1, basis: 'name' }]);
    expect(planPairing([order(1, [src('intake', F1)]), order(2, [src('intake', F1)])], byName).merges).toEqual([{ fromOrderId: 2, toOrderId: 1, basis: 'fingerprint' }]);
    expect(planPairing([order(1, [src('intake', null)]), order(2, [src('workshop_copy', F2)])], byName).merges).toMatchObject([{ fromOrderId: 2, toOrderId: 1 }]);
    expect(planPairing([order(1, [src('intake', F1)]), order(2, [src('intake', F2)], { orderDay: 20_061 })], byName).merges).toEqual([]);
    expect(planPairing([order(1, [src('intake', F1)], { hasManualOnecDecision: true }),
      order(2, [src('intake', F2)], { hasManualOnecDecision: true })], byName).merges).toEqual([]);
    expect(sameOrder(order(1, [src('intake', F1)]), order(2, [src('intake', F2)]), byName)).toBe(true);
    expect(sameOrder(order(1, []), order(2, [src('intake', F2)]), byName)).toBe(false);
  });

  it('with two manual 1C decisions under one name the sets of parts still decide: a copy joins the order of its parts', () => {
    const one = order(1, [src('intake', F1)], { hasManualOnecDecision: true });
    const two = order(2, [src('intake', F2)], { hasManualOnecDecision: true });
    expect(resolveNewSource({ fingerprint: F1, day: 20_000 }, [one, two], byName)).toBe(1);
    expect(resolveNewSource({ fingerprint: '9', day: 20_000 }, [one, two], byName)).toBeNull();
    const copy = order(3, [src('workshop_copy', F1)]);
    expect(planPairing([one, two, copy], byName).merges).toEqual([{ fromOrderId: 3, toOrderId: 1, basis: 'fingerprint' }]);
  });
});

describe('primary source', () => {
  const c = (sourceId: number, role: PrimaryCandidate['role'], fingerprint: string | null, freshness: number | null): PrimaryCandidate =>
    ({ sourceId, role, fingerprint, freshness });

  it('is the freshest original, else the freshest copy; the oldest when nothing tells them apart', () => {
    expect(choosePrimary([c(9, 'workshop_copy', F1, 500), c(12, 'intake', F2, 100)])).toBe(12);
    expect(choosePrimary([c(12, 'intake', F1, 100), c(14, 'intake', F2, 200)])).toBe(14);
    expect(choosePrimary([c(9, 'workshop_copy', F1, 100), c(7, 'workshop_copy', F2, 300)])).toBe(7);
    expect(choosePrimary([c(9, 'workshop_copy', F1, null), c(7, 'workshop_copy', F1, null)])).toBe(7);
    expect(choosePrimary([c(12, 'intake', F1, null), c(14, 'intake', F2, 1)])).toBe(14);
    expect(choosePrimary([])).toBeNull();
  });

  it('stays where it is while it is as fresh; of one set of parts a folder without a file time counts only when none has one', () => {
    // The same parts, files changed later (drilling, materials): the fresher one takes over.
    expect(choosePrimary([c(12, 'intake', F1, 100), c(14, 'intake', F1, 200)], 12)).toBe(14);
    expect(choosePrimary([c(12, 'intake', F1, 200), c(14, 'intake', F1, 200)], 14)).toBe(14);
    expect(choosePrimary([c(12, 'intake', F1, null), c(14, 'intake', F1, 200)], 12)).toBe(14);
    expect(choosePrimary([{ ...c(12, 'intake', F1, null), arrived: 100 }, { ...c(14, 'intake', F1, null), arrived: 900 }], 12)).toBe(12);
    expect(choosePrimary([c(12, 'intake', F1, 200), c(14, 'intake', F2, 200)], 14)).toBe(14);
    expect(choosePrimary([c(12, 'intake', F1, 100), c(14, 'intake', F2, 200)], 12)).toBe(14);
    // The same folder sent again with no file time never hides a really newer version.
    const a = { ...c(12, 'intake', F1, 100), arrived: 100 };
    const b = { ...c(14, 'intake', F1, null), arrived: 900 };
    const newer = { ...c(16, 'intake', F1, 500), arrived: 800 };
    for (const order of [[a, b, newer], [newer, b, a], [b, a, newer]]) expect(choosePrimary(order, 12)).toBe(16);
    expect(choosePrimary([a, b], 12)).toBe(12);
    // The same candidates give the same answer whoever is the main source now: a duplicate without a file time does
    // not come back once a newer version of other parts has won.
    const other = { ...c(18, 'intake', F2, 500), arrived: 950 };
    for (const currentId of [12, 14, 18]) expect(choosePrimary([a, b, other], currentId)).toBe(18);
    // Two folders of one set of parts, both without a file time: the group is as fresh as its latest arrival,
    // whichever of them stands for it, so a recheck never turns the order back.
    const untimedA = { ...c(12, 'intake', F1, null), arrived: 1200 };
    const untimedB = { ...c(14, 'intake', F1, null), arrived: 1000 };
    const timedC = { ...c(18, 'intake', F2, 1100), arrived: 1300 };
    const first = choosePrimary([untimedA, untimedB, timedC], 14);
    expect(first).toBe(14);
    expect(choosePrimary([untimedA, untimedB, timedC], first)).toBe(first);
    for (const currentId of [12, 14, 18]) expect([12, 14]).toContain(choosePrimary([untimedA, untimedB, timedC], currentId));
    expect(choosePrimary([untimedA, untimedB, timedC], 18)).toBe(12);
    expect(choosePrimary([untimedA, untimedB, timedC], 12)).toBe(12);
    // A copy that is the main source gives way to an original that arrives.
    expect(choosePrimary([c(9, 'workshop_copy', F1, 900), c(12, 'intake', F1, 100)], 9)).toBe(12);
  });
});
