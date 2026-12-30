export interface MdfBathPlacement {
  orderId: number | null;
  detailId: number | null;
  quantity: number;
  /** On a sheet with `cut_result_sheet_map.is_effective = true`. */
  effectiveSheet: boolean;
  hdf: boolean;
  /** The live detail is MDF now (classifyMdfDetail); a detail reclassified after the cut is not demand. */
  mdf: boolean;
  /** The detail was deleted from its order. */
  deleted: boolean;
}

/** Composition of a bath from the placements of its cut result: effective sheets, without HDF parts. An
 * unresolved placement makes the composition incomplete. A deleted detail leaves the bath; a bath that lost all its details
 * is incomplete, because the board still shows it. null = no MDF part at all, so no bath. */
export function selectMdfBath(placements: readonly MdfBathPlacement[]): {
  complete: boolean; items: Array<{ orderId: number; detailId: number; quantity: number }>;
} | null {
  const items = new Map<number, { orderId: number; detailId: number; quantity: number }>();
  let complete = true;
  let deleted = false;
  for (const p of placements) {
    if (!p.effectiveSheet || p.hdf) continue;
    if (p.orderId !== null && p.detailId !== null && !p.mdf) continue;
    if (p.deleted) { deleted = true; continue; }
    if (p.orderId === null || p.detailId === null || !Number.isSafeInteger(p.quantity) || p.quantity <= 0) { complete = false; continue; }
    const prior = items.get(p.detailId);
    if (prior && prior.orderId !== p.orderId) { complete = false; continue; }
    items.set(p.detailId, { orderId: p.orderId, detailId: p.detailId, quantity: (prior?.quantity ?? 0) + p.quantity });
  }
  if (items.size === 0) return complete && !deleted ? null : { complete: false, items: [] };
  return { complete, items: [...items.values()].sort((a, b) => a.detailId - b.detailId) };
}
