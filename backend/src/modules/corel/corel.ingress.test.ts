import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import express, { type Request } from 'express';
import { request } from 'node:http';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { clientIp, corelIngress } from './corel.ingress';

describe('corel ingress', () => {
  it('keeps dedicated listener guards before Corel and the global parser after it', () => {
    const bootstrap = readFileSync(resolve(__dirname, '../../main.ts'), 'utf8');
    const corel = bootstrap.indexOf('corelIngress(config.get(');
    for (const guard of ['mountOnecAgentHttp', 'mountBazisAgentHttp', 'mountDbReaderHttp']) {
      const pos = bootstrap.indexOf(guard + '(app,');
      expect(pos).toBeGreaterThan(0);
      expect(pos).toBeLessThan(corel);
    }
    expect(bootstrap.indexOf('app.use(json(')).toBeGreaterThan(corel);
  });

  it('trusts only the final hop when explicitly configured', () => {
    const req = { headers: { 'x-forwarded-for': ['192.0.2.2', '::ffff:192.0.2.1'] },
      socket: { remoteAddress: '127.0.0.1' } } as unknown as Request;
    expect(clientIp(req, true)).toBe('192.0.2.1');
    expect(clientIp(req, false)).toBe('127.0.0.1');
  });
  it.each([true, false])('rejects before the global parser and middleware, enabled=%s', async enabled => {
    const app = express();
    app.use('/api/v1/corel', corelIngress(enabled));
    app.use(express.json({ limit: '50mb' }));
    app.use((_req, res) => res.sendStatus(200));
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw Error();
      const post = async (path: string, body: string, type = 'application/json') => {
        const res = await fetch('http://127.0.0.1:' + addr.port + '/api/v1/corel/' + path,
          { method: 'POST', headers: { authorization: 'Bearer expired', 'Content-Type': type }, body });
        expect(res.headers.get('cache-control')).toBe('no-store');
        if (res.status !== 200) {
          expect(res.headers.get('content-type')).toContain('application/json');
          expect(await res.json()).toMatchObject({ error: { code: 'COREL_HTTP_' + res.status } });
        }
        return res.status;
      };
      expect(await post('pair', '{}')).toBe(enabled ? 413 : 404);
      expect(await post('approve', 'x'.repeat(1025))).toBe(enabled ? 413 : 404);
      expect(await post('approve', 'q=1', 'application/x-www-form-urlencoded')).toBe(enabled ? 415 : 404);
      expect(await post('approve', '{}')).toBe(enabled ? 200 : 404);
      const chunked = (path: string, count: number) => new Promise<number | undefined>((resolve, reject) => {
        const req = request('http://127.0.0.1:' + addr.port + '/api/v1/corel/' + path,
          { method: 'POST', headers: { 'Content-Type': 'application/json' } }, res => {
            res.resume();
            res.once('end', () => resolve(res.statusCode));
          });
        req.once('error', reject);
        req.write('{"test":"');
        req.end('x'.repeat(count) + '"}');
      });
      expect(await chunked('approve', 20)).toBe(enabled ? 200 : 404);
      expect(await chunked('approve', 1024)).toBe(enabled ? 413 : 404);
      expect(await chunked('pair', 20)).toBe(enabled ? 413 : 404);
    } finally { server.close(); }
  });
});
