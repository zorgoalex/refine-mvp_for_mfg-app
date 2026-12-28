import { useContext, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { authSession } from '../../../api/authSession';
import { getAuthCacheNamespace, useAuthCacheNamespace } from '../../../query/authCacheNamespace';
import { CadViewportContext } from '../../../ui-evolution/shell/cadViewport';
import { available, hostAvailable } from './SheetViewSwitch';

type Sizes = { width: number | null; split: number | null };
const defaults: Sizes = { width: null, split: null };

function bounded(n: unknown, min: number, max: number): n is number | null {
  return n === null || (typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max);
}

function sizes(value: unknown): Sizes | undefined {
  if (!value || typeof value !== 'object') return;
  const { width, split } = value as Partial<Sizes>;
  if (bounded(width, 270, 560) && bounded(split, 25, 78)) return { width, split };
}

function readSizes(key: string) {
  try {
    return sizes(JSON.parse(localStorage.getItem(key) ?? 'null')) ?? defaults;
  } catch {
    return defaults;
  }
}

type Options = {
  frame: RefObject<HTMLIFrameElement>;
  port: RefObject<MessagePort | undefined>;
  channel?: MessagePort;
  owner: string;
  active: boolean;
  enabled: boolean;
  activationRevision: number;
};

export function useSheetViewport({ frame, port, channel, owner, active, enabled, activationRevision }: Options) {
  const register = useContext(CadViewportContext);
  const scope = useAuthCacheNamespace('cad');
  const current = active && owner === scope;
  const [full, setFull] = useState(false);
  const expanded = current && full;
  const serial = useRef(0);
  const menu = useRef<HTMLDetailsElement>(null);

  useLayoutEffect(() => {
    if (current) return register?.();
    setFull(false);
    if (menu.current) menu.current.open = false;
  }, [register, current]);

  useLayoutEffect(() => {
    if (!current || typeof window === 'undefined') return;
    function close(event: Event) {
      if (menu.current && (!(event.target instanceof Node) || !menu.current.contains(event.target))) menu.current.open = false;
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.repeat ||
          owner !== getAuthCacheNamespace('cad') || !hostAvailable()) return;
      if (menu.current?.open) menu.current.open = false;
      else if (expanded && !available(frame.current)) setFull(false);
      else if (expanded) port.current?.postMessage({ type: 'sheetEscape', token: serial.current });
      else return;
      event.preventDefault();
    }
    window.addEventListener('pointerdown', close);
    window.addEventListener('focusin', close);
    window.addEventListener('blur', close);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('focusin', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('keydown', escape);
    };
  }, [current, expanded, owner, frame, port]);

  useLayoutEffect(() => {
    if (!current || !channel || channel !== port.current) return;
    const id = Number(authSession.getUser()?.id);
    if (!Number.isSafeInteger(id) || id <= 0) return;
    const key = 'cad-sheet-panels:1:' + id;
    const token = ++serial.current;
    function receive({ data }: MessageEvent) {
      if (!enabled || data?.token !== token || channel !== port.current ||
          owner !== getAuthCacheNamespace('cad') || !available(frame.current)) return;
      if (data.type === 'exitExpanded' && expanded) setFull(false);
      if (data.type === 'panelSizes') {
        const next = sizes(data.sizes);
        if (!next) return;
        try {
          localStorage.setItem(key, JSON.stringify(next));
        } catch {
          // Browser storage is optional. The panel remains usable for this gesture.
        }
      }
    }
    channel.addEventListener('message', receive);
    channel.postMessage({ type: 'sheetViewport', token, expanded, sizes: readSizes(key) });
    return () => {
      channel.removeEventListener('message', receive);
      channel.postMessage({ type: 'sheetViewport', token: 0, expanded: false, sizes: defaults });
    };
  }, [current, channel, port, owner, frame, expanded, enabled, activationRevision]);

  return { expanded, menu, toggle: () => setFull(value => !value) };
}
