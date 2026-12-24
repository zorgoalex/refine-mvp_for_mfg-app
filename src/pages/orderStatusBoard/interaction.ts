import type React from 'react';
import { isApiError } from '../../api/apiError';
import {
  isProductionActionPermissionDenied,
  isProductionActionVersionConflict,
} from '../../api/productionActionsApi';
import type {
  OrderStatusBoardCard,
  OrderStatusBoardType,
} from '../../api/types/orderStatusBoardApi.types';

export interface ExecuteBoardMoveInput {
  board: OrderStatusBoardType;
  card: OrderStatusBoardCard;
  targetStatusId: number;
  targetName: string;
  idempotencyKey: string;
}

export interface ExecuteBoardMoveDependencies {
  changeOrderStatus: (
    orderId: number,
    request: { orderStatusId: number; version: number; idempotencyKey: string },
  ) => Promise<unknown>;
  changeProductionStatus: (
    orderId: number,
    request: { productionStatusId: number; version: number; idempotencyKey: string },
  ) => Promise<unknown>;
  afterCommand: () => void;
  refetch: () => Promise<boolean>;
}

export type ExecuteBoardMoveResult =
  | { kind: 'refreshed' }
  | { kind: 'stale' };

export async function executeOrderStatusBoardMove(
  input: ExecuteBoardMoveInput,
  dependencies: ExecuteBoardMoveDependencies,
): Promise<ExecuteBoardMoveResult> {
  if (input.board === 'order') {
    await dependencies.changeOrderStatus(input.card.orderId, {
      orderStatusId: input.targetStatusId,
      version: input.card.version,
      idempotencyKey: input.idempotencyKey,
    });
  } else {
    await dependencies.changeProductionStatus(input.card.orderId, {
      productionStatusId: input.targetStatusId,
      version: input.card.version,
      idempotencyKey: input.idempotencyKey,
    });
  }

  dependencies.afterCommand();
  return (await dependencies.refetch())
    ? { kind: 'refreshed' }
    : { kind: 'stale' };
}

export function reserveOrderStatusBoardMutation(
  pending: ReadonlySet<number>,
  orderId: number,
): Set<number> | null {
  if (pending.size > 0) return null;
  return new Set(pending).add(orderId);
}

export type OrderStatusBoardMoveFailure =
  | 'version-conflict'
  | 'permission-denied'
  | 'status-unavailable'
  | 'ambiguous';

export function classifyOrderStatusBoardMoveFailure(
  error: unknown,
): OrderStatusBoardMoveFailure {
  if (isProductionActionVersionConflict(error)) return 'version-conflict';
  if (isProductionActionPermissionDenied(error)) return 'permission-denied';
  if (
    isApiError(error) &&
    (error.status === 422 || error.code === 'STATUS_NOT_FOUND')
  ) {
    return 'status-unavailable';
  }
  return 'ambiguous';
}

export interface BoardFocusTarget {
  isConnected?: boolean;
  focus: () => void;
}

export function restoreOrderStatusBoardFocus(
  orderId: number,
  trigger: BoardFocusTarget | null,
  findCard: (orderId: number) => BoardFocusTarget | null,
  findTitle: () => BoardFocusTarget | null,
): 'card' | 'trigger' | 'title' | 'none' {
  const card = findCard(orderId);
  if (card) {
    card.focus();
    return 'card';
  }
  if (trigger && trigger.isConnected !== false) {
    trigger.focus();
    return 'trigger';
  }
  const title = findTitle();
  if (title) {
    title.focus();
    return 'title';
  }
  return 'none';
}

interface StatusBoardElementRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface StatusBoardEdgeButtonInsets {
  left: number;
  right: number;
}

export function resolveStatusBoardEdgeButtonInsets(
  viewportRect: Pick<StatusBoardElementRect, 'left' | 'width'>,
  windowWidth: number,
  margin = 10,
  buttonWidth = 44,
): StatusBoardEdgeButtonInsets {
  const maximumInset = Math.max(margin, windowWidth - buttonWidth - margin);
  const viewportRight = viewportRect.left + viewportRect.width;
  return {
    left: Math.min(maximumInset, Math.max(margin, viewportRect.left + margin)),
    right: Math.min(maximumInset, Math.max(margin, windowWidth - viewportRight + margin)),
  };
}

export interface ScrollTopButton {
  visible: boolean;
  left: number;
}

/** The "to top" button of a scrolled list: centred on its frame, but whole inside the window. */
export function resolveScrollTopButton(
  scroller: Pick<StatusBoardScrollContainer, 'clientHeight' | 'scrollHeight' | 'scrollTop'>,
  frameRect: Pick<StatusBoardElementRect, 'left' | 'width'>,
  windowWidth: number,
): ScrollTopButton {
  return {
    visible: scroller.scrollHeight - scroller.clientHeight > 2 && scroller.scrollTop > 1,
    left: Math.round(Math.min(Math.max(frameRect.left + frameRect.width / 2, 58), windowWidth - 58)),
  };
}

export interface StatusBoardRevealTarget {
  focus: (options?: FocusOptions) => void;
  getBoundingClientRect: () => StatusBoardElementRect;
}

export interface StatusBoardScrollContainer {
  clientWidth: number;
  clientHeight: number;
  scrollWidth: number;
  scrollHeight: number;
  scrollLeft: number;
  scrollTop: number;
  scrollTo: (options: ScrollToOptions) => void;
  getBoundingClientRect: () => StatusBoardElementRect;
}

export function revealOrderStatusBoardCard(
  card: StatusBoardRevealTarget,
  viewport: StatusBoardScrollContainer | null,
  cards: StatusBoardScrollContainer | null,
  reducedMotion: boolean,
): boolean {
  if (!viewport || !cards) return false;

  const cardRect = card.getBoundingClientRect();
  const viewportRect = viewport.getBoundingClientRect();
  const cardsRect = cards.getBoundingClientRect();
  const behavior: ScrollBehavior = reducedMotion ? 'auto' : 'smooth';
  const targetLeft = clampStatusBoardScroll(
    viewport.scrollLeft
      + cardRect.left
      - viewportRect.left
      - (viewport.clientWidth - cardRect.width) / 2,
    viewport.scrollWidth - viewport.clientWidth,
  );
  const targetTop = clampStatusBoardScroll(
    cards.scrollTop
      + cardRect.top
      - cardsRect.top
      - (cards.clientHeight - cardRect.height) / 2,
    cards.scrollHeight - cards.clientHeight,
  );

  card.focus({ preventScroll: true });
  viewport.scrollTo({ left: targetLeft, behavior });
  cards.scrollTo({ top: targetTop, behavior });
  return true;
}

function clampStatusBoardScroll(value: number, maximum: number): number {
  return Math.max(0, Math.min(Math.max(0, maximum), value));
}

export function syncCncBathSelectedDetail(
  root: HTMLElement | null,
  selectedDetailId: number | null,
): void {
  if (!root) return;
  for (const piece of root.querySelectorAll<SVGElement>('[data-detail-id]')) {
    const selected = Number(piece.getAttribute('data-detail-id')) === selectedDetailId;
    if (selected) {
      piece.setAttribute('data-cnc-selected-detail', 'true');
    } else {
      piece.removeAttribute('data-cnc-selected-detail');
    }
  }
}

export function releaseCncPreviewLoadKey(
  currentKey: string | null,
  requestKey: string,
  loaded: boolean,
): string | null {
  return !loaded && currentKey === requestKey ? null : currentKey;
}

export function stopCncCardClickPropagation(event: React.MouseEvent<HTMLElement>): void {
  event.stopPropagation();
}

export function stopCncCardNestedInteraction(event: React.SyntheticEvent<HTMLElement>): void {
  event.stopPropagation();
}

export function errorMessage(error: unknown, fallback: string): string {
  if (isApiError(error)) return error.message || fallback;
  return error instanceof Error ? error.message : fallback;
}
