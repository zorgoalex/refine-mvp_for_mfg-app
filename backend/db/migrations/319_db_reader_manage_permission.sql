-- 319: право «Агенты чтения БД: ключи» (db_reader.manage) — выдача и отзыв ключей внешних агентов, читающих всю
-- базу ERP через реплику (план spec_erp/plans/db-reader §§17.9, 18.1). Опасное, только явное назначение: в каталог,
-- но никакой роли (в т. ч. superadmin/admin) не выдаётся; backend (EXPLICIT_GRANT_ONLY_PERMISSIONS) тоже не выдаёт
-- его по умолчанию, и «Сбросить роль к умолчаниям» его снимает. Additive, rerun-safe.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- permissions_state first (same lock order as the roles matrix and migrations 304/310)
SELECT version FROM public.permissions_state WHERE id = true FOR UPDATE;

INSERT INTO public.permissions_catalog
  (permission_name, domain, label, description, sort_order, is_dangerous, is_active)
SELECT 'db_reader.manage', 'db_reader', 'Агенты чтения БД: ключи',
       'Выдавать и отзывать ключи внешних агентов, читающих всю базу ERP (без секретов) через копию только для чтения',
       (SELECT COALESCE(max(sort_order), 0) FROM public.permissions_catalog) + 1, true, true
ON CONFLICT (permission_name) DO UPDATE SET
  domain = EXCLUDED.domain, label = EXCLUDED.label, description = EXCLUDED.description,
  is_dangerous = true, is_active = true, updated_at = now();

COMMIT;
