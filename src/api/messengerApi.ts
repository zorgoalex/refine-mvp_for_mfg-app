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

export const messengerApi = {
  /** Signs the current user in to the chat: a one-time address for the frame. */
  openSession(palette: MessengerPalette): Promise<{ url: string }> {
    return httpClient.post<{ url: string }>(apiRoutes.messenger.session, palette);
  },

  /** Repaints the open chat after the ERP theme was switched. */
  async updateLook(palette: MessengerPalette): Promise<void> {
    await httpClient.post<void>(apiRoutes.messenger.look, palette);
  },
};
