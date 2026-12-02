/**
 * Matching of a Bazis saw order to a 1C customer order. The key is the number: the digits at the end of the 1C
 * number equal the number of the folder, and the dates lie within the window. The series in front of the digits
 * is written by people any way they like («Распил-9824», «рас 9824», «М Рас-9824»), so it is normalized and
 * compared with a list: a document of another series («МДФ-648») is never linked automatically.
 */

/** Days between the date of the folder and the date of the 1C order within which they can be the same order. */
export const ONEC_MATCH_WINDOW_DAYS = 60;

/** Series of the 1C orders a saw folder is linked to automatically (normalized: lower case, letters and digits only). */
export const SAW_SERIES: readonly string[] = ['распил', 'рас', 'распи', 'расп', 'раси', 'мрас', 'пр'];
/** A «БР-N» folder is a set of «Базис-раскрой»: in 1C only the same series fits. */
export const BR_SERIES: readonly string[] = ['бр'];

export interface OnecNumberParts { series: string; tail: number | null }

/** «М Рас-9506» → series «мрас», tail 9506. A number without digits at the end has no tail. */
export function splitOnecNumber(number: string | null | undefined): OnecNumberParts {
  const text = (number ?? '').trim();
  const match = /(\d{1,15})$/.exec(text);
  const head = match ? text.slice(0, match.index) : text;
  const series = head.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const tail = match ? Number(match[1]) : null;
  return { series, tail: tail !== null && Number.isSafeInteger(tail) ? tail : null };
}

/** The series a folder with this prefix may be linked to automatically. */
export function allowedSeries(orderPrefix: string): readonly string[] {
  return orderPrefix === 'бр' ? BR_SERIES : SAW_SERIES;
}

export interface OnecCandidate {
  sourceId: number;
  refKey: string;
  number: string | null;
}

export interface ActiveLink {
  linkId: number;
  kind: 'linked' | 'not_in_onec';
  origin: 'auto' | 'manual';
  sourceId: number | null;
  refKey: string | null;
}

/** Candidates of a series the folder is linked to automatically; the rest are shown but only a person links them. */
export function automaticCandidates<T extends OnecCandidate>(candidates: readonly T[], orderPrefix: string): T[] {
  const series = allowedSeries(orderPrefix);
  return candidates.filter((candidate) => series.includes(splitOnecNumber(candidate.number).series));
}

export type MatchState = 'linked' | 'not_in_onec' | 'ambiguous' | 'not_found';

export type MatchDecision =
  | { action: 'keep'; state: MatchState }
  | { action: 'link'; candidate: OnecCandidate; close: null | { linkId: number; reason: 'changed_in_onec' } }
  | { action: 'close'; linkId: number; reason: 'ambiguous' | 'not_found'; state: MatchState };

const same = (link: ActiveLink, candidate: OnecCandidate): boolean =>
  link.sourceId === candidate.sourceId && (link.refKey ?? '').toLowerCase() === candidate.refKey.toLowerCase();

/**
 * What the automatic matcher does with an order, by the full set of its automatic candidates. A link made by a
 * person and the mark «не заказ 1С» are never touched.
 */
export function decideMatch(candidates: readonly OnecCandidate[], link: ActiveLink | null): MatchDecision {
  if (link && (link.origin === 'manual' || link.kind === 'not_in_onec')) {
    return { action: 'keep', state: link.kind === 'not_in_onec' ? 'not_in_onec' : 'linked' };
  }
  if (candidates.length === 1) {
    const candidate = candidates[0]!;
    if (!link) return { action: 'link', candidate, close: null };
    if (same(link, candidate)) return { action: 'keep', state: 'linked' };
    return { action: 'link', candidate, close: { linkId: link.linkId, reason: 'changed_in_onec' } };
  }
  const state: MatchState = candidates.length > 1 ? 'ambiguous' : 'not_found';
  if (!link) return { action: 'keep', state };
  return { action: 'close', linkId: link.linkId, reason: state === 'ambiguous' ? 'ambiguous' : 'not_found', state };
}
