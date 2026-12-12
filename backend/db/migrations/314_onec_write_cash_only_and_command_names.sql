-- ERP → 1C business commands, phase 1 — slice C1
-- (plan spec_erp/plans/1c-agent/2026-12-11-onec-business-commands-phase1-r5-crosscheck.md §2, §5).
--
-- 1. The command queue accepts the five rc3 command names with a dot (`counterparty.ensure` …) next to the old pattern.
-- 2. `payment_types.settlement_kind` (cash | bank | NULL = not classified): ERP creates only CASH receipts in 1C, so
--    every payment type must be classified before it can be mapped. Backend-owned: written only by the NestJS command
--    of the write mappings (it sets the GUC `erp.payment_settlement_kind` for its transaction); Hasura, the reference
--    editor and plain SQL cannot change it (trigger, like films_guard_backend_columns). Not filled automatically.
-- Rollback: none needed — a NULL column and a wider CHECK are ignored by the previous backend.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE public.onec_agent_commands DROP CONSTRAINT IF EXISTS onec_agent_commands_command_type_check;
ALTER TABLE public.onec_agent_commands ADD CONSTRAINT onec_agent_commands_command_type_check CHECK (
  command_type ~ '^[a-z][a-z0-9_]{0,63}$'
  OR command_type IN ('counterparty.ensure', 'nomenclature.create', 'customer_order.create',
                      'customer_order.set_state', 'customer_payment.create')
);

ALTER TABLE public.payment_types ADD COLUMN IF NOT EXISTS settlement_kind text;
ALTER TABLE public.payment_types DROP CONSTRAINT IF EXISTS ck_payment_types_settlement_kind;
ALTER TABLE public.payment_types ADD CONSTRAINT ck_payment_types_settlement_kind
  CHECK (settlement_kind IS NULL OR settlement_kind IN ('cash', 'bank'));
COMMENT ON COLUMN public.payment_types.settlement_kind IS
  'cash | bank | NULL (not classified). Only cash types may be sent to 1C as cash receipts. Backend-owned (onec.write.mappings).';

CREATE OR REPLACE FUNCTION public.payment_types_guard_settlement_kind()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.settlement_kind IS NOT NULL)
     OR (TG_OP = 'UPDATE' AND NEW.settlement_kind IS DISTINCT FROM OLD.settlement_kind) THEN
    IF COALESCE(current_setting('erp.payment_settlement_kind', true), '') <> 'on' THEN
      RAISE EXCEPTION 'payment_types.settlement_kind is backend-owned (onec.write.mappings)'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_payment_types_guard_settlement_kind ON public.payment_types;
CREATE TRIGGER trg_payment_types_guard_settlement_kind
  BEFORE INSERT OR UPDATE ON public.payment_types
  FOR EACH ROW EXECUTE FUNCTION public.payment_types_guard_settlement_kind();

COMMIT;
