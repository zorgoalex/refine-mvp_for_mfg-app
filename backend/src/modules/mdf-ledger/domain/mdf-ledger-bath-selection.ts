import type { MdfBathItem } from './mdf-ledger-types';

/** One cut result of a cut job, as loaded by the adapter (R3.4). */
export interface MdfCutResultCandidate {
  cutResultId: number;
  /** `cut_job.current_cut_result_id` points to it. */
  current: boolean;
  archived: boolean;
  /** `cut_result_board_projection.is_vacuum`. */
  isVacuum: boolean;
  /** The stored projection digest equals the digest of the result it projects (not stale). */
  projectionFresh: boolean;
  /** A `bath_seed` hides the result from the board. */
  hiddenBySeed: boolean;
  placements: ReadonlyArray<{
    orderId: number | null;
    detailId: number | null;
    quantity: number;
    /** On a sheet with `cut_result_sheet_map.is_effective = true`. */
    effectiveSheet: boolean;
    hdf: boolean;
    technical: boolean;
    /** The live detail is MDF now (classifyMdfDetail); a detail reclassified after the cut is not demand. */
    mdf: boolean;
  }>;
}

export type MdfBathSelection =
  | { bathId: string; complete: boolean; items: Array<Omit<MdfBathItem, 'orderOpen'>> }
  | { bathId: null; reason: 'NO_CURRENT_RESULT' | 'ARCHIVED' | 'NOT_VACUUM' | 'STALE_PROJECTION' | 'HIDDEN' | 'NO_MDF_PLACEMENTS' };

/** The bath of a cut job is its CURRENT result only (several revisions → only the current one), non-archived,
 * vacuum by its fresh board projection, not hidden by a bath seed. Composition: placements on effective sheets,
 * without HDF and technical parts; an unresolved placement makes the composition incomplete. A new current result
 * is a new bath (the legacy board kept the old one). */
export function selectMdfBath(candidates: readonly MdfCutResultCandidate[]): MdfBathSelection {
  const current = candidates.filter((c) => c.current);
  if (current.length !== 1) return { bathId: null, reason: 'NO_CURRENT_RESULT' };
  const result = current[0]!;
  if (result.archived) return { bathId: null, reason: 'ARCHIVED' };
  if (!result.projectionFresh) return { bathId: null, reason: 'STALE_PROJECTION' };
  if (!result.isVacuum) return { bathId: null, reason: 'NOT_VACUUM' };
  if (result.hiddenBySeed) return { bathId: null, reason: 'HIDDEN' };
  const items = new Map<number, { orderId: number; detailId: number; quantity: number }>();
  let complete = true;
  for (const p of result.placements) {
    if (!p.effectiveSheet || p.hdf || p.technical) continue;
    if (p.orderId !== null && p.detailId !== null && !p.mdf) continue;
    if (p.orderId === null || p.detailId === null || !Number.isSafeInteger(p.quantity) || p.quantity <= 0) { complete = false; continue; }
    const prior = items.get(p.detailId);
    if (prior && prior.orderId !== p.orderId) { complete = false; continue; }
    items.set(p.detailId, { orderId: p.orderId, detailId: p.detailId, quantity: (prior?.quantity ?? 0) + p.quantity });
  }
  if (complete && items.size === 0) return { bathId: null, reason: 'NO_MDF_PLACEMENTS' };
  return { bathId: String(result.cutResultId), complete,
    items: [...items.values()].sort((a, b) => a.detailId - b.detailId) };
}
