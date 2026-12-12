import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/apiError';
import {
  parseHandoffParams, resetTaskBoardHandoffRun, runTaskBoardHandoff, runTaskBoardHandoffOnce, type HandoffDeps,
} from './taskBoardHandoff';

const STATE = 'S'.repeat(43);
const CALLBACK = `https://tasks-dev.mebelkz.app/auth/erp?code=${'C'.repeat(43)}&state=${STATE}`;
const search = (state = STATE, expect = '42') => `?state=${state}&expect=${expect}`;

const deps = (overrides: Partial<HandoffDeps> = {}): HandoffDeps => ({
  search: search(),
  gateEnabled: true,
  hasAccessToken: () => true,
  restoreSession: vi.fn(async () => undefined),
  currentUserId: () => '42',
  issue: vi.fn(async () => ({ url: CALLBACK })),
  boardUrl: 'https://tasks-dev.mebelkz.app/app?x=1',
  ...overrides,
});

const apiError = (status: number) => new ApiError({ code: 'X', message: 'x', status } as never);

describe('task board handoff page', () => {
  it('parses only valid state and expect', () => {
    expect(parseHandoffParams(search())).toEqual({ state: STATE, expect: '42' });
    expect(parseHandoffParams(search('short'))).toBeNull();
    expect(parseHandoffParams(search(STATE, '0'))).toBeNull();
    expect(parseHandoffParams('?state=' + STATE)).toBeNull();
  });

  it('issues the code and redirects for the matching user', async () => {
    const d = deps();
    await expect(runTaskBoardHandoff(d)).resolves.toEqual({ kind: 'redirect', url: CALLBACK });
    expect(d.issue).toHaveBeenCalledWith({ state: STATE, expect: '42' });
  });

  it('a callback of another board origin is a configuration error: no «Повторить»; credentials are refused', async () => {
    await expect(runTaskBoardHandoff(deps({ issue: vi.fn(async () => ({ url: `https://tasks.mebelkz.app/auth/erp?code=${'C'.repeat(43)}&state=${STATE}` })) })))
      .resolves.toEqual({ kind: 'failed', retry: false });
    await expect(runTaskBoardHandoff(deps({ issue: vi.fn(async () => ({ url: `https://u:p@tasks-dev.mebelkz.app/auth/erp?code=${'C'.repeat(43)}&state=${STATE}` })) })))
      .resolves.toMatchObject({ kind: 'failed' });
  });

  it('never follows an unexpected callback (other origin, path, state, malformed code, empty body)', async () => {
    const bad = [
      `https://tasks-dev.mebelkz.app/other?code=${'C'.repeat(43)}&state=${STATE}`,
      `https://tasks-dev.mebelkz.app/auth/erp?code=${'C'.repeat(43)}&state=${'T'.repeat(43)}`,
      `https://tasks-dev.mebelkz.app/auth/erp?code=short&state=${STATE}`,
      '/auth/erp', '',
    ];
    for (const url of bad) {
      await expect(runTaskBoardHandoff(deps({ issue: vi.fn(async () => ({ url })) })), url).resolves.toEqual({ kind: 'failed', retry: true });
    }
    await expect(runTaskBoardHandoff(deps({ issue: vi.fn(async () => ({}) as { url: string }) }))).resolves.toEqual({ kind: 'failed', retry: true });
  });

  it('refuses before any request on bad parameters or a disabled gate', async () => {
    const bad = deps({ search: search('x') });
    await expect(runTaskBoardHandoff(bad)).resolves.toEqual({ kind: 'invalid' });
    const off = deps({ gateEnabled: false });
    await expect(runTaskBoardHandoff(off)).resolves.toEqual({ kind: 'disabled' });
    expect(bad.issue).not.toHaveBeenCalled();
    expect(off.issue).not.toHaveBeenCalled();
    expect(off.restoreSession).not.toHaveBeenCalled();
  });

  it('a new tab restores the session first (loading is not «signed out»)', async () => {
    let restored = false;
    const d = deps({
      hasAccessToken: () => restored,
      restoreSession: vi.fn(async () => { restored = true; }),
      currentUserId: () => (restored ? '42' : undefined),
    });
    await expect(runTaskBoardHandoff(d)).resolves.toMatchObject({ kind: 'redirect' });
    expect(d.restoreSession).toHaveBeenCalledTimes(1);
  });

  it('without a session: «войдите в ERP», no code', async () => {
    const d = deps({ hasAccessToken: () => false, restoreSession: vi.fn(async () => { throw apiError(401); }) });
    await expect(runTaskBoardHandoff(d)).resolves.toEqual({ kind: 'signed_out' });
    expect(d.issue).not.toHaveBeenCalled();
  });

  it('an inactive account on restore (403) is final: no «Повторить»', async () => {
    const d = deps({ hasAccessToken: () => false, restoreSession: vi.fn(async () => { throw apiError(403); }) });
    await expect(runTaskBoardHandoff(d)).resolves.toEqual({ kind: 'failed', retry: false });
    expect(d.issue).not.toHaveBeenCalled();
  });

  it('a double effect run (StrictMode) issues one code', async () => {
    resetTaskBoardHandoffRun();
    const d = deps();
    const run = () => runTaskBoardHandoff(d);
    const [first, second] = await Promise.all([runTaskBoardHandoffOnce(search(), run), runTaskBoardHandoffOnce(search(), run)]);
    expect(first).toEqual(second);
    expect(d.issue).toHaveBeenCalledTimes(1);
    resetTaskBoardHandoffRun();
  });

  it('a temporary restore failure is retryable, not «signed out»', async () => {
    for (const error of [apiError(429), apiError(503), new TypeError('network')]) {
      const d = deps({ hasAccessToken: () => false, restoreSession: vi.fn(async () => { throw error; }) });
      await expect(runTaskBoardHandoff(d)).resolves.toEqual({ kind: 'failed', retry: true });
      expect(d.issue).not.toHaveBeenCalled();
    }
  });

  it('another user signed in in this browser: no code', async () => {
    const d = deps({ currentUserId: () => '99' });
    await expect(runTaskBoardHandoff(d)).resolves.toEqual({ kind: 'mismatch' });
    expect(d.issue).not.toHaveBeenCalled();
  });

  it('maps issuance errors without ever redirecting to the board', async () => {
    const cases: Array<[number, unknown]> = [
      [409, { kind: 'mismatch' }], [401, { kind: 'signed_out' }], [404, { kind: 'disabled' }],
      [422, { kind: 'invalid' }], [403, { kind: 'failed', retry: false }], [500, { kind: 'failed', retry: true }],
      [429, { kind: 'failed', retry: true }],
    ];
    for (const [status, expected] of cases) {
      await expect(runTaskBoardHandoff(deps({ issue: vi.fn(async () => { throw apiError(status); }) })), String(status))
        .resolves.toEqual(expected);
    }
    await expect(runTaskBoardHandoff(deps({ issue: vi.fn(async () => { throw new TypeError('network'); }) })))
      .resolves.toEqual({ kind: 'failed', retry: true });
  });
});
