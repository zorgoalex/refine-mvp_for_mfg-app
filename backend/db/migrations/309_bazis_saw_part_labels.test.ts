import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '309_bazis_saw_part_labels.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

describe('migration 309: label numbers of the parts of a cutting file', () => {
  it('is one transaction under bounded timeouts', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code).toContain("SET LOCAL statement_timeout = '60s';");
  });

  it('adds one nullable column and changes no data', () => {
    expect(code).not.toMatch(/\bDROP\b|\bDELETE FROM\b|\bTRUNCATE\b|\bUPDATE \w|\bINSERT\b|\bDEFAULT\b|\bCREATE TABLE\b|\bCREATE INDEX\b/);
    expect(code.match(/ADD COLUMN /g)).toHaveLength(1);
    expect(code).toContain('ADD COLUMN IF NOT EXISTS part_labels integer[] NULL;');
    expect(code).not.toMatch(/onec_/);
  });

  it('keeps the columns of the view and adds part_labels as the last one', () => {
    expect(code.match(/CREATE OR REPLACE VIEW /g)).toHaveLength(1);
    expect(code.replace(/\s+/g, ' ')).toContain(
      "SELECT DISTINCT ON (s.bazis_saw_order_id, f.sha256, m.material_key) s.bazis_saw_order_id, f.sha256, m.material_key, m.is_active, m.piece_count, NULLIF(f.part_labels, '{}'::integer[]) AS part_labels FROM");
    expect(code).toContain('(cardinality(f.part_labels) > 0) DESC NULLS LAST');
    expect(code).toContain('s.replaced_by_source_id IS NULL');
  });

  it('is probed by the migration runner', () => {
    expect(runner).toContain('309_bazis_saw_part_labels*) probe_all');
    expect(runner).toContain('$(q_col bazis_saw_order_source_files part_labels)');
    expect(runner).toContain('$(q_col bazis_saw_order_cutting_files part_labels)');
  });
});
