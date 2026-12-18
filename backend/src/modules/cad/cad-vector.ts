import { ApiError } from '../../common/errors/api-error';
import type { CadPath } from '../../shared/cad-api';
import type { DrawingRequest } from '../../shared/cad-sheets';

type Point = { x: number; y: number };
type Arc = { radius: number; sweep: number };
type Vertex = Point & { arc?: Arc };
type Placement = { x: number; y: number; r: boolean };
export type DrawingGeometry = {
  boundaries: CadPath[];
  milling: CadPath[];
  group_metadata?: Record<string, unknown>;
};

export function invalidPath(): never {
  throw new ApiError(422, 'CAD_DRAWING_GEOMETRY', 'Incomplete drawing geometry');
}
export function tooLarge(): never {
  throw new ApiError(413, 'CAD_DRAWING_SIZE', 'Drawing exceeds vector budget');
}

function num(x: number) {
  if (!Number.isFinite(x) || Math.abs(x) > 1e9) invalidPath();
  return String(Number(x.toFixed(9)));
}
const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

// A bulge belongs to the *start* vertex, including for the last edge of a ring.
// Use the centre rather than a possibly absent large_arc hint. Two semicircles
// also represent a complete circle in both DXF and SVG.
function vertices(path: CadPath, budget: number): Vertex[] {
  const segments = path.segments;
  if ((segments.length || path.points.length) > budget) tooLarge();
  const result: Vertex[] = segments.length ? [] : path.points.slice();
  for (let i = 0; i < segments.length; i++) {
    const { start, end, segment_type, center, radius_mm: radius, clockwise } = segments[i];
    if (i && !same(start, segments[i - 1].end)) invalidPath();
    if (segment_type === 'line') {
      result.push(start);
      continue;
    }
    if (segment_type !== 'arc' || !center || !radius || radius <= 0 || typeof clockwise !== 'boolean') invalidPath();
    for (const p of [start, end])
      if (Math.abs(Math.hypot(p.y - center.y, p.x - center.x) - radius) > 0.00001) invalidPath();
    const angle = Math.atan2(start.y - center.y, start.x - center.x);
    let sweep = same(start, end) ? 0 : Math.atan2(end.y - center.y, end.x - center.x) - angle;
    if (clockwise && sweep >= 0) sweep -= 2 * Math.PI;
    if (!clockwise && sweep <= 0) sweep += 2 * Math.PI;
    if (Math.abs(sweep) > Math.PI) {
      sweep /= 2;
      result.push({ ...start, arc: { radius, sweep } });
      result.push({
        x: center.x + radius * Math.cos(angle + sweep),
        y: center.y + radius * Math.sin(angle + sweep),
        arc: { radius, sweep },
      });
    } else result.push({ ...start, arc: { radius, sweep } });
  }
  if (segments.length) result.push(segments[segments.length - 1].end);
  if (path.closed && result.length && same(result[0], result[result.length - 1])) result.pop();
  if (result.length < 2) invalidPath();
  if (result.length > budget) tooLarge();
  return result;
}

// ArtCAM layer names encode settings such as the two depths in ~~pk_d3-6_s01.
// Keep explicit operation settings as well: labels alone can collide between
// template versions. Position/segment indices and coordinates are not settings.
const settings = [
  'start_depth_mm',
  'depth_mm',
  'toolpath_mode',
  'compensation_side',
  'tool_diameter_mm',
  'feed',
  'feed_mm_min',
  'plunge',
  'plunge_mm_min',
  'rpm',
  'spindle_rpm',
  'stepover_mm',
  'stepover_percent',
  'target_pitch_mm',
  'angle_deg',
  'step_mm',
  'feed_rate',
  'spindle_speed',
  'stepdown_mm',
  'step_down_mm',
  'pass_depth_mm',
  'direction',
  'allowance_mm',
  'strategy',
  'entry_angle_deg',
  'exit_angle_deg',
  'artcam_center_offset_mm',
];

class Layers {
  readonly names = new Set(['0']);
  private readonly registered = new Map<string, string>();
  private readonly reserved = new Set(['0', 'PARTS']);
  private sequence = 0;

  name(p: CadPath, startDepth: unknown) {
    if (!p.tool_id?.trim()) throw new ApiError(422, 'CAD_DRAWING_TOOL', 'Missing cutter in milling operation');
    const key = JSON.stringify([
      p.tool_id,
      p.slot,
      p.operation,
      p.layer,
      p.depth_mm,
      startDepth,
      ...settings.map((field) => p.metadata[field]),
    ]);
    const prior = this.registered.get(key);
    if (prior) return prior;
    const raw = p.layer.trim();
    const base = /^[A-Za-z0-9_~.\-]+$/.test(raw) ? raw : 'CUT';
    let name = base;
    while (name.length > 31 || this.reserved.has(name.toUpperCase())) {
      const suffix = '_' + ++this.sequence;
      name = base.slice(0, 31 - suffix.length) + suffix;
    }
    this.reserved.add(name.toUpperCase());
    this.registered.set(key, name);
    return name;
  }
}

function polyline(layer: string, v: Vertex[], closed: boolean) {
  const record = (kind: string) => '0\n' + kind + '\n8\n' + layer + '\n';
  return (
    record('POLYLINE') +
    '66\n1\n70\n' +
    Number(closed) +
    '\n10\n0\n20\n0\n30\n0\n' +
    v
      .map(
        (p) =>
          record('VERTEX') +
          '10\n' +
          num(p.x) +
          '\n20\n' +
          num(p.y) +
          '\n30\n0\n' +
          (p.arc ? '42\n' + num(Math.tan(p.arc.sweep / 4)) + '\n' : '')
      )
      .join('') +
    record('SEQEND')
  );
}

function svgPath(v: Vertex[], closed: boolean, height: number) {
  const xy = (p: Point) => num(p.x) + ' ' + num(height - p.y);
  let d = 'M' + xy(v[0]);
  for (const [i, p] of v.entries()) {
    const end = v[i + 1] ?? (closed ? v[0] : null);
    if (!end) break;
    if (p.arc) {
      const r = num(p.arc.radius);
      d += 'A' + r + ' ' + r + ' 0 0 ' + (p.arc.sweep < 0 ? 1 : 0) + ' ' + xy(end);
    } else if (i + 1 < v.length) d += 'L' + xy(end);
  }
  return '<path d="' + d + (closed ? 'Z' : '') + '"/>\n';
}

function dxfHeader(w: number, h: number, layers: Set<string>) {
  const table = [...layers].map((name) => '0\nLAYER\n2\n' + name + '\n70\n0\n62\n7\n6\nCONTINUOUS\n').join('');
  return (
    '999\nDRAFT mm\n0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n' +
    '9\n$MEASUREMENT\n70\n1\n9\n$LIMMIN\n10\n0\n20\n0\n9\n$LIMMAX\n10\n' +
    num(w) +
    '\n20\n' +
    num(h) +
    '\n0\nENDSEC\n0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLTYPE\n70\n1\n0\nLTYPE\n2\nCONTINUOUS\n70\n0\n3\nSolid line\n72\n65\n73\n0\n40\n0\n0\nENDTAB\n' +
    '0\nTABLE\n2\nLAYER\n70\n' +
    layers.size +
    '\n' +
    table +
    '0\nENDTAB\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n'
  );
}

export class VectorDrawing {
  private layers = new Layers();
  private chunks: string[] = [];
  private remaining = 150000;
  private bytes = 0;
  private left = 0;
  private top = 0;
  private right: number;
  private bottom: number;

  constructor(private format: DrawingRequest['format'], private w: number, private h: number) {
    this.right = w;
    this.bottom = h;
  }

  add(g: DrawingGeometry, partHeight: number, at: Placement) {
    if (!g.boundaries.length) invalidPath();
    const steps = new Map<number, unknown>();
    if (Array.isArray(g.group_metadata?.steps))
      for (const step of g.group_metadata.steps) {
        if (step && typeof step === 'object' && typeof step.step_index === 'number')
          steps.set(step.step_index, step.start_depth_mm);
      }
    const emit = (path: CadPath, boundary: boolean) => {
      // Studio positions are top-left Y-down. DXF and local CAD coordinates
      // are Y-up. Screen rotate(90) translates by the original height.
      const v = vertices(path, this.remaining).map(({ x, y, arc }) => ({
        x: at.x + (at.r ? y : x),
        y: this.h - at.y - (at.r ? x : partHeight - y),
        arc,
      }));
      this.remaining -= v.length;
      let text: string;
      if (this.format === 'svg') {
        for (const [i, p] of v.entries()) {
          const next = v[i + 1] ?? v[0];
          const pad = p.arc ? p.arc.radius * (1 - Math.cos(p.arc.sweep / 2)) : 0;
          this.left = Math.min(this.left, Math.min(p.x, next.x) - pad);
          this.right = Math.max(this.right, Math.max(p.x, next.x) + pad);
          this.top = Math.min(this.top, this.h - Math.max(p.y, next.y) - pad);
          this.bottom = Math.max(this.bottom, this.h - Math.min(p.y, next.y) + pad);
        }
        text = svgPath(v, path.closed, this.h);
      } else {
        const name =
          this.format === 'flat'
            ? '0'
            : boundary
            ? 'PARTS'
            : this.layers.name(
                path,
                typeof path.metadata.step_index === 'number' ? steps.get(path.metadata.step_index) : undefined
              );
        this.layers.names.add(name);
        text = polyline(name, v, path.closed);
      }
      this.bytes += text.length;
      if (this.bytes > 16 * 1024 * 1024) tooLarge();
      this.chunks.push(text);
    };
    for (const path of g.boundaries) emit(path, true);
    for (const path of g.milling) emit(path, false);
  }

  finish() {
    const w = num(this.right - this.left),
      h = num(this.bottom - this.top);
    const text =
      this.format === 'svg'
        ? `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="${num(this.left)} ${num(
            this.top
          )} ${w} ${h}" data-width-mm="${num(this.w)}" data-height-mm="${num(
            this.h
          )}">\n<title>Draft (mm)</title>\n<g fill="none" stroke="#000" stroke-width="0.15">\n` +
          this.chunks.join('') +
          '</g>\n</svg>\n'
        : (dxfHeader(this.w, this.h, this.layers.names) + this.chunks.join('') + '0\nENDSEC\n0\nEOF\n').replace(
            /\n/g,
            '\r\n'
          );
    if (text.length > 16 * 1024 * 1024) tooLarge();
    return text;
  }
}
