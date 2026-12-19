import { describe, it, expect, vi } from 'vitest';
import { CadClient } from './cad-client';

describe('CAD private client', () => {
  it('signals preview outages on timeouts and plain upstream 5xx responses', async () => {
    const transport = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(new Response('offline', { status: 503 }))
      .mockResolvedValueOnce(new Response('offline', { status: 500 }))
      .mockResolvedValueOnce(new Response('offline', { status: 504 }));
    const client = new CadClient('http://cad-service:8000', 'x'.repeat(40), transport);
    for (let i = 0; i < 4; i++)
      await expect(client.preview({})).rejects.toMatchObject({ statusCode: 502, code: 'CAD_PREVIEW_UNAVAILABLE' });
  });
  it('distinguishes preview throttling even when a proxy returns a non-JSON response', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response('slow down', { status: 429 }));
    const client = new CadClient('http://cad-service:8000', 'x'.repeat(40), transport);
    await expect(client.preview({})).rejects.toMatchObject({ statusCode: 502, code: 'CAD_PREVIEW_RATE_LIMITED' });
  });
  it('chunks large policy evaluation in order and rejects incomplete batches', async () => {
    const sizes: number[] = [];
    const transport = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)); sizes.push(body.recipes.length);
      return new Response(JSON.stringify({ items: body.recipes.map((recipe: unknown) => ({ recipe, manager_allowed: true, errors: [] })) }));
    });
    const recipes = Array.from({ length: 1001 }, (_, n) => ({ code: 'neo', version: String(n), parameters: {} }));
    const client = new CadClient('http://cad-service:8000', 'x'.repeat(40), transport);
    expect((await client.evaluate(recipes)).map(i => i.recipe.version)).toEqual(recipes.map(r => r.version));
    expect(sizes).toEqual([500, 500, 1]);
    transport.mockResolvedValue(new Response(JSON.stringify({ items: [] })));
    await expect(client.evaluate(recipes)).rejects.toMatchObject({ code: 'CAD_EVALUATION_INCOMPLETE' });
  });
  it('requires both production formats before accepting order work', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ durable_jobs: true, scoped_auth: true, formats: ['svg'] })));
    await expect(new CadClient('http://cad-service:8000', 'x'.repeat(40), transport).capabilities()).rejects.toMatchObject({ code: 'CAD_FORMATS_UNAVAILABLE' });
  });
  it('fails closed without a scoped credential', async () => {
    const transport = vi.fn();
    await expect(new CadClient('http://cad-service:8000', '', transport).capabilities()).rejects.toMatchObject({ code: 'CAD_NOT_CONFIGURED' });
    expect(transport).not.toHaveBeenCalled();
  });
  it('rejects arbitrary URLs and admin/legacy paths', async () => {
    const transport = vi.fn(); const client = new CadClient('http://cad-service:8000', 'x'.repeat(40), transport);
    for (const path of ['https://evil.test/', '/v1/templates', '/api/v2/admin/approve', '/api/v2/artifacts/../../files/x']) {
      await expect(client.request(path)).rejects.toMatchObject({ code: 'CAD_PATH_DENIED' });
    }
    expect(transport).not.toHaveBeenCalled();
  });
  it('uses server authentication, forbids redirects and propagates production gate', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ error: 'PRODUCTION_APPROVAL_REQUIRED' }), { status: 409 }));
    const client = new CadClient('http://cad-service:8000', 'x'.repeat(40), transport);
    await expect(client.package('abc')).rejects.toMatchObject({ statusCode: 409, code: 'PRODUCTION_APPROVAL_REQUIRED' });
    expect(transport.mock.calls[0][1]).toMatchObject({ redirect: 'error', headers: { Authorization: `Bearer ${'x'.repeat(40)}` } });
  });
});

it('bounds motion data and refuses a program returned with a blocking diagnosis', async () => {
  const result = { w: 1, h: 2, t: 3, safeZ: 10, tools: [], passes: [], text: null,
    issues: [{ code: 'recipe', part: 0, index: null, other: null, warning: false }] };
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(JSON.stringify(result)))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ...result, text: 'M30' })))
    .mockResolvedValueOnce(new Response('busy', { status: 429 }))
    .mockResolvedValueOnce(new Response(' '.repeat(7000001)));
  const client = new CadClient('https://cad.example.invalid', 'x'.repeat(40), transport);
  const run = () => client.motion({}, new AbortController().signal);
  expect(await run()).toEqual(result);
  for (const statusCode of [502, 429, 413]) await expect(run()).rejects.toMatchObject({ statusCode });
});
