import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  canonicalSawnReaction, isValidSawnReaction, parseSawnReactionInput, removedSawnReactions, sameSawnReactionSet,
} from './sawnReactions';
import { sawnReactorText } from '../audit/sawnSignals';

describe('«Распилено» reactions in the settings', () => {
  it('accepts one ordinary emoji per entry, like the backend', () => {
    for (const ok of ['👍', '🔥', '❤️', '❤️‍🔥', '👍🏽', '🇰🇿']) expect(isValidSawnReaction(ok)).toBe(true);
    for (const bad of ['', 'готово', '👍🔥', ' ', '1']) expect(isValidSawnReaction(bad)).toBe(false);
    expect(canonicalSawnReaction('❤️')).toBe('❤');
  });

  it('splits pasted text into emoji and reports what is not one', () => {
    expect(parseSawnReactionInput('👍 🔥,❤️')).toEqual({ reactions: ['👍', '🔥', '❤'], invalid: [] });
    expect(parseSawnReactionInput('👍готово').invalid.length).toBeGreaterThan(0);
  });

  it('compares sets regardless of order and names what is removed', () => {
    expect(sameSawnReactionSet(['👍', '🔥'], ['🔥', '👍'])).toBe(true);
    expect(removedSawnReactions(['👍', '🔥'], ['🔥'])).toEqual(['👍']);
  });

  it('the backend copy of the checks stays the same', () => {
    const backend = readFileSync(join(__dirname, '../../../backend/src/modules/cnc-chat-signals/cnc-chat-signals.domain.ts'), 'utf8');
    const frontend = readFileSync(join(__dirname, 'sawnReactions.ts'), 'utf8');
    for (const rule of [
      String.raw`/[\p{L}\p{N}\p{White_Space}\p{Cc}]/u`,
      String.raw`/\p{Extended_Pictographic}|\p{Regional_Indicator}/u`,
      "granularity: 'grapheme'",
      'MAX_REACTION_CODE_POINTS = 16',
    ]) {
      expect(backend).toContain(rule);
      expect(frontend).toContain(rule);
    }
  });

  it('an author without a name is shown as «—», never as an internal id', () => {
    expect(sawnReactorText({ peerType: 'user', peerId: '123', displayName: null, username: null })).toBe('—');
  });
});
