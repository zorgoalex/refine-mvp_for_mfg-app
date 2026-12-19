import { z } from 'zod';

const rate = z.number().int().min(1).max(99999);
const dim = z.number().positive().max(20000);
const index = z.number().int().min(0).max(149);
const slot = z.number().int().min(1).max(12);
const issue = z
  .object({
    code: z.enum([
      'precision',
      'size',
      'length',
      'corners',
      'empty',
      'island',
      'shape',
      'profile',
      'handle',
      'stockEdge',
      'overlap',
      'edge',
      'stock',
      'zones',
      'post',
      'recipe',
    ]),
    part: index,
    other: index.nullable(),
    index: z.number().int().nonnegative().nullable(),
    warning: z.boolean(),
  })
  .strict();
const point = z.number().min(-100000).max(100000);
export const motionResult = z
  .object({
    w: dim,
    h: dim,
    t: dim,
    safeZ: dim,
    tools: z
      .array(
        z
          .object({
            slot,
            cam_diameter_mm: dim,
            physical_diameter_mm: dim,
            length: dim.nullable(),
            rpm: rate,
            feed: rate,
            plunge: rate,
          })
          .strict()
      )
      .max(12),
    issues: z.array(issue).max(500),
    passes: z
      .array(
        z
          .object({
            part: index,
            slot,
            depth: dim,
            radius: dim,
            estimated: z.boolean(),
            kind: z.enum(['outline', 'mill', 'pocket', 'window']),
            line: z.number().int().positive().optional(),
            points: z
              .array(z.tuple([point, point]))
              .min(2)
              .max(5000),
          })
          .strict()
      )
      .max(3500),
    text: z.string().min(1).max(6000000).nullable(),
  })
  .strict()
  .refine((m) => {
    if (m.passes.reduce((n, p) => n + p.points.length, 0) > 80000) return false;
    const slots = new Set(m.tools.map((t) => t.slot));
    if (slots.size !== m.tools.length || m.passes.some((p) => !slots.has(p.slot))) return false;
    if (
      m.issues.some(
        (e) =>
          e.warning !== (e.code === 'zones' || e.code === 'corners') ||
          (e.index !== null && m.passes[e.index]?.part !== e.part)
      )
    )
      return false;
    if (m.issues.some((e) => !e.warning)) return m.text === null;
    if (
      !m.text ||
      !m.passes.length ||
      !m.text.startsWith('G90  G54\r\n') ||
      !m.text.endsWith('M5\r\nM30\r\n') ||
      /[^A-Z0-9 .\r\n-]/.test(m.text)
    )
      return false;
    const lines = m.text.split('\r\n');
    return m.passes.every((p) => p.line && lines[p.line - 1]?.startsWith('G1 Z-' + p.depth.toFixed(4) + ' '));
  });
export type MotionResult = z.infer<typeof motionResult>;
// The frontend compiles without strictNullChecks, where Zod tuple inference
// widens the two validated coordinates to optional variadic elements.
type SheetPass = Omit<MotionResult['passes'][number], 'points'> & { points: [number, number][] };
export type SheetMotion = Omit<MotionResult, 'passes'> & {
  passes: SheetPass[];
  material: string;
  parts: Array<{ label: string; x: number; y: number; w: number; h: number }>;
};
