BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS cad_sheet_plans (
  id uuid PRIMARY KEY,
  owner_id bigint NOT NULL,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
  revision integer NOT NULL CHECK (revision > 0),
  order_ids bigint[] NOT NULL CHECK (array_ndims(order_ids)=1 AND cardinality(order_ids) BETWEEN 1 AND 25
    AND array_position(order_ids,NULL) IS NULL AND 0 < ALL(order_ids)),
  source_hash text NOT NULL CHECK (source_hash ~ '^[0-9a-f]{64}$'),
  source jsonb NOT NULL CHECK (jsonb_typeof(source)='object'),
  state jsonb NOT NULL CHECK (jsonb_typeof(state)='object' AND state->>'format' IS NOT DISTINCT FROM '1'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cad_sheet_owner_updated ON cad_sheet_plans(owner_id,updated_at DESC,id);
CREATE OR REPLACE FUNCTION cad_sheet_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.revision<>1 THEN RAISE EXCEPTION 'CAD_SHEET_INITIAL_REVISION'; END IF;
  ELSIF NEW.revision<>OLD.revision+1 OR NEW.id<>OLD.id OR NEW.owner_id<>OLD.owner_id
    OR NEW.order_ids<>OLD.order_ids OR NEW.source<>OLD.source OR NEW.source_hash<>OLD.source_hash
    OR NEW.created_at<>OLD.created_at THEN
    RAISE EXCEPTION 'CAD_SHEET_IMMUTABLE_SOURCE';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER cad_sheet_guard BEFORE INSERT OR UPDATE ON cad_sheet_plans
  FOR EACH ROW EXECUTE FUNCTION cad_sheet_guard();
COMMIT;
