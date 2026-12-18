import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  evaluateLegacyReadinessFixture,
  type LegacyReadinessFixtureInput,
  type LegacyReadinessFixtureOutput,
} from './legacy-order-readiness';

interface Fixture {
  name: string;
  input: LegacyReadinessFixtureInput;
  expected: LegacyReadinessFixtureOutput;
}

// Shared with src/pages/orderStatusBoard/legacyReadinessParity.test.ts, which runs the
// same fixtures against the original browser functions.
const fixtures: Fixture[] = JSON.parse(
  readFileSync(join(__dirname, 'legacy-order-readiness.fixtures.json'), 'utf8'),
);

describe('legacy order readiness port', () => {
  it('has a meaningful fixture set', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(12);
    expect(new Set(fixtures.map((fixture) => fixture.name)).size).toBe(fixtures.length);
  });

  it.each(fixtures.map((fixture) => [fixture.name, fixture] as const))('%s', (_name, fixture) => {
    expect(evaluateLegacyReadinessFixture(fixture.input)).toEqual(fixture.expected);
  });
});
