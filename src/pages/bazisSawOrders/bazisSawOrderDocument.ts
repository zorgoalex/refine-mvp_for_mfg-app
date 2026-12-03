/**
 * Reading of a `bazis-order/v1` document for the order page. The agent may add fields without a new contract
 * version, so nothing here trusts the shape: every value is read defensively and what is not known by name is
 * still shown («Прочее»), never dropped.
 */
export type Loose = Record<string, unknown>;

export const isObject = (value: unknown): value is Loose => typeof value === 'object' && value !== null && !Array.isArray(value);
export const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const asObjects = (value: unknown): Loose[] => asArray(value).filter(isObject);
export const asNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
export const asText = (value: unknown): string | null => {
  if (typeof value === 'string') return value.trim() ? value : null;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
};

/** Any value as readable text: lists by comma, objects as «ключ: значение». */
export function plainText(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'boolean') return value ? 'да' : 'нет';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(plainText).filter(Boolean).join(', ');
  if (isObject(value)) {
    return Object.entries(value).map(([key, item]) => [key, plainText(item)] as const).filter(([, item]) => item)
      .map(([key, item]) => `${key}: ${item}`).join('; ');
  }
  return '';
}

export interface EdgeSide { name: string | null; designation: string | null; thickness: number | null; allowance: number | null; lengthMm: number | null; order: number | null }

export const EDGE_SIDES = ['l1', 'l2', 'w1', 'w2'] as const;
export type EdgeKey = typeof EDGE_SIDES[number];

function edgeSide(value: unknown): EdgeSide | null {
  if (!isObject(value)) return null;
  return {
    name: asText(value.name), designation: asText(value.designation), thickness: asNumber(value.thickness),
    allowance: asNumber(value.allowance), lengthMm: asNumber(value.lengthMm), order: asNumber(value.order),
  };
}

/** «Egger Дерево 0.8/19 · 0,8 мм»: what is glued on one side. */
export function edgeLabel(edge: EdgeSide | null): string {
  if (!edge) return '';
  return edge.name ?? edge.designation ?? (edge.thickness !== null ? `${edge.thickness} мм` : 'есть');
}

export interface Placement { sheetNumber: number | null; mapNumber: number | null; label: number | null; x: number | null; y: number | null }

const MACHINING_KEYS = [
  'holesFace', 'holesFaceTop', 'holesFaceBottom', 'holesThrough', 'holesEdge', 'straightGrooves', 'curvedGrooves', 'cutouts',
  'contourSegments', 'contourArcs', 'contourCircles', 'nonRectangular', 'bent', 'plastic',
] as const;
export type MachiningKey = typeof MACHINING_KEYS[number];

/** Fields of a part the table shows in its own columns; everything else goes to «Прочее». */
const KNOWN_PART_KEYS = new Set<string>([
  'partId', 'position', 'positionInProduct', 'name', 'designation', 'designationInProduct', 'product', 'modelName', 'materialKey',
  'thickness', 'length', 'width', 'quantity', 'areaM2', 'perimeterM', 'sawLength', 'sawWidth', 'blankLength', 'blankWidth',
  'lengthWithoutEdge', 'widthWithoutEdge', 'textureOrientation', 'rotated', 'edges', 'facing', 'machining', 'placements', 'labels',
  'customProperties', 'sketchFile', 'raw',
]);

export interface PartRow {
  key: string;
  /** Number of the row in the table, by the order of positions; set by the page. */
  rowNo?: number;
  partId: string | null;
  position: string | null;
  positionInProduct: string | null;
  name: string | null;
  designation: string | null;
  designationInProduct: string | null;
  product: string | null;
  modelName: string | null;
  materialKey: string | null;
  materialName: string | null;
  thickness: number | null;
  length: number | null;
  width: number | null;
  quantity: number | null;
  areaM2: number | null;
  perimeterM: number | null;
  sawLength: number | null;
  sawWidth: number | null;
  blankLength: number | null;
  blankWidth: number | null;
  lengthWithoutEdge: number | null;
  widthWithoutEdge: number | null;
  textureOrientation: string | null;
  rotated: boolean | null;
  edges: Record<EdgeKey, EdgeSide | null>;
  edgeCount: number;
  facingFront: string;
  facingBack: string;
  machining: Record<MachiningKey, number | boolean | null>;
  /** Holes of every kind: the one number a reader looks for first. */
  holesTotal: number | null;
  machiningOther: string;
  placements: Placement[];
  sheets: string;
  labels: string;
  customProperties: string;
  sketchFile: string | null;
  other: string;
  raw: Loose[];
}

function uniqueSorted(values: (number | null)[]): string {
  return [...new Set(values.filter((value): value is number => value !== null))].sort((a, b) => a - b).join(', ');
}

export function toPartRows(document: Loose | null): PartRow[] {
  if (!document) return [];
  const materialNames = new Map<string, string>();
  for (const material of asObjects(document.materials)) {
    const key = asText(material.materialKey);
    if (key) materialNames.set(key, asText(material.name) ?? key);
  }
  return asObjects(document.parts).map((part, index) => {
    const edgesRaw = isObject(part.edges) ? part.edges : {};
    const edges = Object.fromEntries(EDGE_SIDES.map((side) => [side, edgeSide(edgesRaw[side])])) as Record<EdgeKey, EdgeSide | null>;
    const machiningRaw = isObject(part.machining) ? part.machining : {};
    const machining = Object.fromEntries(MACHINING_KEYS.map((key) => {
      const value = machiningRaw[key];
      return [key, typeof value === 'boolean' ? value : asNumber(value)];
    })) as Record<MachiningKey, number | boolean | null>;
    const holeKinds = [machining.holesFace, machining.holesThrough, machining.holesEdge].filter((value): value is number => typeof value === 'number');
    const facing = isObject(part.facing) ? part.facing : {};
    const placements = asObjects(part.placements).map((placement) => ({
      sheetNumber: asNumber(placement.sheetNumber), mapNumber: asNumber(placement.mapNumber), label: asNumber(placement.label),
      x: asNumber(placement.x), y: asNumber(placement.y),
    }));
    const materialKey = asText(part.materialKey);
    return {
      key: `${asText(part.partId) ?? 'p'}-${index}`,
      partId: asText(part.partId), position: asText(part.position), positionInProduct: asText(part.positionInProduct),
      name: asText(part.name), designation: asText(part.designation), designationInProduct: asText(part.designationInProduct),
      product: asText(part.product), modelName: asText(part.modelName),
      materialKey, materialName: materialKey ? materialNames.get(materialKey) ?? materialKey : null,
      thickness: asNumber(part.thickness), length: asNumber(part.length), width: asNumber(part.width), quantity: asNumber(part.quantity),
      areaM2: asNumber(part.areaM2), perimeterM: asNumber(part.perimeterM),
      sawLength: asNumber(part.sawLength), sawWidth: asNumber(part.sawWidth),
      blankLength: asNumber(part.blankLength), blankWidth: asNumber(part.blankWidth),
      lengthWithoutEdge: asNumber(part.lengthWithoutEdge), widthWithoutEdge: asNumber(part.widthWithoutEdge),
      textureOrientation: asText(part.textureOrientation), rotated: typeof part.rotated === 'boolean' ? part.rotated : null,
      edges, edgeCount: EDGE_SIDES.filter((side) => edges[side]).length,
      facingFront: plainText(facing.front), facingBack: plainText(facing.back),
      machining, holesTotal: holeKinds.length ? holeKinds.reduce((sum, value) => sum + value, 0) : null,
      machiningOther: plainText(Object.fromEntries(Object.entries(machiningRaw).filter(([key]) => !(MACHINING_KEYS as readonly string[]).includes(key)))),
      placements, sheets: uniqueSorted(placements.map((placement) => placement.sheetNumber)),
      labels: plainText(part.labels), customProperties: plainText(part.customProperties),
      sketchFile: asText(part.sketchFile),
      other: plainText(Object.fromEntries(Object.entries(part).filter(([key]) => !KNOWN_PART_KEYS.has(key)))),
      raw: asObjects(part.raw),
    };
  });
}

export interface SheetRow { key: string; materialKey: string | null; materialName: string; index: number | null; count: number | null; length: number | null; width: number | null; trim: number | null; cutLengthM: number | null; labels: string; freeAreas: string }

export function toSheetRows(document: Loose | null): SheetRow[] {
  if (!document) return [];
  return asObjects(document.materials).flatMap((material, materialIndex) => {
    const materialName = asText(material.name) ?? asText(material.materialKey) ?? '—';
    return asObjects(material.sheets).map((sheet, sheetIndex) => ({
      key: `${materialIndex}-${sheetIndex}`, materialKey: asText(material.materialKey), materialName, index: asNumber(sheet.index), count: asNumber(sheet.count),
      length: asNumber(sheet.length), width: asNumber(sheet.width), trim: asNumber(sheet.trim), cutLengthM: asNumber(sheet.cutLengthM),
      labels: plainText(sheet.labels), freeAreas: plainText(sheet.freeAreas),
    }));
  });
}

/** Filter of the parts table: by material and by a text found in the name, designation, position or product. */
export function filterParts(rows: PartRow[], materialKey: string | null, text: string): PartRow[] {
  const needle = text.trim().toLowerCase();
  return rows.filter((row) => {
    if (materialKey && row.materialKey !== materialKey) return false;
    if (!needle) return true;
    return [row.name, row.designation, row.position, row.positionInProduct, row.product, row.modelName, row.materialName]
      .some((value) => value?.toLowerCase().includes(needle));
  });
}

export function sumBy(rows: PartRow[], pick: (row: PartRow) => number | null): number {
  return rows.reduce((sum, row) => sum + (pick(row) ?? 0), 0);
}

/** Rows of the document (offcuts, services) without the ones of the hidden materials; a row with no material stays. */
export function ofActiveMaterials(rows: Loose[], hidden: ReadonlySet<string>): Loose[] {
  if (!hidden.size) return rows;
  return rows.filter((row) => { const key = asText(row.materialKey); return !key || !hidden.has(key); });
}

/** Keys of the materials that count, given the marks of the card. */
export function activeMaterialKeys(materials: { materialKey: string | null; isActive?: boolean }[]): Set<string> {
  return new Set(materials.filter((material) => material.isActive !== false).map((material) => material.materialKey).filter((key): key is string => Boolean(key)));
}

/**
 * Totals of a set of parts, the way the agent counts them in `totals`: every number is multiplied by the quantity
 * (checked against real documents: holes, edge length, area and pieces all match).
 */
export function partTotals(rows: PartRow[]): Record<string, number> {
  const each = (pick: (row: PartRow) => number): number => rows.reduce((sum, row) => sum + pick(row) * (row.quantity ?? 1), 0);
  const edgeMm = each((row) => EDGE_SIDES.reduce((sum, side) => sum + (row.edges[side]?.lengthMm ?? 0), 0));
  return {
    partCount: rows.length,
    pieceCount: each(() => 1),
    partsAreaM2: Math.round(each((row) => row.areaM2 ?? 0) * 10_000) / 10_000,
    edgeLengthM: Math.round(edgeMm) / 1000,
    holes: each((row) => row.holesTotal ?? 0),
  };
}

/** Empty values go last when ascending; numbers by value, text the natural way («2» before «10»). */
export function compareValues(a: unknown, b: unknown): number {
  const empty = (value: unknown) => value === null || value === undefined || value === '' || value === false;
  if (empty(a) || empty(b)) return empty(a) ? (empty(b) ? 0 : 1) : -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), 'ru', { numeric: true, sensitivity: 'base' });
}
