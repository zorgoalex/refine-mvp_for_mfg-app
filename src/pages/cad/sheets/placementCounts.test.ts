import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';

const studio = readFileSync(join(__dirname, 'studio.js'), 'utf8');
const section = (start: string, end: string) => studio.slice(studio.indexOf(start), studio.indexOf(end, studio.indexOf(start)));
const script = [
  section('const all = () => a.map', 'function fresh('),
  section('const activeBook =', 'function transferredPart('),
  section('function sheetIndex()', 'function jumpToAssigned('),
  section('const memberIds =', 'const memberGroup ='),
  section('function groupRepeatWarning(', 'function groupHeader('),
  section('function jobRows(', 'function listOrders('),
].join('\n');

function sheet(label: string, ...items: number[]) {
  return { kind: 'sheet', label, items: items.map(i => ({ i })), hidden: false };
}

function fixture(workbench = true) {
  const a = Array.from({ length: 8 }, (_, i) => ({ number: i < 5 ? '1.' + (i + 1) : '2.' + (i - 4) }));
  const book = { title: 'Рабочий 1', parts: a, pages: [] as ReturnType<typeof sheet>[] };
  const shared = {
    parts: [{ source: '1:1:0' }, { source: '0:1:4' }, { source: '0:1:3' }],
    pages: [] as ReturnType<typeof sheet>[],
  };
  const docs = [book, { title: 'Рабочий 1', parts: [{number: '1'}], pages: [] }, shared].map(b => ({ v: 1, vs: [null, b] }));
  const sets = [{ num: 'A', name: '2 поз.' }, { num: 'Б' }, { num: 'С1' }];
  const context = {
    workbench, a, book, db: { o: 0, docs }, sets, s: sets[0], orderCount: 2,
    managerFilter: 'repeat', managerQuery: '', millFilters: {}, millMatch: () => true, pg: sheet('Текущий'),
    listMode: true, esc: (v: string) => v, id: (p: {number: string}) => p.number,
    size: () => '', name: () => '', pop: (_x: number, _y: number, html: string) => html,
  };
  const api = runInNewContext(script + `
    ({ summary: () => placementCounts(placementIndex()), leftAt, free, jobRows, placementStatus,
       warning: (...ids) => groupRepeatWarning({ id: 2, parts: ids.map(i => ({ i })) }, placementIndex()),
       assignmentLabel, sheetsForBook, show: (i) => { let html; pop = (x,y,v) => {html = v};
       showPlacements({getBoundingClientRect: () => ({})}, i); return html; } })
  `, context);
  return { api, book, shared, context };
}

it('counts distinct pieces across orders, independent of the selected tab or visibility', () => {
  const { api, book, shared } = fixture();
  expect(api.free()).toHaveLength(8);
  book.pages.push(sheet('А1', 0, 1, 2));
  expect(api.leftAt(0)).toHaveLength(5);
  shared.pages.push(sheet('Б1', 0, 2, 1));
  expect(api.leftAt(0)).toEqual([5, 6, 7]);
  expect(api.assignmentLabel(3)).toContain('Б1');
  book.pages.push(sheet('А2', 5, 6, 7));
  shared.pages[0].hidden = true;
  expect(api.leftAt(0)).toEqual([]);
  expect(api.leftAt(1)).toEqual([]);
  expect(api.sheetsForBook()).toBe(3);
  expect(api.summary()).toEqual({ used: 8, placements: 8, extra: 0, available: 0 });
  expect(api.jobRows()).toEqual([]);
});

it('warns before transferring a partly used group, including a member on a hidden shared sheet', () => {
  const { api, shared, context } = fixture();
  expect(api.warning(0, 3)).toBe('');
  shared.pages.push({ ...sheet('Общий', 2), hidden: true });
  expect(api.warning(0, 3)).toContain('Группа 2 переносится целиком');
  expect(api.warning(0, 3)).toContain('№ 1.4');
  expect(api.summary()).toEqual({ used: 1, placements: 1, extra: 0, available: 7 });
  context.workbench = false;
  expect(api.warning(0, 3)).toBe('');
  context.workbench = true;
  context.pg = sheet('Текущий', 3);
  expect(api.warning(0, 3)).toBe('');
});

it('keeps an omitted piece visible even if a repeat balances the total', () => {
  const { api, book, shared } = fixture();
  book.pages.push(sheet('А1', 0, 1, 2), sheet('А2', 5, 6, 3));
  shared.pages.push({ ...sheet('Б1', 0, 1, 2), hidden: true });
  expect(api.summary()).toEqual({ used: 7, placements: 8, extra: 1, available: 1 });
  expect(api.free()).toEqual([7]);
  expect(api.jobRows()).toEqual([3]);
  const html = api.show(3);
  expect(html).toContain('№ A · 1.4');
  expect(html).toContain('openSheet(0,1,3)');
  expect(html).toContain('openSheet(2,0,2)');
  expect(html).toContain('Б1 · скрыт');
  expect(api.placementStatus()).toContain('Повторы +1');
  book.pages[1].items.push({ i: 7 });
  expect(api.summary()).toEqual({ used: 8, placements: 9, extra: 1, available: 0 });
  book.pages[1].items.splice(2, 1);
  expect(api.summary()).toEqual({ used: 8, placements: 8, extra: 0, available: 0 });
});

it('excludes comparisons and helper pages, counts each additional placement and respects variant keys', () => {
  const { api, book, shared, context } = fixture();
  book.pages.push({ ...sheet('Сравнение', 0, 3), kind: 'alt' }, { ...sheet('Фасады', 3), kind: 'work' });
  shared.pages.push(sheet('Лист', 2));
  expect(api.summary().used).toBe(1);
  expect(api.sheetsForBook()).toBe(1);
  book.pages.push(sheet('А1', 3), sheet('А2', 3));
  expect(api.summary()).toEqual({ used: 1, placements: 3, extra: 2, available: 7 });
  context.managerFilter = 'free';
  expect(api.jobRows()).toHaveLength(7);
  expect(api.placementStatus()).toContain('Повторы +2');
  shared.parts[2].source = '0:2:3';
  expect(api.summary().extra).toBe(1);
});

it('reveals a repeat of another order without charging the current order', () => {
  const { api, shared } = fixture();
  shared.pages.push(sheet('Б1', 0), sheet('Б2', 0));
  expect(api.summary()).toEqual({ used: 0, placements: 0, extra: 0, available: 8 });
  expect(api.placementStatus()).toContain('Повторы +1 в проекте');
  expect(api.show()).toContain('№ Б · 1 · ×2');
});

it('preserves the local page remainder outside desktop NewLine', () => {
  const { api, book, shared } = fixture(false);
  book.pages.push(sheet('А1', 0, 1, 2), sheet('А2', 5, 6, 7));
  shared.pages.push(sheet('Б1', 1, 2));
  expect(api.leftAt(0)).toHaveLength(5);
  expect(api.leftAt(1)).toHaveLength(2);
  expect(api.free()).toHaveLength(0);
});
