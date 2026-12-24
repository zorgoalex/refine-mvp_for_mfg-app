export type MdfReturnKind = "packet" | "bath" | "bazisCutSet";
export type MdfReturnColumn =
  | "parsed"
  | "completed"
  | "baths"
  | "baths_ready"
  | "baths_laminated";
export interface MdfReturnStage {
  id: number;
  code: string;
  name: string;
  rank: number;
}

type ThresholdStage = "cut" | "laminated" | "packed";
interface ColumnRule {
  column: string;
  /** Stages a return to this column may set, `to` not included; absent for a terminal column. */
  stages?: { standard: string; from: ThresholdStage | null; to: ThresholdStage };
}
const FILE_COLUMNS: ColumnRule[] = [
  { column: "parsed", stages: { standard: "drawn", from: null, to: "cut" } },
  { column: "completed", stages: { standard: "cut", from: "cut", to: "packed" } },
  { column: "completed_laminated" },
];
/** Columns of a card in production order. */
const COLUMN_RULES: Record<MdfReturnKind, ColumnRule[]> = {
  packet: FILE_COLUMNS,
  bazisCutSet: FILE_COLUMNS,
  bath: [
    { column: "baths", stages: { standard: "cut", from: null, to: "laminated" } },
    { column: "baths_ready", stages: { standard: "sanded", from: "cut", to: "laminated" } },
    { column: "baths_laminated", stages: { standard: "laminated", from: "laminated", to: "packed" } },
    { column: "completed_baths" },
  ],
};

/** undefined: the card cannot be returned to this column. */
export const returnStageRule = (kind: MdfReturnKind, column: string) =>
  COLUMN_RULES[kind].find((r) => r.column === column)?.stages;

/** A target that is not a column of the card counts as backward. */
export function isBackwardMove(
  kind: MdfReturnKind,
  from: string,
  to: string
): boolean {
  const position = (column: string) =>
    COLUMN_RULES[kind].findIndex((r) => r.column === column);
  return position(to) < position(from);
}

/** Same terminal priority as the MDF board; manual positions never fake physical reopening. */
export function resolveMdfProductionColumn<T extends string>(
  automatic: T,
  manual?: T | null
): T {
  return automatic === "completed_baths" || automatic === "completed_laminated"
    ? automatic
    : manual ?? automatic;
}

export function returnStageOptions(
  kind: MdfReturnKind,
  column: string,
  stages: MdfReturnStage[]
): MdfReturnStage[] {
  const cut = stages.find((s) => s.code === "cut")?.rank;
  const laminated = stages.find((s) => s.code === "laminated")?.rank;
  const packed = stages.find((s) => s.code === "packed")?.rank;
  if (cut === undefined || laminated === undefined || packed === undefined)
    return [];
  const rule = returnStageRule(kind, column);
  if (!rule) return [];
  const rank = { cut, laminated, packed };
  const from = rule.from ? rank[rule.from] : -Infinity;
  const to = rank[rule.to];
  return stages.filter((s) => s.code !== "hdf" && s.rank >= from && s.rank < to);
}

export function correctionDetailIds(
  details: { id: number; rank: number | null }[],
  rank: number
): number[] {
  return details
    .filter((d) => d.rank !== null && d.rank > rank)
    .map((d) => d.id);
}
