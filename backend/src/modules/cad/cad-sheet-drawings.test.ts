import { expect, it, vi } from 'vitest';
import { sheetDrawing } from '../../shared/cad-sheet-drawings';
import { CadSheetService, sheetPolyline } from './cad-sheet.service';
import type { CurrentUser } from '../../permissions/current-user';
import type { DatabaseService } from '../../database/database.service';
import type { CadClient } from './cad-client';

it('matches only known drawings and never infers extra operations', () => {
  const resolve = (milling: string) => sheetDrawing({ milling, recipe: null });
  for (const name of ['модерн', ' Модерн ', 'MODERN', 'без фрезеровки']) expect(resolve(name).kind).toBe('plain');
  for (const name of ['модерн с ручкой', 'по фото/схеме', 'Выборка 50', '', 'constructor'])
    expect(resolve(name).kind).toBe('unknown');
  expect(resolve('Выборка').recipe?.code).toBe('pocket_border');
  expect(resolve('  КВАДРО   Люкс ').recipe?.code).toBe('quadro_lux');
});

it('uses assigned recipes first, renders only illustrative known types, and leaves frozen sources untouched', async () => {
  const recipe = { code: 'neoclassic', version: '1.1.0', parameters: {} };
  const details = ['модерн', 'неоклассика', 'Мелкая лапша', 'по фото/схеме', 'выборка'].map((milling, i) => ({
    id: i + 1,
    w: 600,
    h: 800,
    t: 16,
    material: 'МДФ',
    milling,
    recipe: i === 1 ? recipe : null,
  }));
  for (const id of [7, 8]) {
    details.push({ ...details[0], id, recipe: { code: 'contour_only', version: '1.0.0', parameters: {} } });
  }
  const before = structuredClone(details);
  const source = { orders: [{ details }] };
  const query = vi
    .fn()
    .mockResolvedValueOnce({ rows: [{ ready: true }] })
    .mockResolvedValueOnce({ rows: [{ source }] });
  const path = {
    points: [
      { x: 1, y: 2 },
      { x: 2, y: 3 },
    ],
    closed: false,
  };
  const preview = vi.fn().mockResolvedValue({
    items: ['2', '3', '5', '6', '7', '8'].map((part_id) => ({
      part_id,
      status: ['5', '8'].includes(part_id) ? 'failed' : 'succeeded',
      result: { geometry: { milling: Number(part_id) >= 7 ? [] : [path] } },
    })),
  });
  const service = new CadSheetService({ query } as unknown as DatabaseService, { preview } as unknown as CadClient, true);
  const user = {
    id: '1',
    role: 'superadmin',
    permissions: ['cad.view', 'cad.edit', 'orders.view', 'cut.view'],
  } as CurrentUser;
  expect(await service.preview(user, { planId: 'test', detailIds: [1, 2, 3, 4, 5, 7, 8] })).toEqual({
    2: [path],
    3: [path],
    7: [],
  });
  expect(preview.mock.calls[0][0].parts).toMatchObject([
    { part_id: '2', recipe },
    { part_id: '3', recipe: { code: 'rib_lap_w8_r8', version: '1.1.0' } },
    { part_id: '5', recipe: { code: 'pocket_border', version: '1.1.0' } },
    { part_id: '7', recipe: { code: 'contour_only' } },
    { part_id: '8', recipe: { code: 'contour_only' } },
  ]);
  expect(details).toEqual(before);
});

it.each([
  [236.5, 450.5, 196.5], // Неоклассика арка, 473 × 947
  [567, 40, 20], // Неоклассика Люкс, R20
])('preserves circular geometry at %s, %s with radius %s', (x, y, radius_mm) => {
  const center = { x, y };
  const start = { x: x + radius_mm, y };
  const end = { x, y: y + radius_mm };
  const arc = { segment_type: 'arc', start, end, center, radius_mm, clockwise: false };
  const path = { points: [start, end], segments: [arc] };
  const line = sheetPolyline(path, 100)!;
  expect(line.length).toBeGreaterThan(10);
  expect(line[0]).toEqual(start);
  expect(line.at(-1)).toEqual(end);
  for (const p of line) {
    expect(Math.hypot(p.x - x, p.y - y)).toBeCloseTo(radius_mm, 6);
    expect(p.x >= x && p.y >= y).toBe(true);
  }
  expect(sheetPolyline(path, 3)).toBeNull();
  const reverse = sheetPolyline({ ...path, segments: [{ ...arc, start: end, end: start, clockwise: true }] }, 100)!;
  expect(reverse.length).toBe(line.length);
  expect(reverse[1].x).toBeCloseTo(line.at(-2)!.x, 6);
});
