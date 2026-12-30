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

export interface MessengerRecipient {
  kind: 'channel' | 'person';
  id: string;
  name: string;
}

export interface MessengerRecipients {
  channels: MessengerRecipient[];
  /** People the user wrote with lately. */
  recent: MessengerRecipient[];
  /** Everybody else. */
  people: MessengerRecipient[];
}

export interface MessengerSession {
  /** A one-time address for the frame. */
  url: string;
  /** The same entry for a chat started ahead: nothing becomes read. Absent on an older backend. */
  quietUrl?: string;
  /** Whether the user keeps the list of talks open. */
  sidebar: boolean;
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

  /** Whom the user can write to. */
  recipients(): Promise<MessengerRecipients> {
    return httpClient.get<MessengerRecipients>(apiRoutes.messenger.recipients);
  },

  /** Writes to the chat under the name of the user. */
  share({ kind, id }: MessengerRecipient, message: string): Promise<{ postId: string }> {
    return httpClient.post<{ postId: string }>(apiRoutes.messenger.share, { to: { kind, id }, message });
  },

  /** The same with a picture; the words may be empty. */
  sharePicture({ kind, id }: MessengerRecipient, message: string, picture: Blob): Promise<{ postId: string }> {
    const form = new FormData();
    form.append('kind', kind);
    form.append('id', id);
    form.append('message', message);
    form.append('file', picture, 'screenshot');
    return httpClient.post<{ postId: string }>(apiRoutes.messenger.sharePicture, form);
  },

  /** Remembers whether the chat opens with the list of talks, for every computer of the user. */
  async updatePanel(panel: { sidebar: boolean }): Promise<void> {
    await httpClient.post<void>(apiRoutes.messenger.panel, panel);
  },

  /** Signs the current user in to the chat. */
  openSession(palette: MessengerPalette): Promise<MessengerSession> {
    return httpClient.post<MessengerSession>(apiRoutes.messenger.session, palette);
  },

  /** Repaints the open chat after the ERP theme was switched. */
  async updateLook(palette: MessengerPalette): Promise<void> {
    await httpClient.post<void>(apiRoutes.messenger.look, palette);
  },
};
