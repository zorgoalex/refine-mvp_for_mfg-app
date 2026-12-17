// Shadow reconstructor, step 2: proofs + live composition + current ledger rows → the ledger writes of one component
// (stage 3, plan rev 4: R2.1–R2.5, R3.3, R3.6, R3.7). Pure; the executor applies the plan in one transaction.
import { cardHeld } from './mdf-ledger-rounds';
import { applyConfirmation, applyFalsePositive, applyRevocation, type MdfRegisteredRound } from './mdf-ledger-progress';
import type { ShadowCardKey, ShadowCardProof } from './mdf-ledger-shadow-facts';
import type { ShadowDetail } from './mdf-ledger-shadow-types';
import type { MdfCardKind, MdfLedgerBalance } from './mdf-ledger-types';
import type { ShadowStep } from './mdf-ledger-shadow-types';

export interface ShadowMembership {
  cardKind: MdfCardKind;
  cardId: string;
  detailId: number;
  scope: 'position' | 'whole_order';
  generation: number;
  orderId: number;
  isRework: boolean;
  balanceGeneration: number;
}

/** One card of the component as it should be now. */
export interface ShadowDesiredCard {
  cardKind: 'packet' | 'bazisCutSet' | 'bath';
  cardId: string;
  isRework: boolean;
  /** Live composition: detail → quantity. */
  composition: ReadonlyMap<number, number>;
  proof?: ShadowCardProof;
  /** «Весь заказ» declarations of this card: detail → declared quantity (R3.4). */
  wholeOrder?: ReadonlyMap<number, number>;
  /** Positions that stay members without demand (a Bazis row switched off, R3.2): membership open, work revoked. */
  kept?: readonly number[];
}

export type ShadowWrite =
  | { op: 'owner'; detailId: number; orderId: number; transfer: boolean }
  | { op: 'open_membership'; m: ShadowMembership }
  | { op: 'close_membership'; m: ShadowMembership; reason: string }
  | { op: 'bump_balance_generation'; m: ShadowMembership; to: number }
  | { op: 'progress'; m: ShadowMembership; stage: 'cut' | 'whole_order'; roundId: number | null; isRework: boolean;
      progressId: number | null; doneQty: number;
      evidence: { kind: 'seed' | 'reconfirm' | 'revoke' | 'transfer_out' | 'transfer_in'; originKey: string; asserted: number; roundId: number | null } };

export interface ShadowReconcileInput {
  cards: readonly ShadowDesiredCard[];
  details: ReadonlyMap<number, ShadowDetail>;
  /** Open memberships of the component's cards. */
  memberships: readonly ShadowMembership[];
  /** All balances of those memberships (open generations). */
  balances: readonly MdfLedgerBalance[];
  /** Current owner rows per detail. */
  owners: ReadonlyMap<number, number>;
  /** Highest membership generation ever used per `card|detail|scope` key (closed ones included): a new generation
   * continues after it (the primary key keeps closed generations). */
  lastGeneration?: ReadonlyMap<string, number>;
}

export const membershipKey = (m: Pick<ShadowMembership, 'cardKind' | 'cardId' | 'detailId' | 'scope'>) =>
  `${m.cardKind}|${m.cardId}|${m.detailId}|${m.scope}`;

/** The round a fact belongs to, at the fact's moment (R3.3): the detail was in the round and the round was open then. */
export function roundAt(detail: ShadowDetail | undefined, at: string): MdfRegisteredRound | null {
  const moment = Date.parse(at);
  for (const r of detail?.rounds ?? []) {
    if (Date.parse(r.addedAt) > moment) continue;
    if (r.closedAt !== null && Date.parse(r.closedAt) <= moment) continue;
    // Still open now, or closed later: normal closure keeps the round row; a false positive merges into ordinary work.
    const status = r.closedAt === null ? 'open' : r.closeReason === 'false_positive' ? 'false_positive' : 'closed_276';
    return { roundId: r.roundId, status };
  }
  return null;
}

/** Is a card held now: any live position in a currently open round (§3.5). */
export function cardHeldNow(composition: ReadonlyMap<number, number>, details: ReadonlyMap<number, ShadowDetail>): boolean {
  return cardHeld([...composition.keys()].map((detailId) => {
    const d = details.get(detailId);
    return { detailId, productionRound: 1, inOpenRound: !!d?.rounds.some((r) => r.closedAt === null), detached: false };
  }));
}

export interface ShadowReconcilePlan {
  writes: ShadowWrite[];
  /** Details with lamination but no proven cut (computed later by the obligation plan) are not here. */
  diagnostics: Array<{ reason: string; cardKind?: string; cardId?: string; detailId?: number }>;
}

/** Memberships, owners and balances of one component. Allocations are planned afterwards by planMdfObligations. */
export function reconcileShadowComponent(input: ShadowReconcileInput): ShadowReconcilePlan {
  const writes: ShadowWrite[] = [];
  const diagnostics: ShadowReconcilePlan['diagnostics'] = [];
  const open = new Map(input.memberships.map((m) => [membershipKey(m), m]));
  const touched = new Set<string>();

  // Owners first (migration 315 lock order: owner → membership → balance).
  const details = new Set<number>();
  for (const card of input.cards) {
    // Every detail the card makes a member: explicit, kept (switched off) and declared (agy r5-2).
    for (const detailId of [...card.composition.keys(), ...(card.kept ?? []), ...(card.wholeOrder?.keys() ?? [])]) details.add(detailId);
  }
  for (const detailId of [...details].sort((a, b) => a - b)) {
    const live = input.details.get(detailId);
    if (!live) continue;
    const current = input.owners.get(detailId);
    if (current === undefined) writes.push({ op: 'owner', detailId, orderId: live.orderId, transfer: false });
    else if (current !== live.orderId) writes.push({ op: 'owner', detailId, orderId: live.orderId, transfer: true });
  }

  for (const card of [...input.cards].sort((a, b) => `${a.cardKind}|${a.cardId}` < `${b.cardKind}|${b.cardId}` ? -1 : 1)) {
    const position = new Map(card.composition);
    for (const detailId of card.kept ?? []) if (!position.has(detailId)) position.set(detailId, 0);
    const scopes: Array<['position' | 'whole_order', ReadonlyMap<number, number>]> = [['position', position]];
    if (card.wholeOrder?.size) scopes.push(['whole_order', card.wholeOrder]);
    for (const [scope, composition] of scopes) {
      for (const [detailId, qty] of [...composition].sort(([a], [b]) => a - b)) {
        const live = input.details.get(detailId);
        if (!live) continue;
        const key = membershipKey({ cardKind: card.cardKind, cardId: card.cardId, detailId, scope });
        touched.add(key);
        let m = open.get(key);
        // The position left the card and came back since the last run: its old generation closes (codex r2-6).
        if (m && scope === 'position' && card.proof?.departed?.has(detailId)) {
          writes.push({ op: 'close_membership', m, reason: 'left_card' });
          const generation = Math.max(m.generation, input.lastGeneration?.get(key) ?? 0) + 1;
          const next: ShadowMembership = { ...m, generation, orderId: live.orderId, isRework: card.isRework, balanceGeneration: 1 };
          writes.push({ op: 'open_membership', m: next });
          m = next;
        }
        // A rework designation change or an owner change of a card position = a new membership generation.
        if (m && (m.isRework !== card.isRework || (m.orderId !== live.orderId && scope === 'whole_order'))) {
          writes.push({ op: 'close_membership', m, reason: m.isRework !== card.isRework ? 'rework_changed' : 'owner_changed' });
          const generation = Math.max(m.generation, input.lastGeneration?.get(key) ?? 0) + 1;
          const next: ShadowMembership = { ...m, generation, isRework: card.isRework, orderId: live.orderId, balanceGeneration: 1 };
          writes.push({ op: 'open_membership', m: next });
          m = next;
        }
        if (!m) {
          m = { cardKind: card.cardKind, cardId: card.cardId, detailId, scope, generation: (input.lastGeneration?.get(key) ?? 0) + 1,
            orderId: live.orderId, isRework: card.isRework, balanceGeneration: 1 };
          writes.push({ op: 'open_membership', m });
        }
        if (card.cardKind === 'bath') continue; // bath balances are lamination, written by the obligation step
        m = positionBalances(writes, card, m, live, scope, scope === 'whole_order' ? qty : null,
          input.balances.filter((b) => b.cardKind === card.cardKind && b.cardId === card.cardId && b.detailId === detailId
            && b.scope === scope && b.membershipGeneration === m!.generation && b.membershipOpen));
      }
    }
  }
  // Positions that left their card: the generation closes (their allocations are released by the obligation step first).
  for (const [key, m] of open) {
    if (touched.has(key)) continue;
    writes.push({ op: 'close_membership', m, reason: 'left_card' });
  }
  return { writes, diagnostics };
}

/** Balances of one card position in its open generation (R2.1, R3.3, codex/agy r1):
 * 1. a round of the detail closed as a false positive merges into the ordinary row (core `applyFalsePositive`);
 * 2. a revocation zeroes the ordinary row and open-round rows, raises the balance generation (core `applyRevocation`;
 *    rows of normally closed rounds stay);
 * 3. the proof's steps are applied in order, each in the round at its own moment (core `applyConfirmation` against the
 *    rows as they are now) — idempotent: steps already reflected add nothing, a reset re-seeds the same split.
 * A «весь заказ» row asserts its fixed declaration (R3.4). Returns the membership (balance generation may grow). */
function positionBalances(writes: ShadowWrite[], card: ShadowDesiredCard, m: ShadowMembership, live: ShadowDetail,
  scope: 'position' | 'whole_order', declared: number | null, stored: readonly MdfLedgerBalance[]): ShadowMembership {
  const stage = scope === 'whole_order' ? 'whole_order' as const : 'cut' as const;
  const rows = stored.filter((r) => r.stage === stage).map((r) => ({ ...r }));
  let nextTemp = -1;
  const idOf = (progressId: number) => (progressId > 0 ? progressId : null);
  const origin = (mm: ShadowMembership, kind: string, factId: string) =>
    `shadow:${card.cardKind}:${card.cardId}:${mm.generation}:${mm.balanceGeneration}:${kind}:${factId}`;
  const put = (mm: ShadowMembership, row: { roundId: number | null; isRework: boolean; progressId: number | null }, doneQty: number,
    kind: NonNullable<Extract<ShadowWrite, { op: 'progress' }>['evidence']>['kind'], factId: string, asserted: number) => {
    writes.push({ op: 'progress', m: mm, stage, roundId: row.roundId, isRework: row.isRework, progressId: row.progressId, doneQty,
      evidence: { kind, originKey: origin(mm, kind, factId), asserted, roundId: row.roundId } });
    const local = rows.find((r) => r.roundId === row.roundId && r.isRework === row.isRework);
    if (local) local.doneQty = doneQty;
    // A row planned in this run gets a unique temporary id, so the core rules see it too (codex r2-4).
    else rows.push({ progressId: row.progressId ?? nextTemp--, cardKind: card.cardKind, cardId: card.cardId, detailId: live.detailId,
      orderId: mm.orderId, scope, membershipGeneration: mm.generation, membershipOpen: true, stage, roundId: row.roundId,
      isRework: row.isRework, doneQty });
  };

  // 1. False-positive rounds merge into ordinary work (codex r1-1).
  if (scope === 'position') {
    for (const round of live.rounds.filter((r) => r.closeReason === 'false_positive')) {
      for (const merge of applyFalsePositive(rows, round.roundId)) {
        for (const from of merge.from) {
          const row = rows.find((r) => r.progressId === from.progressId)!;
          put(m, { ...row, progressId: idOf(row.progressId) }, 0, 'transfer_out', `round${round.roundId}`, from.previousDone);
        }
        const ordinary = rows.find((r) => r.roundId === null && !r.isRework);
        put(m, { roundId: null, isRework: false, progressId: idOf(ordinary?.progressId ?? merge.into.progressId ?? -1) },
          merge.into.newDone, 'transfer_in', `round${round.roundId}`, merge.into.newDone);
      }
    }
  }

  // 2. Revocation by the core rule (codex r1-2).
  const revokedBy = card.proof?.revoked.get(live.detailId);
  if (revokedBy) {
    const openRounds = new Set(live.rounds.filter((r) => r.closedAt === null).map((r) => r.roundId));
    const changes = applyRevocation(rows, openRounds);
    if (changes.length) {
      const bumped: ShadowMembership = { ...m, balanceGeneration: m.balanceGeneration + 1 };
      writes.push({ op: 'bump_balance_generation', m, to: bumped.balanceGeneration });
      for (const change of changes) {
        const row = rows.find((r) => r.progressId === change.progressId)!;
        put(bumped, { ...row, progressId: idOf(row.progressId) }, 0, 'revoke', revokedBy, 0);
      }
      m = bumped;
    }
  }

  // 3. Proven steps, each in its own round.
  const steps: ShadowStep[] = scope === 'whole_order'
    ? (declared && declared > 0 ? [{ qty: declared, factId: 'declaration', at: new Date(0).toISOString(), source: 'auto' }] : [])
    : card.proof?.confirmed.get(live.detailId)?.steps ?? [];
  for (const step of steps) {
    // R3.4: a declaration is fixed once recorded (an order edit never grows it).
    if (scope === 'whole_order' && rows.some((r) => r.doneQty > 0)) break;
    const result = applyConfirmation({ rows: rows.filter((r) => r.membershipGeneration === m.generation),
      membership: { open: true, generation: m.generation, balanceGeneration: m.balanceGeneration },
      asserted: step.qty, registeredRound: scope === 'whole_order' ? null : roundAt(live, step.at), cardIsRework: card.isRework });
    if (result.kind !== 'increment') continue;
    const target = rows.find((r) => r.roundId === result.target.roundId && r.isRework === result.target.isRework);
    const first = rows.every((r) => r.doneQty === 0);
    put(m, { roundId: result.target.roundId, isRework: result.target.isRework, progressId: target ? idOf(target.progressId) : null },
      result.newDone, first ? 'seed' : 'reconfirm', step.factId, step.qty);
  }
  return m;
}
