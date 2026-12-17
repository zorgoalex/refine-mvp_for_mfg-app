-- МДФ-учёт, этап 3: реконструктор сравнения (shadow). План spec mdf-ledger stage 3, ред. 4.
-- 1. Состояние источников реконструктора (последнее увиденное: версии пакетов, завершение, ключи «весь заказ», отпечатки
--    полей совместимости деталей и материалов, курсор аудита) — ПОД ограждением режима учёта: пишет только реконструктор
--    в режиме 'shadow', в той же транзакции, что и учёт своей порции.
-- 2. Отчёт сравнения (прогоны и расхождения) — ВНЕ ограждения: прогон закрывает свою запись и после перехода в 'legacy'.
-- Backend-only (не в Hasura), без внешних ключей на живые таблицы. Additive, rerun-safe, unqualified names.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS mdf_ledger_shadow_source_state (
  source_kind text NOT NULL CHECK (source_kind IN ('packet', 'bazisCutSet', 'bath', 'detail', 'sheetMaterial', 'cursor')),
  source_id   text NOT NULL CHECK (char_length(source_id) BETWEEN 1 AND 200),
  state_json  jsonb NOT NULL CHECK (jsonb_typeof(state_json) = 'object'),
  observed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_kind, source_id)
);
DROP TRIGGER IF EXISTS mdf_ledger_write_guard ON mdf_ledger_shadow_source_state;
CREATE TRIGGER mdf_ledger_write_guard BEFORE INSERT OR UPDATE OR DELETE ON mdf_ledger_shadow_source_state
  FOR EACH STATEMENT EXECUTE FUNCTION mdf_ledger_write_guard();
DROP TRIGGER IF EXISTS mdf_ledger_truncate_guard ON mdf_ledger_shadow_source_state;
CREATE TRIGGER mdf_ledger_truncate_guard BEFORE TRUNCATE ON mdf_ledger_shadow_source_state
  FOR EACH STATEMENT EXECUTE FUNCTION mdf_ledger_write_guard();

CREATE TABLE IF NOT EXISTS mdf_ledger_shadow_runs (
  run_id      bigserial PRIMARY KEY,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz NULL,
  status      text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed', 'aborted')),
  snapshot_at timestamptz NULL,
  counts_json jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(counts_json) = 'object'),
  error       text NULL CHECK (error IS NULL OR char_length(error) <= 2000),
  CHECK ((status = 'running') = (finished_at IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_mdf_ledger_shadow_runs_started ON mdf_ledger_shadow_runs (started_at);

CREATE TABLE IF NOT EXISTS mdf_ledger_shadow_mismatches (
  mismatch_id  bigserial PRIMARY KEY,
  run_id       bigint NOT NULL REFERENCES mdf_ledger_shadow_runs (run_id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('card_column', 'detail_coverage_server', 'order_column_client_port',
                 'unresolved_composition', 'component_reset', 'component_conflict', 'write_error')),
  class        text NOT NULL CHECK (class IN ('expected', 'not_checkable', 'unexpected', 'diagnostic')),
  reason       text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 200),
  card_kind    text NULL,
  card_id      text NULL,
  order_id     bigint NULL,
  detail_id    bigint NULL,
  legacy_value jsonb NULL,
  ledger_value jsonb NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mdf_ledger_shadow_mismatches_run ON mdf_ledger_shadow_mismatches (run_id, class, kind);

COMMIT;
