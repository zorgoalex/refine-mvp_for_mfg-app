import type { SheetLayer, SheetOrder, SheetSource } from './cad-sheets';

export const levelLabel = {
  base: 'База',
  material: 'Материал и кромка',
  size: 'Материал, кромка и размер',
  archive: 'Архив · проверить',
  position: 'Позиция',
  instance: 'Экземпляр',
};
export type SheetDetail = SheetOrder['details'][number];
export type EffectiveDrawing = { row: SheetDetail; key: number; layer?: SheetLayer; ordinal: number; quantity: number };

// The positive key remains the original detail for legacy snapshots. Negative
// keys are local to a single, ordered source and never persisted as part IDs.
export function resolveDrawings(source: Pick<SheetSource, 'orders'>) {
  const drawings: EffectiveDrawing[] = [];
  const keys: Record<number, number[]> = {};
  let offset = 0;
  for (const order of source.orders)
    for (const d of order.details) {
      const layers = d.bindings?.filter((b) => b.recipe) ?? [];
      const overrides = new Map(layers.filter((b) => b.level === 'instance').map((b) => [b.ordinal, b]));
      const common = ['position', 'archive', 'size', 'material', 'base']
        .map((l) => layers.find((b) => b.level === l))
        .find(Boolean);
      const count = overrides.size ? d.n : 1;
      keys[d.id] = [];
      for (let i = 0; i < count; i++) {
        const layer = overrides.get(i + 1) ?? common;
        const key = overrides.size ? -(offset + i + 1) : d.id;
        keys[d.id].push(key);
        drawings.push({
          row: layer ? { ...d, recipe: layer.recipe } : d,
          key,
          layer,
          ordinal: overrides.size ? i + 1 : 0,
          quantity: overrides.size ? 1 : d.n,
        });
      }
      offset += d.n;
    }
  return { drawings, keys };
}
export function withoutBindings(source: SheetSource): SheetSource {
  return { ...source, orders: source.orders.map((o) => ({ ...o, details: o.details.map(({ bindings, ...row }) => row) })) };
}
export function hasBindings(source: SheetSource) {
  return source.orders.some((o) => o.details.some((d) => d.bindings?.length));
}
