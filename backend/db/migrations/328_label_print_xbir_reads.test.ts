import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '328_label_print_xbir_reads.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

describe('migration 328: readings of the order folders of the saw centre', () => {
  it('is one transaction under bounded timeouts', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code).toContain("SET LOCAL statement_timeout = '60s';");
  });

  it('only adds one table and three indexes, rerun-safe', () => {
    const statements = code.split(';').map((statement) => statement.trim()).filter(Boolean)
      .filter((statement) => !/^(BEGIN|COMMIT|SET LOCAL)/.test(statement));
    expect(statements).toHaveLength(4);
    expect(statements[0]).toMatch(/^CREATE TABLE IF NOT EXISTS public\.label_print_xbir_reads \(/);
    expect(statements[1]).toMatch(/^CREATE INDEX IF NOT EXISTS idx_label_print_xbir_reads_folder/);
    expect(statements[2]).toMatch(/^CREATE INDEX IF NOT EXISTS idx_label_print_events_labels/);
    expect(statements[3]).toMatch(/^CREATE INDEX IF NOT EXISTS idx_label_print_events_label_time/);
  });

  it('has an end-state probe and a post-apply check in the migration runner', () => {
    expect(runner).toMatch(/328_label_print_xbir_reads\*\) probe_all \\\n\s+"\$\(q_tbl label_print_xbir_reads\)" \\\n\s+"\$\(q_idx idx_label_print_xbir_reads_folder\)" \\\n\s+"\$\(q_idx idx_label_print_events_labels\)" \\\n\s+"\$\(q_idx idx_label_print_events_label_time\)"/);
    expect(runner.match(/328_label_print_xbir_reads\*\)/g)).toHaveLength(2);
  });
});
