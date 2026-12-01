/**
 * Several cuttings of one material in one folder. The agent sends each cutting as its own material with a
 * `cuttingVariant`; the order counts only one of them. The latest by file time is taken automatically, and a
 * person may choose another one.
 */
export interface CuttingMaterial {
  materialKey: string;
  /** The material folder the cutting lies in; null for a material with a single cutting. */
  folder: string | null;
  /** File time of the cutting, ISO; null when the agent did not send a readable one. */
  modifiedAt: string | null;
}

export interface CuttingDecision {
  materialKey: string;
  isActive: boolean;
  /** How the active cutting of the folder was picked; null for a material that has no alternative. */
  basis: 'auto' | 'manual' | null;
}

const timeOf = (value: string | null): number => {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
};

/**
 * Which cuttings count. A manual choice wins while its cutting is still in the document; otherwise the latest
 * file time, and for equal or unreadable times the greater key, so the pick never depends on the order of rows.
 */
export function decideCuttings(materials: readonly CuttingMaterial[], manual: ReadonlyMap<string, string>): CuttingDecision[] {
  const groups = new Map<string, CuttingMaterial[]>();
  for (const material of materials) {
    if (material.folder === null) continue;
    groups.set(material.folder, [...(groups.get(material.folder) ?? []), material]);
  }
  const picked = new Map<string, { key: string; basis: 'auto' | 'manual' }>();
  for (const [folder, group] of groups) {
    if (group.length < 2) continue;
    const chosen = manual.get(folder);
    if (chosen !== undefined && group.some((material) => material.materialKey === chosen)) {
      picked.set(folder, { key: chosen, basis: 'manual' });
      continue;
    }
    const latest = group.reduce((best, material) => {
      const difference = timeOf(material.modifiedAt) - timeOf(best.modifiedAt);
      if (difference > 0 || (!(difference < 0) && material.materialKey > best.materialKey)) return material;
      return best;
    });
    picked.set(folder, { key: latest.materialKey, basis: 'auto' });
  }
  return materials.map((material) => {
    const pick = material.folder === null ? undefined : picked.get(material.folder);
    if (!pick) return { materialKey: material.materialKey, isActive: true, basis: null };
    return { materialKey: material.materialKey, isActive: pick.key === material.materialKey, basis: pick.basis };
  });
}
