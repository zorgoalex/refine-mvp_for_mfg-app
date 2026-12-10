import type { VercelRequest, VercelResponse } from '@vercel/node';
import { buildFrontendRuntimeConfig, normalizeTaskBoardUrl, readBooleanEnv } from './_lib/frontend-runtime-config';

/** The task board stand used by stage ERP (the production board is not deployed yet; decision of 09.12.2026). */
const STAGE_TASK_BOARD_URL = 'https://tasks-dev.mebelkz.app';

export default function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method === 'OPTIONS') {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    return res.status(204).end();
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD, OPTIONS');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const baseConfig = buildFrontendRuntimeConfig();
  const config = {
    ...baseConfig,
    deployment: {
      gitCommitSha: normalizeGitCommitSha(process.env.VERCEL_GIT_COMMIT_SHA),
    },
    apiUrl: baseConfig.apiUrl || inferRuntimeApiUrl(req),
    hasuraUrl: baseConfig.hasuraUrl || inferRuntimeHasuraUrl(req),
    ui: {
      ...baseConfig.ui,
      // «Доска задач»: an explicit RUNTIME_CONFIG_TASK_BOARD_URL wins; otherwise stage opens the dev stand.
      taskBoardUrl: process.env.RUNTIME_CONFIG_TASK_BOARD_URL?.trim()
        ? baseConfig.ui.taskBoardUrl
        : isStageRuntime(req) ? normalizeTaskBoardUrl(STAGE_TASK_BOARD_URL) : baseConfig.ui.taskBoardUrl,
    },
    features: {
      ...baseConfig.features,
      statusAutomation: readBooleanEnv(process.env.RUNTIME_CONFIG_STATUS_AUTOMATION, false),
      // Customer screen UI: on by default on stage, production needs RUNTIME_CONFIG_CLIENT_SCREEN=true.
      // Presenting also needs the organisation switch in «Конфигурация» (client_screen_settings.enabled).
      clientScreen: readBooleanEnv(process.env.RUNTIME_CONFIG_CLIENT_SCREEN, isStageRuntime(req)),
      // Stage deployment enables the film catalog / inventory UI by default (APIs stay gated by
      // backend flags); production needs an explicit RUNTIME_CONFIG_* value.
      filmCatalogImport: readBooleanEnv(process.env.RUNTIME_CONFIG_FILM_CATALOG_IMPORT, isStageRuntime(req)),
      inventory: readBooleanEnv(process.env.RUNTIME_CONFIG_INVENTORY, isStageRuntime(req)),
    },
  };

  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method === 'HEAD') {
    return res.status(200).end();
  }

  return res.status(200).json(config);
}

function normalizeGitCommitSha(value: string | undefined): string | null {
  const normalized = value?.trim().toLowerCase() ?? '';
  return /^[0-9a-f]{40}$/.test(normalized) ? normalized : null;
}

function isStageRuntime(req: VercelRequest): boolean {
  const rawHost = Array.isArray(req.headers?.host) ? req.headers.host[0] : req.headers?.host;
  const host = rawHost?.trim().toLowerCase().replace(/:\d+$/, '') ?? '';
  return host === 'app-test.mebelkz.app' || process.env.VERCEL_GIT_COMMIT_REF === 'feat/backend-erp-stage1';
}

function inferRuntimeApiUrl(req: VercelRequest): string {
  const rawHost = Array.isArray(req.headers?.host) ? req.headers.host[0] : req.headers?.host;
  const host = rawHost?.trim().toLowerCase().replace(/:\d+$/, '') ?? '';

  if (
    host === 'app-test.mebelkz.app' ||
    process.env.VERCEL_ENV === 'preview' ||
    process.env.VERCEL_GIT_COMMIT_REF === 'feat/backend-erp-stage1'
  ) {
    return 'https://backend-test.mebelkz.app';
  }

  return '';
}

function inferRuntimeHasuraUrl(req: VercelRequest): string {
  const rawHost = Array.isArray(req.headers?.host) ? req.headers.host[0] : req.headers?.host;
  const host = rawHost?.trim().toLowerCase().replace(/:\d+$/, '') ?? '';

  if (
    host === 'app-test.mebelkz.app' ||
    process.env.VERCEL_ENV === 'preview' ||
    process.env.VERCEL_GIT_COMMIT_REF === 'feat/backend-erp-stage1'
  ) {
    return 'https://hasura-test.mebelkz.app/v1/graphql';
  }

  if (host === 'mebelkz.app' || host === 'www.mebelkz.app') {
    return 'https://hasura-ovh.mebelkz.app/v1/graphql';
  }

  return '';
}
