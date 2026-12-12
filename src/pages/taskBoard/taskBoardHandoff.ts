import { ApiError } from '../../api/apiError';

/**
 * The ERP page of the passwordless handoff (`/task-board/handoff?state=…&expect=…`), opened by the task board after
 * its `/auth/erp/start`. It never sends anyone to the board on its own after a failure (another person's board
 * session may be open there) — only the explicit «Открыть доску без входа» button does.
 */
export type HandoffOutcome =
  | { kind: 'redirect'; url: string }
  | { kind: 'invalid' }
  | { kind: 'disabled' }
  | { kind: 'signed_out' }
  | { kind: 'mismatch' }
  | { kind: 'failed'; retry: boolean };

export interface HandoffDeps {
  search: string;
  gateEnabled: boolean;
  hasAccessToken: () => boolean;
  /** Restores the session from the refresh cookie (a new tab starts without an access token). */
  restoreSession: () => Promise<void>;
  currentUserId: () => string | undefined;
  issue: (input: { state: string; expect: string }) => Promise<{ url: string }>;
  /** Configured board address: the issued callback must lead to its origin. */
  boardUrl: string;
}

/**
 * The callback the backend answered is followed only if it is exactly what the protocol promises: an absolute
 * URL on the board's origin, path /auth/erp, a well-formed code and the same state. Anything else (a proxy page,
 * an empty body) is a failure, never a redirect.
 */
export function isExpectedCallback(url: unknown, boardUrl: string, state: string): url is string {
  if (typeof url !== 'string' || !url) return false;
  try {
    const parsed = new URL(url);
    return !parsed.username && !parsed.password
      && parsed.origin === new URL(boardUrl).origin
      && parsed.pathname === '/auth/erp'
      && /^[A-Za-z0-9_-]{43}$/.test(parsed.searchParams.get('code') ?? '')
      && parsed.searchParams.get('state') === state;
  } catch {
    return false;
  }
}

const STATE_PATTERN = /^[A-Za-z0-9_-]{43,128}$/;
const EXPECT_PATTERN = /^[1-9]\d{0,19}$/;

export function parseHandoffParams(search: string): { state: string; expect: string } | null {
  const params = new URLSearchParams(search);
  const state = params.get('state') ?? '';
  const expect = params.get('expect') ?? '';
  return STATE_PATTERN.test(state) && EXPECT_PATTERN.test(expect) ? { state, expect } : null;
}

let inFlight: { key: string; promise: Promise<HandoffOutcome> } | null = null;

/**
 * One handoff per page visit: React StrictMode runs the effect twice in development; both subscribe to the same
 * run instead of issuing two codes. `key` — the page's query string.
 */
export function runTaskBoardHandoffOnce(key: string, run: () => Promise<HandoffOutcome>): Promise<HandoffOutcome> {
  if (!inFlight || inFlight.key !== key) inFlight = { key, promise: run() };
  return inFlight.promise;
}

/** Test hook. */
export function resetTaskBoardHandoffRun(): void {
  inFlight = null;
}

export async function runTaskBoardHandoff(deps: HandoffDeps): Promise<HandoffOutcome> {
  const params = parseHandoffParams(deps.search);
  if (!params) return { kind: 'invalid' };
  if (!deps.gateEnabled) return { kind: 'disabled' };

  // Loading is not «signed out»: wait for the session restore before deciding.
  if (!deps.hasAccessToken()) {
    try {
      await deps.restoreSession();
    } catch (error) {
      // only a confirmed 401 means «signed out»; a network error, 429 or 5xx is temporary (the cookie may be alive)
      if (error instanceof ApiError && error.status === 401) return { kind: 'signed_out' };
      if (error instanceof ApiError && error.status === 403) return { kind: 'failed', retry: false }; // inactive account
      return { kind: 'failed', retry: true };
    }
  }
  const userId = deps.currentUserId();
  if (!userId) return { kind: 'signed_out' };
  if (userId !== params.expect) return { kind: 'mismatch' };

  try {
    const { url } = (await deps.issue(params)) ?? {};
    if (!isExpectedCallback(url, deps.boardUrl, params.state)) {
      // another board origin is a configuration mismatch (backend BACKEND_TASK_BOARD_URL ≠ frontend board): retrying
      // would only spend codes; a malformed answer of the right origin may be temporary
      let otherBoard = false;
      try { otherBoard = typeof url === 'string' && new URL(url).origin !== new URL(deps.boardUrl).origin; } catch { /* not a URL */ }
      return { kind: 'failed', retry: !otherBoard };
    }
    return { kind: 'redirect', url };
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 0;
    if (status === 409) return { kind: 'mismatch' };
    if (status === 401) return { kind: 'signed_out' };
    if (status === 404) return { kind: 'disabled' };
    if (status === 422) return { kind: 'invalid' };
    if (status === 403) return { kind: 'failed', retry: false };
    return { kind: 'failed', retry: true };
  }
}
