import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildCncOrderReadiness,
  splitCncOrderCardsByManualColumn,
} from './OrderStatusBoardPage';

// Parity gate: the backend port (backend/src/modules/mdf-ledger/legacy/legacy-order-readiness.ts)
// runs the same fixtures in legacy-order-readiness.test.ts. Both must produce `expected`.
const FIXTURES_PATH = resolve(
  __dirname,
  '../../../backend/src/modules/mdf-ledger/legacy/legacy-order-readiness.fixtures.json',
);

interface Fixture {
  name: string;
  input: any;
  expected: unknown;
}

const fixtures: Fixture[] = JSON.parse(readFileSync(FIXTURES_PATH, 'utf8'));
const ORDER_COLUMNS = ['orders', 'orders_ready', 'orders_issued'] as const;

function runBrowserFunctions(input: any) {
  const readiness = buildCncOrderReadiness(
    input.columns,
    input.manualMoves,
    input.historicalBathReadiness,
    input.historicalSources,
  );
  const sourceCreatedAt: Record<string, string> | undefined = input.options?.sourceCreatedAtByOrderId;
  const columns = splitCncOrderCardsByManualColumn(
    input.cards,
    readiness,
    input.manualMoves,
    input.sortPreference,
    new Map(),
    {
      forceOriginal: input.options?.forceOriginal,
      sourceCreatedAtByOrderId: sourceCreatedAt
        ? new Map(Object.entries(sourceCreatedAt).map(([id, value]) => [Number(id), value]))
        : undefined,
    },
  );
  return {
    readiness: Array.from(readiness, ([orderId, value]) => [orderId, {
      totalDetails: value.totalDetails,
      cutDetails: value.cutDetails,
      rolledDetails: value.rolledDetails,
      remainingDetails: value.remainingDetails,
      positionQuantities: Array.from(
        value.positionQuantities ?? [],
        ([key, quantities]) => [key, { cut: quantities.cut, rolled: quantities.rolled }],
      ),
    }]),
    columns: Object.fromEntries(ORDER_COLUMNS.map((key) => [
      key,
      columns[key].map((entry) => ({
        orderId: entry.card.orderId,
        readiness: {
          totalDetails: entry.readiness.totalDetails,
          cutDetails: entry.readiness.cutDetails,
          rolledDetails: entry.readiness.rolledDetails,
          remainingDetails: entry.readiness.remainingDetails,
          creditedQuantities: {
            cut: entry.readiness.creditedQuantities?.cut ?? 0,
            rolled: entry.readiness.creditedQuantities?.rolled ?? 0,
          },
        },
      })),
    ])),
  };
}

describe('legacy order readiness: browser functions vs shared fixtures', () => {
  it('has a meaningful fixture set', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(12);
  });

  it.each(fixtures.map((fixture) => [fixture.name, fixture] as const))('%s', (_name, fixture) => {
    expect(runBrowserFunctions(fixture.input)).toEqual(fixture.expected);
  });
});
