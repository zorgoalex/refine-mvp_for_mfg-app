import type { CncTelegramBathCard } from '../../api/types/cncTelegramApi.types';

const CNC_SVG_NS = 'http://www.w3.org/2000/svg';
const CNC_BATH_SHEET_BACKGROUND = '#ffffff';
const CNC_BATH_DETAIL_ORDER_FILL_COLORS = [
  '#2563eb',
  '#15803d',
  '#d97706',
  '#be185d',
  '#0f766e',
  '#7e22ce',
  '#c2410c',
  '#4d7c0f',
  '#0369a1',
  '#a21caf',
] as const;

export function buildCompletedBathDetailCounts(bath: CncTelegramBathCard): Map<number, number> {
  const counts = new Map<number, number>();
  for (const item of bath.items) {
    const completed = Math.min(
      Math.max(0, Number.isFinite(item.completedQuantity) ? item.completedQuantity : 0),
      Math.max(0, Number.isFinite(item.quantity) ? item.quantity : 0),
    );
    if (completed <= 0) continue;
    counts.set(item.detailId, (counts.get(item.detailId) ?? 0) + completed);
  }
  return counts;
}

export function buildCncBathDetailOrderFillMap(bath: CncTelegramBathCard): Map<number, string> {
  const fillByOrder = new Map<string, string>();
  const fillByDetailId = new Map<number, string>();
  for (const item of bath.items) {
    const orderKey = `id:${item.orderId}`;
    let fill = fillByOrder.get(orderKey);
    if (!fill) {
      fill = CNC_BATH_DETAIL_ORDER_FILL_COLORS[
        fillByOrder.size % CNC_BATH_DETAIL_ORDER_FILL_COLORS.length
      ];
      fillByOrder.set(orderKey, fill);
    }
    fillByDetailId.set(item.detailId, fill);
  }
  return fillByDetailId;
}

export function decorateCncBathSheetSvg(
  svgText: string,
  completedDetailCounts: ReadonlyMap<number, number>,
  orderFillByDetailId: ReadonlyMap<number, string>,
): string {
  const document = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  if (document.getElementsByTagName('parsererror').length > 0) return svgText;
  const svg = document.documentElement;
  svg.setAttribute('data-cnc-bath-detailed', 'true');
  const pieces = Array.from(svg.querySelectorAll<SVGElement>('[data-detail-id]'));
  for (const piece of pieces) {
    const detailId = Number(piece.getAttribute('data-detail-id'));
    if (!Number.isInteger(detailId) || detailId <= 0) continue;
    enlargeCncBathDetailText(piece, 2);

    const fill = orderFillByDetailId.get(detailId);
    const rect = piece.querySelector('rect');
    if (fill && rect) {
      rect.setAttribute('fill', CNC_BATH_SHEET_BACKGROUND);
      for (const contour of Array.from(piece.querySelectorAll<SVGElement>('rect, path, line, polyline, polygon, circle, ellipse'))) {
        contour.setAttribute('stroke', fill);
        contour.setAttribute('data-cnc-order-contour', 'true');
      }
    }

    const completedQuantity = completedDetailCounts.get(detailId) ?? 0;
    if (completedQuantity <= 0) continue;
    const instance = Number(piece.getAttribute('data-piece-instance') ?? '1');
    if (Number.isFinite(instance) && instance > completedQuantity) continue;
    appendCncBathDetailCheck(document, piece);
  }
  return new XMLSerializer().serializeToString(svg);
}

function enlargeCncBathDetailText(piece: SVGElement, scale: number): void {
  for (const text of Array.from(piece.querySelectorAll<SVGElement>('text'))) {
    const fontSize = cncSvgNumber(text.getAttribute('font-size'));
    if (fontSize === null) continue;
    text.setAttribute('font-size', formatCncSvgNumber(fontSize * scale));
    text.setAttribute('data-cnc-detailed-font-scale', formatCncSvgNumber(scale));
  }
}

function appendCncBathDetailCheck(document: Document, piece: SVGElement): void {
  const rect = piece.querySelector('rect');
  const box = rect ? cncSvgRectBox(rect) : null;
  const radius = cncBathDetailCheckRadius(rect);
  const point = box
    ? cncBathDetailCheckPoint(box, radius)
    : {
        cx: cncSvgNumber(piece.getAttribute('data-piece-cx')),
        cy: cncSvgNumber(piece.getAttribute('data-piece-cy')),
      };
  if (point.cx === null || point.cy === null) return;
  const marker = document.createElementNS(CNC_SVG_NS, 'g');
  marker.setAttribute('class', 'cnc-bath-detail-check');
  marker.setAttribute('pointer-events', 'none');
  marker.setAttribute(
    'transform',
    `translate(${formatCncSvgNumber(point.cx)} ${formatCncSvgNumber(point.cy)})`,
  );

  const title = document.createElementNS(CNC_SVG_NS, 'title');
  title.textContent = 'Распилено';
  marker.append(title);

  const circle = document.createElementNS(CNC_SVG_NS, 'circle');
  circle.setAttribute('r', formatCncSvgNumber(radius));
  circle.setAttribute('fill', '#16a34a');
  circle.setAttribute('stroke', '#ffffff');
  circle.setAttribute('stroke-width', formatCncSvgNumber(Math.max(4, radius * 0.16)));
  marker.append(circle);

  const check = document.createElementNS(CNC_SVG_NS, 'path');
  check.setAttribute(
    'd',
    [
      `M ${formatCncSvgNumber(-radius * 0.46)} ${formatCncSvgNumber(-radius * 0.02)}`,
      `L ${formatCncSvgNumber(-radius * 0.14)} ${formatCncSvgNumber(radius * 0.32)}`,
      `L ${formatCncSvgNumber(radius * 0.5)} ${formatCncSvgNumber(-radius * 0.38)}`,
    ].join(' '),
  );
  check.setAttribute('fill', 'none');
  check.setAttribute('stroke', '#ffffff');
  check.setAttribute('stroke-width', formatCncSvgNumber(Math.max(5, radius * 0.18)));
  check.setAttribute('stroke-linecap', 'round');
  check.setAttribute('stroke-linejoin', 'round');
  marker.append(check);
  piece.append(marker);
}

function cncSvgRectBox(
  rect: SVGElement,
): { x: number; y: number; width: number; height: number } | null {
  const x = cncSvgNumber(rect.getAttribute('x'));
  const y = cncSvgNumber(rect.getAttribute('y'));
  const width = cncSvgNumber(rect.getAttribute('width'));
  const height = cncSvgNumber(rect.getAttribute('height'));
  return x === null || y === null || width === null || height === null
    ? null
    : { x, y, width: Math.abs(width), height: Math.abs(height) };
}

function cncBathDetailCheckPoint(
  box: { x: number; y: number; width: number; height: number },
  radius: number,
): { cx: number; cy: number } {
  return {
    cx: box.x + cncClampSvgCoordinate(box.width - radius * 1.24, radius, box.width - radius),
    cy: box.y + cncClampSvgCoordinate(radius * 1.24, radius, box.height - radius),
  };
}

function cncClampSvgCoordinate(value: number, min: number, max: number): number {
  if (max < min) return (min + max) / 2;
  return Math.min(Math.max(value, min), max);
}

function cncBathDetailCheckRadius(rect: SVGElement | null): number {
  const width = rect ? cncSvgNumber(rect.getAttribute('width')) : null;
  const height = rect ? cncSvgNumber(rect.getAttribute('height')) : null;
  const minSide =
    width !== null && height !== null
      ? Math.min(Math.abs(width), Math.abs(height))
      : 180;
  return Math.max(16, Math.min(44, minSide * 0.16));
}

function cncSvgNumber(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatCncSvgNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(3)));
}
