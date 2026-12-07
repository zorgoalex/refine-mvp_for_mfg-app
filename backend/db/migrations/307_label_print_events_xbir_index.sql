-- «Печать бирок»: поиск событий «бирка напечатана» по хешу файла раскроя (.xbir).
-- По хешу бирка привязывается к заказу распила и его материалу («Распилено» в «Заказах Базис-распила»): отметки для
-- страницы списка и карточки заказа считаются при чтении, по хешам файлов заказа.
-- Additive: one partial index on a table of this module, no data change. An older backend ignores it. Rerun-safe.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE INDEX IF NOT EXISTS idx_label_print_events_xbir
  ON public.label_print_events (xbir_sha256)
  WHERE event_type = 'label_printed' AND xbir_sha256 IS NOT NULL;

COMMIT;
