import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../common/errors/api-error';
import { FreecutClient } from './freecut-client';

const request = {
  units: 'mm' as const,
  params: {
    kerf_mm: 2,
    spacing_mm: 1,
    trim_mm: { left: 10, right: 10, top: 10, bottom: 10 },
    objective: 'min_waste' as const,
    include_svg: false,
  },
  stock: [{ id: 'smt-9', width_mm: 2800, height_mm: 2070, qty: 0 }],
  items: [
    { id: 'det-1', width_mm: 600, height_mm: 400, qty: 1, rotation: 'allow_90' as const, pattern_direction: 'none' as const },
  ],
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function client(fetchImpl: typeof fetch) {
  return new FreecutClient({ baseUrl: 'http://freecut:8088', timeoutMs: 5000, fetchImpl });
}

describe('FreecutClient.getVersion', () => {
  it.each(['0.1.0', '0.2.0+20261228.1', '1.0.0-rc.2+12'])('reads only the version %s from the configured engine', async (version) => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, { service: 'freecut', version, extra: true }));
    const freecut = new FreecutClient({ baseUrl: 'http://freecut:8088/', timeoutMs: 12000, fetchImpl });
    await expect(freecut.getVersion()).resolves.toBe(version);
    expect(fetchImpl).toHaveBeenCalledWith('http://freecut:8088/version', {
      method: 'GET', cache: 'no-store', redirect: 'error', signal: expect.any(AbortSignal),
    });
  });

  it('does not contact an unconfigured endpoint', async () => {
    const fetchImpl = vi.fn();
    const freecut = new FreecutClient({ baseUrl: '  ', timeoutMs: 1000, fetchImpl });
    await expect(freecut.getVersion()).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    [202, { service: 'freecut', version: '0.2.0' }],
    [503, { message: 'internal failure' }],
    [200, null],
    [200, { version: '0.2.0' }],
    [200, { service: 'other', version: '0.2.0' }],
    [200, { service: 'freecut', version: 1 }],
    [200, { service: 'freecut', version: '0.2.0+' }],
    [200, { service: 'freecut', version: '00.2.0' }],
    [200, { service: 'freecut', version: '0.2.0-rc.01' }],
    [200, { service: 'freecut', version: '0.2.0 abc' }],
    [200, { service: 'freecut', version: '0.2.0+' + 'x'.repeat(59) }],
    [200, { service: 'freecut', version: '0.2.0', other: 'x'.repeat(1024) }],
  ] as const)('rejects invalid HTTP %i replies (%#)', async (status, body) => {
    await expect(client(async () => jsonResponse(status, body)).getVersion()).resolves.toBeNull();
  });

  it('discards the previous version and upstream failures', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse(200, { service: 'freecut', version: '0.1.0' }))
      .mockResolvedValueOnce(new Response('invalid json'))
      .mockRejectedValueOnce(new Error('private transport error'));
    const freecut = client(fetchImpl);
    await expect(freecut.getVersion()).resolves.toBe('0.1.0');
    await expect(freecut.getVersion()).resolves.toBeNull();
    await expect(freecut.getVersion()).resolves.toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it.each([[100, 100], [15000, 2000]])('bounds the read with an optimize timeout of %i ms', async (timeoutMs, limit) => {
    vi.useFakeTimers();
    try {
      const aborted = vi.fn();
      const freecut = new FreecutClient({
        baseUrl: 'http://freecut:8088',
        timeoutMs,
        fetchImpl: (_, init) => new Promise<Response>((_, reject) => {
          init!.signal!.addEventListener('abort', () => {
            aborted();
            reject(new Error('aborted'));
          });
        }),
      });
      const result = freecut.getVersion();
      await vi.advanceTimersByTimeAsync(limit - 1);
      expect(aborted).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await expect(result).resolves.toBeNull();
      expect(aborted).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('FreecutClient', () => {
  it('POSTs to {baseUrl}/v1/optimize and returns the parsed solution', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, { status: 'ok', solutions: [], unplaced_items: [] }),
    ) as unknown as typeof fetch;

    const result = await client(fetchImpl).optimize(request);

    expect(result.status).toBe('ok');
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe('http://freecut:8088/v1/optimize');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toMatchObject({ units: 'mm' });
  });

  it('maps 422 CONSTRAINT_ERROR to a non-retryable client error carrying the reason', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(422, { status: 'error', error_code: 'CONSTRAINT_ERROR', message: 'too many instances' }),
    ) as unknown as typeof fetch;

    await expect(client(fetchImpl).optimize(request)).rejects.toMatchObject({
      statusCode: 422,
      code: 'FREECUT_CONSTRAINT_ERROR',
    });
  });

  it('maps 422 VALIDATION_ERROR (a request freecut cannot accept) to a validation error, not to «does not fit»', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(422, {
        status: 'error',
        error_code: 'VALIDATION_ERROR',
        message: 'Failed to deserialize the JSON body into the target type: objective: unknown variant `as_imported`',
      }),
    ) as unknown as typeof fetch;

    await expect(client(fetchImpl).optimize(request)).rejects.toMatchObject({
      statusCode: 422,
      code: 'FREECUT_VALIDATION_ERROR',
      details: { freecutStatus: 422, errorCode: 'VALIDATION_ERROR' },
    });
  });

  it('keeps a 422 without a recognisable error code as a constraint error', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(422, { status: 'error', message: 'cannot place' })) as unknown as typeof fetch;
    await expect(client(fetchImpl).optimize(request)).rejects.toMatchObject({ statusCode: 422, code: 'FREECUT_CONSTRAINT_ERROR' });
  });

  it('maps 413 to a request-too-large error', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(413, { status: 'error', error_code: 'CONSTRAINT_ERROR', message: 'body too large' }),
    ) as unknown as typeof fetch;
    await expect(client(fetchImpl).optimize(request)).rejects.toMatchObject({ statusCode: 413 });
  });

  it('maps 429 OVERLOADED to a retryable 503', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(429, { status: 'error', error_code: 'OVERLOADED', message: 'busy' }),
    ) as unknown as typeof fetch;
    await expect(client(fetchImpl).optimize(request)).rejects.toMatchObject({
      statusCode: 503,
      code: 'FREECUT_OVERLOADED',
    });
  });

  it('maps an aborted (timed-out) request to a 504', async () => {
    const fetchImpl = vi.fn(async () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    }) as unknown as typeof fetch;

    await expect(client(fetchImpl).optimize(request)).rejects.toMatchObject({
      statusCode: 504,
      code: 'FREECUT_TIMEOUT',
    });
  });

  it('throws ApiError for any thrown error type', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('network down');
    }) as unknown as typeof fetch;
    await expect(client(fetchImpl).optimize(request)).rejects.toBeInstanceOf(ApiError);
  });
});
