import { z } from 'zod';
import { DEFAULT_API_PREFIX, isVersionedApiPrefix, normalizeApiPrefix } from './api-prefix';

/** Виды документов 1С, допустимые в BACKEND_ONEC_DOCUMENTS_KINDS (совпадает с ALL_DOC_KINDS нормализатора onec-sync). */
export const ONEC_DOCUMENT_KINDS_ENV = [
  'purchase_receipt', 'cash_outflow', 'bank_outflow', 'sales_shipment', 'supplier_return', 'inventory_writeoff', 'inventory_transfer',
  'customer_order', 'cash_receipt', 'bank_receipt', 'cash_refund', 'bank_refund',
] as const;

const booleanFromEnv = z
  .union([z.boolean(), z.string()])
  .optional()
  .default(false)
  .transform((value) => {
    if (typeof value === 'boolean') {
      return value;
    }

    return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
  });

const optionalBooleanFromEnv = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform((value) => {
    if (value === undefined) {
      return undefined;
    }

    if (typeof value === 'boolean') {
      return value;
    }

    return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
  });

const sameSiteFromEnv = z
  .preprocess(
    (value) => (typeof value === 'string' ? value.toLowerCase() : value),
    z.enum(['lax', 'strict', 'none']),
  )
  .default('lax');

const emptyTrimmedStringFromEnv = z
  .string()
  .trim()
  .length(0)
  .transform(() => undefined);

const optionalTrimmedStringFromEnv = z
  .union([z.string().trim().min(1), emptyTrimmedStringFromEnv])
  .optional();

const optionalUrlFromEnv = z.union([z.string().trim().url(), emptyTrimmedStringFromEnv]).optional();

const LOCAL_DEV_CORS_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'] as const;

function isPostgresUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'postgres:' || url.protocol === 'postgresql:';
  } catch {
    return false;
  }
}

export function isBitrix24WebhookUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      url.hostname === 'mebelkz.bitrix24.kz' &&
      /^\/rest\/\d+\/[^/]+\/?$/.test(url.pathname) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

function isBase64Key32(value: string): boolean {
  try {
    const decoded = Buffer.from(value, 'base64');
    return (
      decoded.length === 32 &&
      decoded.toString('base64').replace(/=+$/, '') === value.replace(/=+$/, '')
    );
  } catch {
    return false;
  }
}

function isBitrix24PortalDomain(value: string): boolean {
  return value === 'mebelkz.bitrix24.kz';
}

export function isWahaBaseUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) return false;
    if (url.protocol === 'https:') return true;
    if (url.protocol !== 'http:') return false;
    const host = url.hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === 'waha' ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    );
  } catch {
    return false;
  }
}

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
    APP_NAME: z.string().trim().min(1).default('erp-backend'),
    BACKEND_BUILD_SHA: z
      .union([
        z
          .string()
          .trim()
          .regex(/^[0-9a-fA-F]{40}$/),
        emptyTrimmedStringFromEnv,
      ])
      .optional()
      .transform((value) => value?.toLowerCase()),
    API_PREFIX: z
      .string()
      .trim()
      .default(DEFAULT_API_PREFIX)
      .transform(normalizeApiPrefix)
      .refine(isVersionedApiPrefix, 'API_PREFIX must use /api/vN format'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    FRONTEND_ORIGIN: z.string().url().optional(),
    CORS_ALLOWED_ORIGINS: z.string().trim().optional(),
    CORS_ALLOW_CREDENTIALS: booleanFromEnv.default(true),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
    TRUST_PROXY: booleanFromEnv,
    REQUEST_ID_HEADER: z
      .string()
      .trim()
      .min(1)
      .default('x-request-id')
      .transform((value) => value.toLowerCase()),
    SWAGGER_ENABLED: booleanFromEnv.default(true),
    SWAGGER_PATH: z.string().trim().min(1).default('/docs'),
    DATABASE_URL: z
      .string()
      .trim()
      .min(1)
      .refine(isPostgresUrl, 'DATABASE_URL must be a postgres connection string')
      .optional(),
    DATABASE_SSL: booleanFromEnv.default(false),
    DATABASE_POOL_MIN: z.coerce.number().int().min(0).default(1),
    DATABASE_POOL_MAX: z.coerce.number().int().positive().max(100).default(10),
    DATABASE_QUERY_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
    BACKEND_PERFORMANCE_QUERY_TELEMETRY: booleanFromEnv.default(false),
    BACKEND_ENABLE_PERFORMANCE_RUM: booleanFromEnv.default(false),
    REDIS_URL: optionalUrlFromEnv,
    RATE_LIMIT_REDIS_URL: optionalUrlFromEnv,
    BACKEND_RATE_LIMIT_STORE: z.enum(['memory', 'redis']).default('memory'),
    READINESS_REQUIRE_DATABASE: booleanFromEnv.default(false),
    READINESS_REQUIRE_REDIS: booleanFromEnv.default(false),
    JWT_ACCESS_SECRET: z.string().trim().min(32).optional(),
    REFRESH_TOKEN_PEPPER: z.string().trim().min(32).optional(),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
    AUTH_SESSION_TTL_SECONDS: z.coerce.number().int().positive().default(172800),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(7),
    REFRESH_COOKIE_SECURE: optionalBooleanFromEnv,
    REFRESH_COOKIE_SAME_SITE: sameSiteFromEnv,
    BACKEND_ENABLE_AUTH: booleanFromEnv.default(false),
    BACKEND_ENABLE_WORKOS_AUTH: booleanFromEnv.default(false),
    // Compose always injects these (`${WORKOS_API_KEY:-}`), so an unset var
    // arrives as an empty string, not undefined. Coerce ""→undefined via the
    // shared optional helpers; superRefine still requires them when
    // BACKEND_ENABLE_WORKOS_AUTH=true.
    WORKOS_API_KEY: optionalTrimmedStringFromEnv,
    WORKOS_CLIENT_ID: optionalTrimmedStringFromEnv,
    WORKOS_REDIRECT_URI: optionalUrlFromEnv,
    // Browser redirects (authorize/logout) AND the server-side code exchange
    // (client secret in the body) go to this host — a loose value is an open
    // redirect plus a secret exfiltration channel. Pin to WorkOS over https;
    // plain-http localhost is allowed only for local mocks.
    WORKOS_API_BASE: z
      .string()
      .trim()
      .url()
      .refine((value) => {
        const url = new URL(value);
        if (url.protocol === 'https:') {
          return url.hostname === 'api.workos.com' || url.hostname.endsWith('.workos.com');
        }
        return (
          url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
        );
      }, 'WORKOS_API_BASE must be an https://*.workos.com URL (or http://localhost for local mocks)')
      .default('https://api.workos.com'),
    BACKEND_ENABLE_ORDERS: booleanFromEnv.default(false),
    BACKEND_ENABLE_COREL: booleanFromEnv.default(false),
    COREL_PILOT_USER_IDS: z.string().optional(),
    BACKEND_ENABLE_ORDER_LIVE_SNAPSHOT: booleanFromEnv.default(false),
    BACKEND_ENABLE_ORDER_REALTIME_WRITES: booleanFromEnv.default(false),
    BACKEND_ENABLE_ORDER_REALTIME_STREAM: booleanFromEnv.default(false),
    // Bell/balloon push: SSE «your notifications changed» (plan part B); off → the browser polls as before.
    BACKEND_NOTIFICATION_STREAM_ENABLED: booleanFromEnv.default(false),
    BACKEND_NOTIFICATION_STREAM_MAX_CONNECTIONS: z.coerce.number().int().min(1).max(10000).default(300),
    BACKEND_NOTIFICATION_STREAM_MAX_CONNECTIONS_PER_USER: z.coerce.number().int().min(1).max(20).default(5),
    BACKEND_NOTIFICATION_STREAM_HEARTBEAT_MS: z.coerce.number().int().min(5000).max(60000).default(25000),
    // Free PostgreSQL connections that must remain after the LISTEN connection (outside the pool) is opened.
    BACKEND_NOTIFICATION_STREAM_RESERVED_DB_CONNECTIONS: z.coerce.number().int().min(0).max(100).default(3),
    BACKEND_ORDER_REALTIME_HEARTBEAT_MS: z.coerce.number().int().min(5000).default(20000),
    BACKEND_ORDER_REALTIME_CATCHUP_MS: z.coerce.number().int().min(250).default(1000),
    BACKEND_ORDER_REALTIME_RETENTION_HOURS: z.coerce.number().int().min(1).max(168).default(24),
    BACKEND_ORDER_REALTIME_MAX_CONNECTIONS: z.coerce.number().int().min(1).max(10000).default(500),
    BACKEND_ORDER_REALTIME_MAX_CONNECTIONS_PER_USER: z.coerce
      .number()
      .int()
      .min(1)
      .max(20)
      .default(3),
    BACKEND_ORDER_REALTIME_MAX_QUEUE_EVENTS: z.coerce
      .number()
      .int()
      .min(10)
      .max(10000)
      .default(250),
    BACKEND_ORDER_REALTIME_MAX_DETAIL_IDS: z.coerce.number().int().min(1).max(10000).default(500),
    BACKEND_ENABLE_PAYMENTS: booleanFromEnv.default(false),
    BACKEND_ENABLE_CLIENT_PHONES: booleanFromEnv.default(false),
    BACKEND_ENABLE_PRODUCTION_ACTIONS: booleanFromEnv.default(false),
    BACKEND_ENABLE_ORDER_EXPORT: booleanFromEnv.default(false),
    BACKEND_ENABLE_USERS: booleanFromEnv.default(false),
    BACKEND_ENABLE_VLM: booleanFromEnv.default(false),
    BACKEND_ENABLE_DEADLINES: booleanFromEnv.default(false),
    BACKEND_ENABLE_GROUPS: booleanFromEnv.default(false),
    BACKEND_ENABLE_GROUP_P8_NOTIFICATIONS: booleanFromEnv.default(false),
    BACKEND_ENABLE_GROUPS_BATCH_LINK_WRITE: booleanFromEnv.default(false),
    BACKEND_ENABLE_ORG_MANAGEMENT: booleanFromEnv.default(false),
    BACKEND_ORG_MANAGEMENT_READ_ONLY: booleanFromEnv.default(true),
    BACKEND_ORDERS_READ_ONLY: booleanFromEnv.default(true),
    BACKEND_GROUPS_READ_ONLY: booleanFromEnv.default(true),
    BACKEND_EXPORT_DISABLED: booleanFromEnv.default(true),
    BACKEND_VLM_DISABLED: booleanFromEnv.default(true),
    BACKEND_DEADLINES_READ_ONLY: booleanFromEnv.default(true),
    BACKEND_ENABLE_DEADLINE_WORKER: booleanFromEnv.default(false),
    BACKEND_DEADLINE_WORKER_SCHEDULER_OWNER: z
      .enum(['none', 'in_process', 'external'])
      .default('none'),
    BACKEND_ENABLE_DEADLINE_ORDER_SYNC: booleanFromEnv.default(false),
    BACKEND_DEADLINE_WORKER_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(60000),
    BACKEND_DEADLINE_WORKER_BATCH_SIZE: z.coerce.number().int().positive().max(1000).default(100),
    BACKEND_DEADLINE_WORKER_ID: z.string().trim().min(1).default('backend-local'),
    BACKEND_DEADLINE_ACTIONS_ENABLED: booleanFromEnv.default(false),
    BACKEND_DEADLINE_NOTIFICATIONS_ENABLED: booleanFromEnv.default(false),
    BACKEND_ENABLE_CUT_JOBS: booleanFromEnv.default(false),
    BACKEND_ENABLE_CNC_TELEGRAM: booleanFromEnv.default(false),
    BACKEND_MDF_SHADOW_INTAKE: booleanFromEnv.default(false),
    BACKEND_MDF_SHADOW_COMPARE: booleanFromEnv.default(false),
    BACKEND_MDF_PINNED_DISPATCH: booleanFromEnv.default(false),
    BACKEND_MDF_JOB_WORKER: booleanFromEnv.default(false),
    BACKEND_MDF_PUBLISHED_READS: booleanFromEnv.default(false),
    // §5.8 demand-drift reconciler system actor (user id); unset ⇒ reconciler off. Runs only with the job worker.
    BACKEND_MDF_RECONCILER_ACTOR_ID: z.union([z.string().trim().regex(/^[1-9]\d{0,15}$/), emptyTrimmedStringFromEnv]).optional(),
    // §5.2b BASIS refill producer (composition new rows); enable only after the compatible worker is live.
    BACKEND_MDF_BAZIS_REFILL: booleanFromEnv.default(false),
    // §5.4e confirmed order corrections (reduction/detachment); readers/validators ship first, producer off.
    BACKEND_MDF_ORDER_CORRECTIONS: booleanFromEnv.default(false),
    // «Разобрать дубль» МДФ-доски: дубли на карточках ванн (чтение) и команда keep_both/rework_mark (запись, выкл. ⇒ 503).
    BACKEND_MDF_BATH_DUPLICATES_READ: booleanFromEnv.default(false),
    BACKEND_MDF_BATH_DUPLICATES_WRITE: booleanFromEnv.default(false),
    /** МДФ-учёт, этап 3: реконструктор сравнения (миграции 315, 316). Пишет учёт только при режиме `shadow`. */
    BACKEND_MDF_LEDGER_SHADOW: booleanFromEnv.default(false),
    /** Системный пользователь реконструктора (`resolved_by` карантина); без него задание не стартует. */
    BACKEND_MDF_LEDGER_SHADOW_ACTOR_USER_ID: z
      .union([emptyTrimmedStringFromEnv, z.coerce.number().int().positive()])
      .optional(),
    BACKEND_MDF_LEDGER_SHADOW_INTERVAL_MS: z.coerce.number().int().min(60000).default(900000),
    // Phase A safety gate: legacy background Telegram ingest is fail-closed.
    // The break-glass path remains unavailable until Phase B persists an
    // approved bounded scan artifact.
    CNC_TELEGRAM_BACKGROUND_INGEST_ENABLED: booleanFromEnv.default(false),
    CNC_TELEGRAM_MANUAL_IMPORT_ENABLED: booleanFromEnv.default(false),
    CNC_TELEGRAM_MEDIA_DIR: z.string().trim().min(1).default('/data/cnc-telegram-media'),
    WHATSAPP_DAILY_DIGEST_DIR: z.string().trim().min(1).default('/data/whatsapp-daily-digest'),
    CNC_TELEGRAM_WORKER_USERNAME: optionalTrimmedStringFromEnv,
    CNC_TELEGRAM_ALLOWED_CHAT_IDS: optionalTrimmedStringFromEnv,
    // Independent production workflow for persistent Basis-cut XLS export sets.
    // Default OFF; intentionally not an alias of BACKEND_ENABLE_CUT_JOBS.
    BACKEND_ENABLE_BAZIS_CUT: booleanFromEnv.default(false),
    BACKEND_CUT_JOBS_READ_ONLY: booleanFromEnv.default(true),
    BACKEND_CUT_AUTO_TRIGGER: booleanFromEnv.default(false),
    BACKEND_CUT_NATIVE_PORTRAIT: booleanFromEnv.default(false),
    BACKEND_ENABLE_LABELS: booleanFromEnv.default(false),
    LABEL_TELEGRAM_CUT_MAP_FALLBACK_ENABLED: booleanFromEnv.default(false),
    BACKEND_ENABLE_SHEET_MATERIALS: booleanFromEnv.default(false),
    // SP3: gate the migration-029-dependent sheet columns in backend ORDER reads
    // (sheet_material_type_id / sheet_eligible / is_sheet_shadow + COALESCE joins).
    // Default OFF so backend code is safe to deploy BEFORE migration 029 is applied;
    // operator enables it in the SAME window as the migration. Distinct from
    // BACKEND_ENABLE_SHEET_MATERIALS (SP1 reference module, already live without 029).
    BACKEND_SHEET_ORDERS_READS: booleanFromEnv.default(false),
    // §7.5 doweling quick-create command. Default OFF (fail-closed); no cross-dependency.
    BACKEND_ENABLE_DOWELING_COMMANDS: booleanFromEnv.default(false),
    // Bazis XML import module. Default OFF (fail-closed); no cross-dependency.
    BACKEND_ENABLE_BAZIS: booleanFromEnv.default(false),
    // Отметки «Закуплено» у материалов заказа (команды и чтение таблицы order_resource_procurement).
    BACKEND_RESOURCE_PROCUREMENT_ENABLED: booleanFromEnv.default(false),
    BACKEND_ONEC_DOCUMENTS_LOAD: booleanFromEnv.default(false),
    // Виды документов 1С загрузчика (план расхода §3.3; заказы/поступления/возвраты — план 2026-10-02 §3.1); виды закупок
    // действуют только при включённых закупках. Список = ALL_DOC_KINDS нормализатора (тест сверяет).
    BACKEND_ONEC_DOCUMENTS_KINDS: z.string().trim().default('purchase_receipt,cash_outflow,bank_outflow').refine(
      (value) => value.split(',').map((name) => name.trim()).filter(Boolean).every((name) => (ONEC_DOCUMENT_KINDS_ENV as readonly string[]).includes(name)),
      'BACKEND_ONEC_DOCUMENTS_KINDS: unknown 1C document kind',
    ),
    BACKEND_PROCUREMENT_WORKSPACE_ENABLED: booleanFromEnv.default(false),
    BACKEND_SUPPLIER_REQUESTS_ENABLED: booleanFromEnv.default(false),
    // Уведомления закупа (экран снабжения, ф.4б): только in_app, правила засеяны выключенными; проверяется при обработке.
    BACKEND_PROCUREMENT_NOTIFICATIONS_ENABLED: booleanFromEnv.default(false),
    // Шаблоны текста заявки поставщику (миграция 229); выключение — откат функции без заявок.
    BACKEND_SUPPLIER_TEXT_TEMPLATES_ENABLED: booleanFromEnv.default(false),
    // «Переделка»: команды кругов производства (миграции 274–276). Default off.
    BACKEND_ORDER_REWORK_ENABLED: booleanFromEnv.default(false),
    // «Переделка» §5.9: false stops the deferred realtime drain and sweeper (DB migrations/maintenance).
    BACKEND_ORDER_REALTIME_DEFERRED_DRAIN: booleanFromEnv.default(true),
    BACKEND_FILM_CATALOG_IMPORT_ENABLED: booleanFromEnv.default(false),
    BACKEND_INVENTORY_ENABLED: booleanFromEnv.default(false),
    BACKEND_INVENTORY_ONEC_AUTOSYNC: booleanFromEnv.default(false),
    BACKEND_INVENTORY_ONEC_AUTOSYNC_ACTOR_USER_ID: z
      .union([emptyTrimmedStringFromEnv, z.coerce.number().int().positive()])
      .optional(),
    // Расход склада из документов 1С (проекция; исполнитель — BACKEND_INVENTORY_ONEC_AUTOSYNC_ACTOR_USER_ID).
    BACKEND_INVENTORY_ONEC_CONSUMPTION: booleanFromEnv.default(false),
    // Приход склада из поступлений 1С — дополнение к проекции расхода (без BACKEND_INVENTORY_ONEC_CONSUMPTION не действует).
    BACKEND_INVENTORY_ONEC_RECEIPTS: booleanFromEnv.default(false),
    // Контакты поставщиков из 1С (K4a): сверка с контактами привязанного контрагента 1С после выгрузки и раз в час.
    BACKEND_PARTY_CONTACTS_ONEC_SYNC: booleanFromEnv.default(false),
    // Контакты клиентов из 1С (K4b, migration 271): телефоны, email и адреса связанного контрагента 1С в контактах клиента.
    // Выключить и удалить копии (runbook) перед откатом backend ниже K4b.
    BACKEND_CLIENT_ONEC_CONTACTS_SYNC: booleanFromEnv.default(false),
    // Отправка заказа клиенту на его телефон из 1С (K4b-2, migration 272). Выключен: меню не предлагает телефоны 1С, команда
    // с ним — окончательный отказ, ждущие такие отправки отменяются до WhatsApp — шаг перед откатом backend ниже K4b-2.
    BACKEND_ORDER_SEND_CLIENT_ONEC_PHONE: booleanFromEnv.default(false),
    // Виды контактов клиента WhatsApp, Viber, Instagram и «Другое» (migration 269). Выключен: новые и изменённые контакты
    // этих видов не принимаются (уже сохранённые остаются и сохраняются без изменений) — шаг перед откатом backend.
    BACKEND_CLIENT_CONTACT_EXTRA_KINDS: booleanFromEnv.default(false),
    // Журнал дублей интеграций (D0): поиск дублей справочников ERP / Bitrix24 / 1С. Очистка данных 1С в журнале
    // работает и при выключенном поиске. Ключ дел — HMAC с секретом BACKEND_INTEGRATION_DUPLICATES_KEY (≥ 32 символа).
    BACKEND_INTEGRATION_DUPLICATES: booleanFromEnv.default(false),
    BACKEND_INTEGRATION_DUPLICATES_KEY: z.union([z.string().min(32).max(256), emptyTrimmedStringFromEnv]).optional(),
    // Объединение клиентов из журнала дублей (D1): предпросмотр и «Соединить». Отмена и история работают и при выключенном
    // флаге. Включать на stage только после правок обратной синхронизации Bitrix24 (перенаправление объединённых).
    BACKEND_CLIENT_MERGE: booleanFromEnv.default(false),
    // События объединения в очередь CRM (crm.sync.client.merged|merge_undone) — только когда потребитель crm-sync
    // зарегистрирован (иначе неизвестный тип уйдёт в failed).
    BACKEND_CLIENT_MERGE_CRM_EVENTS: booleanFromEnv.default(false),
    BACKEND_ENABLE_PDF_IMPORT_LAYOUT_PATTERNS: booleanFromEnv.default(false),
    BACKEND_STATUS_AUTOMATION: booleanFromEnv.default(false),
    BACKEND_ENABLE_NOTIFICATION_ENGINE: booleanFromEnv.default(false),
    BACKEND_NOTIFICATION_RULES_READ_ONLY: booleanFromEnv.default(true),
    BACKEND_NOTIFICATION_ENGINE_OWNS_DEADLINE: booleanFromEnv.default(false),
    BACKEND_OUTBOX_RELAY_OWNER: z.enum(['none', 'in_process', 'external']).default('none'),
    BACKEND_OUTBOX_RELAY_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(60000),
    BACKEND_OUTBOX_RELAY_BATCH_SIZE: z.coerce.number().int().positive().max(1000).default(100),
    BACKEND_OUTBOX_RELAY_WORKER_ID: z.string().trim().min(1).default('backend-local'),
    BACKEND_OUTBOX_RELAY_MAX_ATTEMPTS: z.coerce.number().int().positive().max(100).default(10),
    BACKEND_ENABLE_TELEGRAM_NOTIFICATIONS: booleanFromEnv.default(false),
    TELEGRAM_NOTIFICATION_BOT_TOKEN: optionalTrimmedStringFromEnv,
    TELEGRAM_NOTIFICATION_BOT_USERNAME: z
      .union([
        z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9_]{2,29}bot$/i),
        emptyTrimmedStringFromEnv,
      ])
      .optional(),
    TELEGRAM_NOTIFICATION_WEBHOOK_SECRET: z
      .union([
        z
          .string()
          .trim()
          .min(32)
          .max(256)
          .regex(/^[A-Za-z0-9_-]+$/),
        emptyTrimmedStringFromEnv,
      ])
      .optional(),
    TELEGRAM_NOTIFICATION_WEBHOOK_PUBLIC_URL: optionalUrlFromEnv,
    TELEGRAM_NOTIFICATION_API_BASE: z
      .string()
      .trim()
      .url()
      .refine((value) => {
        const url = new URL(value);
        if (url.protocol === 'https:') {
          return (
            url.hostname === 'api.telegram.org' &&
            url.port === '' &&
            url.pathname === '/' &&
            !url.username &&
            !url.password &&
            !url.search &&
            !url.hash
          );
        }
        return (
          url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
        );
      }, 'TELEGRAM_NOTIFICATION_API_BASE must be https://api.telegram.org (or http://localhost for local mocks)')
      .default('https://api.telegram.org'),
    TELEGRAM_NOTIFICATION_REQUEST_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(30000)
      .default(10000),
    TELEGRAM_NOTIFICATION_LINK_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(600),
    BACKEND_TELEGRAM_NOTIFICATION_RELAY_OWNER: z
      .enum(['none', 'in_process', 'external'])
      .default('none'),
    BACKEND_TELEGRAM_NOTIFICATION_RELAY_POLL_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .default(10000),
    BACKEND_TELEGRAM_NOTIFICATION_RELAY_BATCH_SIZE: z.coerce
      .number()
      .int()
      .positive()
      .max(1000)
      .default(50),
    BACKEND_TELEGRAM_NOTIFICATION_RELAY_WORKER_ID: z
      .string()
      .trim()
      .min(1)
      .default('telegram-notifications-local'),
    BACKEND_TELEGRAM_NOTIFICATION_RELAY_MAX_ATTEMPTS: z.coerce
      .number()
      .int()
      .positive()
      .max(100)
      .default(10),
    BACKEND_TELEGRAM_NOTIFICATION_RELAY_STALE_LOCK_MS: z.coerce
      .number()
      .int()
      .min(60000)
      .default(600000),
    BACKEND_ENABLE_WHATSAPP: booleanFromEnv.default(false),
    WAHA_BASE_URL: z
      .union([
        z
          .string()
          .trim()
          .url()
          .refine(isWahaBaseUrl, 'WAHA_BASE_URL must be HTTPS or private/loopback HTTP'),
        emptyTrimmedStringFromEnv,
      ])
      .optional(),
    WAHA_API_KEY: z.union([z.string().min(32).max(256), emptyTrimmedStringFromEnv]).optional(),
    WAHA_SESSION_NAME: z
      .union([
        z
          .string()
          .trim()
          .min(1)
          .max(100)
          .regex(/^[A-Za-z0-9_-]+$/),
        emptyTrimmedStringFromEnv,
      ])
      .optional(),
    WAHA_WEBHOOK_HMAC_SECRET: z
      .union([z.string().min(32).max(256), emptyTrimmedStringFromEnv])
      .optional(),
    WAHA_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(10000),
    BACKEND_ENABLE_INBOUND_SIGNALS: booleanFromEnv.default(false),
    BACKEND_INBOUND_SIGNALS_RELAY_OWNER: z.enum(['none', 'in_process']).default('none'),
    BACKEND_WHATSAPP_RELAY_OWNER: z.enum(['none', 'in_process', 'external']).default('none'),
    BACKEND_WHATSAPP_RELAY_POLL_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(300000)
      .default(10000),
    BACKEND_WHATSAPP_RELAY_BATCH_SIZE: z.coerce.number().int().positive().max(100).default(20),
    BACKEND_WHATSAPP_RELAY_WORKER_ID: z.string().trim().min(1).max(100).default('whatsapp-local'),
    BACKEND_WHATSAPP_RELAY_MAX_ATTEMPTS: z.coerce.number().int().positive().max(20).default(5),
    BACKEND_WHATSAPP_RELAY_STALE_LOCK_MS: z.coerce
      .number()
      .int()
      .min(60000)
      .max(3600000)
      .default(600000),
    BACKEND_WHATSAPP_CLEANUP_OWNER: z.enum(['none', 'in_process', 'external']).default('none'),
    /**
     * «Заказы Базис-распила»: orders from the Bazis cutting folders sent by the agent on the managers' computers.
     * Off — the screen API is 404 and the agent API answers a retryable 503 (the agents keep their queue).
     */
    BACKEND_ENABLE_BAZIS_SAW_ORDERS: booleanFromEnv.default(false),
    /** Dedicated listener of the Bazis agent API; nothing else is served there. */
    BAZIS_AGENT_PORT: z.coerce.number().int().min(1).max(65535).default(3002),
    /** Shared secret Traefik adds on the Tailscale-only router; proves the request came through it. */
    BAZIS_AGENT_INGRESS_SECRET: optionalTrimmedStringFromEnv,
    BAZIS_AGENT_INGRESS_SECRET_PREVIOUS: optionalTrimmedStringFromEnv,
    /** Matching of Bazis orders to 1C customer orders: the queue worker and the hourly pass. */
    BACKEND_BAZIS_SAW_ONEC_MATCH_OWNER: z.enum(['none', 'in_process']).default('none'),
    /** The 1C loader consumer that queues a re-match when a customer order changes. */
    BACKEND_BAZIS_SAW_ONEC_CONSUMER: booleanFromEnv.default(false),
    /** Non-login user the automatic matcher acts as (required with the in_process owner). */
    BACKEND_BAZIS_SAW_MATCH_ACTOR_USER_ID: z
      .union([emptyTrimmedStringFromEnv, z.coerce.number().int().positive()])
      .optional(),
    /**
     * «Печать бирок»: the journal of label print jobs sent by the agent on the saw centre computer. The agent API
     * lives on the listener of the Bazis agent API, so it works only together with BACKEND_ENABLE_BAZIS_SAW_ORDERS.
     * Off — the screen API answers 503 and the agent API a retryable 503 (the agent keeps its queue).
     */
    BACKEND_ENABLE_LABEL_PRINT_TRACKING: booleanFromEnv.default(false),
    /**
     * DB reader (read-only access to the hot-standby replica; plan spec_erp/plans/db-reader). The shared internal
     * executor ERP modules (CorelDRAW) read through; off — every run answers 503 Disabled. Independent of the
     * agents' HTTP entry below; the pauses and the disk watchdog close both.
     */
    BACKEND_ENABLE_DB_READER_INTERNAL: booleanFromEnv.default(false),
    /** DB reader: the HTTP entry of analytic agents (own listener behind a Tailscale-only router). */
    BACKEND_ENABLE_DB_READER_HTTP: booleanFromEnv.default(false),
    /** DB reader: reserve one of the three replica connections for interactive ERP reads (CorelDRAW). */
    DB_READER_INTERACTIVE_LANE: booleanFromEnv.default(false),
    /**
     * DB reader: connection string of the replica as the connector role erp_db_reader (ops/db-reader). Required when
     * either DB reader flag is on; checked at startup (role, not superuser, no write privilege, in recovery).
     */
    DB_READER_DATABASE_URL: z
      .union([
        z.string().trim().min(1).refine(isPostgresUrl, 'DB_READER_DATABASE_URL must be a postgres connection string'),
        emptyTrimmedStringFromEnv,
      ])
      .optional(),
    /** DB reader agents' API: its own listener behind the Tailscale-only Traefik router (like the Bazis agent). */
    DB_READER_PORT: z.coerce.number().int().min(1).max(65535).default(3004),
    /** The stamp the Tailscale-only router adds (X-Db-Reader-Ingress-Auth); ≥ 32 characters; a previous one rotates. */
    DB_READER_INGRESS_SECRET: optionalTrimmedStringFromEnv,
    DB_READER_INGRESS_SECRET_PREVIOUS: optionalTrimmedStringFromEnv,
    /**
     * Key generation of the agents' keys (not in the database, so not in a dump): a key works only while its row
     * carries this epoch. Changing it revokes every key at once (restore of an old dump, a suspected leak).
     */
    DB_READER_KEY_EPOCH: optionalTrimmedStringFromEnv,
    /**
     * «Доска задач»: passwordless handoff ERP → task board by a one-time code (POST /auth/handoff-codes and
     * /auth/handoff-codes/exchange). Off — both answer 404. On requires BACKEND_ENABLE_AUTH and the secret below.
     */
    BACKEND_ENABLE_TASK_BOARD_HANDOFF: booleanFromEnv.default(false),
    /** The task board origin the handoff code is sent to (absolute https; http only for localhost). */
    BACKEND_TASK_BOARD_URL: z
      .union([z.string().trim().url(), emptyTrimmedStringFromEnv])
      .optional()
      .transform((value) => value ?? 'https://tasks.mebelkz.app')
      .refine((value) => {
        try {
          const url = new URL(value);
          if (url.username || url.password) return false;
          return url.protocol === 'https:'
            || (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1'));
        } catch {
          return false;
        }
      }, 'BACKEND_TASK_BOARD_URL must be an https URL without credentials (http only for localhost)'),
    /** The secret of the ERP ↔ task board server pair (Authorization: Bearer of the exchange), ≥ 32 characters. */
    // one Bearer token on the board's side: no whitespace inside (bearerFrom() reads `Bearer \S+`)
    BACKEND_TASK_BOARD_HANDOFF_SECRET: z.union([
      z.string().trim().min(32).max(512).regex(/^\S+$/, 'BACKEND_TASK_BOARD_HANDOFF_SECRET must not contain whitespace'),
      emptyTrimmedStringFromEnv,
    ]).optional(),
    /** Lifetime of a handoff code, seconds (10–120). */
    BACKEND_TASK_BOARD_HANDOFF_TTL_SECONDS: z
      .union([emptyTrimmedStringFromEnv, z.coerce.number().int().min(10).max(120)])
      .optional()
      .transform((value) => value ?? 30),
    /**
     * «Чат»: Mattermost in a frame of the ERP, signed in with the ERP account (docs/messenger.md). Off — its API
     * answers 404. On requires BACKEND_ENABLE_AUTH and the address, the token and the secret below.
     */
    BACKEND_ENABLE_MESSENGER: booleanFromEnv.default(false),
    /** The messenger origin the browser opens; its path /erp-enter must lead to this backend. */
    BACKEND_MESSENGER_PUBLIC_URL: z.union([
      z.string().trim().refine((value) => {
        if (!URL.canParse(value)) return false;
        const url = new URL(value);
        return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value.replace(/\/$/, '');
      }, 'BACKEND_MESSENGER_PUBLIC_URL must be an origin: scheme and host only'),
      emptyTrimmedStringFromEnv,
    ]).optional(),
    /** The messenger as this backend reaches it (the Compose network). */
    BACKEND_MESSENGER_INTERNAL_URL: z
      .union([z.string().trim().url(), emptyTrimmedStringFromEnv])
      .optional()
      .transform((value) => value ?? 'http://messenger:8065'),
    /** The access token of the messenger's service administrator (ops/messenger/bootstrap.sh prints it). */
    BACKEND_MESSENGER_ADMIN_TOKEN: optionalTrimmedStringFromEnv,
    /** The accounts of the ERP users in the messenger are derived from it: changing it makes new accounts. */
    BACKEND_MESSENGER_USER_SECRET: z.union([z.string().trim().min(32).max(512), emptyTrimmedStringFromEnv]).optional(),
    BACKEND_MESSENGER_TEAM: z
      .union([z.string().trim().regex(/^[a-z][a-z0-9-]{1,63}$/), emptyTrimmedStringFromEnv])
      .optional()
      .transform((value) => value ?? 'erp'),
    /**
     * The common limit of the chat attachments, in gigabytes (10^9 bytes); empty — no limit. The size is read from the
     * S3 storage of the messenger, so the BACKEND_MESSENGER_S3_* below are then required.
     */
    BACKEND_MESSENGER_STORAGE_LIMIT_GB: z.union([emptyTrimmedStringFromEnv, z.coerce.number().positive().max(100_000)]).optional(),
    BACKEND_MESSENGER_S3_URL: z.union([z.string().trim().url(), emptyTrimmedStringFromEnv]).optional(),
    BACKEND_MESSENGER_S3_REGION: optionalTrimmedStringFromEnv,
    BACKEND_MESSENGER_S3_BUCKET: optionalTrimmedStringFromEnv,
    BACKEND_MESSENGER_S3_ACCESS_KEY: optionalTrimmedStringFromEnv,
    BACKEND_MESSENGER_S3_SECRET_KEY: optionalTrimmedStringFromEnv,
    /**
     * «ЛДСП-работы»: the board of saw orders by production stage. It shows the orders of «Заказы Базис-распила»,
     * so it works only together with BACKEND_ENABLE_BAZIS_SAW_ORDERS. Off — its API answers 503.
     */
    BACKEND_ENABLE_LDSP_BOARD: booleanFromEnv.default(false),
    /** 1C agent integration (E1): mTLS agent API on a dedicated listener + admin API. */
    BACKEND_ENABLE_ONEC_AGENT: booleanFromEnv.default(false),
    ONEC_AGENT_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    /** Shared secret Traefik adds to agent requests; proves the request came through the mTLS router. */
    ONEC_INGRESS_SECRET: optionalTrimmedStringFromEnv,
    ONEC_INGRESS_SECRET_PREVIOUS: optionalTrimmedStringFromEnv,
    /** Header Traefik passTLSClientCert writes the client certificate into. */
    ONEC_CLIENT_CERT_HEADER: z.string().trim().min(1).max(100).default('x-forwarded-tls-client-cert'),
    ONEC_AGENT_SESSION_TTL_MS: z.coerce.number().int().min(60000).max(86400000).default(600000),
    /** Heartbeat interval the agent is expected to keep; "silent" after 3 intervals. */
    ONEC_AGENT_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(10000).max(3600000).default(60000),
    BACKEND_ONEC_MONITOR_OWNER: z.enum(['none', 'in_process']).default('none'),
    BACKEND_ONEC_MONITOR_INTERVAL_MS: z.coerce.number().int().min(5000).max(3600000).default(60000),
    /** Hour (UTC, 0–23) of the nightly start_full_sync per active agent; -1 = off. Runs in the monitor owner process. */
    BACKEND_ONEC_NIGHTLY_FULL_SYNC_HOUR_UTC: z.coerce.number().int().min(-1).max(23).default(-1),
    /**
     * 1C stock snapshots at a date (plan 2026-10-08-onec-stock-snapshots): new snapshots may be requested. Off — the
     * queue only finishes what was started and switches the service set of the agent configuration off. Needs agent
     * ≥ 1.3.11 and the monitor owner process. Default off.
     */
    BACKEND_ONEC_STOCK_SNAPSHOTS: booleanFromEnv.default(false),
    /**
     * Delivery of 1C alerts into the bell with a mandatory balloon (plan 2026-10-19-onec-alert-notifications): the
     * dispatcher in the 1C monitor tick. Switching on is the cutoff — earlier alerts get one digest per group, not one
     * notification each. Off — no new stages. Needs the monitor owner process. Default off.
     */
    BACKEND_ONEC_ALERT_NOTIFICATIONS: booleanFromEnv.default(false),
    /**
     * 1C incoming payments (plan 2026-10-04-onec-incoming-payments): the «Поступления 1С» tab and its read API, and
     * refunds reducing «Оплачено» of a 1C order through the refunded receipt. Read-only; default off.
     */
    BACKEND_ONEC_PAYMENT_MATCHING_VIEW: booleanFromEnv.default(false),
    /**
     * Commands of the «Поступления 1С» tab (slice B): manual match, unmatch, «разобрано», link of a 1C order. Needs
     * the view flag. Off: the tab is read-only, and deleting a matched payment removes its match with the delete.
     */
    BACKEND_ONEC_PAYMENT_MATCHING_COMMANDS: booleanFromEnv.default(false),
    /**
     * Auto-match of 1C receipts with ERP payments (same order and amount, dates ≤ 3 days apart, unique on both sides):
     * after loader passes, hourly and by the tab button. Needs the commands flag and the actor below; default off.
     */
    BACKEND_ONEC_PAYMENT_AUTO_MATCH: booleanFromEnv.default(false),
    /** Author of automatic matches: the `onec_sync_service` service account (cannot sign in). Empty — auto-match off. */
    BACKEND_ONEC_PAYMENT_MATCH_ACTOR_USER_ID: z
      .union([emptyTrimmedStringFromEnv, z.coerce.number().int().positive()])
      .optional(),
    /**
     * Automatic links of clients to 1C counterparties (only certain pairs: two signals of name / phone / order, unique
     * both ways, nothing a person decided overruled): off | dry_run (report only) | on. Default off.
     */
    BACKEND_CLIENT_COUNTERPARTY_AUTOLINK: z.enum(['off', 'dry_run', 'on']).default('off'),
    /** Author of the automatic links: a service account with clients.update and clients.onec_data.view. */
    BACKEND_CLIENT_COUNTERPARTY_AUTOLINK_ACTOR_USER_ID: z
      .union([emptyTrimmedStringFromEnv, z.coerce.number().int().positive()])
      .optional(),
    /**
     * Clients of ERP created from 1C counterparties of the saw orders that match nobody: off | dry_run (report only) | on.
     * Default off. The author is the account of the automatic links; its role also needs clients.create (migration 323).
     */
    BACKEND_CLIENT_COUNTERPARTY_AUTOCREATE: z.enum(['off', 'dry_run', 'on']).default('off'),
    /** Automatic creations in all: the background stops there until the owner has looked at them and raises it. */
    BACKEND_CLIENT_COUNTERPARTY_AUTOCREATE_MAX_TOTAL: z.coerce.number().int().min(0).max(100_000).default(5),
    /**
     * Number series of the 1C customer orders that are ERP orders (`<series>-<order_name>`), e.g. «Ф25».
     * Letters and digits only; empty = the rule is off (only manual links resolve an ERP order).
     */
    BACKEND_ONEC_ORDER_NUMBER_SERIES: z.string().trim().max(20).regex(/^[\p{L}\p{N}]*$/u).default(''),
    /** 1C agent E3: owner of the ETL batch parser (one process parses). */
    BACKEND_ONEC_ETL_WORKER_OWNER: z.enum(['none', 'in_process']).default('none'),
    /** Durable spool for received ETL batches (a volume; not in DB backups). */
    ONEC_ETL_SPOOL_DIR: z.string().trim().min(1).max(500).default('/data/onec-etl-spool'),
    /** Uploads are refused with 503 (retryable) when free space would drop below this. */
    ONEC_ETL_SPOOL_MIN_FREE_BYTES: z.coerce.number().int().min(0).default(2 * 1024 * 1024 * 1024),
    FREECUT_BASE_URL: optionalUrlFromEnv,
    FREECUT_OPTIMIZE_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),
    /** Auto engine=heuristic for cut groups with >= this many item instances; 0 disables auto mode. */
    BACKEND_CUT_HEURISTIC_AUTO_THRESHOLD: z.coerce.number().int().min(0).default(100),
    CAD_SERVICE_BASE_URL: optionalUrlFromEnv,
    CAD_SERVICE_API_TOKEN: optionalTrimmedStringFromEnv,
    CAD_ERP_API_TOKEN: optionalTrimmedStringFromEnv,
    BACKEND_ENABLE_CAD: booleanFromEnv.default(false),
    BACKEND_CAD_EDITOR_V2: booleanFromEnv.default(false),
    OCR_SERVICE_BASE_URL: optionalUrlFromEnv,
    GAS_WEBAPP_URL: optionalUrlFromEnv,
    GAS_API_KEY: optionalTrimmedStringFromEnv,
    GAS_EXPORT_TIMEOUT_MS: z.coerce.number().int().positive().default(55000),
    VLM_API_URL: optionalUrlFromEnv,
    VLM_HEALTH_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
    VLM_UPLOAD_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),
    VLM_ANALYZE_TIMEOUT_MS: z.coerce.number().int().positive().default(90000),
    VLM_ANALYZE_DAILY_LIMIT: z.coerce.number().int().positive().default(100),
    AUTH0_M2M_DOMAIN: optionalTrimmedStringFromEnv,
    AUTH0_M2M_CLIENT_ID: optionalTrimmedStringFromEnv,
    AUTH0_M2M_CLIENT_SECRET: optionalTrimmedStringFromEnv,
    AUTH0_M2M_AUDIENCE: optionalTrimmedStringFromEnv,
    VLM_MAX_UPLOAD_MB: z.coerce.number().positive().default(20),
    VLM_ALLOWED_MIME_TYPES: z.string().trim().min(1).default('image/jpeg,image/png,image/webp'),
    BACKEND_ENABLE_BITRIX24_SYNC: booleanFromEnv.default(false),
    BACKEND_BITRIX24_SYNC_RELAY_OWNER: z.enum(['none', 'in_process', 'external']).default('none'),
    BACKEND_BITRIX24_SYNC_DRY_RUN: booleanFromEnv.default(false),
    BACKEND_BITRIX24_SYNC_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(60000),
    BACKEND_BITRIX24_SYNC_BATCH_SIZE: z.coerce.number().int().positive().max(1000).default(100),
    BACKEND_BITRIX24_SYNC_MAX_ATTEMPTS: z.coerce.number().int().positive().max(100).default(10),
    BACKEND_BITRIX24_SYNC_WORKER_ID: z.string().trim().min(1).default('bitrix24-sync-local'),
    BACKEND_BITRIX24_SYNC_LEASE_MS: z.coerce.number().int().min(60000).default(300000),
    BITRIX24_WEBHOOK_URL: optionalUrlFromEnv,
    BITRIX24_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
    BITRIX24_MAX_REQUESTS_PER_SECOND: z.coerce.number().int().min(1).max(5).default(2),
    BITRIX24_LIMIT_RETRY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(11),
    BITRIX24_QUERY_LIMIT_BASE_DELAY_MS: z.coerce.number().int().min(100).max(60000).default(1000),
    BITRIX24_OPERATION_LIMIT_FALLBACK_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(600000)
      .default(60000),
    BITRIX24_CURRENCY_ID: z
      .string()
      .trim()
      .length(3)
      .transform((value) => value.toUpperCase())
      .default('KZT'),
    BITRIX24_PAY_SYSTEM_ID: z
      .union([emptyTrimmedStringFromEnv, z.coerce.number().int().positive()])
      .optional(),
    BITRIX24_ASSIGNED_BY_ID: z
      .union([emptyTrimmedStringFromEnv, z.coerce.number().int().positive()])
      .optional(),
    BACKEND_ENABLE_BITRIX24_REVERSE_SYNC: booleanFromEnv.default(false),
    BACKEND_BITRIX24_AUTO_CONVERT_PAID_REQUESTS: booleanFromEnv.default(false),
    // ERP → Bitrix24: изменение/удаление оплаты, которую Bitrix держит «Оплачено» (снять отметку → изменить →
    // вернуть). Только начало НОВЫХ операций; начатые доводятся всегда. Список заказов — канарейка (пусто = все).
    BACKEND_BITRIX24_PAID_PAYMENT_RESET: booleanFromEnv.default(false),
    BACKEND_BITRIX24_PAID_PAYMENT_RESET_ORDER_IDS: z.string().trim().default('').refine(
      (value) => {
        const ids = value.split(',').map((id) => id.trim()).filter(Boolean);
        // Same limit as the retry command (orderIds ≤ 50): the button sends this list.
        return new Set(ids).size === ids.length && ids.length <= 50 && ids.every((id) => /^[1-9][0-9]{0,17}$/.test(id));
      },
      'BACKEND_BITRIX24_PAID_PAYMENT_RESET_ORDER_IDS: up to 50 distinct positive order ids, comma-separated',
    ),
    // ERP → Bitrix24: комментарий в сделке и уведомление ответственному об изменениях оплат из ERP
    // (миграция 260). Строки пишутся всегда; доставка — только при флаге. Список заказов — канарейка (пусто = все).
        // ERP → Bitrix24: ответственный сделки/клиента = менеджер ERP (migr 270). Флаг запускает воркер; режим канала
    // (off/on/restore) — в БД, меняется командами. Когорта — ERP-пользователи, чьи записи канал берёт под управление:
    // '*' = все, пусто = никто (только release уже управляемых).
    BACKEND_BITRIX24_ASSIGNMENT: booleanFromEnv.default(false),
    BACKEND_BITRIX24_ASSIGNMENT_ERP_USER_IDS: z.string().trim().default('').refine(
      (value) => {
        if (value === '*' || value === '') return true;
        const ids = value.split(',').map((id) => id.trim()).filter(Boolean);
        return new Set(ids).size === ids.length && ids.length <= 200 && ids.every((id) => /^[1-9][0-9]{0,17}$/.test(id));
      },
      "BACKEND_BITRIX24_ASSIGNMENT_ERP_USER_IDS: '*' or up to 200 distinct positive ERP user ids, comma-separated",
    ),
    BACKEND_BITRIX24_PAYMENT_NOTIFICATIONS: booleanFromEnv.default(false),
    BACKEND_BITRIX24_PAYMENT_NOTIFICATIONS_ORDER_IDS: z.string().trim().default('').refine(
      (value) => {
        const ids = value.split(',').map((id) => id.trim()).filter(Boolean);
        return new Set(ids).size === ids.length && ids.length <= 50 && ids.every((id) => /^[1-9][0-9]{0,17}$/.test(id));
      },
      'BACKEND_BITRIX24_PAYMENT_NOTIFICATIONS_ORDER_IDS: up to 50 distinct positive order ids, comma-separated',
    ),
    BACKEND_BITRIX24_REVERSE_SYNC_RELAY_OWNER: z
      .enum(['none', 'in_process', 'external'])
      .default('none'),
    BACKEND_BITRIX24_REVERSE_SYNC_DRY_RUN: booleanFromEnv.default(false),
    BACKEND_BITRIX24_REVERSE_SYNC_POLL_INTERVAL_MS: z.coerce.number().int().min(1000).default(5000),
    BACKEND_BITRIX24_REVERSE_SYNC_BATCH_SIZE: z.coerce
      .number()
      .int()
      .positive()
      .max(100)
      .default(25),
    BACKEND_BITRIX24_REVERSE_SYNC_MAX_ATTEMPTS: z.coerce
      .number()
      .int()
      .positive()
      .max(100)
      .default(10),
    BACKEND_BITRIX24_REVERSE_SYNC_WORKER_ID: z
      .string()
      .trim()
      .min(1)
      .default('bitrix24-reverse-local'),
    BACKEND_BITRIX24_REVERSE_SYNC_LEASE_MS: z.coerce.number().int().min(60000).default(300000),
    BACKEND_BITRIX24_REVERSE_SYNC_ACTOR_USER_ID: z
      .union([emptyTrimmedStringFromEnv, z.coerce.number().int().positive()])
      .optional(),
    BACKEND_ORDER_INITIAL_STATUS_CODE: optionalTrimmedStringFromEnv,
    BACKEND_ORDER_INITIAL_PRODUCTION_STATUS_CODE: optionalTrimmedStringFromEnv,
    BACKEND_BITRIX24_RECONCILE_INTERVAL_MS: z.coerce.number().int().min(60000).default(900000),
    BITRIX24_APP_CLIENT_ID: optionalTrimmedStringFromEnv,
    BITRIX24_APP_CLIENT_SECRET: optionalTrimmedStringFromEnv,
    BITRIX24_APP_TOKEN_ENCRYPTION_KEY: optionalTrimmedStringFromEnv,
    BITRIX24_APP_PUBLIC_BASE_URL: optionalUrlFromEnv,
    BITRIX24_APP_PORTAL_DOMAIN: z.string().trim().toLowerCase().default('mebelkz.bitrix24.kz'),
    BITRIX24_PORTAL_TIMEZONE: z.literal('Asia/Almaty').default('Asia/Almaty'),
    BACKEND_ENABLE_BITRIX24_PAYMENT_WIDGET: booleanFromEnv.default(false),
    BITRIX24_WIDGET_SESSION_ENCRYPTION_KEY: optionalTrimmedStringFromEnv,
    BITRIX24_WIDGET_COMMAND_TOKEN_ENCRYPTION_KEY: optionalTrimmedStringFromEnv,
    BITRIX24_WIDGET_SESSION_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(600),
    BITRIX24_WIDGET_COMMAND_TOKEN_RETENTION_DAYS: z.coerce
      .number()
      .int()
      .min(1)
      .max(30)
      .default(30),
    BITRIX24_WIDGET_PAY_SYSTEM_CACHE_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(86400)
      .default(900),
    BITRIX24_WIDGET_COMMAND_LEASE_MS: z.coerce
      .number()
      .int()
      .min(30000)
      .max(600000)
      .default(180000),
  })
  .superRefine((env, ctx) => {
    if (env.BACKEND_ENABLE_COREL && (!env.BACKEND_ENABLE_AUTH || !env.BACKEND_ENABLE_ORDERS ||
        !env.BACKEND_ENABLE_DB_READER_INTERNAL || !env.DB_READER_INTERACTIVE_LANE)) {
      ctx.addIssue({ code: 'custom', path: ['BACKEND_ENABLE_COREL'], message: 'Corel requires auth, orders and interactive DB reader' });
    }
    if (env.BACKEND_INTEGRATION_DUPLICATES && !env.BACKEND_INTEGRATION_DUPLICATES_KEY) {
      ctx.addIssue({
        code: 'custom',
        message: 'BACKEND_INTEGRATION_DUPLICATES_KEY is required when BACKEND_INTEGRATION_DUPLICATES is true',
        path: ['BACKEND_INTEGRATION_DUPLICATES_KEY'],
      });
    }

    if (env.NODE_ENV === 'production' && !env.FRONTEND_ORIGIN) {
      ctx.addIssue({
        code: 'custom',
        message: 'FRONTEND_ORIGIN is required in production',
        path: ['FRONTEND_ORIGIN'],
      });
    }

    if (env.CORS_ALLOW_CREDENTIALS && env.CORS_ALLOWED_ORIGINS?.includes('*')) {
      ctx.addIssue({
        code: 'custom',
        message: 'CORS_ALLOWED_ORIGINS cannot contain * when CORS_ALLOW_CREDENTIALS is true',
        path: ['CORS_ALLOWED_ORIGINS'],
      });
    }

    if (env.BACKEND_ENABLE_CUT_JOBS && !env.BACKEND_CUT_JOBS_READ_ONLY && !env.FREECUT_BASE_URL) {
      ctx.addIssue({
        code: 'custom',
        message:
          'FREECUT_BASE_URL is required when BACKEND_ENABLE_CUT_JOBS is true and BACKEND_CUT_JOBS_READ_ONLY is false',
        path: ['FREECUT_BASE_URL'],
      });
    }

    if (env.READINESS_REQUIRE_DATABASE && !env.DATABASE_URL) {
      ctx.addIssue({
        code: 'custom',
        message: 'DATABASE_URL is required when READINESS_REQUIRE_DATABASE is true',
        path: ['DATABASE_URL'],
      });
    }

    if (env.READINESS_REQUIRE_REDIS && !(env.REDIS_URL || env.RATE_LIMIT_REDIS_URL)) {
      ctx.addIssue({
        code: 'custom',
        message:
          'REDIS_URL or RATE_LIMIT_REDIS_URL is required when READINESS_REQUIRE_REDIS is true',
        path: ['REDIS_URL'],
      });
    }

    if (env.READINESS_REQUIRE_REDIS && env.BACKEND_RATE_LIMIT_STORE !== 'redis') {
      ctx.addIssue({
        code: 'custom',
        message: 'BACKEND_RATE_LIMIT_STORE=redis is required when READINESS_REQUIRE_REDIS is true',
        path: ['BACKEND_RATE_LIMIT_STORE'],
      });
    }

    if (env.BACKEND_RATE_LIMIT_STORE === 'redis' && !(env.REDIS_URL || env.RATE_LIMIT_REDIS_URL)) {
      ctx.addIssue({
        code: 'custom',
        message:
          'REDIS_URL or RATE_LIMIT_REDIS_URL is required when BACKEND_RATE_LIMIT_STORE=redis',
        path: ['BACKEND_RATE_LIMIT_STORE'],
      });
    }

    if (
      (env.NODE_ENV === 'staging' || env.NODE_ENV === 'production') &&
      env.BACKEND_RATE_LIMIT_STORE !== 'redis'
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'BACKEND_RATE_LIMIT_STORE=redis is required in staging and production',
        path: ['BACKEND_RATE_LIMIT_STORE'],
      });
    }

    if (env.DATABASE_POOL_MIN > env.DATABASE_POOL_MAX) {
      ctx.addIssue({
        code: 'custom',
        message: 'DATABASE_POOL_MIN cannot be greater than DATABASE_POOL_MAX',
        path: ['DATABASE_POOL_MIN'],
      });
    }

    if (
      (env.BACKEND_ENABLE_ORDER_LIVE_SNAPSHOT ||
        env.BACKEND_ENABLE_ORDER_REALTIME_WRITES ||
        env.BACKEND_ENABLE_ORDER_REALTIME_STREAM) &&
      (!env.DATABASE_URL || !env.BACKEND_ENABLE_ORDERS)
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Order realtime features require DATABASE_URL and BACKEND_ENABLE_ORDERS=true',
        path: ['BACKEND_ENABLE_ORDER_REALTIME_STREAM'],
      });
    }

    if (
      env.BACKEND_ENABLE_ORDER_REALTIME_STREAM &&
      (!env.BACKEND_ENABLE_ORDER_LIVE_SNAPSHOT || !env.BACKEND_ENABLE_ORDER_REALTIME_WRITES)
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Order realtime stream requires live snapshot and realtime writes',
        path: ['BACKEND_ENABLE_ORDER_REALTIME_STREAM'],
      });
    }

    // Plain-HTTP localhost API base is for LOCAL MOCKS only: on staging/prod
    // it would bounce logout redirects to loopback and post the client
    // secret + one-time code to a local service.
    if (
      (env.NODE_ENV === 'production' || env.NODE_ENV === 'staging') &&
      env.WORKOS_API_BASE.startsWith('http://')
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'WORKOS_API_BASE must be https://*.workos.com in staging/production',
        path: ['WORKOS_API_BASE'],
      });
    }

    if (
      (env.NODE_ENV === 'production' || env.NODE_ENV === 'staging') &&
      env.TELEGRAM_NOTIFICATION_API_BASE !== 'https://api.telegram.org'
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'TELEGRAM_NOTIFICATION_API_BASE must be https://api.telegram.org in staging/production',
        path: ['TELEGRAM_NOTIFICATION_API_BASE'],
      });
    }

    if (env.BACKEND_ENABLE_TELEGRAM_NOTIFICATIONS) {
      if (!env.DATABASE_URL) {
        ctx.addIssue({
          code: 'custom',
          message: 'DATABASE_URL is required when BACKEND_ENABLE_TELEGRAM_NOTIFICATIONS is true',
          path: ['DATABASE_URL'],
        });
      }
      if (!env.BACKEND_ENABLE_NOTIFICATION_ENGINE) {
        ctx.addIssue({
          code: 'custom',
          message:
            'BACKEND_ENABLE_NOTIFICATION_ENGINE=true is required when BACKEND_ENABLE_TELEGRAM_NOTIFICATIONS is true',
          path: ['BACKEND_ENABLE_NOTIFICATION_ENGINE'],
        });
      }
      for (const key of [
        'TELEGRAM_NOTIFICATION_BOT_TOKEN',
        'TELEGRAM_NOTIFICATION_BOT_USERNAME',
        'TELEGRAM_NOTIFICATION_WEBHOOK_SECRET',
      ] as const) {
        if (!env[key]) {
          ctx.addIssue({
            code: 'custom',
            message: `${key} is required when BACKEND_ENABLE_TELEGRAM_NOTIFICATIONS is true`,
            path: [key],
          });
        }
      }
    }

    if (
      env.BACKEND_TELEGRAM_NOTIFICATION_RELAY_OWNER !== 'none' &&
      !env.BACKEND_ENABLE_TELEGRAM_NOTIFICATIONS
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'BACKEND_ENABLE_TELEGRAM_NOTIFICATIONS=true is required when Telegram notification relay owns scheduling',
        path: ['BACKEND_ENABLE_TELEGRAM_NOTIFICATIONS'],
      });
    }

    if (env.BACKEND_INBOUND_SIGNALS_RELAY_OWNER !== 'none' && !env.BACKEND_ENABLE_INBOUND_SIGNALS) {
      ctx.addIssue({ code: 'custom', message: 'BACKEND_ENABLE_INBOUND_SIGNALS=true is required when signal processing is enabled', path: ['BACKEND_ENABLE_INBOUND_SIGNALS'] });
    }
    if (env.BACKEND_ENABLE_WHATSAPP) {
      for (const key of [
        'DATABASE_URL',
        'WAHA_BASE_URL',
        'WAHA_API_KEY',
        'WAHA_SESSION_NAME',
        'WAHA_WEBHOOK_HMAC_SECRET',
      ] as const) {
        if (!env[key]) {
          ctx.addIssue({
            code: 'custom',
            message: `${key} is required when BACKEND_ENABLE_WHATSAPP is true`,
            path: [key],
          });
        }
      }
    }

    if (
      (env.BACKEND_WHATSAPP_RELAY_OWNER !== 'none' ||
        env.BACKEND_WHATSAPP_CLEANUP_OWNER !== 'none') &&
      !env.BACKEND_ENABLE_WHATSAPP
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'BACKEND_ENABLE_WHATSAPP=true is required when a WhatsApp worker owns scheduling',
        path: ['BACKEND_ENABLE_WHATSAPP'],
      });
    }

    if (
      (env.NODE_ENV === 'staging' || env.NODE_ENV === 'production') &&
      env.BACKEND_ENABLE_WHATSAPP &&
      env.BACKEND_WHATSAPP_CLEANUP_OWNER === 'none'
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'BACKEND_WHATSAPP_CLEANUP_OWNER must not be none when WhatsApp is enabled in staging/production',
        path: ['BACKEND_WHATSAPP_CLEANUP_OWNER'],
      });
    }

    if (env.BACKEND_ENABLE_DB_READER_HTTP) {
      if (!env.DB_READER_INGRESS_SECRET || env.DB_READER_INGRESS_SECRET.length < 32) {
        ctx.addIssue({ code: 'custom', message: 'DB_READER_INGRESS_SECRET (≥ 32 characters) is required when BACKEND_ENABLE_DB_READER_HTTP is on', path: ['DB_READER_INGRESS_SECRET'] });
      }
      if (env.DB_READER_INGRESS_SECRET_PREVIOUS && env.DB_READER_INGRESS_SECRET_PREVIOUS.length < 32) {
        ctx.addIssue({ code: 'custom', message: 'DB_READER_INGRESS_SECRET_PREVIOUS, when set, must be at least 32 characters', path: ['DB_READER_INGRESS_SECRET_PREVIOUS'] });
      }
      if (!env.DB_READER_KEY_EPOCH) {
        ctx.addIssue({ code: 'custom', message: 'DB_READER_KEY_EPOCH is required when BACKEND_ENABLE_DB_READER_HTTP is on', path: ['DB_READER_KEY_EPOCH'] });
      }
      if ([env.PORT, env.BAZIS_AGENT_PORT, env.ONEC_AGENT_PORT].includes(env.DB_READER_PORT)) {
        ctx.addIssue({ code: 'custom', message: 'DB_READER_PORT must differ from PORT, BAZIS_AGENT_PORT and ONEC_AGENT_PORT', path: ['DB_READER_PORT'] });
      }
    }

    if (env.BACKEND_ENABLE_BAZIS_SAW_ORDERS) {
      for (const key of ['DATABASE_URL', 'BAZIS_AGENT_INGRESS_SECRET'] as const) {
        if (!env[key]) {
          ctx.addIssue({ code: 'custom', message: `${key} is required when BACKEND_ENABLE_BAZIS_SAW_ORDERS is true`, path: [key] });
        }
      }
      if (env.BAZIS_AGENT_INGRESS_SECRET && env.BAZIS_AGENT_INGRESS_SECRET.length < 32) {
        ctx.addIssue({ code: 'custom', message: 'BAZIS_AGENT_INGRESS_SECRET must be at least 32 characters', path: ['BAZIS_AGENT_INGRESS_SECRET'] });
      }
      if (env.BAZIS_AGENT_PORT === env.PORT || (env.BACKEND_ENABLE_ONEC_AGENT && env.BAZIS_AGENT_PORT === env.ONEC_AGENT_PORT)) {
        ctx.addIssue({ code: 'custom', message: 'BAZIS_AGENT_PORT must differ from PORT and ONEC_AGENT_PORT', path: ['BAZIS_AGENT_PORT'] });
      }
      if (env.BACKEND_BAZIS_SAW_ONEC_MATCH_OWNER === 'in_process' && !env.BACKEND_BAZIS_SAW_MATCH_ACTOR_USER_ID) {
        ctx.addIssue({
          code: 'custom',
          message: 'BACKEND_BAZIS_SAW_MATCH_ACTOR_USER_ID is required when BACKEND_BAZIS_SAW_ONEC_MATCH_OWNER is in_process',
          path: ['BACKEND_BAZIS_SAW_MATCH_ACTOR_USER_ID'],
        });
      }
    }
    // The matcher owner and the 1C consumer are ignored while BACKEND_ENABLE_BAZIS_SAW_ORDERS=false,
    // so a one-flag rollback never blocks backend startup.

    if (env.BACKEND_ENABLE_ONEC_AGENT) {
      for (const key of ['DATABASE_URL', 'ONEC_INGRESS_SECRET'] as const) {
        if (!env[key]) {
          ctx.addIssue({ code: 'custom', message: `${key} is required when BACKEND_ENABLE_ONEC_AGENT is true`, path: [key] });
        }
      }
      if (env.ONEC_INGRESS_SECRET && env.ONEC_INGRESS_SECRET.length < 32) {
        ctx.addIssue({ code: 'custom', message: 'ONEC_INGRESS_SECRET must be at least 32 characters', path: ['ONEC_INGRESS_SECRET'] });
      }
      if (env.ONEC_AGENT_PORT === env.PORT) {
        ctx.addIssue({ code: 'custom', message: 'ONEC_AGENT_PORT must differ from PORT', path: ['ONEC_AGENT_PORT'] });
      }
    }
    // BACKEND_ONEC_MONITOR_OWNER is ignored while BACKEND_ENABLE_ONEC_AGENT=false,
    // so a one-flag rollback never blocks backend startup.

    if (env.BACKEND_ENABLE_MESSENGER) {
      const required = [
        ['BACKEND_ENABLE_AUTH', env.BACKEND_ENABLE_AUTH],
        ['BACKEND_MESSENGER_PUBLIC_URL', env.BACKEND_MESSENGER_PUBLIC_URL],
        ['BACKEND_MESSENGER_ADMIN_TOKEN', env.BACKEND_MESSENGER_ADMIN_TOKEN],
        ['BACKEND_MESSENGER_USER_SECRET', env.BACKEND_MESSENGER_USER_SECRET],
      ] as const;
      for (const [name, value] of required) {
        if (!value) {
          ctx.addIssue({ code: 'custom', message: `${name} is required when BACKEND_ENABLE_MESSENGER is true`, path: [name] });
        }
      }
      if (
        env.BACKEND_MESSENGER_USER_SECRET
        && (env.BACKEND_MESSENGER_USER_SECRET === env.JWT_ACCESS_SECRET
          || env.BACKEND_MESSENGER_USER_SECRET === env.REFRESH_TOKEN_PEPPER)
      ) {
        ctx.addIssue({
          code: 'custom',
          message: 'BACKEND_MESSENGER_USER_SECRET must differ from JWT_ACCESS_SECRET and REFRESH_TOKEN_PEPPER',
          path: ['BACKEND_MESSENGER_USER_SECRET'],
        });
      }
      if (
        (env.NODE_ENV === 'production' || env.NODE_ENV === 'staging')
        && env.BACKEND_MESSENGER_PUBLIC_URL
        && new URL(env.BACKEND_MESSENGER_PUBLIC_URL).protocol !== 'https:'
      ) {
        ctx.addIssue({
          code: 'custom',
          message: 'BACKEND_MESSENGER_PUBLIC_URL must be https in staging/production',
          path: ['BACKEND_MESSENGER_PUBLIC_URL'],
        });
      }
      if (env.BACKEND_MESSENGER_STORAGE_LIMIT_GB) {
        for (const name of ['URL', 'REGION', 'BUCKET', 'ACCESS_KEY', 'SECRET_KEY'] as const) {
          const key = `BACKEND_MESSENGER_S3_${name}` as const;
          if (!env[key]) {
            ctx.addIssue({ code: 'custom', message: `${key} is required when BACKEND_MESSENGER_STORAGE_LIMIT_GB is set`, path: [key] });
          }
        }
      }
    }

    if (env.BACKEND_ENABLE_TASK_BOARD_HANDOFF) {
      if (!env.BACKEND_ENABLE_AUTH) {
        ctx.addIssue({
          code: 'custom',
          message: 'BACKEND_ENABLE_AUTH is required when BACKEND_ENABLE_TASK_BOARD_HANDOFF is true',
          path: ['BACKEND_ENABLE_AUTH'],
        });
      }
      if (!env.BACKEND_TASK_BOARD_HANDOFF_SECRET) {
        ctx.addIssue({
          code: 'custom',
          message: 'BACKEND_TASK_BOARD_HANDOFF_SECRET is required when BACKEND_ENABLE_TASK_BOARD_HANDOFF is true',
          path: ['BACKEND_TASK_BOARD_HANDOFF_SECRET'],
        });
      } else if (
        env.BACKEND_TASK_BOARD_HANDOFF_SECRET === env.JWT_ACCESS_SECRET
        || env.BACKEND_TASK_BOARD_HANDOFF_SECRET === env.REFRESH_TOKEN_PEPPER
      ) {
        ctx.addIssue({
          code: 'custom',
          message: 'BACKEND_TASK_BOARD_HANDOFF_SECRET must differ from JWT_ACCESS_SECRET and REFRESH_TOKEN_PEPPER',
          path: ['BACKEND_TASK_BOARD_HANDOFF_SECRET'],
        });
      }
      if ((env.NODE_ENV === 'production' || env.NODE_ENV === 'staging') && new URL(env.BACKEND_TASK_BOARD_URL).protocol !== 'https:') {
        ctx.addIssue({
          code: 'custom',
          message: 'BACKEND_TASK_BOARD_URL must be https in staging/production',
          path: ['BACKEND_TASK_BOARD_URL'],
        });
      }
    }

    if (env.BACKEND_ENABLE_WORKOS_AUTH) {
      if (!env.BACKEND_ENABLE_AUTH) {
        ctx.addIssue({
          code: 'custom',
          message: 'BACKEND_ENABLE_AUTH is required when BACKEND_ENABLE_WORKOS_AUTH is true',
          path: ['BACKEND_ENABLE_AUTH'],
        });
      }

      for (const key of ['WORKOS_API_KEY', 'WORKOS_CLIENT_ID', 'WORKOS_REDIRECT_URI'] as const) {
        if (!env[key]) {
          ctx.addIssue({
            code: 'custom',
            message: `${key} is required when BACKEND_ENABLE_WORKOS_AUTH is true`,
            path: [key],
          });
        }
      }
    }

    if (env.BACKEND_ENABLE_AUTH) {
      if (!env.DATABASE_URL) {
        ctx.addIssue({
          code: 'custom',
          message: 'DATABASE_URL is required when BACKEND_ENABLE_AUTH is true',
          path: ['DATABASE_URL'],
        });
      }

      if (!env.JWT_ACCESS_SECRET) {
        ctx.addIssue({
          code: 'custom',
          message: 'JWT_ACCESS_SECRET is required when BACKEND_ENABLE_AUTH is true',
          path: ['JWT_ACCESS_SECRET'],
        });
      }

      if (!env.REFRESH_TOKEN_PEPPER) {
        ctx.addIssue({
          code: 'custom',
          message: 'REFRESH_TOKEN_PEPPER is required when BACKEND_ENABLE_AUTH is true',
          path: ['REFRESH_TOKEN_PEPPER'],
        });
      }

      const refreshCookieSecure = env.REFRESH_COOKIE_SECURE ?? env.NODE_ENV === 'production';

      if (env.REFRESH_COOKIE_SAME_SITE === 'none' && !refreshCookieSecure) {
        ctx.addIssue({
          code: 'custom',
          message: 'REFRESH_COOKIE_SECURE=true is required when REFRESH_COOKIE_SAME_SITE=none',
          path: ['REFRESH_COOKIE_SECURE'],
        });
      }
    }

    if (env.BACKEND_ENABLE_PAYMENTS && !env.DATABASE_URL) {
      ctx.addIssue({
        code: 'custom',
        message: 'DATABASE_URL is required when BACKEND_ENABLE_PAYMENTS is true',
        path: ['DATABASE_URL'],
      });
    }

    if (env.BACKEND_ENABLE_CLIENT_PHONES && !env.DATABASE_URL) {
      ctx.addIssue({
        code: 'custom',
        message: 'DATABASE_URL is required when BACKEND_ENABLE_CLIENT_PHONES is true',
        path: ['DATABASE_URL'],
      });
    }

    if (env.BACKEND_ENABLE_CLIENT_PHONES && !env.BACKEND_ENABLE_PRODUCTION_ACTIONS) {
      ctx.addIssue({
        code: 'custom',
        message:
          'BACKEND_ENABLE_PRODUCTION_ACTIONS=true is required when BACKEND_ENABLE_CLIENT_PHONES is true',
        path: ['BACKEND_ENABLE_PRODUCTION_ACTIONS'],
      });
    }

    if (env.BACKEND_ENABLE_PRODUCTION_ACTIONS && !env.DATABASE_URL) {
      ctx.addIssue({
        code: 'custom',
        message: 'DATABASE_URL is required when BACKEND_ENABLE_PRODUCTION_ACTIONS is true',
        path: ['DATABASE_URL'],
      });
    }

    if (env.BACKEND_ENABLE_GROUPS && !env.DATABASE_URL) {
      ctx.addIssue({
        code: 'custom',
        message: 'DATABASE_URL is required when BACKEND_ENABLE_GROUPS is true',
        path: ['DATABASE_URL'],
      });
    }

    if (env.BACKEND_ENABLE_NOTIFICATION_ENGINE && !env.DATABASE_URL) {
      ctx.addIssue({
        code: 'custom',
        message: 'DATABASE_URL is required when BACKEND_ENABLE_NOTIFICATION_ENGINE is true',
        path: ['DATABASE_URL'],
      });
    }

    if (env.BACKEND_ENABLE_LABELS && !env.DATABASE_URL) {
      ctx.addIssue({
        code: 'custom',
        message: 'DATABASE_URL is required when BACKEND_ENABLE_LABELS is true',
        path: ['DATABASE_URL'],
      });
    }

    if (env.BACKEND_ENABLE_BAZIS_CUT && !env.DATABASE_URL) {
      ctx.addIssue({
        code: 'custom',
        message: 'DATABASE_URL is required when BACKEND_ENABLE_BAZIS_CUT is true',
        path: ['DATABASE_URL'],
      });
    }

    if (env.BACKEND_ENABLE_CNC_TELEGRAM && !env.DATABASE_URL) {
      ctx.addIssue({
        code: 'custom',
        message: 'DATABASE_URL is required when BACKEND_ENABLE_CNC_TELEGRAM is true',
        path: ['DATABASE_URL'],
      });
    }

    if (env.BACKEND_ENABLE_ORDER_EXPORT && env.BACKEND_EXPORT_DISABLED === false) {
      if (!env.DATABASE_URL) {
        ctx.addIssue({
          code: 'custom',
          message: 'DATABASE_URL is required when order export is enabled',
          path: ['DATABASE_URL'],
        });
      }

      if (!env.GAS_WEBAPP_URL) {
        ctx.addIssue({
          code: 'custom',
          message: 'GAS_WEBAPP_URL is required when order export is enabled',
          path: ['GAS_WEBAPP_URL'],
        });
      }

      if (!env.GAS_API_KEY) {
        ctx.addIssue({
          code: 'custom',
          message: 'GAS_API_KEY is required when order export is enabled',
          path: ['GAS_API_KEY'],
        });
      }
    }

    if (env.BACKEND_ENABLE_VLM && env.BACKEND_VLM_DISABLED === false) {
      if (!env.DATABASE_URL) {
        ctx.addIssue({
          code: 'custom',
          message: 'DATABASE_URL is required when VLM actions are enabled',
          path: ['DATABASE_URL'],
        });
      }

      if (!env.VLM_API_URL) {
        ctx.addIssue({
          code: 'custom',
          message: 'VLM_API_URL is required when VLM actions are enabled',
          path: ['VLM_API_URL'],
        });
      }

      for (const key of [
        'AUTH0_M2M_DOMAIN',
        'AUTH0_M2M_CLIENT_ID',
        'AUTH0_M2M_CLIENT_SECRET',
        'AUTH0_M2M_AUDIENCE',
      ] as const) {
        if (!env[key]) {
          ctx.addIssue({
            code: 'custom',
            message: `${key} is required when VLM actions are enabled`,
            path: [key],
          });
        }
      }
    }

    if (env.BACKEND_ENABLE_BITRIX24_SYNC) {
      if (!env.DATABASE_URL) {
        ctx.addIssue({
          code: 'custom',
          path: ['DATABASE_URL'],
          message: 'DATABASE_URL is required when BACKEND_ENABLE_BITRIX24_SYNC is true',
        });
      }
      if (!env.BITRIX24_WEBHOOK_URL) {
        ctx.addIssue({
          code: 'custom',
          path: ['BITRIX24_WEBHOOK_URL'],
          message: 'required when BACKEND_ENABLE_BITRIX24_SYNC=true',
        });
      } else if (!isBitrix24WebhookUrl(env.BITRIX24_WEBHOOK_URL)) {
        ctx.addIssue({
          code: 'custom',
          path: ['BITRIX24_WEBHOOK_URL'],
          message: 'must be an HTTPS incoming webhook for mebelkz.bitrix24.kz',
        });
      }
      if (!env.BITRIX24_PAY_SYSTEM_ID) {
        ctx.addIssue({
          code: 'custom',
          path: ['BITRIX24_PAY_SYSTEM_ID'],
          message: 'required when BACKEND_ENABLE_BITRIX24_SYNC=true',
        });
      }
    }
    if (env.BITRIX24_REQUEST_TIMEOUT_MS >= env.BACKEND_BITRIX24_SYNC_LEASE_MS) {
      ctx.addIssue({
        code: 'custom',
        path: ['BITRIX24_REQUEST_TIMEOUT_MS'],
        message: 'must be less than BACKEND_BITRIX24_SYNC_LEASE_MS',
      });
    }
    if (env.BACKEND_CLIENT_COUNTERPARTY_AUTOLINK !== 'off' && !env.BACKEND_CLIENT_COUNTERPARTY_AUTOLINK_ACTOR_USER_ID) {
      ctx.addIssue({
        code: 'custom',
        path: ['BACKEND_CLIENT_COUNTERPARTY_AUTOLINK_ACTOR_USER_ID'],
        message: 'required when BACKEND_CLIENT_COUNTERPARTY_AUTOLINK is dry_run or on',
      });
    }
    if (env.BACKEND_CLIENT_COUNTERPARTY_AUTOCREATE !== 'off' && !env.BACKEND_CLIENT_COUNTERPARTY_AUTOLINK_ACTOR_USER_ID) {
      ctx.addIssue({
        code: 'custom',
        path: ['BACKEND_CLIENT_COUNTERPARTY_AUTOLINK_ACTOR_USER_ID'],
        message: 'required when BACKEND_CLIENT_COUNTERPARTY_AUTOCREATE is dry_run or on',
      });
    }
    // The locks of the two passes (links, creations) may keep a connection each, and the work inside needs one more.
    if (env.BACKEND_CLIENT_COUNTERPARTY_AUTOCREATE !== 'off' && env.DATABASE_POOL_MAX < 3) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_POOL_MAX'],
        message: 'must be at least 3 when BACKEND_CLIENT_COUNTERPARTY_AUTOCREATE is dry_run or on',
      });
    }
    if (env.BACKEND_ONEC_PAYMENT_AUTO_MATCH && !env.BACKEND_ONEC_PAYMENT_MATCH_ACTOR_USER_ID) {
      ctx.addIssue({
        code: 'custom',
        path: ['BACKEND_ONEC_PAYMENT_MATCH_ACTOR_USER_ID'],
        message: 'required when BACKEND_ONEC_PAYMENT_AUTO_MATCH=true',
      });
    }
    if (env.BACKEND_MDF_LEDGER_SHADOW && !env.BACKEND_MDF_LEDGER_SHADOW_ACTOR_USER_ID) {
      ctx.addIssue({
        code: 'custom',
        path: ['BACKEND_MDF_LEDGER_SHADOW_ACTOR_USER_ID'],
        message: 'required when BACKEND_MDF_LEDGER_SHADOW=true',
      });
    }

    if (env.BACKEND_INVENTORY_ONEC_AUTOSYNC && !env.BACKEND_INVENTORY_ONEC_AUTOSYNC_ACTOR_USER_ID) {
      ctx.addIssue({
        code: 'custom',
        path: ['BACKEND_INVENTORY_ONEC_AUTOSYNC_ACTOR_USER_ID'],
        message: 'required when BACKEND_INVENTORY_ONEC_AUTOSYNC=true',
      });
    }
    if (env.BACKEND_INVENTORY_ONEC_CONSUMPTION && !env.BACKEND_INVENTORY_ONEC_AUTOSYNC_ACTOR_USER_ID) {
      ctx.addIssue({
        code: 'custom',
        path: ['BACKEND_INVENTORY_ONEC_AUTOSYNC_ACTOR_USER_ID'],
        message: 'required when BACKEND_INVENTORY_ONEC_CONSUMPTION=true',
      });
    }
    if (env.BACKEND_ENABLE_BITRIX24_REVERSE_SYNC) {
      const required = [
        'DATABASE_URL',
        'BACKEND_BITRIX24_REVERSE_SYNC_ACTOR_USER_ID',
        'BACKEND_ORDER_INITIAL_STATUS_CODE',
        'BACKEND_ORDER_INITIAL_PRODUCTION_STATUS_CODE',
        'BITRIX24_APP_CLIENT_ID',
        'BITRIX24_APP_CLIENT_SECRET',
        'BITRIX24_APP_TOKEN_ENCRYPTION_KEY',
        'BITRIX24_APP_PUBLIC_BASE_URL',
      ] as const;
      for (const key of required) {
        if (!env[key]) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `required when BACKEND_ENABLE_BITRIX24_REVERSE_SYNC=true`,
          });
        }
      }

      if (
        !env.BACKEND_ENABLE_ORDERS ||
        env.BACKEND_ORDERS_READ_ONLY ||
        !env.BACKEND_ENABLE_PAYMENTS
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['BACKEND_ENABLE_BITRIX24_REVERSE_SYNC'],
          message:
            'backend order read/write and payments ownership is required when reverse sync is enabled',
        });
      }

      if (
        env.BITRIX24_APP_PUBLIC_BASE_URL &&
        !env.BITRIX24_APP_PUBLIC_BASE_URL.startsWith('https://')
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['BITRIX24_APP_PUBLIC_BASE_URL'],
          message: 'must use HTTPS when reverse sync is enabled',
        });
      }

      if (
        env.BITRIX24_APP_TOKEN_ENCRYPTION_KEY &&
        !isBase64Key32(env.BITRIX24_APP_TOKEN_ENCRYPTION_KEY)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['BITRIX24_APP_TOKEN_ENCRYPTION_KEY'],
          message: 'must be base64 encoding of exactly 32 bytes',
        });
      }

      if (!isBitrix24PortalDomain(env.BITRIX24_APP_PORTAL_DOMAIN)) {
        ctx.addIssue({
          code: 'custom',
          path: ['BITRIX24_APP_PORTAL_DOMAIN'],
          message: 'must be mebelkz.bitrix24.kz',
        });
      }
    }

    if (env.BACKEND_ENABLE_BITRIX24_PAYMENT_WIDGET) {
      if (!env.BACKEND_ENABLE_BITRIX24_REVERSE_SYNC) {
        ctx.addIssue({
          code: 'custom',
          path: ['BACKEND_ENABLE_BITRIX24_PAYMENT_WIDGET'],
          message: 'Bitrix24 reverse sync must be enabled for the payment widget',
        });
      }
      for (const key of [
        'DATABASE_URL',
        'BITRIX24_APP_CLIENT_ID',
        'BITRIX24_APP_CLIENT_SECRET',
        'BITRIX24_APP_TOKEN_ENCRYPTION_KEY',
        'BITRIX24_APP_PUBLIC_BASE_URL',
        'BITRIX24_WIDGET_SESSION_ENCRYPTION_KEY',
        'BITRIX24_WIDGET_COMMAND_TOKEN_ENCRYPTION_KEY',
      ] as const) {
        if (!env[key]) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'required when BACKEND_ENABLE_BITRIX24_PAYMENT_WIDGET=true',
          });
        }
      }
      for (const key of [
        'BITRIX24_WIDGET_SESSION_ENCRYPTION_KEY',
        'BITRIX24_WIDGET_COMMAND_TOKEN_ENCRYPTION_KEY',
      ] as const) {
        if (env[key] && !isBase64Key32(env[key])) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'must be base64 encoding of exactly 32 bytes',
          });
        }
      }
      const widgetKeys = [
        env.BITRIX24_APP_TOKEN_ENCRYPTION_KEY,
        env.BITRIX24_WIDGET_SESSION_ENCRYPTION_KEY,
        env.BITRIX24_WIDGET_COMMAND_TOKEN_ENCRYPTION_KEY,
      ].filter((value): value is string => Boolean(value));
      if (new Set(widgetKeys).size !== widgetKeys.length) {
        ctx.addIssue({
          code: 'custom',
          path: ['BITRIX24_WIDGET_SESSION_ENCRYPTION_KEY'],
          message: 'installation, session, and command encryption keys must be distinct',
        });
      }
      if (env.BITRIX24_CURRENCY_ID !== 'KZT') {
        ctx.addIssue({
          code: 'custom',
          path: ['BITRIX24_CURRENCY_ID'],
          message: 'Bitrix24 payment widget currently supports KZT only',
        });
      }
    }
  })
  .transform((env) => ({
    ...env,
    FRONTEND_ORIGIN: env.FRONTEND_ORIGIN ?? 'http://localhost:5173',
    CORS_ALLOWED_ORIGINS: appendLocalDevCorsOrigins(
      env.CORS_ALLOWED_ORIGINS ?? env.FRONTEND_ORIGIN ?? 'http://localhost:5173',
      env,
    ),
  }));

export type BackendEnv = z.infer<typeof envSchema>;

export function validateEnv(env: NodeJS.ProcessEnv): BackendEnv {
  const parsed = envSchema.safeParse(env);

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid backend environment: ${details}`);
  }

  return parsed.data;
}

function appendLocalDevCorsOrigins(
  configuredOrigins: string,
  env: {
    NODE_ENV: 'development' | 'test' | 'staging' | 'production';
    FRONTEND_ORIGIN?: string;
    CORS_ALLOWED_ORIGINS?: string;
  },
): string {
  const origins = parseCommaSeparatedOrigins(configuredOrigins);
  if (origins.includes('*') || !shouldAllowLocalDevCorsOrigins(env, origins)) {
    return origins.join(',');
  }

  return Array.from(new Set([...origins, ...LOCAL_DEV_CORS_ORIGINS])).join(',');
}

function shouldAllowLocalDevCorsOrigins(
  env: {
    NODE_ENV: 'development' | 'test' | 'staging' | 'production';
    FRONTEND_ORIGIN?: string;
    CORS_ALLOWED_ORIGINS?: string;
  },
  configuredOrigins: string[],
): boolean {
  if (env.NODE_ENV !== 'production') {
    return true;
  }

  return [env.FRONTEND_ORIGIN, env.CORS_ALLOWED_ORIGINS, ...configuredOrigins].some(
    hasNonProductionOrigin,
  );
}

function hasNonProductionOrigin(value: string | undefined): boolean {
  if (!value) return false;

  return parseCommaSeparatedOrigins(value).some((origin) => {
    try {
      const hostname = new URL(origin).hostname.toLowerCase();
      return (
        hostname === 'localhost' ||
        hostname === '127.0.0.1' ||
        /(^|[.-])(dev|test|stage|staging)([.-]|$)/.test(hostname)
      );
    } catch {
      return false;
    }
  });
}

function parseCommaSeparatedOrigins(value: string): string[] {
  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export function validateEnvForNest(env: Record<string, unknown>): BackendEnv {
  return validateEnv(env as NodeJS.ProcessEnv);
}
