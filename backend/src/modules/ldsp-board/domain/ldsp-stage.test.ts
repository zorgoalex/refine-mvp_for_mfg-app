import { describe, expect, it } from 'vitest';
import { classifyLdspMove, decideLdspAutomationMove, ldspRoute, ldspStageNeeds, ldspTargets, nextLdspStage } from './ldsp-stage';

const all = { edging: true, drilling: true };
const sawOnly = { edging: false, drilling: false };

describe('stages of the «ЛДСП-работы» board', () => {
  it('reads what an order needs from its totals and never skips a stage on a guess', () => {
    expect(ldspStageNeeds({ edgeLengthM: 12.5, holes: 0 })).toEqual({ edging: true, drilling: false });
    expect(ldspStageNeeds({ edgeLengthM: 0, holes: 4 })).toEqual({ edging: false, drilling: true });
    expect(ldspStageNeeds({})).toEqual(all);
    expect(ldspStageNeeds(null)).toEqual(all);
    expect(ldspStageNeeds({ edgeLengthM: '0', holes: Number.NaN })).toEqual(all);
  });

  it('leaves the stages an order does not need out of its route', () => {
    expect(ldspRoute(all)).toEqual(['to_saw', 'sawn', 'edged', 'drilled', 'done']);
    expect(ldspRoute({ edging: true, drilling: false })).toEqual(['to_saw', 'sawn', 'edged', 'done']);
    expect(ldspRoute(sawOnly)).toEqual(['to_saw', 'sawn', 'done']);
    expect(nextLdspStage('sawn', sawOnly)).toBe('done');
    expect(nextLdspStage('done', all)).toBeNull();
  });

  it('moves one needed stage forward or back to any earlier one', () => {
    expect(classifyLdspMove('to_saw', 'sawn', all)).toBe('forward');
    expect(classifyLdspMove('to_saw', 'edged', all)).toBe('forbidden');
    expect(classifyLdspMove('sawn', 'drilled', { edging: false, drilling: true })).toBe('forward');
    expect(classifyLdspMove('sawn', 'edged', { edging: false, drilling: true })).toBe('forbidden');
    expect(classifyLdspMove('done', 'to_saw', all)).toBe('back');
    expect(classifyLdspMove('drilled', 'sawn', all)).toBe('back');
    expect(classifyLdspMove('edged', 'edged', all)).toBe('same');
  });

  it('carries on from a stage the order no longer needs', () => {
    // The order was edged, then a new revision came without edges: the card stays and goes on to the next stage.
    expect(nextLdspStage('edged', { edging: false, drilling: true })).toBe('drilled');
    expect(ldspTargets('edged', sawOnly)).toEqual({ forward: 'done', back: ['to_saw', 'sawn'] });
    expect(ldspTargets('to_saw', all)).toEqual({ forward: 'sawn', back: [] });
  });

  it('a rule moves a card only to the next stage of its route, never back and never to a stage the order does not need', () => {
    const everything = { edging: true, drilling: true };
    const noEdge = { edging: false, drilling: true };
    expect(decideLdspAutomationMove('to_saw', 'sawn', everything)).toBe('move');
    expect(decideLdspAutomationMove('sawn', 'drilled', noEdge)).toBe('move');
    expect(decideLdspAutomationMove('sawn', 'sawn', everything)).toBe('already_there_or_further');
    expect(decideLdspAutomationMove('edged', 'sawn', everything)).toBe('already_there_or_further');
    expect(decideLdspAutomationMove('to_saw', 'edged', everything)).toBe('not_next_stage');
    expect(decideLdspAutomationMove('sawn', 'edged', noEdge)).toBe('stage_not_needed');
  });
});
