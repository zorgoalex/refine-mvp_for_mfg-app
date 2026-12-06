-- Role «Автопривязка клиентов к 1С» (client_autolink_service, role_id 33) and its service account
-- client_autolink_service: the actor of the automatic client ↔ 1C counterparty links
-- (BACKEND_CLIENT_COUNTERPARTY_AUTOLINK_ACTOR_USER_ID). Plan: spec_erp/plans/client-onec-autolink/.
--
-- The role has the two rights the background checks inside every link — clients.update and clients.onec_data.view —
-- and clients.view, which the permissions matrix always adds to clients.update (applyPermissionDependencies): with it
-- the role is closed under that rule, so a save of the matrix never changes it. Nothing else, no order/payment scopes.
-- It is a service role: the backend does not map it to a login role, so nobody can sign in with it; the account has no password (`!no-login`) and is a service account.
-- The rights stay editable in «Роли и права»; switching one of the two off stops the background at the next link.
-- Rollback: switch the background off (BACKEND_CLIENT_COUNTERPARTY_AUTOLINK=off); the role and the account may stay.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- The authorization state first, before any write to roles, rights or scopes, as every matrix save does: held to the
-- commit, so a concurrent matrix save waits for the whole migration (or the migration for it) and never in a cycle, and
-- the recorded version transition is the real one (code review R6, R7).
SELECT 1 FROM public.permissions_state WHERE id = true FOR UPDATE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.roles WHERE role_id = 33 AND role_code <> 'client_autolink_service') THEN
    RAISE EXCEPTION 'migration 310: role_id 33 is taken by another role';
  END IF;
  IF EXISTS (SELECT 1 FROM public.roles WHERE role_code = 'client_autolink_service' AND role_id <> 33) THEN
    RAISE EXCEPTION 'migration 310: role_code client_autolink_service exists with another role_id';
  END IF;
  IF EXISTS (SELECT 1 FROM public.users WHERE username = 'client_autolink_service' AND NOT is_service_account) THEN
    RAISE EXCEPTION 'migration 310: user client_autolink_service exists and is not a service account';
  END IF;
END $$;

INSERT INTO public.roles (role_id, role_code, role_name, role_description, is_active)
VALUES (33, 'client_autolink_service', 'Автопривязка клиентов к 1С',
        'Service role of the automatic client to 1C counterparty links: clients.view, clients.update, clients.onec_data.view only', true)
ON CONFLICT (role_id) DO NOTHING;

-- Never moves the identity sequence backwards.
SELECT setval('public.roles_role_id_seq',
              GREATEST((SELECT last_value FROM public.roles_role_id_seq), (SELECT max(role_id) FROM public.roles)));

-- Scopes: none of orders, payments, production (also seeded so by the backend for an unmapped role).
INSERT INTO public.role_policy_scopes (role_id, scope_key, scope_value)
SELECT 33, key, 'none'
FROM unnest(ARRAY['orders.view', 'orders.update', 'orders.export', 'orders.delete',
                  'payments.view', 'payments.create', 'payments.update', 'payments.delete',
                  'productionTasks.view', 'productionTasks.update']) AS key
ON CONFLICT (role_id, scope_key) DO NOTHING;

-- The rights, the service account, and the audit of what really changed (a rerun changes and audits nothing).
DO $$
DECLARE
  granted text[];
  before_json jsonb := '{}'::jsonb;
  after_json jsonb := '{}'::jsonb;
  diff jsonb := '{}'::jsonb;
  version_before integer;
  account_id bigint;
  account_active boolean;
  moved_id bigint;
  moved_role_before integer;
BEGIN
  -- Locked by this transaction since its start (above).
  SELECT version INTO version_before FROM public.permissions_state WHERE id = true FOR UPDATE;

  -- The three rights; the backend seeds every other catalog permission of the role as disabled.
  WITH inserted AS (
    INSERT INTO public.role_permissions (role_id, permission_name, is_enabled)
    SELECT 33, pc.permission_name, true
      FROM public.permissions_catalog pc
     WHERE pc.permission_name IN ('clients.view', 'clients.update', 'clients.onec_data.view')
    ON CONFLICT (role_id, permission_name) DO NOTHING
    RETURNING permission_name)
  SELECT coalesce(array_agg(permission_name ORDER BY permission_name), '{}') INTO granted FROM inserted;

  -- The service account: created once; an existing one (stage, made by hand on another role) is moved to the role.
  INSERT INTO public.users (username, password_hash, role_id, is_active, email, login_policy, is_service_account, full_name)
  VALUES ('client_autolink_service', '!no-login', 33, true, 'client-autolink-service@service.invalid', 'local', true,
          'Автопривязка клиентов к 1С')
  ON CONFLICT (username) DO NOTHING
  RETURNING user_id, is_active INTO account_id, account_active;

  WITH old AS (
    SELECT user_id, role_id FROM public.users
     WHERE username = 'client_autolink_service' AND is_service_account AND role_id <> 33 FOR UPDATE)
  UPDATE public.users u SET role_id = 33, updated_at = now()
    FROM old WHERE u.user_id = old.user_id
  RETURNING u.user_id, old.role_id INTO moved_id, moved_role_before;

  IF cardinality(granted) = 0 AND account_id IS NULL AND moved_id IS NULL THEN
    RETURN; -- nothing changed: nothing is audited
  END IF;

  UPDATE public.permissions_state SET version = version + 1, updated_at = now() WHERE id = true;

  IF cardinality(granted) > 0 THEN
    SELECT jsonb_object_agg(g, false), jsonb_object_agg(g, true),
           jsonb_object_agg('rolePermissions.client_autolink_service.' || g, jsonb_build_object('from', false, 'to', true))
      INTO before_json, after_json, diff
      FROM unnest(granted) AS g;
    INSERT INTO public.audit_log (event, entity_type, entity_id, request_id, source, before_json, after_json, diff_json, metadata_json)
    VALUES ('permissions.roles_matrix.update', 'role_permissions_matrix', 'all', 'migration-310', 'migration',
            jsonb_build_object('rolePermissions', jsonb_build_object('client_autolink_service', before_json)),
            jsonb_build_object('rolePermissions', jsonb_build_object('client_autolink_service', after_json)),
            diff,
            jsonb_build_object('correlationId', 'migration-310', 'operation', 'client_autolink_service_role',
              'roleIds', jsonb_build_array(33), 'permissionsVersionBefore', version_before,
              'permissionsVersionAfter', version_before + 1));
  END IF;

  IF account_id IS NOT NULL THEN
    INSERT INTO public.audit_log (event, entity_type, entity_id, request_id, source, related_user_id, after_json, diff_json, metadata_json)
    VALUES ('users.create', 'user', account_id::text, 'migration-310', 'migration', account_id,
            jsonb_build_object('username', 'client_autolink_service', 'roleId', 33, 'role', 'client_autolink_service',
              'isActive', account_active, 'isServiceAccount', true),
            jsonb_build_object('roleId', jsonb_build_object('from', null, 'to', 33)),
            jsonb_build_object('correlationId', 'migration-310', 'accessChanges', jsonb_build_array('created'),
              'permissionsVersionBefore', version_before, 'permissionsVersionAfter', version_before + 1));
  END IF;

  IF moved_id IS NOT NULL THEN
    INSERT INTO public.audit_log (event, entity_type, entity_id, request_id, source, related_user_id, before_json, after_json, diff_json, metadata_json)
    VALUES ('users.update', 'user', moved_id::text, 'migration-310', 'migration', moved_id,
            jsonb_build_object('roleId', moved_role_before),
            jsonb_build_object('roleId', 33, 'role', 'client_autolink_service'),
            jsonb_build_object('roleId', jsonb_build_object('from', moved_role_before, 'to', 33)),
            jsonb_build_object('correlationId', 'migration-310', 'accessChanges', jsonb_build_array('role'),
              'permissionsVersionBefore', version_before, 'permissionsVersionAfter', version_before + 1));
  END IF;
END $$;

COMMIT;
