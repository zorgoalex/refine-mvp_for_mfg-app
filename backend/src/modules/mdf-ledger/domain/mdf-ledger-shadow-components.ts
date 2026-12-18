// Shadow reconstructor: write batches are connected components of the graph detail ↔ card (stage 3, plan R2.6).
// A component is never split; small components are packed together up to a detail budget.
import { cardKey, type ShadowCardKey } from './mdf-ledger-shadow-facts';
import type { ShadowSnapshot } from './mdf-ledger-shadow-types';

export interface ShadowComponent {
  cards: ShadowCardKey[];
  detailIds: number[];
}

/** Extra edges from the stored ledger: a card's open memberships keep it tied to its old details (a position that left
 * the card is closed in the same component as the card). */
export type ShadowLedgerEdges = ReadonlyArray<{ card: ShadowCardKey; detailId: number }>;

export function shadowComponents(snapshot: ShadowSnapshot, ledger: ShadowLedgerEdges): ShadowComponent[] {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root) ?? root;
    let node = x;
    while (node !== root) { const next = parent.get(node)!; parent.set(node, root); node = next; }
    return root;
  };
  const add = (x: string) => { if (!parent.has(x)) parent.set(x, x); };
  const union = (a: string, b: string) => {
    add(a); add(b);
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb);
  };
  const edge = (card: ShadowCardKey, detailId: number) => union(card, `detail:${detailId}`);
  for (const p of snapshot.packets) {
    add(cardKey('packet', p.packetId));
    for (const i of p.items) edge(cardKey('packet', p.packetId), i.detailId);
    // «Весь заказ» ties the packet to every detail of the named orders.
    for (const orderId of p.wholeOrderIds) {
      for (const d of snapshot.details.values()) if (d.orderId === orderId) edge(cardKey('packet', p.packetId), d.detailId);
    }
  }
  for (const s of snapshot.bazisSets) {
    add(cardKey('bazisCutSet', s.setId));
    for (const i of s.items) edge(cardKey('bazisCutSet', s.setId), i.detailId);
    // A row switched off stays a member (R3.2): its detail belongs to the component too (agy r5-2).
    for (const d of s.disabledDetailIds ?? []) edge(cardKey('bazisCutSet', s.setId), d);
  }
  for (const b of snapshot.baths) {
    add(cardKey('bath', b.bathId));
    for (const i of b.items) edge(cardKey('bath', b.bathId), i.detailId);
  }
  for (const e of ledger) edge(e.card, e.detailId);

  const groups = new Map<string, ShadowComponent>();
  for (const node of parent.keys()) {
    const root = find(node);
    let group = groups.get(root);
    if (!group) { group = { cards: [], detailIds: [] }; groups.set(root, group); }
    if (node.startsWith('detail:')) group.detailIds.push(Number(node.slice(7)));
    else group.cards.push(node as ShadowCardKey);
  }
  return [...groups.values()].map((g) => ({ cards: g.cards.sort(), detailIds: g.detailIds.sort((a, b) => a - b) }))
    .sort((a, b) => (a.cards[0] ?? '') < (b.cards[0] ?? '') ? -1 : 1);
}

/** Packs whole components into batches of at most `budget` details (a larger component is its own batch). */
export function shadowBatches(components: readonly ShadowComponent[], budget = 500): ShadowComponent[][] {
  const batches: ShadowComponent[][] = [];
  let current: ShadowComponent[] = [];
  let size = 0;
  for (const c of components) {
    if (current.length && size + c.detailIds.length > budget) { batches.push(current); current = []; size = 0; }
    current.push(c);
    size += c.detailIds.length;
  }
  if (current.length) batches.push(current);
  return batches;
}
