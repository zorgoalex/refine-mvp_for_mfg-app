import { createHash } from 'node:crypto';
import { z } from 'zod';

/**
 * Events of the label print agent (the saw centre computer). The whole event is stored as received; this is only
 * what ERP relies on, so unknown fields are allowed everywhere — the agent adds fields without a new contract
 * version — and only the fields ERP reads are checked.
 */
export const LABEL_PRINT_EVENT_TYPES = ['label_printed', 'job_without_label', 'label_opened_not_printed', 'print_error', 'shift_closed'] as const;
export type LabelPrintEventType = (typeof LABEL_PRINT_EVENT_TYPES)[number];

export const LABEL_PRINT_BATCH_MAX = 100;

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SHA256_PATTERN = /^[0-9a-f]{64}$/i;
/** ISO 8601 with a zone: the agent's clock zone must never be guessed. */
export const instant = z.string().max(64).refine(
  (value) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/.test(value) && !Number.isNaN(Date.parse(value)),
  'ISO 8601 date-time with a zone');
const text = (max: number) => z.string().max(max);
const int = z.number().int();
/** Windows print job ids are small; the cap keeps any value inside a bigint column and a safe JS integer. */
const jobId = int.nonnegative().max(1_000_000_000_000);

const common = { eventId: z.string().regex(UUID_PATTERN), occurredAt: instant };

const labelPrinted = z.object({
  ...common,
  type: z.literal('label_printed'),
  printedAt: instant,
  orderFolder: text(400).min(1),
  mapFolder: text(400).min(1),
  labelNo: int.min(1).max(100_000),
  printJobId: jobId.nullish(),
  printer: text(200).nullish(),
  reprintNo: int.nonnegative().max(100_000).nullish(),
  xbirFileName: text(400).nullish(),
  xbirSha256: z.string().regex(SHA256_PATTERN).nullish(),
  part: z.object({ partGuid: text(100).nullish() }).passthrough().nullish(),
}).passthrough();

const jobWithoutLabel = z.object({
  ...common, type: z.literal('job_without_label'),
  printJobId: jobId.nullish(), printer: text(200).nullish(),
}).passthrough();

const openedNotPrinted = z.object({
  ...common, type: z.literal('label_opened_not_printed'),
  orderFolder: text(400).nullish(), mapFolder: text(400).nullish(), labelNo: int.min(1).max(100_000).nullish(),
}).passthrough();

const printError = z.object({
  ...common, type: z.literal('print_error'),
  printer: text(200).nullish(), relatedPrintJobId: jobId.nullish(),
}).passthrough();

const shiftClosed = z.object({ ...common, type: z.literal('shift_closed') }).passthrough();

const eventSchema = z.discriminatedUnion('type', [labelPrinted, jobWithoutLabel, openedNotPrinted, printError, shiftClosed]);

export interface ParsedLabelPrintEvent {
  eventId: string;
  type: LabelPrintEventType;
  occurredAt: Date;
  /** SHA-256 of the canonical JSON of the event as it was sent. */
  payloadSha256: string;
  payload: Record<string, unknown>;
  printJobId: number | null;
  printer: string | null;
  orderFolder: string | null;
  mapFolder: string | null;
  labelNo: number | null;
  partGuid: string | null;
  reprintNo: number | null;
  xbirFileName: string | null;
  xbirSha256: string | null;
}

export type LabelPrintEventResult =
  | { ok: true; event: ParsedLabelPrintEvent }
  | { ok: false; eventId: string | null; field: string; message: string };

/** JSON with the keys of every object sorted: the same content gives the same bytes whatever the key order. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter((entry) => entry[1] !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export const payloadHash = (value: unknown): string => createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');

/** Deeper nesting than any real event has; also keeps the recursive walks below far from the stack limit. */
const MAX_EVENT_DEPTH = 16;

// eslint-disable-next-line no-control-regex
const NUL = /\u0000/;
/** A high surrogate not followed by a low one, or a low one not preceded by a high one. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const storableText = (value: string): boolean => !NUL.test(value) && !LONE_SURROGATE.test(value);

/**
 * Why PostgreSQL would refuse the value as jsonb, or null. jsonb holds neither U+0000 nor an unpaired surrogate
 * (valid JSON can carry both as escapes), in a string or in a key; text columns refuse the same.
 */
export function unstorableReason(value: unknown, depth: number): string | null {
  if (typeof value === 'string') return storableText(value) ? null : 'Строка содержит нулевой символ или непарный суррогат';
  if (value === null || typeof value !== 'object') return null;
  if (depth >= MAX_EVENT_DEPTH) return 'Слишком глубокая вложенность';
  if (Array.isArray(value)) {
    for (const item of value) {
      const reason = unstorableReason(item, depth + 1);
      if (reason !== null) return reason;
    }
    return null;
  }
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (!storableText(key)) return 'Имя поля содержит нулевой символ или непарный суррогат';
    const reason = unstorableReason(item, depth + 1);
    if (reason !== null) return reason;
  }
  return null;
}

const stringOrNull = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);
const numberOrNull = (value: unknown): number | null => (typeof value === 'number' && Number.isSafeInteger(value) ? value : null);

/**
 * One event of a batch. A bad event is refused on its own (the rest of the batch is stored); the id is returned
 * whenever it can be read, so the agent knows which event to take out of its queue.
 */
export function parseLabelPrintEvent(raw: unknown): LabelPrintEventResult {
  const rawId = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>).eventId : undefined;
  const eventId = typeof rawId === 'string' && UUID_PATTERN.test(rawId) ? rawId.toLowerCase() : null;
  // The event is stored whole in a jsonb column. What jsonb cannot hold must refuse this one event here: a
  // failed INSERT would roll the whole batch back, and the agent would send the same batch again for ever.
  const unstorable = unstorableReason(raw, 0);
  if (unstorable !== null) return { ok: false, eventId, field: 'event', message: unstorable };
  const parsed = eventSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, eventId, field: issue?.path.join('.') || 'event', message: issue?.message ?? 'Событие не по схеме' };
  }
  const data = parsed.data;
  // Only what the schema of this very type has checked reaches the typed columns. A field another type would
  // carry (a `labelNo` inside `shift_closed`) stays in the stored payload: unchecked, it could break a column
  // type or a constraint and fail the whole batch on every retry.
  const columns = {
    printJobId: null as number | null, printer: null as string | null, orderFolder: null as string | null,
    mapFolder: null as string | null, labelNo: null as number | null, partGuid: null as string | null,
    reprintNo: null as number | null, xbirFileName: null as string | null, xbirSha256: null as string | null,
  };
  if (data.type === 'label_printed') {
    const partGuid = stringOrNull(data.part?.partGuid);
    const xbirSha256 = stringOrNull(data.xbirSha256);
    Object.assign(columns, {
      printJobId: numberOrNull(data.printJobId), printer: stringOrNull(data.printer),
      orderFolder: data.orderFolder, mapFolder: data.mapFolder, labelNo: data.labelNo,
      // A GUID the agent could not read is not a reason to lose the print: the label is kept without it.
      partGuid: partGuid !== null && UUID_PATTERN.test(partGuid) ? partGuid.toLowerCase() : null,
      reprintNo: numberOrNull(data.reprintNo), xbirFileName: stringOrNull(data.xbirFileName),
      xbirSha256: xbirSha256 !== null ? xbirSha256.toLowerCase() : null,
    });
  } else if (data.type === 'job_without_label') {
    Object.assign(columns, { printJobId: numberOrNull(data.printJobId), printer: stringOrNull(data.printer) });
  } else if (data.type === 'label_opened_not_printed') {
    Object.assign(columns, { orderFolder: stringOrNull(data.orderFolder), mapFolder: stringOrNull(data.mapFolder), labelNo: numberOrNull(data.labelNo) });
  } else if (data.type === 'print_error') {
    Object.assign(columns, { printJobId: numberOrNull(data.relatedPrintJobId), printer: stringOrNull(data.printer) });
  }
  return {
    ok: true,
    event: {
      eventId: data.eventId.toLowerCase(),
      type: data.type,
      occurredAt: new Date(data.occurredAt),
      payloadSha256: payloadHash(raw),
      payload: raw as Record<string, unknown>,
      ...columns,
    },
  };
}

/**
 * Settings a station hands to its agent, in the shape the agent reads (its protocol, version 2). A part that is
 * left out stays as it is set locally on the machine's computer. Unknown keys are refused: nothing the agent does
 * not read is ever sent to it.
 */
export const stationConfigSchema = z.object({
  /** Folders of the order folders on the machine's computer (`U:\УП\PC.KDT`). */
  watch: z.object({ orderFolders: z.array(z.string().trim().min(1).max(400)).min(1).max(10) }).strict().optional(),
  /** The daily totals file the agent writes on the machine's computer. */
  dailyExport: z.object({
    enabled: z.boolean().optional(),
    folder: z.string().trim().min(1).max(400).optional(),
    /** How often the file is rewritten, `HH:MM:SS`. */
    interval: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/).optional(),
    includeDetails: z.boolean().optional(),
  }).strict().optional(),
  /** Minutes without a print after which the agent closes the shift. */
  shift: z.object({ idleCloseMinutes: z.number().int().min(5).max(1440) }).strict().optional(),
}).strict();
export type StationConfig = z.infer<typeof stationConfigSchema>;

/** Seconds without a heartbeat after which the station is shown as «не на связи» (the agent beats once a minute). */
export const STATION_OFFLINE_AFTER_SECONDS = 180;

export function isStationOffline(lastHeartbeatAt: Date | string | null, now: Date): boolean {
  if (lastHeartbeatAt === null) return true;
  return now.getTime() - new Date(lastHeartbeatAt).getTime() > STATION_OFFLINE_AFTER_SECONDS * 1000;
}
