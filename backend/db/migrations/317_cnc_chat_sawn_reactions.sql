-- «Распилено» из чата CNC: настраиваемые реакции (план spec_erp/plans/cnc-chat-sawn-signals/2026-12-16-…).
-- Набор реакций и его ревизия живут в app_settings (cnc_chat_signals.sawn_reactions); здесь — ревизия, под которой
-- выдана заявка опроса и под которой последний раз успешно прочитано сообщение, и флаг «ноль из-за смены набора»:
-- такой ноль не сбрасывает отметку возврата, пока под текущим набором снова не увидена реакция; и флаг «реакция
-- файла — накопленная» (впервые прочитана после смены набора или после пропажи сообщения): она не продлевает и не
-- даёт автоприменение, пока файл не покажет ноль.
-- Additive: four columns with constant defaults (no table rewrite), no data change. An older backend ignores them.
-- Rerun-safe.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE public.cnc_chat_signal_messages
  ADD COLUMN IF NOT EXISTS reactions_revision integer NOT NULL DEFAULT 0;
ALTER TABLE public.cnc_chat_signal_messages
  ADD COLUMN IF NOT EXISTS return_reset_suppressed boolean NOT NULL DEFAULT false;
ALTER TABLE public.cnc_chat_signal_messages
  ADD COLUMN IF NOT EXISTS reaction_baseline boolean NOT NULL DEFAULT false;
ALTER TABLE public.cnc_chat_signal_claims
  ADD COLUMN IF NOT EXISTS reactions_revision integer NOT NULL DEFAULT 0;

COMMIT;
