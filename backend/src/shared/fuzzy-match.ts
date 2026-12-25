/**
 * Fuzzy matching of a name against a list of reference names — one module for the browser and the backend
 * (`@shared/fuzzy-match`). No dependencies, no I/O: text in, ranked candidates out.
 *
 * What counts as «the same name written differently»:
 * - case, «ё/е», punctuation and spacing («AL 47 Лайт беж» ↔ «AL47 Лайт беж»);
 * - one name being the other with extra words («Гнутый» ↔ «Гнутый фасад», «Дуб Вотан; FocusPrime» ↔
 *   «Дуб вотан пленка; FocusPrime»);
 * - shortened words and single typos («Геом.» ↔ «Геометрия», «модейра» ↔ «мадейра»).
 *
 * `suggestFuzzyMatch` answers only when one candidate is clearly the best: a weak or an ambiguous match is no answer,
 * so a caller can prefill a field with it and still leave the choice to the person.
 */

export interface FuzzyCandidate<T> {
  value: T;
  label: string;
}

export interface FuzzyMatch<T> extends FuzzyCandidate<T> {
  /** 0…1: 1 — the same name up to case, «ё» and punctuation. */
  score: number;
}

export interface FuzzySuggestOptions {
  /** The lowest score that may be suggested. */
  minScore?: number;
  /** How far the best candidate must be ahead of the next different one. */
  minGap?: number;
}

/** Two of three words in common («Геом. по фото» ↔ «по фото/схеме») is 0.54; one of two («Дуб светлый» ↔ «Дуб тёмный») — 0.44. */
export const FUZZY_SUGGEST_MIN_SCORE = 0.5;
export const FUZZY_SUGGEST_MIN_GAP = 0.05;

/** Lower case, «ё» → «е», everything but letters and digits → a space. */
export function normalizeFuzzyText(value: string): string {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase('ru-RU')
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function tokensOf(normalized: string): string[] {
  return normalized.length === 0 ? [] : normalized.split(' ');
}

/** Short words («по», «и», «0») say little about a name. */
function tokenWeight(token: string): number {
  return token.length <= 2 ? 0.5 : 1;
}

/** Edit distance with a cut-off: anything above `limit` is reported as `limit + 1`. */
function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      current.push(value);
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > limit) return limit + 1;
    previous = current;
  }
  return previous[b.length];
}

/** The same word: equal, a shortening of at least four letters, or one typo in a word of five letters and more. */
function sameToken(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 4 && long.startsWith(short)) return true;
  return short.length >= 5 && editDistance(a, b, 1) <= 1;
}

/** Weight of the words of `from` that have a pair in `to` (each word of `to` is used once), and the weight of all. */
function matchedWeight(from: string[], to: string[]): { matched: number; total: number } {
  const free = [...to];
  let matched = 0;
  let total = 0;
  for (const token of from) {
    const weight = tokenWeight(token);
    total += weight;
    let index = free.indexOf(token);
    if (index < 0) index = free.findIndex((other) => sameToken(token, other));
    if (index >= 0) {
      matched += weight;
      free.splice(index, 1);
    }
  }
  return { matched, total };
}

/**
 * Words: how much of the shorter name is found in the longer one, lowered a little when the longer name has a lot of
 * words of its own («Гнутый» in «Гнутый фасад» — 0.875; a name equal word for word — 1).
 */
function tokenScore(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const left = matchedWeight(a, b);
  const right = matchedWeight(b, a);
  const [short, long] = left.total <= right.total ? [left, right] : [right, left];
  if (short.total === 0 || long.total === 0) return 0;
  const coverage = short.matched / short.total;
  const extra = long.matched / long.total;
  return coverage * (0.75 + 0.25 * extra);
}

function trigramsOf(compact: string): Map<string, number> {
  const padded = `  ${compact} `;
  const grams = new Map<string, number>();
  for (let index = 0; index + 3 <= padded.length; index += 1) {
    const gram = padded.slice(index, index + 3);
    grams.set(gram, (grams.get(gram) ?? 0) + 1);
  }
  return grams;
}

/** Letters: the Dice coefficient of the trigrams of the names written without spaces. */
function trigramScore(a: string, b: string): number {
  if (a.length === 0 || b.length === 0) return 0;
  const left = trigramsOf(a);
  const right = trigramsOf(b);
  let common = 0;
  let leftSize = 0;
  let rightSize = 0;
  for (const [gram, count] of left) {
    leftSize += count;
    common += Math.min(count, right.get(gram) ?? 0);
  }
  for (const count of right.values()) rightSize += count;
  return (2 * common) / (leftSize + rightSize);
}

/** 0…1: how alike two names are. */
export function fuzzySimilarity(a: string, b: string): number {
  const left = normalizeFuzzyText(a);
  const right = normalizeFuzzyText(b);
  if (left.length === 0 || right.length === 0) return 0;
  if (left === right) return 1;
  const leftCompact = left.replace(/ /g, '');
  const rightCompact = right.replace(/ /g, '');
  if (leftCompact === rightCompact) return 0.99;
  const score = Math.max(tokenScore(tokensOf(left), tokensOf(right)), trigramScore(leftCompact, rightCompact));
  return Math.min(0.98, score);
}

/** Candidates from the most alike down; equal scores keep the order of the list. */
export function rankFuzzyMatches<T>(query: string, candidates: ReadonlyArray<FuzzyCandidate<T>>): FuzzyMatch<T>[] {
  return candidates
    .map((candidate, index) => ({ value: candidate.value, label: candidate.label, score: fuzzySimilarity(query, candidate.label), index }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map(({ value, label, score }) => ({ value, label, score }));
}

/**
 * The candidate to offer for `query`: the best one, when it is alike enough and clearly ahead of the next candidate
 * with a different name. `null` — nothing is alike enough, or two different names are equally alike.
 */
export function suggestFuzzyMatch<T>(
  query: string,
  candidates: ReadonlyArray<FuzzyCandidate<T>>,
  options: FuzzySuggestOptions = {},
): FuzzyMatch<T> | null {
  const minScore = options.minScore ?? FUZZY_SUGGEST_MIN_SCORE;
  const minGap = options.minGap ?? FUZZY_SUGGEST_MIN_GAP;
  const ranked = rankFuzzyMatches(query, candidates);
  const best = ranked[0];
  if (!best || best.score < minScore) return null;
  const bestName = normalizeFuzzyText(best.label);
  const rival = ranked.find((item, index) => index > 0 && normalizeFuzzyText(item.label) !== bestName);
  // Two entries with one name are one answer only when they are one entry.
  const twin = ranked.find((item, index) => index > 0 && item.value !== best.value && normalizeFuzzyText(item.label) === bestName);
  if (twin) return null;
  if (rival && best.score - rival.score < minGap) return null;
  return best;
}
