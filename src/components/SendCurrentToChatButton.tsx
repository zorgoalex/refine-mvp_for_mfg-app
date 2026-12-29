import React from 'react';
import { MessageOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import { isMessengerActive } from '../config/messengerAccess';
import { erpLinkOfTab } from '../pages/messenger/erpLinks';
import { useCurrentErpTab } from '../pages/messenger/useCurrentErpTab';
import { sendToChat } from '../stores/sendToChatStore';

export interface SendCurrentToChatButtonProps {
  className?: string;
  /** With the text beside the icon. */
  labelled?: boolean;
}

/** «Отправить в чат» for the record or the screen that is open now; hidden where there is nothing to send yet. */
export const SendCurrentToChatButton: React.FC<SendCurrentToChatButtonProps> = ({ className, labelled = false }) => {
  const link = erpLinkOfTab(useCurrentErpTab());
  if (!isMessengerActive() || !link) return null;
  return (
    <Button
      aria-label={`Отправить в чат: ${link.label}`}
      className={className}
      icon={<MessageOutlined />}
      onClick={() => sendToChat(link)}
      title={`Отправить в чат: ${link.label}`}
      type="text"
    >
      {labelled ? 'В чат' : null}
    </Button>
  );
};
