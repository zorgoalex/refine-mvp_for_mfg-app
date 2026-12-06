import { afterEach, describe, expect, it } from 'vitest';
import { applyRuntimeConfig, DEFAULT_TASK_BOARD_URL, getTaskBoardUrl } from '../../config/runtimeConfig';
import { openTaskBoard } from './taskBoardLink';

afterEach(() => applyRuntimeConfig(null, {}));

describe('task board link', () => {
  it('uses the configured address, else the production board', () => {
    expect(getTaskBoardUrl(null)).toBe(DEFAULT_TASK_BOARD_URL);
    expect(getTaskBoardUrl({ ui: { taskBoardUrl: 'https://tasks-test.mebelkz.app/' } })).toBe('https://tasks-test.mebelkz.app/');
  });

  it('falls back to the default for a non-http(s) address or one with credentials', () => {
    expect(getTaskBoardUrl({ ui: { taskBoardUrl: 'javascript:alert(1)' } })).toBe(DEFAULT_TASK_BOARD_URL);
    expect(getTaskBoardUrl({ ui: { taskBoardUrl: 'https://u:p@tasks.example' } })).toBe(DEFAULT_TASK_BOARD_URL);
    expect(getTaskBoardUrl({ ui: { taskBoardUrl: 'not a url' } })).toBe(DEFAULT_TASK_BOARD_URL);
  });

  it('opens the board in a new tab without opener or referrer', () => {
    applyRuntimeConfig({ ui: { taskBoardUrl: 'https://tasks-test.mebelkz.app' } }, {});
    const calls: unknown[][] = [];
    openTaskBoard((...args) => { calls.push(args); return null; });
    expect(calls).toEqual([['https://tasks-test.mebelkz.app/', '_blank', 'noopener,noreferrer']]);
  });
});
