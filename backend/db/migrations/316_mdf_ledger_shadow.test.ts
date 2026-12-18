import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '316_mdf_ledger_shadow.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

describe('migration 316: MDF ledger shadow reconstructor', () => {
  it('is one transaction under bounded timeouts', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code).toContain("SET LOCAL statement_timeout = '60s';");
  });

  it('only creates its own tables, no data change, no reference to live ERP tables', () => {
    const created = [...code.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]).sort();
    expect(created).toEqual(['mdf_ledger_shadow_mismatches', 'mdf_ledger_shadow_runs', 'mdf_ledger_shadow_source_state']);
    expect(code).not.toMatch(/\bALTER\s+TABLE\b|\bDROP\s+TABLE\b|\bINSERT\s+INTO\b|\bUPDATE\s+\w+\s+SET\b/i);
    for (const [, table] of code.matchAll(/REFERENCES (\w+)/g)) expect(table).toBe('mdf_ledger_shadow_runs');
  });

  it('guards the source state by the ledger mode and leaves the report tables outside the guard', () => {
    expect(code).toMatch(/CREATE TRIGGER mdf_ledger_write_guard BEFORE INSERT OR UPDATE OR DELETE ON mdf_ledger_shadow_source_state/);
    expect(code).toMatch(/CREATE TRIGGER mdf_ledger_truncate_guard BEFORE TRUNCATE ON mdf_ledger_shadow_source_state/);
    expect(code).not.toMatch(/TRIGGER \w+ [^;]* ON mdf_ledger_shadow_(runs|mismatches)/);
    expect(code).toMatch(/REFERENCES mdf_ledger_shadow_runs \(run_id\) ON DELETE CASCADE/);
  });

  it('has an end-state probe and a post-apply check in the migration runner', () => {
    expect(runner).toMatch(/316_mdf_ledger_shadow\*\) probe_all \\\n\s+"\$\(q_tbl mdf_ledger_shadow_source_state\)"/);
    expect(runner.match(/316_mdf_ledger_shadow\*\)/g)).toHaveLength(2);
  });
});
