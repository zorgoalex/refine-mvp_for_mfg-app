-- «Заказы Базис-распила»: несколько раскроев в одной папке материала. Агент присылает каждый раскрой отдельным
-- материалом (materials[].cuttingVariant); действующим считается самый поздний по времени файла, человек может
-- выбрать другой. Здесь — признаки раскроя у материала и ручной выбор; итоги по действующим раскроям считаются при чтении.
-- Additive: new nullable columns (is_active has a constant default, no table rewrite) and one new table. An older
-- backend ignores them. Rerun-safe (IF NOT EXISTS).
-- Rollback boundary: a backend older than this migration rebuilds the materials without the cutting marks, so every
-- cutting counts again (as before the feature) until the next revision of the order reaches a newer backend. A
-- rollback of the backend therefore goes with BACKEND_ENABLE_BAZIS_SAW_ORDERS=false (the agents keep their queue).
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE public.bazis_saw_order_materials
  ADD COLUMN IF NOT EXISTS cutting_folder      text NULL,
  ADD COLUMN IF NOT EXISTS cutting_source_file text NULL,
  ADD COLUMN IF NOT EXISTS cutting_modified_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS is_active           boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS active_basis        text NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_bazis_saw_order_materials_active_basis') THEN
    ALTER TABLE public.bazis_saw_order_materials
      ADD CONSTRAINT ck_bazis_saw_order_materials_active_basis CHECK (active_basis IS NULL OR active_basis IN ('auto', 'manual'));
  END IF;
END $$;

-- The cutting a person chose for a material folder. No row = the latest one is taken automatically. A choice whose
-- cutting is no longer in the folder is removed when the revision is applied.
CREATE TABLE IF NOT EXISTS public.bazis_saw_order_cutting_choices (
  bazis_saw_order_id  bigint NOT NULL REFERENCES public.bazis_saw_orders(bazis_saw_order_id) ON DELETE CASCADE,
  cutting_folder      text NOT NULL,
  material_key        text NOT NULL,
  chosen_by           bigint NOT NULL REFERENCES public.users(user_id),
  chosen_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pk_bazis_saw_order_cutting_choices PRIMARY KEY (bazis_saw_order_id, cutting_folder)
);

COMMIT;
