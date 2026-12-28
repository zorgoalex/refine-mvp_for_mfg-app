import React, { useLayoutEffect, useRef, useState } from 'react';
import { MessageOutlined } from '@ant-design/icons';
import { Badge, Button } from 'antd';
import { useLocation } from 'react-router-dom';
import type { MessengerStatus } from '../api/messengerApi';
import { isMessengerActive } from '../config/messengerAccess';
import { useMessengerPanel } from '../stores/messengerPanelStore';
import './messengerDock.css';

const PIXELS_PER_SECOND = 40;

export function messengerStatusLine({ unread, waiting, last }: MessengerStatus): string {
  if (unread === 0 && waiting === 0) return 'Новых сообщений нет';
  const count = waiting > 0 ? `Ждут ответа: ${waiting}` : `Новых сообщений: ${unread}`;
  if (!last) return count;
  return `${count} · ${last.channel ? `${last.channel}, ` : ''}${last.author}: ${last.text}`;
}

/** The chat in the status bar: the button that opens it over the current screen, and one line about what is new. */
export const MessengerStatusBar: React.FC = () => {
  const { open, status, toggle, openPost } = useMessengerPanel();
  const { pathname } = useLocation();
  if (!isMessengerActive() || pathname === '/messenger') return null;
  const last = status?.last;
  return (
    <div className="messenger-bar">
      <Badge count={status?.unread ?? 0} size="small">
        <Button aria-expanded={open} icon={<MessageOutlined />} onClick={toggle} size="small" type={open ? 'primary' : 'default'}>
          Чат
        </Button>
      </Badge>
      {status ? (
        <button
          className="messenger-bar__line"
          data-waiting={status.waiting > 0}
          onClick={() => { if (last) openPost(last.postId); else if (!open) toggle(); }}
          title={messengerStatusLine(status)}
          type="button"
        >
          <RunningText text={messengerStatusLine(status)} />
        </button>
      ) : null}
    </div>
  );
};

/** Runs only when the text does not fit, there and back, and stops under the pointer. */
const RunningText: React.FC<{ text: string }> = ({ text }) => {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [hidden, setHidden] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    const box = element?.parentElement;
    if (!element || !box) return undefined;
    const measure = () => setHidden(Math.max(0, element.scrollWidth - box.clientWidth));
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [text]);
  return (
    <span
      className="messenger-bar__text"
      data-running={hidden > 0}
      ref={ref}
      style={{ '--hidden': `${-hidden}px`, animationDuration: `${4 + hidden / PIXELS_PER_SECOND}s` } as React.CSSProperties}
    >
      {text}
    </span>
  );
};
