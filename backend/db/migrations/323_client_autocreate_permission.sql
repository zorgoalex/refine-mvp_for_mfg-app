-- The service role of the automatic client ↔ 1C links (role_id 33, migration 310) may also create clients: the actor of
-- BACKEND_CLIENT_COUNTERPARTY_AUTOCREATE. Plan: spec_erp/plans/client-onec-autocreate/.
--
-- One right, clients.create. The backend seeds every catalog permission of a role as a disabled row, so the row exists and
-- is switched on here — ONCE: the audit row of this migration is the marker, a rerun changes nothing, and a right that the
-- owner switches off later in «Роли и права» stays off.
-- Nothing starts by itself: the background is off by default (BACKEND_CLIENT_COUNTERPARTY_AUTOCREATE=off).
-- Rollback: switch the background off; the previous backend ignores the right.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- permissions_state first (same lock order as the roles matrix and migrations 304/310/319/321)
SELECT 1 FROM public.permissions_state WHERE id = true FOR UPDATE;

DO $$
DECLARE
  version_before integer;
  was_enabled boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.roles WHERE role_id = 33 AND role_code = 'client_autolink_service') THEN
    RAISE EXCEPTION 'migration 323: the service role client_autolink_service (role_id 33, migration 310) is missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.permissions_catalog WHERE permission_name = 'clients.create') THEN
    RAISE EXCEPTION 'migration 323: permission clients.create is not in the catalog';
  END IF;

  -- A request id alone may come from outside; the source and the operation are written only by this migration.
  IF EXISTS (SELECT 1 FROM public.audit_log
              WHERE event = 'permissions.roles_matrix.update' AND entity_type = 'role_permissions_matrix' AND source = 'migration'
                AND request_id = 'migration-323' AND metadata_json->>'operation' = 'client_autocreate_permission') THEN
    RETURN;
  END IF;

  SELECT version INTO version_before FROM public.permissions_state WHERE id = true;
  SELECT is_enabled INTO was_enabled FROM public.role_permissions WHERE role_id = 33 AND permission_name = 'clients.create' FOR UPDATE;

  IF was_enabled IS NOT TRUE THEN
    INSERT INTO public.role_permissions (role_id, permission_name, is_enabled) VALUES (33, 'clients.create', true)
    ON CONFLICT (role_id, permission_name) DO UPDATE SET is_enabled = true;
    UPDATE public.permissions_state SET version = version + 1, updated_at = now() WHERE id = true;
  END IF;

  INSERT INTO public.audit_log (event, entity_type, entity_id, request_id, source, before_json, after_json, diff_json, metadata_json)
  VALUES ('permissions.roles_matrix.update', 'role_permissions_matrix', 'all', 'migration-323', 'migration',
          jsonb_build_object('rolePermissions', jsonb_build_object('client_autolink_service', jsonb_build_object('clients.create', coalesce(was_enabled, false)))),
          jsonb_build_object('rolePermissions', jsonb_build_object('client_autolink_service', jsonb_build_object('clients.create', true))),
          CASE WHEN was_enabled IS TRUE THEN '{}'::jsonb
               ELSE jsonb_build_object('rolePermissions.client_autolink_service.clients.create', jsonb_build_object('from', false, 'to', true)) END,
          jsonb_build_object('correlationId', 'migration-323', 'operation', 'client_autocreate_permission', 'roleIds', jsonb_build_array(33),
            'permissionsVersionBefore', version_before,
            'permissionsVersionAfter', version_before + CASE WHEN was_enabled IS TRUE THEN 0 ELSE 1 END));
END $$;

COMMIT;
