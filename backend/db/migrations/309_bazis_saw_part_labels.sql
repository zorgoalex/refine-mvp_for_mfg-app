-- «Заказы Базис-распила»: номера бирок ДЕТАЛЕЙ у каждого файла раскроя (.xbir).
-- Бирки деталей и обрезков одного файла нумеруются в одной последовательности, поэтому по номеру бирки нельзя
-- понять, деталь это или обрезок, а число напечатанных бирок бывает больше числа деталей. Здесь хранится список
-- номеров бирок деталей (parts[].placements[].label документа заказа): учёт печати бирок считает «Распилено» только
-- по ним.
-- part_labels: NULL — строку записал backend до этой миграции (он дозаполнит её сам, в фоне); пустой массив —
-- в документе нет номеров бирок этого материала. Представление отдаёт NULL в обоих случаях: «номера неизвестны».
-- Additive: one nullable column, the view gets one column at its end. No rewrite, no data change. An older backend
-- ignores the column. Rerun-safe. onec_* tables are not touched.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE public.bazis_saw_order_source_files
  ADD COLUMN IF NOT EXISTS part_labels integer[] NULL;

-- Тот же контракт, что в миграции 306, плюс part_labels последней колонкой (прежние колонки и их порядок не меняются).
CREATE OR REPLACE VIEW public.bazis_saw_order_cutting_files AS
SELECT DISTINCT ON (s.bazis_saw_order_id, f.sha256, m.material_key)
       s.bazis_saw_order_id, f.sha256, m.material_key, m.is_active, m.piece_count,
       NULLIF(f.part_labels, '{}'::integer[]) AS part_labels
  FROM public.bazis_saw_order_source_files f
  JOIN public.bazis_saw_order_sources s ON s.bazis_saw_order_source_id = f.bazis_saw_order_source_id
                                       AND s.replaced_by_source_id IS NULL
  JOIN public.bazis_saw_order_materials m ON m.bazis_saw_order_id = s.bazis_saw_order_id
                                         AND m.material_key = f.material_key
 -- Один файл у оригинала и у копии — одна строка, как и прежде (ключ материала в заказе не повторяется); номера
 -- берутся у того источника, где они есть.
 ORDER BY s.bazis_saw_order_id, f.sha256, m.material_key,
          (cardinality(f.part_labels) > 0) DESC NULLS LAST, f.bazis_saw_order_source_id;

COMMIT;
