import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Modal, Spin } from 'antd';
import type { SheetMotion } from '@shared/cad-motion';
import type { MotionPreview } from './motionLabels';
import './motion.css';

type Pass = SheetMotion['passes'][number];
type Point = [number, number];
const names = { mill: 'Фрезеровка', pocket: 'Выборка', window: 'Окно', outline: 'Финальный рез' };
const descriptions = {
  precision: 'Не удаётся представить ось с точностью 0,0001 мм.',
  size: 'Проверьте размер области и диаметр фрезы.',
  length: 'Глубина превышает толщину или рабочую длину фрезы, либо длина неизвестна.',
  corners: 'Прямоугольная выборка имеет внутренние углы R20. В острых углах останется материал.',
  empty: 'В шаблоне отсутствуют проходы.',
  island: 'В выборке есть остров. Нужна отдельная стратегия.',
  shape: 'Не определена компенсация для формы этой операции.',
  handle: 'Для встроенной ручки не подтверждены профиль фрезы и смещение оси выборки.',
  profile: 'Проверьте профиль, компенсацию и соответствие инструмента текущей комплектации.',
  stockEdge: 'Деталь выходит за границы листа.',
  overlap: 'Заготовки пересекаются или касаются.',
  edge: 'Вылет за физический край. Проверьте технологический выход, крепления и отступ.',
  stock: 'Проход задевает соседнюю заготовку. Увеличьте зазор.',
  zones: 'Пересекаются зоны фрезеровок. Проверьте зазор и порядок проходов.',
  post: 'Постпроцессор отклонил траекторию. Проверьте оси и глубины.',
  recipe: 'Не удалось рассчитать назначенный шаблон. Проверьте версию и параметры.',
};
const fmt = (n: number) => Number(n.toFixed(4)).toLocaleString('ru-RU', { maximumFractionDigits: 4 });
const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const last = (p: Pass) => p.points[p.points.length - 1];

function stages(m: SheetMotion) {
  let prev: Point = [0, 0],
    slot = 0;
  return m.passes.map((p, i) => {
    const tool = m.tools.find((t) => t.slot === p.slot)!;
    const change = slot !== p.slot;
    const travel: Point[] = change ? [prev, [0, 0], p.points[0]] : [prev, p.points[0]];
    const length = (pts: Point[]) => pts.reduce((a, q, j) => (j ? a + dist(pts[j - 1], q) : a), 0);
    const rapid = (length(travel) / 10000) * 60;
    const plunge = ((p.depth + m.safeZ) / tool.plunge) * 60;
    const cut = (length(p.points) / tool.feed) * 60;
    const up = ((p.depth + m.safeZ) / 10000) * 60;
    prev = last(p);
    slot = p.slot;
    const home = i === m.passes.length - 1 ? (dist(prev, [0, 0]) / 10000) * 60 : 0;
    return { travel, rapid, plunge, cut, up, tool, home, duration: rapid + plunge + cut + up + home };
  });
}
function progress(points: Point[], fraction: number) {
  let left = points.reduce((s, p, i) => (i ? s + dist(points[i - 1], p) : s), 0) * fraction;
  const path = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i],
      d = dist(a, b);
    if (left < d) {
      path.push([a[0] + ((b[0] - a[0]) * left) / d, a[1] + ((b[1] - a[1]) * left) / d]);
      break;
    }
    path.push(b);
    left -= d;
  }
  return path;
}
function trace(ctx: CanvasRenderingContext2D, points: Point[], color: string, width: number) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  points.forEach(([x, y], j) => (j ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.stroke();
}
type Issue = SheetMotion['issues'][number];

function sheetIssue(m: MotionPreview, q: Issue) {
  // post with part=0 also represents a global postprocessor failure.
  return m.sheetLabel != null && ((q.code === 'post' && q.part === 0) || m.sheetLabel === '—');
}

function issueLabel(m: MotionPreview, q: Issue) {
  if (sheetIssue(m, q)) return 'Лист · ' + m.sheetLabel;
  return (
    m.parts[q.part].label +
    (q.other != null ? ' ↔ ' + m.parts[q.other].label : '') +
    (q.index != null ? ' · T' + m.passes[q.index].slot : '')
  );
}

function markPart(c: CanvasRenderingContext2D, part: SheetMotion['parts'][number], scale: number, color?: string) {
  const { x, y, w, h, label } = part;
  if (color) {
    c.strokeStyle = color;
    c.lineWidth = 2.5 / scale;
    c.strokeRect(x, y, w, h);
  }
  if (Math.min(w, h) * scale < 16) return;
  c.save();
  c.translate(x + w / 2, y + h / 2);
  c.scale(1 / scale, -1 / scale);
  c.font = 'bold 12px Arial';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  const width = c.measureText(label).width;
  const vertical = width + 10 > w * scale && h > w;
  if (vertical) c.rotate(-Math.PI / 2);
  const fit = Math.min(width, (vertical ? h : w) * scale - 8);
  c.fillStyle = color || '#ffffffed';
  c.fillRect(-fit / 2 - 3, -8, fit + 6, 16);
  c.fillStyle = color ? '#fff' : '#173959';
  c.fillText(label, 0, 0, fit);
  c.restore();
}

function Player({ m }: { m: MotionPreview }) {
  const frames = useMemo(() => stages(m), [m]);
  const [[index, time], seek] = useState([0, 0]);
  const [speed, rate] = useState(10),
    [playing, play] = useState(false),
    [code, showCode] = useState(false);
  const [focus, highlight] = useState<number>();
  const [accept, confirm] = useState(false);
  const base = useRef<HTMLCanvasElement>(null),
    overlay = useRef<HTMLCanvasElement>(null);
  const [hover, inspect] = useState('');
  const [size, resize] = useState([650, 500]);
  const lines = useMemo(() => m.text?.split('\r\n') ?? [], [m.text]);
  const p = m.passes[index],
    stage = frames[index],
    total = frames.length;
  const selected = focus == null ? undefined : m.issues[focus];
  const numbered = m.sheetLabel != null;
  const wholeSheet = selected && sheetIssue(m, selected);
  const detached = numbered && selected && (wholeSheet || selected.index == null);
  const blocked = m.issues.filter((q) => !q.warning).length;
  function go(i: number) {
    play(false);
    highlight(undefined);
    seek([i, 0]);
  }
  useEffect(() => {
    const observer = new ResizeObserver(([e]) => {
      inspect('');
      resize([e.contentRect.width, e.contentRect.height]);
    });
    observer.observe(base.current!.parentElement!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!playing) return;
    let lastTime = performance.now(),
      raf = 0;
    function tick(now: number) {
      const dt = Math.min(0.12, (now - lastTime) / 1000) * speed;
      lastTime = now;
      seek(([i, t]) => {
        t += dt;
        while (i < frames.length - 1 && t >= frames[i].duration) t -= frames[i++].duration;
        return [i, Math.min(t, frames[i].duration)];
      });
      raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, frames, speed]);
  useEffect(() => {
    if (index === total - 1 && time >= stage.duration) play(false);
  }, [time, index, stage, total]);
  const scale = Math.max(0.001, Math.min((size[0] - 54) / m.w, (size[1] - 50) / m.h));
  function locate(event: React.PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = m.w / 2 + (event.clientX - rect.left - size[0] / 2) / scale;
    const y = m.h / 2 - (event.clientY - rect.top - size[1] / 2) / scale;
    const hits = m.parts.filter((p) => x >= p.x && x <= p.x + p.w && y >= p.y && y <= p.y + p.h);
    inspect(hits.map((p) => p.label).join(' ↔ '));
  }
  function setup(el: HTMLCanvasElement) {
    const c = el.getContext('2d')!,
      d = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.floor(size[0] * d)),
      height = Math.max(1, Math.floor(size[1] * d));
    if (el.width !== width || el.height !== height) {
      el.width = width;
      el.height = height;
    } else {
      c.resetTransform();
      c.clearRect(0, 0, width, height);
      c.setLineDash([]);
    }
    c.setTransform(d * scale, 0, 0, -d * scale, (d * (size[0] - m.w * scale)) / 2, (d * (size[1] + m.h * scale)) / 2);
    c.lineJoin = c.lineCap = 'round';
    return c;
  }
  useEffect(() => {
    const c = setup(base.current!);
    c.lineWidth = 1 / scale;
    const conflict = selected?.warning ? '#a25b00' : '#b32217';
    c.strokeStyle = wholeSheet ? conflict : '#76849a';
    if (wholeSheet) c.lineWidth = 3 / scale;
    c.strokeRect(0, 0, m.w, m.h);
    m.parts.forEach(({ x, y, w, h }, i) => {
      const marked = !wholeSheet && (i === selected?.part || i === selected?.other);
      c.fillStyle = marked
        ? numbered && selected.warning
          ? '#ffebc5'
          : '#fee0dc'
        : !detached && i === p?.part
        ? '#e1effc'
        : '#f9fafb';
      c.fillRect(x, y, w, h);
      c.strokeStyle = '#101820';
      c.lineWidth = 0.75 / scale;
      c.strokeRect(x, y, w, h);
      if (!numbered && Math.min(w, h) * scale > 22) {
        c.save();
        c.translate(x + w / 2, y + h / 2);
        c.scale(1, -1);
        c.textAlign = 'center';
        c.fillStyle = '#324962';
        c.font = 'bold ' + 11 / scale + 'px Arial';
        c.fillText(String(i + 1), 0, 4 / scale);
        c.restore();
      }
    });
    m.passes.forEach((q, i) => {
      if (!detached && i < index) trace(c, q.points, '#0c846833', q.radius * 2);
      trace(c, q.points, !detached && i < index ? '#0c786b' : '#95a1b7', 0.65 / scale);
    });
    if (numbered)
      m.parts.forEach((part, i) => {
        const marked = !wholeSheet && (i === selected?.part || i === selected?.other);
        markPart(c, part, scale, marked ? conflict : undefined);
      });
    if (p && !detached) {
      const color = !numbered && selected && !selected.warning ? '#bd1c18' : '#0069bf';
      trace(c, p.points, color + '35', 2 * p.radius);
      trace(c, p.points, color, 1.4 / scale);
      c.setLineDash([4 / scale, 3 / scale]);
      trace(c, stage.travel, '#a25d12', 0.9 / scale);
    }
  }, [m, p, index, stage, scale, size, selected, numbered, detached, wholeSheet]);
  const [phase, z, trail]: [string, number, Point[]] = detached
    ? [wholeSheet ? 'Замечание по листу' : 'Замечание без прохода', 0, []]
    : !stage
    ? ['Нет проходов', 0, []]
    : time < stage.rapid
    ? ['Переход', m.safeZ, progress(stage.travel, time / stage.rapid)]
    : time < stage.rapid + stage.plunge
    ? ['Врезание', m.safeZ - ((m.safeZ + p.depth) * (time - stage.rapid)) / stage.plunge, [p.points[0]]]
    : time < stage.duration - stage.home - stage.up
    ? ['Обработка', -p.depth, progress(p.points, (time - stage.rapid - stage.plunge) / stage.cut)]
    : !stage.home || time < stage.duration - stage.home
    ? ['Отвод', m.safeZ - ((m.safeZ + p.depth) * (stage.duration - stage.home - time)) / stage.up, [last(p)]]
    : ['Возврат', m.safeZ, progress([last(p), [0, 0]], 1 - (stage.duration - time) / stage.home)];
  const cursor = trail[trail.length - 1];
  useEffect(() => {
    const c = setup(overlay.current!);
    if (!p || !cursor) return;
    if (phase === 'Обработка') trace(c, trail, '#0c8468', p.radius * 2);
    c.beginPath();
    c.arc(...cursor, p.radius, 0, Math.PI * 2);
    c.fillStyle = '#e87520aa';
    c.fill();
    c.strokeStyle = '#a64000';
    c.lineWidth = 1 / scale;
    c.stroke();
    c.beginPath();
    c.arc(...cursor, 5 / scale, 0, Math.PI * 2);
    c.stroke();
  });
  const start = Math.max(0, (p?.line ?? 1) - 8),
    end = Math.min(lines.length, (m.passes[index + 1]?.line ?? lines.length) + 3);
  const filename = 'sheet-' + m.w + 'x' + m.h + '.preview.TXT';
  function download() {
    if (!accept || !m.text || blocked) return;
    const url = URL.createObjectURL(new Blob([m.text], { type: 'text/plain;charset=us-ascii' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.hidden = true;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  return (
    <div className="motion">
      <div className="mo-top">
        {numbered && <b className="mo-sheet">{m.sheetLabel}</b>}
        <b>
          {m.material} · {fmt(m.w)} × {fmt(m.h)} × {fmt(m.t)} мм
        </b>
        <span>
          {m.parts.length} дет. · {total} проходов
        </span>
        <strong className={blocked ? 'mo-error' : ''}>
          {blocked ? 'Блокировок · ' + blocked : 'Замечаний · ' + m.issues.length}
        </strong>
      </div>
      <div className="mo-body">
        <div
          className="mo-board"
          onPointerMove={numbered ? locate : undefined}
          onPointerLeave={numbered ? () => inspect('') : undefined}
        >
          {numbered && hover && <span className="mo-hover">{hover}</span>}
          <canvas ref={base} />
          <canvas ref={overlay} />
        </div>
        <aside>
          {detached && <b>{issueLabel(m, selected)}</b>}
          {p && !detached && (
            <>
              <b>
                Проход {index + 1} / {total} · {names[p.kind]}
              </b>
              <div>
                {m.parts[p.part].label} · T{p.slot} · Z −{fmt(p.depth)} мм
              </div>
              <div>
                Ø CAM {fmt(stage.tool.cam_diameter_mm)} · фреза {fmt(stage.tool.physical_diameter_mm)} · L{' '}
                {stage.tool.length ?? '—'} · сечение {fmt(2 * p.radius)} мм{p.estimated ? ' · оценка' : ''}
              </div>
              <div>
                Программа симуляции · S{stage.tool.rpm} · F{stage.tool.feed} · врезание {stage.tool.plunge}
              </div>
              {p.slot === 1 && (
                <div>
                  Шаг выборки до 16 мм. T1 в модели 18 000 об/мин, в примечании предел 15 000. Уточните паспорт.
                </div>
              )}
            </>
          )}
          {p && (
            <div className="mo-tools">
              {m.tools.map((t) => (
                <button
                  key={t.slot}
                  className={!detached && p.slot === t.slot ? 'chosen' : ''}
                  onClick={() => {
                    const k = m.passes.findIndex(
                      (q, j) => j > index && q.slot === t.slot && m.passes[j - 1].slot !== q.slot
                    );
                    go(k >= 0 ? k : m.passes.findIndex((q) => q.slot === t.slot));
                  }}
                >
                  T{t.slot}
                </button>
              ))}
            </div>
          )}
          <div className="mo-tools">
            <button className={!code ? 'chosen' : ''} onClick={() => showCode(false)}>
              Проверки · {m.issues.length}
            </button>
            <button
              disabled={!m.text}
              className={code ? 'chosen' : ''}
              onClick={() => {
                if (detached) highlight(undefined);
                showCode(true);
              }}
            >
              G-код · LNC
            </button>
          </div>
          {code ? (
            <pre>
              {lines.slice(start, end).map((s, i) => (
                <div key={i} className={start + i + 1 === p?.line ? 'mo-current' : ''}>
                  {start + i + 1} {s}
                </div>
              ))}
            </pre>
          ) : (
            <div className="mo-list">
              {m.issues.map((q, i) => (
                <button
                  key={i}
                  className={q.warning ? 'warn' : 'block'}
                  aria-pressed={numbered ? focus === i : undefined}
                  onClick={() => {
                    if (numbered) {
                      play(false);
                      if (q.index != null && !sheetIssue(m, q)) seek([q.index, 0]);
                      highlight(focus === i ? undefined : i);
                      return;
                    }
                    go(
                      q.index ??
                        Math.max(
                          0,
                          m.passes.findIndex((v) => q.part === v.part)
                        )
                    );
                    highlight(i);
                  }}
                >
                  <b>{issueLabel(m, q)}</b>
                  <br />
                  {descriptions[q.code]}
                </button>
              ))}
              {!m.issues.length && <p>Конфликтов в расчётной модели не найдено.</p>}
              <p>
                Пунктир — переход на Z +{m.safeZ}. Зелёный — пройдено, синий — текущая ось.{' '}
                {numbered
                  ? 'Рамка отмечает выбранное замечание. Наведите на деталь, чтобы увидеть её номер из CAD над листом.'
                  : 'Цифры на листе соответствуют порядку размещений.'}
              </p>
              <p>
                Модель от поверхности листа. Вертикальный вход, без перемычек и креплений. Скорость переходов условная.
                Режимы справочные. Проверьте станок и оснастку отдельно.
              </p>
            </div>
          )}
        </aside>
      </div>
      <div className="mo-bar">
        <button
          disabled={!p}
          onClick={() => {
            highlight(undefined);
            if (index === total - 1 && time >= stage.duration) go(0);
            play(!playing);
          }}
        >
          {playing ? 'Пауза' : 'Пуск'}
        </button>
        <button aria-label="Предыдущий проход" disabled={!index} onClick={() => go(index - 1)}>
          ◀
        </button>
        <button aria-label="Следующий проход" disabled={index >= total - 1} onClick={() => go(index + 1)}>
          ▶
        </button>
        <input
          aria-label="Номер прохода"
          type="range"
          min="1"
          disabled={!total}
          max={total || 1}
          value={index + 1}
          onChange={(e) => go(+e.target.value - 1)}
        />
        <select aria-label="Скорость" value={speed} onChange={(e) => rate(+e.target.value)}>
          {[1, 5, 10, 25, 50, 100].map((s) => (
            <option key={s} value={s}>
              ×{s}
            </option>
          ))}
        </select>
        <span>
          {phase} {cursor && ' · X ' + fmt(cursor[0]) + ' Y ' + fmt(cursor[1]) + ' Z ' + fmt(z)}
        </span>
      </div>
      <div className="mo-foot">
        <label>
          <input type="checkbox" checked={accept} disabled={!m.text} onChange={(e) => confirm(e.target.checked)} />{' '}
          Только для симулятора. Не загружать в станок.
        </label>
        <button disabled={!accept || !m.text || !!blocked} onClick={download}>
          {m.text ? 'Скачать .preview.TXT' : 'Выгрузка заблокирована'}
        </button>
      </div>
    </div>
  );
}

export default function MotionDialog({ value, onClose }: { value: MotionPreview | 'pending'; onClose: () => void }) {
  return (
    <Modal
      title="Проверка технологии · снимок листа"
      open
      onCancel={onClose}
      footer={null}
      width={value === 'pending' ? 430 : 'min(1180px,96vw)'}
      centered
    >
      {value === 'pending' ? (
        <Spin tip="Расчёт проходов">
          <div style={{ height: 86 }} />
        </Spin>
      ) : (
        <Player m={value} />
      )}
    </Modal>
  );
}
