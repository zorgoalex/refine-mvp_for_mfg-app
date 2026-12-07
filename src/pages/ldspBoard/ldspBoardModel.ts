import { ApiError } from '../../api/apiError';
import { LDSP_STAGES, type LdspCard, type LdspStage } from '../../api/ldspBoardApi';

export const LDSP_BOARD_DISABLED_TEXT = 'Раздел «ЛДСП-работы» сейчас выключен';
export const LDSP_STAGE_TITLES: Record<LdspStage, string> = {
  to_saw: 'К распилу', sawn: 'Распилено', edged: 'Закромлено', drilled: 'Присажено', done: 'Готово',
};

const rank = (stage: LdspStage): number => LDSP_STAGES.indexOf(stage);

/** The stages of an order in their order, without the ones it does not need (the same rule as on the server). */
export function ldspRoute(card: Pick<LdspCard, 'needsEdging' | 'needsDrilling'>): LdspStage[] {
  return LDSP_STAGES.filter((stage) => (stage === 'edged' ? card.needsEdging : stage === 'drilled' ? card.needsDrilling : true));
}

/** Where a card may go: one needed stage forward, or back to any earlier stage of its route. */
export function ldspTargets(card: Pick<LdspCard, 'stage' | 'needsEdging' | 'needsDrilling'>): { forward: LdspStage | null; back: LdspStage[] } {
  const route = ldspRoute(card);
  return {
    forward: route.find((stage) => rank(stage) > rank(card.stage)) ?? null,
    back: route.filter((stage) => rank(stage) < rank(card.stage)),
  };
}

export function canDropTo(card: Pick<LdspCard, 'stage' | 'needsEdging' | 'needsDrilling'>, stage: LdspStage): boolean {
  const targets = ldspTargets(card);
  return targets.forward === stage || targets.back.includes(stage);
}

/** The stage a card steps back to with the «←» button: the previous one of its route. */
export function previousStage(card: Pick<LdspCard, 'stage' | 'needsEdging' | 'needsDrilling'>): LdspStage | null {
  const back = ldspTargets(card).back;
  return back[back.length - 1] ?? null;
}

/** «2 матер. · 5 лист. · 40 шт.», without the numbers the folder does not carry. */
export function cardFacts(card: Pick<LdspCard, 'materialCount' | 'sheets' | 'pieceCount'>): string {
  return [`${card.materialCount} матер.`, card.sheets !== null ? `${card.sheets} лист.` : null,
    card.pieceCount !== null ? `${card.pieceCount} шт.` : null].filter(Boolean).join(' · ');
}

export type LdspFailure = { kind: 'disabled' } | { kind: 'stale'; message: string } | { kind: 'error'; message: string };

/** What a failed request means for the screen: the board is off, the card changed meanwhile, or a plain error. */
export function classifyLdspFailure(caught: unknown): LdspFailure {
  if (caught instanceof ApiError) {
    if (caught.code === 'LDSP_BOARD_DISABLED' || caught.code === 'BAZIS_SAW_ORDERS_DISABLED') return { kind: 'disabled' };
    if (caught.code === 'LDSP_BOARD_STALE') return { kind: 'stale', message: 'Карточка изменилась, пока вы работали. Доска обновлена — повторите.' };
    if (caught.code === 'LDSP_BOARD_ORDER_MERGED') return { kind: 'stale', message: 'Заказ объединён с другим. Доска обновлена.' };
    if (caught.code === 'LDSP_BOARD_COMPOSITION_CHANGED') {
      return { kind: 'stale', message: 'Состав заказа изменился после отметки этапа. Проверьте заказ и подтвердите состав на карточке.' };
    }
    if (caught.code === 'LDSP_BOARD_MOVE_NOT_ALLOWED') return { kind: 'error', message: 'Так перенести нельзя: карточка идёт на следующий этап или назад' };
    if (caught.status === 404 && caught.code !== 'LDSP_BOARD_ORDER_NOT_FOUND') return { kind: 'error', message: 'Экран ещё недоступен: backend не обновлён' };
  }
  return { kind: 'error', message: caught instanceof Error ? caught.message : 'Не удалось загрузить доску' };
}

/** Who moved the card, for the journal: the person, or the rule of «Автостатусы» by its name. */
export function ldspMoveAuthor(move: { origin: string; movedBy: string | null; ruleName?: string | null }): string {
  if (move.origin === 'automation') return move.ruleName?.trim() ? `автоматически, правило «${move.ruleName.trim()}»` : 'автоматически';
  return move.movedBy ?? '—';
}
