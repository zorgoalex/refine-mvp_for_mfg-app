export interface SvgCutUploadFileNameHints {
  machineName: string | null;
  orderNames: string[];
  materialName: string | null;
}

const SVG_EXTENSION_RE = /\.svg$/i;
const ORDER_NUMBER_RE = /\d{3,8}/g;
// An order name is the whole word around its number, as in part labels: "3160-1", "1604-дубль", not just "3160".
const ORDER_WORD_SEPARATOR_RE = /[\s_,;]+/u;
const ORDER_WORD_EDGE_RE = /^[«"'(\[#№]+|[»"')\],;:.]+$/gu;
const MATERIAL_THICKNESS_RE = /(\d{1,2})\s*(?:m{2}|мм)/i;
const SVG_REWORK_MARKER_RE = /(переделк|peredelk)/iu;
// Only a trailing rework word is removed: "3284-peredelka-2" would otherwise become another order "3284-2".
const SVG_REWORK_WORD_RE = /[\s\-–—]*(?:переделк|peredelk)[^\s\-–—]*$/iu;

export function parseSvgCutUploadFileNameHints(fileName: string): SvgCutUploadFileNameHints {
  const baseName = fileName.split(/[\\/]/).pop()?.replace(SVG_EXTENSION_RE, '').trim() ?? '';
  if (!baseName) {
    return { machineName: null, orderNames: [], materialName: null };
  }

  const underscoreIndex = baseName.indexOf('_');
  const machineName = underscoreIndex > 0 ? baseName.slice(0, underscoreIndex).trim() || null : null;
  const rawOrderSegment = underscoreIndex >= 0 ? baseName.slice(underscoreIndex + 1) : baseName;
  const { orderSegment, materialName } = splitOrderSegmentAndMaterial(rawOrderSegment);
  const orderNames = uniquePreservingOrder(
    orderSegment
      .split('+')
      .flatMap((part) => part.split(ORDER_WORD_SEPARATOR_RE))
      .flatMap(orderNamesFromWord),
  );

  return { machineName, orderNames, materialName };
}

function orderNamesFromWord(word: string): string[] {
  const name = word.replace(ORDER_WORD_EDGE_RE, '');
  if (!/\d{3,}/.test(name)) return [];
  if (/^\d+$/.test(name)) return name.match(ORDER_NUMBER_RE) ?? [];
  return name.length <= 200 ? [name] : [];
}

/** The file name says the cut is a rework: "CNC1_3284-peredelka.svg", "3284 переделка.svg". */
export function svgCutUploadFileNameIsRework(fileName: string): boolean {
  return SVG_REWORK_MARKER_RE.test(fileName);
}

/**
 * Other names to try for a file name word no order is named by, in order: without the rework word
 * ("3284-1-peredelka" → "3284-1"), then its only number ("3284-брак" → "3284").
 */
export function svgCutUploadOrderNameFallbacks(orderName: string): string[] {
  const name = orderName.trim();
  const candidates: string[] = [];
  const withoutRework = name.replace(SVG_REWORK_WORD_RE, '').replace(/^[-–—\s]+|[-–—\s]+$/gu, '');
  if (withoutRework && withoutRework !== name && /\d{3,}/.test(withoutRework)) candidates.push(withoutRework);
  // Whole digit runs only: "123456789-брак" has no order number, not a cut "12345678".
  const numbers = name.match(/\d+/g) ?? [];
  if (numbers.length === 1 && numbers[0] !== name && /^\d{3,8}$/.test(numbers[0])) candidates.push(numbers[0]);
  return uniquePreservingOrder(candidates);
}

function splitOrderSegmentAndMaterial(rawOrderSegment: string): { orderSegment: string; materialName: string | null } {
  const hyphenIndex = rawOrderSegment.lastIndexOf('-');
  if (hyphenIndex < 0) {
    return { orderSegment: rawOrderSegment, materialName: null };
  }
  const suffix = rawOrderSegment.slice(hyphenIndex + 1).trim();
  const materialName = normalizeMaterialSuffix(suffix);
  if (!materialName) {
    return { orderSegment: rawOrderSegment, materialName: null };
  }
  return { orderSegment: rawOrderSegment.slice(0, hyphenIndex), materialName };
}

function normalizeMaterialSuffix(value: string): string | null {
  const normalized = value.trim().toUpperCase().replace(/\s+/g, '');
  if (!normalized) return null;
  const thickness = MATERIAL_THICKNESS_RE.exec(normalized)?.[1] ?? null;
  const thicknessSuffix = thickness ? ` ${Number(thickness)}мм` : '';
  if (/(HDF|ХДФ)/i.test(normalized)) return `ХДФ${thicknessSuffix}`;
  if (/(MDF|МДФ)/i.test(normalized)) return `МДФ${thicknessSuffix || ' 16мм'}`;
  if (/(LDSP|ЛДСП)/i.test(normalized)) return `ЛДСП${thicknessSuffix}`;
  if (/(DSP|ДСП)/i.test(normalized)) return `ДСП${thicknessSuffix}`;
  if (/(DVP|ДВП)/i.test(normalized)) return `ДВП${thicknessSuffix}`;
  if (/(OSB|ОСП)/i.test(normalized)) return `OSB${thicknessSuffix}`;
  if (/(FANERA|ФАНЕРА|PLYWOOD)/i.test(normalized)) return `Фанера${thicknessSuffix}`;
  if (/(ACRYLIC|АКРИЛ)/i.test(normalized)) return `Акрил${thicknessSuffix}`;
  if (/(PLASTIC|ПЛАСТИК)/i.test(normalized)) return `Пластик${thicknessSuffix}`;
  if (thickness) return `МДФ ${Number(thickness)}мм`;
  return null;
}

function uniquePreservingOrder(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

/** A rework upload always says so in its comments; the card carries no other rework mark yet. */
export function manualSvgReworkComments(comments: string[], rework: boolean): string[] {
  if (!rework || comments.some((comment) => SVG_REWORK_MARKER_RE.test(comment))) return comments;
  return ['переделка', ...comments];
}
