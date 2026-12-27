import { apiRoutes } from './apiRoutes';
import { authSession } from './authSession';
import { httpClient } from './httpClient';
import { authStorage } from '../utils/auth';
import type {
  OrderDetailColumnPreference,
  ReferenceUsageRequest,
  UpdateUserPreferencesRequest,
  UserPreferencesResponse,
} from './types/profileApi.types';

const PREFERENCES_CACHE_TTL_MS = 30_000;
const preferencesCache = new Map<string, { response: UserPreferencesResponse; expiresAt: number }>();
const preferencesRequests = new Map<string, { forced: boolean; promise: Promise<UserPreferencesResponse> }>();
const preferencesRevisions = new Map<string, number>();
const preferencesWrites = new Map<string, Set<Promise<UserPreferencesResponse>>>();
const layoutWrites = new Map<string, Promise<UserPreferencesResponse>>();

export const profileApi = {
  getPreferences(options: { force?: boolean } = {}): Promise<UserPreferencesResponse> {
    const cacheKey = currentPreferencesCacheKey();
    const writes = preferencesWrites.get(cacheKey);
    if (writes?.size) {
      return Promise.allSettled(writes).then(() => {
        assertCurrentSession(cacheKey);
        return profileApi.getPreferences(options);
      });
    }
    // A second view mounted during a forced refresh must share that fresh read.
    const pending = preferencesRequests.get(cacheKey);
    if (pending) {
      if (!options.force || pending.forced) return pending.promise;
      invalidatePreferences(cacheKey);
    }
    const cached = preferencesCache.get(cacheKey);
    if (!options.force && cached && cached.expiresAt > Date.now()) {
      return Promise.resolve(cached.response);
    }

    const revision = preferencesRevisions.get(cacheKey) ?? 0;
    const request = httpClient.get<UserPreferencesResponse>(apiRoutes.profile.preferences)
      .then((response) => {
        assertCurrentSession(cacheKey);
        if ((preferencesRevisions.get(cacheKey) ?? 0) !== revision) return profileApi.getPreferences();
        cachePreferences(cacheKey, response);
        return response;
      })
      .finally(() => {
        if (preferencesRequests.get(cacheKey)?.promise === request) {
          preferencesRequests.delete(cacheKey);
        }
      });
    preferencesRequests.set(cacheKey, { forced: !!options.force, promise: request });
    return request;
  },

  updatePreferences(request: UpdateUserPreferencesRequest): Promise<UserPreferencesResponse> {
    return writePreferences((signal) => httpClient.patch<UserPreferencesResponse>(apiRoutes.profile.preferences, request, { signal }));
  },

  async getTableColumns({ force = true } = {}) {
    const key = currentPreferencesCacheKey();
    // Both mounts and reopened dialogs must wait for the full read-modify-write.
    // A failed save belongs to the writer. Readers can still load the persisted layout.
    for (;;) {
      while (layoutWrites.has(key)) {
        await layoutWrites.get(key)?.catch(() => undefined);
        assertCurrentSession(key);
      }
      const columns = await readTableColumns(force);
      assertCurrentSession(key);
      if (!layoutWrites.has(key)) return columns;
    }
  },

  /** The server replaces the layout map. Never build it from an uninitialized screen or a stale mount. */
  async updateTableColumns(table: string, layout: OrderDetailColumnPreference): Promise<UserPreferencesResponse> {
    const key = currentPreferencesCacheKey();
    const queued = (layoutWrites.get(key) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      assertCurrentSession(key);
      const columns = await readTableColumns();
      assertCurrentSession(key);
      return profileApi.updatePreferences({ orderDetailColumns: { ...columns, [table]: layout } });
    });
    layoutWrites.set(key, queued);
    try {
      return await queued;
    } finally {
      if (layoutWrites.get(key) === queued) layoutWrites.delete(key);
    }
  },

  promoteReferenceUsage(request: ReferenceUsageRequest): Promise<UserPreferencesResponse> {
    return writePreferences((signal) => httpClient.post<UserPreferencesResponse>(apiRoutes.profile.referenceUsage, request, { signal }));
  },

  /** A change from another tab also supersedes any GET already in flight. */
  invalidatePreferences(): void {
    invalidatePreferences(currentPreferencesCacheKey());
  },
};

// The writer must not await its own queue.
async function readTableColumns(force = true) {
  const { preferences } = await profileApi.getPreferences({ force });
  const columns = preferences.orderDetailColumns;
  if (!columns || typeof columns !== 'object' || Array.isArray(columns)) throw new Error('Missing table layouts');
  return columns;
}

async function writePreferences(send: (signal: AbortSignal) => Promise<UserPreferencesResponse>): Promise<UserPreferencesResponse> {
  const key = currentPreferencesCacheKey();
  const pending = preferencesWrites.get(key) ?? new Set<Promise<UserPreferencesResponse>>();
  const overlaps = pending.size > 0;
  const revision = invalidatePreferences(key);
  const controller = new AbortController();
  const unsubscribe = authSession.subscribeBeforeClear(() => controller.abort());
  let request: Promise<UserPreferencesResponse> | undefined;
  try {
    request = send(controller.signal);
    pending.add(request);
    preferencesWrites.set(key, pending);
    const response = await request;
    assertCurrentSession(key);
    // Overlapping writes can commit in either order. The next reader must get the server snapshot.
    if (!overlaps && preferencesRevisions.get(key) === revision) {
      cachePreferences(key, response);
    }
    return response;
  } finally {
    unsubscribe();
    if (request) pending.delete(request);
    if (!pending.size && preferencesWrites.get(key) === pending) preferencesWrites.delete(key);
  }
}

function clearPreferencesCache(): void {
  preferencesCache.clear();
  preferencesRequests.clear();
  preferencesRevisions.clear();
  preferencesWrites.clear();
  layoutWrites.clear();
}

authSession.subscribeBeforeClear(clearPreferencesCache);
export const resetProfilePreferencesCacheForTests = clearPreferencesCache;

export function currentPreferencesUserId(): string | null {
  const id = authSession.getUser()?.id ?? (typeof localStorage === 'undefined' ? null : authStorage.getUser()?.id);
  return id == null ? null : String(id);
}

function currentPreferencesCacheKey(): string {
  const userId = currentPreferencesUserId();
  const actor = userId == null ? `session:${authSession.getAccessTokenVersion()}` : `user:${userId}`;
  return `${authSession.getSessionGeneration()}:${actor}`;
}

function assertCurrentSession(key: string) {
  if (currentPreferencesCacheKey() !== key) throw new DOMException('Session changed', 'AbortError');
}

function cachePreferences(cacheKey: string, response: UserPreferencesResponse): void {
  preferencesCache.set(cacheKey, {
    response,
    expiresAt: Date.now() + PREFERENCES_CACHE_TTL_MS,
  });
}

function invalidatePreferences(cacheKey: string): number {
  const revision = (preferencesRevisions.get(cacheKey) ?? 0) + 1;
  preferencesRevisions.set(cacheKey, revision);
  preferencesCache.delete(cacheKey);
  preferencesRequests.delete(cacheKey);
  return revision;
}
