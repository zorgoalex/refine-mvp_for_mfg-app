import { getTaskBoardUrl } from '../../config/runtimeConfig';

/** The side-menu route of «Доска задач»: the menu opens the board in a new tab instead of navigating here. */
export const TASK_BOARD_ROUTE = '/task-board';

/**
 * Opens the task board in a new tab. `noopener,noreferrer`: the board page gets no handle to the ERP tab
 * (window.opener) and no ERP address in Referer.
 */
export function openTaskBoard(open: (url: string, target: string, features: string) => unknown = window.open.bind(window)): void {
  open(getTaskBoardUrl(), '_blank', 'noopener,noreferrer');
}
