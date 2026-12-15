import express, { type Request } from 'express';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { clientIp, corelIngress } from './corel.ingress';

describe('corel ingress', () => {
  it('trusts only the final hop when explicitly configured', () => {
    const req = { headers: { 'x-forwarded-for': ['1.1.1.1', '::ffff:192.0.2.1'] },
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
    } finally { server.close(); }
  });
});
