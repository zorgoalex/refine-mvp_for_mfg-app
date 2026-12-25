import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { json, type Request, type RequestHandler } from 'express';

export function clientIp(req: Request, trustProxy: boolean): string {
  const chain = req.headers['x-forwarded-for'];
  const last = (Array.isArray(chain) ? chain.join(',') : chain)?.split(',').at(-1)?.trim();
  const address = trustProxy && last && isIP(last) ? last : req.socket.remoteAddress ?? 'unknown';
  return address.replace(/^::ffff:(?=\d+\.)/i, '');
}

export function corelIngress(enabled: boolean, channel: 'macro' | 'browser' = 'macro'): RequestHandler {
  const parse = json({ limit: 1024, inflate: false, strict: true });
  return (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const reject = (status: number) => res.status(status).json({
      error: { code: 'COREL_HTTP_' + status, message: 'Запрос недоступен', requestId: randomUUID() },
    });
    if (!enabled) return reject(404);
    if (/^\/approve\/?$/i.test(req.path) !== (channel === 'browser')) return reject(404);
    // Let an empty OPTIONS preflight reach the ERP CORS middleware.
    const approve = channel === 'browser' && req.method === 'POST';
    const size = Number(req.headers['content-length'] ?? 0);
    if ((!approve && req.headers['transfer-encoding']) || size > (approve ? 1024 : 0)) return reject(413);
    if (!approve) return next();
    if (req.headers['content-encoding'] || !req.is('application/json')) return reject(415);
    parse(req, res, error => error ? reject(error.status === 413 ? 413 : 400) : next());
  };
}
