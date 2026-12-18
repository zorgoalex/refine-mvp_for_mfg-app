import { expect, it } from 'vitest';
import { cadPreviewSchema, cadPathSchema } from '../../shared/cad-api';
import { VectorDrawing, type DrawingGeometry } from './cad-vector';

const line = (layer: string, depth_mm = 3) => ({
  layer,
  path_id: 'p',
  operation: 'pocket',
  closed: false,
  points: [
    { x: 2, y: 3 },
    { x: 8, y: 4 },
  ],
  tool_id: 'tool',
  slot: 1,
  depth_mm,
});
const outline = cadPathSchema.parse({
  ...line('outline'),
  closed: true,
  points: [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 20 },
    { x: 0, y: 20 },
  ],
});
function preview(paths: unknown[]) {
  return cadPreviewSchema.parse({
    items: [{ part_id: '1', status: 'succeeded', result: { geometry: { boundaries: [outline], milling: paths } } }],
  }).items[0].result!.geometry!;
}
function draw(g: DrawingGeometry, format: 'svg' | 'flat' | 'tools', twice = false) {
  const d = new VectorDrawing(format, 100, 200);
  d.add(g, 20, { x: 10, y: 30, r: true });
  if (twice) d.add(g, 20, { x: 60, y: 40, r: false });
  return d.finish().replaceAll('\r', '');
}
const layers = (file: string) => Array.from(file.matchAll(/\nPOLYLINE\n8\n([^\n]+)/g), (m) => m[1]);

it('retains three ArtCAM depths of T1, merges repeated passes across parts, and flattens only on request', () => {
  const names = ['~~pk_d0-3_s01', '~~pk_d3-6_s01', '~~pk_d6-13_s01'];
  const g = preview(names.map((s, i) => line(s, [3, 6, 13][i])));
  const one = ['PARTS', ...names];
  expect(layers(draw(g, 'tools', true))).toEqual([...one, ...one]);
  expect(layers(draw(g, 'flat', true))).toEqual(Array(8).fill('0'));
  expect(draw(g, 'flat', true)).toContain('10\n13\n20\n168\n');
  expect(draw(g, 'svg', true)).toContain('M13 32L14 38');
  expect(draw(g, 'svg', true)).toContain('M62 57L68 56');
});
it('does not merge different tools, start or end depths, feed or mode with identical or case-colliding labels', () => {
  const p = line('~~pk');
  const g = preview([
    p,
    { ...p, metadata: { position_index: 2 } },
    { ...p, tool_id: 'other' },
    line('~~pk', 8),
    { ...p, metadata: { start_depth_mm: 1 } },
    { ...p, metadata: { step_index: 2 } },
    { ...p, metadata: { feed: 900 } },
    { ...p, metadata: { toolpath_mode: 'outside' } },
    line('~~PK'),
    line('Parts'),
    line('0'),
    line('a'.repeat(60)),
    line('X\n0\nEOF'),
  ]);
  g.group_metadata = { steps: [{ step_index: 2, start_depth_mm: 2 }] };
  const names = layers(draw(g, 'tools'));
  expect(names[1]).toBe(names[2]);
  expect(new Set(names.map((s) => s.toUpperCase())).size).toBe(names.length - 1);
  expect(names.every((s) => s.length <= 31 && s !== '0')).toBe(true);
});
const arc = {
  segment_type: 'arc',
  start: { x: 10, y: 0 },
  end: { x: 10, y: 0 },
  center: { x: 0, y: 0 },
  radius_mm: 10,
  clockwise: true,
};
it('turns circles into two signed arcs and retains the closing bulge, overhangs and nominal sheet size', () => {
  const g = preview([{ ...line('a'), closed: true, segments: [arc] }]);
  expect(draw(g, 'tools').match(/42\n-1\n/g)).toHaveLength(2);
  expect(draw(g, 'svg').match(/A10 10 0 0 1 /g)).toHaveLength(2);
  const ccw = { ...arc, start: { x: -10, y: 0 }, end: { x: -10, y: -0 }, clockwise: false };
  expect(draw(preview([{ ...line('a'), closed: true, segments: [ccw] }]), 'tools').match(/42\n1\n/g)).toHaveLength(2);
  const d = new VectorDrawing('svg', 100, 200);
  d.add(g, 20, { x: -5, y: -7, r: true });
  expect(d.finish()).toMatch(/viewBox="-\d+ -\d+ [^"]+" data-width-mm="100"/);
});
it('rejects broken paths and missing cutters instead of producing partial files', () => {
  expect(() => draw(preview([{ ...line('a'), segments: [{ ...arc, center: undefined }] }]), 'svg')).toThrow();
  expect(() => draw(preview([{ ...line('a'), segments: [{ ...arc, segment_type: 'spline' }] }]), 'flat')).toThrow();
  expect(() => draw(preview([{ ...line('a'), tool_id: null }]), 'tools')).toThrow();
});
