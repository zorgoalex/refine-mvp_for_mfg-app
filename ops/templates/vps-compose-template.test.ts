import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const repoRoot = resolve(__dirname, '../..');

function readTemplate(path: string): string {
  return readFileSync(resolve(repoRoot, path), 'utf8');
}

describe('VPS compose backend runtime flags', () => {
  it('defines WAHA as a bounded internal profile with dedicated egress', () => {
    const composePath = resolve(repoRoot, 'ops/templates/docker-compose.vps.yml');
    const envPath = resolve(repoRoot, 'ops/templates/env.vps.example');
    const rendered = JSON.parse(
      execFileSync(
        'docker',
        [
          'compose',
          '--env-file',
          envPath,
          '-f',
          composePath,
          '--profile',
          'whatsapp',
          'config',
          '--format',
          'json',
        ],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            COMPOSE_PROFILES: 'whatsapp',
            CNC_TELEGRAM_WORKER_IMAGE_REVISION: 'd0e683b40744',
          },
        },
      ),
    );
    const waha = rendered.services.waha;
    expect(waha.image).toBe('devlikeapro/waha:gows-2026.11.1');
    expect(waha.ports).toBeUndefined();
    expect(waha.labels).toBeUndefined();
    expect(Object.keys(waha.networks).sort()).toEqual(
      expect.arrayContaining(['back', 'whatsapp_egress']),
    );
    expect(Object.keys(waha.networks)).not.toEqual(expect.arrayContaining(['edge', 'host_access']));
    expect(waha.environment.WAHA_DASHBOARD_ENABLED).toBe('false');
    expect(waha.environment.WHATSAPP_SWAGGER_ENABLED).toBe('false');
    expect(waha.environment.WHATSAPP_DOWNLOAD_MEDIA).toBe('false');
    const egressUsers = Object.entries(rendered.services)
      .filter(([, service]) =>
        Object.keys((service as { networks?: object }).networks ?? {}).includes('whatsapp_egress'),
      )
      .map(([name]) => name);
    expect(egressUsers).toEqual(['waha']);
    // Hasura's query-log grew its json log to 3.9 GB in production without rotation.
    expect(rendered.services.hasura.logging).toEqual({
      driver: 'json-file',
      options: { 'max-size': '50m', 'max-file': '3' },
    });
  }, 60_000); // renders `docker compose config`: several seconds on a loaded host

  it('passes the DB reader connector settings to the backend, flags off and the URL empty by default', () => {
    const compose = readTemplate('ops/templates/docker-compose.vps.yml');
    expect(compose).toContain('DB_READER_DATABASE_URL: ${DB_READER_DATABASE_URL:-}');
    for (const key of ['BACKEND_ENABLE_DB_READER_INTERNAL', 'BACKEND_ENABLE_DB_READER_HTTP', 'DB_READER_INTERACTIVE_LANE']) {
      expect(compose).toContain(`${key}: \${${key}:-false}`);
    }
    expect(compose).toContain('DB_READER_PORT: ${DB_READER_PORT:-3004}');
    expect(compose).toContain('traefik.http.middlewares.backend-strip-onec-headers.headers.customrequestheaders.X-Db-Reader-Ingress-Auth=');
    for (const key of ['DB_READER_INGRESS_SECRET', 'DB_READER_INGRESS_SECRET_PREVIOUS', 'DB_READER_KEY_EPOCH']) {
      expect(compose).toContain(`${key}: \${${key}:-}`);
    }
  });

  it.each([
    [undefined, 'false'],
    ['', 'false'],
    ['true', 'true'],
  ])('passes BACKEND_ENABLE_COREL=%s to the backend with a safe default', (value, expected) => {
    const env: NodeJS.ProcessEnv = { ...process.env, CNC_TELEGRAM_WORKER_IMAGE_REVISION: 'd0e683b40744' };
    if (value === undefined) {
      delete env.BACKEND_ENABLE_COREL;
      delete env.COREL_PILOT_USER_IDS;
    } else {
      env.BACKEND_ENABLE_COREL = value;
      env.COREL_PILOT_USER_IDS = value ? '12,34' : '';
    }
    const rendered = JSON.parse(
      execFileSync(
        'docker',
        [
          'compose', '--env-file', resolve(repoRoot, 'ops/templates/env.vps.example'),
          '-f', resolve(repoRoot, 'ops/templates/docker-compose.vps.yml'),
          'config', '--format', 'json',
        ],
        { encoding: 'utf8', env },
      ),
    );
    expect(rendered.services.backend.environment.BACKEND_ENABLE_COREL).toBe(expected);
    expect(rendered.services.backend.environment.COREL_PILOT_USER_IDS).toBe(value ? '12,34' : '');
    for (const key of ['BACKEND_ENABLE_COREL', 'COREL_PILOT_USER_IDS']) {
      const recipients = Object.keys(rendered.services).filter(
        (service) => Object.hasOwn(rendered.services[service].environment ?? {}, key),
      );
      expect(recipients).toEqual(['backend']);
    }
  }, 60_000);

  it('keeps browser auth sessions active for 48 hours by default', () => {
    const compose = readTemplate('ops/templates/docker-compose.vps.yml');
    const envExample = readTemplate('ops/templates/env.vps.example');

    expect(compose).toContain('AUTH_SESSION_TTL_SECONDS: ${AUTH_SESSION_TTL_SECONDS:-172800}');
    expect(envExample).toContain('AUTH_SESSION_TTL_SECONDS=172800');
  });

  it('injects exact identity and realtime gates into the backend runtime environment', () => {
    const identityOverlay = readTemplate('ops/templates/docker-compose.backend-build-identity.yml');

    expect(identityOverlay).toMatch(
      /environment:\s*\n\s+BACKEND_BUILD_SHA: \$\{BACKEND_BUILD_SHA:\?BACKEND_BUILD_SHA must identify the exact repository HEAD\}/,
    );
    for (const key of [
      'BACKEND_ENABLE_ORDER_LIVE_SNAPSHOT',
      'BACKEND_ENABLE_ORDER_REALTIME_WRITES',
      'BACKEND_ENABLE_ORDER_REALTIME_STREAM',
    ]) {
      expect(identityOverlay).toContain(`${key}: \${${key}:-false}`);
    }
  });

  it('renders an exact backend image and build identity through the deploy overlay', () => {
    const sha = 'a154fef554948d9643630a827cb1aa4795117e54';
    const composePath = resolve(repoRoot, 'ops/templates/docker-compose.vps.yml');
    const identityOverlayPath = resolve(
      repoRoot,
      'ops/templates/docker-compose.backend-build-identity.yml',
    );
    const envPath = resolve(repoRoot, 'ops/templates/env.vps.example');
    const backendContext = resolve(repoRoot, 'backend');
    const rendered = JSON.parse(
      execFileSync(
        'docker',
        [
          'compose',
          '--env-file',
          envPath,
          '-f',
          composePath,
          '-f',
          identityOverlayPath,
          'config',
          '--format',
          'json',
        ],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            BACKEND_BUILD_CONTEXT: backendContext,
            BACKEND_BUILD_IMAGE: `erp-backend:${sha}`,
            BACKEND_BUILD_SHA: sha,
            CNC_TELEGRAM_WORKER_IMAGE_REVISION: sha,
          },
        },
      ),
    );

    expect(rendered.services.backend.image).toBe(`erp-backend:${sha}`);
    expect(rendered.services.backend.build.context).toBe(backendContext);
    expect(rendered.services.backend.build.args.BACKEND_BUILD_SHA).toBe(sha);
    expect(rendered.services.backend.environment.BACKEND_BUILD_SHA).toBe(sha);
  });

  it('passes the Bazis-cut flag with a safe default and documents activation', () => {
    const compose = readTemplate('ops/templates/docker-compose.vps.yml');
    const localCompose = readTemplate('backend/docker-compose.yml');
    const envExample = readTemplate('ops/templates/env.vps.example');

    expect(compose).toContain('BACKEND_ENABLE_BAZIS_CUT: ${BACKEND_ENABLE_BAZIS_CUT:-false}');
    expect(localCompose).toContain('BACKEND_ENABLE_BAZIS_CUT: ${BACKEND_ENABLE_BAZIS_CUT:-false}');
    expect(envExample).toContain('BACKEND_ENABLE_BAZIS_CUT=false');
  });

  it('passes the 1C warehouse autosync flag and its service actor with safe defaults', () => {
    const compose = readTemplate('ops/templates/docker-compose.vps.yml');
    const envExample = readTemplate('ops/templates/env.vps.example');

    expect(compose).toContain('BACKEND_INVENTORY_ONEC_AUTOSYNC: ${BACKEND_INVENTORY_ONEC_AUTOSYNC:-false}');
    expect(compose).toContain('BACKEND_INVENTORY_ONEC_AUTOSYNC_ACTOR_USER_ID: ${BACKEND_INVENTORY_ONEC_AUTOSYNC_ACTOR_USER_ID:-}');
    expect(envExample).toContain('BACKEND_INVENTORY_ONEC_AUTOSYNC=false');
    expect(envExample).toContain('BACKEND_INVENTORY_ONEC_AUTOSYNC_ACTOR_USER_ID=');
  });

  it('passes the 1C consumption projection flag with a safe default', () => {
    const compose = readTemplate('ops/templates/docker-compose.vps.yml');
    const envExample = readTemplate('ops/templates/env.vps.example');

    expect(compose).toContain('BACKEND_INVENTORY_ONEC_CONSUMPTION: ${BACKEND_INVENTORY_ONEC_CONSUMPTION:-false}');
    expect(envExample).toContain('BACKEND_INVENTORY_ONEC_CONSUMPTION=false');
    expect(compose).toContain('BACKEND_INVENTORY_ONEC_RECEIPTS: ${BACKEND_INVENTORY_ONEC_RECEIPTS:-false}');
    expect(envExample).toContain('BACKEND_INVENTORY_ONEC_RECEIPTS=false');
  });

  it('passes the resource procurement flag with a safe default', () => {
    const compose = readTemplate('ops/templates/docker-compose.vps.yml');
    const localCompose = readTemplate('backend/docker-compose.yml');
    const envExample = readTemplate('ops/templates/env.vps.example');

    expect(compose).toContain('BACKEND_RESOURCE_PROCUREMENT_ENABLED: ${BACKEND_RESOURCE_PROCUREMENT_ENABLED:-false}');
    expect(localCompose).toContain('BACKEND_RESOURCE_PROCUREMENT_ENABLED: ${BACKEND_RESOURCE_PROCUREMENT_ENABLED:-false}');
    expect(envExample).toContain('BACKEND_RESOURCE_PROCUREMENT_ENABLED=false');
    expect(compose).toContain('BACKEND_PROCUREMENT_WORKSPACE_ENABLED: ${BACKEND_PROCUREMENT_WORKSPACE_ENABLED:-false}');
    expect(localCompose).toContain('BACKEND_PROCUREMENT_WORKSPACE_ENABLED: ${BACKEND_PROCUREMENT_WORKSPACE_ENABLED:-false}');
    expect(envExample).toContain('BACKEND_PROCUREMENT_WORKSPACE_ENABLED=false');
  });

  it('passes Groups feature flags to the backend container with safe defaults', () => {
    const compose = readTemplate('ops/templates/docker-compose.vps.yml');

    expect(compose).toContain('BACKEND_ENABLE_GROUPS: ${BACKEND_ENABLE_GROUPS:-false}');
    expect(compose).toContain('BACKEND_GROUPS_READ_ONLY: ${BACKEND_GROUPS_READ_ONLY:-true}');
    expect(compose).toContain(
      'BACKEND_ENABLE_GROUPS_BATCH_LINK_WRITE: ${BACKEND_ENABLE_GROUPS_BATCH_LINK_WRITE:-false}',
    );
    expect(compose).toContain(
      'BACKEND_ENABLE_GROUP_P8_NOTIFICATIONS: ${BACKEND_ENABLE_GROUP_P8_NOTIFICATIONS:-false}',
    );
  });

  it('documents Groups feature flags in the VPS env example with safe defaults', () => {
    const envExample = readTemplate('ops/templates/env.vps.example');

    expect(envExample).toContain('BACKEND_ENABLE_GROUPS=false');
    expect(envExample).toContain('BACKEND_GROUPS_READ_ONLY=true');
    expect(envExample).toContain('BACKEND_ENABLE_GROUPS_BATCH_LINK_WRITE=false');
    expect(envExample).toContain('BACKEND_ENABLE_GROUP_P8_NOTIFICATIONS=false');
  });

  it('passes status automation through and documents its default-off behavior', () => {
    const compose = readTemplate('ops/templates/docker-compose.vps.yml');
    const envExample = readTemplate('ops/templates/env.vps.example');

    expect(compose).toContain('BACKEND_STATUS_AUTOMATION: ${BACKEND_STATUS_AUTOMATION:-false}');
    expect(envExample).toContain('# событийные автостатусы, движок off by default');
    expect(envExample).toContain('BACKEND_STATUS_AUTOMATION=false');
  });

  it('passes every MDF engine flag through with safe defaults (runbook configuration reaches the backend)', () => {
    const compose = readTemplate('ops/templates/docker-compose.vps.yml');
    const envExample = readTemplate('ops/templates/env.vps.example');
    for (const flag of ['SHADOW_INTAKE', 'SHADOW_COMPARE', 'PINNED_DISPATCH', 'JOB_WORKER', 'PUBLISHED_READS', 'BAZIS_REFILL',
      'ORDER_CORRECTIONS', 'BATH_DUPLICATES_READ', 'BATH_DUPLICATES_WRITE']) {
      expect(compose).toContain(`BACKEND_MDF_${flag}: \${BACKEND_MDF_${flag}:-false}`);
      expect(envExample).toContain(`BACKEND_MDF_${flag}=false`);
    }
    expect(compose).toContain('BACKEND_MDF_RECONCILER_ACTOR_ID: ${BACKEND_MDF_RECONCILER_ACTOR_ID:-}');
    expect(envExample).toContain('BACKEND_MDF_RECONCILER_ACTOR_ID=');
  });

  it('passes order realtime gates with safe defaults', () => {
    const compose = readTemplate('ops/templates/docker-compose.vps.yml');
    const localCompose = readTemplate('backend/docker-compose.yml');
    const envExample = readTemplate('ops/templates/env.vps.example');

    for (const key of [
      'BACKEND_ENABLE_ORDER_LIVE_SNAPSHOT',
      'BACKEND_ENABLE_ORDER_REALTIME_WRITES',
      'BACKEND_ENABLE_ORDER_REALTIME_STREAM',
    ]) {
      expect(compose).toContain(`${key}: \${${key}:-false}`);
      expect(localCompose).toContain(`${key}: \${${key}:-false}`);
      expect(envExample).toContain(`${key}=false`);
    }
    expect(envExample).toContain('RUNTIME_CONFIG_ORDER_REALTIME=true');
    expect(envExample).toContain('order_realtime.rollout');
  });

  it('passes CNC Telegram feature gate with safe defaults', () => {
    const compose = readTemplate('ops/templates/docker-compose.vps.yml');
    const localCompose = readTemplate('backend/docker-compose.yml');
    const envExample = readTemplate('ops/templates/env.vps.example');

    expect(compose).toContain('BACKEND_ENABLE_CNC_TELEGRAM: ${BACKEND_ENABLE_CNC_TELEGRAM:-false}');
    expect(localCompose).toContain(
      'BACKEND_ENABLE_CNC_TELEGRAM: ${BACKEND_ENABLE_CNC_TELEGRAM:-false}',
    );
    expect(envExample).toContain('BACKEND_ENABLE_CNC_TELEGRAM=false');
  });

  it('renders explicit worker audit policy for bearer-only backend auth', () => {
    const composePath = resolve(repoRoot, 'ops/templates/docker-compose.vps.yml');
    const envPath = resolve(repoRoot, 'ops/templates/env.vps.example');
    const rendered = JSON.parse(
      execFileSync(
        'docker',
        ['compose', '--env-file', envPath, '-f', composePath, 'config', '--format', 'json'],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            ERP_BEARER_TOKEN: 'test-bearer-token',
            CNC_TELEGRAM_WORKER_IMAGE_REVISION: 'd0e683b40744',
            COMPOSE_PROFILES: 'cnc-telegram',
            ERP_WORKER_LOGIN: '',
            TELEGRAM_ALLOWED_CHAT_ID: '',
            CNC_TELEGRAM_WORKER_USERNAME: 'cnc-bearer-worker',
            CNC_TELEGRAM_ALLOWED_CHAT_IDS: '-1009007199254740993',
          },
        },
      ),
    );

    expect(rendered.services.backend.environment.CNC_TELEGRAM_WORKER_USERNAME).toBe(
      'cnc-bearer-worker',
    );
    expect(rendered.services.backend.environment.CNC_TELEGRAM_ALLOWED_CHAT_IDS).toBe(
      '-1009007199254740993',
    );
    expect(rendered.services.backend.environment.CNC_TELEGRAM_MANUAL_IMPORT_ENABLED).toBe('false');
    expect(rendered.services['cnc-telegram-worker'].command).toEqual(['serve']);
    expect(
      rendered.services['cnc-telegram-worker'].labels['com.mebelkz.cnc-telegram-worker.command'],
    ).toBe('serve');
    expect(
      rendered.services['cnc-telegram-worker'].labels[
        'com.mebelkz.cnc-telegram-worker.image-revision'
      ],
    ).toBe('d0e683b40744');
  });

  it('defines the CNC Telegram Telethon worker as an internal profile service', () => {
    const compose = readTemplate('ops/templates/docker-compose.vps.yml');
    const overlay = readTemplate('ops/templates/docker-compose.cnc-telegram-worker.yml');
    const envExample = readTemplate('ops/templates/env.vps.example');
    const workerScript = readTemplate('ops/cnc-telegram-worker.sh');
    const glmModelInitSegment = compose.slice(
      compose.indexOf('  glm-ocr-model-init:'),
      compose.indexOf('  glm-ocr-llama:'),
    );
    const glmLlamaSegment = compose.slice(
      compose.indexOf('  glm-ocr-llama:'),
      compose.indexOf('  glm-ocr-runner:'),
    );
    const glmRunnerSegment = compose.slice(
      compose.indexOf('  glm-ocr-runner:'),
      compose.indexOf('  cnc-telegram-worker:'),
    );
    const workerSegment = compose.slice(
      compose.indexOf('  cnc-telegram-worker:'),
      compose.indexOf('  cad-service:'),
    );
    const overlayGlmSegment = overlay.slice(
      overlay.indexOf('  glm-ocr-model-init:'),
      overlay.indexOf('  cnc-telegram-worker:'),
    );
    const overlayWorkerSegment = overlay.slice(overlay.indexOf('  cnc-telegram-worker:'));

    expect(compose).toContain('glm-ocr-model-init:');
    expect(compose).toContain('image: ${GLM_OCR_MODEL_INIT_IMAGE:-curlimages/curl:8.10.1}');
    expect(compose).toContain(
      'GLM_OCR_MODEL_URL: ${GLM_OCR_MODEL_URL:-https://huggingface.co/ggml-org/GLM-OCR-GGUF/resolve/main/GLM-OCR-Q8_0.gguf?download=true}',
    );
    expect(compose).toContain(
      'GLM_OCR_MMPROJ_URL: ${GLM_OCR_MMPROJ_URL:-https://huggingface.co/ggml-org/GLM-OCR-GGUF/resolve/main/mmproj-GLM-OCR-Q8_0.gguf?download=true}',
    );
    expect(compose).toContain('glm-ocr-llama:');
    expect(compose).toContain('image: ${GLM_OCR_LLAMA_IMAGE:-ghcr.io/ggml-org/llama.cpp:server}');
    expect(compose).toContain('/models/${GLM_OCR_MODEL_FILE:-GLM-OCR-Q8_0.gguf}');
    expect(compose).toContain('/models/${GLM_OCR_MMPROJ_FILE:-mmproj-GLM-OCR-Q8_0.gguf}');
    expect(compose).toContain('glm-ocr-runner:');
    expect(compose).toContain(
      'context: ${GLM_OCR_RUNNER_BUILD_CONTEXT:-./repo_erp/glm-ocr-runner}',
    );
    expect(compose).toContain('LLAMA_SERVER_URL: ${LLAMA_SERVER_URL:-http://glm-ocr-llama:8080}');
    expect(glmModelInitSegment).toContain('profiles: ["cnc-telegram-glm"]');
    expect(glmLlamaSegment).toContain('profiles: ["cnc-telegram-glm"]');
    expect(glmRunnerSegment).toContain('profiles: ["cnc-telegram-glm"]');
    expect(compose).toContain('cnc-telegram-worker:');
    expect(workerSegment).toContain('profiles: ["cnc-telegram"]');
    expect(compose).toContain('context: ./repo_erp/cnc-telegram-worker');
    expect(compose).not.toContain('CNC_TELEGRAM_WORKER_BUILD_CONTEXT');
    expect(compose).toContain('ERP_STACK_ENV: ${ERP_STACK_ENV:-test}');
    expect(compose).toContain('CNC_TELEGRAM_WORKER_ROLE: ${CNC_TELEGRAM_WORKER_ROLE:-reader}');
    expect(compose).toContain(
      'CNC_TELEGRAM_ALLOW_NON_PROD_WRITER: ${CNC_TELEGRAM_ALLOW_NON_PROD_WRITER:-false}',
    );
    expect(workerSegment).toContain('command: ["serve"]');
    expect(workerSegment).not.toContain('command: ["daemon"]');
    expect(workerSegment).toContain('com.mebelkz.cnc-telegram-worker.image-revision');
    expect(workerSegment).not.toContain(':-unknown');
    expect(workerSegment).toContain(
      'CNC_TELEGRAM_WORKER_IMAGE_REVISION must be an immutable git revision',
    );
    expect(workerSegment).toContain('CNC_TELEGRAM_SESSION_LEASE_TTL_SECONDS');
    expect(workerSegment).toContain('CNC_TELEGRAM_SESSION_HEARTBEAT_SECONDS');
    expect(workerSegment).toContain('CNC_TELEGRAM_MANUAL_IMPORT_ENABLED');
    expect(compose).toContain('TELEGRAM_API_ID: ${TELEGRAM_API_ID:-}');
    expect(compose).toContain(
      'ERP_API_URL: ${CNC_TELEGRAM_ERP_API_URL:-http://backend:3000/api/v1}',
    );
    expect(compose).toContain('CNC_ENABLE_GLM_OCR: ${CNC_ENABLE_GLM_OCR:-false}');
    expect(compose).toContain(
      'CNC_OCR_COMMAND: ${CNC_OCR_COMMAND:-python -m cnc_telegram_worker.rapid_ocr_client --image {image}}',
    );
    expect(compose).toContain(
      'CNC_OCR_COMMAND_TIMEOUT_SECONDS: ${CNC_OCR_COMMAND_TIMEOUT_SECONDS:-180}',
    );
    expect(compose).toContain(
      'GLM_OCR_RUNNER_URL: ${GLM_OCR_RUNNER_URL:-http://glm-ocr-runner:8001/ocr}',
    );
    expect(compose).toContain('CNC_TEMP_TTL_HOURS: ${CNC_TEMP_TTL_HOURS:-24}');
    expect(compose).toContain('CNC_POLL_INTERVAL_SECONDS: ${CNC_POLL_INTERVAL_SECONDS:-60}');
    expect(compose).toContain('cnc-telegram-worker-data:/data');
    expect(compose).toContain('cnc-telegram-worker-data:');
    expect(compose).toContain('glm-ocr-model-cache:');
    expect(workerSegment).toMatch(/networks:[\s\S]*- back[\s\S]*- host_access[\s\S]*cpus:/);
    expect(overlay).toMatch(
      /cnc-telegram-worker:[\s\S]*networks:[\s\S]*- back[\s\S]*- host_access/,
    );
    expect(workerSegment).not.toMatch(/traefik\.enable=true|ports:/);
    expect(overlay).toContain('glm-ocr-model-init:');
    expect(overlay).toContain('glm-ocr-llama:');
    expect(overlay).toContain('glm-ocr-runner:');
    expect(overlay).toContain('cnc-telegram-worker:');
    expect(overlayGlmSegment).toContain('profiles: !override ["cnc-telegram-glm"]');
    expect(overlayGlmSegment).not.toContain('profiles: !override ["cnc-telegram"]');
    expect(overlayWorkerSegment).toContain('profiles: !override ["cnc-telegram"]');
    expect(overlayWorkerSegment).toContain(
      'context: ${CNC_TELEGRAM_WORKER_BUILD_CONTEXT:?CNC_TELEGRAM_WORKER_BUILD_CONTEXT must identify the exact repository worker}',
    );
    expect(overlayWorkerSegment).toContain('command: ["serve"]');
    expect(overlayWorkerSegment).not.toContain('command: ["daemon"]');
    expect(overlay).toContain('ERP_STACK_ENV: ${ERP_STACK_ENV:-test}');
    expect(overlay).toContain('CNC_TELEGRAM_WORKER_ROLE: ${CNC_TELEGRAM_WORKER_ROLE:-reader}');
    expect(overlay).toContain('cnc-telegram-worker-data:/data');
    expect(envExample).toContain('ERP_STACK_ENV=test');
    expect(envExample).toContain('COMPOSE_PROFILES=');
    expect(envExample).toContain('# COMPOSE_PROFILES=cnc-telegram');
    expect(envExample).not.toContain('CNC_TELEGRAM_WORKER_BUILD_CONTEXT');
    expect(envExample).toContain('CNC_TELEGRAM_WORKER_ROLE=reader');
    expect(envExample).toContain('CNC_TELEGRAM_ALLOW_NON_PROD_WRITER=false');
    expect(envExample).toContain('CNC_TELEGRAM_MANUAL_IMPORT_ENABLED=false');
    expect(envExample).toContain('CNC_POLL_INTERVAL_SECONDS=60');
    expect(envExample).toContain('CNC_OCR_ENGINE=rapidocr-ppocrv5-eslav');
    expect(envExample).toContain('COMPOSE_PROFILES=cnc-telegram,cnc-telegram-glm');
    expect(envExample).toContain('CNC_OCR_ENGINE=glm-ocr-0.9b-q8');
    expect(envExample).toContain(
      'CNC_OCR_COMMAND="python -m cnc_telegram_worker.rapid_ocr_client --image {image}"',
    );
    expect(envExample).toContain('CNC_ENABLE_GLM_OCR=false');
    expect(envExample).toContain('CNC_ENABLE_GLM_OCR=true');
    expect(envExample).toContain('GLM_OCR_RUNNER_BUILD_CONTEXT=./repo_erp/glm-ocr-runner');
    expect(envExample).toContain('GLM_OCR_MODEL_FILE=GLM-OCR-Q8_0.gguf');
    expect(envExample).toContain('GLM_OCR_MMPROJ_FILE=mmproj-GLM-OCR-Q8_0.gguf');
    const normalUpSegment = workerScript.slice(
      workerScript.indexOf('  up)'),
      workerScript.indexOf('  up-glm)'),
    );
    expect(normalUpSegment).toContain('compose up -d --build cnc-telegram-worker');
    expect(normalUpSegment).not.toContain('compose up -d --build glm-ocr-model-init');
    expect(workerScript).toContain('enable_profile cnc-telegram-glm');
    expect(workerScript).toContain('export CNC_ENABLE_GLM_OCR="true"');
    expect(workerScript).toContain(
      'export CNC_OCR_COMMAND_TIMEOUT_SECONDS="$((10#$client_timeout + 60))"',
    );
    expect(workerScript).toContain('export CNC_OCR_ENGINE="glm-ocr-0.9b-q8"');
    expect(workerScript).toContain(
      'compose up -d --build --wait --wait-timeout 1800 glm-ocr-runner',
    );
    expect(workerScript).toMatch(
      /--wait-timeout 1800 glm-ocr-runner[\s\S]*compose up -d --build cnc-telegram-worker/,
    );
  });

  it('defines target-specific Docker Compose overlays for test and prod', () => {
    const testOverlay = readTemplate('ops/templates/docker-compose.test.yml');
    const prodOverlay = readTemplate('ops/templates/docker-compose.prod.yml');

    expect(testOverlay).toContain('ERP_STACK_ENV: test');
    expect(testOverlay).toContain('CNC_TELEGRAM_WORKER_ROLE: reader');
    expect(testOverlay).toContain('CNC_BACKFILL_ON_START: "false"');
    expect(testOverlay).not.toContain('restart: "no"');
    expect(prodOverlay).toContain('ERP_STACK_ENV: prod');
    expect(prodOverlay).toContain('CNC_TELEGRAM_WORKER_ROLE: ${CNC_TELEGRAM_WORKER_ROLE:-writer}');
    expect(prodOverlay).toContain('CNC_TELEGRAM_ALLOW_NON_PROD_WRITER: "false"');
  });

  it('publishes the CAD service on a public traefik subdomain with internal access', () => {
    const compose = readTemplate('ops/templates/docker-compose.vps.yml');

    expect(compose).toContain('cad-service:');
    expect(compose).toContain('context: ${CAD_BUILD_CONTEXT:-./repo_svgdxf}');
    expect(compose).toContain('traefik.http.routers.cad.rule=Host(`${CAD_FQDN}`)');
    expect(compose).toContain('traefik.http.services.cad.loadbalancer.server.port=8000');
    expect(compose).toContain(
      'CAD_SERVICE_TRUST_PROXY_HEADERS: ${CAD_SERVICE_TRUST_PROXY_HEADERS:-1}',
    );
    expect(compose).toContain(
      'CAD_SERVICE_BASE_URL: ${CAD_SERVICE_BASE_URL:-http://cad-service:8000}',
    );
  });

  it('documents the CAD service env vars in the VPS env example', () => {
    const envExample = readTemplate('ops/templates/env.vps.example');

    expect(envExample).toContain('CAD_FQDN=cad-test.example.com');
    expect(envExample).toContain('CAD_BUILD_CONTEXT=./repo_svgdxf');
    expect(envExample).toContain('CAD_SERVICE_TRUST_PROXY_HEADERS=1');
    expect(envExample).toContain('CAD_SERVICE_BASE_URL=http://cad-service:8000');
  });
});
