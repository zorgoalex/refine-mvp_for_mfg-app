import { it, expect, vi } from 'vitest';
import type { CadVariant } from '@shared/cad-workspace';
import type { SheetProject } from '@shared/cad-sheets';
import type { OrderDto } from '../../../api/types/orderApi.types';
import { cadApi } from '../../../api/cadApi';
import { parameterText, orderDrawings, previewDrawings } from './orderDrawings';
import { cadPathData } from '../cadPathData';

vi.mock('../../../api/cadApi', () => ({ cadApi: { preview: vi.fn(), sheetPreview: vi.fn() } }));
const recipe = { code: 'test', version: '1.0', parameters: {} };
function fixture() {
  const order = {
    header: { orderId: 1 },
    details: [
      {
        id: 2,
        detailNumber: 1,
        width: 400,
        height: 600,
        quantity: 2,
        materialName: 'МДФ',
        millingTypeId: 4,
        sheetMaterialTypeId: 5,
      },
    ],
  } as OrderDto;
  const project = {
    source: {
      orders: [
        {
          id: 1,
          details: [
            {
              id: 2,
              pos: 1,
              w: 400,
              h: 600,
              n: 2,
              millingId: 4,
              milling: 'Неоклассика',
              stock: 5,
              t: 16,
              edge: '',
              recipe: null,
            },
          ],
        },
      ],
    },
  } as SheetProject;
  const variant = {
    sources: [
      {
        id: 'one',
        orderId: 1,
        parts: [
          {
            detailId: 2,
            detailNumber: 1,
            orderId: 1,
            widthMm: 400,
            heightMm: 600,
            quantity: 2,
            millingTypeId: 4,
            millingName: 'Неоклассика',
            material: 'МДФ',
            edgeName: '',
            thicknessMm: 16,
            recipe: null,
          },
        ],
      },
    ],
    groups: ['1', '2'].map((version) => ({
      id: version,
      sourceSnapshotId: 'one',
      orderId: 1,
      detailId: 2,
      quantity: 1,
      recipe: { ...recipe, version },
      xMm: 0,
      yMm: 0,
      rotationDeg: 0,
    })),
  } as CadVariant;
  return { order, project, variant, variants: [] };
}
it('never promotes a label suggestion to an assigned version', () => {
  const f = fixture();
  expect(orderDrawings(f).rows[0].recipe).toBeNull();
  const mappings = [{ milling_type_id: 4, milling_type_name: 'Неоклассика', recipe, revision: 1 }];
  expect(orderDrawings({ order: f.order, variants: [], mappings }).rows[0]).toMatchObject({
    warning: 'Назначение для раскроя не проверено',
  });
  expect(orderDrawings({ order: f.order, variants: [], mappings }).rows[0].recipe).toBeUndefined();
  f.project.source.orders[0].details[0].recipe = recipe;
  expect(orderDrawings({ ...f, mappings }).rows[0]).toMatchObject({ recipe, warning: undefined });
});
it('keeps split groups, separates unassigned quantities and rejects invalid revisions', () => {
  const f = fixture(),
    v = f.variant;
  expect(orderDrawings(f, v).rows.map((r) => r.recipe?.version)).toEqual(['1', '2']);
  expect(orderDrawings(f, v).rows.map((r) => r.ordinal)).toEqual(['1/2', '2/2']);
  v.groups.pop();
  expect(orderDrawings(f, v).rows[1]).toMatchObject({ quantity: 1, warning: 'Вне варианта' });
  v.groups[0].quantity = 3;
  expect(orderDrawings(f, v).conflict).toBe(true);
  v.groups[0].quantity = 1;
  v.groups[0].sourceSnapshotId = 'other';
  expect(orderDrawings(f, v).conflict).toBe(true);
});
it('does not render a stale source or unverified group', () => {
  const f = fixture();
  f.variant.sources[0].parts[0].thicknessMm = 18;
  expect(orderDrawings(f, f.variant).rows[0].recipe).toBeUndefined();
  expect(orderDrawings({ order: f.order }, f.variant).rows[0].warning).toContain('сверить');
});
it('limits preview to active order and stops when cancelled', async () => {
  const f = fixture(),
    { rows } = orderDrawings(f, f.variant);
  vi.mocked(cadApi.preview).mockResolvedValue({ items: [] });
  const batch = Array(21).fill(rows[0]);
  const result = await previewDrawings(
    batch,
    f.project,
    1,
    f.variant,
    () => vi.mocked(cadApi.preview).mock.calls.length > 0
  );
  expect(result?.size).toBe(0);
  await previewDrawings(rows, f.project, 2, f.variant, () => false);
  expect(cadApi.preview).toHaveBeenCalledTimes(1);
  expect(vi.mocked(cadApi.preview).mock.calls[0][1]).toHaveLength(20);
});
it('preserves arc sweep before the Y-up SVG transform', () => {
  expect(
    cadPathData({
      segments: [{ segment_type: 'arc', clockwise: true, radius_mm: 10, start: { x: 10, y: 0 }, end: { x: 0, y: 10 } }],
      points: [],
      closed: false,
    })
  ).toBe('M10,0 A10,10 0 0 0 0,10');
});
it('displays tool names without field keys or raw tool identifiers', () => {
  const template = {
    parameter_schema: {},
    available_tools: [{ id: 'tool_pr_d40', display_name: 'Прямая Ø40' }],
  } as NonNullable<Parameters<typeof parameterText>[0]>;
  expect(parameterText(template, 'tool_id', 'tool_pr_d40')).toBe('Инструмент · Прямая Ø40');
  expect(parameterText(template, 'finish_tool_id', 'absent')).toBe('Инструмент · —');
  expect(parameterText(undefined, 'tool_id', 'tool_pr_d40')).toBe('Инструмент · —');
  expect(parameterText(undefined, 'custom_id', 'hidden')).toBe('—');
});
it('requires a successful workspace read for global drawings', () => {
  const f = fixture();
  f.project.source.orders[0].details[0].recipe = recipe;
  expect(orderDrawings({ ...f, variants: undefined }).rows[0].recipe).toBeUndefined();
  expect(orderDrawings({ ...f, variants: undefined }).rows[0].canAssign).toBe(true);
  expect(orderDrawings(f).rows[0].recipe).toEqual(recipe);
});
it('discards all earlier previews after a source conflict in a later batch', async () => {
  const f = fixture();
  f.project.source.orders[0].details[0].recipe = recipe;
  const [row] = orderDrawings(f).rows;
  const rows = Array.from({ length: 21 }, (_, id) => ({ ...row, detail: { ...row.detail, id } }));
  vi.mocked(cadApi.sheetPreview)
    .mockResolvedValueOnce({
      0: [
        {
          points: [
            { x: 0, y: 0 },
            { x: 2, y: 3 },
          ],
          closed: false,
        },
      ],
    })
    .mockRejectedValueOnce({ status: 409 });
  expect(await previewDrawings(rows, f.project, 1, undefined, () => false)).toBeNull();
  expect(vi.mocked(cadApi.sheetPreview).mock.calls.map(([r]) => r.detailIds.length)).toEqual([20, 1]);
});
