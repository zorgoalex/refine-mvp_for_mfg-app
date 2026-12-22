import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '317_cnc_chat_sawn_reactions.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

describe('migration 317: configurable «Распилено» reactions', () => {
  it('is one transaction under bounded timeouts', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code).toContain("SET LOCAL statement_timeout = '60s';");
  });

  it('only adds rerun-safe columns with constant defaults', () => {
    const statements = code.split(';').map((statement) => statement.trim().replace(/\s+/g, ' ')).filter(Boolean)
      .filter((statement) => !/^(BEGIN|COMMIT|SET LOCAL)/.test(statement));
    expect(statements).toEqual([
      'ALTER TABLE public.cnc_chat_signal_messages ADD COLUMN IF NOT EXISTS reactions_revision integer NOT NULL DEFAULT 0',
      'ALTER TABLE public.cnc_chat_signal_messages ADD COLUMN IF NOT EXISTS return_reset_suppressed boolean NOT NULL DEFAULT false',
      'ALTER TABLE public.cnc_chat_signal_messages ADD COLUMN IF NOT EXISTS reaction_baseline boolean NOT NULL DEFAULT false',
      'ALTER TABLE public.cnc_chat_signal_claims ADD COLUMN IF NOT EXISTS reactions_revision integer NOT NULL DEFAULT 0',
    ]);
  });

  it('has an end-state probe and a post-apply check in the migration runner', () => {
    expect(runner.match(/317_cnc_chat_sawn_reactions\*\)/g)).toHaveLength(2);
    expect(runner).toContain('"$(q_col cnc_chat_signal_messages reactions_revision)"');
    expect(runner).toContain('"$(q_col cnc_chat_signal_messages return_reset_suppressed)"');
    expect(runner).toContain('"$(q_col cnc_chat_signal_messages reaction_baseline)"');
    expect(runner).toContain('"$(q_col cnc_chat_signal_claims reactions_revision)"');
  });
});
