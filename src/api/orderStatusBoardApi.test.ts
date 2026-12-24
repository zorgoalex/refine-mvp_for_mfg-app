import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { orderStatusBoardApi } from './orderStatusBoardApi';

describe('orderStatusBoardApi MDF manual moves', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_API_URL', '');
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('lists shared MDF manual moves from the backend board endpoint', async () => {
    const response = {
      generatedAt: '2026-08-11T00:00:00.000Z',
      moves: [],
    };
    const fetchMock = mockFetch(response);

    await expect(orderStatusBoardApi.listMdfManualMoves()).resolves.toEqual(response);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/orders/status-board/mdf-manual-moves',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('can bypass browser cache when listing shared MDF manual moves', async () => {
    const response = {
      generatedAt: '2026-08-11T00:00:00.000Z',
      moves: [],
    };
    const fetchMock = mockFetch(response);

    await expect(
      orderStatusBoardApi.listMdfManualMoves({ cache: 'no-store' }),
    ).resolves.toEqual(response);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/orders/status-board/mdf-manual-moves',
      expect.objectContaining({ method: 'GET', cache: 'no-store' }),
    );
  });

  it('reuses a matching prefetched board batch once', async () => {
    const response = {
      generatedAt: '2026-08-11T00:00:00.000Z',
      filterKey: 'production',
      columns: [],
    };
    const fetchMock = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify(response), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const query = {
      board: 'production' as const,
      limit: 60,
      includeDone: true,
      orderIds: [1, 2],
      sortBy: 'orderNumber' as const,
      sortOrder: 'asc' as const,
    };

    const prefetched = orderStatusBoardApi.prefetchGet(query);
    expect(orderStatusBoardApi.hasPrefetchedGet(query)).toBe(true);
    const consumed = orderStatusBoardApi.consumePrefetchedGet(query, { cache: 'no-store' });
    expect(orderStatusBoardApi.hasPrefetchedGet(query)).toBe(false);
    await Promise.all([prefetched, consumed]);
    await orderStatusBoardApi.consumePrefetchedGet(query, { cache: 'no-store' });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reads the board again once the prefetched batches are dropped', async () => {
    const fetchMock = mockFetch({ columns: [] }, { columns: [] });
    const query = { board: 'production' as const, orderIds: [1, 2] };

    await orderStatusBoardApi.prefetchGet(query);
    orderStatusBoardApi.dropPrefetched();
    expect(orderStatusBoardApi.hasPrefetchedGet(query)).toBe(false);
    await orderStatusBoardApi.consumePrefetchedGet(query, { cache: 'no-store' });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('saves and clears a card move with encoded card identity', async () => {
    const upsertResponse = {
      generatedAt: '2026-08-11T00:00:00.000Z',
      changed: true,
      move: {
        cardKind: 'bath',
        cardId: 'cut-result:42',
        targetColumn: 'completed_baths',
        version: 2,
        createdAt: '2026-08-11T00:00:00.000Z',
        createdByUserId: 7,
        updatedAt: '2026-08-11T00:00:01.000Z',
        updatedByUserId: 7,
      },
      auditId: 'audit-1',
    };
    const deleteResponse = {
      generatedAt: '2026-08-11T00:00:02.000Z',
      cardKind: 'bath',
      cardId: 'cut-result:42',
      deleted: true,
      auditId: 'audit-2',
    };
    const fetchMock = mockFetch(upsertResponse, deleteResponse);

    await expect(
      orderStatusBoardApi.upsertMdfManualMove('bath', 'cut-result:42', 'completed_baths'),
    ).resolves.toEqual(upsertResponse);
    await expect(
      orderStatusBoardApi.deleteMdfManualMove('bath', 'cut-result:42'),
    ).resolves.toEqual(deleteResponse);

    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/orders/status-board/mdf-manual-moves/bath/cut-result%3A42');
    expect(fetchMock.mock.calls[0][1]?.method).toBe('PUT');
    expect(fetchMock.mock.calls[0][1]?.body).toBe(JSON.stringify({ targetColumn: 'completed_baths' }));
    expect(fetchMock.mock.calls[1][0]).toBe('/api/v1/orders/status-board/mdf-manual-moves/bath/cut-result%3A42');
    expect(fetchMock.mock.calls[1][1]?.method).toBe('DELETE');
  });

  it('normalizes safe card ids before building the request path', async () => {
    const fetchMock = mockFetch({
      generatedAt: '2026-08-11T00:00:00.000Z',
      changed: false,
      move: {
        cardKind: 'packet',
        cardId: 'packet-1',
        targetColumn: 'completed',
        version: 1,
        createdAt: '2026-08-11T00:00:00.000Z',
        createdByUserId: null,
        updatedAt: '2026-08-11T00:00:00.000Z',
        updatedByUserId: null,
      },
    });

    await orderStatusBoardApi.upsertMdfManualMove('packet', ' packet-1 ', 'completed');

    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/orders/status-board/mdf-manual-moves/packet/packet-1');
  });

  it('rejects unsafe card ids before fetch', () => {
    const fetchMock = mockFetch({});
    expect(() => orderStatusBoardApi.upsertMdfManualMove('packet', '../bad', 'completed')).toThrow('Invalid cardId');
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('sends identical proof and idempotency headers on explicit retries and delete', async () => {
    const fetchMock=mockFetch({ jobId: 'job' },{ jobId: 'job' },{ jobId: 'clear' });
    const command={ sourceToken: 'a'.repeat(64),idempotencyKey: 'mdf:test-1' };
    await orderStatusBoardApi.upsertMdfManualMove('packet','p','completed',command);
    await orderStatusBoardApi.upsertMdfManualMove('packet','p','completed',command);
    await orderStatusBoardApi.deleteMdfManualMove('packet','p',command);
    for (const [,options] of fetchMock.mock.calls) {
      expect(new Headers(options.headers).get('X-Mdf-Source-Token')).toBe(command.sourceToken);
      expect(new Headers(options.headers).get('Idempotency-Key')).toBe(command.idempotencyKey);
    }
    expect(fetchMock.mock.calls[0][1].body).toBe(fetchMock.mock.calls[1][1].body);
  });
  it.each([
    { sourceToken: 'a'.repeat(64) },{ idempotencyKey: 'key' },
    { sourceToken: 'wrong',idempotencyKey: 'key' },
    { sourceToken: 'a'.repeat(64),idempotencyKey: 'invalid key' },
  ])('rejects incomplete or malformed command metadata before fetch: %o',command => {
    const fetchMock=mockFetch({});
    expect(() => orderStatusBoardApi.upsertMdfManualMove('packet','p','completed',command as never)).toThrow();
    expect(() => orderStatusBoardApi.deleteMdfManualMove('packet','p',command as never)).toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('reads engine bath duplicates in chunks of ≤ 100 valid ids', async () => {
    const ids = Array.from({ length: 150 }, (_, i) => `cut-result:${i + 1}`);
    const fetchMock = mockFetch({ generatedAt: 'a', baths: [{ bathCardId: 'cut-result:1' }] },
      { generatedAt: 'b', baths: [{ bathCardId: 'cut-result:120' }] });
    const baths = await orderStatusBoardApi.listMdfBathDuplicates([...ids, 'packet:1']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const first = new URL(String(fetchMock.mock.calls[0][0]), 'http://x');
    expect(first.pathname).toBe('/api/v1/orders/status-board/mdf-bath-duplicates');
    expect(first.searchParams.get('bathCardIds')!.split(',')).toHaveLength(100);
    expect(baths.map(b => b.bathCardId)).toEqual(['cut-result:1', 'cut-result:120']);
  });

  it('posts a bath duplicate decision with its idempotency key and validates it before fetch', async () => {
    const response = { generatedAt: 'now', resolution: { resolutionId: 1 }, auditId: '5', replayed: false };
    const fetchMock = mockFetch(response);
    const request = { bathCardId: 'cut-result:868', otherBathCardId: 'cut-result:854', action: 'keep_both' as const,
      expectedDigest: 'd'.repeat(64) };
    await expect(orderStatusBoardApi.resolveMdfBathDuplicate(request, 'bath-dup:1234')).resolves.toEqual(response);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/orders/status-board/mdf-bath-duplicates/resolve');
    expect(fetchMock.mock.calls[0][1]?.method).toBe('POST');
    expect(fetchMock.mock.calls[0][1]?.body).toBe(JSON.stringify(request));
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('Idempotency-Key')).toBe('bath-dup:1234');
    expect(() => orderStatusBoardApi.resolveMdfBathDuplicate(request, 'short')).toThrow();
    expect(() => orderStatusBoardApi.resolveMdfBathDuplicate({ ...request, expectedDigest: 'x' }, 'bath-dup:1234')).toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

function mockFetch(...bodies: unknown[]) {
  const fetchMock = vi.fn();
  for (const body of bodies) {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  }
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
