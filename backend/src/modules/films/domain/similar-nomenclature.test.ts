import { describe, expect, it } from 'vitest';
import { similarNomenclature } from './similar-nomenclature';

const names = (film: string, items: string[]) => similarNomenclature(film, items.map((name) => ({ name }))).map((item) => item.name);

describe('similar 1C nomenclature of a film (pairs seen on stage 23.12)', () => {
  const OTHER = ['Бетон графит ; Kira', 'Дуб сонома ; DECOR + Текстурная', 'Белый глянец ; Алер'];

  it('shows the same film written another way', () => {
    for (const [film, item] of [
      ['Лен светлый Алер', 'Лен светлый AL55 пленка ; Алер '],
      ['Терракот софт AS74-Алер', 'AS74 Терракот софт .Алер Текстурная'],
      ['Агератум Кира', 'Агератум Alda AL-01 мат. ; kira Текстурная'],
      ['Ванильный фарфор-Сафа', 'Ванильный фарфор SAFA'],
      ['капучино мат 853-2 алия', 'ZB 853-2  Капучино мат. ; Алер Текстурная'],
      ['гелиотроп 12 кира', 'Плёнка мат. Aida AL-12 Гелиотроп ; Kira Текстурная'],
    ] as const) expect(names(film, [...OTHER, item])).toEqual([item]);
  });

  it('shows a look-alike of another supplier too — a person decides — with the own supplier first', () => {
    expect(names('Милк софт Алер', ['Милк Софт ; FocusPrime', '337/3  Милк софт ; Алер Текстурная'])[0]).toBe('337/3  Милк софт ; Алер Текстурная');
    expect(names('Крем брюле DQ', ['Крем Брюле ; FocusPrime', ...OTHER])).toEqual(['Крем Брюле ; FocusPrime']);
  });

  it('nothing alike — an empty list; the list is short', () => {
    expect(names('Лунная пыль DQ', OTHER)).toEqual([]);
    expect(names('Софт белый', Array.from({ length: 30 }, (_, i) => `Белый софт ${i + 10}`))).toHaveLength(8);
  });
});
