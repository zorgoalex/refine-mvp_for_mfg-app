/** Evidence of a state the card has left adds nothing: it was read before a return (older balance generation) or
 * belongs to another membership of the position (generation differs). An absent generation was not captured. */
export function isStaleEvidence(evidence: { evidenceBalanceGeneration?: number; evidenceMembershipGeneration?: number },
  card: { balanceGeneration: number; membershipGeneration: number }): boolean {
  return (evidence.evidenceMembershipGeneration !== undefined && evidence.evidenceMembershipGeneration !== card.membershipGeneration)
    || (evidence.evidenceBalanceGeneration !== undefined && evidence.evidenceBalanceGeneration < card.balanceGeneration);
}
