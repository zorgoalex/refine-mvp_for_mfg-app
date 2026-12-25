-- Карточка Базис-проекта без конструктора: XML «Экспорт фасадов» не несёт разработчика, карточка создаётся при
-- импорте, конструктора указывают позже. Заданного конструктора убрать нельзя — это правило держит база (триггер),
-- а не каждый писатель: прежний backend при сохранении заказа мог прислать NULL, и раньше его останавливал NOT NULL.
-- No data change. An older backend never writes NULL here on its own and reads the column through LEFT JOINs.
-- Rerun-safe: DROP NOT NULL is a no-op the second time, the function and the trigger are recreated.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE public.doweling_orders
  ALTER COLUMN design_engineer_id DROP NOT NULL;

CREATE OR REPLACE FUNCTION public.doweling_orders_keep_design_engineer()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.design_engineer_id IS NOT NULL AND NEW.design_engineer_id IS NULL THEN
    RAISE EXCEPTION 'Конструктора Базис-проекта нельзя убрать'
      USING ERRCODE = '23514', CONSTRAINT = 'chk_doweling_orders_design_engineer_kept';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_doweling_orders_keep_design_engineer ON public.doweling_orders;
CREATE TRIGGER trg_doweling_orders_keep_design_engineer
  BEFORE UPDATE OF design_engineer_id ON public.doweling_orders
  FOR EACH ROW
  EXECUTE FUNCTION public.doweling_orders_keep_design_engineer();

COMMENT ON COLUMN public.doweling_orders.design_engineer_id IS
  'Конструктор Базис-проекта. NULL — карточка создана импортом XML без конструктора; заданного конструктора убрать нельзя (trg_doweling_orders_keep_design_engineer)';

COMMIT;
