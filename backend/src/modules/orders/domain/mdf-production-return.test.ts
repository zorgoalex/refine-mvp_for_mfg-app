import { describe, expect, it } from "vitest";
import {
  correctionDetailIds,
  isBackwardMove,
  returnStageOptions,
  returnStageRule,
  resolveMdfProductionColumn,
} from "./mdf-production-return";

const stages = [
  { id: 1, code: "drawn", name: "Отрисован", rank: 10 },
  { id: 2, code: "cut", name: "Распилен", rank: 20 },
  { id: 4, code: "sanded", name: "Отшлифован", rank: 40 },
  { id: 6, code: "laminated", name: "Закатан", rank: 70 },
  { id: 7, code: "packed", name: "Упакован", rank: 80 },
  { id: 8, code: "issued", name: "Выдан", rank: 90 },
];
describe("MDF production return contracts", () => {
  it("uses catalog ranks, never hard-coded IDs", () => {
    expect(
      returnStageOptions("packet", "parsed", stages).map((s) => s.code)
    ).toEqual(["drawn"]);
    expect(
      returnStageOptions("bath", "baths_laminated", stages).map((s) => s.code)
    ).toEqual(["laminated"]);
    expect(
      returnStageOptions("bath", "baths_ready", stages).map((s) => s.code)
    ).toEqual(["cut", "sanded"]);
  });
  it("rolls back source positions only, keeps earlier and unassigned details", () => {
    expect(
      correctionDetailIds(
        [
          { id: 11, rank: 90 },
          { id: 12, rank: 10 },
          { id: 13, rank: null },
          { id: 14, rank: 20 },
        ],
        20
      )
    ).toEqual([11]);
  });
  it("terminal automatic completion wins identically for board/history", () => {
    expect(resolveMdfProductionColumn("completed_baths", "baths")).toBe(
      "completed_baths"
    );
    expect(resolveMdfProductionColumn("completed_laminated", "parsed")).toBe(
      "completed_laminated"
    );
    expect(resolveMdfProductionColumn("baths_laminated", "baths")).toBe(
      "baths"
    );
  });
  it("rejects incompatible destination or missing mandatory threshold", () => {
    expect(returnStageOptions("packet", "baths", stages)).toEqual([]);
    expect(
      returnStageOptions(
        "packet",
        "parsed",
        stages.filter((s) => s.code !== "cut")
      )
    ).toEqual([]);
  });
});

describe("MDF column rules", () => {
  const kinds = ["packet", "bazisCutSet", "bath"] as const;
  const columns = [
    "parsed",
    "completed",
    "completed_laminated",
    "baths",
    "baths_ready",
    "baths_laminated",
    "completed_baths",
    "orders",
  ];
  const cases = kinds.flatMap((kind) =>
    columns.map((column) => ({ kind, column }))
  );
  const sequence = (kind: (typeof kinds)[number]) =>
    kind === "bath"
      ? ["baths", "baths_ready", "baths_laminated", "completed_baths"]
      : ["parsed", "completed", "completed_laminated"];
  const allowed: Record<string, string[]> = {
    "packet:parsed": ["early", "drawn"],
    "packet:completed": ["cut", "sanded", "laminated"],
    "bazisCutSet:parsed": ["early", "drawn"],
    "bazisCutSet:completed": ["cut", "sanded", "laminated"],
    "bath:baths": ["early", "drawn", "cut", "sanded"],
    "bath:baths_ready": ["cut", "sanded"],
    "bath:baths_laminated": ["laminated"],
  };
  const standard: Record<string, string> = {
    "packet:parsed": "drawn",
    "packet:completed": "cut",
    "bazisCutSet:parsed": "drawn",
    "bazisCutSet:completed": "cut",
    "bath:baths": "cut",
    "bath:baths_ready": "sanded",
    "bath:baths_laminated": "laminated",
  };

  it.each(cases)("$kind to $column: stages and default", ({ kind, column }) => {
    const key = `${kind}:${column}`;
    // HDF is excluded at any rank.
    for (const hdfRank of [5, 20, 50, 70, 85]) {
      const catalog = [
        { id: 9, code: "early", name: "Ранний", rank: 1 },
        { id: 3, code: "hdf", name: "ХДФ", rank: hdfRank },
        ...stages,
      ];
      expect(
        returnStageOptions(kind, column, catalog).map((s) => s.code)
      ).toEqual(allowed[key] ?? []);
    }
    for (const missing of ["cut", "laminated", "packed"])
      expect(
        returnStageOptions(
          kind,
          column,
          stages.filter((s) => s.code !== missing)
        )
      ).toEqual([]);
    expect(returnStageRule(kind, column)?.standard).toBe(standard[key]);
  });

  it.each(cases)("$kind from $column: backward moves", ({ kind, column }) => {
    const order = sequence(kind);
    for (const target of columns)
      expect(isBackwardMove(kind, column, target), target).toBe(
        order.indexOf(target) < order.indexOf(column)
      );
  });
});
