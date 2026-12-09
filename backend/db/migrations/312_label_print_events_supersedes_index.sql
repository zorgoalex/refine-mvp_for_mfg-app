-- «Печать бирок»: бирки, восстановленные утилитой задним числом (0.3.5+).
-- Восстановленная бирка — обычное событие «бирка напечатана» с полем supersedesEventId: это eventId ранее присланного
-- «задания без бирки» того же задания печати. Такое задание заменено биркой: журнал и итоги за день его не
-- показывают и не считают. Замена определяется при чтении, по полю события, как оно пришло (payload) — поэтому
-- работает и для событий, принятых до этой миграции и до нового backend.
-- В индекс попадают только значения в формате UUID (36 знаков): поле приходит от утилиты без проверки, а запись
-- B-tree ограничена третью страницы — длинная строка в этом поле иначе сорвала бы приём всего пакета событий.
-- Значение другого вида остаётся в payload, ничего не заменяет и в индекс не входит.
-- Additive: one partial expression index on a table of this module, no data change. An older backend ignores it.
-- Rerun-safe.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE INDEX IF NOT EXISTS idx_label_print_events_supersedes
  ON public.label_print_events (station_id, lower(payload->>'supersedesEventId'))
  WHERE event_type = 'label_printed'
    AND payload->>'supersedesEventId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

COMMIT;
