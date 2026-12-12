import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyRuntimeConfig, DEFAULT_TASK_BOARD_URL, getTaskBoardUrl } from '../../config/runtimeConfig';
import { authSession } from '../../api/authSession';
import { isTaskBoardHandoffActive, openTaskBoard, taskBoardEntryUrl, taskBoardStartUrl } from './taskBoardLink';

afterEach(() => {
  applyRuntimeConfig(null, {});
  vi.restoreAllMocks();
});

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

  it('goes through the handoff start only when the gate is on and the tab knows its user', () => {
    vi.spyOn(authSession, 'getUser').mockReturnValue({ id: '42' } as never);
    applyRuntimeConfig({ ui: { taskBoardUrl: 'https://tasks-dev.mebelkz.app/app?x=1#f' } }, {});
    expect(taskBoardEntryUrl()).toBe('https://tasks-dev.mebelkz.app/app?x=1#f');
    applyRuntimeConfig({ ui: { taskBoardUrl: 'https://tasks-dev.mebelkz.app/app?x=1#f', taskBoardHandoff: true } }, { VITE_USE_BACKEND_AUTH: 'true' });
    expect(taskBoardEntryUrl()).toBe('https://tasks-dev.mebelkz.app/auth/erp/start?expect=42');
    expect(isTaskBoardHandoffActive({ useBackendAuth: false })).toBe(false);   // the legacy login has no backend session
    expect(isTaskBoardHandoffActive({ useBackendAuth: true })).toBe(true);
    vi.spyOn(authSession, 'getUser').mockReturnValue(null);
    expect(taskBoardEntryUrl()).toBe('https://tasks-dev.mebelkz.app/app?x=1#f');
  });

  it('builds the start address from the board origin', () => {
    expect(taskBoardStartUrl('https://tasks.example/a/b?c=1#d/', '7')).toBe('https://tasks.example/auth/erp/start?expect=7');
  });
});
