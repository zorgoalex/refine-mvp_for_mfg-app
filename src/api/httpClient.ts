import { ApiError, createApiErrorFromBody, type BackendErrorBody } from './apiError';
import { apiRoutes } from './apiRoutes';
import { authSession } from './authSession';
import { getRuntimeApiUrl } from '../config/runtimeConfig';
import type { RefreshResponse } from './types/authApi.types';

export interface RequestOptions extends RequestInit {
  skipAuthRefresh?: boolean;
}

let refreshPromise: Promise<RefreshResponse> | null = null;
export const ACCESS_TOKEN_REFRESH_WINDOW_MS = 60_000;

export function getApiBaseUrl(): string {
  const runtimeApiUrl = getRuntimeApiUrl();
  if (runtimeApiUrl !== null) {
    return runtimeApiUrl;
  }

  const value = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_API_URL;
  return trimTrailingSlash(value ?? '');
}

export function buildApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${getApiBaseUrl()}${normalizedPath}`;
}

/**
 * Rotate the HttpOnly refresh cookie once for every group of concurrent callers.
 *
 * Hasura data-provider requests refresh proactively before sending an expired
 * access token, while backend requests refresh after a 401. Both paths must
 * share this promise: refresh-token rotation is single-use, so parallel POSTs
 * with the same cookie make the losing request look like token reuse.
 *
 * The promise covers one tab; `withRefreshLock` covers all tabs of the browser: they share the cookie, and the server
 * answers 401 to a cookie another tab has just rotated — that tab would land on /login (seen on stage, 28.12.2026).
 */
export async function refreshAuthSession(): Promise<RefreshResponse> {
  if (!refreshPromise) {
    const sessionVersionAtStart = authSession.getAccessTokenVersion();
    refreshPromise = withRefreshLock(async () => {
      // A login or logout may have happened while another tab held the lock: do not rotate its cookie.
      if (authSession.getAccessTokenVersion() !== sessionVersionAtStart) throw refreshSupersededError();
      return fetch(buildApiUrl(apiRoutes.auth.refresh), {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
        },
      });
    })
      .then(async (response) => {
        if (!response.ok) {
          const body = (await readJsonBody(response)) as BackendErrorBody | null;
          throw createApiErrorFromBody(response.status, response.statusText, body);
        }

        const data = (await readJsonBody(response)) as RefreshResponse | null;
        if (!data?.accessToken || !data.user) {
          throw new ApiError({
            code: 'RESPONSE_PARSE_ERROR',
            message: 'Некорректный ответ сервера',
            status: response.status,
          });
        }

        // Logout or a newer login may complete while this request is in
        // flight. Never let the stale response resurrect or overwrite that
        // authoritative session transition.
        const supersedingSession = getSupersedingSession(sessionVersionAtStart);
        if (supersedingSession) {
          return supersedingSession;
        }
        if (authSession.getAccessTokenVersion() !== sessionVersionAtStart) {
          throw refreshSupersededError();
        }

        authSession.setAccessToken(data.accessToken);
        authSession.setUser(data.user);

        return data;
      })
      .catch((error: unknown) => {
        // A newer login wins even when this older refresh ends with 401,
        // malformed JSON, or a transport error. A logout has no replacement
        // session, so callers still receive the superseded error.
        const supersedingSession = getSupersedingSession(sessionVersionAtStart);
        if (supersedingSession) {
          return supersedingSession;
        }
        if (authSession.getAccessTokenVersion() !== sessionVersionAtStart) {
          throw refreshSupersededError();
        }
        if (error instanceof ApiError && error.status === 401) {
          authSession.expire();
        }
        throw error;
      })
      .finally(() => {
        refreshPromise = null;
      });
  }

  return refreshPromise;
}

const REFRESH_LOCK_NAME = 'erp.auth.refresh';

/**
 * The next tab starts its request only after this tab's response, i.e. already with the rotated cookie. There is no
 * waiting limit on purpose: refreshing beside a slow holder is the very race. A closed or crashed tab frees the lock.
 */
async function withRefreshLock(run: () => Promise<Response>): Promise<Response> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks?.request) return run();

  let started = false;
  try {
    return await locks.request(REFRESH_LOCK_NAME, () => {
      started = true;
      return run();
    });
  } catch (error) {
    // Locks may be unavailable to the document (SecurityError): refresh without them, as before.
    if (started) throw error;
    return run();
  }
}

function getSupersedingSession(sessionVersionAtStart: number): RefreshResponse | null {
  if (authSession.getAccessTokenVersion() === sessionVersionAtStart) return null;

  const accessToken = authSession.getAccessToken();
  const user = authSession.getUser();
  return accessToken && user ? { accessToken, user } : null;
}

function refreshSupersededError(): ApiError {
  return new ApiError({
    code: 'AUTH_REFRESH_SUPERSEDED',
    message: 'Обновление сессии отменено более новым состоянием',
    status: 409,
  });
}

async function refreshAccessToken(): Promise<string | null> {
  try {
    const response = await refreshAuthSession();
    return response.accessToken;
  } catch (error) {
    if (error instanceof ApiError && error.code === 'AUTH_REFRESH_SUPERSEDED') {
      return authSession.getAccessToken();
    }
    return null;
  }
}

async function request<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const response = await rawRequest(path, options);

  if (!response.ok) {
    const body = (await readJsonBody(response)) as BackendErrorBody | null;
    const error = createApiErrorFromBody(response.status, response.statusText, body);
    if (response.status === 429) error.retryAfter = response.headers?.get?.('Retry-After') ?? undefined;
    throw error;
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const body = await readResponseBody(response);
  return body as T;
}

async function download(
  path: string,
  options: RequestOptions = {},
): Promise<{ blob: Blob; fileName: string | null; status: number }> {
  const response = await rawRequest(path, {
    ...options,
    method: options.method ?? 'GET',
  });

  if (!response.ok) {
    const body = (await readJsonBody(response)) as BackendErrorBody | null;
    throw createApiErrorFromBody(response.status, response.statusText, body);
  }

  return {
    blob: await response.blob(),
    fileName: parseContentDispositionFileName(response.headers.get('Content-Disposition')),
    status: response.status,
  };
}

function assertNotAborted(signal: AbortSignal | null | undefined) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
}

function currentActorId(): string | null {
  const id = authSession.getUser()?.id;
  return id == null ? null : String(id);
}

/**
 * Another tab may have signed in as someone else: a refresh then answers with THEIR session (one cookie per browser) and
 * this tab becomes that user. A command given by the previous user must not leave under the new name; a read may, it
 * returns what the new user is allowed to see.
 */
function assertSameActor(actor: string | null, options: RequestOptions): void {
  const method = (options.method ?? 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') return;
  const current = currentActorId();
  if (actor === null || current === null || current === actor) return;
  throw identityChangedError();
}

function identityChangedError(): ApiError {
  return new ApiError({
    code: 'AUTH_IDENTITY_CHANGED',
    message: 'В браузере вошёл другой пользователь. Действие не выполнено.',
    status: 409,
  });
}

/**
 * For handlers that refresh before a command to act with fresh permissions. A failed refresh does not stop the command
 * (its own request decides); a session of another user does.
 */
export async function refreshBeforeCommand(): Promise<void> {
  const actor = currentActorId();
  await refreshAuthSession().catch(() => undefined);
  const current = currentActorId();
  if (actor !== null && current !== null && current !== actor) throw identityChangedError();
}

async function rawRequest(
  path: string,
  options: RequestOptions = {},
  retryOnUnauthorized = true,
  actor = currentActorId(),
): Promise<Response> {
  assertNotAborted(options.signal);
  const requestAccessToken = await getRequestAccessToken(options);
  // A shared refresh can switch accounts. A session-bound caller may have
  // cancelled this request while awaiting that refresh, including on a retry.
  assertNotAborted(options.signal);
  assertSameActor(actor, options);
  const response = await fetch(buildApiUrl(path), buildRequestInit(options, requestAccessToken));
  assertNotAborted(options.signal);

  if (response.status !== 401 || !retryOnUnauthorized || options.skipAuthRefresh) {
    return response;
  }

  const currentAccessToken = authSession.getAccessToken();
  if (currentAccessToken && currentAccessToken !== requestAccessToken) {
    assertSameActor(actor, options);
    return rawRequest(path, options, false, actor);
  }

  const newAccessToken = await refreshAccessToken();
  assertNotAborted(options.signal);
  if (newAccessToken) {
    assertSameActor(actor, options);
    return rawRequest(path, options, false, actor);
  }

  authSession.expire();
  return response;
}

async function getRequestAccessToken(options: RequestOptions): Promise<string | null> {
  const accessToken = authSession.getAccessToken();
  if (
    !accessToken
    || options.skipAuthRefresh
    || !isJwtExpiringSoon(accessToken)
  ) {
    return accessToken;
  }

  try {
    return (await refreshAuthSession()).accessToken;
  } catch (error) {
    if (canUseAccessTokenAfterEarlyRefreshFailure(accessToken, error)) {
      return accessToken;
    }
    if (error instanceof ApiError && error.status === 401) {
      authSession.expire();
    }
    throw error;
  }
}

export function getJwtExpirationTime(token: string): number | null {
  const payloadPart = token.split('.')[1];
  if (!payloadPart) return null;

  try {
    const normalized = payloadPart.replace(/-/g, '+').replace(/_/g, '/');
    const padding = '='.repeat((4 - (normalized.length % 4)) % 4);
    const payload = JSON.parse(atob(`${normalized}${padding}`)) as { exp?: unknown };
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

export function canUseAccessTokenAfterEarlyRefreshFailure(
  token: string,
  error: unknown,
): boolean {
  const expiresAt = getJwtExpirationTime(token);
  if (expiresAt === null || expiresAt <= Date.now()) return false;

  // A refresh-side outage must not reject a business request whose bearer is
  // still valid. Auth/client failures stay fail-closed; 401 retry remains the
  // fallback if the server rejects this bearer anyway.
  return !(error instanceof ApiError)
    || error.status >= 500
    || error.code === 'RESPONSE_PARSE_ERROR';
}

function isJwtExpiringSoon(token: string): boolean {
  const expiresAt = getJwtExpirationTime(token);
  // Preserve support for opaque/non-JWT tokens; backend 401 retry remains the fallback.
  // Refresh before the boundary so network latency or small client/server clock
  // differences cannot turn the first business request into a visible 401.
  return expiresAt !== null && expiresAt <= Date.now() + ACCESS_TOKEN_REFRESH_WINDOW_MS;
}

function buildRequestInit(options: RequestOptions, token = authSession.getAccessToken()): RequestInit {
  const { skipAuthRefresh: _skipAuthRefresh, ...requestOptions } = options;
  const headers = new Headers(requestOptions.headers);
  const isFormData = isFormDataBody(requestOptions.body);

  if (!isFormData && requestOptions.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  return {
    ...requestOptions,
    credentials: requestOptions.credentials ?? 'include',
    headers,
  };
}

async function readResponseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;

  const contentType = response.headers.get('Content-Type') ?? '';
  if (contentType.includes('application/json')) {
    try {
      return JSON.parse(text);
    } catch {
      // The backend DID respond — surface this as an ApiError so callers
      // (e.g. the SSO callback) can distinguish it from a transport failure
      // where the request never reached the backend at all.
      throw new ApiError({
        code: 'RESPONSE_PARSE_ERROR',
        message: 'Некорректный ответ сервера',
        status: response.status,
      });
    }
  }

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function readJsonBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function jsonBody(body: unknown): BodyInit | undefined {
  if (body === undefined) return undefined;
  if (isFormDataBody(body)) return body;
  return JSON.stringify(body);
}

function isFormDataBody(body: unknown): body is FormData {
  return typeof FormData !== 'undefined' && body instanceof FormData;
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

export const httpClient = {
  request,
  download,
  raw: rawRequest,

  get: <T>(path: string, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'GET' }),

  post: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>(path, {
      ...options,
      method: 'POST',
      body: jsonBody(body),
    }),

  put: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>(path, {
      ...options,
      method: 'PUT',
      body: jsonBody(body),
    }),

  patch: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>(path, {
      ...options,
      method: 'PATCH',
      body: jsonBody(body),
    }),

  delete: <T>(path: string, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'DELETE' }),
};

export { ApiError };

function parseContentDispositionFileName(value: string | null): string | null {
  if (!value) return null;

  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(value);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }

  const asciiMatch = /filename="([^"]+)"/i.exec(value);
  return asciiMatch?.[1] ?? null;
}
