import { recipesEqual, validateComposition, type CadGroup, type CadRecipeRef, type CadVariant } from '@shared/cad-workspace';
import type { CadCatalog } from '@shared/cad-api';
import { resolveDrawings, type EffectiveDrawing } from '@shared/cad-bindings';
import type { SheetProject } from '@shared/cad-sheets';
import type { OrderDto, OrderDetailDto } from '../../../api/types/orderApi.types';
import { cadApi, type CadMapping } from '../../../api/cadApi';
import { cadPathData } from '../cadPathData';

export function parameterText(template: CadCatalog['recipes'][number] | undefined, field: string, value: unknown) {
  const schema = template?.parameter_schema[field];
  if (field.endsWith('tool_id')) {
    const name = template?.available_tools.find((tool) => tool.id === value)?.display_name;
    return (schema?.label || 'Инструмент') + ' · ' + (name || '—');
  }
  if (!schema?.label || /_ids?$/i.test(field)) return '—';
  if (typeof value === 'number') return schema.label + ' · ' + value + (schema.unit ? ' ' + schema.unit : '');
  if (typeof value === 'boolean') return schema.label + ' · ' + (value ? 'Да' : 'Нет');
  return schema.label + ' · см. редактор';
}

export interface OrderSource {
  order: OrderDto;
  project?: SheetProject;
  mappings?: CadMapping[];
  variants?: CadVariant[];
}
export interface DrawingRow {
  detail: OrderDetailDto;
  milling: string;
  quantity: number;
  recipe?: CadRecipeRef | null;
  group?: CadGroup;
  warning?: string;
  ordinal?: string;
  start?: number;
  drawing?: EffectiveDrawing;
  canAssign?: boolean;
}

export function orderDrawings({ order, project, mappings, variants }: OrderSource, variant?: CadVariant) {
  const id = order.header.orderId;
  const source = variant?.sources.find((s) => s.orderId === id);
  const parts = new Map(source?.parts.map((p) => [p.detailId, p]));
  const live = new Map(project?.source.orders.find((o) => o.id === id)?.details.map((d) => [d.id, d]));
  const drawings = new Map<number, EffectiveDrawing[]>();
  if (!variant && project)
    for (const item of resolveDrawings(project.source).drawings) {
      const list = drawings.get(item.row.id) ?? [];
      list.push(item);
      drawings.set(item.row.id, list);
    }
  const byType = new Map(mappings?.map((m) => [m.milling_type_id, m]));
  const groups = new Map<number, CadGroup[]>();
  for (const g of variant?.groups ?? []) {
    if (g.orderId !== id) continue;
    const list = groups.get(g.detailId) ?? [];
    list.push(g);
    groups.set(g.detailId, list);
  }
  const conflict =
    !!variant &&
    (!source ||
      !!validateComposition(variant.groups, variant.sources).length ||
      Array.from(groups.keys()).some((k) => !order.details.some((d) => d.id === k)));
  const rows = order.details.flatMap((detail): DrawingRow[] => {
    const d = live.get(detail.id),
      mapping = byType.get(detail.millingTypeId);
    const basic = { detail, quantity: detail.quantity, milling: mapping?.milling_type_name ?? d?.milling ?? '—' };
    const matches =
      d &&
      d.pos === detail.detailNumber &&
      d.w === detail.width &&
      d.h === detail.height &&
      d.n === detail.quantity &&
      d.millingId === detail.millingTypeId &&
      d.stock === detail.sheetMaterialTypeId &&
      (!mapping || recipesEqual(mapping.recipe, d.recipe));
    if (!variant) {
      if (matches && (variants || d.bindings?.length))
        return drawings.get(d.id)!.map((drawing) => ({
          ...basic,
          drawing,
          warning: undefined,
          recipe: drawing.row.recipe,
          quantity: drawing.quantity,
          ordinal: drawing.ordinal ? drawing.ordinal + '/' + d.n : undefined,
        }));
      if (!variants) return [{ ...basic, canAssign: !!matches }];
      if (!project) return [{ ...basic, warning: 'Назначение для раскроя не проверено' }];
      const recipe = matches ? d.recipe : undefined;
      return [
        {
          ...basic,
          recipe,
          warning: d && !matches ? 'Данные изменились' : recipe && !matches ? 'Геометрия не проверена' : undefined,
        },
      ];
    }
    if (conflict) return [{ ...basic, warning: 'Конфликт состава' }];
    const p = parts.get(detail.id),
      selected = groups.get(detail.id) ?? [];
    if (!selected.length) return [{ ...basic, warning: 'Вне варианта' }];
    const verified =
      matches &&
      p &&
      p.orderId === id &&
      selected.every((g) => g.sourceSnapshotId === source?.id) &&
      p.detailNumber === d.pos &&
      p.widthMm === d.w &&
      p.heightMm === d.h &&
      p.quantity === d.n &&
      p.thicknessMm === d.t &&
      p.material === (detail.materialName ?? null) &&
      p.millingTypeId === d.millingId &&
      p.edgeName === d.edge &&
      p.millingName === d.milling &&
      recipesEqual(p.recipe, d.recipe);
    if (!verified) return [{ ...basic, warning: d ? 'Исходные данные изменились' : 'Не удалось сверить состав' }];
    const result: DrawingRow[] = selected.map((group, index) => ({
      ordinal: selected.length > 1 ? index + 1 + '/' + selected.length : undefined,
      ...basic,
      group,
      start: 1 + selected.slice(0, index).reduce((n, g) => n + g.quantity, 0),
      recipe: group.recipe,
      quantity: group.quantity,
    }));
    const left = detail.quantity - selected.reduce((n, g) => n + g.quantity, 0);
    if (left > 0) result.push({ ...basic, quantity: left, warning: 'Вне варианта' });
    return result;
  });
  return { rows, conflict };
}

// Both endpoints return coordinates in mm, Y up. Never render remote SVG markup.
export async function previewDrawings(
  rows: DrawingRow[],
  project: SheetProject | undefined,
  orderId: number,
  variant: CadVariant | undefined,
  cancelled: () => boolean
) {
  const paths = new Map<DrawingRow, string[]>();
  const candidates = rows.filter((r) => r.recipe && !r.warning);
  for (let i = 0; i < candidates.length && !cancelled(); i += 20) {
    const batch = candidates.slice(i, i + 20);
    try {
      if (variant) {
        const groups = batch.flatMap((r) => (r.group && r.group.orderId === orderId && r.group.recipe ? [r.group] : []));
        if (!groups.length) continue;
        const { items } = await cadApi.preview(variant, groups);
        for (const row of batch) {
          const entry = items.find((it) => it.part_id === row.group?.id);
          if (entry?.status !== 'succeeded' || entry.result?.errors?.length) continue;
          const geometry = entry.result?.geometry?.milling;
          if (geometry?.length || (geometry && row.recipe?.code === 'contour_only'))
            paths.set(row, geometry.map(cadPathData));
        }
      } else if (project) {
        const geometry = await cadApi.sheetPreview({
          orderIds: [orderId],
          sourceHash: project.sourceHash,
          detailIds: batch.map((r) => r.drawing?.key ?? r.detail.id),
        });
        for (const row of batch) {
          const shape = geometry[row.drawing?.key ?? row.detail.id];
          if (shape?.length || (shape && row.recipe?.code === 'contour_only'))
            paths.set(
              row,
              shape.map((path) => cadPathData({ ...path, segments: [] }))
            );
        }
      }
    } catch (e) {
      const status = (e as { status?: number })?.status;
      if (status === 409) return null;
      if (status === 401 || status === 403 || status === 404) return new Map<DrawingRow, string[]>();
      if (status !== 422) break;
    }
  }
  return paths;
}
