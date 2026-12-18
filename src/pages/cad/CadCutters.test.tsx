import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { cadCatalogSchema } from '@shared/cad-api';
import { CadCutters, cutterName } from './CadCutters';

const recipe = (defaults: object) =>
  cadCatalogSchema.parse({
    recipes: [
      {
        code: 'test',
        status: 'review',
        version: '2.0.0',
        display_name: 'Тест',
        snapshot_hash: 'test',
        defaults,
        parameter_schema: {},
        available_tools: [
          { id: 'pair_a', display_name: 'T2 · CAM Ø10 · Сферическая Ø9,5' },
          { id: 'pair_b', display_name: 'T3 · CAM Ø41,5' },
          { id: 'pair_no_title', display_name: 'pair_no_title' },
        ],
      },
    ],
  }).recipes[0];

describe('Фрезы CAD', () => {
  it('показывает только назначенный инструмент', () => {
    const html = renderToStaticMarkup(<CadCutters recipe={recipe({ tool_id: 'pair_a' })} expanded />);
    expect(html).toContain('Сферическая Ø9,5');
    expect(html).not.toContain('T3');
    expect(html).not.toContain('pair_');
    expect(cutterName(recipe({}), 'pair_no_title')).toBe('—');
    expect(cutterName(undefined, 'pair_a')).toBe('—');
  });

  it('объединяет повторные проходы и скрывает внутренние ключи', () => {
    const steps = ['pair_a', 'pair_b', 'pair_b'].map((tool_id) => ({ tool_id }));
    const html = renderToStaticMarkup(<CadCutters recipe={recipe({ steps })} />);
    expect(html.match(/T3/g)).toHaveLength(1);
    expect(html).toContain('Ø9,5');
    expect(html).not.toContain('pair_');
    expect(renderToStaticMarkup(<CadCutters recipe={recipe({ tool_id: 'old' })} />)).toBe('');
  });
});
