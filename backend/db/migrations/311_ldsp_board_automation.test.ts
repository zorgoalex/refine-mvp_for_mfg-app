import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '311_ldsp_board_automation.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const previous = readFileSync(resolve(__dirname, '257_status_automation_clear_details_action.sql'), 'utf8');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

describe('migration 311: «ЛДСП-работы» moved by the rules of «Автостатусы»', () => {
  it('is one transaction under bounded timeouts', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code).toContain("SET LOCAL statement_timeout = '60s';");
  });

  it('keeps every action a rule could have before and adds the move of a board card', () => {
    const actions = (text: string) => [...text.match(/CHECK \(action_type IN \(([\s\S]*?)\)\)/)![1]!.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
    expect(actions(code)).toEqual([...actions(previous), 'move_ldsp_board_card']);
  });

  it('adds the origin and the rule to the journal of moves and a table of the runs of rules; deletes nothing', () => {
    expect(code).not.toMatch(/\bDROP TABLE\b|\bDROP COLUMN\b|\bDELETE FROM\b|\bTRUNCATE\b|\bUPDATE\b/);
    expect(code).toContain("CHECK (origin IN ('manual', 'auto_label_print', 'automation'))");
    expect(code).toMatch(/ADD COLUMN IF NOT EXISTS automation_rule_id bigint NULL,\s+ADD COLUMN IF NOT EXISTS automation_rule_name text NULL;/);
    expect([...code.matchAll(/CREATE TABLE IF NOT EXISTS public\.(\w+)/g)].map((match) => match[1])).toEqual(['ldsp_board_rule_runs']);
    expect(code).toContain('PRIMARY KEY (bazis_saw_order_id, rule_id)');
    expect(code).toContain("CHECK (outcome IN ('moved', 'skipped'))");
    expect(code).not.toMatch(/\b(INTO|UPDATE|ALTER TABLE)\s+(public\.)?(bazis_|onec_|label_print_)/i);
  });

  it('is probed by the migration runner', () => {
    expect(runner).toContain('311_ldsp_board_automation*) probe_all');
    expect(runner).toContain("LIKE '%move_ldsp_board_card%'");
    expect(runner).toContain('$(q_tbl ldsp_board_rule_runs)');
    expect(runner).toContain('$(q_col ldsp_board_moves automation_rule_id)');
    expect(runner.match(/311_ldsp_board_automation\*\)/g)).toHaveLength(2);
  });
});
