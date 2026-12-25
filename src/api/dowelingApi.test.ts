import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildCreateDowelingRequest,
  createDowelingIdempotencyKey,
  dowelingApi,
} from './dowelingApi';

describe('dowelingApi', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_API_URL', '');
    vi.stubGlobal('crypto', { randomUUID: () => 'uuid-1' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('buildCreateDowelingRequest trims the name and carries ids + key', () => {
    expect(
      buildCreateDowelingRequest({
        dowelingOrderName: '  Тест присадка  ',
        designEngineerId: 3,
        paymentStatusId: 1,
        idempotencyKey: 'doweling-quick-create:uuid-1',
      }),
    ).toEqual({
      dowelingOrderName: 'Тест присадка',
      designEngineerId: 3,
      paymentStatusId: 1,
      idempotencyKey: 'doweling-quick-create:uuid-1',
    });
  });

  it('createDowelingIdempotencyKey uses the prefix + a uuid', () => {
    expect(createDowelingIdempotencyKey()).toBe('doweling-quick-create:uuid-1');
    expect(createDowelingIdempotencyKey('custom')).toBe('custom:uuid-1');
  });

  it('create POSTs the Bazis project card to /api/v1/bazis/cards', async () => {
    const response = {
      dowelingOrder: { dowelingOrderId: 7, dowelingOrderName: 'Тест присадка', version: 0 },
      requestId: 'request-1',
    };
    const fetchMock = mockFetch(response);

    await expect(
      dowelingApi.create({
        dowelingOrderName: 'Тест присадка',
        designEngineerId: 3,
        paymentStatusId: 1,
        idempotencyKey: 'doweling-quick-create:uuid-1',
      }),
    ).resolves.toEqual(response);

    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/bazis/cards');
    expect(fetchMock.mock.calls[0][1]?.method).toBe('POST');
    const body = String(fetchMock.mock.calls[0][1]?.body);
    expect(body).toContain('"designEngineerId":3');
    expect(body).toContain('"paymentStatusId":1');
    expect(body).toContain('doweling-quick-create:uuid-1');
  });

  it('the card of an XML import without a design engineer is saved with null, not with 0', async () => {
    const { buildUpdateDowelingRequest } = await import('./dowelingApi');
    const context = { expectedVersion: 3, fallbackDate: '2026-12-25', baseOrderIds: [], sendMoney: false };
    expect(buildUpdateDowelingRequest({ doweling_order_name: 'Тест', design_engineer_id: null } as never, context).designEngineerId).toBeNull();
    expect(buildUpdateDowelingRequest({ doweling_order_name: 'Тест', design_engineer_id: '7' } as never, context).designEngineerId).toBe(7);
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
