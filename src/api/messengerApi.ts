import { apiRoutes } from './apiRoutes';
import { httpClient } from './httpClient';

/** The colours of the ERP screen; the backend turns them into the chat theme. */
export interface MessengerPalette {
  dark: boolean;
  surface: string;
  surfaceMuted: string;
  text: string;
  primary: string;
  success: string;
  warning: string;
  danger: string;
  hover: string;
}

export interface MessengerStatus {
  /** New messages, and talks with new replies. */
  unread: number;
  /** Of them direct messages and mentions. */
  waiting: number;
  /** `channel` is null for a direct message. */
  last: { postId: string; author: string; channel: string | null; text: string } | null;
}

export const messengerApi = {
  /** What is new in the chat for the current user. */
  status(): Promise<MessengerStatus> {
    return httpClient.get<MessengerStatus>(apiRoutes.messenger.status);
  },

  /** Files of the chat worth fetching before it is opened. */
  files(): Promise<{ urls: string[] }> {
    return httpClient.get<{ urls: string[] }>(apiRoutes.messenger.files);
  },

  /** Signs the current user in to the chat: a one-time address for the frame. */
  openSession(palette: MessengerPalette): Promise<{ url: string }> {
    return httpClient.post<{ url: string }>(apiRoutes.messenger.session, palette);
  },

  /** Repaints the open chat after the ERP theme was switched. */
  async updateLook(palette: MessengerPalette): Promise<void> {
    await httpClient.post<void>(apiRoutes.messenger.look, palette);
  },
};
