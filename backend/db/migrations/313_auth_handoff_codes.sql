-- «Доска задач»: одноразовые коды перехода ERP → доска задач без пароля.
-- ERP выдаёт вошедшему пользователю код на 30 секунд (срок — настройка backend); сервер доски меняет его на сведения
-- «кто это» по отдельному секрету пары серверов. В базе только SHA-256 кода и SHA-256 метки state доски (привязка к
-- браузеру); сам код и state не хранятся. Код гасится один раз (consumed_at).
-- Additive: one new table with its indexes; no existing table changes. An older backend ignores it. Hasura does not
-- track it. Rerun-safe.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS public.auth_handoff_codes (
  handoff_code_id BIGSERIAL PRIMARY KEY,
  code_hash BYTEA NOT NULL,
  state_hash BYTEA NOT NULL,
  user_id BIGINT NOT NULL REFERENCES public.users(user_id) ON DELETE CASCADE,
  session_id UUID NOT NULL,
  target TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ NULL,
  request_id TEXT NULL,
  CONSTRAINT uq_auth_handoff_codes_code_hash UNIQUE (code_hash),
  CONSTRAINT chk_auth_handoff_codes_target CHECK (target IN ('task-board')),
  CONSTRAINT chk_auth_handoff_codes_hash_length CHECK (octet_length(code_hash) = 32 AND octet_length(state_hash) = 32),
  CONSTRAINT chk_auth_handoff_codes_expiry CHECK (expires_at > created_at),
  CONSTRAINT chk_auth_handoff_codes_consumed CHECK (consumed_at IS NULL OR consumed_at >= created_at)
);

CREATE INDEX IF NOT EXISTS idx_auth_handoff_codes_expires_at ON public.auth_handoff_codes (expires_at);
CREATE INDEX IF NOT EXISTS idx_auth_handoff_codes_user ON public.auth_handoff_codes (user_id);

COMMIT;
