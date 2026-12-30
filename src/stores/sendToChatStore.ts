import { create } from 'zustand';
import type { ErpLink } from '../pages/messenger/erpLinks';

/** What goes to the chat: a link to an ERP record or screen, a picture of the page, or both. */
export interface ChatParcel {
  label: string;
  link: ErpLink | null;
  picture?: Blob;
}

interface SendToChatState {
  /** null — the dialog is closed. */
  parcel: ChatParcel | null;
  close: () => void;
}

export const useSendToChat = create<SendToChatState>()((set) => ({
  parcel: null,
  close: () => set({ parcel: null }),
}));

/** «Отправить в чат» for a record of any ERP screen; MessengerDock shows the dialog. Offer it when isMessengerActive(). */
export function sendToChat(link: ErpLink): void {
  useSendToChat.setState({ parcel: { label: link.label, link } });
}

/** The same with a picture of the page; `link` is null where there is nothing to refer to yet. */
export function sendPictureToChat(picture: Blob, label: string, link: ErpLink | null): void {
  useSendToChat.setState({ parcel: { label, link, picture } });
}
