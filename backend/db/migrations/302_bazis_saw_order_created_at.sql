-- «Заказы Базис-распила»: время создания заказа. До сих пор хранилась только дата (order_date); время нужно для
-- показа рядом с датой и для порядка списка (самые новые сверху). Источник тот же, что у даты: самое раннее время
-- файлов раскроя из документа агента, а если агент его не прислал — время первого приёма.
-- Additive: one nullable column, no default, no rewrite. An older backend ignores it and leaves it NULL; the list
-- then falls back to order_date. Rerun-safe (IF NOT EXISTS). Existing rows stay NULL until their next revision.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE public.bazis_saw_orders
  ADD COLUMN IF NOT EXISTS order_created_at timestamptz NULL;

COMMIT;
