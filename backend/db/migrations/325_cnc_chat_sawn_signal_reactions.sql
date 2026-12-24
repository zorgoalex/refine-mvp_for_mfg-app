-- «Распилено» из чата CNC: какая именно реакция набора стоит у человека (план
-- spec_erp/plans/cnc-chat-sawn-signals/2026-12-23-…). NULL = неизвестно: старые записи и отчёты старого воркера.
-- Поле описательное: на открытие и закрытие записей, сигналы пакета и перенос файла не влияет.
-- Additive: one nullable column without a default (no table rewrite), no data change. An older backend ignores it.
-- Rerun-safe.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE public.cnc_chat_sawn_signals
  ADD COLUMN IF NOT EXISTS reactions text[];

COMMIT;
