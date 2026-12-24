interface MdfPositionQuantity { orderId: number; detailId: number; quantity: number }
interface ShadowLegacyCard {
  kind: 'packet' | 'bazisCutSet' | 'bath'; id: string; column: string;
  members: { orderId: number | null; detailId: number | null; quantity: number }[];
}

function mdfQuantity(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('INVALID_MDF_QUANTITY');
  return value;
}
function mdfSum(a: number, b: number): number { return mdfQuantity(a + b); }
function mdfPositionKey(position: Pick<MdfPositionQuantity, 'orderId' | 'detailId'>): string {
  if (mdfQuantity(position.orderId) === 0 || mdfQuantity(position.detailId) === 0) {
    throw new Error('INVALID_MDF_IDENTITY');
  }
  return `${position.orderId}:${position.detailId}`;
}

const sourceKey = (s: { kind: string; id: string }) => `${s.kind}:${s.id}`;

/** Independent legacy arithmetic, matching the board's exact-ID position path.
 * Visual columns count as production here. */
export function legacyShadowQuantities(demand: readonly MdfPositionQuantity[], cards: readonly ShadowLegacyCard[], excluded: ReadonlySet<string>) {
  const quantities = new Map<string, { cut: number; rolled: number }>();
  const seen = new Set<string>();
  for (const card of cards) {
    const key = sourceKey(card);
    if (seen.has(key) || excluded.has(key)) continue;
    seen.add(key);
    for (const member of card.members) {
      if (!member.orderId || !member.detailId) continue;
      const position = mdfPositionKey({ orderId: member.orderId, detailId: member.detailId });
      const q = quantities.get(position) ?? { cut: 0, rolled: 0 };
      if (card.kind === 'bath') {
        if (['baths_laminated', 'completed_baths'].includes(card.column)) q.rolled = mdfSum(q.rolled, member.quantity);
      } else if (['completed', 'completed_laminated'].includes(card.column)) q.cut = mdfSum(q.cut, member.quantity);
      quantities.set(position, q);
    }
  }
  return demand.map(d => {
    const q = quantities.get(mdfPositionKey(d)) ?? { cut: 0, rolled: 0 };
    const cut = Math.max(q.cut - q.rolled, 0), creditedRolled = Math.min(d.quantity, q.rolled);
    const creditedCut = Math.min(d.quantity - creditedRolled, cut);
    return { ...d, cut, rolled: q.rolled, creditedCut, creditedRolled, remaining: d.quantity - creditedCut - creditedRolled };
  });
}
