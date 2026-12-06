-- «Заказы Базис-распила»: файлы раскроя (.xbir) последней ревизии каждого источника заказа с их SHA-256.
-- Утилита печати бирок на пильном центре присылает в событии «бирка напечатана» хеш файла .xbir, из которого взята
-- бирка; по хешу событие привязывается к заказу распила и материалу — и по оригиналу, и по копии нового цеха.
-- bazis_saw_order_sources.files_revision_no — номер ревизии, из которой взяты файлы источника: по нему backend сам
-- дозаполняет источники, принятые до этой миграции.
-- Additive: one new table, one nullable column, no rewrite, no data change. An older backend ignores both.
-- Rerun-safe (IF NOT EXISTS). onec_* tables are not touched.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS public.bazis_saw_order_source_files (
  bazis_saw_order_source_id bigint NOT NULL
    REFERENCES public.bazis_saw_order_sources(bazis_saw_order_source_id) ON DELETE CASCADE,
  relative_path             text NOT NULL,
  sha256                    text NOT NULL,
  -- Ключ материала ровно как в bazis_saw_order_materials.material_key; NULL — файл не отнесён ни к одному материалу.
  material_key              text NULL,
  CONSTRAINT pk_bazis_saw_order_source_files PRIMARY KEY (bazis_saw_order_source_id, relative_path),
  CONSTRAINT ck_bazis_saw_order_source_files_sha256 CHECK (sha256 ~ '^[0-9a-f]{64}$')
);

CREATE INDEX IF NOT EXISTS idx_bazis_saw_order_source_files_sha256
  ON public.bazis_saw_order_source_files (sha256);

ALTER TABLE public.bazis_saw_order_sources
  ADD COLUMN IF NOT EXISTS files_revision_no integer NULL;

-- Контракт для читателей (учёт печати бирок): какому материалу ЗАКАЗА принадлежит файл раскроя с данным хешем.
-- Файл берётся у любого действующего источника заказа, а материал — только из текущих материалов заказа (они
-- собраны из основного источника). Ключ материала у копии может отличаться от ключа оригинала (в оригинале появился
-- второй раскрой): тогда связь даёт строка оригинала с тем же хешем. Хеш, которого нет ни в одной строке, — «другая
-- версия ведомости».
CREATE OR REPLACE VIEW public.bazis_saw_order_cutting_files AS
SELECT DISTINCT s.bazis_saw_order_id, f.sha256, m.material_key, m.is_active, m.piece_count
  FROM public.bazis_saw_order_source_files f
  JOIN public.bazis_saw_order_sources s ON s.bazis_saw_order_source_id = f.bazis_saw_order_source_id
                                       AND s.replaced_by_source_id IS NULL
  JOIN public.bazis_saw_order_materials m ON m.bazis_saw_order_id = s.bazis_saw_order_id
                                         AND m.material_key = f.material_key;

COMMIT;
