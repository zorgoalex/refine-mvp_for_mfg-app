-- «Заказы Базис-распила»: файлы раскроя устаревшей версии заказа больше не действуют.
-- Папка с номером заказа в имени (21423-Ясень-темный) — один заказ, даже если его изменили и сохранили новой папкой
-- на другом компьютере или в другом каталоге; действует самая свежая версия оригинала. Прежняя папка остаётся
-- источником заказа (история, рабочие места). Её файлы .xbir раньше считались файлами заказа, и бирки,
-- напечатанные со старой версии, шли в «Распилено» новой (даже при том же наборе деталей, но другом раскрое).
-- Теперь файл оригинала (role = 'intake'), который не основной источник заказа (copy_state задан только у
-- неосновных), отдаётся с is_active = false — как файл недействующего раскроя: в «Распилено» и в правила доски он
-- не входит, журнал печати показывает его бирки «недействующий раскрой». Один и тот же файл у нескольких источников —
-- одна строка: действует, если он есть хоть у одного источника, чьи файлы действуют; номера бирок — как прежде, у
-- того источника, где они есть.
-- Копии нового цеха (role = 'workshop_copy') — как прежде: их файлы печатаются у станка.
-- Те же колонки и порядок, что в миграции 309, и тот же выбор строки; меняется только is_active.
-- No table, column or data change. An older backend reads the view as before. Rerun-safe. onec_* tables are not
-- touched.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE OR REPLACE VIEW public.bazis_saw_order_cutting_files AS
SELECT DISTINCT ON (s.bazis_saw_order_id, f.sha256, m.material_key)
       s.bazis_saw_order_id, f.sha256, m.material_key,
       m.is_active AND bool_or(NOT (s.role = 'intake' AND s.copy_state IS NOT NULL))
         OVER (PARTITION BY s.bazis_saw_order_id, f.sha256, m.material_key) AS is_active,
       m.piece_count,
       NULLIF(f.part_labels, '{}'::integer[]) AS part_labels
  FROM public.bazis_saw_order_source_files f
  JOIN public.bazis_saw_order_sources s ON s.bazis_saw_order_source_id = f.bazis_saw_order_source_id
                                       AND s.replaced_by_source_id IS NULL
  JOIN public.bazis_saw_order_materials m ON m.bazis_saw_order_id = s.bazis_saw_order_id
                                         AND m.material_key = f.material_key
 -- Один файл у нескольких источников — одна строка (ключ материала в заказе не повторяется); номера берутся у того
 -- источника, где они есть.
 ORDER BY s.bazis_saw_order_id, f.sha256, m.material_key,
          (cardinality(f.part_labels) > 0) DESC NULLS LAST, f.bazis_saw_order_source_id;

COMMIT;
