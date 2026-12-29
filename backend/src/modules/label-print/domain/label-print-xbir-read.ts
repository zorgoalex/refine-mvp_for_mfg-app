import { z } from 'zod';
import { UUID_PATTERN, instant, payloadHash, SHA256_PATTERN, unstorableReason } from './label-print-event';

/**
 * `xbir_read`: a snapshot of a whole order folder of the saw centre — every map subfolder and the label numbers of its
 * `.xbir` sheet. It replaces the previous snapshot of the folder entirely, so a partly delivered order cannot look
 * finished. It is not a print event: it has its own table and is never in the journal or the daily totals.
 */
export const XBIR_READ_TYPE = 'xbir_read';
/** Sent with every answer to `GET configuration`: the utility sends `xbir_read` only while it sees it. */
export const ACCEPTED_EVENTS_HEADER = 'X-Accepted-Events';

export const XBIR_READ_MAPS_MAX = 500;
export const XBIR_READ_MAP_LABELS_MAX = 5000;
export const XBIR_READ_LABELS_MAX = 20_000;

const folder = z.string().min(1).max(400);

const sheet = z.object({
  fileName: z.string().max(400).nullish(),
  sha256: z.string().regex(SHA256_PATTERN),
  modifiedAt: instant.nullish(),
  labelNos: z.array(z.number().int().min(1).max(100_000)).min(1).max(XBIR_READ_MAP_LABELS_MAX)
    .refine((labels) => new Set(labels).size === labels.length, 'Номера бирок повторяются'),
}).passthrough();

const schema = z.object({
  type: z.literal(XBIR_READ_TYPE),
  eventId: z.string().regex(UUID_PATTERN),
  occurredAt: instant,
  orderFolder: folder,
  maps: z.array(z.object({ mapFolder: folder, xbir: sheet.nullish() }).passthrough()).max(XBIR_READ_MAPS_MAX)
    .refine((maps) => new Set(maps.map((map) => map.mapFolder)).size === maps.length, 'Папки карт повторяются')
    .refine((maps) => maps.reduce((sum, map) => sum + (map.xbir?.labelNos.length ?? 0), 0) <= XBIR_READ_LABELS_MAX, 'Слишком много номеров бирок'),
  ambiguous: z.boolean().nullish(),
}).passthrough().refine((read) => !read.ambiguous || read.maps.length === 0, { path: ['maps'], message: 'Для двух папок с одним именем карты не передаются' });

export interface XbirSheet { fileName: string | null; sha256: string; modifiedAt: string | null; labelNos: number[] }
export interface XbirReadMap { mapFolder: string; xbir: XbirSheet | null }

export interface ParsedXbirRead {
  eventId: string;
  occurredAt: Date;
  /** SHA-256 of the canonical JSON of the event as it was sent. */
  payloadSha256: string;
  orderFolder: string;
  maps: XbirReadMap[];
  /** Two folders of the machine have this name: the earlier snapshots are in force no more, and there is none instead. */
  ambiguous: boolean;
}

export type XbirReadResult =
  | { ok: true; read: ParsedXbirRead }
  | { ok: false; eventId: string | null; field: string; message: string };

export const isXbirRead = (raw: unknown): boolean =>
  raw !== null && typeof raw === 'object' && (raw as Record<string, unknown>).type === XBIR_READ_TYPE;

/** Everything a column or jsonb could refuse is refused here: a failed INSERT would roll the whole batch back. */
export function parseXbirRead(raw: unknown): XbirReadResult {
  const rawId = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>).eventId : undefined;
  const eventId = typeof rawId === 'string' && UUID_PATTERN.test(rawId) ? rawId.toLowerCase() : null;
  const unstorable = unstorableReason(raw, 0);
  if (unstorable !== null) return { ok: false, eventId, field: 'event', message: unstorable };
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, eventId, field: issue?.path.join('.') || 'event', message: issue?.message ?? 'Событие не по схеме' };
  }
  const data = parsed.data;
  return {
    ok: true,
    read: {
      eventId: data.eventId.toLowerCase(),
      occurredAt: new Date(data.occurredAt),
      payloadSha256: payloadHash(raw),
      orderFolder: data.orderFolder,
      ambiguous: data.ambiguous === true,
      maps: data.maps.map(({ mapFolder, xbir }) => ({
        mapFolder,
        xbir: xbir ? {
          fileName: xbir.fileName || null, sha256: xbir.sha256.toLowerCase(),
          modifiedAt: xbir.modifiedAt ? new Date(xbir.modifiedAt).toISOString() : null,
          labelNos: [...xbir.labelNos].sort((a, b) => a - b),
        } : null,
      })),
    },
  };
}
