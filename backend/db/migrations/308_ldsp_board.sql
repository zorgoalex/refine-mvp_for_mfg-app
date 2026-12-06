-- Доска «ЛДСП-работы»: заказы Базис-распила по этапам производства ЛДСП (к распилу → распилено → закромлено →
-- присажено → готово). Этап — свойство заказа распила целиком; строка состояния появляется при первом переносе,
-- заказ без строки стоит в «К распилу». Журнал переносов — отдельная таблица (нормализованные измерения аудита).
-- Additive: two new tables, two rights copied to the roles that hold the matching saw-order rights. Nothing of
-- bazis_saw_* or onec_* is changed. Rerun-safe.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS public.ldsp_board_cards (
  bazis_saw_order_id      bigint PRIMARY KEY REFERENCES public.bazis_saw_orders(bazis_saw_order_id) ON DELETE CASCADE,
  stage                   text NOT NULL,
  stage_changed_at        timestamptz NOT NULL DEFAULT now(),
  stage_changed_by        bigint NULL REFERENCES public.users(user_id) ON DELETE SET NULL,
  version                 integer NOT NULL DEFAULT 1,
  -- Состав заказа, для которого этап подтверждён: хеш производственного состава (набор деталей, итоги папки,
  -- материалы с действующими раскроями — считает backend) и версия заказа распила на тот момент.
  confirmed_fingerprint   text NULL,
  confirmed_order_version integer NOT NULL,
  created_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_ldsp_board_cards_stage CHECK (stage IN ('to_saw', 'sawn', 'edged', 'drilled', 'done')),
  CONSTRAINT ck_ldsp_board_cards_version CHECK (version >= 1)
);

CREATE INDEX IF NOT EXISTS idx_ldsp_board_cards_stage ON public.ldsp_board_cards (stage, stage_changed_at DESC);

CREATE TABLE IF NOT EXISTS public.ldsp_board_moves (
  move_id             bigserial PRIMARY KEY,
  bazis_saw_order_id  bigint NOT NULL REFERENCES public.bazis_saw_orders(bazis_saw_order_id) ON DELETE CASCADE,
  kind                text NOT NULL,
  from_stage          text NOT NULL,
  to_stage            text NOT NULL,
  origin              text NOT NULL DEFAULT 'manual',
  moved_by            bigint NULL REFERENCES public.users(user_id) ON DELETE SET NULL,
  moved_at            timestamptz NOT NULL DEFAULT now(),
  request_id          text NOT NULL,
  CONSTRAINT ck_ldsp_board_moves_kind CHECK (kind IN ('move', 'confirm_composition')),
  CONSTRAINT ck_ldsp_board_moves_from CHECK (from_stage IN ('to_saw', 'sawn', 'edged', 'drilled', 'done')),
  CONSTRAINT ck_ldsp_board_moves_to CHECK (to_stage IN ('to_saw', 'sawn', 'edged', 'drilled', 'done')),
  CONSTRAINT ck_ldsp_board_moves_origin CHECK (origin IN ('manual', 'auto_label_print'))
);

CREATE INDEX IF NOT EXISTS idx_ldsp_board_moves_order ON public.ldsp_board_moves (bazis_saw_order_id, moved_at DESC, move_id DESC);

INSERT INTO public.permissions_catalog
  (permission_name, domain, label, description, sort_order, is_dangerous, is_active)
SELECT v.permission_name, v.domain, v.label, v.description,
       (SELECT COALESCE(max(sort_order), 0) FROM public.permissions_catalog) + v.ord, v.is_dangerous, true
  FROM (VALUES
    (1, 'ldsp_board.view', 'bazis', 'ЛДСП-работы: просмотр',
     'Доска «ЛДСП-работы»: заказы Базис-распила по этапам (к распилу, распилено, закромлено, присажено, готово)', false),
    (2, 'ldsp_board.manage', 'bazis', 'ЛДСП-работы: перенос карточек',
     'Переносить заказы между этапами на доске «ЛДСП-работы» и подтверждать изменившийся состав заказа', false)
  ) AS v(ord, permission_name, domain, label, description, is_dangerous)
ON CONFLICT (permission_name) DO UPDATE SET
  domain = EXCLUDED.domain, label = EXCLUDED.label, description = EXCLUDED.description,
  is_dangerous = EXCLUDED.is_dangerous, is_active = true, updated_at = now();

-- The new rights go to the roles that have the matching right of «Заказы Базис-распила» switched on at the moment
-- of the migration: whoever sees the saw orders sees the board, whoever links them to 1C by hand moves the cards.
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
        JOIN (VALUES ('bazis_saw_orders.view', 'ldsp_board.view'),
                     ('bazis_saw_orders.manage', 'ldsp_board.manage')) AS m(old_name, new_name)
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
          'migration-308', 'migration',
          jsonb_build_object('rolePermissions', before_json),
          jsonb_build_object('rolePermissions', granted),
          diff,
          jsonb_build_object('correlationId', 'migration-308', 'operation', 'ldsp_board_permissions',
            'roleIds', to_jsonb(role_ids), 'permissionsVersionBefore', version_before,
            'permissionsVersionAfter', version_before + 1));
END $$;

COMMIT;
