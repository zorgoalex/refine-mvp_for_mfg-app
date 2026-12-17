BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- Planning only. These rows never feed production approval or machine programs.
CREATE TABLE IF NOT EXISTS cad_sheet_bindings (
  id uuid PRIMARY KEY,
  milling_id bigint NOT NULL CHECK (milling_id > 0),
  level text NOT NULL CHECK (level IN ('base','material','size','archive','position','instance')),
  scope jsonb NOT NULL CHECK (jsonb_typeof(scope)='array'),
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 0 AND 1000 AND (level='instance')=(ordinal>0)),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  recipe jsonb CHECK (jsonb_typeof(recipe)='object' AND octet_length(recipe::text)<=16384),
  title text NOT NULL,
  provenance jsonb NOT NULL CHECK (jsonb_typeof(provenance)='object'),
  actor_id bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cad_sheet_binding_unique UNIQUE(milling_id,scope,level,ordinal)
);

-- JSONB numeric equality also matches numeric columns with different scales.
CREATE OR REPLACE FUNCTION cad_binding_scope(kind text, stock bigint, thickness numeric, edge bigint,
    w numeric,h numeric,ord bigint,detail bigint,pos integer,qty numeric) RETURNS jsonb
LANGUAGE SQL IMMUTABLE PARALLEL SAFE AS $$
 SELECT CASE kind
   WHEN 'base' THEN '[]'::jsonb
   WHEN 'material' THEN jsonb_build_array(stock,thickness,edge)
   WHEN 'size' THEN jsonb_build_array(stock,thickness,edge,w,h)
   ELSE jsonb_build_array(stock,thickness,edge,w,h,ord,detail,pos,qty)
 END
$$;
COMMIT;
