import {
  CNC_MDF_MATERIAL_MARKER_PATTERN_SOURCE as MDF,
  CNC_OTHER_MATERIAL_MARKER_PATTERN_SOURCE as OTHER,
} from '../../../shared/cnc-material';

// One source of the MDF decision for the ledger. The TS predicates and the SQL
// fragments below are built from the same two patterns, so the reconstructor
// (SQL) and the core (TS) cannot drift apart.
const mdf = new RegExp(MDF, 'iu');
const other = new RegExp(OTHER, 'iu');

const isMdfText = (value: string | null | undefined): boolean => mdf.test(value ?? '') && !other.test(value ?? '');
const hasOtherMarker = (value: string | null | undefined): boolean => other.test(value ?? '');

/** An order detail: the sheet type of the detail wins over its material name. */
export function classifyMdfDetail(sheetTypeName: string | null, materialName: string | null): boolean {
  return isMdfText(sheetTypeName ?? materialName);
}

/** The packet header (CNC file): an MDF header material and no non-MDF marker in
 * the program name, the external key or any comment. Same as the board's
 * `cncPacketCountsForMdfReadinessSql`. */
export function classifyMdfPacket(
  packetMaterialName: string | null, programName: string | null, externalPacketKey: string | null,
  comments: readonly string[],
): boolean {
  return isMdfText(packetMaterialName) && !hasOtherMarker(programName) && !hasOtherMarker(externalPacketKey)
    && !comments.some(hasOtherMarker);
}

/** A packet line: classified by the detail it matched. */
export function classifyMdfPacketItem(itemSheetTypeName: string | null, itemMaterialName: string | null): boolean {
  return classifyMdfDetail(itemSheetTypeName, itemMaterialName);
}

/** A Bazis cut-set row: its own material text; a typed HDF row is never MDF. */
export function classifyMdfBazisRow(materialName: string | null, typedHdf: boolean): boolean {
  return !typedHdf && isMdfText(materialName);
}

// SQL twins. Arguments are internal SQL expressions (aliases/columns), never request input.
const sqlIsMdf = (expression: string) =>
  `(COALESCE(${expression}, '') ~* '${MDF}' AND COALESCE(${expression}, '') !~* '${OTHER}')`;
const sqlHasOther = (expression: string) => `COALESCE(${expression}, '') ~* '${OTHER}'`;

export function mdfDetailSql(sheetTypeName: string, materialName: string): string {
  return sqlIsMdf(`COALESCE(${sheetTypeName}, ${materialName})`);
}

export function mdfPacketSql(packetMaterialName: string, programName: string, externalPacketKey: string,
  commentsJson: string): string {
  return `(${sqlIsMdf(packetMaterialName)} AND NOT ${sqlHasOther(programName)} AND NOT ${sqlHasOther(externalPacketKey)}
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(${commentsJson}, '[]'::jsonb)) AS c(comment_text)
      WHERE c.comment_text ~* '${OTHER}'))`;
}

export function mdfPacketItemSql(itemSheetTypeName: string, itemMaterialName: string): string {
  return mdfDetailSql(itemSheetTypeName, itemMaterialName);
}

export function mdfBazisRowSql(materialName: string, typedHdf: string): string {
  return `(NOT COALESCE(${typedHdf}, false) AND ${sqlIsMdf(materialName)})`;
}
