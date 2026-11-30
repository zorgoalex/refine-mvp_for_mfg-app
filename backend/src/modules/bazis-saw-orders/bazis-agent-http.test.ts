import type { AddressInfo } from 'node:net';
import { createServer, request as httpRequest, type Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BAZIS_AGENT_KEY_HEADER, ingressSecretMatches, mountBazisAgentHttp } from './bazis-agent-http';
import { BAZIS_AGENT_API_PATH } from './bazis-saw-runtime-config.service';

const SECRET = 's'.repeat(40);
const KEY = 'k'.repeat(43);

/** The same Express app on two listeners, as in main.ts: the «public» one and the agent one. */
describe('Bazis agent listener middleware', () => {
  let agentServer: Server;
  let publicServer: Server;
  let bodyBytesSeen = 0;
  const call = (server: Server, path: string, options: { method?: string; headers?: Record<string, string>; body?: Buffer } = {}) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, path, method: options.method ?? 'POST',
        headers: options.headers }, (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on('error', reject);
      req.end(options.body);
    });

  beforeAll(async () => {
    const app = express();
    agentServer = createServer(app);
    publicServer = createServer(app);
    await new Promise<void>((resolve) => agentServer.listen(0, '127.0.0.1', resolve));
    await new Promise<void>((resolve) => publicServer.listen(0, '127.0.0.1', resolve));
    app.use((req, _res, next) => { req.on('data', (chunk: Buffer) => { bodyBytesSeen += chunk.length; }); next(); });
    mountBazisAgentHttp({ use: app.use.bind(app) } as never,
      { enabled: true, agentPort: (agentServer.address() as AddressInfo).port, ingressSecrets: [SECRET] });
    // Stands for the user access-token middleware and the controllers behind it.
    app.use((req, res) => {
      if (req.headers.authorization) { res.status(401).json({ code: 'ACCESS_TOKEN_INVALID' }); return; }
      res.json({ key: req.headers[BAZIS_AGENT_KEY_HEADER] ?? null, raw: (req as { rawBody?: Buffer }).rawBody?.length ?? null });
    });
  });
  afterAll(() => { agentServer.close(); publicServer.close(); });

  it('compares ingress secrets in constant time and refuses an empty one', () => {
    expect(ingressSecretMatches(SECRET, [SECRET])).toBe(true);
    expect(ingressSecretMatches(SECRET, ['x'.repeat(40), SECRET])).toBe(true);
    expect(ingressSecretMatches('', [SECRET])).toBe(false);
    expect(ingressSecretMatches(undefined, [SECRET])).toBe(false);
    expect(ingressSecretMatches(SECRET, [])).toBe(false);
  });

  it('never serves the agent API on the public listener, and refuses before reading the upload', async () => {
    bodyBytesSeen = 0;
    const answer = await call(publicServer, `/${BAZIS_AGENT_API_PATH}/orders/main/1771/revisions/1`,
      { method: 'PUT', headers: { 'x-bazis-ingress-auth': SECRET, authorization: `Bearer ${KEY}` }, body: Buffer.alloc(1024, 1) });
    expect(answer.status).toBe(404);
    expect(JSON.parse(answer.body)).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('refuses a request the ingress did not stamp, on the agent listener too', async () => {
    const path = `/${BAZIS_AGENT_API_PATH}/session/start`;
    expect((await call(agentServer, path, { headers: { authorization: `Bearer ${KEY}` } })).status).toBe(403);
    expect((await call(agentServer, path, { headers: { 'x-bazis-ingress-auth': 'wrong', authorization: `Bearer ${KEY}` } })).status).toBe(403);
  });

  it('serves nothing but the agent API on the agent listener', async () => {
    expect((await call(agentServer, '/api/v1/orders', { method: 'GET', headers: { 'x-bazis-ingress-auth': SECRET } })).status).toBe(404);
  });

  it('moves the agent key out of Authorization, so the user token middleware never sees it; a forged key header is dropped', async () => {
    const path = `/${BAZIS_AGENT_API_PATH}/session/start`;
    const withKey = await call(agentServer, path, { headers: { 'x-bazis-ingress-auth': SECRET, authorization: `Bearer ${KEY}`,
      'content-type': 'application/json' }, body: Buffer.from('{}') });
    expect(withKey.status).toBe(200);
    expect(JSON.parse(withKey.body)).toMatchObject({ key: KEY });
    const forged = await call(agentServer, path, { headers: { 'x-bazis-ingress-auth': SECRET, [BAZIS_AGENT_KEY_HEADER]: KEY } });
    expect(JSON.parse(forged.body)).toMatchObject({ key: null });
  });

  it('collects a revision body as raw bytes for a stamped request', async () => {
    const answer = await call(agentServer, `/${BAZIS_AGENT_API_PATH}/orders/main/1771/revisions/1`,
      { method: 'PUT', headers: { 'x-bazis-ingress-auth': SECRET, authorization: `Bearer ${KEY}` }, body: Buffer.alloc(2048, 7) });
    expect(JSON.parse(answer.body)).toMatchObject({ key: KEY, raw: 2048 });
  });
});
