import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Button, message, Result, Spin, theme as antdTheme } from 'antd';
import { isApiError } from '../../api/apiError';
import { messengerApi } from '../../api/messengerApi';
import { useAppTheme } from '../../theme/ThemeProvider';
import { erpScreenPath } from './erpLinks';
import { messengerPalette } from './messengerPalette';
import './messenger.css';

/** The chat reports «ready» once its ERP look is applied (ops/messenger/erp-look). */
const READY_TIMEOUT_MS = 30_000;
/** A chat that keeps losing its session right after the entry must not sign in forever: so many entries in a minute. */
const MAX_ENTRIES = 3;
const ENTRIES_WINDOW_MS = 60_000;

type FrameState = { kind: 'loading' } | { kind: 'ready' } | { kind: 'failed'; message: string };

export interface MessengerFrameHandle {
  /** Puts the text into the message being written; the person sends it. */
  insertText: (text: string) => void;
  /** Shows the message where it was written. */
  openPost: (postId: string) => void;
}

interface MessengerFrameProps {
  /** A link to an ERP screen was clicked in the chat. */
  onOpenPath: (path: string) => void;
  onReadyChange?: (ready: boolean) => void;
  /** The choice kept with the account. */
  onSidebar?: (sidebar: boolean) => void;
  /** Something was written or read. */
  onActivity?: () => void;
  /** Whether somebody looks at the chat. Until then it is only started ahead, and nothing becomes read. */
  shown?: boolean;
  handle?: React.Ref<MessengerFrameHandle>;
}

/** «Чат»: Mattermost in a frame of the ERP page, signed in with the ERP account. Fills the element around it. */
export const MessengerFrame: React.FC<MessengerFrameProps> = ({ onOpenPath, onReadyChange, onSidebar, onActivity, shown = true, handle }) => {
  const { token } = antdTheme.useToken();
  const { mode } = useAppTheme();
  const palette = useMemo(() => messengerPalette(token, mode), [token, mode]);
  const paletteRef = useRef(palette);
  const appliedPaletteRef = useRef('');
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const requestRef = useRef(0);
  const entriesRef = useRef<number[]>([]);
  const shownRef = useRef(shown);
  /** The chat stands on the page without messages. */
  const quietRef = useRef(false);
  const [url, setUrl] = useState<string | null>(null);
  const [state, setState] = useState<FrameState>({ kind: 'loading' });
  const callbacksRef = useRef({ onOpenPath, onReadyChange, onSidebar, onActivity });
  paletteRef.current = palette;
  shownRef.current = shown;
  callbacksRef.current = { onOpenPath, onReadyChange, onSidebar, onActivity };

  const enter = useCallback(async () => {
    const request = ++requestRef.current;
    entriesRef.current = [...entriesRef.current.filter((at) => Date.now() - at < ENTRIES_WINDOW_MS), Date.now()];
    setState({ kind: 'loading' });
    setUrl(null);
    const colors = paletteRef.current;
    try {
      const session = await messengerApi.openSession(colors);
      if (request !== requestRef.current) return;
      const quiet = !shownRef.current;
      // an older backend cannot start the chat quietly: it waits for the person
      if (quiet && !session.quietUrl) return setState({ kind: 'failed', message: 'Чат ещё не открыт' });
      appliedPaletteRef.current = JSON.stringify(colors);
      callbacksRef.current.onSidebar?.(session.sidebar);
      quietRef.current = quiet;
      setUrl(quiet ? session.quietUrl! : session.url);
    } catch (error) {
      if (request !== requestRef.current) return;
      setState({ kind: 'failed', message: isApiError(error) ? error.message : 'Не удалось войти в чат' });
    }
  }, []);

  useEffect(() => {
    void enter();
    return () => { requestRef.current += 1; };
  }, [enter]);

  useEffect(() => {
    if (!url) return undefined;
    const origin = new URL(url).origin;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== origin || event.source !== frameRef.current?.contentWindow) return;
      if (event.data?.source !== 'erp-look') return;
      if (event.data.type === 'ready') {
        setState({ kind: 'ready' });
        // from this message the chat learns the address of the ERP, to tell its links from the others
        frameRef.current?.contentWindow?.postMessage({ source: 'erp', type: 'hello' }, origin);
      }
      if (event.data.type === 'open') {
        const path = erpScreenPath(event.data.path);
        if (path) callbacksRef.current.onOpenPath(path);
      }
      if (event.data.type === 'activity') callbacksRef.current.onActivity?.();
      if (event.data.type === 'no-editor') message.info('Откройте в чате разговор, в который нужна ссылка');
      // the chat session has ended (its lifetime, or a sign-out on another device): enter again under the ERP session
      if (event.data.type === 'signed-out') {
        const recent = entriesRef.current.filter((at) => Date.now() - at < ENTRIES_WINDOW_MS);
        if (recent.length < MAX_ENTRIES) void enter();
        else setState({ kind: 'failed', message: 'Сеанс чата завершён' });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [enter, url]);

  useEffect(() => {
    if (!shown) {
      // a focused chat goes on marking new messages as read
      frameRef.current?.blur();
      return;
    }
    if (state.kind === 'ready' && quietRef.current && url) {
      quietRef.current = false;
      frameRef.current?.contentWindow?.postMessage({ source: 'erp', type: 'wake' }, new URL(url).origin);
    }
  }, [shown, state.kind, url]);

  // what did not work ahead is tried again for the person
  const wasShownRef = useRef(shown);
  useEffect(() => {
    if (shown && !wasShownRef.current && state.kind === 'failed') void enter();
    wasShownRef.current = shown;
  }, [enter, shown, state.kind]);

  useEffect(() => { callbacksRef.current.onReadyChange?.(state.kind === 'ready'); }, [state.kind]);

  useImperativeHandle(handle, () => {
    const tell = (data: Record<string, string>) => {
      if (url) frameRef.current?.contentWindow?.postMessage({ source: 'erp', ...data }, new URL(url).origin);
    };
    return {
      insertText: (text) => tell({ type: 'insert', text }),
      openPost: (postId) => tell({ type: 'show', postId }),
    };
  }, [url]);

  useEffect(() => {
    if (!url || state.kind !== 'loading') return undefined;
    const timer = window.setTimeout(
      () => setState({ kind: 'failed', message: 'Чат не ответил вовремя' }),
      READY_TIMEOUT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [state.kind, url]);

  useEffect(() => {
    const colors = JSON.stringify(palette);
    if (state.kind !== 'ready' || colors === appliedPaletteRef.current) return;
    appliedPaletteRef.current = colors;
    // the look is cosmetic: a failure leaves the previous colours until the next entry
    messengerApi.updateLook(palette).catch(() => { appliedPaletteRef.current = ''; });
  }, [palette, state.kind]);

  return (
    <div className="messenger-frame">
      {url && state.kind !== 'failed' ? (
        <iframe
          allow="clipboard-read; clipboard-write; fullscreen"
          className="messenger-frame__frame"
          data-ready={state.kind === 'ready'}
          ref={frameRef}
          src={url}
          title="Чат"
        />
      ) : null}
      {state.kind === 'loading' ? <Spin className="messenger-frame__status" size="large" /> : null}
      {state.kind === 'failed' ? (
        <Result
          className="messenger-frame__status"
          status="warning"
          title="Чат не открылся"
          subTitle={state.message}
          extra={<Button type="primary" onClick={() => { void enter(); }}>Открыть ещё раз</Button>}
        />
      ) : null}
    </div>
  );
};
