import type { ShadowDetail } from './mdf-ledger-shadow-types';

type ShadowRound = ShadowDetail['rounds'][number];

/** The rework round a detail was in at a moment. */
export function roundAt(detail: ShadowDetail | undefined, at: string): ShadowRound | null {
  const moment = Date.parse(at);
  return detail?.rounds.find((r) => Date.parse(r.addedAt) <= moment && (r.closedAt === null || Date.parse(r.closedAt) > moment)) ?? null;
}

/** A card is held while any of its details has one. */
export const openRounds = (detail: ShadowDetail | undefined): ShadowRound[] => (detail?.rounds ?? []).filter((r) => r.closedAt === null);
