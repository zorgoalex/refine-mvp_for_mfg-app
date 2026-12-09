import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '312_label_print_events_supersedes_index.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

describe('migration 312: label print events that replace a «job without a label»', () => {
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
    expect(statements[0]!.replace(/\s+/g, ' ')).toBe(
      "CREATE INDEX IF NOT EXISTS idx_label_print_events_supersedes ON public.label_print_events (station_id, lower(payload->>'supersedesEventId')) "
      + "WHERE event_type = 'label_printed' AND payload->>'supersedesEventId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'");
  });

  it('has an end-state probe and a post-apply check in the migration runner', () => {
    expect(runner).toMatch(/312_label_print_events_supersedes_index\*\) probe_all \\\n\s+"\$\(q_idx idx_label_print_events_supersedes\)"/);
    expect(runner.match(/312_label_print_events_supersedes_index\*\)/g)).toHaveLength(2);
  });
});
