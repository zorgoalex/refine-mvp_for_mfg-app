import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '320_bazis_saw_cutting_files_in_force.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

describe('migration 320: the cutting files of an original that is not the main source do not count', () => {
  it('is one transaction under bounded timeouts', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code).toContain("SET LOCAL statement_timeout = '60s';");
  });

  it('only replaces the view: no table, column or data change', () => {
    expect(code).not.toMatch(/\bDROP\b|\bDELETE FROM\b|\bTRUNCATE\b|\bUPDATE \w|\bINSERT\b|\bALTER\b|\bCREATE TABLE\b|\bCREATE INDEX\b/);
    expect(code.match(/CREATE OR REPLACE VIEW /g)).toHaveLength(1);
    expect(code).not.toMatch(/onec_/);
  });

  it('keeps the columns of the view in their order; a non-main original gives is_active = false', () => {
    const flat = code.replace(/\s+/g, ' ');
    expect(flat).toContain('SELECT DISTINCT ON (s.bazis_saw_order_id, f.sha256, m.material_key) s.bazis_saw_order_id, f.sha256, m.material_key, '
      + "m.is_active AND bool_or(NOT (s.role = 'intake' AND s.copy_state IS NOT NULL)) "
      + 'OVER (PARTITION BY s.bazis_saw_order_id, f.sha256, m.material_key) AS is_active, m.piece_count, '
      + "NULLIF(f.part_labels, '{}'::integer[]) AS part_labels FROM");
    // The row of a file is chosen as in migration 309: the one with the label numbers.
    expect(flat).toContain('ORDER BY s.bazis_saw_order_id, f.sha256, m.material_key, (cardinality(f.part_labels) > 0) DESC NULLS LAST, f.bazis_saw_order_source_id;');
    expect(code).toContain('s.replaced_by_source_id IS NULL');
  });

  it('is probed by the migration runner', () => {
    expect(runner).toContain('320_bazis_saw_cutting_files_in_force*) probe_all');
    // The end state is the windowed rule (an earlier draft without the window is not taken for it).
    expect(runner).toContain("pg_get_viewdef('public.bazis_saw_order_cutting_files'::regclass) LIKE '%bool_or((NOT ((s.role = ''intake''::text) AND (s.copy_state IS NOT NULL)))) OVER (PARTITION BY%'");
  });
});
