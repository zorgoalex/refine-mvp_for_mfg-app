/**
 * Reactions in the CNC chat that mean «Распилено» — the same checks as the backend
 * (backend/src/modules/cnc-chat-signals/cnc-chat-signals.domain.ts): one ordinary emoji per entry, compared
 * without variation selectors (Telegram sends «❤», emoji pickers insert «❤️»).
 */
export const MAX_SAWN_REACTIONS = 8;
const MAX_REACTION_CODE_POINTS = 16;

export function canonicalSawnReaction(value: string): string {
  return value.replace(/[\uFE0E\uFE0F]/gu, '').normalize('NFC');
}

export function isValidSawnReaction(value: string): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  if ([...value].length > MAX_REACTION_CODE_POINTS) return false;
  if (/[\p{L}\p{N}\p{White_Space}\p{Cc}]/u.test(value)) return false;
  if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(value)) return false;
  return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)].length === 1;
}

/** Splits pasted text into emoji (spaces/commas allowed between them); returns the canonical new ones and errors. */
export function parseSawnReactionInput(text: string): { reactions: string[]; invalid: string[] } {
  const reactions: string[] = [];
  const invalid: string[] = [];
  const segments = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)]
    .map((segment) => segment.segment)
    .filter((segment) => !/^[\s,;]+$/u.test(segment));
  for (const segment of segments) {
    if (isValidSawnReaction(segment)) {
      const value = canonicalSawnReaction(segment);
      if (!reactions.includes(value)) reactions.push(value);
    } else {
      invalid.push(segment);
    }
  }
  return { reactions, invalid };
}

export function sameSawnReactionSet(left: readonly string[], right: readonly string[]): boolean {
  const a = new Set(left.map(canonicalSawnReaction));
  const b = new Set(right.map(canonicalSawnReaction));
  return a.size === b.size && [...a].every((value) => b.has(value));
}

/** Reactions present before and missing now (their signals will close after the next poll). */
export function removedSawnReactions(before: readonly string[], after: readonly string[]): string[] {
  const next = new Set(after.map(canonicalSawnReaction));
  return before.filter((value) => !next.has(canonicalSawnReaction(value)));
}
