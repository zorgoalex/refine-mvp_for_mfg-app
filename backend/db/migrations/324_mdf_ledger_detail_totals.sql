-- МДФ-учёт, этап 4: вместо двенадцати таблиц учёта — три.
--   mdf_card_progress      сколько штук детали сделано карточкой (распил, ламинирование);
--   mdf_bath_reservations  сколько свободных распиленных штук детали отложено под ванну;
--   mdf_card_states        закрепление карточки в колонке и запрет пополнения ванны.
-- История, владельцы, поколения принадлежности и карантин не нужны: учёт хранит только текущие итоги, а писатель
-- один и работает по одному. Правило «отложено не больше, чем свободно» держит расчёт, а не триггеры.
-- Строк «ноль штук» нет: отсутствие строки — единственная запись «ничего».
-- Старые таблицы заполнял только расчёт сравнения (режим 'shadow'), решений людей в них нет, поэтому данные не
-- переносятся: следующий прогон сравнения строит их заново.
-- Режим учёта, его строка и обе функции ограждения остаются как есть. Внешних ключей на живые таблицы ERP нет по
-- той же причине, что и в 315. Имена без схемы: тесты ставят файл в свою временную схему.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- 1. Предусловия. FOR UPDATE ждёт допущенного писателя (он держит строку FOR SHARE) и не даёт сменить режим до конца.
DO $$
DECLARE
  m text;
  opened timestamptz;
BEGIN
  SELECT mode, write_opened_at INTO m, opened FROM mdf_ledger_mode WHERE singleton FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MDF_LEDGER_MIGRATION_324_MODE_ROW_MISSING: нет строки режима учёта, миграция 315 установлена не полностью'
      USING ERRCODE = '55000';
  END IF;
  -- Открытая запись проверяется первой: это состояние не исправить сменой режима.
  IF opened IS NOT NULL THEN
    RAISE EXCEPTION 'MDF_LEDGER_MIGRATION_324_WRITES_OPENED: запись учёта уже открывалась, в таблицах могут быть решения людей'
      USING ERRCODE = '55000';
  END IF;
  IF m <> 'legacy' THEN
    RAISE EXCEPTION 'MDF_LEDGER_MIGRATION_324_MODE_NOT_LEGACY: режим учёта «%», а нужен «legacy»: выключите сравнение и дождитесь конца его прогона', m
      USING ERRCODE = '55000';
  END IF;
END $$;

-- 2. Одна команда без CASCADE: таблицы ссылаются друг на друга, а неизвестная внешняя зависимость остановит миграцию.
--    mdf_bath_reservations здесь только ради повторного запуска файла.
DROP TABLE IF EXISTS
  mdf_ledger_detail_owners,
  mdf_card_membership,
  mdf_card_progress,
  mdf_card_evidence,
  mdf_signal_observations,
  mdf_supply_allocations,
  mdf_reattribution_ops,
  mdf_card_states,
  mdf_card_hold_episodes,
  mdf_card_hold_reasons,
  mdf_work_items,
  mdf_quarantine,
  mdf_bath_reservations;

-- 3. Функции триггеров снятых таблиц.
DROP FUNCTION IF EXISTS mdf_ledger_forbid_change();
DROP FUNCTION IF EXISTS mdf_ledger_detail_owner_guard();
DROP FUNCTION IF EXISTS mdf_ledger_detail_owner_deferred_check();
DROP FUNCTION IF EXISTS mdf_ledger_membership_guard();
DROP FUNCTION IF EXISTS mdf_ledger_progress_guard();
DROP FUNCTION IF EXISTS mdf_ledger_reattribution_register();
DROP FUNCTION IF EXISTS mdf_ledger_allocation_guard();
DROP FUNCTION IF EXISTS mdf_ledger_progress_deferred_check();
DROP FUNCTION IF EXISTS mdf_ledger_membership_deferred_check();
DROP FUNCTION IF EXISTS mdf_ledger_reattribution_deferred_check();

-- 4. Таблицы итогов.
-- round_id пуст у обычной работы; NULLS NOT DISTINCT не даёт завести вторую обычную строку того же ключа.
CREATE TABLE mdf_card_progress (
  card_kind  text        NOT NULL CONSTRAINT chk_mdf_card_progress_card_kind CHECK (card_kind IN ('packet', 'bazisCutSet', 'bath')),
  card_id    text        NOT NULL CONSTRAINT chk_mdf_card_progress_card_id CHECK (length(card_id) BETWEEN 1 AND 200),
  detail_id  bigint      NOT NULL,
  kind       text        NOT NULL CONSTRAINT chk_mdf_card_progress_kind CHECK (kind IN ('cut', 'cut_whole_order', 'cut_rework', 'laminated')),
  round_id   bigint,
  qty        integer     NOT NULL CONSTRAINT chk_mdf_card_progress_qty CHECK (qty > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_mdf_card_progress UNIQUE NULLS NOT DISTINCT (card_kind, card_id, detail_id, kind, round_id),
  CONSTRAINT chk_mdf_card_progress_whole_order CHECK (kind <> 'cut_whole_order' OR (card_kind = 'packet' AND round_id IS NULL)),
  CONSTRAINT chk_mdf_card_progress_rework CHECK (kind <> 'cut_rework' OR card_kind = 'packet'),
  CONSTRAINT chk_mdf_card_progress_laminated CHECK ((kind = 'laminated') = (card_kind = 'bath'))
);
CREATE INDEX idx_mdf_card_progress_detail ON mdf_card_progress (detail_id);

CREATE TABLE mdf_bath_reservations (
  bath_cut_result_id bigint      NOT NULL,
  detail_id          bigint      NOT NULL,
  qty                integer     NOT NULL CONSTRAINT chk_mdf_bath_reservations_qty CHECK (qty > 0),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mdf_bath_reservations_pkey PRIMARY KEY (bath_cut_result_id, detail_id)
);
CREATE INDEX idx_mdf_bath_reservations_detail ON mdf_bath_reservations (detail_id);

-- held_round_ids — незакрытые круги «Переделки», из-за которых карточка удержана в held_column.
CREATE TABLE mdf_card_states (
  card_kind      text        NOT NULL CONSTRAINT chk_mdf_card_states_card_kind CHECK (card_kind IN ('packet', 'bazisCutSet', 'bath')),
  card_id        text        NOT NULL CONSTRAINT chk_mdf_card_states_card_id CHECK (length(card_id) BETWEEN 1 AND 200),
  version        bigint      NOT NULL DEFAULT 1 CONSTRAINT chk_mdf_card_states_version CHECK (version > 0),
  held_column    text,
  held_round_ids bigint[]    NOT NULL DEFAULT '{}',
  no_refill      boolean     NOT NULL DEFAULT false,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mdf_card_states_pkey PRIMARY KEY (card_kind, card_id),
  CONSTRAINT chk_mdf_card_states_held_column CHECK (held_column IS NULL
    OR (card_kind = 'bath' AND held_column IN ('baths', 'baths_ready', 'baths_laminated', 'completed_baths'))
    OR (card_kind <> 'bath' AND held_column IN ('parsed', 'completed', 'completed_laminated'))),
  CONSTRAINT chk_mdf_card_states_held CHECK ((held_column IS NULL) = (cardinality(held_round_ids) = 0)),
  CONSTRAINT chk_mdf_card_states_no_refill CHECK (NOT no_refill OR card_kind = 'bath')
);

-- Ограждение записи режимом — функцией из 315, у неё фиксированный search_path.
CREATE TRIGGER mdf_ledger_write_guard BEFORE INSERT OR UPDATE OR DELETE ON mdf_card_progress
  FOR EACH STATEMENT EXECUTE FUNCTION mdf_ledger_write_guard();
CREATE TRIGGER mdf_ledger_truncate_guard BEFORE TRUNCATE ON mdf_card_progress
  FOR EACH STATEMENT EXECUTE FUNCTION mdf_ledger_write_guard();
CREATE TRIGGER mdf_ledger_write_guard BEFORE INSERT OR UPDATE OR DELETE ON mdf_bath_reservations
  FOR EACH STATEMENT EXECUTE FUNCTION mdf_ledger_write_guard();
CREATE TRIGGER mdf_ledger_truncate_guard BEFORE TRUNCATE ON mdf_bath_reservations
  FOR EACH STATEMENT EXECUTE FUNCTION mdf_ledger_write_guard();
CREATE TRIGGER mdf_ledger_write_guard BEFORE INSERT OR UPDATE OR DELETE ON mdf_card_states
  FOR EACH STATEMENT EXECUTE FUNCTION mdf_ledger_write_guard();
CREATE TRIGGER mdf_ledger_truncate_guard BEFORE TRUNCATE ON mdf_card_states
  FOR EACH STATEMENT EXECUTE FUNCTION mdf_ledger_write_guard();

-- 5. Данные сравнения (316) описывают снятые строки: прежний отчёт «расхождений нет» к новым таблицам не относится.
--    Ограждение снимается только на эту команду: в 'legacy' оно закрывает таблицу и для миграции.
ALTER TABLE mdf_ledger_shadow_source_state DISABLE TRIGGER USER;
DELETE FROM mdf_ledger_shadow_source_state;
ALTER TABLE mdf_ledger_shadow_source_state ENABLE TRIGGER USER;
-- Расхождения уходят вместе с прогонами (ON DELETE CASCADE).
DELETE FROM mdf_ledger_shadow_runs;

COMMIT;
