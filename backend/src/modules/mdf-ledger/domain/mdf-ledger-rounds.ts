/** A live position of a card as the round predicates see it (target plan §3.5). */
export interface MdfRoundPosition {
  detailId: number;
  /** `order_details.production_round`. */
  productionRound: number;
  /** The detail is in a round with status `open`. */
  inOpenRound: boolean;
  /** Detached from the card (removed from its composition by a confirmed order edit). */
  detached: boolean;
}

/** Stages of a detail in round 2+ are set by hand only; automation never moves them. */
export const manualStagesOnly = (position: Pick<MdfRoundPosition, 'productionRound'>): boolean => position.productionRound > 1;

export const inOpenRound = (position: Pick<MdfRoundPosition, 'inOpenRound'>): boolean => position.inOpenRound;

/** The card is frozen while any live, non-detached position is in an open round. Read live, never from the episode. */
export const cardHeld = (positions: readonly MdfRoundPosition[]): boolean =>
  positions.some((position) => !position.detached && position.inOpenRound);
