import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import type { SheetMotion } from '@shared/cad-motion';
import type { SheetSource, SheetState } from '@shared/cad-sheets';
import { labelMotion, motionLabels } from './motionLabels';

const studio = readFileSync(join(__dirname, 'studio.js'), 'utf8');

it('omits padding only for part numbers in desktop NewLine', () => {
  const source = studio.slice(studio.indexOf('function posLabel('), studio.indexOf('function drawing(p)'));
  const labels = (workbench: boolean) => runInNewContext(
    source + ';[id({pos:2,n:3,i:3}),id({pos:7,n:1,i:1}),id({origin:"0012",pos:12,n:10,i:10})]',
    { workbench, esc: String, nn: (n: number) => String(n).padStart(2, '0') }
  );
  expect(labels(true)).toEqual(['2.3', '7', '0012/12.10']);
  expect(labels(false)).toEqual(['02.3', '07', '0012/12.10']);
});

const options = {
  kerf_mm: 0,
  spacing_mm: 8,
  trim_mm: { left: 0, right: 0, top: 0, bottom: 0 },
  layout_mode: 'nested',
  objective: 'min_sheets',
};
const cfg = {
  w: 600,
  h: 800,
  options,
  profile: 0,
  g: 8,
  b: 0,
  top: 0,
  bottom: 0,
  right: 0,
  turn: true,
  swapped: false,
};
const part = { k: 7, m: 0, surface: { f: 0, t: 16, texture: 0, color: '#ffffff' } };
const items = [
  { i: 1, x: 8, y: 7.3, r: true },
  { i: 0, x: 250, y: 50, r: false },
];
const page = { ...cfg, items, uid: 3, label: 'Раскрой 3', kind: 'sheet', layout: [], hidden: true };
const book = { title: 'Второй', serial: 3, cfg, pages: [page], groupSerial: 0, groups: [], parts: [part, part] };
const doc = { v: 2, vs: [{ ...book, title: 'Первый' }, book] };
const source = {
  orders: [{ name: '3339', details: [{ id: 33, n: 2, pos: 2, w: 80, h: 150, t: 16 }] }],
} as SheetSource;
const draft = {
  format: 1,
  o: 0,
  docs: [doc],
  pen: 1,
  last: 0,
  presets: [options],
  checked: [],
  showAll: true,
} as SheetState;
const context = { doc: 0, variant: 2, page: 0, uid: 3, slots: items.map(({ i }) => ({ i, source: null })) };
const target = { w: 600, h: 800, items: items.map(({ x, y, r }) => ({ key: 33, x, y, r })) };

it('sends the card or inactive tab identity after the queued draft, leaving the drawing options unchanged', () => {
  const postMessage = vi.fn();
  const queued = vi.fn();
  const parts = [0, 1].map(() => ({ k: 7, thickness: 16, row: 33 }));
  const getDrawing = runInNewContext(
    studio.slice(studio.indexOf('function getDrawing('), studio.indexOf('function pageMenu(')) + ';getDrawing',
    {
      input: { workbench: true, canExport: true, motionAvailable: true },
      port: { postMessage },
      db: { o: 0, docs: [{ v: 1 }, { v: 2 }] },
      tab: -1,
      book: { parts, pages: [page] },
      listRefs: [{ b: { parts }, p: page, j: 1, n: 4 }],
      finish: () => ({ t: 16 }),
      scheduled: true,
      queueMicrotask: queued,
    }
  );
  getDrawing('card', 0, 'motion');
  getDrawing('page', 0, 'motion');
  expect(postMessage).not.toHaveBeenCalled();
  queued.mock.calls.forEach(([send]) => send());
  const message = { type: 'drawing', options: { format: 'motion', target } };
  expect(postMessage).toHaveBeenNthCalledWith(1, { ...message, context: { ...context, doc: 1, page: 4 } });
  expect(postMessage).toHaveBeenNthCalledWith(2, { ...message, context: { ...context, variant: 1 } });
  getDrawing('card', 0, 'svg');
  expect(postMessage).toHaveBeenLastCalledWith({ type: 'drawing', options: { format: 'svg', target } });
});

it('preserves order ordinals, rotation and hidden sheet identity with a shared key', () => {
  const sheet = motionLabels(source, target, { draft, context });
  expect(sheet.sheetLabel).toBe('Раскрой 3 · Второй');
  expect(sheet.parts.map((p) => p.label)).toEqual(['2.2', '2.1']);
  const m = {
    w: 600,
    h: 800,
    t: 16,
    issues: [],
    passes: [],
    parts: [
      { x: 8, y: 800 - 7.3 - 80, w: 150, h: 80 },
      { x: 250, y: 600, w: 80, h: 150 },
    ],
  } as unknown as SheetMotion;
  expect(labelMotion(m, sheet).parts[0].label).toBe('2.2');
  expect(() => labelMotion({ ...m, parts: m.parts.slice(1) }, sheet)).toThrow();
  expect(() => labelMotion({ ...m, parts: m.parts.slice().reverse() }, sheet)).toThrow();
  expect(() => labelMotion({ ...m, t: 18 }, sheet)).toThrow();
  expect(() =>
    labelMotion({ ...m, issues: [{ code: 'zones', part: 0, other: 1, index: 0, warning: true }] }, sheet)
  ).toThrow();
  for (const change of [{ variant: 1 }, { page: 1 }, { uid: 4 }, { slots: context.slots.slice().reverse() }]) {
    expect(motionLabels(source, target, { draft, context: { ...context, ...change } }).parts[0].label).toBe('—');
  }
});

it('uses the second instance even in isolation with an individual drawing assignment', () => {
  const individual = structuredClone(source);
  Object.assign(individual.orders[0].details[0], { bindings: [{ level: 'instance', ordinal: 2, recipe: {} }] });
  const state = structuredClone(draft);
  state.docs[0].vs[1].pages[0].items.pop();
  const snapshot = { draft: state, context: { ...context, slots: context.slots.slice(0, 1) } };
  const lookup = (key: number) =>
    motionLabels(
      individual,
      {
        ...target,
        items: [{ ...target.items[0], key }],
      },
      snapshot
    ).parts[0].label;
  expect(lookup(-2)).toBe('2.2');
  expect(lookup(-1)).toBe('—');
});

it('disambiguates the same instance from two working variants identically in CAD and the preview', () => {
  const sources = ['0:1:0', '0:2:0'];
  const state = { ...draft, docs: [...draft.docs, { ...draft.docs[0], sources }] };
  const slots = items.map(({ i }) => ({ i, source: sources[i] }));
  const sheet = motionLabels(source, target, { draft: state, context: { ...context, doc: 1, slots } });
  const labels = sheet.parts.map((p) => p.label);
  expect(labels).toEqual(['3339/2.1 · Второй', '3339/2.1 · Первый']);
  const parts = slots.map((s) => ({ ...s, pos: 2, n: 2, i: 1, origin: '3339' }));
  const cad = (vs = doc.vs) =>
    runInNewContext(
      studio.slice(studio.indexOf('function posLabel('), studio.indexOf('function drawing(p)')) + ';book.parts.map(id)',
      { workbench: true, book: { parts }, db: { docs: [{ vs: [null, ...vs] }] }, nn: () => '02', esc: String }
    );
  expect(cad()).toEqual(labels);
  const sameTitle = doc.vs.map((v) => ({ ...v, title: 'Полный раскрой 2' }));
  const existing = structuredClone(state);
  existing.docs[0].vs = sameTitle as SheetState['docs'][number]['vs'];
  const old = motionLabels(source, target, { draft: existing, context: { ...context, doc: 1, slots } });
  expect(old.parts.map((p) => p.label)).toEqual([
    '3339/2.1 · Вариант 2 · Полный раскрой 2',
    '3339/2.1 · Вариант 1 · Полный раскрой 2',
  ]);
  expect(cad(sameTitle)).toEqual(old.parts.map((p) => p.label));
  const title = 'Левый & правый';
  const display = runInNewContext(
    studio.slice(studio.indexOf('function posLabel('), studio.indexOf('function drawing(p)')) +
      ';[id(parts[0],parts),textId(parts[0],parts)]',
    {
      workbench: true,
      book: { parts: [] },
      parts,
      db: { docs: [{ vs: [null, doc.vs[0], { title }] }] },
      nn: () => '02',
      esc: (s: string) => s.replaceAll('&', '&amp;'),
      input: source,
      sourceOf: () => 0,
    }
  );
  expect(display).toEqual(['3339/2.1 · Левый &amp; правый', '3339/2.1 · Левый & правый']);
  state.docs[1].sources[0] = '0:3:0';
  expect(motionLabels(source, target, { draft: state, context: { ...context, doc: 1, slots } }).sheetLabel).toBe('—');
});

it('avoids reusing an existing title when generating a full layout in NewLine', () => {
  const vs = ['Оригинал', 'Рабочий 1', 'Полный раскрой 3'].map((title) => ({ title }));
  const activate = vi.fn();
  runInNewContext(
    studio.slice(studio.indexOf('function runFull('), studio.indexOf('function runBatch(')) + ';runFull()',
    {
      book: { parts: [] },
      doc: { vs },
      workbench: true,
      activate,
      capacity: () => true,
      batchConfig: vi.fn(),
      copy: vi.fn(),
      all: vi.fn(),
      jobResult: () => ({ sheetTotal: 1, items: [] }),
      room: () => true,
      closeDlg: vi.fn(),
      groupsOf: vi.fn(),
      params: vi.fn(),
      saveJob: vi.fn(),
    }
  );
  expect(activate).toHaveBeenCalledWith(3);
  expect(vs[3].title).toBe('Полный раскрой 4');
});

it('labels both variants before converting an ordinary sheet to a shared sheet without mutating either source', () => {
  const part = { pos: 2, n: 2, i: 1 };
  const labels = [part, { ...part, i: 2 }, { ...part, source: '0:2:0' }];
  const to = { b: { parts: labels.slice(0, 2) }, p: { items: [{ i: 0 }] }, keys: ['0:1:0'] };
  const plan = { items: [{ i: 2 }], labels, index: new Map([[2, '0:2:0']]) };
  const source = [
    studio.slice(studio.indexOf('function posLabel('), studio.indexOf('function drawing(p)')),
    studio.slice(studio.indexOf('function needsShared('), studio.indexOf('function append44(')),
    studio.slice(studio.indexOf('function previewParts('), studio.indexOf('function previewJob44(')),
    'const preview = previewParts(to, plan); [id(preview[0], preview), id(preview[2], preview)]',
  ].join('\n');
  expect(
    runInNewContext(source, {
      workbench: true,
      to,
      plan,
      db: { docs: [{ vs: [null, ...doc.vs] }] },
      nn: () => '02',
      esc: String,
      orderLabel: () => '3339',
    })
  ).toEqual(['3339/2.1 · Первый', '3339/2.1 · Второй']);
  expect(part).not.toHaveProperty('source');
  expect(labels[2]).not.toHaveProperty('origin');
});
