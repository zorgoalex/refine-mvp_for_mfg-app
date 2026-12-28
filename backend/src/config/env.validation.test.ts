import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.validation';

describe('backend env validation', () => {
  it('uses safe local defaults without DB settings', () => {
    expect(validateEnv({})).toMatchObject({
      NODE_ENV: 'development',
      API_PREFIX: '/api/v1',
      PORT: 3000,
      FRONTEND_ORIGIN: 'http://localhost:5173',
      LOG_LEVEL: 'info',
      TRUST_PROXY: false,
      REQUEST_ID_HEADER: 'x-request-id',
      DATABASE_SSL: false,
      DATABASE_POOL_MIN: 1,
      DATABASE_POOL_MAX: 10,
      DATABASE_QUERY_TIMEOUT_MS: 10000,
      BACKEND_PERFORMANCE_QUERY_TELEMETRY: false,
      BACKEND_ENABLE_PERFORMANCE_RUM: false,
      BACKEND_RATE_LIMIT_STORE: 'memory',
      ACCESS_TOKEN_TTL_SECONDS: 900,
      AUTH_SESSION_TTL_SECONDS: 172800,
      REFRESH_TOKEN_TTL_DAYS: 7,
      REFRESH_COOKIE_SAME_SITE: 'lax',
      BACKEND_ENABLE_DEADLINES: false,
      BACKEND_ENABLE_GROUPS: false,
      BACKEND_ENABLE_GROUPS_BATCH_LINK_WRITE: false,
      BACKEND_ENABLE_PAYMENTS: false,
      BACKEND_ENABLE_PRODUCTION_ACTIONS: false,
      BACKEND_ENABLE_LABELS: false,
      BACKEND_ENABLE_BAZIS_CUT: false,
      BACKEND_ENABLE_CNC_TELEGRAM: false,
      BACKEND_MDF_PINNED_DISPATCH: false,
      BACKEND_DEADLINES_READ_ONLY: true,
      BACKEND_GROUPS_READ_ONLY: true,
      BACKEND_ENABLE_DEADLINE_WORKER: false,
      BACKEND_DEADLINE_WORKER_SCHEDULER_OWNER: 'none',
      BACKEND_ENABLE_DEADLINE_ORDER_SYNC: false,
      BACKEND_DEADLINE_WORKER_POLL_INTERVAL_MS: 60000,
      BACKEND_DEADLINE_WORKER_BATCH_SIZE: 100,
      BACKEND_DEADLINE_WORKER_ID: 'backend-local',
      BACKEND_DEADLINE_ACTIONS_ENABLED: false,
      BACKEND_DEADLINE_NOTIFICATIONS_ENABLED: false,
      GAS_EXPORT_TIMEOUT_MS: 55000,
      VLM_HEALTH_TIMEOUT_MS: 10000,
      VLM_UPLOAD_TIMEOUT_MS: 30000,
      VLM_ANALYZE_TIMEOUT_MS: 90000,
      VLM_ANALYZE_DAILY_LIMIT: 100,
    });
  });

  it('the automatic clients from 1C need their account and three connections', () => {
    const on = { BACKEND_CLIENT_COUNTERPARTY_AUTOCREATE: 'dry_run', BACKEND_CLIENT_COUNTERPARTY_AUTOLINK_ACTOR_USER_ID: '50' };
    expect(validateEnv({ ...on, DATABASE_POOL_MAX: '3' }).BACKEND_CLIENT_COUNTERPARTY_AUTOCREATE).toBe('dry_run');
    expect(() => validateEnv({ ...on, DATABASE_POOL_MAX: '2' })).toThrow(/DATABASE_POOL_MAX/);
    expect(() => validateEnv({ BACKEND_CLIENT_COUNTERPARTY_AUTOCREATE: 'on' })).toThrow(/AUTOLINK_ACTOR_USER_ID/);
    expect(validateEnv({ DATABASE_POOL_MAX: '1' }).DATABASE_POOL_MAX).toBe(1);
  });

  it('parses numeric and boolean env values', () => {
    expect(
      validateEnv({
        NODE_ENV: 'test',
        PORT: '3100',
        FRONTEND_ORIGIN: 'http://localhost:5173',
        API_PREFIX: 'api/v2',
        DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
        DATABASE_SSL: 'true',
        DATABASE_POOL_MIN: '2',
        DATABASE_POOL_MAX: '20',
        DATABASE_QUERY_TIMEOUT_MS: '15000',
        BACKEND_PERFORMANCE_QUERY_TELEMETRY: 'true',
        BACKEND_ENABLE_PERFORMANCE_RUM: 'true',
        JWT_ACCESS_SECRET: 'x'.repeat(32),
        REFRESH_TOKEN_PEPPER: 'y'.repeat(32),
        ACCESS_TOKEN_TTL_SECONDS: '1200',
        AUTH_SESSION_TTL_SECONDS: '18000',
        REFRESH_TOKEN_TTL_DAYS: '14',
        REFRESH_COOKIE_SECURE: 'true',
        REFRESH_COOKIE_SAME_SITE: 'None',
        TRUST_PROXY: 'true',
        BACKEND_RATE_LIMIT_STORE: 'redis',
        RATE_LIMIT_REDIS_URL: 'redis://localhost:6379',
        BACKEND_ENABLE_PAYMENTS: 'true',
        BACKEND_MDF_PINNED_DISPATCH: 'true',
        BACKEND_ENABLE_PRODUCTION_ACTIONS: 'true',
        BACKEND_ENABLE_DEADLINES: 'true',
        BACKEND_ENABLE_GROUPS: 'true',
        BACKEND_ENABLE_GROUPS_BATCH_LINK_WRITE: 'true',
        BACKEND_GROUPS_READ_ONLY: 'false',
        BACKEND_DEADLINES_READ_ONLY: 'false',
        BACKEND_ENABLE_DEADLINE_WORKER: 'true',
        BACKEND_ENABLE_DEADLINE_ORDER_SYNC: 'true',
        BACKEND_DEADLINE_WORKER_POLL_INTERVAL_MS: '15000',
        BACKEND_DEADLINE_WORKER_BATCH_SIZE: '25',
        BACKEND_DEADLINE_WORKER_ID: 'worker-a',
        BACKEND_DEADLINE_ACTIONS_ENABLED: 'true',
        BACKEND_DEADLINE_NOTIFICATIONS_ENABLED: 'true',
        GAS_WEBAPP_URL: 'https://script.google.com/macros/s/test/exec',
        GAS_API_KEY: 'gas-key',
        GAS_EXPORT_TIMEOUT_MS: '30000',
        VLM_API_URL: 'https://vlm.example.test',
        VLM_HEALTH_TIMEOUT_MS: '5000',
        VLM_UPLOAD_TIMEOUT_MS: '15000',
        VLM_ANALYZE_TIMEOUT_MS: '45000',
        VLM_ANALYZE_DAILY_LIMIT: '25',
        AUTH0_M2M_DOMAIN: 'auth.example.test',
        AUTH0_M2M_CLIENT_ID: 'client-id',
        AUTH0_M2M_CLIENT_SECRET: 'client-secret',
        AUTH0_M2M_AUDIENCE: 'https://vlm.example.test',
        VLM_MAX_UPLOAD_MB: '25',
        VLM_ALLOWED_MIME_TYPES: 'image/png,image/jpeg',
      }),
    ).toMatchObject({
      NODE_ENV: 'test',
      API_PREFIX: '/api/v2',
      PORT: 3100,
      DATABASE_SSL: true,
      DATABASE_POOL_MIN: 2,
      DATABASE_POOL_MAX: 20,
      DATABASE_QUERY_TIMEOUT_MS: 15000,
      BACKEND_PERFORMANCE_QUERY_TELEMETRY: true,
      BACKEND_ENABLE_PERFORMANCE_RUM: true,
      ACCESS_TOKEN_TTL_SECONDS: 1200,
      AUTH_SESSION_TTL_SECONDS: 18000,
      REFRESH_TOKEN_TTL_DAYS: 14,
      REFRESH_COOKIE_SECURE: true,
      REFRESH_COOKIE_SAME_SITE: 'none',
      TRUST_PROXY: true,
      BACKEND_RATE_LIMIT_STORE: 'redis',
      RATE_LIMIT_REDIS_URL: 'redis://localhost:6379',
      BACKEND_ENABLE_PAYMENTS: true,
      BACKEND_MDF_PINNED_DISPATCH: true,
      BACKEND_ENABLE_PRODUCTION_ACTIONS: true,
      BACKEND_ENABLE_DEADLINES: true,
      BACKEND_ENABLE_GROUPS: true,
      BACKEND_ENABLE_GROUPS_BATCH_LINK_WRITE: true,
      BACKEND_GROUPS_READ_ONLY: false,
      BACKEND_DEADLINES_READ_ONLY: false,
      BACKEND_ENABLE_DEADLINE_WORKER: true,
      BACKEND_ENABLE_DEADLINE_ORDER_SYNC: true,
      BACKEND_DEADLINE_WORKER_POLL_INTERVAL_MS: 15000,
      BACKEND_DEADLINE_WORKER_BATCH_SIZE: 25,
      BACKEND_DEADLINE_WORKER_ID: 'worker-a',
      BACKEND_DEADLINE_ACTIONS_ENABLED: true,
      BACKEND_DEADLINE_NOTIFICATIONS_ENABLED: true,
      GAS_WEBAPP_URL: 'https://script.google.com/macros/s/test/exec',
      GAS_API_KEY: 'gas-key',
      GAS_EXPORT_TIMEOUT_MS: 30000,
      VLM_API_URL: 'https://vlm.example.test',
      VLM_HEALTH_TIMEOUT_MS: 5000,
      VLM_UPLOAD_TIMEOUT_MS: 15000,
      VLM_ANALYZE_TIMEOUT_MS: 45000,
      VLM_ANALYZE_DAILY_LIMIT: 25,
      AUTH0_M2M_DOMAIN: 'auth.example.test',
      AUTH0_M2M_CLIENT_ID: 'client-id',
      AUTH0_M2M_CLIENT_SECRET: 'client-secret',
      AUTH0_M2M_AUDIENCE: 'https://vlm.example.test',
      VLM_MAX_UPLOAD_MB: 25,
      VLM_ALLOWED_MIME_TYPES: 'image/png,image/jpeg',
    });
  });

  it('DB reader flags are off by default and parse independently', () => {
    expect(validateEnv({})).toMatchObject({
      BACKEND_ENABLE_DB_READER_INTERNAL: false,
      BACKEND_ENABLE_DB_READER_HTTP: false,
      DB_READER_INTERACTIVE_LANE: false,
    });
    expect(validateEnv({ BACKEND_ENABLE_DB_READER_INTERNAL: 'true', DB_READER_INTERACTIVE_LANE: 'true' })).toMatchObject({
      BACKEND_ENABLE_DB_READER_INTERNAL: true,
      BACKEND_ENABLE_DB_READER_HTTP: false,
      DB_READER_INTERACTIVE_LANE: true,
    });
    // what docker-compose.vps.yml passes when .env has none of them
    const fromCompose = validateEnv({
      DB_READER_DATABASE_URL: '',
      BACKEND_ENABLE_DB_READER_INTERNAL: 'false',
      BACKEND_ENABLE_DB_READER_HTTP: 'false',
      DB_READER_INTERACTIVE_LANE: 'false',
    });
    expect(fromCompose.DB_READER_DATABASE_URL).toBeUndefined();
    expect(fromCompose.BACKEND_ENABLE_DB_READER_INTERNAL).toBe(false);
  });

  it('the DB reader agents API requires its ingress secret(s) of ≥ 32 characters, a key epoch and its own port', () => {
    const ok = { BACKEND_ENABLE_DB_READER_HTTP: 'true', DB_READER_INGRESS_SECRET: 'a'.repeat(32), DB_READER_KEY_EPOCH: 'e1' };
    expect(validateEnv(ok)).toMatchObject({ BACKEND_ENABLE_DB_READER_HTTP: true, DB_READER_PORT: 3004 });
    expect(() => validateEnv({ ...ok, DB_READER_INGRESS_SECRET: 'short' })).toThrow(/DB_READER_INGRESS_SECRET/);
    expect(() => validateEnv({ ...ok, DB_READER_INGRESS_SECRET_PREVIOUS: 'short' })).toThrow(/DB_READER_INGRESS_SECRET_PREVIOUS/);
    expect(validateEnv({ ...ok, DB_READER_INGRESS_SECRET_PREVIOUS: 'b'.repeat(32) })).toBeTruthy();
    expect(() => validateEnv({ ...ok, DB_READER_KEY_EPOCH: '' })).toThrow(/DB_READER_KEY_EPOCH/);
    expect(() => validateEnv({ ...ok, DB_READER_PORT: '3002' })).toThrow(/DB_READER_PORT/);
    // off: nothing of it is required
    expect(validateEnv({ BACKEND_ENABLE_DB_READER_HTTP: 'false' })).toBeTruthy();
  });

  it('requires explicit frontend origin in production', () => {
    expect(() => validateEnv({ NODE_ENV: 'production' })).toThrow(
      /FRONTEND_ORIGIN is required in production/,
    );
  });

  it('rejects invalid port and origin values', () => {
    expect(() =>
      validateEnv({
        PORT: '70000',
        FRONTEND_ORIGIN: 'not-a-url',
      }),
    ).toThrow(/Invalid backend environment/);
  });

  it('normalizes and validates the immutable backend build identity', () => {
    expect(
      validateEnv({
        BACKEND_BUILD_SHA: 'A154FEF554948D9643630A827CB1AA4795117E54',
      }),
    ).toMatchObject({
      BACKEND_BUILD_SHA: 'a154fef554948d9643630a827cb1aa4795117e54',
    });
    expect(() => validateEnv({ BACKEND_BUILD_SHA: 'latest' })).toThrow(/BACKEND_BUILD_SHA/);
    expect(() => validateEnv({ BACKEND_BUILD_SHA: 'a'.repeat(39) })).toThrow(/BACKEND_BUILD_SHA/);
  });

  it('validates database runtime settings when provided or required', () => {
    expect(() =>
      validateEnv({
        DATABASE_URL: 'http://localhost:5432/erp',
      }),
    ).toThrow(/DATABASE_URL/);

    expect(() =>
      validateEnv({
        READINESS_REQUIRE_DATABASE: 'true',
      }),
    ).toThrow(/DATABASE_URL is required/);

    expect(() =>
      validateEnv({
        DATABASE_POOL_MIN: '5',
        DATABASE_POOL_MAX: '3',
      }),
    ).toThrow(/DATABASE_POOL_MIN/);

    expect(() =>
      validateEnv({
        DATABASE_QUERY_TIMEOUT_MS: '0',
      }),
    ).toThrow(/DATABASE_QUERY_TIMEOUT_MS/);
  });

  it('keeps order realtime fail-closed and enforces static flag dependencies', () => {
    expect(validateEnv({})).toMatchObject({
      BACKEND_ENABLE_ORDER_LIVE_SNAPSHOT: false,
      BACKEND_ENABLE_ORDER_REALTIME_WRITES: false,
      BACKEND_ENABLE_ORDER_REALTIME_STREAM: false,
    });

    expect(() =>
      validateEnv({
        BACKEND_ENABLE_ORDER_REALTIME_STREAM: 'true',
      }),
    ).toThrow(/Order realtime features require/);

    expect(() =>
      validateEnv({
        DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
        BACKEND_ENABLE_ORDERS: 'true',
        BACKEND_ENABLE_ORDER_REALTIME_STREAM: 'true',
      }),
    ).toThrow(/requires live snapshot and realtime writes/);
  });

  it('requires DB and auth secrets when backend auth is enabled', () => {
    expect(() =>
      validateEnv({
        BACKEND_ENABLE_AUTH: 'true',
      }),
    ).toThrow(/DATABASE_URL.*JWT_ACCESS_SECRET.*REFRESH_TOKEN_PEPPER/);

    expect(
      validateEnv({
        BACKEND_ENABLE_AUTH: 'true',
        DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
        JWT_ACCESS_SECRET: 'x'.repeat(32),
        REFRESH_TOKEN_PEPPER: 'y'.repeat(32),
      }),
    ).toMatchObject({
      BACKEND_ENABLE_AUTH: true,
      JWT_ACCESS_SECRET: 'x'.repeat(32),
      REFRESH_TOKEN_PEPPER: 'y'.repeat(32),
    });
  });

  it('validates Redis-backed rate limit runtime settings', () => {
    expect(() =>
      validateEnv({
        BACKEND_RATE_LIMIT_STORE: 'redis',
      }),
    ).toThrow(/REDIS_URL or RATE_LIMIT_REDIS_URL/);

    expect(() =>
      validateEnv({
        READINESS_REQUIRE_REDIS: 'true',
      }),
    ).toThrow(/REDIS_URL or RATE_LIMIT_REDIS_URL/);

    expect(() =>
      validateEnv({
        READINESS_REQUIRE_REDIS: 'true',
        RATE_LIMIT_REDIS_URL: 'redis://localhost:6379',
      }),
    ).toThrow(/BACKEND_RATE_LIMIT_STORE=redis/);

    expect(() =>
      validateEnv({
        NODE_ENV: 'staging',
        FRONTEND_ORIGIN: 'https://stage.example.test',
      }),
    ).toThrow(/BACKEND_RATE_LIMIT_STORE=redis/);

    expect(
      validateEnv({
        NODE_ENV: 'staging',
        FRONTEND_ORIGIN: 'https://stage.example.test',
        BACKEND_RATE_LIMIT_STORE: 'redis',
        RATE_LIMIT_REDIS_URL: 'redis://localhost:6379',
      }),
    ).toMatchObject({
      BACKEND_RATE_LIMIT_STORE: 'redis',
      RATE_LIMIT_REDIS_URL: 'redis://localhost:6379',
    });
  });

  it('requires secure refresh cookies for SameSite=None auth canaries', () => {
    expect(() =>
      validateEnv({
        BACKEND_ENABLE_AUTH: 'true',
        DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
        JWT_ACCESS_SECRET: 'x'.repeat(32),
        REFRESH_TOKEN_PEPPER: 'y'.repeat(32),
        REFRESH_COOKIE_SAME_SITE: 'none',
      }),
    ).toThrow(/REFRESH_COOKIE_SECURE=true/);

    expect(
      validateEnv({
        NODE_ENV: 'staging',
        BACKEND_ENABLE_AUTH: 'true',
        DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
        JWT_ACCESS_SECRET: 'x'.repeat(32),
        REFRESH_TOKEN_PEPPER: 'y'.repeat(32),
        REFRESH_COOKIE_SAME_SITE: 'none',
        REFRESH_COOKIE_SECURE: 'true',
        BACKEND_RATE_LIMIT_STORE: 'redis',
        RATE_LIMIT_REDIS_URL: 'redis://localhost:6379',
      }),
    ).toMatchObject({
      REFRESH_COOKIE_SAME_SITE: 'none',
      REFRESH_COOKIE_SECURE: true,
    });
  });

  it('requires DB and GAS settings when order export is enabled for writes', () => {
    expect(() =>
      validateEnv({
        BACKEND_ENABLE_ORDER_EXPORT: 'true',
        BACKEND_EXPORT_DISABLED: 'false',
      }),
    ).toThrow(/DATABASE_URL.*GAS_WEBAPP_URL.*GAS_API_KEY/);

    expect(
      validateEnv({
        BACKEND_ENABLE_ORDER_EXPORT: 'true',
        BACKEND_EXPORT_DISABLED: 'false',
        DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
        GAS_WEBAPP_URL: 'https://script.google.com/macros/s/test/exec',
        GAS_API_KEY: 'gas-key',
      }),
    ).toMatchObject({
      BACKEND_ENABLE_ORDER_EXPORT: true,
      BACKEND_EXPORT_DISABLED: false,
      GAS_WEBAPP_URL: 'https://script.google.com/macros/s/test/exec',
      GAS_API_KEY: 'gas-key',
    });
  });

  it('requires DB when backend payments are enabled', () => {
    expect(() =>
      validateEnv({
        BACKEND_ENABLE_PAYMENTS: 'true',
      }),
    ).toThrow(/DATABASE_URL is required when BACKEND_ENABLE_PAYMENTS is true/);

    expect(
      validateEnv({
        BACKEND_ENABLE_PAYMENTS: 'true',
        DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
      }),
    ).toMatchObject({
      BACKEND_ENABLE_PAYMENTS: true,
    });
  });

  it('requires DB when backend client phones are enabled', () => {
    expect(() =>
      validateEnv({
        BACKEND_ENABLE_CLIENT_PHONES: 'true',
        BACKEND_ENABLE_PRODUCTION_ACTIONS: 'true',
      }),
    ).toThrow(/DATABASE_URL is required when BACKEND_ENABLE_CLIENT_PHONES is true/);

    expect(() =>
      validateEnv({
        BACKEND_ENABLE_CLIENT_PHONES: 'true',
        DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
      }),
    ).toThrow(/BACKEND_ENABLE_PRODUCTION_ACTIONS=true is required/);

    expect(
      validateEnv({
        BACKEND_ENABLE_CLIENT_PHONES: 'true',
        BACKEND_ENABLE_PRODUCTION_ACTIONS: 'true',
        DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
      }),
    ).toMatchObject({
      BACKEND_ENABLE_CLIENT_PHONES: true,
      BACKEND_ENABLE_PRODUCTION_ACTIONS: true,
    });
  });

  it('requires DB when backend production actions are enabled', () => {
    expect(() =>
      validateEnv({
        BACKEND_ENABLE_PRODUCTION_ACTIONS: 'true',
      }),
    ).toThrow(/DATABASE_URL is required when BACKEND_ENABLE_PRODUCTION_ACTIONS is true/);

    expect(
      validateEnv({
        BACKEND_ENABLE_PRODUCTION_ACTIONS: 'true',
        DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
      }),
    ).toMatchObject({
      BACKEND_ENABLE_PRODUCTION_ACTIONS: true,
    });
  });

  it('treats empty optional integration env values as unset when integrations are disabled', () => {
    expect(
      validateEnv({
        BACKEND_ENABLE_ORDER_EXPORT: 'true',
        BACKEND_EXPORT_DISABLED: 'true',
        GAS_WEBAPP_URL: '',
        GAS_API_KEY: '',
        BACKEND_ENABLE_VLM: 'true',
        BACKEND_VLM_DISABLED: 'true',
        VLM_API_URL: '',
        AUTH0_M2M_DOMAIN: '',
        AUTH0_M2M_CLIENT_ID: '',
        AUTH0_M2M_CLIENT_SECRET: '',
        AUTH0_M2M_AUDIENCE: '',
      }),
    ).toMatchObject({
      BACKEND_ENABLE_ORDER_EXPORT: true,
      BACKEND_EXPORT_DISABLED: true,
      GAS_WEBAPP_URL: undefined,
      GAS_API_KEY: undefined,
      BACKEND_ENABLE_VLM: true,
      BACKEND_VLM_DISABLED: true,
      VLM_API_URL: undefined,
      AUTH0_M2M_DOMAIN: undefined,
      AUTH0_M2M_CLIENT_ID: undefined,
      AUTH0_M2M_CLIENT_SECRET: undefined,
      AUTH0_M2M_AUDIENCE: undefined,
    });
  });

  it('requires a versioned API prefix', () => {
    expect(() =>
      validateEnv({
        API_PREFIX: '/api',
      }),
    ).toThrow(/API_PREFIX/);
  });

  it('rejects invalid VLM upload limits', () => {
    expect(() =>
      validateEnv({
        VLM_MAX_UPLOAD_MB: '0',
      }),
    ).toThrow(/VLM_MAX_UPLOAD_MB/);
    expect(() =>
      validateEnv({
        VLM_ALLOWED_MIME_TYPES: '',
      }),
    ).toThrow(/VLM_ALLOWED_MIME_TYPES/);
  });

  it('requires DB, VLM API, and Auth0 M2M settings when VLM actions are enabled', () => {
    expect(() =>
      validateEnv({
        BACKEND_ENABLE_VLM: 'true',
        BACKEND_VLM_DISABLED: 'false',
      }),
    ).toThrow(
      /DATABASE_URL.*VLM_API_URL.*AUTH0_M2M_DOMAIN.*AUTH0_M2M_CLIENT_ID.*AUTH0_M2M_CLIENT_SECRET.*AUTH0_M2M_AUDIENCE/,
    );

    expect(
      validateEnv({
        BACKEND_ENABLE_VLM: 'true',
        BACKEND_VLM_DISABLED: 'false',
        DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
        VLM_API_URL: 'https://vlm.example.test',
        AUTH0_M2M_DOMAIN: 'auth.example.test',
        AUTH0_M2M_CLIENT_ID: 'client-id',
        AUTH0_M2M_CLIENT_SECRET: 'client-secret',
        AUTH0_M2M_AUDIENCE: 'https://vlm.example.test',
      }),
    ).toMatchObject({
      BACKEND_ENABLE_VLM: true,
      BACKEND_VLM_DISABLED: false,
      VLM_API_URL: 'https://vlm.example.test',
    });
  });

  it('rejects invalid deadline worker settings', () => {
    expect(() =>
      validateEnv({
        BACKEND_DEADLINE_WORKER_POLL_INTERVAL_MS: '0',
      }),
    ).toThrow(/BACKEND_DEADLINE_WORKER_POLL_INTERVAL_MS/);
    expect(() =>
      validateEnv({
        BACKEND_DEADLINE_WORKER_BATCH_SIZE: '0',
      }),
    ).toThrow(/BACKEND_DEADLINE_WORKER_BATCH_SIZE/);
    expect(() =>
      validateEnv({
        BACKEND_DEADLINE_WORKER_ID: '',
      }),
    ).toThrow(/BACKEND_DEADLINE_WORKER_ID/);
  });

  it('keeps deadline scheduler owner disabled by default and separate from manual worker gate', () => {
    const env = validateEnv({});

    expect(env.BACKEND_ENABLE_DEADLINE_WORKER).toBe(false);
    expect(env.BACKEND_DEADLINE_WORKER_SCHEDULER_OWNER).toBe('none');
    expect(env.BACKEND_DEADLINE_WORKER_POLL_INTERVAL_MS).toBe(60000);
    expect(env.BACKEND_DEADLINE_WORKER_BATCH_SIZE).toBe(100);
    expect(env.BACKEND_DEADLINE_WORKER_ID).toBe('backend-local');
  });

  it('accepts exactly one deadline scheduler owner mode', () => {
    expect(
      validateEnv({
        BACKEND_DEADLINE_WORKER_SCHEDULER_OWNER: 'in_process',
      }).BACKEND_DEADLINE_WORKER_SCHEDULER_OWNER,
    ).toBe('in_process');

    expect(
      validateEnv({
        BACKEND_DEADLINE_WORKER_SCHEDULER_OWNER: 'external',
      }).BACKEND_DEADLINE_WORKER_SCHEDULER_OWNER,
    ).toBe('external');

    expect(() =>
      validateEnv({
        BACKEND_DEADLINE_WORKER_SCHEDULER_OWNER: 'both',
      }),
    ).toThrow(/BACKEND_DEADLINE_WORKER_SCHEDULER_OWNER/);
  });

  it('keeps worker actions and notifications disabled when manual worker processing is enabled', () => {
    expect(
      validateEnv({
        BACKEND_ENABLE_DEADLINES: 'true',
        BACKEND_DEADLINES_READ_ONLY: 'false',
        BACKEND_ENABLE_DEADLINE_WORKER: 'true',
      }),
    ).toMatchObject({
      BACKEND_ENABLE_DEADLINES: true,
      BACKEND_DEADLINES_READ_ONLY: false,
      BACKEND_ENABLE_DEADLINE_WORKER: true,
      BACKEND_DEADLINE_ACTIONS_ENABLED: false,
      BACKEND_DEADLINE_NOTIFICATIONS_ENABLED: false,
      BACKEND_DEADLINE_WORKER_POLL_INTERVAL_MS: 60000,
      BACKEND_DEADLINE_WORKER_BATCH_SIZE: 100,
      BACKEND_DEADLINE_WORKER_ID: 'backend-local',
    });
  });

  it('defaults notification engine flags to safe-off', () => {
    expect(validateEnv({})).toMatchObject({
      BACKEND_ENABLE_NOTIFICATION_ENGINE: false,
      BACKEND_NOTIFICATION_RULES_READ_ONLY: true,
      BACKEND_OUTBOX_RELAY_OWNER: 'none',
      BACKEND_OUTBOX_RELAY_POLL_INTERVAL_MS: 60000,
      BACKEND_OUTBOX_RELAY_BATCH_SIZE: 100,
      BACKEND_OUTBOX_RELAY_WORKER_ID: 'backend-local',
      BACKEND_OUTBOX_RELAY_MAX_ATTEMPTS: 10,
    });
  });

  it('requires DATABASE_URL when notification engine is enabled', () => {
    expect(() =>
      validateEnv({
        BACKEND_ENABLE_NOTIFICATION_ENGINE: 'true',
      }),
    ).toThrow(/DATABASE_URL is required when BACKEND_ENABLE_NOTIFICATION_ENGINE is true/);

    expect(
      validateEnv({
        BACKEND_ENABLE_NOTIFICATION_ENGINE: 'true',
        DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
      }),
    ).toMatchObject({
      BACKEND_ENABLE_NOTIFICATION_ENGINE: true,
    });
  });

  it('requires DATABASE_URL when labels are enabled', () => {
    expect(() =>
      validateEnv({
        BACKEND_ENABLE_LABELS: 'true',
      }),
    ).toThrow(/DATABASE_URL is required when BACKEND_ENABLE_LABELS is true/);

    expect(
      validateEnv({
        BACKEND_ENABLE_LABELS: 'true',
        DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
      }),
    ).toMatchObject({
      BACKEND_ENABLE_LABELS: true,
    });
  });

  it('requires DATABASE_URL when Basis-cut sets are enabled', () => {
    expect(() => validateEnv({ BACKEND_ENABLE_BAZIS_CUT: 'true' })).toThrow(
      /DATABASE_URL is required when BACKEND_ENABLE_BAZIS_CUT is true/,
    );
    expect(
      validateEnv({
        BACKEND_ENABLE_BAZIS_CUT: 'true',
        DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
      }),
    ).toMatchObject({ BACKEND_ENABLE_BAZIS_CUT: true });
  });

  it('requires DATABASE_URL when CNC Telegram ingest is enabled', () => {
    expect(() => validateEnv({ BACKEND_ENABLE_CNC_TELEGRAM: 'true' })).toThrow(
      /DATABASE_URL is required when BACKEND_ENABLE_CNC_TELEGRAM is true/,
    );
    expect(
      validateEnv({
        BACKEND_ENABLE_CNC_TELEGRAM: 'true',
        DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
      }),
    ).toMatchObject({ BACKEND_ENABLE_CNC_TELEGRAM: true });
  });

  it('requires complete Bitrix24 configuration when CRM sync is enabled', () => {
    expect(() =>
      validateEnv({
        BACKEND_ENABLE_BITRIX24_SYNC: 'true',
        BITRIX24_WEBHOOK_URL: 'https://mebelkz.bitrix24.kz/rest/1/secret/',
        BITRIX24_PAY_SYSTEM_ID: '7',
        // DATABASE_URL omitted on purpose
      }),
    ).toThrow(/DATABASE_URL is required when BACKEND_ENABLE_BITRIX24_SYNC is true/);

    expect(
      validateEnv({
        BACKEND_ENABLE_BITRIX24_SYNC: 'true',
        BITRIX24_WEBHOOK_URL: 'https://mebelkz.bitrix24.kz/rest/1/secret/',
        BITRIX24_PAY_SYSTEM_ID: '7',
        DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
      }),
    ).toMatchObject({
      BACKEND_ENABLE_BITRIX24_SYNC: true,
      BITRIX24_PAY_SYSTEM_ID: 7,
    });
  });

  it('keeps the Bitrix24 HTTP timeout below the writer lease', () => {
    expect(() =>
      validateEnv({
        BACKEND_BITRIX24_SYNC_LEASE_MS: '60000',
        BITRIX24_REQUEST_TIMEOUT_MS: '60000',
      }),
    ).toThrow(/BITRIX24_REQUEST_TIMEOUT_MS/);
    expect(
      validateEnv({
        BACKEND_BITRIX24_SYNC_LEASE_MS: '60000',
        BITRIX24_REQUEST_TIMEOUT_MS: '30000',
      }),
    ).toMatchObject({
      BACKEND_BITRIX24_SYNC_LEASE_MS: 60000,
      BITRIX24_REQUEST_TIMEOUT_MS: 30000,
    });
  });

  it('defaults Bitrix24 transport to the standard cloud limit', () => {
    expect(validateEnv({})).toMatchObject({
      BITRIX24_MAX_REQUESTS_PER_SECOND: 2,
      BITRIX24_LIMIT_RETRY_MAX_ATTEMPTS: 11,
      BITRIX24_QUERY_LIMIT_BASE_DELAY_MS: 1000,
      BITRIX24_OPERATION_LIMIT_FALLBACK_MS: 60000,
    });
    expect(() => validateEnv({ BITRIX24_MAX_REQUESTS_PER_SECOND: '6' })).toThrow(
      /BITRIX24_MAX_REQUESTS_PER_SECOND/,
    );
    expect(() => validateEnv({ BITRIX24_LIMIT_RETRY_MAX_ATTEMPTS: '21' })).toThrow(
      /BITRIX24_LIMIT_RETRY_MAX_ATTEMPTS/,
    );
  });

  it('keeps Bitrix24 reverse sync disabled and validates complete local-app config', () => {
    expect(validateEnv({})).toMatchObject({
      BACKEND_ENABLE_BITRIX24_REVERSE_SYNC: false,
      BACKEND_BITRIX24_REVERSE_SYNC_RELAY_OWNER: 'none',
      BITRIX24_APP_PORTAL_DOMAIN: 'mebelkz.bitrix24.kz',
    });

    const complete = {
      BACKEND_ENABLE_BITRIX24_REVERSE_SYNC: 'true',
      BACKEND_ENABLE_ORDERS: 'true',
      BACKEND_ORDERS_READ_ONLY: 'false',
      BACKEND_ENABLE_PAYMENTS: 'true',
      DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
      BACKEND_BITRIX24_REVERSE_SYNC_ACTOR_USER_ID: '42',
      BACKEND_ORDER_INITIAL_STATUS_CODE: 'legacy_20',
      BACKEND_ORDER_INITIAL_PRODUCTION_STATUS_CODE: 'new',
      BITRIX24_APP_CLIENT_ID: 'local.erp',
      BITRIX24_APP_CLIENT_SECRET: 'client-secret',
      BITRIX24_APP_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 4).toString('base64'),
      BITRIX24_APP_PUBLIC_BASE_URL: 'https://backend.example.test',
      BITRIX24_APP_PORTAL_DOMAIN: 'mebelkz.bitrix24.kz',
    };
    expect(validateEnv(complete)).toMatchObject({
      BACKEND_ENABLE_BITRIX24_REVERSE_SYNC: true,
      BACKEND_BITRIX24_REVERSE_SYNC_ACTOR_USER_ID: 42,
      BITRIX24_APP_CLIENT_ID: 'local.erp',
      BITRIX24_PORTAL_TIMEZONE: 'Asia/Almaty',
    });
    expect(() =>
      validateEnv({
        ...complete,
        BITRIX24_APP_TOKEN_ENCRYPTION_KEY: Buffer.alloc(31, 4).toString('base64'),
      }),
    ).toThrow(/BITRIX24_APP_TOKEN_ENCRYPTION_KEY/);
    expect(() =>
      validateEnv({
        ...complete,
        BITRIX24_APP_PORTAL_DOMAIN: 'other.bitrix24.kz',
      }),
    ).toThrow(/BITRIX24_APP_PORTAL_DOMAIN/);

    for (const invalid of [
      { ...complete, BACKEND_ENABLE_ORDERS: 'false' },
      { ...complete, BACKEND_ORDERS_READ_ONLY: 'true' },
      { ...complete, BACKEND_ENABLE_PAYMENTS: 'false' },
    ]) {
      expect(() => validateEnv(invalid)).toThrow(
        /backend order read\/write and payments ownership/,
      );
    }
  });

  it('pins WORKOS_API_BASE to workos.com over https (localhost http only for mocks)', () => {
    expect(validateEnv({})).toMatchObject({
      WORKOS_API_BASE: 'https://api.workos.com',
    });
    expect(validateEnv({ WORKOS_API_BASE: 'https://api.workos.com' }).WORKOS_API_BASE).toBe(
      'https://api.workos.com',
    );
    expect(validateEnv({ WORKOS_API_BASE: 'http://localhost:8787' }).WORKOS_API_BASE).toBe(
      'http://localhost:8787',
    );

    // A loose value would be an open redirect AND would receive the client
    // secret + one-time code from the server-side exchange.
    expect(() => validateEnv({ WORKOS_API_BASE: 'https://evil.example.com' })).toThrow(
      /workos\.com/,
    );
    expect(() => validateEnv({ WORKOS_API_BASE: 'http://api.workos.com' })).toThrow(/workos\.com/);
    expect(() => validateEnv({ WORKOS_API_BASE: 'https://api.workos.com.evil.example' })).toThrow(
      /workos\.com/,
    );

    // Loopback mocks are for local development only.
    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        FRONTEND_ORIGIN: 'https://app.example',
        WORKOS_API_BASE: 'http://localhost:8787',
      }),
    ).toThrow(/staging\/production/);
    expect(() =>
      validateEnv({
        NODE_ENV: 'staging',
        WORKOS_API_BASE: 'http://127.0.0.1:8787',
      }),
    ).toThrow(/staging\/production/);
  });

  it('accepts empty-string WORKOS creds when WorkOS auth is disabled (compose injects ""→undefined)', () => {
    // docker-compose.vps.yml always sets `WORKOS_API_KEY: ${WORKOS_API_KEY:-}`,
    // so an unset var reaches the backend as "" (not undefined). With WorkOS
    // disabled this must NOT crash env validation — regression for the
    // deploy-blocking crash-loop after the 055 WorkOS merge.
    const parsed = validateEnv({
      BACKEND_ENABLE_WORKOS_AUTH: 'false',
      WORKOS_API_KEY: '',
      WORKOS_CLIENT_ID: '',
      WORKOS_REDIRECT_URI: '',
    });
    expect(parsed.WORKOS_API_KEY).toBeUndefined();
    expect(parsed.WORKOS_CLIENT_ID).toBeUndefined();
    expect(parsed.WORKOS_REDIRECT_URI).toBeUndefined();

    // But empty creds while WorkOS is ENABLED must still be rejected.
    expect(() =>
      validateEnv({
        BACKEND_ENABLE_AUTH: 'true',
        BACKEND_ENABLE_WORKOS_AUTH: 'true',
        WORKOS_API_KEY: '',
        WORKOS_CLIENT_ID: '',
        WORKOS_REDIRECT_URI: '',
      }),
    ).toThrow(/WORKOS_API_KEY is required when BACKEND_ENABLE_WORKOS_AUTH is true/);
  });

  it('keeps the task board handoff off by default; compose empty strings mean «not set»', () => {
    expect(validateEnv({})).toMatchObject({
      BACKEND_ENABLE_TASK_BOARD_HANDOFF: false,
      BACKEND_TASK_BOARD_URL: 'https://tasks.mebelkz.app',
      BACKEND_TASK_BOARD_HANDOFF_TTL_SECONDS: 30,
    });
    const parsed = validateEnv({
      BACKEND_ENABLE_TASK_BOARD_HANDOFF: 'false',
      BACKEND_TASK_BOARD_URL: '',
      BACKEND_TASK_BOARD_HANDOFF_SECRET: '',
      BACKEND_TASK_BOARD_HANDOFF_TTL_SECONDS: '',
    });
    expect(parsed.BACKEND_TASK_BOARD_HANDOFF_SECRET).toBeUndefined();
    expect(parsed.BACKEND_TASK_BOARD_URL).toBe('https://tasks.mebelkz.app');
    expect(parsed.BACKEND_TASK_BOARD_HANDOFF_TTL_SECONDS).toBe(30);
  });

  it('validates the task board handoff settings when it is on', () => {
    const auth = {
      BACKEND_ENABLE_AUTH: 'true',
      DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
      JWT_ACCESS_SECRET: 'x'.repeat(32),
      REFRESH_TOKEN_PEPPER: 'y'.repeat(32),
    };
    expect(validateEnv({ ...auth, BACKEND_ENABLE_TASK_BOARD_HANDOFF: 'true', BACKEND_TASK_BOARD_HANDOFF_SECRET: 'z'.repeat(40) }))
      .toMatchObject({ BACKEND_ENABLE_TASK_BOARD_HANDOFF: true });
    expect(() => validateEnv({ BACKEND_ENABLE_TASK_BOARD_HANDOFF: 'true', BACKEND_TASK_BOARD_HANDOFF_SECRET: 'z'.repeat(40) }))
      .toThrow(/BACKEND_ENABLE_AUTH is required when BACKEND_ENABLE_TASK_BOARD_HANDOFF/);
    expect(() => validateEnv({ ...auth, BACKEND_ENABLE_TASK_BOARD_HANDOFF: 'true', BACKEND_TASK_BOARD_HANDOFF_SECRET: '' }))
      .toThrow(/BACKEND_TASK_BOARD_HANDOFF_SECRET is required/);
    expect(() => validateEnv({ ...auth, BACKEND_ENABLE_TASK_BOARD_HANDOFF: 'true', BACKEND_TASK_BOARD_HANDOFF_SECRET: 'short' }))
      .toThrow();
    expect(() => validateEnv({ ...auth, BACKEND_ENABLE_TASK_BOARD_HANDOFF: 'true', BACKEND_TASK_BOARD_HANDOFF_SECRET: 'x'.repeat(32) }))
      .toThrow(/must differ from JWT_ACCESS_SECRET/);
    expect(() => validateEnv({ BACKEND_TASK_BOARD_URL: 'https://user:pw@tasks.example' })).toThrow(/without credentials/);
    expect(() => validateEnv({ BACKEND_TASK_BOARD_URL: 'http://tasks.example' })).toThrow(/https URL/);
    expect(validateEnv({ BACKEND_TASK_BOARD_URL: 'http://localhost:4000' }).BACKEND_TASK_BOARD_URL).toBe('http://localhost:4000');
    expect(() => validateEnv({ ...auth, BACKEND_ENABLE_TASK_BOARD_HANDOFF: 'true', BACKEND_TASK_BOARD_HANDOFF_SECRET: 'y'.repeat(32) }))
      .toThrow(/REFRESH_TOKEN_PEPPER/);
    expect(() => validateEnv({ BACKEND_TASK_BOARD_HANDOFF_SECRET: `${'a'.repeat(20)} ${'b'.repeat(20)}` })).toThrow(/whitespace/);
    expect(() => validateEnv({ ...auth, NODE_ENV: 'production', BACKEND_ENABLE_TASK_BOARD_HANDOFF: 'true',
      BACKEND_TASK_BOARD_HANDOFF_SECRET: 'z'.repeat(40), BACKEND_TASK_BOARD_URL: 'http://localhost:4000' })).toThrow('must be https in staging/production');
    expect(() => validateEnv({ BACKEND_TASK_BOARD_HANDOFF_TTL_SECONDS: '5' })).toThrow();
    expect(() => validateEnv({ BACKEND_TASK_BOARD_HANDOFF_TTL_SECONDS: '121' })).toThrow();
  });

  it('keeps the messenger off by default and requires its settings when it is on', () => {
    expect(validateEnv({ BACKEND_MESSENGER_PUBLIC_URL: '', BACKEND_MESSENGER_USER_SECRET: '', BACKEND_MESSENGER_TEAM: '' })).toMatchObject({
      BACKEND_ENABLE_MESSENGER: false,
      BACKEND_MESSENGER_INTERNAL_URL: 'http://messenger:8065',
      BACKEND_MESSENGER_TEAM: 'erp',
    });
    const on = {
      BACKEND_ENABLE_AUTH: 'true',
      DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
      JWT_ACCESS_SECRET: 'x'.repeat(32),
      REFRESH_TOKEN_PEPPER: 'y'.repeat(32),
      BACKEND_ENABLE_MESSENGER: 'true',
      BACKEND_MESSENGER_PUBLIC_URL: 'https://chat.example.test',
      BACKEND_MESSENGER_ADMIN_TOKEN: 'token',
      BACKEND_MESSENGER_USER_SECRET: 'z'.repeat(40),
    };
    expect(validateEnv(on)).toMatchObject({ BACKEND_ENABLE_MESSENGER: true });
    for (const name of ['BACKEND_MESSENGER_PUBLIC_URL', 'BACKEND_MESSENGER_ADMIN_TOKEN', 'BACKEND_MESSENGER_USER_SECRET']) {
      expect(() => validateEnv({ ...on, [name]: '' })).toThrow(new RegExp(`${name} is required`));
    }
    expect(() => validateEnv({ ...on, BACKEND_ENABLE_AUTH: 'false' })).toThrow(/BACKEND_ENABLE_AUTH is required/);
    expect(() => validateEnv({ ...on, BACKEND_MESSENGER_USER_SECRET: 'x'.repeat(32) })).toThrow(/must differ/);
    expect(() => validateEnv({ ...on, BACKEND_MESSENGER_PUBLIC_URL: 'https://chat.example.test/path' })).toThrow(/must be an origin/);
    expect(() => validateEnv({ ...on, NODE_ENV: 'production', BACKEND_MESSENGER_PUBLIC_URL: 'http://chat.example.test' })).toThrow(/must be https/);
    expect(validateEnv({ ...on, BACKEND_MESSENGER_STORAGE_LIMIT_GB: '' }).BACKEND_MESSENGER_STORAGE_LIMIT_GB).toBeUndefined();
    expect(() => validateEnv({ ...on, BACKEND_MESSENGER_STORAGE_LIMIT_GB: '3' })).toThrow(/BACKEND_MESSENGER_S3_BUCKET is required/);
    expect(validateEnv({
      ...on, BACKEND_MESSENGER_STORAGE_LIMIT_GB: '3', BACKEND_MESSENGER_S3_URL: 'https://s3.example.test', BACKEND_MESSENGER_S3_REGION: 'auto',
      BACKEND_MESSENGER_S3_BUCKET: 'chat', BACKEND_MESSENGER_S3_ACCESS_KEY: 'a', BACKEND_MESSENGER_S3_SECRET_KEY: 's',
    })).toMatchObject({ BACKEND_MESSENGER_STORAGE_LIMIT_GB: 3 });
  });

  it('keeps Telegram notifications fail-closed and requires complete bot configuration', () => {
    expect(validateEnv({})).toMatchObject({
      BACKEND_ENABLE_TELEGRAM_NOTIFICATIONS: false,
      TELEGRAM_NOTIFICATION_API_BASE: 'https://api.telegram.org',
      TELEGRAM_NOTIFICATION_REQUEST_TIMEOUT_MS: 10000,
      TELEGRAM_NOTIFICATION_LINK_TTL_SECONDS: 600,
      BACKEND_TELEGRAM_NOTIFICATION_RELAY_OWNER: 'none',
      BACKEND_TELEGRAM_NOTIFICATION_RELAY_BATCH_SIZE: 50,
      BACKEND_TELEGRAM_NOTIFICATION_RELAY_MAX_ATTEMPTS: 10,
    });

    expect(() =>
      validateEnv({
        BACKEND_ENABLE_TELEGRAM_NOTIFICATIONS: 'true',
        BACKEND_ENABLE_NOTIFICATION_ENGINE: 'true',
        DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
      }),
    ).toThrow(/TELEGRAM_NOTIFICATION_BOT_TOKEN is required/);

    expect(
      validateEnv({
        BACKEND_ENABLE_TELEGRAM_NOTIFICATIONS: 'true',
        BACKEND_ENABLE_NOTIFICATION_ENGINE: 'true',
        DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
        TELEGRAM_NOTIFICATION_BOT_TOKEN: '123456:abcdefghijklmnopqrstuvwxyz',
        TELEGRAM_NOTIFICATION_BOT_USERNAME: 'erp_notice_bot',
        TELEGRAM_NOTIFICATION_WEBHOOK_SECRET: 'x'.repeat(32),
        BACKEND_TELEGRAM_NOTIFICATION_RELAY_OWNER: 'in_process',
      }),
    ).toMatchObject({
      BACKEND_ENABLE_TELEGRAM_NOTIFICATIONS: true,
      BACKEND_TELEGRAM_NOTIFICATION_RELAY_OWNER: 'in_process',
      TELEGRAM_NOTIFICATION_BOT_USERNAME: 'erp_notice_bot',
    });
  });

  it('rollback barrier of incoming signals: the module goes off together with its relay owner', () => {
    expect(() => validateEnv({ BACKEND_ENABLE_INBOUND_SIGNALS: 'false', BACKEND_INBOUND_SIGNALS_RELAY_OWNER: 'in_process' })).toThrow(/BACKEND_ENABLE_INBOUND_SIGNALS/);
    expect(validateEnv({ BACKEND_ENABLE_INBOUND_SIGNALS: 'false', BACKEND_INBOUND_SIGNALS_RELAY_OWNER: 'none' }))
      .toMatchObject({ BACKEND_ENABLE_INBOUND_SIGNALS: false, BACKEND_INBOUND_SIGNALS_RELAY_OWNER: 'none' });
  });

  it('pins Telegram Bot API host and validates scheduler ownership', () => {
    expect(() =>
      validateEnv({
        TELEGRAM_NOTIFICATION_API_BASE: 'https://evil.example.com',
      }),
    ).toThrow(/api\.telegram\.org/);
    expect(
      validateEnv({ TELEGRAM_NOTIFICATION_API_BASE: 'http://localhost:8788' })
        .TELEGRAM_NOTIFICATION_API_BASE,
    ).toBe('http://localhost:8788');
    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        FRONTEND_ORIGIN: 'https://app.example',
        BACKEND_RATE_LIMIT_STORE: 'redis',
        REDIS_URL: 'redis://localhost:6379',
        TELEGRAM_NOTIFICATION_API_BASE: 'http://localhost:8788',
      }),
    ).toThrow(/staging\/production/);
    expect(() => validateEnv({ BACKEND_TELEGRAM_NOTIFICATION_RELAY_OWNER: 'in_process' })).toThrow(
      /BACKEND_ENABLE_TELEGRAM_NOTIFICATIONS=true/,
    );
  });

  it('keeps WhatsApp fail-closed and validates complete worker ownership', () => {
    expect(validateEnv({})).toMatchObject({
      BACKEND_ENABLE_WHATSAPP: false,
      BACKEND_WHATSAPP_RELAY_OWNER: 'none',
      BACKEND_WHATSAPP_CLEANUP_OWNER: 'none',
    });
    expect(() => validateEnv({ BACKEND_ENABLE_WHATSAPP: 'true' })).toThrow(
      /DATABASE_URL is required when BACKEND_ENABLE_WHATSAPP is true/,
    );
    expect(() => validateEnv({ BACKEND_WHATSAPP_RELAY_OWNER: 'in_process' })).toThrow(
      /BACKEND_ENABLE_WHATSAPP=true/,
    );

    expect(
      validateEnv({
        BACKEND_ENABLE_WHATSAPP: 'true',
        DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
        WAHA_BASE_URL: 'http://waha:3000',
        WAHA_API_KEY: 'a'.repeat(32),
        WAHA_SESSION_NAME: 'default',
        WAHA_WEBHOOK_HMAC_SECRET: 'b'.repeat(32),
        BACKEND_WHATSAPP_RELAY_OWNER: 'in_process',
        BACKEND_WHATSAPP_CLEANUP_OWNER: 'in_process',
      }),
    ).toMatchObject({
      BACKEND_ENABLE_WHATSAPP: true,
      WAHA_BASE_URL: 'http://waha:3000',
      BACKEND_WHATSAPP_RELAY_OWNER: 'in_process',
    });
  });

  it('requires a WhatsApp cleanup owner in staging and production', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'staging',
        FRONTEND_ORIGIN: 'https://app.example',
        BACKEND_RATE_LIMIT_STORE: 'redis',
        REDIS_URL: 'redis://localhost:6379',
        BACKEND_ENABLE_WHATSAPP: 'true',
        DATABASE_URL: 'postgres://erp_user:erp_password@localhost:5432/erp',
        WAHA_BASE_URL: 'http://waha:3000',
        WAHA_API_KEY: 'a'.repeat(32),
        WAHA_SESSION_NAME: 'default',
        WAHA_WEBHOOK_HMAC_SECRET: 'b'.repeat(32),
      }),
    ).toThrow(/BACKEND_WHATSAPP_CLEANUP_OWNER must not be none/);
  });

  it('requires a service actor for the 1C warehouse autosync and keeps it off by default', () => {
    expect(validateEnv({})).toMatchObject({ BACKEND_INVENTORY_ONEC_AUTOSYNC: false });
    expect(validateEnv({})).toMatchObject({ BACKEND_INVENTORY_ONEC_RECEIPTS: false });
    expect(validateEnv({ BACKEND_INVENTORY_ONEC_RECEIPTS: 'true' })).toMatchObject({ BACKEND_INVENTORY_ONEC_RECEIPTS: true });
    expect(() => validateEnv({ BACKEND_INVENTORY_ONEC_AUTOSYNC: 'true' })).toThrow(/BACKEND_INVENTORY_ONEC_AUTOSYNC_ACTOR_USER_ID/);
    expect(validateEnv({ BACKEND_INVENTORY_ONEC_AUTOSYNC: 'true', BACKEND_INVENTORY_ONEC_AUTOSYNC_ACTOR_USER_ID: '42' }))
      .toMatchObject({ BACKEND_INVENTORY_ONEC_AUTOSYNC: true, BACKEND_INVENTORY_ONEC_AUTOSYNC_ACTOR_USER_ID: 42 });
  });
});

describe('BACKEND_ONEC_DOCUMENTS_KINDS (1C customer documents rollout, plan 2026-10-02 §9)', () => {
  it('accepts every loader kind incl. customer orders, receipts and refunds; rejects unknown names; matches the normalizer', async () => {
    const { ALL_DOC_KINDS } = await import('../modules/onec-sync/domain/onec-document-normalizer');
    const { ONEC_DOCUMENT_KINDS_ENV } = await import('./env.validation');
    expect([...ONEC_DOCUMENT_KINDS_ENV].sort()).toEqual([...ALL_DOC_KINDS].sort());
    for (const kinds of [
      'purchase_receipt,cash_outflow,bank_outflow,sales_shipment,supplier_return,inventory_writeoff,inventory_transfer,customer_order,cash_receipt,bank_receipt',
      'purchase_receipt,cash_outflow,bank_outflow,sales_shipment,supplier_return,inventory_writeoff,inventory_transfer,customer_order,cash_receipt,bank_receipt,cash_refund,bank_refund',
    ]) {
      expect(validateEnv({ BACKEND_ONEC_DOCUMENTS_KINDS: kinds }).BACKEND_ONEC_DOCUMENTS_KINDS).toBe(kinds);
    }
    expect(() => validateEnv({ BACKEND_ONEC_DOCUMENTS_KINDS: 'customer_order,customer_orders' })).toThrow(/unknown 1C document kind/);
  });
});
