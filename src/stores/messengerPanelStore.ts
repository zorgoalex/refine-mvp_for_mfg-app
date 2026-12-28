import { create } from 'zustand';
import { messengerApi, type MessengerStatus } from '../api/messengerApi';

interface MessengerPanelState {
  open: boolean;
  /** The message to show once the chat is ready. */
  post: string | null;
  status: MessengerStatus | null;
  toggle: () => void;
  close: () => void;
  openPost: (postId: string) => void;
  postShown: () => void;
  refreshStatus: () => void;
  /** Sign-out: the next person starts with a closed chat and without foreign messages. */
  reset: () => void;
}

let request = 0;

/** The chat over the current screen and what is new in it: the status bar shows it, MessengerDock runs it. */
export const useMessengerPanel = create<MessengerPanelState>()((set) => ({
  open: false,
  post: null,
  status: null,
  toggle: () => set((state) => ({ open: !state.open })),
  close: () => set({ open: false }),
  openPost: (post) => set({ open: true, post }),
  postShown: () => set({ post: null }),
  refreshStatus: () => {
    const current = ++request;
    // a failure leaves the previous line until the next answer
    messengerApi.status().then((status) => { if (current === request) set({ status }); }, () => undefined);
  },
  reset: () => {
    request += 1;
    set({ open: false, post: null, status: null });
  },
}));
