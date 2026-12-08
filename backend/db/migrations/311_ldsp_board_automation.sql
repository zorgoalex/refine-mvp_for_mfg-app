-- Доска «ЛДСП-работы»: перенос карточек правилами «Автостатусов» по напечатанным биркам деталей.
-- 1) действие правила «перенести заказ на доске ЛДСП-работы» (расширение CHECK action_type);
-- 2) журнал переносов: происхождение «automation» и правило, которое перенесло (номер и название на момент переноса);
-- 3) ldsp_board_rule_runs — правило срабатывает по заказу распила один раз: строка = «это правило по этому заказу
--    уже отработало» (перенесло или окончательно пропустило), поэтому перенос назад вручную правило не перебивает.
-- Additive, rerun-safe. Nothing of bazis_saw_*, label_print_* or onec_* is changed.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE public.status_automation_rules
  DROP CONSTRAINT IF EXISTS status_automation_rules_action_type_check;

ALTER TABLE public.status_automation_rules
  ADD CONSTRAINT status_automation_rules_action_type_check
  CHECK (action_type IN (
    'change_order_status',
    'change_production_status',
    'change_details_production_status',
    'clear_details_production_status',
    'map_order_status_to_details_production_status',
    'map_production_status_to_order_status',
    'move_ldsp_board_card'
  ));

ALTER TABLE public.ldsp_board_moves
  ADD COLUMN IF NOT EXISTS automation_rule_id bigint NULL,
  ADD COLUMN IF NOT EXISTS automation_rule_name text NULL;

ALTER TABLE public.ldsp_board_moves
  DROP CONSTRAINT IF EXISTS ck_ldsp_board_moves_origin;

ALTER TABLE public.ldsp_board_moves
  ADD CONSTRAINT ck_ldsp_board_moves_origin CHECK (origin IN ('manual', 'auto_label_print', 'automation'));

CREATE TABLE IF NOT EXISTS public.ldsp_board_rule_runs (
  bazis_saw_order_id  bigint NOT NULL REFERENCES public.bazis_saw_orders(bazis_saw_order_id) ON DELETE CASCADE,
  rule_id             bigint NOT NULL,
  rule_version        integer NOT NULL,
  event_type          text NOT NULL,
  outcome             text NOT NULL,
  reason              text NULL,
  move_id             bigint NULL REFERENCES public.ldsp_board_moves(move_id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bazis_saw_order_id, rule_id),
  CONSTRAINT ck_ldsp_board_rule_runs_outcome CHECK (outcome IN ('moved', 'skipped'))
);

CREATE INDEX IF NOT EXISTS idx_ldsp_board_rule_runs_rule ON public.ldsp_board_rule_runs (rule_id);

COMMIT;
