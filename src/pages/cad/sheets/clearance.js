'use strict';

// Advisory only. Coordinates below are sheet mm, Y down. No placement mutations.
function cutterClearance(sheet, items, parts, drawings, geometry, limit = 350000) {
  const events = new Map(),
    missing = new Map(),
    estimates = new Set(),
    areas = new Set();
  const result = { events, missing, estimates, areas, limited: false };
  const epsilon = 1e-7;
  let pointsLeft = 60000;

  function record(key, event) {
    if (events.has(key)) {
      if (events.get(key).amount >= event.amount) return;
    } else if (events.size >= 160) {
      result.limited = true;
      return;
    }
    events.set(key, event);
  }

  function box(x, y, u, v, r = 0) {
    return { l: Math.min(x, u) - r, t: Math.min(y, v) - r, r: Math.max(x, u) + r, b: Math.max(y, v) + r };
  }
  function include(a, b) {
    a.l = Math.min(a.l, b.l);
    a.t = Math.min(a.t, b.t);
    a.r = Math.max(a.r, b.r);
    a.b = Math.max(a.b, b.b);
  }
  function near(a, b) {
    return a.l <= b.r + epsilon && a.t <= b.b + epsilon && b.l <= a.r + epsilon && b.t <= a.b + epsilon;
  }
  function segment(a, b, r = 0, cut) {
    return { a, b, r, cut, box: box(a.x, a.y, b.x, b.y, r) };
  }

  function piece(o) {
    const { i, x, y, w, h } = o,
      p = parts[i],
      lines = geometry[p.row];
    const rect = box(x, y, x + w, y + h);
    const corners = [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ];
    const part = {
      i,
      rect,
      gid: o.gid,
      bounds: { ...rect },
      passes: [],
      sides: corners.map((a, j) => segment(a, corners[(j + 1) % 4])),
    };
    const kind = drawings?.[p.row]?.kind;
    if (p.k === 7 && kind === 'plain') return part;
    if (p.k !== 7 || (p.surface?.t ?? p.thickness) !== p.thickness) {
      missing.set(i, 'Локально изменены рисунок или толщина. Проверьте назначение и исходную толщину.');
    } else if (kind !== 'assigned' || !lines) {
      missing.set(i, 'Нет расчёта по назначенному шаблону. Проверьте привязку фрезеровки.');
    } else {
      function project(q) {
        return o.r ? { x: x + q.y, y: y + q.x } : { x: x + q.x, y: y + p.h - q.y };
      }
      for (const { cut, points, closed } of lines) {
        if (--limit < 0) {
          result.limited = true;
          break;
        }
        if (!cut) {
          missing.set(i, 'Нет данных об оси, глубине или сечении одного из проходов. Проверьте шаблон и профиль.');
          continue;
        }
        const axis = cut.axis || points;
        if ((pointsLeft -= axis.length) < 0) {
          result.limited = true;
          break;
        }
        if (cut.quality === 'estimated' || cut.tolerance) estimates.add(i);
        if (cut.quality === 'area') areas.add(i);
        const first = project(axis[0]);
        let a = first;
        for (let j = 1; j < axis.length + (closed ? 1 : 0); j++) {
          const b = j === axis.length ? first : project(axis[j]);
          const pass = segment(a, b, cut.radius + (cut.tolerance || 0), cut);
          part.passes.push(pass);
          include(part.bounds, pass.box);
          // Keep the most exposed pass per stock edge, including end caps.
          function edge(side, amount, q) {
            if (amount <= epsilon) return;
            record(i + side, {
              kind: 'edge',
              i,
              side,
              amount,
              cut,
              x: Math.max(0, Math.min(sheet.w, q.x)),
              y: Math.max(0, Math.min(sheet.h, q.y)),
            });
          }
          edge('слева', -pass.box.l, { x: 0, y: a.x <= b.x ? a.y : b.y });
          edge('справа', pass.box.r - sheet.w, { x: sheet.w, y: a.x >= b.x ? a.y : b.y });
          edge('сверху', -pass.box.t, { x: a.y <= b.y ? a.x : b.x, y: 0 });
          edge('снизу', pass.box.b - sheet.h, { x: a.y >= b.y ? a.x : b.x, y: sheet.h });
          a = b;
        }
      }
    }
    return part;
  }

  // Closest points on two finite segments. Also covers parallel/zero-length paths.
  function nearest(s, t) {
    const a = s.a,
      b = t.a,
      ux = s.b.x - a.x,
      uy = s.b.y - a.y,
      vx = t.b.x - b.x,
      vy = t.b.y - b.y;
    const det = ux * vy - uy * vx,
      dx = b.x - a.x,
      dy = b.y - a.y;
    if (det) {
      const k = (dx * vy - dy * vx) / det,
        m = (dx * uy - dy * ux) / det;
      if (k >= 0 && k <= 1 && m >= 0 && m <= 1) return { distance: 0, x: a.x + k * ux, y: a.y + k * uy };
    }
    let distance = Infinity,
      x,
      y;
    function project(p, line, u, v) {
      const start = line.a;
      const k = Math.max(0, Math.min(1, ((p.x - start.x) * u + (p.y - start.y) * v) / (u * u + v * v || 1)));
      const qx = start.x + k * u,
        qy = start.y + k * v;
      const d = Math.hypot(p.x - qx, p.y - qy);
      if (d >= distance) return;
      distance = d;
      // Along the shortest connector, at a point within both envelopes on contact.
      const f = line.r / (s.r + t.r || 1);
      x = qx + (p.x - qx) * f;
      y = qy + (p.y - qy) * f;
    }
    project(a, t, vx, vy);
    project(s.b, t, vx, vy);
    project(b, s, ux, uy);
    project(t.b, s, ux, uy);
    return { distance, x, y };
  }

  function check(s, other, part) {
    if (!near(s.box, other.rect)) return;
    const inside = (q) => q.x >= other.rect.l && q.x <= other.rect.r && q.y >= other.rect.t && q.y <= other.rect.b;
    let hit = inside(s.a) ? { ...s.a, distance: 0 } : inside(s.b) ? { ...s.b, distance: 0 } : null;
    if (!hit)
      for (const side of other.sides) {
        const q = nearest(s, side);
        if (!hit || q.distance < hit.distance) hit = q;
      }
    if (hit.distance <= s.r + epsilon) conflict('stock', part, other, s, null, hit);
  }
  function conflict(kind, a, b, s, t, hit) {
    record(kind + a.i + '/' + b.i, {
      kind,
      i: a.i,
      j: b.i,
      cut: s.cut,
      other: t?.cut,

      amount: Math.max(0, s.r + (t?.r || 0) - hit.distance),
      x: hit.x,
      y: hit.y,
    });
  }

  // Only calculate advice for the retained events. Separate both full sweeps
  // and stock along one axis without crossing the opposite physical edge.
  function advise() {
    const byIndex = new Map(sorted.map((p) => [p.i, p]));
    for (const e of events.values()) {
      if (e.j == null || result.limited || missing.has(e.i) || missing.has(e.j)) continue;
      const a = byIndex.get(e.i),
        b = byIndex.get(e.j);
      if (a.gid != null || b.gid != null) {
        e.grouped = true;
        continue;
      }
      const gap = sheet.g || 0;
      function option(left, right, end, start, dir, reverse, size, margin, opposite) {
        const d = Math.max(left.bounds[end] - right.bounds[start], left.rect[end] + gap - right.rect[start]);
        if (e.move != null && d >= e.move) return;
        const step = Math.ceil(d * 100 - 1e-7) / 100 + 0.01;
        if (step <= Math.min(size - right.bounds[end], size - margin - right.rect[end])) {
          Object.assign(e, { move: d, dir, target: right.i });
        } else if (step <= Math.min(left.bounds[start], left.rect[start] - opposite)) {
          Object.assign(e, { move: d, dir: reverse, target: left.i });
        }
      }
      const horizontal = a.rect.l <= b.rect.l ? [a, b] : [b, a],
        vertical = a.rect.t <= b.rect.t ? [a, b] : [b, a];
      option(...horizontal, 'r', 'l', 'вправо', 'влево', sheet.w, sheet.right || 0, sheet.b || 0);
      option(...vertical, 'b', 't', 'вниз', 'вверх', sheet.h, sheet.bottom || 0, sheet.top || 0);
    }
    return result;
  }

  const sorted = items.map(piece).sort((a, b) => a.bounds.l - b.bounds.l);
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j];
      if (b.bounds.l > a.bounds.r + epsilon) break;
      if (--limit < 0) {
        result.limited = true;
        return result;
      }
      if (!near(a.bounds, b.bounds)) continue;
      for (const s of a.passes) {
        if (--limit < 0) {
          result.limited = true;
          return result;
        }
        if (!near(s.box, b.bounds)) continue;
        check(s, b, a);
        for (const t of b.passes) {
          if (--limit < 0) {
            result.limited = true;
            return result;
          }
          if (!near(s.box, t.box)) continue;
          const hit = nearest(s, t);
          if (hit.distance <= s.r + t.r + epsilon) conflict('zones', a, b, s, t, hit);
        }
      }
      for (const t of b.passes) {
        if (--limit < 0) {
          result.limited = true;
          return result;
        }
        check(t, a, b);
      }
    }
  }
  return advise();
}
