import {
  CNC_MDF_MATERIAL_MARKER_PATTERN_SOURCE as MDF,
  CNC_OTHER_MATERIAL_MARKER_PATTERN_SOURCE as OTHER,
} from '../../../shared/cnc-material';

// One source of the MDF decision for the ledger. The TS predicate and the SQL
// fragments below are built from the same two patterns, so they cannot drift apart.
const mdf = new RegExp(MDF, 'iu');
const other = new RegExp(OTHER, 'iu');

const isMdfText = (value: string | null | undefined): boolean => mdf.test(value ?? '') && !other.test(value ?? '');

/** An order detail: the sheet type of the detail wins over its material name. */
export function classifyMdfDetail(sheetTypeName: string | null, materialName: string | null): boolean {
  return isMdfText(sheetTypeName ?? materialName);
}

// SQL twins. Arguments are internal SQL expressions (aliases/columns), never request input.
const sqlIsMdf = (expression: string) =>
  `(COALESCE(${expression}, '') ~* '${MDF}' AND COALESCE(${expression}, '') !~* '${OTHER}')`;
const sqlHasOther = (expression: string) => `COALESCE(${expression}, '') ~* '${OTHER}'`;

export function mdfDetailSql(sheetTypeName: string, materialName: string): string {
  return sqlIsMdf(`COALESCE(${sheetTypeName}, ${materialName})`);
}

/** The packet header (CNC file): an MDF header material and no non-MDF marker in
 * the program name, the external key or any comment. Same as the board's
 * `cncPacketCountsForMdfReadinessSql`. */
export function mdfPacketSql(packetMaterialName: string, programName: string, externalPacketKey: string,
  commentsJson: string): string {
  return `(${sqlIsMdf(packetMaterialName)} AND NOT ${sqlHasOther(programName)} AND NOT ${sqlHasOther(externalPacketKey)}
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(${commentsJson}, '[]'::jsonb)) AS c(comment_text)
      WHERE c.comment_text ~* '${OTHER}'))`;
}

/** A Bazis cut-set row: its own material text; a typed HDF row is never MDF. */
export function mdfBazisRowSql(materialName: string, typedHdf: string): string {
  return `(NOT COALESCE(${typedHdf}, false) AND ${sqlIsMdf(materialName)})`;
}
