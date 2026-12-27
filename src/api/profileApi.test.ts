import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authSession } from './authSession';
import { httpClient } from './httpClient';
import { profileApi, resetProfilePreferencesCacheForTests } from './profileApi';
import type { UserPreferencesResponse } from './types/profileApi.types';

const preferencesResponse: UserPreferencesResponse = {
  preferences: {
    themeMode: 'light',
    uiSize: 'middle',
    orderDetailColumns: {},
  },
};

describe('profileApi preferences request sharing', () => {
  beforeEach(() => {
    resetProfilePreferencesCacheForTests();
    authSession.setUser({
      id: '7',
      username: 'manager',
      role: 'manager',
      permissions: [],
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetProfilePreferencesCacheForTests();
    authSession.clear();
  });

  it('coalesces concurrent reads and reuses the fresh user-scoped response', async () => {
    const get = vi.spyOn(httpClient, 'get').mockResolvedValue(preferencesResponse);

    const first = profileApi.getPreferences();
    const second = profileApi.getPreferences();
    await expect(Promise.all([first, second])).resolves.toEqual([
      preferencesResponse,
      preferencesResponse,
    ]);
    await expect(profileApi.getPreferences()).resolves.toBe(preferencesResponse);

    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('/api/v1/me/preferences');
  });

  it('shares an explicit focus refresh with readers even when the previous snapshot is still cached', async () => {
    const updated = { preferences: { ...preferencesResponse.preferences, orderCutExpanded: true } };
    const get = vi.spyOn(httpClient, 'get').mockResolvedValueOnce(preferencesResponse).mockResolvedValueOnce(updated);

    await profileApi.getPreferences();
    const refresh = profileApi.getPreferences({ force: true });
    await expect(profileApi.getPreferences()).resolves.toBe(updated);
    await expect(refresh).resolves.toBe(updated);

    expect(get).toHaveBeenCalledTimes(2);
  });

  it('keeps anonymous bootstrap reads scoped to the current token version', async () => {
    authSession.clear();
    const get = vi.spyOn(httpClient, 'get').mockResolvedValue(preferencesResponse);
    await profileApi.getPreferences();
    authSession.setAccessToken('test-session');
    await profileApi.getPreferences();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('stores mutation responses as the new shared preference snapshot', async () => {
    const updated: UserPreferencesResponse = {
      preferences: { ...preferencesResponse.preferences, uiSize: 'compact' },
    };
    const get = vi.spyOn(httpClient, 'get').mockResolvedValue(preferencesResponse);
    vi.spyOn(httpClient, 'patch').mockResolvedValue(updated);

    await profileApi.updatePreferences({ uiSize: 'compact' });
    await expect(profileApi.getPreferences()).resolves.toBe(updated);

    expect(get).not.toHaveBeenCalled();
  });

  it('re-reads after overlapping layout, cut mode and reference responses return out of order', async () => {
    const saved = { preferences: { ...preferencesResponse.preferences, orderCutExpanded: true } };
    let finishLayout!: (value: UserPreferencesResponse) => void;
    let finishReference!: (value: UserPreferencesResponse) => void;
    vi.spyOn(httpClient, 'patch')
      .mockReturnValueOnce(new Promise<UserPreferencesResponse>((resolve) => { finishLayout = resolve; }))
      .mockResolvedValueOnce(saved);
    vi.spyOn(httpClient, 'post')
      .mockReturnValueOnce(new Promise<UserPreferencesResponse>((resolve) => { finishReference = resolve; }));
    const get = vi.spyOn(httpClient, 'get').mockResolvedValue(saved);

    const layout = profileApi.updatePreferences({ orderDetailColumns: {} });
    const usage = profileApi.promoteReferenceUsage({ resource: 'films', entityId: 7 });
    await profileApi.updatePreferences({ orderCutExpanded: true });
    const openingAnotherOrder = profileApi.getPreferences();
    expect(get).not.toHaveBeenCalled();
    finishReference(preferencesResponse);
    finishLayout(preferencesResponse);
    await Promise.all([layout, usage]);
    await expect(openingAnotherOrder).resolves.toBe(saved);
    await expect(profileApi.getPreferences()).resolves.toBe(saved);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('keeps a late mutation out of the next session of the same operator', async () => {
    let finish!: (value: UserPreferencesResponse) => void;
    vi.spyOn(httpClient, 'patch')
      .mockReturnValueOnce(new Promise<UserPreferencesResponse>((resolve) => { finish = resolve; }));
    const get = vi.spyOn(httpClient, 'get').mockResolvedValue(preferencesResponse);
    const previous = profileApi.updatePreferences({ orderCutExpanded: true });
    const actor = authSession.getUser();
    authSession.clear();
    authSession.setUser(actor);
    finish({ preferences: { ...preferencesResponse.preferences, orderCutExpanded: true } });
    await expect(previous).rejects.toMatchObject({ name: 'AbortError' });
    await expect(profileApi.getPreferences()).resolves.toBe(preferencesResponse);
    expect(get).toHaveBeenCalledOnce();
  });

  it('discards the older in-flight response when another tab invalidates the snapshot', async () => {
    let finish!: (value: UserPreferencesResponse) => void;
    const saved = { preferences: { ...preferencesResponse.preferences, orderCutExpanded: true } };
    const get = vi.spyOn(httpClient, 'get')
      .mockReturnValueOnce(new Promise<UserPreferencesResponse>((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce(saved);
    const stale = profileApi.getPreferences();
    profileApi.invalidatePreferences();
    await expect(profileApi.getPreferences({ force: true })).resolves.toBe(saved);
    finish(preferencesResponse);
    await expect(stale).resolves.toBe(saved);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('supersedes a pending ordinary GET on focus and shares the forced response', async () => {
    const saved = { preferences: { ...preferencesResponse.preferences, orderCutExpanded: true } };
    let finish!: (value: UserPreferencesResponse) => void;
    const get = vi.spyOn(httpClient, 'get')
      .mockReturnValueOnce(new Promise<UserPreferencesResponse>((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce(saved);
    const stale = profileApi.getPreferences();
    const refresh = profileApi.getPreferences({ force: true });
    const anotherView = profileApi.getPreferences({ force: true });
    finish(preferencesResponse);
    await expect(Promise.all([stale, refresh, anotherView])).resolves.toEqual([saved, saved, saved]);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('does not start a new refresh on an already cancelled 401 response', async () => {
    authSession.setAccessToken('previous-session');
    const fetch = vi.fn(async () => {
      authSession.clear();
      return Response.json({}, { status: 401 });
    });
    vi.stubGlobal('fetch', fetch);
    await expect(profileApi.updatePreferences({ orderCutExpanded: true })).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).toHaveBeenCalledOnce();
    expect(authSession.getUser()).toBeNull();
  });

  it.each(['proactive refresh', '401 retry'])('does not send one actor’s change as another after %s', async (scenario) => {
    const jwt = `test.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 10 }))}.test`;
    authSession.setAccessToken(scenario === '401 retry' ? 'first-session' : jwt);
    const other = { ...authSession.getUser()!, id: '8' };
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url.endsWith('/auth/refresh')) return Response.json({ user: other, accessToken: 'next-session' });
      requests.push(new Headers(init.headers).get('Authorization') ?? '');
      return Response.json({}, { status: 401 });
    });

    await expect(profileApi.updatePreferences({ orderCutExpanded: true })).rejects.toMatchObject({ name: 'AbortError' });
    expect(authSession.getUser()?.id).toBe('8');
    expect(requests).toEqual(scenario === '401 retry' ? ['Bearer first-session'] : []);
  });

  it('keeps the edit layout when opening a card, toggling the cut column and saving the show layout overlap', async () => {
    const edit = { order: ['height'], hidden: ['width'] };
    const show = { order: ['height', 'cut_job'], hidden: [] };
    const updated = { ...show, hidden: ['cut_job'] };
    const columns = { orderShow: show, orderEdit: edit };
    const original = { preferences: { ...preferencesResponse.preferences, orderDetailColumns: columns } };
    const expanded = { preferences: { ...original.preferences, orderCutExpanded: true } };
    let finishOpen!: (value: UserPreferencesResponse) => void;
    let finishToggle!: (value: UserPreferencesResponse) => void;
    vi.spyOn(httpClient, 'get')
      .mockReturnValueOnce(new Promise<UserPreferencesResponse>((ok) => { finishOpen = ok; }))
      .mockResolvedValue(expanded);
    const patch = vi.spyOn(httpClient, 'patch')
      .mockReturnValueOnce(new Promise<UserPreferencesResponse>((ok) => { finishToggle = ok; }))
      .mockResolvedValue(expanded);
    const open = profileApi.getPreferences();
    const toggle = profileApi.updatePreferences({ orderCutExpanded: true });
    finishOpen(original);
    const layout = profileApi.updateTableColumns('orderShow', updated);
    await Promise.resolve();
    expect(patch).toHaveBeenCalledOnce();
    finishToggle(expanded);
    await Promise.all([open, toggle, layout]);
    expect(patch.mock.calls[1][1]).toEqual({ orderDetailColumns: { orderShow: updated, orderEdit: edit } });
  });

  it('opens a new dialog only after queued layout reads and writes have completed', async () => {
    let release!: (value: UserPreferencesResponse) => void;
    let current = preferencesResponse;
    vi.spyOn(httpClient, 'get')
      .mockReturnValueOnce(new Promise<UserPreferencesResponse>((ok) => { release = ok; }))
      .mockImplementation(async () => current);
    vi.spyOn(httpClient, 'patch').mockImplementation(async (_path, body) => {
      current = { preferences: { ...current.preferences, ...(body as UserPreferencesResponse['preferences']) } };
      return current;
    });
    const layout = { order: ['height', 'cut_job'], hidden: ['cut_job'] };
    const first = profileApi.updateTableColumns('orderShow', layout);
    const last = profileApi.updateTableColumns('orderShow', { ...layout, hidden: ['cut_job', 'height'] });
    const reopen = profileApi.getTableColumns();
    const nextCard = profileApi.getTableColumns({ force: false });
    release(preferencesResponse);
    await expect(reopen).resolves.toMatchObject({ orderShow: { hidden: ['cut_job', 'height'] } });
    await expect(nextCard).resolves.toMatchObject({ orderShow: { hidden: ['cut_job', 'height'] } });
    await Promise.all([first, last]);
  });

  it('lets a reopened settings dialog read the saved columns after an earlier PATCH fails', async () => {
    const get = vi.spyOn(httpClient, 'get').mockResolvedValue(preferencesResponse);
    vi.spyOn(httpClient, 'patch').mockRejectedValue(new Error('offline'));
    const save = profileApi.updateTableColumns('orderShow', { order: ['cut_job'], hidden: ['cut_job'] });
    const reopen = profileApi.getTableColumns();
    await expect(save).rejects.toThrow('offline');
    await expect(reopen).resolves.toEqual({});
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('refuses to replace layouts if the current map cannot be read', async () => {
    const patch = vi.spyOn(httpClient, 'patch');
    vi.spyOn(httpClient, 'get').mockRejectedValue(new Error('offline'));
    await expect(profileApi.updateTableColumns('orderShow', { order: [], hidden: [] })).rejects.toThrow('offline');
    expect(patch).not.toHaveBeenCalled();
  });
});
