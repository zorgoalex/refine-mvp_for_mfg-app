import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';

const source = readFileSync(join(__dirname, 'clearance.js'), 'utf8');
const studio = readFileSync(join(__dirname, 'studio.js'), 'utf8');
const check = runInNewContext(source + ';cutterClearance');
const sheet = { w: 400, h: 300 };
const part = { k: 7, w: 100, h: 80, thickness: 16, row: 1 };
const parts = [part, { ...part, row: 2 }];
const placed = { i: 0, x: 10, y: 10, w: 100, h: 80, r: false };
const neighbor = { ...placed, i: 1, x: 116 };
const drawings = { 1: { kind: 'assigned' }, 2: { kind: 'plain' } };
const cut = { radius: 5, depth: 2, quality: 'exact' };
const line = {
  points: [
    { x: 100, y: 10 },
    { x: 100, y: 70 },
  ],
  cut,
};
const geometry = { 1: [line] };

it('checks the effective section, even against plain stock and with the neighbour first', () => {
  const close = { ...neighbor, x: 114 };
  const actual = check(sheet, [close, placed], parts, drawings, geometry);
  expect([...actual.events.values()]).toMatchObject([{ kind: 'stock', i: 0, j: 1, dir: 'вправо', move: 1, x: 114 }]);
  expect(check(sheet, [placed, neighbor], parts, drawings, geometry).events.size).toBe(0);
  expect(placed.x).toBe(10);
});

it('distinguishes overlapping passes in waste from cutting stock, including corrected axes', () => {
  const axis = [
    { x: 0, y: 20 },
    { x: 0, y: 60 },
  ];
  const both = { ...drawings, 2: drawings[1] };
  const result = check(sheet, [placed, neighbor], parts, both, {
    ...geometry,
    2: [{ ...line, cut: { ...cut, axis } }],
  });
  expect([...result.events.values()]).toMatchObject([{ kind: 'zones', amount: 4, move: 4, x: 113 }]);
});

it('flips Y once, rotates around the top left and checks the physical sheet edge', () => {
  const item = { ...placed, x: 0, y: 0, w: 80, h: 100, r: true };
  const result = check(sheet, [item], parts, drawings, {
    1: [
      {
        ...line,
        points: [
          { x: 0, y: 30 },
          { x: 10, y: 30 },
        ],
      },
    ],
  });
  expect([...result.events.values()]).toMatchObject([{ kind: 'edge', side: 'сверху', x: 30, y: 0, amount: 5 }]);
  const unrotated = check(sheet, [{ ...placed, y: 0 }], parts, drawings, {
    1: [
      {
        ...line,
        points: [
          { x: 12, y: 79 },
          { x: 90, y: 70 },
        ],
      },
    ],
  });
  expect([...unrotated.events.values()]).toMatchObject([{ x: 22, y: 0, amount: 4 }]);
});

it('checks closing diagonals, not only endpoints and rectangular bounds', () => {
  const diagonal = {
    points: [
      { x: 80, y: 10 },
      { x: 80, y: 70 },
      { x: 160, y: 70 },
    ],
    cut,
  };
  const small = { ...neighbor, y: 45, w: 5, h: 5, x: 130 };
  const run = (closed: boolean) => check(sheet, [placed, small], parts, drawings, { 1: [{ ...diagonal, closed }] });
  expect(run(false).events.size).toBe(0);
  expect(run(true).events.size).toBe(1);
});

it('distinguishes chord allowance, compensated areas, unchecked drawings and exhausted work', () => {
  const near = { ...neighbor, x: 115.05 };
  expect(check(sheet, [placed, near], parts, drawings, geometry).events.size).toBe(0);
  expect(
    check(sheet, [placed, near], parts, drawings, { 1: [{ ...line, cut: { ...cut, tolerance: 0.1 } }] }).events.size
  ).toBe(1);
  const area = check(sheet, [placed, near], parts, drawings, { 1: [{ ...line, cut: { radius: 0, quality: 'area' } }] });
  expect(area.areas.has(0)).toBe(true);
  expect(area.events.size).toBe(0);
  expect(check(sheet, [placed], parts, drawings, { 1: [{}] }).missing.has(0)).toBe(true);
  expect(check(sheet, [placed], parts, drawings, { 1: [] }).missing.size).toBe(0);
  expect(check(sheet, [placed], parts, { 1: { kind: 'example' } }, geometry).missing.size).toBe(1);
  expect(check(sheet, [placed], parts, drawings, geometry, 0).limited).toBe(true);
});

it('invalidates cached diagnostics after placement, thickness edits and undo', () => {
  const helpers = studio.slice(studio.indexOf('const clearanceCache'), studio.indexOf('function clearanceTip'));
  const scan = runInNewContext(source + '\n' + helpers + '\nsheetClearance', {
    input: { drawings },
    geometryByRow: geometry,
    id: () => 1,
    nn: String,
    finish: (p: { surface: { t: number } }) => p.surface,
  });
  const page = { ...sheet, items: [{ ...placed }, { ...neighbor }] };
  const local = [
    { ...part, surface: { t: 16 } },
    { ...parts[1], surface: { t: 16 } },
  ];
  const first = scan(page, local);
  expect(scan(page, local)).toBe(first);
  page.items[1].x -= 3;
  expect(scan(page, local).events.length).toBe(1);
  Object.assign(page.items[1], { gid: 1 });
  const grouped = scan(page, local).events[0];
  expect(grouped.grouped).toBe(true);
  expect(grouped.move).toBeUndefined();
  Object.assign(page.items[1], { gid: undefined });
  expect(scan(page, local).events[0].move).toBe(2);
  const partial = check(sheet, page.items, parts, drawings, { 1: [line, {}] });
  expect([...partial.events.values()][0].move).toBeUndefined();
  local[0].surface!.t = 22;
  expect(scan(page, local).missing.size).toBe(1);
  local[0].surface!.t = 16;
  expect(scan(page, local).events.length).toBe(1);
});

it('suggests separating both sections towards available space, or no move on a full sheet', () => {
  const axis = [
    { x: 0, y: 20 },
    { x: 0, y: 60 },
  ];
  const both = { ...drawings, 2: drawings[1] };
  const paths = { ...geometry, 2: [{ ...line, cut: { ...cut, axis } }] };
  const close = { ...neighbor, x: 114 };
  const scan = (w: number) => [...check({ w, h: 100 }, [placed, close], parts, both, paths).events.values()];
  expect(scan(400)).toHaveLength(3);
  for (const event of scan(400)) expect(event).toMatchObject({ move: 6, target: 1, dir: 'вправо' });
  for (const event of scan(215)) expect(event).toMatchObject({ move: 6, target: 0, dir: 'влево' });
  const full = check({ w: 215, h: 100, b: 10 }, [placed, close], parts, both, paths);
  for (const event of full.events.values()) expect(event.move).toBeUndefined();
});
