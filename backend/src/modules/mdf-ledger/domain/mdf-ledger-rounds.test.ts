import { describe, expect, it } from 'vitest';
import { openRounds, roundAt } from './mdf-ledger-rounds';
import type { ShadowDetail } from './mdf-ledger-shadow-types';

const closed = { roundId: 1, addedAt: '2026-12-02T00:00:00Z', closedAt: '2026-12-04T00:00:00Z', closeReason: 'ready' };
const open = { roundId: 2, addedAt: '2026-12-10T00:00:00Z', closedAt: null, closeReason: null };
const detail: ShadowDetail = { detailId: 1, orderId: 1, orderOpen: true, quantity: 1, stageRank: 10, laminatedBy: null, fingerprint: 'f',
  mdf: true, rounds: [closed, open] };

describe('rework rounds of a detail', () => {
  it('roundAt: the round of a moment, whatever happened to it later', () => {
    expect(roundAt(detail, '2026-12-01T23:59:59Z')).toBeNull();
    expect(roundAt(detail, '2026-12-02T00:00:00Z')).toBe(closed);
    expect(roundAt(detail, '2026-12-04T00:00:00Z')).toBeNull();
    expect(roundAt(detail, '2026-12-20T00:00:00Z')).toBe(open);
    expect(roundAt(undefined, '2026-12-20T00:00:00Z')).toBeNull();
  });

  it('openRounds: only the rounds that are not closed', () => {
    expect(openRounds(detail)).toEqual([open]);
    expect(openRounds(undefined)).toEqual([]);
  });
});
