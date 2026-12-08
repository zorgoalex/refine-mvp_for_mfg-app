import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/apiError';
import { ldspBoardSearch } from '../../api/ldspBoardApi';
import { canDropTo, cardFacts, classifyLdspFailure, ldspMoveAuthor, ldspRoute, ldspTargets, previousStage } from './ldspBoardModel';

const card = (stage: 'to_saw' | 'sawn' | 'edged' | 'drilled' | 'done', needsEdging = true, needsDrilling = true) => ({ stage, needsEdging, needsDrilling });

describe('the «ЛДСП-работы» board model', () => {
  it('offers the next needed stage and every earlier one of the route', () => {
    expect(ldspRoute(card('to_saw', false, true))).toEqual(['to_saw', 'sawn', 'drilled', 'done']);
    expect(ldspTargets(card('sawn', false, true))).toEqual({ forward: 'drilled', back: ['to_saw'] });
    expect(ldspTargets(card('done'))).toEqual({ forward: null, back: ['to_saw', 'sawn', 'edged', 'drilled'] });
    expect(canDropTo(card('to_saw'), 'sawn')).toBe(true);
    expect(canDropTo(card('to_saw'), 'edged')).toBe(false);
    expect(canDropTo(card('sawn', false, false), 'edged')).toBe(false);
    expect(canDropTo(card('sawn', false, false), 'done')).toBe(true);
    expect(canDropTo(card('drilled'), 'drilled')).toBe(false);
    expect(previousStage(card('done', false, true))).toBe('drilled');
    expect(previousStage(card('to_saw'))).toBeNull();
  });

  it('shows the numbers a folder carries and builds the request', () => {
    expect(cardFacts({ materialCount: 2, sheets: 5, pieceCount: 40 })).toBe('2 матер. · 5 лист. · 40 шт.');
    expect(cardFacts({ materialCount: 1, sheets: null, pieceCount: null })).toBe('1 матер.');
    expect(ldspBoardSearch({ q: ' 177 ', dateFrom: '2026-11-01', workshopCopy: true, doneDays: 14 })).toBe('q=177&dateFrom=2026-11-01&workshopCopy=true&doneDays=14');
    expect(ldspBoardSearch({})).toBe('');
  });

  it('tells a switched-off board and a card that changed from a plain error', () => {
    const failure = (status: number, code: string) => classifyLdspFailure(new ApiError({ status, code: code as never, message: 'x' }));
    expect(failure(503, 'LDSP_BOARD_DISABLED')).toEqual({ kind: 'disabled' });
    expect(failure(409, 'LDSP_BOARD_STALE').kind).toBe('stale');
    expect(failure(409, 'LDSP_BOARD_COMPOSITION_CHANGED').kind).toBe('stale');
    expect(failure(409, 'LDSP_BOARD_ORDER_MERGED').kind).toBe('stale');
    expect(failure(422, 'LDSP_BOARD_MOVE_NOT_ALLOWED').kind).toBe('error');
    expect(classifyLdspFailure(new Error('сеть'))).toEqual({ kind: 'error', message: 'сеть' });
  });

  it('names who moved a card: the person, or the rule of «Автостатусы» by its name — never an id', () => {
    expect(ldspMoveAuthor({ origin: 'manual', movedBy: 'Администратор' })).toBe('Администратор');
    expect(ldspMoveAuthor({ origin: 'manual', movedBy: null })).toBe('—');
    expect(ldspMoveAuthor({ origin: 'automation', movedBy: null, ruleName: ' Распилено по биркам ' })).toBe('автоматически, правило «Распилено по биркам»');
    expect(ldspMoveAuthor({ origin: 'automation', movedBy: null, ruleName: null })).toBe('автоматически');
  });
});
