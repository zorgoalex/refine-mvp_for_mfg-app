import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '302_bazis_saw_order_created_at.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

describe('migration 302: creation time of a Bazis saw order', () => {
  it('is one transaction under bounded timeouts', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code).toContain("SET LOCAL statement_timeout = '60s';");
  });

  it('adds one nullable column and nothing else', () => {
    expect(code).not.toMatch(/\bDROP\b|\bDELETE FROM\b|\bTRUNCATE\b|\bUPDATE \w|\bDEFAULT\b|NOT NULL/);
    expect(code.match(/ADD COLUMN /g)).toHaveLength(1);
    expect(code).toContain('ADD COLUMN IF NOT EXISTS order_created_at timestamptz NULL;');
    expect(code).not.toMatch(/onec_/);
  });

  it('is probed by the migration runner', () => {
    expect(runner).toContain('302_bazis_saw_order_created_at*) probe_all');
    expect(runner).toContain('$(q_col bazis_saw_orders order_created_at)');
  });
});
