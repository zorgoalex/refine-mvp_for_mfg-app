import React, { useRef } from 'react';
import { CameraOutlined } from '@ant-design/icons';
import { Button, message } from 'antd';
import type { ButtonProps } from 'antd';
import { isMessengerActive } from '../config/messengerAccess';
import { erpLinkOfTab } from '../pages/messenger/erpLinks';
import { useCurrentErpTab } from '../pages/messenger/useCurrentErpTab';
import { sendPictureToChat } from '../stores/sendToChatStore';
import { takePageScreenshot } from '../utils/pageScreenshot';

const NOTICE = 'page-screenshot';

/** «Скриншот страницы в чат»: a picture of the open page, without the chat over it, goes to the dialog of sending. */
export const ScreenshotToChatButton: React.FC<Pick<ButtonProps, 'className' | 'size'>> = (props) => {
  const tab = useCurrentErpTab();
  const busyRef = useRef(false);
  // the chat on its own screen is all there is to see
  if (!isMessengerActive() || tab.key === '/messenger') return null;

  const shoot = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    message.loading({ content: 'Делаю скриншот страницы…', duration: 0, key: NOTICE });
    try {
      const picture = await takePageScreenshot();
      message.destroy(NOTICE);
      sendPictureToChat(picture, tab.label, erpLinkOfTab(tab));
    } catch {
      message.error({ content: 'Не удалось сделать скриншот страницы', key: NOTICE });
    } finally {
      busyRef.current = false;
    }
  };

  return (
    <Button
      {...props}
      aria-label="Скриншот страницы в чат"
      icon={<CameraOutlined />}
      onClick={() => { void shoot(); }}
      title="Скриншот страницы в чат"
      type="text"
    />
  );
};
