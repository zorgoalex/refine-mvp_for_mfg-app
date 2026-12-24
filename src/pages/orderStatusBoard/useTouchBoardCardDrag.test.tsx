import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTouchBoardCardDrag, type TouchBoardDragHandleProps } from './useTouchBoardCardDrag';

vi.mock('react-dom', async (importOriginal) => ({ ...await importOriginal<object>(), createPortal: () => null }));

const DONE = { key: 'done', statusId: 3, statusName: 'Готов' };
const onAnnounce = vi.fn();
const onDrop = vi.fn();
let renderer: ReactTestRenderer;
let drag: ReturnType<typeof useTouchBoardCardDrag>;

function Card() {
  drag = useTouchBoardCardDrag({
    enabled: true, orderNumber: 'Т-1', statusName: 'Новый', destinations: [DONE], onAnnounce, onDrop,
  });
  return null;
}

/** A column 200 px wide whose card list shows y 0..500. */
function column(key: string) {
  const cards = { scrollTop: 0, getBoundingClientRect: () => ({ top: 0, bottom: 500 }) };
  const node = {
    dataset: { statusBoardColumnKey: key } as Record<string, string>, cards, attributes: new Set<string>(),
    querySelector: () => cards, closest: () => node,
    setAttribute: (name: string) => node.attributes.add(name),
    removeAttribute: (name: string) => node.attributes.delete(name),
  };
  return node;
}
const columns = { new: column('new'), done: column('done'), closed: column('closed') };
const viewport = {
  scrollLeft: 0, classList: { add: () => undefined, remove: () => undefined },
  getBoundingClientRect: () => ({ left: 0, right: 600 }), querySelectorAll: () => Object.values(columns),
};
const handle = {
  closest: () => viewport, setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn(),
};

const documentListeners = new Map<string, (event: unknown) => void>();
/** True when the browser may scroll with this move of the finger. */
const browserMayScroll = () => {
  const preventDefault = vi.fn();
  documentListeners.get('touchmove')?.({ cancelable: true, preventDefault });
  return preventDefault.mock.calls.length === 0;
};

const pointer = (type: keyof TouchBoardDragHandleProps, clientX: number, clientY = 250) => act(() => {
  drag.handleProps[type]({
    pointerType: 'touch', isPrimary: true, button: 0, pointerId: 1, clientX, clientY, currentTarget: handle,
    preventDefault: () => undefined,
  } as never);
});
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const announced = () => onAnnounce.mock.calls.flat();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const events = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
  vi.stubGlobal('window', {
    ...events, setTimeout, clearTimeout,
    requestAnimationFrame: (run: () => void) => setTimeout(run, 16), cancelAnimationFrame: clearTimeout,
  });
  // columns stand side by side: new 0..200, done 200..400, closed 400..600
  documentListeners.clear();
  vi.stubGlobal('document', {
    addEventListener: (type: string, listener: (event: unknown) => void) => documentListeners.set(type, listener),
    removeEventListener: (type: string) => documentListeners.delete(type),
    elementFromPoint: (x: number) => Object.values(columns)[Math.floor(x / 200)] ?? null,
  });
  viewport.scrollLeft = 0;
  Object.values(columns).forEach((node) => { node.cards.scrollTop = 0; node.attributes.clear(); });
  onAnnounce.mockReset();
  onDrop.mockReset();
  act(() => { renderer = create(<Card />); });
});

afterEach(() => {
  act(() => renderer.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('touch drag of a status board card', () => {
  it('lifts the card after a long press and drops it once into the column under the finger', () => {
    pointer('onPointerDown', 100);
    wait(419);
    expect(drag.active).toBe(false);
    wait(1);
    expect(drag.active).toBe(true);

    pointer('onPointerMove', 300);
    expect(columns.done.attributes).toEqual(new Set(['data-touch-drop-over']));
    pointer('onPointerUp', 300);
    pointer('onPointerUp', 300);
    pointer('onLostPointerCapture', 300);
    expect(onDrop.mock.calls).toEqual([[DONE, handle]]);
    expect(announced()).toEqual([
      'Заказ Т-1 поднят. Перетащите в доступный статус.', 'Заказ Т-1 перемещается в статус Готов.',
    ]);
    expect(drag.active).toBe(false);
    expect(columns.done.attributes.size).toBe(0);
  });

  it('a finger that moves more than 8 px before the long press scrolls, not drags', () => {
    pointer('onPointerDown', 100);
    pointer('onPointerMove', 108);
    pointer('onPointerMove', 109);
    wait(1000);
    pointer('onPointerUp', 300);
    expect(drag.active).toBe(false);
    expect(onAnnounce).not.toHaveBeenCalled();
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('keeps the browser from scrolling only while the card is lifted', () => {
    pointer('onPointerDown', 100);
    wait(419);
    expect(browserMayScroll()).toBe(true);
    wait(1);
    expect(browserMayScroll()).toBe(false);
    pointer('onPointerMove', 300);
    expect(browserMayScroll()).toBe(false);
    pointer('onPointerUp', 300);
    expect(browserMayScroll()).toBe(true);
  });

  it.each([['its own column', 100], ['a column it may not go to', 500], ['no column', 700]])('released over %s: cancelled', (_, x) => {
    pointer('onPointerDown', 100);
    wait(420);
    pointer('onPointerMove', 300);
    pointer('onPointerUp', x);
    expect(onDrop).not.toHaveBeenCalled();
    expect(announced().at(-1)).toBe('Перемещение заказа Т-1 отменено.');
  });

  it('at an edge scrolls the board, and only the column that accepts the card', () => {
    pointer('onPointerDown', 100);
    wait(420);
    pointer('onPointerMove', 300, 500);
    wait(16);
    expect([viewport.scrollLeft, columns.done.cards.scrollTop]).toEqual([0, 18]);
    pointer('onPointerMove', 599, 500);
    wait(16);
    expect(viewport.scrollLeft).toBe(18);
    expect(columns.closed.cards.scrollTop).toBe(0);
    pointer('onPointerCancel', 599);
    wait(100);
    expect(viewport.scrollLeft).toBe(18);
    expect(announced().at(-1)).toBe('Перемещение заказа Т-1 отменено.');
  });
});
