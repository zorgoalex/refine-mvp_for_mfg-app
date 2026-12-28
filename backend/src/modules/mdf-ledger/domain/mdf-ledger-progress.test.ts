import { describe, expect, it } from 'vitest';
import { isStaleEvidence } from './mdf-ledger-progress';

describe('isStaleEvidence', () => {
  it('evidence read before a return is stale', () => {
    expect(isStaleEvidence({ evidenceBalanceGeneration: 1 }, { balanceGeneration: 2, membershipGeneration: 1 })).toBe(true);
    expect(isStaleEvidence({ evidenceBalanceGeneration: 2 }, { balanceGeneration: 2, membershipGeneration: 1 })).toBe(false);
  });

  it('evidence of an earlier membership is stale whatever its balance generation', () => {
    expect(isStaleEvidence({ evidenceBalanceGeneration: 1, evidenceMembershipGeneration: 1 }, { balanceGeneration: 1, membershipGeneration: 2 })).toBe(true);
    expect(isStaleEvidence({ evidenceMembershipGeneration: 2 }, { balanceGeneration: 1, membershipGeneration: 2 })).toBe(false);
  });

  it('evidence without generations is not judged', () => {
    expect(isStaleEvidence({}, { balanceGeneration: 5, membershipGeneration: 5 })).toBe(false);
  });
});
