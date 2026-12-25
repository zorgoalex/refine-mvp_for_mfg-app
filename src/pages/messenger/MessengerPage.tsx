import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Result, Spin, theme as antdTheme } from 'antd';
import { isApiError } from '../../api/apiError';
import { messengerApi } from '../../api/messengerApi';
import { useAppTheme } from '../../theme/ThemeProvider';
import { messengerPalette } from './messengerPalette';
import './messenger.css';

/** The chat reports «ready» once its ERP look is applied (ops/messenger/erp-look). */
const READY_TIMEOUT_MS = 30_000;
/** A chat that keeps losing its session right after the entry must not sign in forever. */
const REENTRY_PAUSE_MS = 15_000;

type FrameState = { kind: 'loading' } | { kind: 'ready' } | { kind: 'failed'; message: string };

/** «Чат»: Mattermost in a frame of the ERP page, signed in with the ERP account. */
export const MessengerPage: React.FC = () => {
  const { token } = antdTheme.useToken();
  const { mode } = useAppTheme();
  const palette = useMemo(() => messengerPalette(token, mode), [token, mode]);
  const paletteRef = useRef(palette);
  const appliedPaletteRef = useRef('');
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const requestRef = useRef(0);
  const enteredAtRef = useRef(0);
  const [url, setUrl] = useState<string | null>(null);
  const [state, setState] = useState<FrameState>({ kind: 'loading' });
  const [height, setHeight] = useState<number | null>(null);
  paletteRef.current = palette;

  const enter = useCallback(async () => {
    const request = ++requestRef.current;
    enteredAtRef.current = Date.now();
    setState({ kind: 'loading' });
    setUrl(null);
    const colors = paletteRef.current;
    try {
      const session = await messengerApi.openSession(colors);
      if (request !== requestRef.current) return;
      appliedPaletteRef.current = JSON.stringify(colors);
      setUrl(session.url);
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
      if (event.data.type === 'ready') setState({ kind: 'ready' });
      // the chat session has ended (its lifetime, or a sign-out on another device): enter again under the ERP session
      if (event.data.type === 'signed-out') {
        if (Date.now() - enteredAtRef.current > REENTRY_PAUSE_MS) void enter();
        else setState({ kind: 'failed', message: 'Сеанс чата завершён' });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [enter, url]);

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

  // The chat scrolls inside itself, so the frame takes exactly what is left of the window under the ERP bars.
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const measure = () => {
      if (host.offsetParent === null) return;
      const below = [...document.querySelectorAll<HTMLElement>('.ant-layout-footer, .wb-mtabbar')]
        .reduce((sum, element) => sum + element.offsetHeight, 0);
      setHeight(window.innerHeight - (host.getBoundingClientRect().top + window.scrollY) - below);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(document.body);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  return (
    <div className="messenger-page" ref={hostRef} style={{ height: height ?? undefined }}>
      {url && state.kind !== 'failed' ? (
        <iframe
          allow="clipboard-read; clipboard-write; fullscreen"
          className="messenger-page__frame"
          data-ready={state.kind === 'ready'}
          ref={frameRef}
          src={url}
          title="Чат"
        />
      ) : null}
      {state.kind === 'loading' ? <Spin className="messenger-page__status" size="large" /> : null}
      {state.kind === 'failed' ? (
        <Result
          className="messenger-page__status"
          status="warning"
          title="Чат не открылся"
          subTitle={state.message}
          extra={<Button type="primary" onClick={() => { void enter(); }}>Открыть ещё раз</Button>}
        />
      ) : null}
    </div>
  );
};

export default MessengerPage;
