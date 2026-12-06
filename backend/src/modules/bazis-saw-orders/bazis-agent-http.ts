import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { RequestMethod, type INestApplication } from '@nestjs/common';
import { json } from 'express';
import { BAZIS_AGENT_API_PATH, BAZIS_REVISION_MAX_COMPRESSED_BYTES } from './bazis-saw-runtime-config.service';

/** Global-prefix exclusion for the Bazis agent API (it lives outside /api/v1). */
export const BAZIS_AGENT_PREFIX_EXCLUDE = { path: `${BAZIS_AGENT_API_PATH}/{*path}`, method: RequestMethod.ALL };

/** Seconds the agent is told to wait while the feature is switched off. */
export const BAZIS_AGENT_DISABLED_RETRY_AFTER_SECONDS = 300;

type Res = {
  status(code: number): Res;
  setHeader(name: string, value: string): void;
  json(body: unknown): void;
};
type Req = IncomingMessage & { path: string; rawBody?: Buffer; body?: unknown; requestId?: string };

const REVISION_PATH = /^\/orders\/[^/]+\/[^/]+\/revisions\/[^/]+\/?$/;

/**
 * Must run before the global body parsers. The dedicated listener serves only the agent API (everything else is
 * 404 there). The agent API is always mounted:
 * - feature off: every agent request gets `503 NOT_STORED_RETRYABLE` with Retry-After and nothing is read or
 *   written. A 404 would be final for the agent's events (it does not retry a 4xx), and `source_removed` would
 *   be lost for good — so a switched-off intake must answer with something the agent retries;
 * - feature on: a revision upload (gzip of the canonical JSON) is collected as raw bytes up to the limit — the
 *   checksums are over those bytes and they are stored as received; every other route takes a small JSON body.
 */
/** The header the agent key travels in after this middleware (see below). */
export const BAZIS_AGENT_KEY_HEADER = 'x-bazis-agent-key';
export const BAZIS_INGRESS_HEADER = 'x-bazis-ingress-auth';

/** Revision bodies collected at one moment: 8 × 20 MB is the most memory uploads may hold. */
export const BAZIS_MAX_CONCURRENT_UPLOADS = 8;
let uploadsInFlight = 0;

const digest = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();

export function ingressSecretMatches(value: string | string[] | undefined, secrets: readonly string[]): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  const given = digest(value);
  let matched = false;
  for (const secret of secrets) {
    if (timingSafeEqual(given, digest(secret))) matched = true;
  }
  return matched;
}

/**
 * Another agent API served on the same listener, behind the same Tailscale-only router and ingress secret (the
 * label print agent of the saw centre). It shares nothing else with the Bazis agent: its own path, its own key
 * header, its own guard and tables. It can be switched off by its own flag, and it is off whenever the listener
 * itself is (`enabled` of the Bazis agent API).
 */
export interface SharedAgentRoute {
  apiPath: string;
  enabled: boolean;
  /** The header the agent key travels in after this middleware. */
  keyHeader: string;
  disabledMessage: string;
  /**
   * Called when a request to this path is refused for a missing or wrong ingress stamp. The refusal happens here,
   * before the body is read and before any guard runs, so this is the only place the owner of the path can record
   * it (throttled, by the owner). It must not throw; the 403 never waits for it.
   */
  onIngressDenied?: (info: { clientIp: string; requestId: string }) => void;
}

export function mountBazisAgentHttp(
  app: INestApplication,
  options: { enabled: boolean; agentPort: number; ingressSecrets: readonly string[]; sharedRoutes?: readonly SharedAgentRoute[] },
): void {
  const agentPath = `/${BAZIS_AGENT_API_PATH}/`;
  const sharedRoutes = options.sharedRoutes ?? [];
  // A shared path that is a prefix of the Bazis one (or the other way round, or of another shared path) would send
  // requests of one agent API to the handlers of another: a configuration error stops the start.
  const prefixes = [BAZIS_AGENT_API_PATH, ...sharedRoutes.map((route) => route.apiPath)].map((path) => `/${path}/`);
  prefixes.forEach((prefix, index) => {
    if (prefixes.some((other, otherIndex) => otherIndex !== index && other.startsWith(prefix))) {
      throw new Error(`Agent API paths overlap on the agent listener: ${prefix}`);
    }
  });
  app.use((req: Req, res: Res, next: () => void) => {
    const onAgentPort = options.enabled && req.socket?.localPort === options.agentPort;
    const shared = sharedRoutes.find((route) => req.path.startsWith(`/${route.apiPath}/`));
    const agentRoute = shared !== undefined || req.path.startsWith(agentPath);
    if (onAgentPort && !agentRoute) {
      res.status(404).json({ code: 'NOT_FOUND', message: 'Not found' });
      return;
    }
    if (!agentRoute) {
      next();
      return;
    }
    if (shared ? !(options.enabled && shared.enabled) : !options.enabled) {
      res.setHeader('Retry-After', String(BAZIS_AGENT_DISABLED_RETRY_AFTER_SECONDS));
      res.status(503).json({ code: 'NOT_STORED_RETRYABLE', message: shared ? shared.disabledMessage : 'Приём заказов Базиса временно выключен' });
      return;
    }
    // Refused before a byte of the body is read: the agent API exists only on its own listener, and only for
    // requests the Tailscale-only router has stamped. The public backend host never buffers an agent upload.
    if (!onAgentPort) {
      res.status(404).json({ code: 'NOT_FOUND', message: 'Not found' });
      return;
    }
    if (!ingressSecretMatches(req.headers[BAZIS_INGRESS_HEADER], options.ingressSecrets)) {
      res.status(403).json({ code: 'UNAUTHORIZED', message: 'Forbidden' });
      if (shared?.onIngressDenied) {
        const first = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value);
        try {
          shared.onIngressDenied({
            clientIp: first(req.headers['x-real-ip'])?.slice(0, 64) || req.socket?.remoteAddress || 'unknown',
            requestId: first(req.headers['x-request-id'])?.slice(0, 100) || 'agent-ingress',
          });
        } catch {
          // Bookkeeping of the owner never changes the answer.
        }
      }
      return;
    }
    // The agent key is a random string, not a JWT: left in Authorization it would be refused by the user access
    // token middleware before the agent guard runs. It travels on in its own header.
    const authorization = req.headers.authorization;
    delete req.headers.authorization;
    // A key header sent by the client is never trusted, whichever agent API it names.
    delete req.headers[BAZIS_AGENT_KEY_HEADER];
    for (const route of sharedRoutes) delete req.headers[route.keyHeader];
    const key = typeof authorization === 'string' ? /^Bearer\s+(\S{20,200})$/i.exec(authorization)?.[1] : undefined;
    if (key) req.headers[shared ? shared.keyHeader : BAZIS_AGENT_KEY_HEADER] = key;
    next();
  });
  app.use(`/${BAZIS_AGENT_API_PATH}`, collectRevisionBody, jsonUnlessRevision, bodyParserErrorHandler);
  for (const route of sharedRoutes) app.use(`/${route.apiPath}`, smallJson, sharedBodyParserErrorHandler);
}

/** Body errors of a shared agent API: its own codes, not the order codes of the Bazis contract. */
function sharedBodyParserErrorHandler(
  error: { type?: string; status?: number } | undefined, _req: Req, res: Res, next: (error?: unknown) => void,
): void {
  if (!error) {
    next();
    return;
  }
  if (error.type === 'entity.too.large') {
    res.status(413).json({ code: 'BODY_TOO_LARGE', message: 'Request body too large' });
    return;
  }
  if (error.type === 'entity.parse.failed' || error.status === 400) {
    res.status(422).json({ code: 'BODY_INVALID', message: 'Malformed JSON body' });
    return;
  }
  next(error);
}

/**
 * `PUT …/revisions/{n}`: the body stays compressed. express.raw would refuse or inflate an encoded body, and
 * inflating here would let an unauthenticated request spend memory on a decompression bomb; the service inflates
 * it after authentication, with an output limit.
 */
function collectRevisionBody(req: Req, res: Res, next: (error?: unknown) => void): void {
  if (req.method !== 'PUT' || !REVISION_PATH.test(req.path)) {
    next();
    return;
  }
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > BAZIS_REVISION_MAX_COMPRESSED_BYTES) {
    res.status(413).json({ code: 'ORDER_INVALID', message: 'Тело ревизии больше допустимого', fields: ['body'] });
    req.resume();
    return;
  }
  if (uploadsInFlight >= BAZIS_MAX_CONCURRENT_UPLOADS) {
    res.setHeader('Retry-After', '15');
    res.status(503).json({ code: 'NOT_STORED_RETRYABLE', message: 'Слишком много загрузок одновременно, повторите запрос' });
    req.resume();
    return;
  }
  uploadsInFlight += 1;
  let released = false;
  const release = (): void => {
    if (!released) {
      released = true;
      uploadsInFlight -= 1;
    }
  };
  req.on('close', release);
  const chunks: Buffer[] = [];
  let size = 0;
  let done = false;
  req.on('data', (chunk: Buffer) => {
    if (done) return;
    size += chunk.length;
    if (size > BAZIS_REVISION_MAX_COMPRESSED_BYTES) {
      done = true;
      chunks.length = 0;
      release();
      res.status(413).json({ code: 'ORDER_INVALID', message: 'Тело ревизии больше допустимого', fields: ['body'] });
      req.resume();
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (done) return;
    done = true;
    req.rawBody = Buffer.concat(chunks, size);
    chunks.length = 0;
    release();
    next();
  });
  req.on('error', (error) => {
    if (done) return;
    done = true;
    release();
    next(error);
  });
}

const smallJson = json({ limit: '1mb', verify: captureRawBody });

function jsonUnlessRevision(req: Req, res: ServerResponse, next: (error?: unknown) => void): void {
  if (req.rawBody !== undefined) {
    next();
    return;
  }
  smallJson(req as never, res as never, next);
}

/** The exact bytes of an event body: a repeat with the same idempotency key must carry the same content. */
function captureRawBody(req: IncomingMessage, _res: ServerResponse, buffer: Buffer): void {
  (req as Req).rawBody = Buffer.from(buffer);
}

/** The agent reacts to status codes: an oversized or malformed body is 413/400, not the generic 500. */
function bodyParserErrorHandler(
  error: { type?: string; status?: number } | undefined,
  _req: Req,
  res: Res,
  next: (error?: unknown) => void,
): void {
  if (!error) {
    next();
    return;
  }
  if (error.type === 'entity.too.large') {
    res.status(413).json({ code: 'ORDER_INVALID', message: 'Request body too large' });
    return;
  }
  if (error.type === 'entity.parse.failed' || error.status === 400) {
    res.status(400).json({ code: 'ORDER_INVALID', message: 'Malformed JSON body' });
    return;
  }
  next(error);
}

/**
 * Second listener for the same Express app; Traefik routes only the Tailscale-only agent host here. Timeouts
 * cover a 50 s command long poll and a 20 MB upload over a slow link.
 */
export function listenBazisAgent(app: INestApplication, port: number, host?: string): Server {
  const server = createServer(app.getHttpAdapter().getInstance());
  server.requestTimeout = 180_000;
  server.headersTimeout = 65_000;
  server.keepAliveTimeout = 65_000;
  if (host) server.listen(port, host);
  else server.listen(port);
  return server;
}
