-- МДФ-учёт, этап 2: таблицы учёта работы карточек и распределения распила по ваннам (план
-- spec mdf-ledger stage 2, ред. 4). Только новые объекты; ни один действующий писатель их не трогает.
-- Режим учёта начинается с 'legacy': в этом режиме таблицы учёта закрыты на запись для всех.
-- Писать в них смогут только будущие пути с явным флагом транзакции:
--   реконструктор сравнения (режим 'shadow'), команды (режим 'active'), начальное заполнение (seed).
-- Таблицы не ссылаются внешними ключами на живые таблицы ERP (заказы, детали, пакеты, раскрой): проверки таких ключей
-- брали бы блокировки строк действующих писателей. Внутренние ключи между таблицами учёта — есть.
-- Additive, rerun-safe, unqualified names (tests apply it inside a disposable schema). Every function gets a fixed
-- search_path at the end of this file: its installation schema, then pg_catalog, then pg_temp — neither a caller's
-- search_path nor a same-named temporary table can redirect its lookups.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- 1. Режим учёта (singleton). Неизвестный или отсутствующий режим читатели трактуют как 'read_only' (fail-closed).
CREATE TABLE IF NOT EXISTS mdf_ledger_mode (
  singleton       boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  mode            text NOT NULL DEFAULT 'legacy' CHECK (mode IN ('legacy', 'shadow', 'active', 'read_only')),
  impl_version    integer NOT NULL DEFAULT 2 CHECK (impl_version >= 1),
  write_opened_at timestamptz NULL,
  version         bigint NOT NULL DEFAULT 1,
  changed_at      timestamptz NOT NULL DEFAULT now(),
  changed_by      bigint NULL
);
INSERT INTO mdf_ledger_mode (singleton) VALUES (true) ON CONFLICT (singleton) DO NOTHING;

CREATE OR REPLACE FUNCTION mdf_ledger_mode_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'MDF_LEDGER_MODE_IMMUTABLE' USING ERRCODE = '55000';
  END IF;
  -- Вставка — только исходная строка: 'legacy', запись не открыта, реализация этапа 2.
  IF TG_OP = 'INSERT' THEN
    IF NEW.mode <> 'legacy' OR NEW.write_opened_at IS NOT NULL OR NEW.impl_version <> 2 THEN
      RAISE EXCEPTION 'MDF_LEDGER_MODE_BOOTSTRAP_ONLY' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;
  -- Этап 2: 'active' и открытие записи не реализованы. Миграция этапа 6 заменит эту функцию (по impl_version).
  IF NEW.mode = 'active' OR NEW.write_opened_at IS NOT NULL OR NEW.impl_version IS DISTINCT FROM OLD.impl_version THEN
    RAISE EXCEPTION 'MDF_LEDGER_ACTIVE_NOT_IMPLEMENTED' USING ERRCODE = '55000';
  END IF;
  IF OLD.write_opened_at IS NOT NULL AND NEW.write_opened_at IS DISTINCT FROM OLD.write_opened_at THEN
    RAISE EXCEPTION 'MDF_LEDGER_WRITE_OPENED_IMMUTABLE' USING ERRCODE = '55000';
  END IF;
  -- После открытия записи в 'active' возврат в 'legacy'/'shadow' запрещён: только 'read_only' и исправление вперёд.
  IF OLD.write_opened_at IS NOT NULL AND NEW.mode IN ('legacy', 'shadow') THEN
    RAISE EXCEPTION 'MDF_LEDGER_ROLLBACK_AFTER_WRITE_OPENED' USING ERRCODE = '55000';
  END IF;
  NEW.version := OLD.version + 1;
  NEW.changed_at := now();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS mdf_ledger_mode_guard ON mdf_ledger_mode;
CREATE TRIGGER mdf_ledger_mode_guard BEFORE INSERT OR UPDATE OR DELETE ON mdf_ledger_mode
  FOR EACH ROW EXECUTE FUNCTION mdf_ledger_mode_guard();
DROP TRIGGER IF EXISTS mdf_ledger_mode_truncate_guard ON mdf_ledger_mode;
CREATE TRIGGER mdf_ledger_mode_truncate_guard BEFORE TRUNCATE ON mdf_ledger_mode
  FOR EACH STATEMENT EXECUTE FUNCTION mdf_ledger_mode_guard();

-- Запись в таблицы учёта: только с флагом транзакции, согласованным с режимом.
--   set_config('mdf_ledger.writer', 'reconstructor' | 'command' | 'seed', true)
CREATE OR REPLACE FUNCTION mdf_ledger_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  m text;
  opened timestamptz;
  w text := coalesce(current_setting('mdf_ledger.writer', true), '');
BEGIN
  -- Лимиты поставки считаются свежими запросами под блокировкой строки: только READ COMMITTED.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'MDF_LEDGER_ISOLATION_FORBIDDEN' USING ERRCODE = '55000', DETAIL = current_setting('transaction_isolation');
  END IF;
  -- FOR SHARE: a mode change waits for every admitted writer; a writer that waited re-reads the new mode.
  SELECT mode, write_opened_at INTO m, opened FROM mdf_ledger_mode WHERE singleton FOR SHARE;
  IF TG_OP = 'TRUNCATE' THEN
    IF m = 'shadow' AND w = 'seed' AND opened IS NULL THEN RETURN NULL; END IF;
    RAISE EXCEPTION 'MDF_LEDGER_TRUNCATE_FORBIDDEN' USING ERRCODE = '55000', DETAIL = TG_TABLE_NAME;
  END IF;
  IF (m = 'shadow' AND w IN ('reconstructor', 'seed')) OR (m = 'active' AND w = 'command')
     OR (m = 'active' AND w = 'seed' AND opened IS NULL) THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'MDF_LEDGER_WRITE_FORBIDDEN' USING ERRCODE = '55000',
    DETAIL = format('table=%s mode=%s writer=%s', TG_TABLE_NAME, coalesce(m, 'missing'), w);
END $$;

-- Неизменяемость: таблица целиком или удаление строк.
CREATE OR REPLACE FUNCTION mdf_ledger_forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'MDF_LEDGER_IMMUTABLE' USING ERRCODE = '55000', DETAIL = format('%s %s', TG_OP, TG_TABLE_NAME);
END $$;

-- 1b. Владелец детали — одна строка на деталь, единственный источник владельца для всех её карточек (R3.2).
--     Порядок блокировок везде: владелец детали → принадлежность → строка баланса → распределения.
--     Перенос: сначала UPDATE владельца (op 'transfer'), затем принадлежности и балансы.
CREATE TABLE IF NOT EXISTS mdf_ledger_detail_owners (
  detail_id  bigint PRIMARY KEY,
  order_id   bigint NOT NULL,
  version    bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION mdf_ledger_detail_owner_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'MDF_LEDGER_IMMUTABLE' USING ERRCODE = '55000', DETAIL = 'mdf_ledger_detail_owners delete';
  END IF;
  IF NEW.detail_id IS DISTINCT FROM OLD.detail_id THEN
    RAISE EXCEPTION 'MDF_LEDGER_DETAIL_OWNER_KEY_IMMUTABLE' USING ERRCODE = '55000';
  END IF;
  IF NEW.order_id IS DISTINCT FROM OLD.order_id
     AND coalesce(current_setting('mdf_ledger.op', true), '') <> 'transfer' THEN
    RAISE EXCEPTION 'MDF_LEDGER_OWNER_CHANGE_REQUIRES_TRANSFER' USING ERRCODE = '55000';
  END IF;
  NEW.version := OLD.version + 1;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS mdf_ledger_detail_owner_guard ON mdf_ledger_detail_owners;
CREATE TRIGGER mdf_ledger_detail_owner_guard BEFORE UPDATE OR DELETE ON mdf_ledger_detail_owners
  FOR EACH ROW EXECUTE FUNCTION mdf_ledger_detail_owner_guard();

-- 2. Принадлежность позиции карточке, по поколениям. Позиция — detail_id; заказ — изменяемый атрибут (перенос детали).
--    scope 'position' — обычная строка состава; 'whole_order' — декларация «весь заказ» файла.
CREATE TABLE IF NOT EXISTS mdf_card_membership (
  card_kind             text NOT NULL CHECK (card_kind IN ('packet', 'bazisCutSet', 'bath', 'order')),
  card_id               text NOT NULL CHECK (char_length(card_id) BETWEEN 1 AND 200),
  -- Владелец детали обязателен: сброс одной таблицы владельцев без принадлежностей невозможен.
  detail_id             bigint NOT NULL CONSTRAINT mdf_ledger_membership_detail_owner_fk REFERENCES mdf_ledger_detail_owners (detail_id),
  scope                 text NOT NULL CHECK (scope IN ('position', 'whole_order')),
  membership_generation integer NOT NULL CHECK (membership_generation >= 1),
  order_id              bigint NOT NULL,
  balance_generation    integer NOT NULL DEFAULT 1 CHECK (balance_generation >= 1),
  is_rework             boolean NOT NULL DEFAULT false,
  opened_at             timestamptz NOT NULL DEFAULT now(),
  closed_at             timestamptz NULL,
  close_reason          text NULL,
  PRIMARY KEY (card_kind, card_id, detail_id, scope, membership_generation),
  CHECK ((closed_at IS NULL) = (close_reason IS NULL))
);
-- Установка, начатая ранней ревизией без этой связи, получает её здесь (CREATE TABLE IF NOT EXISTS её не добавит).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mdf_ledger_membership_detail_owner_fk'
                  AND conrelid = 'mdf_card_membership'::regclass) THEN
    ALTER TABLE mdf_card_membership ADD CONSTRAINT mdf_ledger_membership_detail_owner_fk
      FOREIGN KEY (detail_id) REFERENCES mdf_ledger_detail_owners (detail_id);
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS uq_mdf_ledger_membership_open
  ON mdf_card_membership (card_kind, card_id, detail_id, scope) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_mdf_ledger_membership_detail ON mdf_card_membership (detail_id);

CREATE OR REPLACE FUNCTION mdf_ledger_membership_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner bigint;
BEGIN
  -- Новая принадлежность: владелец детали устанавливается первой карточкой (одновременная вторая ждёт её по
  -- первичному ключу) и держится FOR SHARE до конца транзакции; принадлежность другого владельца — ошибка.
  IF TG_OP = 'INSERT' THEN
    INSERT INTO mdf_ledger_detail_owners (detail_id, order_id) VALUES (NEW.detail_id, NEW.order_id)
      ON CONFLICT (detail_id) DO NOTHING;
    SELECT order_id INTO owner FROM mdf_ledger_detail_owners WHERE detail_id = NEW.detail_id FOR SHARE;
    IF owner IS DISTINCT FROM NEW.order_id THEN
      RAISE EXCEPTION 'MDF_LEDGER_DETAIL_OWNER_MISMATCH' USING ERRCODE = '23514',
        DETAIL = format('detail=%s owner=%s membership=%s', NEW.detail_id, owner, NEW.order_id);
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'MDF_LEDGER_IMMUTABLE' USING ERRCODE = '55000', DETAIL = 'mdf_card_membership delete';
  END IF;
  IF (NEW.card_kind, NEW.card_id, NEW.detail_id, NEW.scope, NEW.membership_generation, NEW.is_rework, NEW.opened_at)
     IS DISTINCT FROM (OLD.card_kind, OLD.card_id, OLD.detail_id, OLD.scope, OLD.membership_generation, OLD.is_rework, OLD.opened_at) THEN
    RAISE EXCEPTION 'MDF_LEDGER_MEMBERSHIP_KEY_IMMUTABLE' USING ERRCODE = '55000';
  END IF;
  -- Закрытое поколение — история: не меняется ничего (ни закрытие, ни владелец, ни поколение баланса).
  IF OLD.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'MDF_LEDGER_MEMBERSHIP_CLOSED' USING ERRCODE = '55000';
  END IF;
  IF NEW.balance_generation < OLD.balance_generation THEN
    RAISE EXCEPTION 'MDF_LEDGER_BALANCE_GENERATION_BACKWARDS' USING ERRCODE = '55000';
  END IF;
  IF NEW.order_id IS DISTINCT FROM OLD.order_id
     AND coalesce(current_setting('mdf_ledger.op', true), '') <> 'transfer' THEN
    RAISE EXCEPTION 'MDF_LEDGER_OWNER_CHANGE_REQUIRES_TRANSFER' USING ERRCODE = '55000';
  END IF;
  IF NEW.order_id IS DISTINCT FROM OLD.order_id THEN
    -- «Весь заказ» и строка заказа не переносятся: их закрывают / пересчитывают (R3.2).
    IF NEW.scope = 'whole_order' OR NEW.card_kind = 'order' THEN
      RAISE EXCEPTION 'MDF_LEDGER_TRANSFER_SCOPE' USING ERRCODE = '55000';
    END IF;
    SELECT order_id INTO owner FROM mdf_ledger_detail_owners WHERE detail_id = NEW.detail_id FOR SHARE;
    IF owner IS DISTINCT FROM NEW.order_id THEN
      RAISE EXCEPTION 'MDF_LEDGER_TRANSFER_OWNER_FIRST' USING ERRCODE = '55000';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS mdf_ledger_membership_guard ON mdf_card_membership;
CREATE TRIGGER mdf_ledger_membership_guard BEFORE INSERT OR UPDATE OR DELETE ON mdf_card_membership
  FOR EACH ROW EXECUTE FUNCTION mdf_ledger_membership_guard();

-- 3. Баланс работы: карточка × позиция × поколение принадлежности × этап × круг.
--    round_id NULL — обычная работа; не NULL — приращение работы по позиции открытого круга «Переделки».
CREATE TABLE IF NOT EXISTS mdf_card_progress (
  progress_id           bigserial PRIMARY KEY,
  card_kind             text NOT NULL,
  card_id               text NOT NULL,
  detail_id             bigint NOT NULL,
  scope                 text NOT NULL,
  membership_generation integer NOT NULL,
  order_id              bigint NOT NULL,
  stage                 text NOT NULL CHECK (stage IN ('cut', 'laminated', 'whole_order')),
  round_id              bigint NULL,
  is_rework             boolean NOT NULL DEFAULT false,
  done_qty              integer NOT NULL DEFAULT 0 CHECK (done_qty >= 0),
  version               bigint NOT NULL DEFAULT 1,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (progress_id, detail_id),
  FOREIGN KEY (card_kind, card_id, detail_id, scope, membership_generation)
    REFERENCES mdf_card_membership (card_kind, card_id, detail_id, scope, membership_generation),
  CHECK ((stage = 'whole_order') = (scope = 'whole_order'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_mdf_ledger_progress_ordinary
  ON mdf_card_progress (card_kind, card_id, detail_id, scope, membership_generation, stage, is_rework)
  WHERE round_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_mdf_ledger_progress_round
  ON mdf_card_progress (card_kind, card_id, detail_id, scope, membership_generation, stage, is_rework, round_id)
  WHERE round_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_mdf_ledger_progress_position ON mdf_card_progress (order_id, detail_id);

CREATE OR REPLACE FUNCTION mdf_ledger_progress_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner bigint; detail_owner bigint; member_rework boolean; member_closed boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'MDF_LEDGER_IMMUTABLE' USING ERRCODE = '55000', DETAIL = 'mdf_card_progress delete';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.progress_id, NEW.card_kind, NEW.card_id, NEW.detail_id, NEW.scope, NEW.membership_generation,
        NEW.stage, NEW.round_id, NEW.is_rework, NEW.created_at)
       IS DISTINCT FROM (OLD.progress_id, OLD.card_kind, OLD.card_id, OLD.detail_id, OLD.scope, OLD.membership_generation,
        OLD.stage, OLD.round_id, OLD.is_rework, OLD.created_at) THEN
      RAISE EXCEPTION 'MDF_LEDGER_PROGRESS_KEY_IMMUTABLE' USING ERRCODE = '55000';
    END IF;
    IF NEW.order_id IS DISTINCT FROM OLD.order_id
       AND coalesce(current_setting('mdf_ledger.op', true), '') <> 'transfer' THEN
      RAISE EXCEPTION 'MDF_LEDGER_OWNER_CHANGE_REQUIRES_TRANSFER' USING ERRCODE = '55000';
    END IF;
    -- Перенос детали (R3.2): только без живых обязательств по балансу.
    IF NEW.order_id IS DISTINCT FROM OLD.order_id AND EXISTS (
         SELECT 1 FROM mdf_supply_allocations WHERE progress_id = NEW.progress_id AND state <> 'released') THEN
      RAISE EXCEPTION 'MDF_LEDGER_TRANSFER_WITH_LIVE_ALLOCATIONS' USING ERRCODE = '55000';
    END IF;
    NEW.version := OLD.version + 1;
    NEW.updated_at := now();
  END IF;
  -- Порядок блокировок: владелец детали, затем принадлежность (FOR SHARE: перенос и закрытие ждут эту транзакцию).
  SELECT order_id INTO detail_owner FROM mdf_ledger_detail_owners WHERE detail_id = NEW.detail_id FOR SHARE;
  SELECT order_id, is_rework, closed_at IS NOT NULL INTO owner, member_rework, member_closed FROM mdf_card_membership
   WHERE (card_kind, card_id, detail_id, scope, membership_generation)
       = (NEW.card_kind, NEW.card_id, NEW.detail_id, NEW.scope, NEW.membership_generation)
   FOR SHARE;
  -- Закрытое поколение — история: его балансы не создаются и не меняются (R2.4).
  IF member_closed THEN
    RAISE EXCEPTION 'MDF_LEDGER_MEMBERSHIP_CLOSED' USING ERRCODE = '55000', DETAIL = 'mdf_card_progress';
  END IF;
  IF owner IS DISTINCT FROM NEW.order_id THEN
    RAISE EXCEPTION 'MDF_LEDGER_PROGRESS_OWNER_MISMATCH' USING ERRCODE = '23514';
  END IF;
  -- Устаревшая запись после переноса детали: работа карточек и поставка «весь заказ» — только у текущего владельца
  -- детали (строку прежнего владельца можно лишь обнулить).
  IF NEW.order_id IS DISTINCT FROM detail_owner AND (NEW.scope = 'position' AND NEW.card_kind <> 'order'
       OR (NEW.card_kind = 'order' AND NEW.done_qty > 0)) THEN
    RAISE EXCEPTION 'MDF_LEDGER_PROGRESS_NOT_DETAIL_OWNER' USING ERRCODE = '23514',
      DETAIL = format('detail=%s owner=%s row=%s', NEW.detail_id, detail_owner, NEW.order_id);
  END IF;
  -- Учётный режим строки = режим поколения принадлежности (файл «переделка» не снабжает обычную работу).
  IF member_rework IS DISTINCT FROM NEW.is_rework THEN
    RAISE EXCEPTION 'MDF_LEDGER_PROGRESS_REWORK_MISMATCH' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS mdf_ledger_progress_guard ON mdf_card_progress;
CREATE TRIGGER mdf_ledger_progress_guard BEFORE INSERT OR UPDATE OR DELETE ON mdf_card_progress
  FOR EACH ROW EXECUTE FUNCTION mdf_ledger_progress_guard();

-- 4. Доказательства: только добавление.
CREATE TABLE IF NOT EXISTS mdf_card_evidence (
  evidence_id         bigserial PRIMARY KEY,
  progress_id         bigint NOT NULL REFERENCES mdf_card_progress (progress_id),
  origin_key          text NOT NULL CHECK (char_length(origin_key) BETWEEN 1 AND 300),
  kind                text NOT NULL CHECK (kind IN ('cnc_signal', 'cnc_completion', 'manual_confirm', 'reconfirm',
                        'bazis_confirm', 'whole_order_confirm', 'lamination_confirm', 'revoke', 'seed',
                        'transfer_out', 'transfer_in', 'owner_transferred')),
  asserted_qty        integer NOT NULL CHECK (asserted_qty >= 0),
  balance_generation  integer NOT NULL CHECK (balance_generation >= 1),
  round_id            bigint NULL,
  recorded_order_id   bigint NOT NULL,
  previous_order_id   bigint NULL,
  bound_source_version text NULL,
  bound_composition   jsonb NULL,
  matching            text NULL CHECK (matching IN ('explicit', 'computed')),
  actor_user_id       bigint NULL,
  system_reason       text NULL,
  request_id          text NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (origin_key, progress_id),
  CHECK ((kind = 'owner_transferred') = (previous_order_id IS NOT NULL)),
  CHECK (actor_user_id IS NOT NULL OR system_reason IS NOT NULL)
);
DROP TRIGGER IF EXISTS mdf_ledger_evidence_immutable ON mdf_card_evidence;
CREATE TRIGGER mdf_ledger_evidence_immutable BEFORE UPDATE OR DELETE ON mdf_card_evidence
  FOR EACH ROW EXECUTE FUNCTION mdf_ledger_forbid_change();

-- 5. Наблюдения 👍: снимок версии и состава на момент регистрации, по позиции. Только добавление.
CREATE TABLE IF NOT EXISTS mdf_signal_observations (
  observation_key       text NOT NULL CHECK (char_length(observation_key) BETWEEN 1 AND 300),
  stage                 text NOT NULL CHECK (stage IN ('cut', 'whole_order')),
  detail_id             bigint NOT NULL,
  order_id              bigint NOT NULL,
  packet_id             text NOT NULL,
  observed_source_version text NULL,
  observed_qty          integer NOT NULL CHECK (observed_qty >= 0),
  membership_generation integer NULL,
  balance_generation    integer NULL,
  round_id              bigint NULL,
  packet_rework         boolean NOT NULL,
  captured_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (observation_key, stage, detail_id)
);
DROP TRIGGER IF EXISTS mdf_ledger_observations_immutable ON mdf_signal_observations;
CREATE TRIGGER mdf_ledger_observations_immutable BEFORE UPDATE OR DELETE ON mdf_signal_observations
  FOR EACH ROW EXECUTE FUNCTION mdf_ledger_forbid_change();

-- 6. Распределения распила по ваннам.
CREATE TABLE IF NOT EXISTS mdf_supply_allocations (
  allocation_id       bigserial PRIMARY KEY,
  progress_id         bigint NOT NULL,
  detail_id           bigint NOT NULL,
  order_id            bigint NOT NULL,
  bath_cut_result_id  bigint NOT NULL,
  qty                 integer NOT NULL CHECK (qty >= 1),
  state               text NOT NULL CHECK (state IN ('reserved', 'consumed', 'released')),
  cause_key           text NOT NULL CHECK (char_length(cause_key) BETWEEN 1 AND 300),
  version             bigint NOT NULL DEFAULT 1,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (progress_id, detail_id) REFERENCES mdf_card_progress (progress_id, detail_id)
);
CREATE INDEX IF NOT EXISTS idx_mdf_ledger_allocations_progress ON mdf_supply_allocations (progress_id) WHERE state <> 'released';
CREATE INDEX IF NOT EXISTS idx_mdf_ledger_allocations_bath ON mdf_supply_allocations (bath_cut_result_id, detail_id) WHERE state <> 'released';

-- Регистрация пар (ванна, деталь) для переатрибуции списаний: команда записывает исходную сумму до изменений.
CREATE TABLE IF NOT EXISTS mdf_reattribution_ops (
  op_key              text NOT NULL CHECK (char_length(op_key) BETWEEN 1 AND 300),
  bath_cut_result_id  bigint NOT NULL,
  detail_id           bigint NOT NULL,
  consumed_before     integer NOT NULL CHECK (consumed_before >= 0),
  xact_id             bigint NOT NULL DEFAULT txid_current(),
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (op_key, bath_cut_result_id, detail_id)
);
-- Регистрация действует только в своей транзакции, а исходная сумма сверяется с фактом под блокировкой строк пары.
CREATE OR REPLACE FUNCTION mdf_ledger_reattribution_register() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actual integer;
BEGIN
  NEW.xact_id := txid_current();
  -- Порядок как у любого изменения распределения: сначала строки, затем блокировка пары.
  PERFORM 1 FROM mdf_supply_allocations
   WHERE bath_cut_result_id = NEW.bath_cut_result_id AND detail_id = NEW.detail_id AND state <> 'released'
   ORDER BY allocation_id FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtextextended(format('mdf_ledger_pair:%s:%s', NEW.bath_cut_result_id, NEW.detail_id), 0));
  SELECT coalesce(sum(qty), 0) INTO actual FROM mdf_supply_allocations
   WHERE bath_cut_result_id = NEW.bath_cut_result_id AND detail_id = NEW.detail_id AND state = 'consumed';
  IF actual <> NEW.consumed_before THEN
    RAISE EXCEPTION 'MDF_LEDGER_REATTRIBUTION_BASELINE_MISMATCH' USING ERRCODE = '23514',
      DETAIL = format('bath=%s detail=%s declared=%s actual=%s', NEW.bath_cut_result_id, NEW.detail_id, NEW.consumed_before, actual);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS mdf_ledger_reattribution_register ON mdf_reattribution_ops;
CREATE TRIGGER mdf_ledger_reattribution_register BEFORE INSERT ON mdf_reattribution_ops
  FOR EACH ROW EXECUTE FUNCTION mdf_ledger_reattribution_register();
DROP TRIGGER IF EXISTS mdf_ledger_reattribution_immutable ON mdf_reattribution_ops;
CREATE TRIGGER mdf_ledger_reattribution_immutable BEFORE UPDATE OR DELETE ON mdf_reattribution_ops
  FOR EACH ROW EXECUTE FUNCTION mdf_ledger_forbid_change();

CREATE OR REPLACE FUNCTION mdf_ledger_allocation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  op text := coalesce(current_setting('mdf_ledger.op', true), '');
  v_op_key text := coalesce(current_setting('mdf_ledger.op_key', true), '');
  p record;
  k record;
  owner bigint;
  open_membership boolean;
  used integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'MDF_LEDGER_IMMUTABLE' USING ERRCODE = '55000', DETAIL = 'mdf_supply_allocations delete';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.allocation_id, NEW.progress_id, NEW.detail_id, NEW.order_id, NEW.bath_cut_result_id, NEW.qty, NEW.cause_key, NEW.created_at)
       IS DISTINCT FROM (OLD.allocation_id, OLD.progress_id, OLD.detail_id, OLD.order_id, OLD.bath_cut_result_id, OLD.qty, OLD.cause_key, OLD.created_at) THEN
      RAISE EXCEPTION 'MDF_LEDGER_ALLOCATION_KEY_IMMUTABLE' USING ERRCODE = '55000';
    END IF;
    IF OLD.state = 'released' THEN
      RAISE EXCEPTION 'MDF_LEDGER_ALLOCATION_RELEASED_TERMINAL' USING ERRCODE = '55000';
    END IF;
    IF NOT (
         (OLD.state = 'reserved' AND NEW.state = 'released')
      OR (OLD.state = 'reserved' AND NEW.state = 'consumed' AND op = 'lamination_confirm')
      OR (OLD.state = 'consumed' AND NEW.state IN ('reserved', 'released') AND op = 'return')
      OR (OLD.state = 'consumed' AND NEW.state = 'released' AND op = 'reattribute')
      OR (OLD.state = NEW.state)
    ) THEN
      RAISE EXCEPTION 'MDF_LEDGER_ALLOCATION_TRANSITION_FORBIDDEN' USING ERRCODE = '55000',
        DETAIL = format('%s -> %s (op=%s)', OLD.state, NEW.state, op);
    END IF;
    NEW.version := OLD.version + 1;
    NEW.updated_at := now();
  ELSE
    IF NOT (NEW.state = 'reserved' OR (NEW.state = 'consumed' AND op IN ('reattribute', 'seed'))) THEN
      RAISE EXCEPTION 'MDF_LEDGER_ALLOCATION_INSERT_FORBIDDEN' USING ERRCODE = '55000',
        DETAIL = format('state=%s op=%s', NEW.state, op);
    END IF;
  END IF;
  -- Порядок блокировок: (строка распределения) → владелец детали → пара (ванна, деталь) → принадлежность → баланс.
  -- Пара сериализует только изменения СПИСАНИЙ пары (закатка, возврат, переатрибуция, seed): чужое подтверждение не
  -- может «восполнить» потерю в незавершённой переатрибуции. Обычный резерв пару не берёт. Порядок команд между собой
  -- (резерв в одной команде против переатрибуции в другой по той же детали) задаёт этап 4: блокировка заказа первой.
  IF NEW.state = 'released' THEN
    IF TG_OP = 'UPDATE' AND OLD.state = 'consumed' THEN
      PERFORM pg_advisory_xact_lock(hashtextextended(format('mdf_ledger_pair:%s:%s', NEW.bath_cut_result_id, NEW.detail_id), 0));
      IF op = 'reattribute' AND NOT EXISTS (SELECT 1 FROM mdf_reattribution_ops r WHERE r.op_key = v_op_key
           AND r.xact_id = txid_current() AND r.bath_cut_result_id = NEW.bath_cut_result_id AND r.detail_id = NEW.detail_id) THEN
        RAISE EXCEPTION 'MDF_LEDGER_REATTRIBUTION_PAIR_NOT_REGISTERED' USING ERRCODE = '55000';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  SELECT order_id INTO owner FROM mdf_ledger_detail_owners WHERE detail_id = NEW.detail_id FOR SHARE;
  IF owner IS DISTINCT FROM NEW.order_id THEN
    RAISE EXCEPTION 'MDF_LEDGER_ALLOCATION_OWNER_MISMATCH' USING ERRCODE = '23514';
  END IF;
  IF NEW.state = 'consumed' OR (TG_OP = 'UPDATE' AND OLD.state = 'consumed') THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(format('mdf_ledger_pair:%s:%s', NEW.bath_cut_result_id, NEW.detail_id), 0));
  END IF;
  -- Изменение списаний при переатрибуции — только по зарегистрированной паре.
  IF op = 'reattribute' AND (NEW.state = 'consumed' OR (TG_OP = 'UPDATE' AND OLD.state = 'consumed'))
     AND NOT EXISTS (SELECT 1 FROM mdf_reattribution_ops r WHERE r.op_key = v_op_key AND r.xact_id = txid_current()
                      AND r.bath_cut_result_id = NEW.bath_cut_result_id AND r.detail_id = NEW.detail_id) THEN
    RAISE EXCEPTION 'MDF_LEDGER_REATTRIBUTION_PAIR_NOT_REGISTERED' USING ERRCODE = '55000';
  END IF;
  SELECT card_kind, card_id, detail_id, scope, membership_generation INTO k FROM mdf_card_progress WHERE progress_id = NEW.progress_id;
  SELECT closed_at IS NULL INTO open_membership FROM mdf_card_membership
   WHERE (card_kind, card_id, detail_id, scope, membership_generation)
       = (k.card_kind, k.card_id, k.detail_id, k.scope, k.membership_generation)
   FOR SHARE;
  SELECT * INTO p FROM mdf_card_progress WHERE progress_id = NEW.progress_id FOR NO KEY UPDATE;
  IF p.stage <> 'cut' OR p.round_id IS NOT NULL OR p.is_rework THEN
    RAISE EXCEPTION 'MDF_LEDGER_ALLOCATION_SOURCE_NOT_SUPPLY' USING ERRCODE = '55000';
  END IF;
  IF p.order_id IS DISTINCT FROM NEW.order_id THEN
    RAISE EXCEPTION 'MDF_LEDGER_ALLOCATION_OWNER_MISMATCH' USING ERRCODE = '23514';
  END IF;
  IF NOT coalesce(open_membership, false) THEN
    RAISE EXCEPTION 'MDF_LEDGER_ALLOCATION_MEMBERSHIP_CLOSED' USING ERRCODE = '55000';
  END IF;
  SELECT coalesce(sum(qty), 0) INTO used FROM mdf_supply_allocations
   WHERE progress_id = NEW.progress_id AND state <> 'released' AND allocation_id IS DISTINCT FROM NEW.allocation_id;
  IF used + NEW.qty > p.done_qty THEN
    RAISE EXCEPTION 'MDF_LEDGER_SUPPLY_EXCEEDED' USING ERRCODE = '23514',
      DETAIL = format('progress=%s used=%s new=%s done=%s', NEW.progress_id, used, NEW.qty, p.done_qty);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS mdf_ledger_allocation_guard ON mdf_supply_allocations;
CREATE TRIGGER mdf_ledger_allocation_guard BEFORE INSERT OR UPDATE OR DELETE ON mdf_supply_allocations
  FOR EACH ROW EXECUTE FUNCTION mdf_ledger_allocation_guard();

-- К концу транзакции: баланс не меньше выделенного; закрытое поколение принадлежности — без живых распределений;
-- переатрибуция сохранила сумму списаний по каждой зарегистрированной паре.
CREATE OR REPLACE FUNCTION mdf_ledger_progress_deferred_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE used integer; done integer;
BEGIN
  SELECT done_qty INTO done FROM mdf_card_progress WHERE progress_id = NEW.progress_id;
  SELECT coalesce(sum(qty), 0) INTO used FROM mdf_supply_allocations
   WHERE progress_id = NEW.progress_id AND state <> 'released';
  IF used > done THEN
    RAISE EXCEPTION 'MDF_LEDGER_BALANCE_BELOW_ALLOCATED' USING ERRCODE = '23514',
      DETAIL = format('progress=%s done=%s allocated=%s', NEW.progress_id, done, used);
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS mdf_ledger_progress_deferred_check ON mdf_card_progress;
CREATE CONSTRAINT TRIGGER mdf_ledger_progress_deferred_check AFTER UPDATE OF done_qty ON mdf_card_progress
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION mdf_ledger_progress_deferred_check();

CREATE OR REPLACE FUNCTION mdf_ledger_membership_deferred_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cur record;
BEGIN
  SELECT order_id, closed_at INTO cur FROM mdf_card_membership
   WHERE (card_kind, card_id, detail_id, scope, membership_generation)
       = (NEW.card_kind, NEW.card_id, NEW.detail_id, NEW.scope, NEW.membership_generation);
  -- Перенос: к концу транзакции КАЖДАЯ строка баланса этой принадлежности (любой scope) — у её владельца.
  -- Проверка по всей детали — в отложенной проверке владельца детали.
  IF NEW.order_id IS DISTINCT FROM OLD.order_id AND EXISTS (
    SELECT 1 FROM mdf_card_progress p
     WHERE (p.card_kind, p.card_id, p.detail_id, p.scope, p.membership_generation)
         = (NEW.card_kind, NEW.card_id, NEW.detail_id, NEW.scope, NEW.membership_generation)
       AND p.order_id IS DISTINCT FROM cur.order_id) THEN
    RAISE EXCEPTION 'MDF_LEDGER_TRANSFER_INCOMPLETE' USING ERRCODE = '23514';
  END IF;
  IF cur.closed_at IS NOT NULL AND EXISTS (
    SELECT 1 FROM mdf_supply_allocations a JOIN mdf_card_progress p USING (progress_id)
     WHERE (p.card_kind, p.card_id, p.detail_id, p.scope, p.membership_generation)
         = (NEW.card_kind, NEW.card_id, NEW.detail_id, NEW.scope, NEW.membership_generation)
       AND a.state <> 'released') THEN
    RAISE EXCEPTION 'MDF_LEDGER_MEMBERSHIP_CLOSED_WITH_ALLOCATIONS' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS mdf_ledger_membership_deferred_check ON mdf_card_membership;
CREATE CONSTRAINT TRIGGER mdf_ledger_membership_deferred_check AFTER UPDATE OF closed_at, order_id ON mdf_card_membership
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION mdf_ledger_membership_deferred_check();

-- Перенос детали (R3.2), по всей детали: к концу транзакции все открытые позиционные принадлежности, их строки баланса
-- и все живые распределения детали — у нового владельца.
CREATE OR REPLACE FUNCTION mdf_ledger_detail_owner_deferred_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner bigint;
BEGIN
  SELECT order_id INTO owner FROM mdf_ledger_detail_owners WHERE detail_id = NEW.detail_id;
  IF EXISTS (SELECT 1 FROM mdf_card_membership m
              WHERE m.detail_id = NEW.detail_id AND m.scope = 'position' AND m.card_kind <> 'order' AND m.closed_at IS NULL
                AND m.order_id IS DISTINCT FROM owner)
     OR EXISTS (SELECT 1 FROM mdf_card_progress p JOIN mdf_card_membership m
                  USING (card_kind, card_id, detail_id, scope, membership_generation)
              WHERE p.detail_id = NEW.detail_id AND m.scope = 'position' AND m.card_kind <> 'order' AND m.closed_at IS NULL
                AND p.order_id IS DISTINCT FROM owner)
     OR EXISTS (SELECT 1 FROM mdf_supply_allocations a
              WHERE a.detail_id = NEW.detail_id AND a.state <> 'released' AND a.order_id IS DISTINCT FROM owner)
     -- «Весь заказ» прежнего владельца: его декларации по детали закрыты, его строка поставки по детали — 0 (R3.2).
     OR EXISTS (SELECT 1 FROM mdf_card_membership m
              WHERE m.detail_id = NEW.detail_id AND m.scope = 'whole_order' AND m.closed_at IS NULL
                AND m.order_id IS DISTINCT FROM owner)
     OR EXISTS (SELECT 1 FROM mdf_card_progress p JOIN mdf_card_membership m
                  USING (card_kind, card_id, detail_id, scope, membership_generation)
              WHERE p.detail_id = NEW.detail_id AND p.card_kind = 'order' AND m.closed_at IS NULL AND p.done_qty > 0
                AND p.order_id IS DISTINCT FROM owner) THEN
    RAISE EXCEPTION 'MDF_LEDGER_TRANSFER_INCOMPLETE' USING ERRCODE = '23514', DETAIL = format('detail=%s', NEW.detail_id);
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS mdf_ledger_detail_owner_deferred_check ON mdf_ledger_detail_owners;
CREATE CONSTRAINT TRIGGER mdf_ledger_detail_owner_deferred_check AFTER UPDATE OF order_id ON mdf_ledger_detail_owners
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION mdf_ledger_detail_owner_deferred_check();

-- Сохранение суммы списаний по паре, зарегистрированной в ЭТОЙ транзакции. Срабатывает и от регистрации, и от
-- каждого изменения распределений пары: досрочная проверка (SET CONSTRAINTS ... IMMEDIATE) не «гасит» последующие.
CREATE OR REPLACE FUNCTION mdf_ledger_reattribution_deferred_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE now_consumed integer; reg record;
BEGIN
  FOR reg IN SELECT consumed_before FROM mdf_reattribution_ops
              WHERE xact_id = txid_current() AND bath_cut_result_id = NEW.bath_cut_result_id AND detail_id = NEW.detail_id LOOP
    SELECT coalesce(sum(qty), 0) INTO now_consumed FROM mdf_supply_allocations
     WHERE bath_cut_result_id = NEW.bath_cut_result_id AND detail_id = NEW.detail_id AND state = 'consumed';
    IF now_consumed <> reg.consumed_before THEN
      RAISE EXCEPTION 'MDF_LEDGER_REATTRIBUTION_CHANGED_CONSUMED' USING ERRCODE = '23514',
        DETAIL = format('bath=%s detail=%s before=%s after=%s', NEW.bath_cut_result_id, NEW.detail_id, reg.consumed_before, now_consumed);
    END IF;
  END LOOP;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS mdf_ledger_reattribution_deferred_check ON mdf_reattribution_ops;
CREATE CONSTRAINT TRIGGER mdf_ledger_reattribution_deferred_check AFTER INSERT ON mdf_reattribution_ops
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION mdf_ledger_reattribution_deferred_check();
DROP TRIGGER IF EXISTS mdf_ledger_allocation_conservation_check ON mdf_supply_allocations;
CREATE CONSTRAINT TRIGGER mdf_ledger_allocation_conservation_check AFTER INSERT OR UPDATE ON mdf_supply_allocations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION mdf_ledger_reattribution_deferred_check();

-- 7. Состояние карточек.
CREATE TABLE IF NOT EXISTS mdf_card_states (
  card_kind            text NOT NULL CHECK (card_kind IN ('packet', 'bazisCutSet', 'bath', 'order')),
  card_id              text NOT NULL CHECK (char_length(card_id) BETWEEN 1 AND 200),
  manual_column        text NULL,
  auto_reserve_blocked boolean NOT NULL DEFAULT false,
  version              bigint NOT NULL DEFAULT 1,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (card_kind, card_id),
  -- Только продвигающие колонки своего вида карточки; у карточки заказа ручной колонки нет.
  CHECK (manual_column IS NULL
    OR (card_kind IN ('packet', 'bazisCutSet') AND manual_column IN ('completed', 'completed_laminated'))
    OR (card_kind = 'bath' AND manual_column IN ('baths_ready', 'baths_laminated', 'completed_baths')))
);

-- 8. Эпизоды заморозки карточек («Переделка»).
CREATE TABLE IF NOT EXISTS mdf_card_hold_episodes (
  episode_id          bigserial PRIMARY KEY,
  card_kind           text NOT NULL CHECK (card_kind IN ('packet', 'bazisCutSet', 'bath')),
  card_id             text NOT NULL CHECK (char_length(card_id) BETWEEN 1 AND 200),
  held_column         text NOT NULL,
  held_manual_column  text NULL,
  basis_json          jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(basis_json) = 'object'),
  CHECK (CASE WHEN card_kind = 'bath'
    THEN held_column IN ('baths', 'baths_ready', 'baths_laminated', 'completed_baths')
      AND (held_manual_column IS NULL OR held_manual_column IN ('baths', 'baths_ready', 'baths_laminated', 'completed_baths'))
    ELSE held_column IN ('parsed', 'completed', 'completed_laminated')
      AND (held_manual_column IS NULL OR held_manual_column IN ('parsed', 'completed', 'completed_laminated')) END),
  started_at          timestamptz NOT NULL DEFAULT now(),
  start_request_id    text NULL,
  ended_at            timestamptz NULL,
  end_reason          text NULL,
  CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_mdf_ledger_hold_open ON mdf_card_hold_episodes (card_kind, card_id) WHERE ended_at IS NULL;
CREATE TABLE IF NOT EXISTS mdf_card_hold_reasons (
  episode_id bigint NOT NULL REFERENCES mdf_card_hold_episodes (episode_id),
  order_id   bigint NOT NULL,
  round_id   bigint NOT NULL,
  detail_id  bigint NOT NULL,
  added_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (episode_id, round_id, detail_id)
);

-- 9. Очередь снятия заморозки после закрытия круга (триггер 276 в чужих транзакциях; вставка — этап 4).
CREATE TABLE IF NOT EXISTS mdf_work_items (
  work_item_id    bigserial PRIMARY KEY,
  kind            text NOT NULL CHECK (kind IN ('round_release')),
  key             text NOT NULL CHECK (char_length(key) BETWEEN 1 AND 300),
  generation      integer NOT NULL DEFAULT 1 CHECK (generation >= 1),
  created_at      timestamptz NOT NULL DEFAULT now(),
  attempts        integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error      text NULL,
  processed_at    timestamptz NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_mdf_ledger_work_items_pending ON mdf_work_items (kind, key) WHERE processed_at IS NULL;

-- 10. Карантин позиций.
CREATE TABLE IF NOT EXISTS mdf_quarantine (
  quarantine_id         bigserial PRIMARY KEY,
  order_id              bigint NOT NULL,
  detail_id             bigint NOT NULL,
  reason                text NOT NULL CHECK (reason IN ('unattributed_lamination', 'disputed_history', 'reopened_without_proof')),
  card_kind             text NULL,
  card_id               text NULL,
  membership_generation integer NULL,
  detected_at           timestamptz NOT NULL DEFAULT now(),
  resolved_at           timestamptz NULL,
  resolved_by           bigint NULL,
  note                  text NULL,
  CHECK ((card_kind IS NULL) = (card_id IS NULL)),
  CHECK (membership_generation IS NULL OR card_kind IS NOT NULL),
  CHECK ((resolved_at IS NULL) = (resolved_by IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_mdf_ledger_quarantine_open ON mdf_quarantine
  (detail_id, reason, coalesce(card_kind, ''), coalesce(card_id, ''), coalesce(membership_generation, -1))
  WHERE resolved_at IS NULL;

-- Ограждение записи режимом — на все таблицы учёта (кроме самого режима).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['mdf_ledger_detail_owners', 'mdf_card_membership', 'mdf_card_progress', 'mdf_card_evidence', 'mdf_signal_observations',
    'mdf_supply_allocations', 'mdf_reattribution_ops', 'mdf_card_states', 'mdf_card_hold_episodes',
    'mdf_card_hold_reasons', 'mdf_work_items', 'mdf_quarantine']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS mdf_ledger_write_guard ON %I', t);
    EXECUTE format('CREATE TRIGGER mdf_ledger_write_guard BEFORE INSERT OR UPDATE OR DELETE ON %I '
      || 'FOR EACH STATEMENT EXECUTE FUNCTION mdf_ledger_write_guard()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS mdf_ledger_truncate_guard ON %I', t);
    EXECUTE format('CREATE TRIGGER mdf_ledger_truncate_guard BEFORE TRUNCATE ON %I '
      || 'FOR EACH STATEMENT EXECUTE FUNCTION mdf_ledger_write_guard()', t);
  END LOOP;
END $$;

-- Фиксированный search_path всех функций учёта: схема установки, pg_catalog, pg_temp — последним.
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['mdf_ledger_mode_guard', 'mdf_ledger_write_guard', 'mdf_ledger_forbid_change',
    'mdf_ledger_detail_owner_guard', 'mdf_ledger_detail_owner_deferred_check', 'mdf_ledger_membership_guard',
    'mdf_ledger_progress_guard', 'mdf_ledger_reattribution_register', 'mdf_ledger_allocation_guard',
    'mdf_ledger_progress_deferred_check', 'mdf_ledger_membership_deferred_check', 'mdf_ledger_reattribution_deferred_check']
  LOOP
    EXECUTE format('ALTER FUNCTION %I.%I() SET search_path = %I, pg_catalog, pg_temp', current_schema(), f, current_schema());
  END LOOP;
END $$;

COMMIT;
