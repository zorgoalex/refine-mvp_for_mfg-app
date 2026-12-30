import React, { useLayoutEffect, useRef } from 'react';
import { useMessengerPanel } from '../../stores/messengerPanelStore';
import './messenger.css';

/**
 * The chat on the whole screen. The page only keeps the place: the chat itself is the one of MessengerDock, which moves
 * here, because a second chat would start from nothing.
 */
export const MessengerPage: React.FC = () => {
  const setPage = useMessengerPanel((state) => state.setPage);
  const hostRef = useRef<HTMLDivElement | null>(null);

  // The chat scrolls inside itself, so it takes exactly what is left of the window under the ERP bars.
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const measure = () => {
      if (host.offsetParent === null) return;
      const below = [...document.querySelectorAll<HTMLElement>('.ant-layout-footer, .wb-mtabbar')]
        .reduce((sum, element) => sum + element.offsetHeight, 0);
      host.style.height = `${window.innerHeight - (host.getBoundingClientRect().top + window.scrollY) - below}px`;
      const { top, left, width, height } = host.getBoundingClientRect();
      setPage({ top, left, width, height });
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(document.body);
    observer?.observe(host);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure);
      setPage(null);
    };
  }, [setPage]);

  return <div className="messenger-page" ref={hostRef} />;
};

export default MessengerPage;
