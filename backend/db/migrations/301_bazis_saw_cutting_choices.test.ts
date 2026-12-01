import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '301_bazis_saw_cutting_choices.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

describe('migration 301: several cuttings in one material folder', () => {
  it('is one transaction under bounded timeouts', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code).toContain("SET LOCAL statement_timeout = '60s';");
  });

  it('is additive and rerun-safe', () => {
    expect(code).not.toMatch(/\bDROP\b|\bDELETE FROM\b|\bTRUNCATE\b|\bUPDATE \w/);
    for (const column of code.match(/ADD COLUMN [^\n]*/g) ?? []) expect(column).toContain('IF NOT EXISTS');
    expect(code.match(/ADD COLUMN /g)).toHaveLength(5);
    expect(code).toContain('CREATE TABLE IF NOT EXISTS public.bazis_saw_order_cutting_choices (');
    // A constant default: PostgreSQL adds the column without rewriting the table.
    expect(code).toContain('is_active           boolean NOT NULL DEFAULT true');
  });

  it('never touches the 1C tables', () => {
    expect(code).not.toMatch(/onec_/);
  });

  it('is probed by the migration runner', () => {
    expect(runner).toContain('301_bazis_saw_cutting_choices*) probe_all');
    for (const column of ['cutting_folder', 'cutting_source_file', 'cutting_modified_at', 'is_active', 'active_basis']) {
      expect(runner).toContain(`$(q_col bazis_saw_order_materials ${column})`);
    }
    expect(runner).toContain('$(q_tbl bazis_saw_order_cutting_choices)');
  });
});
