import { corelIngress } from './modules/corel/corel.ingress';
import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { json, raw, urlencoded } from 'express';
import { AppModule } from './app.module';
import { ApiErrorFilter } from './common/errors/api-error.filter';
import { createRequestIdMiddleware } from './common/request-id/request-id.middleware';
import {
  createRequestContextMiddleware,
  RequestContextService,
} from './common/request-context/request-context.service';
import { normalizeApiPrefix, toNestGlobalPrefix } from './config/api-prefix';
import { createCorsRuntimeOptions, isOriginAllowed } from './config/cors';
import type { BackendEnv } from './config/env.validation';
import { setupSwagger } from './config/swagger';
import { BAZIS_AGENT_PREFIX_EXCLUDE, listenBazisAgent, mountBazisAgentHttp } from './modules/bazis-saw-orders/bazis-agent-http';
import { DB_READER_PREFIX_EXCLUDE, listenDbReader, mountDbReaderHttp } from './modules/db-reader/db-reader-http';
import { DbReaderQueryLog } from './modules/db-reader/db-reader-agents';
import { LabelPrintAgentAuthGuard } from './modules/label-print/http/label-print-agent-auth.guard';
import { LABEL_PRINT_AGENT_API_PATH, LABEL_PRINT_AGENT_KEY_HEADER } from './modules/label-print/label-print-runtime-config.service';
import { assertFontAvailable } from './modules/cut/render/sheet-png';
import { listenOnecAgent, mountOnecAgentHttp, ONEC_AGENT_PREFIX_EXCLUDE } from './modules/onec-agent/onec-agent-http';
import {
  createPerformanceRumBodyParser,
  createPerformanceRumFormBodyParser,
  performanceRumBodyPath,
} from './performance/performance-rum-body-parser';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    bufferLogs: true,
    bodyParser: false,
  });
  const config = app.get(ConfigService<BackendEnv, true>);
  const apiPrefix = config.get('API_PREFIX', { infer: true });

  // Fail-fast if the cut-render font is missing while cut jobs are enabled:
  // resvg silently drops <text> without it (plan §7 MINOR-16).
  if (config.get('BACKEND_ENABLE_CUT_JOBS', { infer: true })) {
    assertFontAvailable();
  }

  const cors = createCorsRuntimeOptions({
    CORS_ALLOWED_ORIGINS: config.get('CORS_ALLOWED_ORIGINS', { infer: true }),
    CORS_ALLOW_CREDENTIALS: config.get('CORS_ALLOW_CREDENTIALS', {
      infer: true,
    }),
  });

  // RUM is a tiny, fixed-shape payload. Mount its parser first so oversized
  // unauthenticated or invalid traffic cannot consume the global 50 MiB budget.
  app.use(
    performanceRumBodyPath(apiPrefix),
    createPerformanceRumBodyParser(),
    createPerformanceRumFormBodyParser(),
  );
  app.use(
    `${normalizeApiPrefix(apiPrefix)}/cad/sheets`,
    json({ limit: '3mb' }),
    urlencoded({ limit: '3mb', extended: false, parameterLimit: 50 }),
  );
  const bitrixCallbackPath = `${normalizeApiPrefix(apiPrefix)}/integrations/bitrix24`;
  app.use(
    bitrixCallbackPath,
    json({ limit: '256kb' }),
    urlencoded({ limit: '256kb', extended: true, parameterLimit: 200 }),
  );
  app.use(
    `${normalizeApiPrefix(apiPrefix)}/whatsapp/webhook`,
    raw({ type: 'application/json', limit: '256kb' }),
  );
  // 1C agent API: served only on the dedicated agent listener (behind the
  // Traefik mTLS router); that listener serves nothing else.
  const onecAgentEnabled = config.get('BACKEND_ENABLE_ONEC_AGENT', { infer: true });
  const onecAgentPort = config.get('ONEC_AGENT_PORT', { infer: true });
  mountOnecAgentHttp(app, { enabled: onecAgentEnabled, agentPort: onecAgentPort });
  // Bazis agent API: its own listener behind the Tailscale-only Traefik router. Mounted even when the feature is
  // off — then every agent request gets a retryable 503 (a 404 would make the agents drop their events).
  const bazisAgentEnabled = config.get('BACKEND_ENABLE_BAZIS_SAW_ORDERS', { infer: true });
  const bazisAgentPort = config.get('BAZIS_AGENT_PORT', { infer: true });
  mountBazisAgentHttp(app, {
    enabled: bazisAgentEnabled, agentPort: bazisAgentPort,
    ingressSecrets: [config.get('BAZIS_AGENT_INGRESS_SECRET', { infer: true }), config.get('BAZIS_AGENT_INGRESS_SECRET_PREVIOUS', { infer: true })]
      .filter((value): value is string => typeof value === 'string' && value.length > 0),
    // The label print agent of the saw centre shares the listener and the ingress secret, nothing else. Its path
    // is always mounted: switched off it answers a retryable 503, so the agent keeps its queue.
    sharedRoutes: [{
      apiPath: LABEL_PRINT_AGENT_API_PATH, keyHeader: LABEL_PRINT_AGENT_KEY_HEADER,
      enabled: config.get('BACKEND_ENABLE_LABEL_PRINT_TRACKING', { infer: true }),
      disabledMessage: 'Приём событий печати бирок временно выключен',
      // Refused before the guard runs: the guard's own throttled denied-audit is called from here.
      onIngressDenied: ({ clientIp, requestId }) => {
        void app.get(LabelPrintAgentAuthGuard, { strict: false }).deny('ingress_auth_failed', requestId, clientIp, null);
      },
    }],
  });
  // DB reader agents' API: its own listener behind the Tailscale-only Traefik router (plan db-reader §§6.1, 18.4).
  // Mounted always: switched off it answers a retryable 503, on any other listener 404.
  const dbReaderHttpEnabled = config.get('BACKEND_ENABLE_DB_READER_HTTP', { infer: true });
  const dbReaderPort = config.get('DB_READER_PORT', { infer: true });
  mountDbReaderHttp(app, {
    enabled: dbReaderHttpEnabled, port: dbReaderPort,
    ingressSecrets: [config.get('DB_READER_INGRESS_SECRET', { infer: true }), config.get('DB_READER_INGRESS_SECRET_PREVIOUS', { infer: true })]
      .filter((value): value is string => typeof value === 'string' && value.length > 0),
    onIngressDenied: ({ clientIp, requestId }) => {
      void app.get(DbReaderQueryLog, { strict: false }).denied('ingress', 'ingress_auth_failed', clientIp, requestId);
    },
    onRefused: ({ reason, clientIp, requestId }) => {
      void app.get(DbReaderQueryLog, { strict: false }).denied('ingress', reason, clientIp, requestId);
    },
  });
  app.use(`${normalizeApiPrefix(apiPrefix)}/corel`,
    corelIngress(config.get('BACKEND_ENABLE_COREL', { infer: true })));
  app.use(`${normalizeApiPrefix(apiPrefix)}/auth/corel`,
    corelIngress(config.get('BACKEND_ENABLE_COREL', { infer: true }), 'browser'));

  app.use(json({ limit: '50mb' }));
  app.use(urlencoded({ limit: '50mb', extended: true }));
  app.use(createRequestIdMiddleware(config.get('REQUEST_ID_HEADER', { infer: true })));
  app.use(createRequestContextMiddleware(app.get(RequestContextService)));
  app.useGlobalFilters(new ApiErrorFilter());
  app.setGlobalPrefix(toNestGlobalPrefix(apiPrefix), {
    exclude: [
      { path: 'health/live', method: RequestMethod.GET },
      { path: 'health/ready', method: RequestMethod.GET },
      ONEC_AGENT_PREFIX_EXCLUDE,
      BAZIS_AGENT_PREFIX_EXCLUDE,
      DB_READER_PREFIX_EXCLUDE,
      { path: `${LABEL_PRINT_AGENT_API_PATH}/{*path}`, method: RequestMethod.ALL },
    ],
  });
  app.enableCors({
    origin: (
      origin: string | undefined,
      callback: (error: Error | null, allow?: boolean) => void,
    ) => {
      if (isOriginAllowed(origin, cors.origins)) {
        callback(null, true);
        return;
      }

      callback(new Error('CORS origin denied'), false);
    },
    credentials: cors.credentials,
    exposedHeaders: [
      'Content-Disposition',
      'ETag',
      'X-ERP-Stream-Cursor',
      'X-ERP-Realtime-Enabled',
      'Retry-After',
    ],
  });
  setupSwagger(app, {
    API_PREFIX: config.get('API_PREFIX', { infer: true }),
    SWAGGER_ENABLED: config.get('SWAGGER_ENABLED', { infer: true }),
    SWAGGER_PATH: config.get('SWAGGER_PATH', { infer: true }),
  });

  // SIGTERM/SIGINT run module destroy hooks (e.g. the deferred realtime drain finishes its
  // active attempt and logs «drain stopped», «Переделка» §5.9) before the process exits.
  app.enableShutdownHooks(['SIGTERM', 'SIGINT']);
  await app.listen(config.get('PORT', { infer: true }));

  if (onecAgentEnabled) {
    const agentServer = listenOnecAgent(app, onecAgentPort);
    const close = () => agentServer.close();
    process.once('SIGTERM', close);
    process.once('SIGINT', close);
  }
  if (dbReaderHttpEnabled) {
    const dbReaderServer = listenDbReader(app, dbReaderPort);
    const close = () => dbReaderServer.close();
    process.once('SIGTERM', close);
    process.once('SIGINT', close);
  }
  if (bazisAgentEnabled) {
    const bazisServer = listenBazisAgent(app, bazisAgentPort);
    const close = () => bazisServer.close();
    process.once('SIGTERM', close);
    process.once('SIGINT', close);
  }
}

void bootstrap();
