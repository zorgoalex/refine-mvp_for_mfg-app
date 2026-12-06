import type { AddressInfo } from 'node:net';
import { createServer, request as httpRequest, type Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BAZIS_AGENT_KEY_HEADER, mountBazisAgentHttp } from '../bazis-saw-orders/bazis-agent-http';
import { BAZIS_AGENT_API_PATH } from '../bazis-saw-orders/bazis-saw-runtime-config.service';
import { LABEL_PRINT_AGENT_API_PATH, LABEL_PRINT_AGENT_KEY_HEADER } from './label-print-runtime-config.service';

const SECRET = 's'.repeat(40);
const KEY = 'k'.repeat(43);

type Answer = { status: number; body: Record<string, unknown>; retryAfter: string | undefined };

/** One Express app on two listeners, as in main.ts, with the label print path mounted beside the Bazis one. */
function stand(flags: { bazis: boolean; print: boolean }) {
  const app = express();
  const ingressDenied: { clientIp: string; requestId: string }[] = [];
  const agentServer = createServer(app);
  const publicServer = createServer(app);
  const call = (server: Server, path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
    new Promise<Answer>((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, path, method: options.method ?? 'POST',
        headers: options.headers }, (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: body ? JSON.parse(body) : {}, retryAfter: res.headers['retry-after'] as string | undefined }));
      });
      req.on('error', reject);
      req.end(options.body);
    });
  const start = async () => {
    await new Promise<void>((resolve) => agentServer.listen(0, '127.0.0.1', resolve));
    await new Promise<void>((resolve) => publicServer.listen(0, '127.0.0.1', resolve));
    mountBazisAgentHttp({ use: app.use.bind(app) } as never, {
      enabled: flags.bazis, agentPort: (agentServer.address() as AddressInfo).port, ingressSecrets: [SECRET],
      sharedRoutes: [{ apiPath: LABEL_PRINT_AGENT_API_PATH, keyHeader: LABEL_PRINT_AGENT_KEY_HEADER, enabled: flags.print, disabledMessage: 'выключено',
        onIngressDenied: (info) => { ingressDenied.push(info); } }],
    });
    // Stands for the user access-token middleware and the controllers behind it.
    app.use((req, res) => {
      if (req.headers.authorization) { res.status(401).json({ code: 'ACCESS_TOKEN_INVALID' }); return; }
      res.json({ bazisKey: req.headers[BAZIS_AGENT_KEY_HEADER] ?? null, printKey: req.headers[LABEL_PRINT_AGENT_KEY_HEADER] ?? null,
        body: req.body ?? null });
    });
  };
  return { agentServer, publicServer, call, start, ingressDenied, close: () => { agentServer.close(); publicServer.close(); } };
}

const stamped = { 'x-bazis-ingress-auth': SECRET, authorization: `Bearer ${KEY}`, 'content-type': 'application/json' };
const PRINT = `/${LABEL_PRINT_AGENT_API_PATH}/events`;
const BAZIS = `/${BAZIS_AGENT_API_PATH}/session/start`;

describe('label print agent path on the Bazis agent listener', () => {
  const on = stand({ bazis: true, print: true });
  const printOff = stand({ bazis: true, print: false });
  const bazisOff = stand({ bazis: false, print: true });
  beforeAll(async () => { await on.start(); await printOff.start(); await bazisOff.start(); });
  afterAll(() => { on.close(); printOff.close(); bazisOff.close(); });

  it('serves the print path on the agent listener only, for a stamped request, with its own key header', async () => {
    const ok = await on.call(on.agentServer, PRINT, { headers: stamped, body: '{"events":[]}' });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ bazisKey: null, printKey: KEY, body: { events: [] } });
    expect((await on.call(on.publicServer, PRINT, { headers: stamped, body: '{}' })).status).toBe(404);
    expect((await on.call(on.agentServer, PRINT, { headers: { authorization: `Bearer ${KEY}` } })).status).toBe(403);
    expect((await on.call(on.agentServer, PRINT, { headers: { ...stamped, 'x-bazis-ingress-auth': 'wrong' } })).status).toBe(403);
  });

  it('reports a request the ingress did not stamp to the owner of the path; the body never reaches a parser', async () => {
    const before = on.ingressDenied.length;
    const answer = await on.call(on.agentServer, PRINT, { headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json',
      'x-real-ip': '100.64.0.44', 'x-request-id': 'req-denied', 'x-bazis-ingress-auth': 'wrong' }, body: `{"events":["${'a'.repeat(2000)}"]}` });
    expect(answer).toMatchObject({ status: 403, body: { code: 'UNAUTHORIZED' } });
    expect(on.ingressDenied.slice(before)).toEqual([{ clientIp: '100.64.0.44', requestId: 'req-denied' }]);
    // A malformed body proves no parser ran: it is still the 403 of the ingress, not a body error.
    expect(await on.call(on.agentServer, PRINT, { headers: { 'content-type': 'application/json', 'x-real-ip': '100.64.0.44' }, body: '{' }))
      .toMatchObject({ status: 403 });
    // The Bazis path has its own bookkeeping: a refusal there is not reported to the print module.
    await on.call(on.agentServer, BAZIS, { headers: { authorization: `Bearer ${KEY}` } });
    expect(on.ingressDenied.length).toBe(before + 2);
  });

  it('never trusts a key header sent by the client, of either agent API', async () => {
    const forged = await on.call(on.agentServer, PRINT, { headers: { 'x-bazis-ingress-auth': SECRET,
      [LABEL_PRINT_AGENT_KEY_HEADER]: KEY, [BAZIS_AGENT_KEY_HEADER]: KEY, 'content-type': 'application/json' }, body: '{}' });
    expect(forged.body).toMatchObject({ bazisKey: null, printKey: null });
    const forgedBazis = await on.call(on.agentServer, BAZIS, { headers: { 'x-bazis-ingress-auth': SECRET,
      [LABEL_PRINT_AGENT_KEY_HEADER]: KEY, 'content-type': 'application/json' }, body: '{}' });
    expect(forgedBazis.body).toMatchObject({ bazisKey: null, printKey: null });
  });

  it('answers a malformed or oversized body in the codes of the print contract', async () => {
    expect(await on.call(on.agentServer, PRINT, { headers: stamped, body: '{' })).toMatchObject({ status: 422, body: { code: 'BODY_INVALID' } });
    expect(await on.call(on.agentServer, PRINT, { headers: stamped, body: `{"x":"${'a'.repeat(1_100_000)}"}` }))
      .toMatchObject({ status: 413, body: { code: 'BODY_TOO_LARGE' } });
  });

  it('answers a retryable 503 on the print path when its own flag is off, on any listener, before reading the key', async () => {
    for (const server of [printOff.agentServer, printOff.publicServer]) {
      const answer = await printOff.call(server, PRINT, { headers: stamped, body: '{}' });
      expect(answer).toMatchObject({ status: 503, body: { code: 'NOT_STORED_RETRYABLE' }, retryAfter: '300' });
    }
  });

  it('answers a retryable 503 on the print path when the listener itself is off (one-flag rollback of the saw orders)', async () => {
    const answer = await bazisOff.call(bazisOff.publicServer, PRINT, { headers: stamped, body: '{}' });
    expect(answer).toMatchObject({ status: 503, body: { code: 'NOT_STORED_RETRYABLE' } });
  });

  it('refuses to start with agent paths that overlap', () => {
    const mount = (apiPath: string) => () => mountBazisAgentHttp({ use: () => undefined } as never, {
      enabled: true, agentPort: 1, ingressSecrets: [SECRET],
      sharedRoutes: [{ apiPath, keyHeader: LABEL_PRINT_AGENT_KEY_HEADER, enabled: true, disabledMessage: '' }],
    });
    expect(mount(BAZIS_AGENT_API_PATH)).toThrow(/overlap/);
    expect(mount(`${BAZIS_AGENT_API_PATH}/print`)).toThrow(/overlap/);
    expect(mount('api/integration')).toThrow(/overlap/);
    expect(mount(LABEL_PRINT_AGENT_API_PATH)).not.toThrow();
  });

  it('leaves the Bazis agent path as it was, whatever the print flag is', async () => {
    for (const current of [on, printOff]) {
      const ok = await current.call(current.agentServer, BAZIS, { headers: stamped, body: '{}' });
      expect(ok).toMatchObject({ status: 200, body: { bazisKey: KEY, printKey: null } });
      expect((await current.call(current.publicServer, BAZIS, { headers: stamped, body: '{}' })).status).toBe(404);
      expect((await current.call(current.agentServer, BAZIS, { headers: { authorization: `Bearer ${KEY}` } })).status).toBe(403);
      expect((await current.call(current.agentServer, '/api/v1/orders', { method: 'GET', headers: { 'x-bazis-ingress-auth': SECRET } })).status).toBe(404);
      expect(await current.call(current.agentServer, BAZIS, { headers: stamped, body: '{' })).toMatchObject({ status: 400, body: { code: 'ORDER_INVALID' } });
    }
    const off = await bazisOff.call(bazisOff.publicServer, BAZIS, { headers: stamped, body: '{}' });
    expect(off).toMatchObject({ status: 503, body: { code: 'NOT_STORED_RETRYABLE', message: 'Приём заказов Базиса временно выключен' } });
  });
});
