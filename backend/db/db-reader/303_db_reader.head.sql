-- Коннектор БД только на чтение для внешнего агента (spec_erp/plans/db-reader/2026-12-04-db-reader-connector-plan.md,
-- §§17–19). Агент читает hot-standby реплику только через backend-шлюз (своя роль erp_db_reader, только SELECT
-- разрешённых колонок). Здесь — служебная схема db_reader на основной базе (реплицируется):
-- - agents: агенты и SHA-256 их ключей (ключ показывается один раз); key_epoch — поколение ключей из env backend;
-- - query_log: журнал запросов агента (часть аудита: запись до выполнения и итог до выдачи ответа), секции по дням,
--   нормализованный SQL без литералов и параметров; пишет только основной пул backend;
-- - column_policy: явная классификация каждой колонки public (allow|deny) из backend/db/db-reader/column-policy.v1.json;
--   колонка без записи агенту не выдаётся (default deny);
-- - state: две причины паузы (operator_paused / migration_paused + владелец) и версия прав;
-- - refresh_grants(): ДИФФЕРЕНЦИАЛЬНАЯ выдача прав роли erp_db_reader (меняет ACL только по разнице; версия растёт
--   только при реальном изменении); при отсутствии роли — no-op;
-- - gate(), replica_identity(): SECURITY DEFINER, вызываются только шлюзом своим фиксированным запросом;
-- - row_guard(text): ошибка, если строка результата > 256 КБ;
-- - права ERP здесь не регистрируются: db_reader.manage появится вместе с его проводкой в backend (шаг ключей);
-- - лишние эффективные права роли (PUBLIC, членство) → пауза оператора с причиной.
-- Схема db_reader — не public: автоматическое отслеживание Hasura при restore её не видит. Роли создаёт
-- ops/db-reader/bootstrap-roles.sh. Additive, rerun-safe.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '180s';

-- permissions_state first (same lock order as the roles matrix and migrations 249/251/252/253/267/269/300/304).
SELECT version FROM public.permissions_state WHERE id = true FOR UPDATE;

CREATE SCHEMA IF NOT EXISTS db_reader;
REVOKE ALL ON SCHEMA db_reader FROM PUBLIC;

CREATE TABLE IF NOT EXISTS db_reader.agents (
  agent_id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  key_sha256 BYTEA NOT NULL,
  key_epoch TEXT NOT NULL,
  note TEXT NULL,
  created_by BIGINT NULL REFERENCES public.users(user_id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ NULL,
  revoked_at TIMESTAMPTZ NULL,
  revoked_by BIGINT NULL REFERENCES public.users(user_id) ON DELETE SET NULL,
  revoked_reason TEXT NULL,
  CONSTRAINT uq_db_reader_agents_key UNIQUE (key_sha256),
  CONSTRAINT chk_db_reader_agents_key_length CHECK (octet_length(key_sha256) = 32),
  CONSTRAINT chk_db_reader_agents_name CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  CONSTRAINT chk_db_reader_agents_revoked_reason
    CHECK (revoked_reason IS NULL OR revoked_reason IN ('manual', 'restore', 'system'))
);

CREATE TABLE IF NOT EXISTS db_reader.query_log (
  logged_at TIMESTAMPTZ NOT NULL,
  query_id UUID NOT NULL,
  agent_id UUID NULL,
  request_id TEXT NULL,
  endpoint TEXT NOT NULL,
  table_name TEXT NULL,
  sql_fingerprint TEXT NULL,
  sql_normalized TEXT NULL,
  row_count INTEGER NULL,
  truncated BOOLEAN NOT NULL DEFAULT false,
  duration_ms INTEGER NULL,
  outcome TEXT NOT NULL,
  error_sqlstate TEXT NULL,
  error_category TEXT NULL,
  client_ip INET NULL,
  finished_at TIMESTAMPTZ NULL,
  PRIMARY KEY (logged_at, query_id),
  CONSTRAINT chk_db_reader_query_log_endpoint CHECK (endpoint IN ('schema', 'rows', 'query', 'me', 'ingress', 'auth')),
  CONSTRAINT chk_db_reader_query_log_outcome CHECK (outcome IN
    ('started', 'ok', 'rejected', 'timeout', 'canceled', 'error', 'denied', 'interrupted', 'stale')),
  CONSTRAINT chk_db_reader_query_log_sql_length CHECK (sql_normalized IS NULL OR length(sql_normalized) <= 4096)
) PARTITION BY RANGE (logged_at);

CREATE INDEX IF NOT EXISTS idx_db_reader_query_log_agent ON db_reader.query_log (agent_id, logged_at DESC);
CREATE INDEX IF NOT EXISTS idx_db_reader_query_log_started ON db_reader.query_log (logged_at)
  WHERE outcome = 'started';

-- Секции по дням (UTC) заранее: на пути запроса DDL не выполняется. Вызывают миграция, старт backend, restore и
-- ежедневная задача; хранение — удалением старых секций (DROP возвращает место на диске).
CREATE OR REPLACE FUNCTION db_reader.ensure_query_log_partitions(days_ahead INTEGER DEFAULT 7)
RETURNS INTEGER LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
DECLARE
  day DATE;
  created INTEGER := 0;
  name TEXT;
BEGIN
  FOR day IN SELECT generate_series((now() AT TIME ZONE 'UTC')::date - 1,
                                    (now() AT TIME ZONE 'UTC')::date + greatest(days_ahead, 1), interval '1 day')::date
  LOOP
    name := format('query_log_%s', to_char(day, 'YYYYMMDD'));
    IF to_regclass(format('db_reader.%I', name)) IS NULL THEN
      EXECUTE format('CREATE TABLE db_reader.%I PARTITION OF db_reader.query_log FOR VALUES FROM (%L) TO (%L)',
                     name, (day::timestamp AT TIME ZONE 'UTC'), ((day + 1)::timestamp AT TIME ZONE 'UTC'));
      created := created + 1;
    END IF;
  END LOOP;
  RETURN created;
END
$fn$;

CREATE OR REPLACE FUNCTION db_reader.drop_old_query_log_partitions(keep_days INTEGER DEFAULT 30)
RETURNS INTEGER LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
DECLARE
  r record;
  dropped INTEGER := 0;
BEGIN
  FOR r IN
    SELECT c.relname
      FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid
      JOIN pg_class p ON p.oid = i.inhparent
      JOIN pg_namespace n ON n.oid = p.relnamespace
     WHERE n.nspname = 'db_reader' AND p.relname = 'query_log'
       AND c.relname ~ '^query_log_[0-9]{8}$'
       AND to_date(substr(c.relname, 11), 'YYYYMMDD') < (now() AT TIME ZONE 'UTC')::date - keep_days
  LOOP
    EXECUTE format('DROP TABLE db_reader.%I', r.relname);
    dropped := dropped + 1;
  END LOOP;
  RETURN dropped;
END
$fn$;

SELECT db_reader.ensure_query_log_partitions(7);

CREATE TABLE IF NOT EXISTS db_reader.column_policy (
  table_name TEXT NOT NULL,
  column_name TEXT NOT NULL,
  decision TEXT NOT NULL,
  reason TEXT NULL,
  classified_in TEXT NOT NULL,
  PRIMARY KEY (table_name, column_name),
  CONSTRAINT chk_db_reader_column_policy_decision CHECK (decision IN ('allow', 'deny')),
  CONSTRAINT chk_db_reader_column_policy_deny_reason CHECK (decision = 'allow' OR reason IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS db_reader.state (
  singleton BOOLEAN PRIMARY KEY DEFAULT true,
  operator_paused BOOLEAN NOT NULL DEFAULT false,
  operator_paused_reason TEXT NULL,
  migration_paused BOOLEAN NOT NULL DEFAULT false,
  migration_owner TEXT NULL,
  grant_version BIGINT NOT NULL DEFAULT 0,
  refreshed_at TIMESTAMPTZ NULL,
  CONSTRAINT chk_db_reader_state_singleton CHECK (singleton)
);
INSERT INTO db_reader.state (singleton) VALUES (true) ON CONFLICT DO NOTHING;

-- Реестр колонок v1 (граница — миграция 314); при чистой установке часть таблиц ещё не создана — права им выдаст
-- refresh_grants() после их миграций.
INSERT INTO db_reader.column_policy (table_name, column_name, decision, reason, classified_in) VALUES
