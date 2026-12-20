import { z } from 'zod';
import { resolveDrawings } from '@shared/cad-bindings';
import { sheetStateSchema, type DrawingRequest, type SheetSource, type SheetState } from '@shared/cad-sheets';
import type { SheetMotion } from '@shared/cad-motion';

export type MotionPreview = SheetMotion & { sheetLabel?: string };
export type EditorSnapshot = { context: unknown; draft?: SheetState };
const index = z.number().int().nonnegative();
const reference = z.object({
  doc: index,
  variant: z.number().int().positive(),
  page: index,
  uid: z.number().int(),
  slots: z.array(z.object({ i: index, source: z.string().nullable() })).max(150),
});

function variantLabel(variants: SheetState['docs'][number]['vs'], version: number) {
  const title = variants[version - 1].title;
  // Older projects may have duplicate generated titles. Use the working variant's number.
  const repeated = variants.some((v, i) => i + 1 !== version && v.title === title);
  return repeated ? 'Вариант ' + version + ' · ' + title : title;
}

// Identity comes from the editor's slot, never from the drawing key or placement order.
export function motionLabels(source: SheetSource, target: DrawingRequest['target'], snapshot: EditorSnapshot) {
  if (!('items' in target)) throw Error('Expected sheet');
  const { keys, drawings } = resolveDrawings(source);
  const byKey = new Map(drawings.map(({ key, row }) => [key, row]));
  const parts = target.items.map(({ key, x, y, r }) => {
    const row = byKey.get(key);
    if (!row) throw Error('Unknown drawing');
    const h = r ? row.w : row.h;
    return { x, y: target.h - y - h, w: r ? row.h : row.w, h, t: row.t, label: '—' };
  });
  const result = { w: target.w, h: target.h, parts, sheetLabel: '—' };
  const ref = reference.safeParse(snapshot.context);
  const state = sheetStateSchema.safeParse(snapshot.draft);
  if (!ref.success || !state.success) return result;
  const { doc, variant, page, uid, slots } = ref.data;
  const docs = state.data.docs;
  const document = docs[doc];
  const book = document?.vs[variant - 1];
  const sheet = book?.pages[page];
  const shared = doc >= source.orders.length;
  const sources = document?.sources;
  if (
    !sheet ||
    document.v !== variant ||
    sheet.uid !== uid ||
    sheet.w !== target.w ||
    sheet.h !== target.h ||
    slots.length !== parts.length ||
    sheet.items.length !== parts.length ||
    shared !== !!sources ||
    (shared && sources.length !== book.parts.length)
  )
    return result;
  const expanded = source.orders.map((order) =>
    order.details.flatMap((row) => Array.from({ length: row.n }, (_, offset) => ({ row, offset })))
  );
  const seen = new Set<number>();
  const labels = [];
  for (const [k, { i, source: key }] of slots.entries()) {
    const slot = sheet.items[k];
    const item = target.items[k];
    if (
      seen.has(i) ||
      !book.parts[i] ||
      slot.i !== i ||
      slot.x !== item.x ||
      slot.y !== item.y ||
      slot.r !== item.r ||
      (sources?.[i] ?? null) !== key
    )
      return result;
    seen.add(i);
    const [order, version, position] = shared ? key.split(':').map(Number) : [doc, variant, i];
    const instance = expanded[order]?.[position];
    const origin = docs[order]?.vs[version - 1];
    if (!instance || !origin?.parts[position] || docs[order].sources) return result;
    const { row, offset } = instance;
    if ((keys[row.id]?.[offset] ?? row.id) !== item.key) return result;
    const prefix = shared ? source.orders[order].name + '/' : '';
    const number = String(row.pos).padStart(2, '0') + (row.n > 1 ? '.' + (offset + 1) : '');
    const collision = sources?.some((s) => s !== key && s.startsWith(order + ':') && s.endsWith(':' + position));
    labels.push(prefix + number + (collision ? ' · ' + variantLabel(docs[order].vs, version) : ''));
  }
  parts.forEach((part, i) => (part.label = labels[i]));
  result.sheetLabel = sheet.label + ' · ' + variantLabel(document.vs, variant);
  return result;
}

export function labelMotion(m: SheetMotion, sheet: ReturnType<typeof motionLabels>): MotionPreview {
  // cad-sheet-export returns placements.map in request order, with Y measured from the bottom.
  if (
    m.w !== sheet.w ||
    m.h !== sheet.h ||
    m.parts.length !== sheet.parts.length ||
    sheet.parts.some(({ x, y, w, h, t }, i) => {
      const p = m.parts[i];
      return t !== m.t || x !== p.x || y !== p.y || w !== p.w || h !== p.h;
    }) ||
    m.passes.some((p) => !m.parts[p.part]) ||
    m.issues.some(
      (q) =>
        !m.parts[q.part] ||
        (q.other != null && !m.parts[q.other]) ||
        (q.index != null && m.passes[q.index]?.part !== q.part)
    )
  )
    throw Error('Inconsistent motion response');
  return {
    ...m,
    sheetLabel: sheet.sheetLabel,
    parts: m.parts.map((p, i) => ({ ...p, label: sheet.parts[i].label })),
  };
}
