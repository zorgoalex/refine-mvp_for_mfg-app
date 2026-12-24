import { describe, expect, it } from 'vitest';
import { exceedsTouchBoardSlop, scrollBoardAtEdge, touchBoardEdgeScrollDelta } from './touchBoardDrag';

describe('touch status-board drag contract', () => {
  const start = { x: 100, y: 100 };

  it('cancels pre-activation movement only after the configured radial slop', () => {
    expect(exceedsTouchBoardSlop(start, { x: 104, y: 106 })).toBe(false);
    expect(exceedsTouchBoardSlop(start, { x: 109, y: 100 })).toBe(true);
  });

  it('computes bounded edge-scroll speed and leaves the center still', () => {
    expect(touchBoardEdgeScrollDelta(102, 100, 500)).toBeLessThan(0);
    expect(touchBoardEdgeScrollDelta(498, 100, 500)).toBeGreaterThan(0);
    expect(touchBoardEdgeScrollDelta(300, 100, 500)).toBe(0);
    expect(Math.abs(touchBoardEdgeScrollDelta(100, 100, 500))).toBeLessThanOrEqual(18);
  });

  it('scrolls the board sideways and the cards of the given column up or down', () => {
    const cards = { scrollTop: 50, getBoundingClientRect: () => ({ top: 200, bottom: 800 }) };
    const viewport = { scrollLeft: 50, getBoundingClientRect: () => ({ left: 0, right: 1000 }) } as HTMLElement;
    const column = { querySelector: () => cards } as unknown as HTMLElement;

    scrollBoardAtEdge(viewport, { x: 500, y: 500 }, column);
    expect([viewport.scrollLeft, cards.scrollTop]).toEqual([50, 50]);
    scrollBoardAtEdge(viewport, { x: 1000, y: 200 }, column);
    expect([viewport.scrollLeft, cards.scrollTop]).toEqual([68, 32]);
    scrollBoardAtEdge(viewport, { x: 0, y: 800 }, null);
    expect([viewport.scrollLeft, cards.scrollTop]).toEqual([50, 32]);
  });
});
