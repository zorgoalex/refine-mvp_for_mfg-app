import { z } from 'zod';
import { humanName } from './human-name-schema';
import { cadRecipeSchema } from './cad-api';

const id = z.number().int().positive();
const index = z.number().int().nonnegative();
const unique = (values: (string | number)[]) => new Set(values).size === values.length;
const mm = z.number().min(0).max(10000);
const size = z.number().positive().max(100000);
const quality = z.enum(['fast', 'balanced', 'quality']);
export const sheetOptions = z
  .object({
    kerf_mm: mm,
    spacing_mm: mm,
    trim_mm: z.object({ left: mm, right: mm, top: mm, bottom: mm }).strict(),
    layout_mode: z.enum(['guillotine', 'nested', 'vacuum_table']),
    objective: z.enum(['min_sheets', 'min_waste']),
    turn: z.boolean().optional(),
    vacuum: z
      .object({
        direction: z.enum(['optimal', 'width', 'height']).optional(),
        algorithm: z.enum(['standard', 'min_film']).optional(),
      })
      .strict()
      .optional(),
    restarts: z.number().nonnegative().optional(),
    time_limit_ms: z.number().nonnegative().optional(),
    seed: z.number().int().optional(),
    ga_profile: quality.optional(),
    sla_profile: quality.optional(),
    retry_strategy: z.enum(['smart', 'disabled']).optional(),
    engine: z.enum(['ga', 'heuristic']).optional(),
    cut_quality: z.enum(['fast', 'balanced', 'max']).optional(),
    group_shift: z
      .object({
        enabled: z.boolean().optional(),
        max_passes: index.max(100).optional(),
        min_shift_mm: mm.optional(),
        debug_artifacts: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
const config = z
  .object({
    w: size,
    h: size,
    profile: index,
    options: sheetOptions,
    g: z.number().min(0).max(20000),
    b: mm,
    right: mm,
    top: mm,
    bottom: mm,
    turn: z.boolean(),
    swapped: z.boolean(),
  })
  .strict();
const coord = z.number().min(-10000000).max(10000000);
const slot = z.object({ i: index, x: coord, y: coord, r: z.boolean(), gid: id.optional() }).strict();
const page = config
  .extend({
    uid: z.number().int().min(-1),
    kind: z.enum(['sheet', 'work', 'alt']),
    label: humanName(48),
    hidden: z.boolean(),
    parent: id.optional(),
    items: z.array(slot).max(1000),
    layout: z.array(slot).max(1000),
  })
  .strict();
const part = z
  .object({
    k: index.max(7),
    m: mm.max(100),
    note: z.string().max(400).optional(),
    surface: z
      .object({
        f: index.max(11),
        color: z.string().regex(/^#[\da-fA-F]{6}$/),
        t: z.number().positive().max(1000),
        texture: index.max(3),
      })
      .strict(),
  })
  .strict();
const variant = z
  .object({
    title: humanName(100),
    serial: index,
    cfg: config,
    parts: z.array(part).min(1).max(1000),
    pages: z.array(page).max(200),
    groupSerial: index,
    groups: z.array(z.object({ id, fold: z.boolean(), parts: z.array(slot).min(2).max(1000) }).strict()).max(500),
  })
  .strict();
const refs = z
  .array(z.string().regex(/^(0|[1-9]\d?):[1-9]\d{0,2}:(0|[1-9]\d{0,2})$/))
  .max(1000)
  .refine(unique);
export const sheetStateSchema = z
  .object({
    format: z.literal(1),
    o: index,
    pen: z.number().min(0.35).max(4),
    last: index,
    presets: z.array(sheetOptions).min(1).max(100),
    checked: refs,
    showAll: z.boolean(),
    docs: z
      .array(z.object({ v: id, sources: refs.optional(), vs: z.array(variant).min(1).max(100) }).strict())
      .min(1)
      .max(225),
  })
  .strict();
export const prepareSheets = z.object({ orderIds: z.array(id).min(1).max(25).refine(unique) }).strict();
const sourceHash = z.string().regex(/^[0-9a-f]{64}$/);
export const saveSheets = prepareSheets
  .extend({ id: z.string().uuid().optional(), name: humanName(100), sourceHash, revision: index, state: sheetStateSchema })
  .strict()
  .refine((body) => Boolean(body.id) === body.revision > 0);
const detailIds = z
  .array(
    z
      .number()
      .int()
      .min(-1000)
      .refine((n) => n !== 0)
  )
  .min(1)
  .max(20)
  .refine(unique);
export const previewSheets = z.union([
  z.object({ planId: z.string().uuid(), detailIds }).strict(),
  prepareSheets.extend({ sourceHash, detailIds }).strict(),
]);
const drawingKey = z.number().int().min(-1000).refine(n => n !== 0);
export const drawingTarget = z.union([
  z.object({ key: drawingKey }).strict(),
  z.object({
    w: size, h: size,
    items: z.array(z.object({ key: drawingKey, x: coord, y: coord, r: z.boolean() }).strict()).min(1).max(1000),
  }).strict(),
]);
const formats = z.object({ format: z.enum(['svg', 'flat', 'tools', 'motion']), target: drawingTarget }).strict();
const validScope = (options: z.infer<typeof formats>) => options.format !== 'motion' || 'items' in options.target;
export const drawingOptions = formats.refine(validScope);
export const exportDrawing = prepareSheets.extend({ sourceHash, ...formats.shape }).strict().refine(validScope);
export type DrawingRequest = z.infer<typeof exportDrawing>;
export type DrawingFile = { name: string; text: string };

const manualLevel = z.enum(['base', 'material', 'size', 'position', 'instance']);
export const bindingTarget = z
  .object({ orderId: id, detailId: id, sourceHash, level: manualLevel, ordinal: index.max(1000) })
  .strict();
export const bindSheet = bindingTarget
  .extend({
    choice: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('reset') }).strict(),
      z
        .object({
          kind: z.literal('catalog'),
          code: z.string().min(1).max(80),
          version: z.string().min(1).max(40),
          snapshot: z.string().min(1).max(256),
        })
        .strict(),
      z
        .object({ kind: z.literal('variant'), variantId: z.string().uuid(), revision: id, groupId: z.string().uuid() })
        .strict(),
    ]),
  })
  .strict();
export type BindingTarget = z.infer<typeof bindingTarget>;
export type SheetBindingCommand = z.infer<typeof bindSheet>;
export const sheetLayer = z.object({
  level: z.enum(['base', 'material', 'size', 'archive', 'position', 'instance']),
  ordinal: index.max(1000),
  revision: id,
  recipe: cadRecipeSchema.nullable(),
  title: z.string(),
});
export type SheetLayer = z.infer<typeof sheetLayer>;
export const sheetRow = z.object({
  id,
  pos: id,
  n: id,
  w: size,
  h: size,
  stock: id,
  material: z.string().min(1),
  t: size.max(1000),
  sheetW: size.nullable(),
  sheetH: size.nullable(),
  texture: z.string().nullable(),
  film: z.string(),
  filmId: id.nullable(),
  textured: z.boolean(),
  edge: z.string(),
  milling: z.string(),
  millingId: id.nullable(),
  recipe: cadRecipeSchema.nullable(),
  bindings: z.array(sheetLayer).max(1005).nullish(),
});
export type SheetOrder = { id: number; name: string; details: Array<z.infer<typeof sheetRow> & { locked: boolean }> };
export type SheetSource = {
  orders: SheetOrder[];
  profiles: Array<{ name: string; params: z.infer<typeof sheetOptions> }>;
  grain: Record<'plain' | 'textured', { rotation: string; pattern_direction: string }>;
};
export type SheetState = z.infer<typeof sheetStateSchema>;
export type SheetSave = z.infer<typeof saveSheets>;
export type SheetPreview = z.infer<typeof previewSheets>;
export type SheetAck = { id: string; name: string; revision: number };
export type SheetProject = {
  bindingHash?: string;
  bindingAccess?: { individual: boolean; shared: boolean };
  source: SheetSource;
  sourceHash: string;
  plan?: SheetAck;
  state?: SheetState;
  stale?: boolean;
};
type SheetPoint = { x: number; y: number };
export type SheetCut = {
  quality: 'exact' | 'estimated' | 'area';
  radius: number;
  depth?: number;
  slot?: number;
  tolerance: number;
  axis?: SheetPoint[];
};
export type SheetGeometry = Record<number, { closed: boolean; points: SheetPoint[]; cut?: SheetCut }[]>;
