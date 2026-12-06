-- «Заказы Базис-распила»: своё название рабочего места. machine_name — техническое имя компьютера, его присылает
-- утилита; display_name задаёт человек на экране «Рабочие места», и оно показывается в списках вместо технического.
-- Пусто — показывается техническое имя.
-- Additive: one nullable column, no default, no rewrite. An older backend ignores it. Rerun-safe (IF NOT EXISTS).
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE public.bazis_agents
  ADD COLUMN IF NOT EXISTS display_name text NULL;

COMMIT;
