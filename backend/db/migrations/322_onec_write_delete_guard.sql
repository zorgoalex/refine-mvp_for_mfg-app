-- 322: клиента и плёнку нельзя удалить, пока идёт их запись в 1С (план spec_erp/plans/1c-agent/2026-12-23-…-c4 §3.6).
-- Удаление идёт и мимо backend (Hasura, справочник), а onec_write_intents хранит (entity_type, entity_id) без внешнего
-- ключа: ответ 1С пришёл бы к удалённой записи. Завершённые записи удалению не мешают. Additive, rerun-safe.
-- Откат: DROP TRIGGER на обеих таблицах; прежний backend триггеры не замечает.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE OR REPLACE FUNCTION public.onec_write_delete_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target bigint := (to_jsonb(OLD) ->> TG_ARGV[1])::bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM public.onec_write_intents
              WHERE entity_type = TG_ARGV[0] AND entity_id = target
                AND state IN ('in_flight', 'outcome_unknown', 'needs_reconciliation')) THEN
    RAISE EXCEPTION 'Идёт создание этой записи в 1С: удалить её можно после ответа 1С или после «Разрешить»'
      USING ERRCODE = '23503', CONSTRAINT = 'onec_write_delete_guard';
  END IF;
  RETURN OLD;
END $$;

DROP TRIGGER IF EXISTS trg_clients_onec_write_delete_guard ON public.clients;
CREATE TRIGGER trg_clients_onec_write_delete_guard
  BEFORE DELETE ON public.clients FOR EACH ROW EXECUTE FUNCTION public.onec_write_delete_guard('client', 'client_id');

DROP TRIGGER IF EXISTS trg_films_onec_write_delete_guard ON public.films;
CREATE TRIGGER trg_films_onec_write_delete_guard
  BEFORE DELETE ON public.films FOR EACH ROW EXECUTE FUNCTION public.onec_write_delete_guard('film', 'film_id');

COMMIT;
