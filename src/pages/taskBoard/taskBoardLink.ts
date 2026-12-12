import { authSession } from '../../api/authSession';
import { featureFlags } from '../../config/featureFlags';
import { getTaskBoardUrl, isTaskBoardHandoffEnabled } from '../../config/runtimeConfig';

/**
 * The handoff is used only with the backend session (the legacy frontend login has no ERP session the backend
 * accepts): the runtime gate AND backend auth.
 */
export function isTaskBoardHandoffActive(flags: { useBackendAuth: boolean } = featureFlags): boolean {
  return isTaskBoardHandoffEnabled() && flags.useBackendAuth === true;
}

/** The side-menu route of «Доска задач»: the menu opens the board in a new tab instead of navigating here. */
export const TASK_BOARD_ROUTE = '/task-board';

const EXPECT_PATTERN = /^[1-9]\d{0,19}$/;

/**
 * The board start of the passwordless handoff: an absolute path from the ORIGIN of the configured board address
 * (it may carry its own path, query and fragment), with `expect` — the ERP user of THIS tab (another user may be
 * signed in in another tab of the same browser; the ERP handoff page and the backend refuse a mismatch).
 */
export function taskBoardStartUrl(boardUrl: string, expectUserId: string): string {
  const url = new URL('/auth/erp/start', new URL(boardUrl).origin);
  url.searchParams.set('expect', expectUserId);
  return url.toString();
}

/** Where «Доска задач» leads: the handoff start when the gate is on and this tab knows its user, else the board. */
export function taskBoardEntryUrl(): string {
  const boardUrl = getTaskBoardUrl();
  const userId = authSession.getUser()?.id;
  if (isTaskBoardHandoffActive() && userId != null && EXPECT_PATTERN.test(String(userId))) {
    return taskBoardStartUrl(boardUrl, String(userId));
  }
  return boardUrl;
}

/**
 * Opens the task board in a new tab. `noopener,noreferrer`: the board page gets no handle to the ERP tab
 * (window.opener) and no ERP address in Referer.
 */
export function openTaskBoard(open: (url: string, target: string, features: string) => unknown = window.open.bind(window)): void {
  open(taskBoardEntryUrl(), '_blank', 'noopener,noreferrer');
}
