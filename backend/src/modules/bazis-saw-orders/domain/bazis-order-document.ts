import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { z } from 'zod';
import { BAZIS_REVISION_MAX_UNCOMPRESSED_BYTES } from '../bazis-saw-runtime-config.service';

/**
 * What ERP reads from a `bazis-order/v1` document on intake. The whole document is stored as received; this is
 * only the part the first screen and the 1C match need, so unknown fields are allowed everywhere (the agent adds
 * fields without a new contract version) and only the fields ERP relies on are checked.
 */
const text = (max: number) => z.string().max(max);
const optionalNumber = z.number().finite().nullish();

const materialSchema = z.object({
  materialKey: text(400).min(1),
  name: text(400).nullish(),
  article: text(200).nullish(),
  thickness: optionalNumber,
  sheetLength: optionalNumber,
  sheetWidth: optionalNumber,
  sheetsUsed: z.number().int().nonnegative().nullish(),
  sheetsAreaM2: optionalNumber,
  partsAreaM2: optionalNumber,
  wastePercent: optionalNumber,
  cutLengthM: optionalNumber,
  partCount: z.number().int().nonnegative().nullish(),
  pieceCount: z.number().int().nonnegative().nullish(),
  /** Set when the material folder holds several cuttings: each cutting is its own material then. */
  cuttingVariant: z.object({
    folder: text(400).min(1),
    sourceFile: text(1000).nullish(),
    modifiedUtc: text(100).nullish(),
  }).passthrough().nullish(),
}).passthrough();

const documentSchema = z.object({
  schema: z.literal('bazis-order/v1'),
  orderKey: text(400).min(1),
  header: z.object({
    bazisOrderNumber: text(400).nullish(),
    orderNumberBase: text(400).nullish(),
    orderNumberSuffix: text(400).nullish(),
    orderNumberPrefix: text(100).nullish(),
    orderNumberDigits: text(40).nullish(),
    sourceFilesModifiedMinUtc: z.string().nullish(),
    sourceFilesModifiedMaxUtc: z.string().nullish(),
    partFingerprint: z.string().regex(/^[0-9a-f]{64}$/).nullish(),
  }).passthrough(),
  materials: z.array(materialSchema).max(200),
  totals: z.record(z.string(), z.unknown()).nullish(),
  warnings: z.array(z.object({ code: z.string().max(100) }).passthrough()).max(5000).nullish(),
}).passthrough();

export type BazisOrderMaterial = z.infer<typeof materialSchema>;

export interface ParsedBazisOrder {
  orderKey: string;
  bazisOrderNumber: string | null;
  orderNumberBase: string | null;
  orderNumberSuffix: string | null;
  /** Normalized series typed in the folder name: lower case, no spaces or punctuation ('бр', ''). */
  numberPrefix: string;
  numberValue: number | null;
  partFingerprint: string | null;
  /** Earliest modification time of the source files, when the agent sends it. */
  filesModifiedMin: Date | null;
  totals: Record<string, unknown>;
  materials: BazisOrderMaterial[];
}

export class BazisOrderInvalid extends Error {
  constructor(readonly fields: string[], message = 'Документ заказа не соответствует схеме bazis-order/v1') {
    super(message);
    this.name = 'BazisOrderInvalid';
  }
}

export class BazisChecksumMismatch extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BazisChecksumMismatch';
  }
}

export const sha256Hex = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/**
 * Verifies the two checksums of the contract and returns the canonical JSON bytes. `X-Content-SHA256` is over the
 * compressed body, `X-Revision-Hash` over the unpacked bytes. Inflation stops at the limit, so a small body cannot
 * unpack into gigabytes.
 */
export function unpackRevisionBody(
  compressed: Buffer,
  headers: { contentSha256: string | undefined; revisionHash: string | undefined },
): { json: Buffer; contentSha256: string; revisionHash: string } {
  const contentSha256 = sha256Hex(compressed);
  if (!headers.contentSha256 || headers.contentSha256.toLowerCase() !== contentSha256) {
    throw new BazisChecksumMismatch('X-Content-SHA256 не совпадает с телом запроса');
  }
  let json: Buffer;
  try {
    json = gunzipSync(compressed, { maxOutputLength: BAZIS_REVISION_MAX_UNCOMPRESSED_BYTES });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') {
      throw new BazisOrderInvalid(['body'], 'Распакованный документ больше допустимого');
    }
    throw new BazisChecksumMismatch('Тело запроса не распаковывается как gzip');
  }
  const revisionHash = sha256Hex(json);
  if (!headers.revisionHash || headers.revisionHash.toLowerCase() !== revisionHash) {
    throw new BazisChecksumMismatch('X-Revision-Hash не совпадает с распакованным документом');
  }
  return { json, contentSha256, revisionHash };
}

/**
 * The series and the number the 1C match looks for. The new header fields win; without them the pair is cut from
 * `orderNumberBase`, then from the folder name: «БР-121» → 'бр' + 121, «9799» → '' + 9799, «М Рас-9615» → 'мрас'.
 */
export function parseOrderNumber(
  source: { prefix?: string | null; digits?: string | null; base?: string | null; orderKey: string },
): { prefix: string; value: number | null } {
  let prefix = source.prefix ?? null;
  let digits = source.digits ?? null;
  if (digits === null || digits === '') {
    const match = /^(\D*?)[\s\-_.]*(\d+)/.exec(source.base || source.orderKey);
    prefix = match ? match[1]! : '';
    digits = match ? match[2]! : null;
  }
  const value = digits !== null && /^\d{1,15}$/.test(digits) ? Number(digits) : null;
  return { prefix: normalizeSeries(prefix ?? ''), value: value !== null && Number.isSafeInteger(value) ? value : null };
}

/** The same normalization the match applies to the series of a 1C number. */
export function normalizeSeries(value: string): string {
  return value.toLowerCase().replace(/[\s\-_.]+/g, '');
}

export function parseBazisOrder(json: Buffer, orderKeyInPath: string): ParsedBazisOrder {
  let raw: unknown;
  try {
    raw = JSON.parse(json.toString('utf8'));
  } catch {
    throw new BazisOrderInvalid(['body'], 'Документ заказа не является JSON');
  }
  const result = documentSchema.safeParse(raw);
  if (!result.success) {
    throw new BazisOrderInvalid([...new Set(result.error.issues.map((issue) => issue.path.join('.') || 'body'))].slice(0, 20));
  }
  const doc = result.data;
  if (doc.orderKey !== orderKeyInPath) {
    throw new BazisOrderInvalid(['orderKey'], 'orderKey в документе не совпадает с ключом в адресе');
  }
  const keys = new Set<string>();
  for (const material of doc.materials) {
    if (keys.has(material.materialKey)) throw new BazisOrderInvalid(['materials.materialKey'], 'Повторяется папка материала');
    keys.add(material.materialKey);
  }
  const number = parseOrderNumber({
    prefix: doc.header.orderNumberPrefix, digits: doc.header.orderNumberDigits,
    base: doc.header.orderNumberBase, orderKey: doc.orderKey,
  });
  // A part without a GUID makes the set-of-parts hash unreliable (the agent says so with this warning): such an
  // order is never paired with a copy automatically.
  const fingerprintReliable = !(doc.warnings ?? []).some((warning) => warning.code === 'PART_WITHOUT_GUID');
  const modifiedMin = doc.header.sourceFilesModifiedMinUtc ? new Date(doc.header.sourceFilesModifiedMinUtc) : null;
  return {
    orderKey: doc.orderKey,
    bazisOrderNumber: doc.header.bazisOrderNumber ?? null,
    orderNumberBase: doc.header.orderNumberBase ?? null,
    orderNumberSuffix: doc.header.orderNumberSuffix ?? null,
    numberPrefix: number.prefix,
    numberValue: number.value,
    partFingerprint: fingerprintReliable ? doc.header.partFingerprint ?? null : null,
    filesModifiedMin: modifiedMin && !Number.isNaN(modifiedMin.getTime()) ? modifiedMin : null,
    totals: doc.totals ?? {},
    materials: doc.materials,
  };
}
