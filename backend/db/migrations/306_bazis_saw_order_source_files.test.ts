import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '306_bazis_saw_order_source_files.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

describe('migration 306: cutting files of a Bazis saw order source', () => {
  it('is one transaction under bounded timeouts', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code).toContain("SET LOCAL statement_timeout = '60s';");
  });

  it('adds one table, one index, one nullable column and the view for readers, and changes no data', () => {
    expect(code).not.toMatch(/\bDROP\b|\bDELETE FROM\b|\bTRUNCATE\b|\bUPDATE \w|\bINSERT\b|\bDEFAULT\b/);
    expect(code.match(/CREATE TABLE IF NOT EXISTS /g)).toHaveLength(1);
    expect(code.match(/CREATE INDEX IF NOT EXISTS /g)).toHaveLength(1);
    expect(code.match(/ADD COLUMN /g)).toHaveLength(1);
    expect(code).toContain('ADD COLUMN IF NOT EXISTS files_revision_no integer NULL;');
    expect(code).toContain('PRIMARY KEY (bazis_saw_order_source_id, relative_path)');
    expect(code).toContain("CHECK (sha256 ~ '^[0-9a-f]{64}$')");
    expect(code).not.toMatch(/onec_/);
    expect(code.match(/CREATE OR REPLACE VIEW /g)).toHaveLength(1);
    expect(code).toContain('CREATE OR REPLACE VIEW public.bazis_saw_order_cutting_files AS');
    expect(code).toContain('s.replaced_by_source_id IS NULL');
  });

  it('is probed by the migration runner', () => {
    expect(runner).toContain('306_bazis_saw_order_source_files*) probe_all');
    expect(runner).toContain('$(q_tbl bazis_saw_order_source_files)');
    expect(runner).toContain('$(q_col bazis_saw_order_sources files_revision_no)');
    expect(runner).toContain('$(q_tbl bazis_saw_order_cutting_files)');
  });
});
