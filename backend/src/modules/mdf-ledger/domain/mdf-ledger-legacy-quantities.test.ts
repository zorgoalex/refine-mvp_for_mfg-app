import { describe, expect, it } from 'vitest';
import { legacyShadowQuantities } from './mdf-ledger-legacy-quantities';

const member = (quantity = 5, detailId = 11) => ({ orderId: 1, detailId, quantity });

describe('legacy board quantities', () => {
  it('legacy independently sums CNC+BASIS and subtracts lamination only at its own position', () => {
    const demand = [member(5), member(3, 12)];
    const cards = [
      { kind: 'packet' as const, id: 'p', column: 'completed', members: [member(2)] },
      { kind: 'bazisCutSet' as const, id: 'b', column: 'completed', members: [member(3)] },
      { kind: 'bath' as const, id: 'v', column: 'baths_laminated', members: [member(3, 12)] },
    ];
    expect(legacyShadowQuantities(demand, [...cards, cards[0]], new Set())).toMatchObject([
      { cut: 5, rolled: 0, remaining: 0 }, { cut: 0, rolled: 3, remaining: 0 },
    ]);
  });
});
