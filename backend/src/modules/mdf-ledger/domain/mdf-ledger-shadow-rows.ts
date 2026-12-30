// Shadow reconstructor, step 2: proofs → the complete target state of `mdf_card_progress`. Pure.
import { roundAt } from './mdf-ledger-rounds';
import { asMap, cardKey, type ShadowProofs } from './mdf-ledger-shadow-facts';
import type { ShadowSnapshot } from './mdf-ledger-shadow-types';
import type { MdfProgressRow } from './mdf-ledger-types';

/** `stored` — the rows of the ledger: a recorded lamination stays until it is withdrawn, also when its
 * bath is no longer on the board. */
export function shadowProgressRows({ snapshot, proofs, stored }: {
  snapshot: ShadowSnapshot; proofs: ShadowProofs; stored: readonly MdfProgressRow[];
}): MdfProgressRow[] {
  const rows = new Map<string, MdfProgressRow>();
  const add = (row: MdfProgressRow) => {
    if (row.qty <= 0 || !snapshot.details.get(row.detailId)?.mdf) return;
    const key = JSON.stringify([row.cardKind, row.cardId, row.detailId, row.kind, row.roundId]);
    rows.set(key, { ...row, qty: row.qty + (rows.get(key)?.qty ?? 0) });
  };
  // Each step adds what it asserts above the steps before it, in the round of its moment. A round closed as a false
  // positive was ordinary work all along; a rework file keeps its round, so it never becomes supply.
  const addCut = (cardKind: 'packet' | 'bazisCutSet', cardId: string, rework: boolean) => {
    for (const [detailId, { steps }] of proofs.cards.get(cardKey(cardKind, cardId))?.confirmed ?? []) {
      let seen = 0;
      for (const step of steps) {
        const round = roundAt(snapshot.details.get(detailId), step.at);
        const roundId = round && (rework || round.closeReason !== 'false_positive') ? round.roundId : null;
        add({ cardKind, cardId, detailId, kind: rework ? 'cut_rework' : 'cut', roundId, qty: step.qty - seen });
        seen = Math.max(seen, step.qty);
      }
    }
  };
  for (const p of snapshot.packets) {
    addCut('packet', p.packetId, p.rework);
    for (const [detailId, qty] of proofs.cards.get(cardKey('packet', p.packetId))?.wholeOrder ?? []) {
      add({ cardKind: 'packet', cardId: p.packetId, detailId, kind: 'cut_whole_order', roundId: null, qty });
    }
  }
  for (const s of snapshot.bazisSets) addCut('bazisCutSet', s.setId, false);

  const recorded = new Map<string, MdfProgressRow[]>();
  for (const row of stored) if (row.kind === 'laminated') recorded.set(row.cardId, [...(recorded.get(row.cardId) ?? []), row]);
  const baths = new Map(snapshot.baths.map((b) => [b.bathId, b]));
  for (const bathId of new Set([...baths.keys(), ...recorded.keys()])) {
    const bath = baths.get(bathId);
    const proof = proofs.baths.get(bathId);
    if (bath && proof?.laminated && !proof.unprovable) {
      // The whole set was laminated, the pieces of an issued co-owner too.
      for (const [detailId, qty] of asMap(bath.items)) add({ cardKind: 'bath', cardId: bathId, detailId, kind: 'laminated', roundId: null, qty });
    } else if (!proof?.withdrawn) for (const row of recorded.get(bathId) ?? []) add(row);
  }
  return [...rows.values()];
}
