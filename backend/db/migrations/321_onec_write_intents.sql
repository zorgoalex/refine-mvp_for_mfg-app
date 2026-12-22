-- ERP → 1C business commands, phase 1 — slice C3
-- (plans spec_erp/plans/1c-agent/2026-11-04-onec-business-commands-phase1-plan.md §1 and
--  2026-12-21-onec-write-c3-counterparty-slice.md).
--
-- 1. onec_write_intents — one logical write of an ERP entity into 1C (entity, command family, generation). The approved
--    payload and its hash are frozen at approval; every attempt sends exactly them.
-- 2. onec_write_attempts — immutable attempts, one agent command each; at most one unfinished attempt per intent.
-- 3. Permission onec.write.request («1С: создавать документы и справочники») — to the catalog only; no role gets it here,
--    the owner grants it in the roles matrix.
-- Written only by the NestJS backend; Hasura has no permissions on these tables. Additive, rerun-safe.
-- Rollback: none needed — the previous backend ignores both tables.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- permissions_state first (same lock order as the roles matrix and migrations 304/310/319)
SELECT version FROM public.permissions_state WHERE id = true FOR UPDATE;

CREATE TABLE IF NOT EXISTS public.onec_write_intents (
  intent_id             uuid        NOT NULL,
  source_id             bigint      NOT NULL REFERENCES public.onec_sources (source_id),
  agent_id              text        NOT NULL,
  entity_type           text        NOT NULL,
  entity_id             bigint      NOT NULL,
  command_family        text        NOT NULL,
  command_type          text        NOT NULL,
  erp_key               text        NOT NULL,
  generation            integer     NOT NULL DEFAULT 1,
  approved_payload      jsonb       NOT NULL,
  approved_payload_hash text        NOT NULL,
  entity_snapshot       jsonb       NOT NULL DEFAULT '{}'::jsonb,
  cross_check           jsonb       NOT NULL DEFAULT '{}'::jsonb,
  state                 text        NOT NULL,
  result_ref            uuid,
  result_number         text,
  result_facts          jsonb,
  result_code           text,
  last_attempt_id       uuid,
  -- +1 whenever an attempt of the intent gets new evidence (an answer of 1C or a local end): a person's decision
  -- («Разрешить») names the evidence it saw and is refused once there is more.
  evidence_seq          integer     NOT NULL DEFAULT 0,
  client_request_key    text        NOT NULL,
  approved_by           bigint      NOT NULL,
  approved_at           timestamptz NOT NULL DEFAULT now(),
  resolved_by           bigint,
  resolved_at           timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT onec_write_intents_pkey PRIMARY KEY (intent_id),
  CONSTRAINT chk_onec_write_intents_entity_type CHECK (entity_type IN ('client', 'film', 'order', 'payment')),
  CONSTRAINT chk_onec_write_intents_family CHECK (command_family IN ('counterparty', 'nomenclature', 'customer_order', 'customer_payment')),
  CONSTRAINT chk_onec_write_intents_command_type CHECK (command_type IN (
    'counterparty.ensure', 'nomenclature.create', 'customer_order.create', 'customer_payment.create')),
  CONSTRAINT chk_onec_write_intents_erp_key CHECK (erp_key ~ '^(client|film|order|payment):[0-9]{1,18}$'),
  CONSTRAINT chk_onec_write_intents_generation CHECK (generation > 0),
  CONSTRAINT chk_onec_write_intents_state CHECK (state IN (
    'in_flight', 'succeeded', 'failed_final', 'outcome_unknown', 'needs_reconciliation', 'cancelled')),
  CONSTRAINT chk_onec_write_intents_payload CHECK (jsonb_typeof(approved_payload) = 'object'),
  CONSTRAINT chk_onec_write_intents_hash CHECK (length(approved_payload_hash) BETWEEN 1 AND 128),
  CONSTRAINT chk_onec_write_intents_request_key CHECK (length(client_request_key) BETWEEN 8 AND 256),
  CONSTRAINT chk_onec_write_intents_succeeded_ref CHECK (state <> 'succeeded' OR result_ref IS NOT NULL)
);

COMMENT ON TABLE public.onec_write_intents IS
  'ERP → 1C write of one entity (plan R4 §1): frozen approved payload, state, 1C result. Written only by the backend.';

-- The operation: one per entity, family and generation.
CREATE UNIQUE INDEX IF NOT EXISTS ux_onec_write_intents_operation
  ON public.onec_write_intents (entity_type, entity_id, command_family, generation);
-- The 1C identity: one live generation per source and ERP key (a failed or cancelled one frees the key).
CREATE UNIQUE INDEX IF NOT EXISTS ux_onec_write_intents_live_key
  ON public.onec_write_intents (source_id, erp_key) WHERE state NOT IN ('failed_final', 'cancelled');
-- A repeated request of the same user with the same Idempotency-Key finds its intent.
CREATE UNIQUE INDEX IF NOT EXISTS ux_onec_write_intents_request_key
  ON public.onec_write_intents (approved_by, client_request_key);
CREATE INDEX IF NOT EXISTS ix_onec_write_intents_entity
  ON public.onec_write_intents (entity_type, entity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_onec_write_intents_open
  ON public.onec_write_intents (state, updated_at) WHERE state IN ('in_flight', 'outcome_unknown', 'needs_reconciliation');

CREATE TABLE IF NOT EXISTS public.onec_write_attempts (
  attempt_id      uuid        NOT NULL,
  intent_id       uuid        NOT NULL REFERENCES public.onec_write_intents (intent_id),
  attempt_no      integer     NOT NULL,
  command_id      uuid        NOT NULL REFERENCES public.onec_agent_commands (command_id),
  payload_hash    text        NOT NULL,
  status          text        NOT NULL DEFAULT 'queued',
  result_status   text,
  result_code     text,
  outcome_unknown boolean     NOT NULL DEFAULT false,
  -- sha256 of the agent result body this attempt was decided by (NULL — decided by a local terminal status only): a
  -- result that arrives after a local cancel/expiry is a new body and is decided again; the same body never twice.
  result_sha256   text,
  -- What the evidence of this attempt means for the write (domain decision): only `failed_final` / `retryable` with an
  -- answer of 1C or without a delivery are proof that nothing was created.
  decision        text,
  requested_by    bigint      NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  CONSTRAINT onec_write_attempts_pkey PRIMARY KEY (attempt_id),
  CONSTRAINT ux_onec_write_attempts_command UNIQUE (command_id),
  CONSTRAINT ux_onec_write_attempts_no UNIQUE (intent_id, attempt_no),
  CONSTRAINT chk_onec_write_attempts_no CHECK (attempt_no > 0),
  -- queued: sent to the agent queue; finished: a terminal answer or a terminal local state was processed.
  CONSTRAINT chk_onec_write_attempts_status CHECK (status IN ('queued', 'finished')),
  CONSTRAINT chk_onec_write_attempts_finished CHECK ((status = 'finished') = (finished_at IS NOT NULL)),
  CONSTRAINT chk_onec_write_attempts_result_status CHECK (result_status IS NULL OR result_status IN (
    'succeeded', 'business_error', 'dead_letter', 'expired', 'cancelled', 'expired_undelivered', 'overdue')),
  CONSTRAINT chk_onec_write_attempts_decision CHECK (decision IS NULL OR decision IN (
    'succeeded', 'failed_final', 'outcome_unknown', 'needs_reconciliation', 'retryable')),
  CONSTRAINT chk_onec_write_attempts_decided CHECK ((status = 'finished') = (decision IS NOT NULL))
);

COMMENT ON TABLE public.onec_write_attempts IS
  'One agent command of an ERP → 1C write intent (plan R4 §1); payload_hash always equals the intent''s approved hash.';

-- At most one unfinished attempt per intent.
CREATE UNIQUE INDEX IF NOT EXISTS ux_onec_write_attempts_open
  ON public.onec_write_attempts (intent_id) WHERE status = 'queued';

-- Every attempt sends the approved payload: its hash equals the intent's (a trigger, CHECK cannot read another row).
CREATE OR REPLACE FUNCTION public.onec_write_attempts_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  approved text;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.intent_id, NEW.attempt_no, NEW.command_id, NEW.payload_hash, NEW.requested_by, NEW.created_at)
       IS DISTINCT FROM (OLD.intent_id, OLD.attempt_no, OLD.command_id, OLD.payload_hash, OLD.requested_by, OLD.created_at) THEN
    RAISE EXCEPTION 'onec_write_attempts: identity columns are immutable' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'finished' AND NEW.status <> 'finished' THEN
    RAISE EXCEPTION 'onec_write_attempts: a finished attempt stays finished' USING ERRCODE = '42501';
  END IF;
  SELECT approved_payload_hash INTO approved FROM public.onec_write_intents WHERE intent_id = NEW.intent_id;
  IF approved IS DISTINCT FROM NEW.payload_hash THEN
    RAISE EXCEPTION 'onec_write_attempts: payload_hash differs from the approved hash' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_onec_write_attempts_guard ON public.onec_write_attempts;
CREATE TRIGGER trg_onec_write_attempts_guard
  BEFORE INSERT OR UPDATE ON public.onec_write_attempts
  FOR EACH ROW EXECUTE FUNCTION public.onec_write_attempts_guard();

-- The approved payload of an intent never changes.
CREATE OR REPLACE FUNCTION public.onec_write_intents_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.source_id, NEW.agent_id, NEW.entity_type, NEW.entity_id, NEW.command_family, NEW.command_type, NEW.erp_key,
      NEW.generation, NEW.approved_payload, NEW.approved_payload_hash, NEW.client_request_key, NEW.approved_by, NEW.approved_at)
     IS DISTINCT FROM
     (OLD.source_id, OLD.agent_id, OLD.entity_type, OLD.entity_id, OLD.command_family, OLD.command_type, OLD.erp_key,
      OLD.generation, OLD.approved_payload, OLD.approved_payload_hash, OLD.client_request_key, OLD.approved_by, OLD.approved_at) THEN
    RAISE EXCEPTION 'onec_write_intents: the approved operation is immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_onec_write_intents_guard ON public.onec_write_intents;
CREATE TRIGGER trg_onec_write_intents_guard
  BEFORE UPDATE ON public.onec_write_intents
  FOR EACH ROW EXECUTE FUNCTION public.onec_write_intents_guard();

INSERT INTO public.permissions_catalog
  (permission_name, domain, label, description, sort_order, is_dangerous, is_active)
SELECT 'onec.write.request', 'onec', '1С: создавать документы и справочники',
       'Отправлять из ERP в 1С создание контрагентов, номенклатуры плёнок, заказов покупателя и кассовых поступлений (вместе с правами на сам объект)',
       (SELECT COALESCE(max(sort_order), 0) FROM public.permissions_catalog) + 1, true, true
ON CONFLICT (permission_name) DO UPDATE SET
  domain = EXCLUDED.domain, label = EXCLUDED.label, description = EXCLUDED.description,
  is_dangerous = true, is_active = true, updated_at = now();

COMMIT;
