import { describe, expect, it } from 'vitest';
import { fuzzySimilarity, normalizeFuzzyText, rankFuzzyMatches, suggestFuzzyMatch } from './fuzzy-match';

const list = (...labels: string[]) => labels.map((label, index) => ({ value: index + 1, label }));

describe('normalizeFuzzyText', () => {
  it('drops case, «ё», punctuation and extra spaces', () => {
    expect(normalizeFuzzyText('  Плёнка мат. OR-11  Газания (0,25мм); ADILET ')).toBe('пленка мат or 11 газания 0 25мм adilet');
    expect(normalizeFuzzyText('по фото/схеме')).toBe('по фото схеме');
    expect(normalizeFuzzyText(' ;-/ ')).toBe('');
  });
});

describe('fuzzySimilarity', () => {
  it('is 1 for the same name up to case and punctuation, and 0 for an empty one', () => {
    expect(fuzzySimilarity('Дуб модейра янтарь', 'дуб модейра янтарь')).toBe(1);
    expect(fuzzySimilarity('Дуб Вотан; FocusPrime', 'дуб вотан, focusprime')).toBe(1);
    expect(fuzzySimilarity('', 'арка')).toBe(0);
    expect(fuzzySimilarity('—', 'арка')).toBe(0);
  });

  it('is almost 1 when only the spacing differs', () => {
    expect(fuzzySimilarity('AL 47 Лайт беж матовый; Алер', 'AL47 Лайт беж матовый; Алер')).toBe(0.99);
  });

  it('is symmetric and stays within 0…1', () => {
    const pairs: Array<[string, string]> = [
      ['Гнутый', 'Гнутый фасад'], ['Выборка по фото', 'по фото/схеме'], ['Арка вырез', 'арка'], ['МДФ 16 мм', 'ЛДСП 16 мм'],
    ];
    for (const [a, b] of pairs) {
      expect(fuzzySimilarity(a, b)).toBe(fuzzySimilarity(b, a));
      expect(fuzzySimilarity(a, b)).toBeGreaterThanOrEqual(0);
      expect(fuzzySimilarity(a, b)).toBeLessThanOrEqual(1);
    }
  });

  it('puts a name with extra words above a name with other words', () => {
    expect(fuzzySimilarity('Гнутый', 'Гнутый фасад')).toBeGreaterThan(0.8);
    expect(fuzzySimilarity('Лайт беж матовый; Алер', 'AL47 Лайт беж матовый; Алер'))
      .toBeGreaterThan(fuzzySimilarity('Лайт беж матовый; Алер', 'Лайт беж глянец; Алер'));
    expect(fuzzySimilarity('Гнутый', 'Арка')).toBeLessThan(0.3);
  });

  it('takes a shortened word and a single typo for the same word', () => {
    expect(fuzzySimilarity('Геом. по фото', 'Геометрия по фото')).toBeGreaterThan(0.95);
    expect(fuzzySimilarity('Дуб мадейра янтарь', 'Дуб модейра янтарь')).toBeGreaterThan(0.95);
    // a short word is not «one typo away» from another short word
    expect(fuzzySimilarity('Дуб', 'Дым')).toBeLessThan(0.6);
  });
});

describe('rankFuzzyMatches', () => {
  it('orders from the most alike down and keeps the list order for equal scores', () => {
    const ranked = rankFuzzyMatches('Гнутый', list('арка', 'Гнутый фасад', 'гнутый', 'Гнутый'));
    expect(ranked.map((item) => item.value)).toEqual([3, 4, 2, 1]);
    expect(ranked[0].score).toBe(1);
  });
});

describe('suggestFuzzyMatch', () => {
  // The films and the millings a person matched by hand in the import of a Bazis XML project.
  const films = list(
    'Плёнка мат. OR-11 Газания (0,25мм); ADILET',
    'Плёнка мат. OR-13 Ванда (0,25мм); ADILET',
    'AL47 Лайт беж матовый; Алер',
    'Дуб модейра янтарь; DECOR +',
    'дуб модейра янтарь',
    'Дуб вотан пленка; FocusPrime',
    'Белая матовая',
  );
  const millings = list('Гнутый фасад', 'по фото/схеме', 'арка', 'Модерн', 'Выборка');

  it.each([
    ['Плёнка мат. OR-11 Газания (0,25мм); ADILET', 'Плёнка мат. OR-11 Газания (0,25мм); ADILET'],
    ['Плёнка мат. OR-11 Газания (0,25мм)', 'Плёнка мат. OR-11 Газания (0,25мм); ADILET'],
    ['Плёнка мат. OR-13 Ванда (0,25мм); ADILET', 'Плёнка мат. OR-13 Ванда (0,25мм); ADILET'],
    ['Лайт беж матовый; Алер', 'AL47 Лайт беж матовый; Алер'],
    ['AL 47 Лайт беж матовый; Алер', 'AL47 Лайт беж матовый; Алер'],
    ['Дуб модейра янтарь; DECOR +', 'Дуб модейра янтарь; DECOR +'],
    ['Дуб модейра янтарь', 'дуб модейра янтарь'],
    ['Дуб Вотан; FocusPrime', 'Дуб вотан пленка; FocusPrime'],
  ])('film «%s» → «%s»', (name, expected) => {
    expect(suggestFuzzyMatch(name, films)?.label).toBe(expected);
  });

  it.each([
    ['Гнутый', 'Гнутый фасад'],
    ['Арка вырез', 'арка'],
    ['Геом. по фото', 'по фото/схеме'],
    ['Выборка по фото', 'Выборка'],
  ])('milling «%s» → «%s»', (name, expected) => {
    expect(suggestFuzzyMatch(name, millings)?.label).toBe(expected);
  });

  it('offers nothing when nothing is alike enough', () => {
    expect(suggestFuzzyMatch('Орех тёмный', films)).toBeNull();
    expect(suggestFuzzyMatch('МДФ 16 мм', list('ЛДСП 16 мм', 'ХДФ 3 мм'))).toBeNull();
    expect(suggestFuzzyMatch('Дуб светлый', list('Дуб тёмный'))).toBeNull();
    expect(suggestFuzzyMatch('', films)).toBeNull();
    expect(suggestFuzzyMatch('Гнутый', [])).toBeNull();
  });

  it('offers nothing when two different names are equally alike', () => {
    expect(suggestFuzzyMatch('Дуб', list('Дуб светлый', 'Дуб тёмный'))).toBeNull();
  });

  it('offers nothing when two entries carry the best name', () => {
    expect(suggestFuzzyMatch('Белая матовая', list('Белая матовая', 'белая  матовая'))).toBeNull();
  });

  it('takes an exact name even next to a longer one', () => {
    expect(suggestFuzzyMatch('Дуб модейра янтарь', films)?.value).toBe(5);
  });

  it('follows the thresholds of the caller', () => {
    expect(suggestFuzzyMatch('Гнутый', millings, { minScore: 0.9 })).toBeNull();
    expect(suggestFuzzyMatch('Дуб', list('Дуб светлый', 'Дуб тёмный'), { minGap: 0 })?.value).toBe(1);
  });
});
