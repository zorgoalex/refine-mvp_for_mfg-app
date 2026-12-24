import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '325_cnc_chat_sawn_signal_reactions.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

describe('migration 325: the reaction itself in the «Распилено» journal', () => {
  it('is one transaction under bounded timeouts', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code).toContain("SET LOCAL statement_timeout = '60s';");
  });

  it('only adds one rerun-safe nullable column without a default', () => {
    const statements = code.split(';').map((statement) => statement.trim().replace(/\s+/g, ' ')).filter(Boolean)
      .filter((statement) => !/^(BEGIN|COMMIT|SET LOCAL)/.test(statement));
    expect(statements).toEqual([
      'ALTER TABLE public.cnc_chat_sawn_signals ADD COLUMN IF NOT EXISTS reactions text[]',
    ]);
  });

  it('has an end-state probe and a post-apply check in the migration runner', () => {
    expect(runner.match(/325_cnc_chat_sawn_signal_reactions\*\)/g)).toHaveLength(2);
    expect(runner).toContain('"$(q_col cnc_chat_sawn_signals reactions)"');
  });
});
