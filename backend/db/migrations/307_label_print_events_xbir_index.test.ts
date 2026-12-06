import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '307_label_print_events_xbir_index.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

describe('migration 307: label print events by the hash of the cutting file', () => {
  it('is one transaction under bounded timeouts', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code).toContain("SET LOCAL statement_timeout = '60s';");
  });

  it('only adds one rerun-safe partial index on the events of this module', () => {
    const statements = code.split(';').map((statement) => statement.trim()).filter(Boolean)
      .filter((statement) => !/^(BEGIN|COMMIT|SET LOCAL)/.test(statement));
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(/^CREATE INDEX IF NOT EXISTS idx_label_print_events_xbir\s+ON public\.label_print_events \(xbir_sha256\)\s+WHERE event_type = 'label_printed' AND xbir_sha256 IS NOT NULL$/);
  });

  it('has an end-state probe and a post-apply check in the migration runner', () => {
    expect(runner).toMatch(/307_label_print_events_xbir_index\*\) probe_all \\\n\s+"\$\(q_idx idx_label_print_events_xbir\)"/);
    expect(runner.match(/307_label_print_events_xbir_index\*\)/g)).toHaveLength(2);
  });
});
