import React, { useLayoutEffect, useRef } from 'react';
import { orderBarNeedsTwoRows, orderBarQuickFits } from './orderBarModel';

interface Props {
  className: string;
  main: React.ReactNode;
  /** Goes to the lower half, in smaller type, when everything does not fit in one row. */
  extra: React.ReactNode;
  actions?: React.ReactNode;
  /** Buttons shown before the actions only while there is spare room for them. */
  quick?: React.ReactNode;
  /** Room kept free besides the quick buttons: what a click on them adds to the actions, px. */
  quickReserve?: number;
  /** The texts of the bar: a change measures it again. */
  contentKey: string;
  onTwoRowsChange?: (twoRows: boolean) => void;
}

/** The order bar shown while the page head is scrolled away — one row, or one and a half when it is tight. */
export const OrderShowCompactBar: React.FC<Props> = ({ className, main, extra, actions, quick, quickReserve = 0, contentKey, onTwoRowsChange }) => {
  const barRef = useRef<HTMLDivElement>(null);
  const infoRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const quickRef = useRef<HTMLDivElement>(null);
  const notify = useRef(onTwoRowsChange);
  notify.current = onTwoRowsChange;

  useLayoutEffect(() => {
    const bar = barRef.current;
    const info = infoRef.current;
    if (!bar || !info) return undefined;
    const measure = () => {
      if (info.clientWidth === 0) return; // hidden: a phone or a background tab
      // «0» — every item at its full width in the one-row type (see app.css); measured before the paint
      bar.dataset.rows = '0';
      const rows = Array.from(info.children)
        .map((row) => (Array.from(row.children) as HTMLElement[]).map((item) => item.offsetWidth));
      const gap = Number.parseFloat(window.getComputedStyle(info).columnGap) || 0;
      // the quick buttons are out of the flow while measured, so the rows never give way to them
      const available = info.clientWidth;
      const twoRows = orderBarNeedsTwoRows(rows.flat(), gap, available);
      const quickBox = quickRef.current;
      const quickWidth = quickBox && quickBox.offsetWidth > 0
        ? quickBox.offsetWidth + (Number.parseFloat(window.getComputedStyle(quickBox).marginLeft) || 0)
          + (Number.parseFloat(window.getComputedStyle(bar).columnGap) || 0) + quickReserve
        : 0;
      bar.dataset.quick = orderBarQuickFits(rows, gap, available, quickWidth, twoRows) ? '1' : '0';
      bar.dataset.rows = twoRows ? '2' : '1';
      notify.current?.(twoRows);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    if (actionsRef.current) observer.observe(actionsRef.current);
    return () => observer.disconnect();
  }, [contentKey, quickReserve]);

  return (
    <div ref={barRef} className={`${className} order-bar`} aria-label="Сводка заказа">
      <div ref={infoRef} className="order-bar__info">
        <div className="order-bar__row">{main}</div>
        <div className="order-bar__row order-bar__row--extra">{extra}</div>
      </div>
      {quick ? <div ref={quickRef} className="order-bar__quick">{quick}</div> : null}
      <div ref={actionsRef} className="order-bar__actions">{actions}</div>
    </div>
  );
};
