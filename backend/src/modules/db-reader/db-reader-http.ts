// The agents' API of the DB reader on its own listener (plan v4.1 §§6.1, 18.4, 19.6), on the pattern of the Bazis
// agent API: only requests that the Tailscale-only Traefik router has stamped with the ingress secret reach it; the
// public backend host never serves it; the key travels on in its own header.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { RequestMethod, type INestApplication } from '@nestjs/common';
import { json } from 'express';

export const DB_READER_API_PATH = 'api/integration/db-reader/v1';
export const DB_READER_PREFIX_EXCLUDE = { path: `${DB_READER_API_PATH}/{*path}`, method: RequestMethod.ALL };
export const DB_READER_INGRESS_HEADER = 'x-db-reader-ingress-auth';
/** Set only by this middleware (a value sent by the client is dropped). */
export const DB_READER_KEY_HEADER = 'x-db-reader-agent-key';
export const DB_READER_DISABLED_RETRY_AFTER_SECONDS = 300;

type Res = { status(code: number): Res; setHeader(name: string, value: string): void; json(body: unknown): void };
type Req = IncomingMessage & { path: string; url?: string };

const digest = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();

export function ingressMatches(value: string | string[] | undefined, secrets: readonly string[]): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  const given = digest(value);
  let matched = false;
  for (const secret of secrets) if (timingSafeEqual(given, digest(secret))) matched = true;
  return matched;
}

const first = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value);

/**
 * The client address: X-Real-Ip set by the Tailscale router — trusted only once the ingress stamp was verified
 * (`stamped`); before that, the socket peer (a caller reaching the listener directly cannot choose its address).
 */
export function clientIpOf(req: { headers: IncomingMessage['headers']; socket?: { remoteAddress?: string } }, stamped = true): string {
  const peer = req.socket?.remoteAddress || 'unknown';
  return stamped ? first(req.headers['x-real-ip'])?.slice(0, 64) || peer : peer;
}

export interface DbReaderHttpOptions {
  enabled: boolean;
  port: number;
  ingressSecrets: readonly string[];
  /** Refused for a missing or wrong ingress stamp (before the body is read); must not throw. */
  onIngressDenied?: (info: { clientIp: string; requestId: string | null }) => void;
  /**
   * Refused on the agent listener before the guard (query string, body type, size or JSON): the owner journals it,
   * throttled, with a fixed reason only — never the URL or the body. Must not throw.
   */
  onRefused?: (info: { reason: string; clientIp: string; requestId: string | null }) => void;
}

function refused(options: DbReaderHttpOptions, req: Req, reason: string, stamped = true): void {
  try {
    options.onRefused?.({ reason, clientIp: clientIpOf(req, stamped), requestId: first(req.headers['x-request-id'])?.slice(0, 128) ?? null });
  } catch {
    // bookkeeping never changes the answer
  }
}

/** Must run before the global body parsers. */
export function mountDbReaderHttp(app: INestApplication, options: DbReaderHttpOptions): void {
  const prefix = `/${DB_READER_API_PATH}/`;
  app.use((req: Req, res: Res, next: () => void) => {
    const onPort = options.enabled && req.socket?.localPort === options.port;
    const ours = req.path.startsWith(prefix);
    if (onPort && !ours) {
      res.status(404).json({ code: 'NOT_FOUND', message: 'Not found' });
      return;
    }
    if (!ours) {
      next();
      return;
    }
    // the key is never accepted from the client in our own header, on any listener
    delete req.headers[DB_READER_KEY_HEADER];

    if (!options.enabled) {
      res.setHeader('Retry-After', String(DB_READER_DISABLED_RETRY_AFTER_SECONDS));
      res.status(503).json({ code: 'DB_READER_DISABLED', message: 'Чтение базы временно выключено' });
      return;
    }
    if (!onPort) {
      res.status(404).json({ code: 'NOT_FOUND', message: 'Not found' });
      return;
    }
    // the API takes no query parameters: a query string is refused before anything could log it
    if ((req.url ?? '').includes('?')) {
      res.status(400).json({ code: 'DB_READER_BAD_REQUEST', message: 'Параметры в адресе не принимаются — только тело JSON' });
      refused(options, req, 'query_string', false);
      return;
    }
    if (!ingressMatches(req.headers[DB_READER_INGRESS_HEADER], options.ingressSecrets)) {
      res.status(403).json({ code: 'DB_READER_FORBIDDEN', message: 'Forbidden' });
      try {
        options.onIngressDenied?.({ clientIp: clientIpOf(req, false), requestId: first(req.headers['x-request-id'])?.slice(0, 128) ?? null });
      } catch {
        // bookkeeping never changes the answer
      }
      return;
    }
    // A random key, not a JWT: left in Authorization it would be refused by the user token middleware.
    const authorization = req.headers.authorization;
    delete req.headers.authorization;
    const key = typeof authorization === 'string' ? /^Bearer\s+([A-Za-z0-9_-]{32,128})$/i.exec(authorization)?.[1] : undefined;
    if (key) req.headers[DB_READER_KEY_HEADER] = key;
    next();
  });
  app.use(`/${DB_READER_API_PATH}`, (req: Req, res: Res, next: () => void) => {
    rejectNonJsonBody(req, res, next, () => refused(options, req, 'unsupported_media_type'));
  }, json({ limit: '64kb' }), (error: { type?: string; status?: number } | undefined,
    req: Req, res: Res, next: (error?: unknown) => void) => {
    if (!error) {
      next();
      return;
    }
    if (error.type === 'entity.too.large') {
      res.status(413).json({ code: 'DB_READER_BODY_TOO_LARGE', message: 'Тело запроса больше 64 КБ' });
      refused(options, req, 'body_too_large');
      return;
    }
    if (error.type === 'charset.unsupported' || error.type === 'encoding.unsupported' || error.status === 415) {
      res.status(415).json({ code: 'DB_READER_UNSUPPORTED_MEDIA_TYPE', message: 'Принимается только application/json в UTF-8, без сжатия' });
      refused(options, req, 'unsupported_media_type');
      return;
    }
    // any other body error is answered here: it never reaches the shared filter (which logs the request line)
    res.status(400).json({ code: 'DB_READER_BAD_REQUEST', message: 'Тело запроса не прочитано как JSON' });
    refused(options, req, 'body_invalid');
  });
}

/**
 * Only JSON bodies: any other content type is refused before the body is read, so the global 50 MB urlencoded/json
 * parsers never consume a body on this path (as on the 1C agent API).
 */
export function rejectNonJsonBody(req: Req, res: Res, next: () => void, onRefused?: () => void): void {
  const length = req.headers['content-length'];
  const hasBody = req.headers['transfer-encoding'] !== undefined || (length !== undefined && length !== '0');
  const type = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  if (hasBody && type !== 'application/json') {
    res.status(415).json({ code: 'DB_READER_UNSUPPORTED_MEDIA_TYPE', message: 'Принимается только application/json' });
    onRefused?.();
    return;
  }
  next();
}

/** The second listener of the same Express app; a 30 s read plus transfer fits the timeouts. */
export function listenDbReader(app: INestApplication, port: number): Server {
  const server = createServer(app.getHttpAdapter().getInstance());
  server.requestTimeout = 90_000;
  server.headersTimeout = 65_000;
  server.keepAliveTimeout = 65_000;
  server.listen(port);
  return server;
}
