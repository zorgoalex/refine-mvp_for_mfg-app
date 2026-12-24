import { describe, expect, it } from 'vitest';
import {
  buildLegacyOrderReadiness,
  serializeLegacyReadiness,
  splitLegacyOrderColumn,
} from '../../../backend/src/modules/mdf-ledger/legacy/legacy-order-readiness';
import {
  applyMdfBoardHiddenCardRulesToColumns,
  applyMdfHiddenRulesToReadinessSources,
  resolveMdfBoardHiddenOrderStatusIds,
} from './model';
import { buildCncOrderReadiness, splitCncOrderCardsByManualColumn } from './OrderStatusBoardPage';
import { generateReadinessBoard, type ReadinessBoard } from './readinessGenerator.testutil';

// Random companion of legacyReadinessParity.test.ts: the browser calculation and its backend port must agree
// on every board, not only on the fixtures. To look at a failed seed, print generateReadinessBoard(seed).
const boards = Array.from({ length: 500 }, (_, seed) => ({ seed, board: generateReadinessBoard(seed) }));

/** As on the page: the hidden-card rule first, readiness from its result. */
function applyHiddenRule(board: ReadinessBoard) {
  return {
    columns: applyMdfBoardHiddenCardRulesToColumns(
      board.columns,
      board.cards,
      board.hiddenSetting,
      undefined,
      resolveMdfBoardHiddenOrderStatusIds(board.hiddenSetting),
    ),
    sources: applyMdfHiddenRulesToReadinessSources(board.historicalSources, board.cards, board.hiddenSetting),
  };
}

function calculate(board: ReadinessBoard) {
  const { columns, sources } = applyHiddenRule(board);
  const { cards, manualMoves, historicalBathReadiness, sortPreference } = board;
  const browser = buildCncOrderReadiness(columns, manualMoves, historicalBathReadiness, sources);
  const port = buildLegacyOrderReadiness(columns, manualMoves, historicalBathReadiness, sources);
  return {
    browser: serializeLegacyReadiness(
      browser,
      splitCncOrderCardsByManualColumn(cards, browser, manualMoves, sortPreference),
    ),
    port: serializeLegacyReadiness(port, splitLegacyOrderColumn(cards, port, manualMoves, sortPreference)),
  };
}

describe('order readiness on random boards', () => {
  it('is the same in the browser and in the backend port', () => {
    for (const { seed, board } of boards) {
      const { browser, port } = calculate(board);
      expect(browser, `seed ${seed}`).toEqual(port);
    }
  });

  it('never hides a card whose orders are not fully known', () => {
    const known = (ids: Array<number | null>) => ids.length > 0 && ids.every((id) => id > 0);
    let hidden = 0;
    for (const { seed, board } of boards) {
      const { columns, sources } = applyHiddenRule(board);
      columns.forEach((column, index) => {
        const before = board.columns[index];
        const moved = [
          ...column.baths.filter((bath) => !before.baths.includes(bath)),
          ...column.bazisCutSets.filter((set) => !before.bazisCutSets?.includes(set)),
        ];
        for (const card of moved) {
          hidden += 1;
          expect(known(card.items.map((item) => item.orderId)), `seed ${seed}`).toBe(true);
          expect(card, `seed ${seed}`).not.toHaveProperty('compositionComplete', false);
        }
      });
      sources.forEach((source, index) => {
        if (source === board.historicalSources[index]) return;
        hidden += 1;
        expect(known(source.linkedOrders.map((order) => order.orderId)), `seed ${seed}`).toBe(true);
      });
    }
    expect(hidden).toBeGreaterThan(boards.length / 10);
  });

  it('covers every order column with cut and rolled quantities', () => {
    const results = boards.map(({ board }) => calculate(board).browser);
    const share = (matches: (result: typeof results[number]) => boolean) =>
      results.filter(matches).length / results.length;
    for (const key of ['orders', 'orders_ready', 'orders_issued'] as const) {
      expect(share((result) => result.columns[key].length > 0), key).toBeGreaterThan(0.1);
    }
    expect(share((result) => result.readiness.some(([, order]) =>
      order.positionQuantities.some(([, { cut, rolled }]) => cut > 0 && rolled > 0)))).toBeGreaterThan(0.1);
  });
});
