-- Откат миграции 326: конструктор Базис-проекта снова обязателен.
-- Сначала проверка, потом снятие защиты: пока есть хотя бы одна карточка без конструктора, схема не меняется
-- (триггер остаётся, колонка остаётся nullable) — откат отклоняется с числом таких карточек.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

LOCK TABLE public.doweling_orders IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  v_without bigint;
BEGIN
  SELECT count(*) INTO v_without FROM public.doweling_orders WHERE design_engineer_id IS NULL;
  IF v_without > 0 THEN
    RAISE EXCEPTION 'Откат 326 отклонён: Базис-проектов без конструктора — %. Укажите конструкторов и повторите.', v_without;
  END IF;
END $$;

ALTER TABLE public.doweling_orders
  ALTER COLUMN design_engineer_id SET NOT NULL;

DROP TRIGGER IF EXISTS trg_doweling_orders_keep_design_engineer ON public.doweling_orders;
DROP FUNCTION IF EXISTS public.doweling_orders_keep_design_engineer();

COMMENT ON COLUMN public.doweling_orders.design_engineer_id IS NULL;

COMMIT;
