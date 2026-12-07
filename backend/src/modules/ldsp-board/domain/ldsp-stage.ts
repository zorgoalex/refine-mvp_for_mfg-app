/**
 * Stages of the «ЛДСП-работы» board. A stage belongs to a whole saw order; the stages an order does not need
 * (no edge banding, no drilling) are not on its route and are passed over.
 */
export const LDSP_STAGES = ['to_saw', 'sawn', 'edged', 'drilled', 'done'] as const;
export type LdspStage = typeof LDSP_STAGES[number];

export const LDSP_STAGE_LABELS: Record<LdspStage, string> = {
  to_saw: 'К распилу', sawn: 'Распилено', edged: 'Закромлено', drilled: 'Присажено', done: 'Готово',
};

export interface LdspStageNeeds { edging: boolean; drilling: boolean }

export const isLdspStage = (value: unknown): value is LdspStage => typeof value === 'string' && (LDSP_STAGES as readonly string[]).includes(value);

/**
 * What an order needs, from the totals the agent sends with the folder: edge banding when there is edge length,
 * drilling when there are holes. A missing or unreadable number means the stage is needed: a stage is never
 * skipped on a guess.
 */
export function ldspStageNeeds(totals: unknown): LdspStageNeeds {
  const read = (key: string): number | null => {
    const value = typeof totals === 'object' && totals !== null ? (totals as Record<string, unknown>)[key] : undefined;
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  };
  const edge = read('edgeLengthM');
  const holes = read('holes');
  return { edging: edge === null || edge > 0, drilling: holes === null || holes > 0 };
}

/** The stages of an order in their order, without the ones it does not need. */
export function ldspRoute(needs: LdspStageNeeds): LdspStage[] {
  return LDSP_STAGES.filter((stage) => (stage === 'edged' ? needs.edging : stage === 'drilled' ? needs.drilling : true));
}

const rank = (stage: LdspStage): number => LDSP_STAGES.indexOf(stage);

/** The next stage of the route after `current`; null at the end. Works for a stage the order no longer needs. */
export function nextLdspStage(current: LdspStage, needs: LdspStageNeeds): LdspStage | null {
  return ldspRoute(needs).find((stage) => rank(stage) > rank(current)) ?? null;
}

export type LdspMoveKind = 'same' | 'forward' | 'back' | 'forbidden';

/**
 * A card goes one stage of its route forward, or back to any earlier stage of its route. Jumping forward over a
 * needed stage and going to a stage the order does not need are refused.
 */
export function classifyLdspMove(current: LdspStage, target: LdspStage, needs: LdspStageNeeds): LdspMoveKind {
  if (current === target) return 'same';
  if (!ldspRoute(needs).includes(target)) return 'forbidden';
  if (rank(target) < rank(current)) return 'back';
  return nextLdspStage(current, needs) === target ? 'forward' : 'forbidden';
}

/** Where a card may go from its stage: the targets the screen offers and the server accepts. */
export function ldspTargets(current: LdspStage, needs: LdspStageNeeds): { forward: LdspStage | null; back: LdspStage[] } {
  return { forward: nextLdspStage(current, needs), back: ldspRoute(needs).filter((stage) => rank(stage) < rank(current)) };
}

export type LdspAutomationDecision = 'move' | 'stage_not_needed' | 'already_there_or_further' | 'not_next_stage';

/**
 * What a rule does with a card: the same route as a move by hand, forward only — the card goes to the target when
 * it is the next stage of its route. A card that is already there or further is left alone (a rule never takes a
 * card back), so is a target the order does not need and a target further than the next stage.
 */
export function decideLdspAutomationMove(current: LdspStage, target: LdspStage, needs: LdspStageNeeds): LdspAutomationDecision {
  const kind = classifyLdspMove(current, target, needs);
  if (kind === 'forward') return 'move';
  if (kind === 'same' || kind === 'back') return 'already_there_or_further';
  return ldspRoute(needs).includes(target) ? 'not_next_stage' : 'stage_not_needed';
}
