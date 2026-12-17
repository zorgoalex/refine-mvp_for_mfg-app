import type { CadPath } from '@shared/cad-api';

type PathGeometry = Pick<CadPath, 'segments' | 'points' | 'closed'>;
const pathDataCache = new WeakMap<PathGeometry, string>();
export function cadPathData(path: PathGeometry): string {
  const cached = pathDataCache.get(path);
  if (cached !== undefined) return cached;
  const data = buildPathData(path);
  pathDataCache.set(path, data);
  return data;
}
function buildPathData(path: PathGeometry): string {
  if (path.segments.length)
    return (
      path.segments
        .map(
          (s, i) =>
            `${i ? '' : `M${s.start.x},${s.start.y} `}${
              s.segment_type === 'arc'
                ? `A${s.radius_mm},${s.radius_mm} 0 ${s.large_arc ? 1 : 0} ${s.clockwise ? 0 : 1} `
                : 'L'
            }${s.end.x},${s.end.y}`
        )
        .join(' ') + (path.closed ? ' Z' : '')
    );
  return path.points.map((p, i) => `${i ? 'L' : 'M'}${p.x},${p.y}`).join(' ') + (path.closed ? ' Z' : '');
}
