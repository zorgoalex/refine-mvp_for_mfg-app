import React, { useEffect, useLayoutEffect } from 'react';

type View = 'cad' | 'jobs' | 'toggle';
type Props = {
  frame: React.RefObject<HTMLIFrameElement>;
  channel?: MessagePort;
  enabled: boolean;
  jobs: boolean;
};

export function hostAvailable() {
  if (document.hidden) return false;
  return !Array.from(document.querySelectorAll('dialog[open], [aria-modal="true"], .ant-modal-wrap, .ant-drawer-open'))
    .some((dialog) => dialog.getClientRects().length && getComputedStyle(dialog).visibility !== 'hidden');
}

export function available(frame: HTMLIFrameElement | null) {
  return !!frame?.getClientRects().length && !frame.hasAttribute('inert') && hostAvailable();
}

export function SheetViewSwitch({ frame, channel, enabled, jobs }: Props) {
  const ready = enabled && !!channel;
  function request(view: View) {
    if (ready && available(frame.current)) channel.postMessage({ type: 'sheetView', view });
  }

  // Planner removes inert in its layout effect after this child's layout effects.
  useEffect(() => {
    if (!ready) return;
    const field = frame.current;
    const active = document.activeElement;
    if (available(field) && (active === document.body || active?.closest('[role="tab"]'))) {
      field?.focus({ preventScroll: true });
    }
  }, [ready, frame, jobs]);

  useLayoutEffect(() => {
    if (!ready) return;
    const field = frame.current;
    function keydown(event: KeyboardEvent) {
      if ((event.code !== 'F6' && event.key !== 'F6') || event.defaultPrevented || event.isComposing ||
          event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          !available(field)) return;
      const target = event.target;
      if (target instanceof Element && target.closest('input, textarea, select, [contenteditable], [role="textbox"]') &&
          !field?.closest('.cad-sheet-host')?.contains(target)) return;
      event.preventDefault();
      if (!event.repeat) channel?.postMessage({ type: 'sheetView', view: 'toggle' });
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [ready, frame, channel]);

  return (
    <div className="cad-view-switch" role="group" aria-label="Режим проекта" aria-keyshortcuts="F6">
      <button type="button" disabled={!ready} aria-pressed={!!channel && !jobs} onClick={() => request('cad')}>CAD</button>
      <button type="button" disabled={!ready} aria-pressed={!!channel && jobs} onClick={() => request('jobs')}>Задания</button>
      <kbd>F6</kbd>
    </div>
  );
}
