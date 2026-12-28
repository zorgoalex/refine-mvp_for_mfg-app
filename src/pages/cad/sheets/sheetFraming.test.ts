import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const studio = readFileSync(join(__dirname, 'studio.js'), 'utf8');
const range = (start: string, end: string) => studio.slice(studio.indexOf(start), studio.indexOf(end));
const viewSource = range('function intersects(', 'function sheetCount(') +
  range('function outsideLabels(', 'function draw(override)');
const { outsideLabels, sheetViewport, anchorSheet } = runInNewContext(viewSource + ';({outsideLabels, sheetViewport, anchorSheet})', {
  clamp: (v: number, min: number, max: number) => Math.min(max, Math.max(min, v)),
  svgTxt: (_x: number, _y: number, text: string) => '[' + text + ']',
});
const page = { w: 2800, h: 2070 };
describe('NewLine sheet framing', () => {
  it.each([600, 1000])('keeps a usable scale for %i pieces beside a 545px sheet viewport', n => {
    const parts = Array.from({ length: n }, () => ({ w: 600, h: 800 }));
    const rows = runInNewContext(range('function rows(', 'let center =') + ';rows', {
      workbench: true, a: parts, clamp: (x: number, lo: number, hi: number) => Math.min(hi, Math.max(x, lo)),
    });
    const width = sheetViewport(545, 476, page, true).restWidth - 30;
    const { slots, f } = rows(parts.map((_, i) => i), width, 377);
    expect(f).toBeGreaterThan(0);
    expect(slots).toHaveLength(n);
    expect(slots.every((o: { x: number; y: number; h: number; w: number }, i: number) =>
      Number.isFinite(o.x / f) && Number.isFinite(o.y / f) && o.w > 0 && o.h > 0 &&
      o.x + o.w <= width + 0.001 && o.y + o.h <= 377.001 && slots[i].i === i)).toBe(true);
  });

  it('rejects invalid board coordinates before modifying a sheet or creating undo history', () => {
    const pg = { items: [{ i: 0 }], layout: {} };
    const record = vi.fn(), toast = vi.fn();
    const move = runInNewContext(range('function moveFree(', 'function dropPart(') + ';moveFree', {
      pg, workbench: true, record, draw: vi.fn(), toast, canStartWorking: () => true,
    });
    for (const x of [NaN, Infinity, -Infinity, 10000001, -10000001]) {
      move([{ i: 0, x: 10, y: 10 }, { i: 1, x, y: 0 }], 0);
      move([{ i: 0, x: 0, y: x }], 0);
    }
    expect(record).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledTimes(10);
    expect(pg).toEqual({ items: [{ i: 0 }], layout: {} });
  });

  it('keeps the right edge of a zoomed solo part in view when the panel grows and shrinks', () => {
    const part = { w: 2000, h: 500 };
    const state = { workbench: true, view: 8, pan: [-2540, 100], a: [part],
      clamp: (x: number, lo: number, hi: number) => Math.min(hi, Math.max(x, lo)) };
    const { rows, trackViewport } = runInNewContext(viewSource + range('function rows(', 'let center =') +
      ';({ rows, trackViewport })', state);
    function resize(w: number, h: number, target = part) {
      const by = h * 0.045;
      const { slots: [slot], f } = rows([0], w * (1 - 2 * 0.034), h - by * 2 - 12);
      const center = [w / 2, h / 2], X = (w - slot.w) / 2, Y = by + slot.y;
      trackViewport(target, { center, f, X, Y }, w, h);
      const [x, y] = [X, Y].map((v, i) => (center[i] - v - state.pan[i] / state.view) / f);
      return { x, y, right: w / 2 + (part.w - x) * f * state.view };
    }
    const before = resize(776, 476);
    const narrow = resize(545, 410);
    expect(narrow.x).toBeCloseTo(before.x);
    expect(narrow.y).toBeCloseTo(before.y);
    expect(narrow.right).toBeGreaterThan(0);
    expect(narrow.right).toBeLessThan(545);
    resize(776, 476);
    expect(state.pan[0]).toBeCloseTo(-2540);
    expect(state.pan[1]).toBeCloseTo(100);
    state.pan = [0, 0];
    resize(545, 410, { ...part });
    expect(state.pan).toEqual([0, 0]);
  });

  it('retains the same point in millimetres across 570px after a gutter change at 800%', () => {
    const full = sheetViewport(776, 476, page, false);
    const partial = sheetViewport(776, 476, page, true);
    const narrow = sheetViewport(545, 410, page, true);
    const start = [34, -71];
    const offset = anchorSheet(full, partial, 8, start);
    const pan = anchorSheet(partial, narrow, 8, offset);
    for (const [i, key] of ['X', 'Y'].entries()) {
      expect((narrow.center[i] - narrow[key] - pan[i] / 8) / narrow.f)
        .toBeCloseTo((full.center[i] - full[key] - start[i] / 8) / full.f);
    }
  });

  it.each([[8, 0, 0], [1, 43, -30], [1.75, -16, 5]])('preserves sheet space at zoom %f with both gutter transitions', (zoom, dx, dy) => {
    const center = [478, 232.5];
    for (const sheet of [page, { w: 2070, h: 2800 }]) {
      const full = sheetViewport(956, 465, sheet, false);
      const partial = sheetViewport(956, 465, sheet, true);
      const pan = anchorSheet(full, partial, zoom, [dx, dy]);
      for (const [i, key] of ['X', 'Y'].entries()) {
        expect((center[i] - partial[key] - pan[i] / zoom) / partial.f)
          .toBeCloseTo((center[i] - full[key] - [dx, dy][i] / zoom) / full.f);
      }
      const back = anchorSheet(partial, full, zoom, pan);
      expect(back[0]).toBeCloseTo(dx);
      expect(back[1]).toBeCloseTo(dy);
      expect(anchorSheet(partial, full, 1, [0, 0])).toEqual([0, 0]);
    }
  });

  it('avoids a leader through neighbouring numbers and badge zones even for a distant candidate', () => {
    const box = { x: 122, y: 30, w: 8, h: 118, sheet: true };
    const items = [{ box, label: '4.1', size: '', selected: true }];
    const left = { x: 70, y: 10, w: 50, h: 172 };
    const strip = { x: 131, y: 30, w: 9, h: 118, where: 'sheet' };
    const neighbour = { x: 147, y: 30, w: 48, h: 110 };
    expect(outsideLabels(items, [box, left, strip, neighbour], 320, 160)).toBe('');
    expect(outsideLabels(items, [box, left, { ...strip, h: 78 }], 320, 160)).toBe('');
    expect(outsideLabels(items, [box, left, strip], 320, 160)).toContain('[4.1]');
  });

  it.each([[956, 465], [458, 275], [1550, 893]])('centres the sheet without losing the staging scale at %i×%i', (W, H) => {
    const partial = sheetViewport(W, H, page, true);
    const full = sheetViewport(W, H, page, false);
    expect(full.X + full.f * page.w / 2).toBeCloseTo(W / 2);
    expect(full.Y + full.f * page.h / 2).toBeCloseTo(H / 2);
    expect(partial.X + partial.f * page.w / 2).toBeCloseTo((W + full.restWidth) / 2);
    expect(full.restWidth).toBe(partial.restWidth);
    expect(full.f).toBeGreaterThanOrEqual(partial.f);
  });

  it('uses a leader for the selected narrow piece without obscuring a neighbour or its number', () => {
    const box = { x: 110, y: 80, w: 5, h: 122 };
    const next = { x: 120, y: 80, w: 50, h: 122 };
    const taken = [box, next, { x: 90, y: 207, w: 50, h: 35 }];
    const svg = outsideLabels([{ box, label: '4.1', size: '40 × 1710', selected: true }], taken, 500, 300);
    expect(svg).toContain('partCallout');
    expect(svg).toContain('[4.1]');
    expect(svg).not.toContain('1710');
    expect(taken.at(-1)!.y).toBeLessThan(box.y);
    expect(outsideLabels([{ box, label: '4.2', selected: false }], taken, 500, 300)).toBe('');
  });

  it('keeps only the piece number when there is no room for dimensions', () => {
    const box = { x: 52, y: 60, w: 38, h: 43 };
    const svg = outsideLabels([{ box, label: '2.3', size: '300 × 719', selected: false }], [box], 300, 240);
    expect(svg).toBe('[2.3]');
  });

  it('treats line width as a screen setting while preserving the original pen field in format 1', () => {
    const db = { pen: 0.35 };
    const persist = vi.fn();
    const env = { db, persist, draw: vi.fn(), $: () => undefined, workbench: true };
    const pen = runInNewContext(range('let viewPen;', 'function cfgField(') + ';({penSet, screenPen})', env);
    pen.penSet(1.5);
    expect(pen.screenPen()).toBe(1.5);
    expect(db.pen).toBe(0.35);
    expect(persist).not.toHaveBeenCalled();
    env.workbench = false;
    expect(pen.screenPen()).toBe(0.35);
    pen.penSet(2);
    expect(db.pen).toBe(2);
    expect(persist).toHaveBeenCalledTimes(1);
  });
});
