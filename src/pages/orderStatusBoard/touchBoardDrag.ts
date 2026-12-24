export const TOUCH_BOARD_LONG_PRESS_MS = 420;
export const TOUCH_BOARD_SLOP_PX = 8;
export const TOUCH_BOARD_EDGE_PX = 56;
export const TOUCH_BOARD_MAX_SCROLL_PX = 18;

export interface TouchBoardPoint {
  x: number;
  y: number;
}

export function exceedsTouchBoardSlop(
  start: TouchBoardPoint,
  current: TouchBoardPoint,
): boolean {
  const deltaX = current.x - start.x;
  const deltaY = current.y - start.y;
  return deltaX * deltaX + deltaY * deltaY > TOUCH_BOARD_SLOP_PX ** 2;
}

export function touchBoardEdgeScrollDelta(
  coordinate: number,
  start: number,
  end: number,
): number {
  if (end <= start) return 0;
  if (coordinate < start + TOUCH_BOARD_EDGE_PX) {
    const ratio = Math.min(1, Math.max(0, (start + TOUCH_BOARD_EDGE_PX - coordinate) / TOUCH_BOARD_EDGE_PX));
    return -Math.ceil(ratio * TOUCH_BOARD_MAX_SCROLL_PX);
  }
  if (coordinate > end - TOUCH_BOARD_EDGE_PX) {
    const ratio = Math.min(1, Math.max(0, (coordinate - (end - TOUCH_BOARD_EDGE_PX)) / TOUCH_BOARD_EDGE_PX));
    return Math.ceil(ratio * TOUCH_BOARD_MAX_SCROLL_PX);
  }
  return 0;
}

/** One frame of the auto-scroll: the board sideways, the cards of the given column up or down. */
export function scrollBoardAtEdge(
  viewport: HTMLElement,
  point: TouchBoardPoint,
  column: HTMLElement | null | undefined,
): void {
  const viewportRect = viewport.getBoundingClientRect();
  viewport.scrollLeft += touchBoardEdgeScrollDelta(point.x, viewportRect.left, viewportRect.right);
  const cards = column?.querySelector<HTMLElement>('.status-board-column__cards');
  if (!cards) return;
  const cardsRect = cards.getBoundingClientRect();
  cards.scrollTop += touchBoardEdgeScrollDelta(point.y, cardsRect.top, cardsRect.bottom);
}
