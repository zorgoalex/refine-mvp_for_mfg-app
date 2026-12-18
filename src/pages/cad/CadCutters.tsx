import React from 'react';
import type { CadCatalog } from '@shared/cad-api';

type Recipe = CadCatalog['recipes'][number];

export function cutterName(recipe: Recipe | null | undefined, code: unknown) {
  const name = recipe?.available_tools.find((tool) => tool.id === code)?.display_name;
  return name && name !== code ? name : '—';
}

/** Only show tools used by the selected definition, never its alternative pool. */
export function CadCutters({ recipe, expanded }: { recipe?: Recipe | null; expanded?: boolean }) {
  if (!recipe) return null;
  const steps = recipe.defaults.steps;
  const used = [recipe.defaults, ...(Array.isArray(steps) ? steps : [])]
    .map((step) => (step && typeof step === 'object' && !Array.isArray(step) ? step.tool_id : null))
    .filter((key): key is string => typeof key === 'string' && key.startsWith('pair_'));
  const keys = [...new Set(used)];
  if (!keys.length) return null;
  return (
    <details open={expanded}>
      <summary>Фрезы CAM и станка ({keys.length})</summary>
      {keys.map((key) => (
        <div key={key}>{cutterName(recipe, key)}</div>
      ))}
    </details>
  );
}
