import React, { useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMessengerPanel } from '../../stores/messengerPanelStore';
import { MessengerFrame } from './MessengerFrame';
import './messenger.css';

/** The chat on the whole screen; over the other screens it is MessengerDock. */
export const MessengerPage: React.FC = () => {
  const navigate = useNavigate();
  const refreshStatus = useMessengerPanel((state) => state.refreshStatus);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [height, setHeight] = useState<number | null>(null);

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
      <MessengerFrame onActivity={refreshStatus} onOpenPath={navigate} />
    </div>
  );
};

export default MessengerPage;
