// Only the public display code crosses a login redirect, in storage local to this tab.
type RequestCode = { code: string; until: number };
const lifetime = 120_000;
const route = '/corel-connect';
const ssoKey = 'corel.pendingSso';
const loginKey = 'corel.pendingLogin';
const returnKey = 'corel.return';
let pending: RequestCode | undefined;
let expiredReturn = false;

function take(key: string, state?: string): RequestCode | undefined {
  try {
    const saved = sessionStorage.getItem(key);
    if (!saved) return;
    sessionStorage.removeItem(key);
    const value = JSON.parse(saved);
    const now = Date.now();
    if (value?.state === state && typeof value?.code === 'string' &&
        /^[A-F0-9]{10}$/.test(value.code) && Number.isSafeInteger(value.until) &&
        (value.until > now || key === returnKey) && value.until <= now + lifetime) {
      return { code: value.code, until: value.until };
    }
  } catch { /* Missing tab storage or invalid data cannot restore a pairing. */ }
}

export function captureCorelLaunch() {
  clearLaunch();
  const { pathname, search, hash } = window.location;
  const returning = take(returnKey);
  const login = take(loginKey);
  if (pathname === '/login' && !hash && !search) {
    pending = login;
    return;
  }
  if (pathname !== route) return;
  take(ssoKey);
  if (!hash) {
    if (!search) pending = returning;
    return;
  }
  window.history.replaceState(window.history.state, '', route);
  expiredReturn = !search && hash === '#expired';
  const match = /^#pair=([A-F0-9]{10})$/.exec(hash);
  if (!search && match) pending = { code: match[1], until: Date.now() + lifetime };
}

export function currentLaunch() {
  return pending && pending.until > Date.now() ? pending : undefined;
}

// An expired return is only for explaining the timeout, never for a new redirect.
export function launchExpired() {
  return expiredReturn || (pending !== undefined && pending.until <= Date.now());
}

export function clearLaunch() {
  expiredReturn = false;
  pending = undefined;
}

// A 401 can replace the whole document before either login handler runs.
export function preserveCorelLogin(pathname: string) {
  const request = currentLaunch();
  clearLaunch();
  if (pathname !== route || !request) return;
  try {
    sessionStorage.setItem(loginKey, JSON.stringify(request));
  } catch { /* Continue ordinary login without restoring the pairing. */ }
}

function returnTarget(request: RequestCode | undefined, fallback: string) {
  if (request) {
    try {
      sessionStorage.setItem(returnKey, JSON.stringify(request));
      return route;
    } catch { /* Ordinary ERP login still succeeds. */ }
  }
  return fallback;
}

export function corelReturnTarget(fallback: string) {
  const request = currentLaunch();
  // A bootstrap 401 may precede the expiry bridge. Refine then supplies
  // ?to=/corel-connect. Carry only the timeout, never a stale code.
  const expired = launchExpired() && fallback === route;
  clearLaunch();
  if (expired) return route + '#expired';
  return returnTarget(request, fallback);
}

function bind(request: RequestCode | undefined, authorizeUrl: string) {
  if (!request) return;
  try {
    const state = new URL(authorizeUrl).searchParams.get('state');
    if (state) sessionStorage.setItem(ssoKey, JSON.stringify({ ...request, state }));
  } catch { /* Storage restrictions must not break normal ERP login. */ }
}

export function beforeCorelSso(authorizeUrl: string) {
  take(ssoKey);
  bind(currentLaunch(), authorizeUrl);
}

export function rebindCorelSso(previousState: string | null, authorizeUrl: string) {
  if (previousState) bind(take(ssoKey, previousState), authorizeUrl);
}

export function afterCorelSso(state: string): string {
  return state ? returnTarget(take(ssoKey, state), '/') : '/';
}
