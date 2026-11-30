import { describe, expect, it } from 'vitest';
import {
  choosePrimary, planPairing, resolveNewSource, type PairingOrder, type PairingSource,
} from './bazis-source-pairing';

let nextSource = 100;
const src = (role: PairingSource['role'], fingerprint: string, pairing: Partial<PairingSource> = {}): PairingSource =>
  ({ sourceId: nextSource++, role, fingerprint, pairingBasis: null, pairingState: null, ...pairing });
const order = (orderId: number, sources: PairingSource[], extra: Partial<PairingOrder> = {}): PairingOrder => ({
  orderId, orderDay: 20_000, sources, history: new Set(sources.map((s) => s.fingerprint!)),
  hasManualOnecDecision: false, ...extra,
});
const F1 = 'f1'; const F2 = 'f2';

describe('a new key: copy of the new workshop', () => {
  it('joins the only original whose history holds its set of parts', () => {
    expect(resolveNewSource({ role: 'workshop_copy', fingerprint: F1, day: 20_001 }, [order(1, [src('intake', F1)])])).toBe(1);
  });

  it('is recognised by a past revision of the original, not only by its current one', () => {
    const original = order(1, [src('intake', F2)], { history: new Set([F1, F2]) });
    expect(resolveNewSource({ role: 'workshop_copy', fingerprint: F1, day: 20_000 }, [original])).toBe(1);
  });

  it('never joins by the folder name alone', () => {
    expect(resolveNewSource({ role: 'workshop_copy', fingerprint: F1, day: 20_000 }, [order(1, [src('intake', F2)])])).toBeNull();
  });

  it('stays apart when two originals fit, when the original already has a copy, or outside the date window', () => {
    const a = order(1, [src('intake', F1)]); const b = order(2, [src('intake', F1)]);
    expect(resolveNewSource({ role: 'workshop_copy', fingerprint: F1, day: 20_000 }, [a, b])).toBeNull();
    const paired = order(3, [src('intake', F1), src('workshop_copy', F1)]);
    expect(resolveNewSource({ role: 'workshop_copy', fingerprint: F1, day: 20_000 }, [paired])).toBeNull();
    expect(resolveNewSource({ role: 'workshop_copy', fingerprint: F1, day: 20_061 }, [a])).toBeNull();
    expect(resolveNewSource({ role: 'workshop_copy', fingerprint: null, day: 20_000 }, [a])).toBeNull();
  });
});

describe('a new key: the original arrives after its copy', () => {
  it('joins the only standalone copy with the same set of parts', () => {
    expect(resolveNewSource({ role: 'intake', fingerprint: F1, day: 20_000 }, [order(5, [src('workshop_copy', F1)])])).toBe(5);
  });

  it('does not join when another original already fits that copy, or when two copies wait', () => {
    const copy = order(5, [src('workshop_copy', F1)]);
    expect(resolveNewSource({ role: 'intake', fingerprint: F1, day: 20_000 }, [copy, order(1, [src('intake', F1)])])).toBeNull();
    expect(resolveNewSource({ role: 'intake', fingerprint: F1, day: 20_000 }, [copy, order(6, [src('workshop_copy', F1)])])).toBeNull();
    expect(resolveNewSource({ role: 'intake', fingerprint: F2, day: 20_000 }, [copy])).toBeNull();
  });
});

describe('after every revision: bringing a copy to its original', () => {
  it('moves a standalone copy to the only original once the set of parts is found in its history', () => {
    const copy = order(5, [src('workshop_copy', F1)]);
    const original = order(1, [src('intake', F2)], { history: new Set([F2, F1]) });
    expect(planPairing([copy, original]).moves).toEqual([{ sourceId: copy.sources[0]!.sourceId, fromOrderId: 5, toOrderId: 1 }]);
  });

  it('two same-named originals A (F1) and B (F2) with a copy of A: the copy goes to A and never to B', () => {
    const copy = order(5, [src('workshop_copy', F1)]);
    const a = order(1, [src('intake', F1)]); const b = order(2, [src('intake', F2)]);
    for (const orders of [[copy, a, b], [b, a, copy], [a, copy, b]]) {
      expect(planPairing(orders).moves).toEqual([{ sourceId: copy.sources[0]!.sourceId, fromOrderId: 5, toOrderId: 1 }]);
    }
    expect(planPairing([copy, b]).moves).toEqual([]);
  });

  it('leaves it to a person when two originals fit, when two copies fit one original, or when the copy has a manual 1C decision', () => {
    const copy = order(5, [src('workshop_copy', F1)]);
    expect(planPairing([copy, order(1, [src('intake', F1)]), order(2, [src('intake', F1)])]).moves).toEqual([]);
    expect(planPairing([copy, order(6, [src('workshop_copy', F1)]), order(1, [src('intake', F1)])]).moves).toEqual([]);
    expect(planPairing([order(5, [src('workshop_copy', F1)], { hasManualOnecDecision: true }), order(1, [src('intake', F1)])]).moves).toEqual([]);
  });
});

describe('after every revision: pairings ERP made itself are checked again', () => {
  it('turns a pairing ambiguous when a second original with the same set of parts appears, whichever source came first', () => {
    const copy = src('workshop_copy', F1, { pairingBasis: 'auto', pairingState: 'confirmed' });
    const a = order(1, [src('intake', F1), copy]);
    const b = order(2, [src('intake', F1)]);
    expect(planPairing([a, b]).states).toEqual([{ sourceId: copy.sourceId, orderId: 1, state: 'ambiguous', candidateOrderIds: [1, 2] }]);
    expect(planPairing([a, b]).moves).toEqual([]);
  });

  it('returns to confirmed when the second candidate no longer fits, and reports nothing while unchanged', () => {
    const copy = src('workshop_copy', F1, { pairingBasis: 'auto', pairingState: 'ambiguous' });
    const a = order(1, [src('intake', F1), copy]);
    expect(planPairing([a, order(2, [src('intake', F2)])]).states).toEqual([
      { sourceId: copy.sourceId, orderId: 1, state: 'confirmed', candidateOrderIds: [1] }]);
    const settled = src('workshop_copy', F1, { pairingBasis: 'auto', pairingState: 'confirmed' });
    expect(planPairing([order(1, [src('intake', F1), settled])]).states).toEqual([]);
  });

  it('never re-checks a pairing a person confirmed', () => {
    const copy = src('workshop_copy', F1, { pairingBasis: 'manual', pairingState: 'confirmed' });
    expect(planPairing([order(1, [src('intake', F1), copy]), order(2, [src('intake', F1)])]).states).toEqual([]);
  });
});

describe('primary source', () => {
  it('is the intake source, else the oldest one', () => {
    expect(choosePrimary([{ sourceId: 9, role: 'workshop_copy' }, { sourceId: 12, role: 'intake' }])).toBe(12);
    expect(choosePrimary([{ sourceId: 9, role: 'workshop_copy' }, { sourceId: 7, role: 'workshop_copy' }])).toBe(7);
    expect(choosePrimary([])).toBeNull();
  });
});
