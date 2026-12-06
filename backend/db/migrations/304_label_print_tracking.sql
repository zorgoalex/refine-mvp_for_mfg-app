-- «Печать бирок»: журнал заданий печати бирок, которые присылает утилита-агент с компьютера пильного центра,
-- станки, их агенты и права экрана.
-- Additive: only new tables, indexes and permissions. Nothing existing is altered, so an older backend ignores it
-- and the feature stays off until BACKEND_ENABLE_LABEL_PRINT_TRACKING is set. Rerun-safe (IF NOT EXISTS / ON CONFLICT).
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- permissions_state first (same lock order as the roles matrix and migrations 249/251/252/253/267/269/300).
SELECT version FROM public.permissions_state WHERE id = true FOR UPDATE;

-- A machine whose label printer is watched. It is the space event ids are unique in: it outlives a reinstall of
-- the agent, so events the reinstalled agent sends again are still recognised as repeats.
CREATE TABLE IF NOT EXISTS public.label_print_stations (
  station_id   bigserial PRIMARY KEY,
  code         text NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,49}$'),
  title        text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  -- Settings the agent reads (orders folder, CSV export); a change makes a new configuration version.
  config       jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(config) = 'object'),
  config_version integer NOT NULL DEFAULT 1 CHECK (config_version >= 1),
  created_by   bigint NOT NULL REFERENCES public.users(user_id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_label_print_stations_code ON public.label_print_stations (lower(code));

-- The agent installed on the machine's computer. The key itself is never stored: only its SHA-256.
CREATE TABLE IF NOT EXISTS public.label_print_agents (
  agent_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id      bigint NOT NULL REFERENCES public.label_print_stations(station_id),
  machine_name    text NOT NULL CHECK (char_length(machine_name) BETWEEN 1 AND 200),
  secret_sha256   bytea NOT NULL CHECK (octet_length(secret_sha256) = 32),
  mode            text NOT NULL DEFAULT 'enabled' CHECK (mode IN ('enabled', 'disabled')),
  agent_version   text NULL,
  last_heartbeat  jsonb NULL,
  last_heartbeat_at timestamptz NULL,
  registered_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz NULL,
  revoked_at      timestamptz NULL,
  revoked_by      bigint NULL REFERENCES public.users(user_id),
  -- 'manual': an administrator switched it off; 'superseded': the station registered again with a new code.
  revoked_reason  text NULL CHECK (revoked_reason IN ('manual', 'superseded')),
  superseded_by   uuid NULL REFERENCES public.label_print_agents(agent_id),
  CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_label_print_agents_secret ON public.label_print_agents (secret_sha256);
-- One working agent per station: a new registration for the station supersedes the previous agent.
CREATE UNIQUE INDEX IF NOT EXISTS uq_label_print_agents_station_active
  ON public.label_print_agents (station_id) WHERE revoked_at IS NULL;

-- One-time registration codes: an administrator issues one for a station, the installer spends it.
CREATE TABLE IF NOT EXISTS public.label_print_registration_codes (
  code_id           bigserial PRIMARY KEY,
  code_sha256       bytea NOT NULL CHECK (octet_length(code_sha256) = 32),
  station_id        bigint NOT NULL REFERENCES public.label_print_stations(station_id),
  note              text NULL,
  created_by        bigint NOT NULL REFERENCES public.users(user_id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL,
  used_at           timestamptz NULL,
  used_by_agent_id  uuid NULL REFERENCES public.label_print_agents(agent_id),
  CHECK ((used_at IS NULL) = (used_by_agent_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_label_print_registration_codes_code
  ON public.label_print_registration_codes (code_sha256);

-- Events exactly as received. Rows are never changed: which saw order a label belongs to is worked out when it
-- is read, from these fields and the current state of the order, so nothing here can go stale.
CREATE TABLE IF NOT EXISTS public.label_print_events (
  station_id      bigint NOT NULL REFERENCES public.label_print_stations(station_id),
  event_id        uuid NOT NULL,
  -- The agent that delivered it (after a reinstall: another agent of the same station).
  agent_id        uuid NOT NULL REFERENCES public.label_print_agents(agent_id),
  -- SHA-256 of the canonical JSON of the event: a repeat must carry the same content.
  payload_sha256  text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  event_type      text NOT NULL CHECK (event_type IN ('label_printed', 'job_without_label', 'label_opened_not_printed',
                                                      'print_error', 'shift_closed')),
  occurred_at     timestamptz NOT NULL,
  received_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  request_id      text NULL,
  payload         jsonb NOT NULL,
  print_job_id    bigint NULL,
  printer         text NULL,
  order_folder    text NULL,
  map_folder      text NULL,
  label_no        integer NULL,
  part_guid       uuid NULL,
  reprint_no      integer NULL,
  xbir_file_name  text NULL,
  xbir_sha256     text NULL CHECK (xbir_sha256 ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (station_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_label_print_events_time ON public.label_print_events (occurred_at DESC, event_id);
CREATE INDEX IF NOT EXISTS idx_label_print_events_folder ON public.label_print_events (order_folder, occurred_at)
  WHERE order_folder IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_label_print_events_part ON public.label_print_events (part_guid)
  WHERE part_guid IS NOT NULL;

-- Normalized audit dimensions (like bazis_saw_audit_links): what an audit row is about, not only in its JSON.
CREATE TABLE IF NOT EXISTS public.label_print_audit_links (
  audit_id        uuid PRIMARY KEY REFERENCES public.audit_log(audit_id) ON DELETE CASCADE,
  actor_kind      text NOT NULL CHECK (actor_kind IN ('user', 'agent', 'system')),
  agent_id        uuid NULL,
  station_id      bigint NULL,
  code_id         bigint NULL,
  event_id        uuid NULL,
  request_id      text NULL,
  correlation_id  text NULL
);
CREATE INDEX IF NOT EXISTS idx_label_print_audit_links_agent ON public.label_print_audit_links (agent_id)
  WHERE agent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_label_print_audit_links_station ON public.label_print_audit_links (station_id)
  WHERE station_id IS NOT NULL;

INSERT INTO public.permissions_catalog
  (permission_name, domain, label, description, sort_order, is_dangerous, is_active)
SELECT v.permission_name, v.domain, v.label, v.description,
       (SELECT COALESCE(max(sort_order), 0) FROM public.permissions_catalog) + v.ord, v.is_dangerous, true
  FROM (VALUES
    (1, 'label_print.view', 'bazis', 'Печать бирок: просмотр',
     'Экран «Печать бирок»: журнал заданий печати бирок пильного центра, итоги за день, состояние станка', false),
    (2, 'label_print.agents.manage', 'bazis', 'Печать бирок: станки и агенты',
     'Заводить станки, выдавать коды регистрации утилиты, отключать агентов, менять их настройки', true)
  ) AS v(ord, permission_name, domain, label, description, is_dangerous)
ON CONFLICT (permission_name) DO UPDATE SET
  domain = EXCLUDED.domain, label = EXCLUDED.label, description = EXCLUDED.description,
  is_dangerous = EXCLUDED.is_dangerous, is_active = true, updated_at = now();

-- The new rights go to the roles that have the matching right of «Заказы Базис-распила» switched on at the moment
-- of the migration (decision of the owner, 05.12.2026): whoever sees the saw orders sees the label prints.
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
    WITH wanted(role_id, permission_name) AS (
      SELECT rp.role_id, m.new_name
        FROM public.role_permissions rp
        JOIN (VALUES ('bazis_saw_orders.view', 'label_print.view'),
                     ('bazis_saw_orders.agents.manage', 'label_print.agents.manage')) AS m(old_name, new_name)
          ON m.old_name = rp.permission_name
       WHERE rp.is_enabled
    ), inserted AS (
      INSERT INTO public.role_permissions (role_id, permission_name, is_enabled)
      SELECT w.role_id, w.permission_name, true FROM wanted w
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
          'migration-304', 'migration',
          jsonb_build_object('rolePermissions', before_json),
          jsonb_build_object('rolePermissions', granted),
          diff,
          jsonb_build_object('correlationId', 'migration-304', 'operation', 'label_print_permissions',
            'roleIds', to_jsonb(role_ids), 'permissionsVersionBefore', version_before,
            'permissionsVersionAfter', version_before + 1));
END $$;

COMMIT;
