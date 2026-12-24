import { analyzeFilmName, scoreCandidate, wordSimilarity, type FilmNameAnalysis } from './film-name-normalizer';

const TEXTURES = new Set(['мат', 'софт', 'глянец', 'супермат']);
/** The score from which the catalog import suggests a candidate too. */
const SCORE_FROM = 0.5;
export const SIMILAR_LIMIT = 8;
/** «Текстурная» at the end of a 1C name is a property of the catalog, not a word of the film's name. */
const CATALOG_MARK = /текстурн[а-я]*/gi;

/** Every distinctive word of the film (not a texture) is in the 1C name: «Агератум Кира» ⊂ «Агератум Alda AL-01 мат. ; kira». */
function contains(film: FilmNameAnalysis, item: FilmNameAnalysis): boolean {
  const words = film.words.filter((word) => !TEXTURES.has(word) && word.length >= 3);
  return words.length > 0 && words.every((word) => item.words.some((other) => wordSimilarity(word, other) >= 0.7));
}

/**
 * The 1C names that may be the same film written another way, best first. There is no threshold that separates a duplicate
 * from another film (measured 23.12: plan 1c-agent C4 §1), so this only fills the list a person looks through — nothing is
 * linked or refused by it. The supplier is not a filter: ERP and 1C often name it differently.
 */
export function similarNomenclature<T extends { name: string }>(filmName: string, items: readonly T[], limit = SIMILAR_LIMIT): T[] {
  const film = analyzeFilmName(filmName);
  return items
    .map((item) => {
      const analysis = analyzeFilmName(item.name.replace(CATALOG_MARK, ' '));
      const { score } = scoreCandidate(film, analysis);
      const sameVendor = film.vendorKey !== null && film.vendorKey === analysis.vendorKey;
      return { item, shown: score >= SCORE_FROM || contains(film, analysis), rank: score + (sameVendor ? 0.2 : 0) };
    })
    .filter((candidate) => candidate.shown)
    .sort((a, b) => b.rank - a.rank || a.item.name.localeCompare(b.item.name, 'ru'))
    .slice(0, limit)
    .map((candidate) => candidate.item);
}
