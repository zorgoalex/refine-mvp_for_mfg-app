-- «Заказы Базис-распила»: заказы из папок «Базис-Раскрой», которые присылает утилита-агент с рабочих компьютеров,
-- их связь с заказами покупателей 1С и права экрана.
-- Additive: only new tables, indexes and permissions. Nothing existing is altered, so an older backend ignores it
-- and the feature stays off until BACKEND_ENABLE_BAZIS_SAW_ORDERS is set. Rerun-safe (IF NOT EXISTS / ON CONFLICT).
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- permissions_state first (same lock order as the roles matrix and migrations 249/251/252/253/267/269).
SELECT version FROM public.permissions_state WHERE id = true FOR UPDATE;

-- Computers running the agent. The key itself is never stored: only its SHA-256 (the key is 32 random bytes).
CREATE TABLE IF NOT EXISTS public.bazis_agents (
  agent_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  machine_name      text NOT NULL CHECK (char_length(machine_name) BETWEEN 1 AND 200),
  manager_user_id   bigint NULL REFERENCES public.users(user_id),
  secret_sha256     bytea NOT NULL CHECK (octet_length(secret_sha256) = 32),
  mode              text NOT NULL DEFAULT 'normal' CHECK (mode IN ('normal', 'pause_delivery', 'disabled')),
  -- Version of the remote configuration the agent polls; grows on every change of the mode.
  config_version    integer NOT NULL DEFAULT 1 CHECK (config_version >= 1),
  -- A folder from such a computer is attached to the original order as its second source («передан в новый цех»).
  is_new_workshop   boolean NOT NULL DEFAULT false,
  agent_version     text NULL,
  last_heartbeat    jsonb NULL,
  registered_at     timestamptz NOT NULL DEFAULT now(),
  last_seen_at      timestamptz NULL,
  revoked_at        timestamptz NULL,
  revoked_by        bigint NULL REFERENCES public.users(user_id),
  -- 'manual': an administrator switched it off; 'superseded': the same computer registered again with a new code.
  revoked_reason    text NULL CHECK (revoked_reason IN ('manual', 'superseded')),
  superseded_by     uuid NULL REFERENCES public.bazis_agents(agent_id),
  CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bazis_agents_secret ON public.bazis_agents (secret_sha256);
-- One working agent per computer: registering the computer again (a reinstall with a new code) supersedes the
-- previous agent and frees its catalogs, otherwise the new agent would be refused its own folders.
CREATE UNIQUE INDEX IF NOT EXISTS uq_bazis_agents_machine_active
  ON public.bazis_agents (lower(machine_name)) WHERE revoked_at IS NULL;

-- One-time registration codes: an administrator issues one for a manager, the installer spends it.
CREATE TABLE IF NOT EXISTS public.bazis_agent_registration_codes (
  code_id           bigserial PRIMARY KEY,
  code_sha256       bytea NOT NULL CHECK (octet_length(code_sha256) = 32),
  manager_user_id   bigint NULL REFERENCES public.users(user_id),
  -- The computer stands in the new workshop: its folders are copies. Set before the first upload, with the code.
  is_new_workshop   boolean NOT NULL DEFAULT false,
  note              text NULL,
  created_by        bigint NOT NULL REFERENCES public.users(user_id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL,
  used_at           timestamptz NULL,
  used_by_agent_id  uuid NULL REFERENCES public.bazis_agents(agent_id),
  CHECK ((used_at IS NULL) = (used_by_agent_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bazis_agent_registration_codes_code
  ON public.bazis_agent_registration_codes (code_sha256);

-- Order catalogs of an agent. A physical catalog belongs to one agent at a time (binding_key: the UNC path, or
-- the machine name with the local path).
CREATE TABLE IF NOT EXISTS public.bazis_agent_roots (
  agent_id      uuid NOT NULL REFERENCES public.bazis_agents(agent_id),
  root_id       text NOT NULL CHECK (char_length(root_id) BETWEEN 1 AND 100),
  display_path  text NOT NULL,
  binding_key   text NOT NULL,
  bound_at      timestamptz NOT NULL DEFAULT now(),
  released_at   timestamptz NULL,
  PRIMARY KEY (agent_id, root_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bazis_agent_roots_binding
  ON public.bazis_agent_roots (binding_key) WHERE released_at IS NULL;

-- A logical order. It has one source or several (bazis_saw_order_sources): normally the folder on the intake
-- computer; a copy of that folder on the new-workshop computer is a second source of the SAME order, never a second
-- order. The identity is not the number: two managers can type the same one. The number fields are what the 1C
-- match looks for; they come from the current revision of the primary source.
CREATE TABLE IF NOT EXISTS public.bazis_saw_orders (
  bazis_saw_order_id   bigserial PRIMARY KEY,
  folder_name          text NOT NULL CHECK (char_length(folder_name) BETWEEN 1 AND 400),
  bazis_order_number   text NULL,
  order_number_base    text NULL,
  order_number_suffix  text NULL,
  -- Normalized series typed in the folder name: 'бр' or '' (lower case, no spaces or punctuation).
  number_prefix        text NOT NULL DEFAULT '',
  number_value         bigint NULL,
  part_fingerprint     text NULL,
  totals               jsonb NOT NULL DEFAULT '{}'::jsonb,
  material_count       integer NOT NULL DEFAULT 0,
  order_date           date NOT NULL,
  -- 'received': the day the first revision arrived; 'files': the earliest modification time of the source files.
  order_date_source    text NOT NULL DEFAULT 'received' CHECK (order_date_source IN ('received', 'files')),
  -- The source the order fields are read from (bazis_saw_order_sources); set in the transaction that creates both.
  primary_source_id    bigint NULL,
  -- Set when the last working source of the order was moved to another order: the order is hidden everywhere
  -- and its id answers with a redirect to that order.
  merged_into_order_id bigint NULL REFERENCES public.bazis_saw_orders(bazis_saw_order_id),
  merged_at            timestamptz NULL,
  first_seen_at        timestamptz NOT NULL DEFAULT now(),
  last_seen_at         timestamptz NOT NULL DEFAULT now(),
  version              integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  CONSTRAINT ck_bazis_saw_orders_merged CHECK ((merged_into_order_id IS NULL) = (merged_at IS NULL)
    AND merged_into_order_id IS DISTINCT FROM bazis_saw_order_id)
);
CREATE INDEX IF NOT EXISTS idx_bazis_saw_orders_number ON public.bazis_saw_orders (number_value)
  WHERE number_value IS NOT NULL AND merged_into_order_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_bazis_saw_orders_fingerprint ON public.bazis_saw_orders (part_fingerprint)
  WHERE part_fingerprint IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bazis_saw_orders_folder ON public.bazis_saw_orders (lower(folder_name));
CREATE INDEX IF NOT EXISTS idx_bazis_saw_orders_date ON public.bazis_saw_orders (order_date DESC, bazis_saw_order_id DESC);

-- A source of an order = the contract key (agent, catalog, folder name). Revisions belong to a source.
CREATE TABLE IF NOT EXISTS public.bazis_saw_order_sources (
  bazis_saw_order_source_id  bigserial PRIMARY KEY,
  bazis_saw_order_id         bigint NOT NULL REFERENCES public.bazis_saw_orders(bazis_saw_order_id),
  agent_id                   uuid NOT NULL REFERENCES public.bazis_agents(agent_id),
  root_id                    text NOT NULL,
  order_key                  text NOT NULL CHECK (char_length(order_key) BETWEEN 1 AND 400),
  -- 'intake': the computer the order was made on; 'workshop_copy': the copy on the new-workshop computer.
  role                       text NOT NULL CHECK (role IN ('intake', 'workshop_copy')),
  part_fingerprint           text NULL,
  -- For a source that is not the primary one: does its set of parts still equal the primary source's.
  copy_state                 text NULL CHECK (copy_state IN ('same', 'differs')),
  -- How this source row came to its order: 'own' created the order; 'fingerprint': attached because its set of
  -- parts was found in the history of the other source; 'successor': replaced the source of a superseded agent;
  -- 'manual': moved by a person.
  attach_basis               text NOT NULL DEFAULT 'own'
                             CHECK (attach_basis IN ('own', 'fingerprint', 'successor', 'manual')),
  -- For a workshop copy sharing an order with an intake source: who paired them and whether the pairing is still
  -- unique. Kept apart from attach_basis: a pairing made automatically is checked again after every revision,
  -- whichever of the two sources arrived first; only a pairing confirmed by a person is left alone.
  pairing_basis              text NULL CHECK (pairing_basis IN ('auto', 'manual')),
  pairing_state              text NULL CHECK (pairing_state IN ('confirmed', 'ambiguous')),
  -- Filled when the agent was superseded and its successor's source took this one's place.
  replaced_by_source_id      bigint NULL REFERENCES public.bazis_saw_order_sources(bazis_saw_order_source_id),
  -- 0 until the first revision is stored.
  latest_revision_no         integer NOT NULL DEFAULT 0 CHECK (latest_revision_no >= 0),
  first_seen_at              timestamptz NOT NULL DEFAULT now(),
  last_seen_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_bazis_saw_order_sources_key UNIQUE (agent_id, root_id, order_key),
  CONSTRAINT ck_bazis_saw_order_sources_pairing CHECK ((pairing_basis IS NULL) = (pairing_state IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_bazis_saw_order_sources_order ON public.bazis_saw_order_sources (bazis_saw_order_id);

-- Materials of the current revision (one subfolder of the order folder each); rebuilt when the revision changes.
CREATE TABLE IF NOT EXISTS public.bazis_saw_order_materials (
  bazis_saw_order_material_id  bigserial PRIMARY KEY,
  bazis_saw_order_id           bigint NOT NULL REFERENCES public.bazis_saw_orders(bazis_saw_order_id) ON DELETE CASCADE,
  position                     integer NOT NULL,
  material_key                 text NOT NULL,
  name                         text NULL,
  article                      text NULL,
  thickness                    numeric(10,3) NULL,
  sheet_length                 numeric(12,3) NULL,
  sheet_width                  numeric(12,3) NULL,
  sheets_used                  integer NULL,
  sheets_area_m2               numeric(14,4) NULL,
  parts_area_m2                numeric(14,4) NULL,
  waste_percent                numeric(7,3) NULL,
  cut_length_m                 numeric(14,3) NULL,
  part_count                   integer NULL,
  piece_count                  integer NULL,
  CONSTRAINT uq_bazis_saw_order_materials_key UNIQUE (bazis_saw_order_id, material_key)
);

-- Revisions exactly as received (gzip of the canonical JSON). Rows are never changed. The whole document is
-- kept: the first screen shows materials only, later stages read parts, cutting maps and services from here.
CREATE TABLE IF NOT EXISTS public.bazis_saw_order_revisions (
  bazis_saw_order_revision_id  bigserial PRIMARY KEY,
  bazis_saw_order_source_id    bigint NOT NULL REFERENCES public.bazis_saw_order_sources(bazis_saw_order_source_id),
  revision_no                  integer NOT NULL CHECK (revision_no >= 1),
  revision_hash                text NOT NULL,
  content_sha256               text NOT NULL,
  -- Set of parts of this revision. The history of these is what identifies a copy made before the original changed.
  part_fingerprint             text NULL,
  body_gzip                    bytea NOT NULL,
  uncompressed_size            integer NOT NULL,
  receipt                      jsonb NOT NULL,
  request_id                   text NULL,
  received_at                  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_bazis_saw_order_revisions_no UNIQUE (bazis_saw_order_source_id, revision_no)
);
CREATE INDEX IF NOT EXISTS idx_bazis_saw_order_revisions_fingerprint
  ON public.bazis_saw_order_revisions (part_fingerprint) WHERE part_fingerprint IS NOT NULL;

-- Journal of agent events. Dedup is by the Idempotency-Key header: X-Request-Id changes on every attempt.
CREATE TABLE IF NOT EXISTS public.bazis_saw_order_events (
  bazis_saw_order_event_id  bigserial PRIMARY KEY,
  agent_id                  uuid NOT NULL REFERENCES public.bazis_agents(agent_id),
  root_id                   text NOT NULL,
  order_key                 text NOT NULL,
  idempotency_key           uuid NOT NULL,
  event_id                  uuid NOT NULL,
  event_type                text NOT NULL CHECK (event_type IN ('source_removed', 'source_restored', 'parse_failed')),
  occurred_at               timestamptz NOT NULL,
  error_code                text NULL,
  payload_sha256            text NOT NULL,
  response                  jsonb NOT NULL,
  -- false: an older event that arrived late; kept, but the folder state was not rolled back by it.
  applied                   boolean NOT NULL,
  request_id                text NULL,
  received_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_bazis_saw_order_events_idem UNIQUE (agent_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_bazis_saw_order_events_key
  ON public.bazis_saw_order_events (agent_id, root_id, order_key, occurred_at DESC);

-- Whether the folder is still in the catalog, by contract key. Exists before the source does: «removed» may
-- arrive ahead of the first revision, and the source created later reads the mark from here.
CREATE TABLE IF NOT EXISTS public.bazis_saw_source_states (
  agent_id           uuid NOT NULL REFERENCES public.bazis_agents(agent_id),
  root_id            text NOT NULL,
  order_key          text NOT NULL,
  state              text NOT NULL CHECK (state IN ('present', 'removed')),
  state_occurred_at  timestamptz NOT NULL,
  state_event_id     uuid NOT NULL,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, root_id, order_key)
);

-- Link of an order to a 1C customer order, or the manual mark «не заказ 1С». One active row per order; rows
-- are closed (removed_at), never deleted. The snapshot is what 1C showed when the link was made.
CREATE TABLE IF NOT EXISTS public.bazis_saw_order_onec_links (
  bazis_saw_order_onec_link_id  bigserial PRIMARY KEY,
  bazis_saw_order_id            bigint NOT NULL REFERENCES public.bazis_saw_orders(bazis_saw_order_id),
  kind                          text NOT NULL CHECK (kind IN ('linked', 'not_in_onec')),
  origin                        text NOT NULL CHECK (origin IN ('auto', 'manual')),
  source_id                     bigint NULL REFERENCES public.onec_sources(source_id),
  onec_ref_key                  uuid NULL,
  snapshot                      jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- number_value of the order when the link was made: a later change shows «номер папки изменился».
  order_number_value            bigint NULL,
  actor_user_id                 bigint NULL REFERENCES public.users(user_id),
  reason                        text NULL,
  created_at                    timestamptz NOT NULL DEFAULT now(),
  removed_at                    timestamptz NULL,
  removed_reason                text NULL,
  removed_by                    bigint NULL REFERENCES public.users(user_id),
  CONSTRAINT ck_bazis_saw_order_onec_links_target CHECK (
    (kind = 'linked' AND source_id IS NOT NULL AND onec_ref_key IS NOT NULL)
    OR (kind = 'not_in_onec' AND source_id IS NULL AND onec_ref_key IS NULL AND origin = 'manual')),
  CONSTRAINT ck_bazis_saw_order_onec_links_removed CHECK ((removed_at IS NULL) = (removed_reason IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bazis_saw_order_onec_links_active
  ON public.bazis_saw_order_onec_links (bazis_saw_order_id) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_bazis_saw_order_onec_links_doc
  ON public.bazis_saw_order_onec_links (source_id, onec_ref_key) WHERE removed_at IS NULL AND kind = 'linked';

-- Numbers under which a 1C document has been seen by the matcher: when its number changes, the orders of every
-- seen number are checked again, not only of the last one.
CREATE TABLE IF NOT EXISTS public.bazis_saw_onec_doc_seen_tails (
  source_id     bigint NOT NULL REFERENCES public.onec_sources(source_id),
  onec_ref_key  uuid NOT NULL,
  number_tail   bigint NOT NULL,
  seen_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_id, onec_ref_key, number_tail)
);

-- What to match again. A repeated signal bumps the generation, so a row taken by the worker and signalled
-- again meanwhile is not lost: the worker deletes only the generation it has read.
CREATE TABLE IF NOT EXISTS public.bazis_saw_match_queue (
  kind         text NOT NULL CHECK (kind IN ('order', 'onec_doc')),
  key          text NOT NULL,
  generation   bigint NOT NULL DEFAULT 1,
  cause        jsonb NOT NULL DEFAULT '{}'::jsonb,
  enqueued_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, key)
);
CREATE INDEX IF NOT EXISTS idx_bazis_saw_match_queue_time ON public.bazis_saw_match_queue (enqueued_at);

-- Normalized audit dimensions (like onec_audit_links): what an audit row is about, not only in its JSON.
CREATE TABLE IF NOT EXISTS public.bazis_saw_audit_links (
  audit_id                   uuid PRIMARY KEY REFERENCES public.audit_log(audit_id) ON DELETE CASCADE,
  actor_kind                 text NOT NULL CHECK (actor_kind IN ('user', 'service', 'agent', 'system')),
  agent_id                   uuid NULL,
  bazis_saw_order_id         bigint NULL,
  -- The other order of a source move or merge.
  related_order_id           bigint NULL,
  bazis_saw_order_source_id  bigint NULL,
  revision_no                integer NULL,
  link_id                    bigint NULL,
  -- The 1C source (onec_sources); named apart from the order source above.
  onec_source_id             bigint NULL,
  onec_ref_key               uuid NULL,
  client_id                  bigint NULL,
  request_id                 text NULL,
  correlation_id             text NULL,
  cause                      jsonb NULL
);
CREATE INDEX IF NOT EXISTS idx_bazis_saw_audit_links_order ON public.bazis_saw_audit_links (bazis_saw_order_id)
  WHERE bazis_saw_order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bazis_saw_audit_links_related ON public.bazis_saw_audit_links (related_order_id)
  WHERE related_order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bazis_saw_audit_links_source ON public.bazis_saw_audit_links (bazis_saw_order_source_id)
  WHERE bazis_saw_order_source_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bazis_saw_audit_links_agent ON public.bazis_saw_audit_links (agent_id)
  WHERE agent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bazis_saw_audit_links_doc ON public.bazis_saw_audit_links (onec_source_id, onec_ref_key)
  WHERE onec_ref_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bazis_saw_audit_links_correlation ON public.bazis_saw_audit_links (correlation_id)
  WHERE correlation_id IS NOT NULL;

INSERT INTO public.permissions_catalog
  (permission_name, domain, label, description, sort_order, is_dangerous, is_active)
SELECT v.permission_name, v.domain, v.label, v.description,
       (SELECT COALESCE(max(sort_order), 0) FROM public.permissions_catalog) + v.ord, v.is_dangerous, true
  FROM (VALUES
    (1, 'bazis_saw_orders.view', 'bazis', 'Заказы Базис-распила: просмотр',
     'Экран «Заказы Базис-распила»: заказы из папок Базис-Раскроя, материалы, связанный заказ 1С и контрагент', false),
    (2, 'bazis_saw_orders.view_financials', 'bazis', 'Заказы Базис-распила: суммы и оплата',
     'Сумма, оплачено и статус оплаты заказа 1С на экране «Заказы Базис-распила»', false),
    (3, 'bazis_saw_orders.manage', 'bazis', 'Заказы Базис-распила: связь с 1С вручную',
     'Привязать заказ к заказу 1С, отвязать, отметить «не заказ 1С», запустить пересопоставление', false),
    (4, 'bazis_saw_orders.agents.manage', 'bazis', 'Заказы Базис-распила: агенты на компьютерах',
     'Выдавать коды регистрации утилиты на компьютеры, отключать агентов, менять их режим', true)
  ) AS v(ord, permission_name, domain, label, description, is_dangerous)
ON CONFLICT (permission_name) DO UPDATE SET
  domain = EXCLUDED.domain, label = EXCLUDED.label, description = EXCLUDED.description,
  is_dangerous = EXCLUDED.is_dangerous, is_active = true, updated_at = now();

DO $$
DECLARE
  granted jsonb := '{}'::jsonb;
  before_json jsonb := '{}'::jsonb;
  diff jsonb := '{}'::jsonb;
  role_ids integer[] := '{}';
  r record;
  version_before integer;
BEGIN
  FOR r IN
    WITH wanted(role_code, permission_name) AS (
      VALUES
        ('superadmin', 'bazis_saw_orders.view'), ('admin', 'bazis_saw_orders.view'),
        ('top_manager', 'bazis_saw_orders.view'), ('manager', 'bazis_saw_orders.view'),
        -- The same roles that see order financials today (orders.view_financials).
        ('superadmin', 'bazis_saw_orders.view_financials'), ('admin', 'bazis_saw_orders.view_financials'),
        ('top_manager', 'bazis_saw_orders.view_financials'), ('manager', 'bazis_saw_orders.view_financials'),
        ('superadmin', 'bazis_saw_orders.manage'), ('admin', 'bazis_saw_orders.manage'),
        ('top_manager', 'bazis_saw_orders.manage'),
        ('superadmin', 'bazis_saw_orders.agents.manage'), ('admin', 'bazis_saw_orders.agents.manage')
    ), inserted AS (
      INSERT INTO public.role_permissions (role_id, permission_name, is_enabled)
      SELECT ro.role_id, w.permission_name, true
        FROM wanted w JOIN public.roles ro ON ro.role_code = w.role_code
      ON CONFLICT (role_id, permission_name) DO NOTHING
      RETURNING role_id, permission_name
    )
    SELECT i.role_id, i.permission_name, ro.role_code FROM inserted i JOIN public.roles ro USING (role_id)
     ORDER BY ro.role_code, i.permission_name
  LOOP
    granted := jsonb_set(granted, ARRAY[r.role_code], COALESCE(granted -> r.role_code, '{}'::jsonb) || jsonb_build_object(r.permission_name, true));
    before_json := jsonb_set(before_json, ARRAY[r.role_code], COALESCE(before_json -> r.role_code, '{}'::jsonb) || jsonb_build_object(r.permission_name, false));
    diff := diff || jsonb_build_object('rolePermissions.' || r.role_code || '.' || r.permission_name,
                                       jsonb_build_object('from', false, 'to', true));
    IF NOT r.role_id = ANY (role_ids) THEN role_ids := role_ids || r.role_id; END IF;
  END LOOP;

  IF cardinality(role_ids) = 0 THEN
    RETURN; -- all grants already present: nothing changes, nothing is audited
  END IF;

  SELECT version INTO version_before FROM public.permissions_state WHERE id = true;
  UPDATE public.permissions_state SET version = version + 1, updated_at = now() WHERE id = true;

  INSERT INTO public.audit_log (event, entity_type, entity_id, request_id, source, before_json, after_json, diff_json,
                                metadata_json)
  VALUES ('permissions.roles_matrix.update', 'role_permissions_matrix', 'all',
          'migration-300', 'migration',
          jsonb_build_object('rolePermissions', before_json),
          jsonb_build_object('rolePermissions', granted),
          diff,
          jsonb_build_object('correlationId', 'migration-300', 'operation', 'bazis_saw_orders_permissions',
            'roleIds', to_jsonb(role_ids), 'permissionsVersionBefore', version_before,
            'permissionsVersionAfter', version_before + 1));
END $$;

COMMIT;
