import { create } from 'zustand';
import type { ErpLink } from '../pages/messenger/erpLinks';

interface SendToChatState {
  /** The ERP record being sent; null — the dialog is closed. */
  link: ErpLink | null;
  close: () => void;
}

export const useSendToChat = create<SendToChatState>()((set) => ({
  link: null,
  close: () => set({ link: null }),
}));

/** «Отправить в чат» for a record of any ERP screen; MessengerDock shows the dialog. Offer it when isMessengerActive(). */
export function sendToChat(link: ErpLink): void {
  useSendToChat.setState({ link });
}
