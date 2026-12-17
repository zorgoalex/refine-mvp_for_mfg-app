import type { SheetOrder } from './cad-sheets';

// Display only. The most frequent version per exact ERP label in checked SVG/CNC
// pairs (Dec 2026). Never write these suggestions to a recipe mapping or job.
const examples = new Map<string, [string, string, string]>([
  ['неоклассика', ['neoclassic', '1.2.0', 'Неоклассика · 20 / 7']],
  ['неоклассика люкс', ['neoclassic_lux', '1.0.0', 'Неоклассика Люкс · R20']],
  ['неоклассика арка', ['neoclassic_arch_300', '1.0.0', 'Неоклассика арка · верх 300']],
  ['выборка', ['pocket_border', '1.1.0', 'Выборка · 60 / 7']],
  ['выборка арка', ['pocket_arch', '1.0.0', 'Выборка арка · 60']],
  ['выборка-2ступени', ['pocket_steps_2', '1.1.0', 'Выборка · 60 / 67']],
  ['выборка ступень', ['pocket_step', '1.0.0', 'Выборка ступень · 30 / 60']],
  ['выборка-3ступени', ['pocket_steps_3', '1.1.0', 'Выборка · 60 / 67 / 74']],
  ['мелкая лапша', ['rib_lap_w8_r8', '1.1.0', 'Мелкая лапша · 16']],
  ['средняя лапша', ['rib_lap_w8_r14', '1.1.0', 'Средняя лапша · 22']],
  ['крупная лапша', ['rib_lap_w8_r26', '1.1.0', 'Крупная лапша · 34']],
  ['квадратная лапша', ['rib_sq_w6_r10', '1.1.0', 'Квадратная лапша · 16']],
  ['лапша-птичка', ['rib_bird_p14p5', '1.1.0', 'Лапша-птичка · 14,5']],
  ['риф 15-3', ['rib_sph_w15_r3', '1.0.0', 'Риф 15-3']],
  ['квадро-с', ['quadro_step', '1.1.0', 'Квадро-с']],
  ['квадро', ['quadro_plain', '1.0.0', 'Квадро']],
  ['квадро люкс', ['quadro_lux', '1.1.0', 'Квадро Люкс']],
  ['диеза', ['dieza', '1.0.0', 'Диеза · 24']],
  ['симметрия', ['symmetry_12', '1.0.0', 'Симметрия · 12 / 28 / 44']],
  ['лабиринт', ['labyrinth_lap_w9', '1.1.0', 'Лабиринт · ось 95']],
  ['витрина', ['through_cut', '1.0.0', 'Витрина · сквозной вырез']],
]);

type Position = Pick<SheetOrder['details'][number], 'recipe' | 'milling'>;
export function sheetDrawing({ recipe, milling }: Position) {
  if (recipe) return { kind: 'assigned', recipe, label: 'По назначению технолога' } as const;
  const key = milling.trim().toLowerCase().replace(/\s+/gu, ' ');
  if (['модерн', 'modern', 'без фрезеровки'].includes(key))
    return { kind: 'plain', recipe: null, label: 'Только внешний контур' } as const;
  const example = examples.get(key);
  if (!example) return { kind: 'unknown', recipe: null, label: 'Нет привязки' } as const;
  const [code, version, label] = example;
  return { kind: 'example', recipe: { code, version, parameters: {} }, label: 'Типовой эскиз · ' + label } as const;
}
