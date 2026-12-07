import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip, gunzipSync } from 'node:zlib';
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
  /** The cutting files of the folder with their hashes, each with the material it belongs to. */
  xbirFiles: BazisXbirFile[];
}

/** A cutting file (`.xbir`) of the folder: the label print agent names a printed label by the hash of this file. */
export interface BazisXbirFile {
  relativePath: string; sha256: string; materialKey: string | null;
  /**
   * Numbers of the labels of the PARTS cut from this file (`parts[].placements[].label` of its material), sorted.
   * Offcuts are numbered in the same sequence, so a label of the file that is not here is an offcut. Empty — the
   * document names no label of this material.
   */
  partLabels: number[];
}

const gunzipAsync = promisify(gunzip);
const MAX_XBIR_FILES = 2000;
const MAX_PART_LABELS = 20_000;
const MAX_LABEL_NUMBER = 1_000_000;

/**
 * Label numbers of the parts by the material they are cut from; read loosely, what is not a label is skipped.
 * A material gets no numbers at all («unknown») when the set would be incomplete: a part of it has fewer numbers
 * than pieces (or no placements), or there are more numbers than the limit. A reader takes a printed label outside
 * the set for an offcut, so a partial set would lose real parts.
 */
function partLabelsByMaterial(parts: unknown): Map<string, number[]> {
  const sets = new Map<string, Set<number> | null>();
  for (const part of Array.isArray(parts) ? parts : []) {
    if (typeof part !== 'object' || part === null) continue;
    const { materialKey, placements, quantity } = part as { materialKey?: unknown; placements?: unknown; quantity?: unknown };
    if (typeof materialKey !== 'string') continue;
    let set = sets.get(materialKey);
    if (set === null) continue;
    const own = new Set<number>();
    for (const placement of Array.isArray(placements) ? placements : []) {
      const label = typeof placement === 'object' && placement !== null ? (placement as { label?: unknown }).label : null;
      if (typeof label === 'number' && Number.isInteger(label) && label >= 1 && label <= MAX_LABEL_NUMBER) own.add(label);
      if (own.size > MAX_PART_LABELS) break;
    }
    const pieces = typeof quantity === 'number' && Number.isFinite(quantity) && quantity > 1 ? quantity : 1;
    if (own.size < pieces) { sets.set(materialKey, null); continue; }
    if (!set) { set = new Set(); sets.set(materialKey, set); }
    for (const label of own) set.add(label);
    if (set.size > MAX_PART_LABELS) sets.set(materialKey, null);
  }
  return new Map([...sets].map(([key, set]) => [key, set === null ? [] : [...set].sort((a, b) => a - b)]));
}
const normalizePath = (value: string): string => value.replaceAll('\\', '/').replace(/^\/+/, '');

/**
 * The `.xbir` files of `sourceFiles[]` with the material each one belongs to. A material folder with one cutting is
 * the folder `materialKey`; a cutting of a folder with several ones names its own file (`cuttingVariant`). The list
 * is an addition of the agent, not a part of the contract checked on intake: entries that cannot be read are skipped.
 * `parts` gives every file the label numbers of the parts of its material.
 */
export function xbirFilesOf(sourceFiles: unknown, materialList: unknown, parts?: unknown): BazisXbirFile[] {
  if (!Array.isArray(sourceFiles)) return [];
  const labels = partLabelsByMaterial(parts);
  // Read loosely: the same function serves a document just checked on intake and one stored long ago.
  const materials = (Array.isArray(materialList) ? materialList : []).filter((item): item is { materialKey: string;
    cuttingVariant?: { folder?: unknown; sourceFile?: unknown } | null } => typeof item === 'object' && item !== null
      && typeof (item as { materialKey?: unknown }).materialKey === 'string');
  const byFile = new Map<string, string>();
  const byFolder = new Map<string, string>();
  for (const material of materials) {
    const variant = material.cuttingVariant;
    // The agent writes the file with its folder («Папка/файл.xbir»); a bare file name is accepted too.
    if (variant && typeof variant.sourceFile === 'string' && variant.sourceFile) {
      const file = normalizePath(variant.sourceFile).toLowerCase();
      byFile.set(file, material.materialKey);
      if (!file.includes('/') && typeof variant.folder === 'string') byFile.set(`${variant.folder}/${file}`.toLowerCase(), material.materialKey);
    }
    else if (!variant) byFolder.set(material.materialKey.toLowerCase(), material.materialKey);
  }
  const found = new Map<string, BazisXbirFile>();
  for (const entry of sourceFiles) {
    if (found.size >= MAX_XBIR_FILES) break;
    if (typeof entry !== 'object' || entry === null) continue;
    const { relativePath, sha256 } = entry as { relativePath?: unknown; sha256?: unknown };
    if (typeof relativePath !== 'string' || typeof sha256 !== 'string') continue;
    const path = normalizePath(relativePath);
    if (!path || path.length > 1500 || !/\.xbir$/i.test(path) || !/^[0-9a-fA-F]{64}$/.test(sha256)) continue;
    const slash = path.lastIndexOf('/');
    const folder = slash < 0 ? '' : path.slice(0, slash);
    const materialKey = byFile.get(path.toLowerCase()) ?? byFolder.get(folder.toLowerCase()) ?? null;
    if (!found.has(path)) found.set(path, { relativePath: path, sha256: sha256.toLowerCase(), materialKey,
      partLabels: materialKey === null ? [] : labels.get(materialKey) ?? [] });
  }
  return [...found.values()];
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
    xbirFiles: xbirFilesOf((doc as { sourceFiles?: unknown }).sourceFiles, doc.materials, (doc as { parts?: unknown }).parts),
  };
}

/**
 * The cutting files of a document stored earlier (gzip of the JSON); an unreadable body gives no files. Unpacked
 * asynchronously: this runs in the background of a serving process.
 */
export async function xbirFilesOfStoredBody(bodyGzip: Buffer): Promise<BazisXbirFile[]> {
  try {
    const json = await gunzipAsync(bodyGzip, { maxOutputLength: BAZIS_REVISION_MAX_UNCOMPRESSED_BYTES });
    const doc = JSON.parse(json.toString('utf8')) as { sourceFiles?: unknown; materials?: unknown; parts?: unknown } | null;
    return doc && typeof doc === 'object' ? xbirFilesOf(doc.sourceFiles, doc.materials, doc.parts) : [];
  } catch {
    return [];
  }
}
