-- «Печать бирок», вкладка «Заказы»: снимки папок заказов, которые присылает утилита пильного центра (`xbir_read`).
-- Один снимок — все карты папки и номера бирок их ведомостей .xbir; действует самый поздний по времени утилиты.
-- Отдельная таблица, а не label_print_events: снимок не событие печати и не должен попадать в журнал и итоги.
-- Additive: one new table with its index and two indexes on label_print_events; no column is altered, an older backend
-- ignores it. Rerun-safe.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS public.label_print_xbir_reads (
  station_id      bigint NOT NULL REFERENCES public.label_print_stations(station_id),
  event_id        uuid NOT NULL,
  -- The agent that delivered it (after a reinstall: another agent of the same station).
  agent_id        uuid NOT NULL REFERENCES public.label_print_agents(agent_id),
  -- SHA-256 of the canonical JSON of the event: a repeat must carry the same content.
  payload_sha256  text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  occurred_at     timestamptz NOT NULL,
  -- For investigations only: which reading is in force never depends on the order of delivery.
  received_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  request_id      text NULL,
  order_folder    text NOT NULL CHECK (char_length(order_folder) BETWEEN 1 AND 400),
  -- [{ "mapFolder": text, "xbir": null | { "fileName", "sha256", "modifiedAt", "labelNos": [int] } }], checked at the intake.
  maps            jsonb NOT NULL CHECK (jsonb_typeof(maps) = 'array'),
  -- The machine has two folders of this name: which one is printed is not known, and no sheet is in force.
  ambiguous       boolean NOT NULL DEFAULT false,
  CONSTRAINT label_print_xbir_reads_ambiguous_chk CHECK (NOT ambiguous OR maps = '[]'::jsonb),
  PRIMARY KEY (station_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_label_print_xbir_reads_folder
  ON public.label_print_xbir_reads (station_id, order_folder, occurred_at DESC, event_id DESC);

-- The tab reads the whole print history of every folder of a period: from this index alone, folder by folder. Two names
-- of 400 characters (the limit of the intake) and the hash take at most 2500 bytes, under the 2704 a row of a btree may have.
CREATE INDEX IF NOT EXISTS idx_label_print_events_labels
  ON public.label_print_events (station_id, order_folder, map_folder, label_no, occurred_at) INCLUDE (event_type, reprint_no, xbir_sha256)
  WHERE event_type IN ('label_printed', 'label_opened_not_printed') AND order_folder IS NOT NULL;

-- The folders of a period, without a walk over the folders of all the years before it.
CREATE INDEX IF NOT EXISTS idx_label_print_events_label_time
  ON public.label_print_events (occurred_at) INCLUDE (station_id, order_folder)
  WHERE event_type IN ('label_printed', 'label_opened_not_printed') AND order_folder IS NOT NULL;

COMMIT;
