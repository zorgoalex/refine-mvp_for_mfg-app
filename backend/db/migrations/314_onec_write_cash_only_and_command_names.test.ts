import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '314_onec_write_cash_only_and_command_names.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');
const RC3 = ['counterparty.ensure', 'nomenclature.create', 'customer_order.create', 'customer_order.set_state', 'customer_payment.create'];

describe('migration 314: 1C write slice C1', () => {
  it('is one transaction under bounded timeouts', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code).toContain("SET LOCAL statement_timeout = '60s';");
  });

  it('keeps the old command type pattern and adds exactly the five rc3 names', () => {
    expect(code).toContain("command_type ~ '^[a-z][a-z0-9_]{0,63}$'");
    const list = code.match(/command_type IN \(([^)]*)\)/)?.[1] ?? '';
    expect(list.match(/'[^']+'/g)?.map((name) => name.slice(1, -1)).sort()).toEqual([...RC3].sort());
  });

  it('adds a nullable settlement kind limited to cash and bank, without filling it', () => {
    expect(code).toMatch(/ADD COLUMN IF NOT EXISTS settlement_kind text;/);
    expect(code).toMatch(/CHECK \(settlement_kind IS NULL OR settlement_kind IN \('cash', 'bank'\)\)/);
    expect(code).not.toMatch(/UPDATE public\.payment_types/);
  });

  it('makes the settlement kind backend-owned: any change needs the GUC of the command', () => {
    expect(code).toContain("current_setting('erp.payment_settlement_kind', true)");
    expect(code).toMatch(/BEFORE INSERT OR UPDATE ON public\.payment_types/);
    expect(code).toContain("ERRCODE = '42501'");
  });

  it('has an end-state probe and a post-apply check in the runner', () => {
    expect(runner.match(/314_onec_write_cash_only_and_command_names\*\)/g)).toHaveLength(2);
    expect(runner).toContain('$(q_col payment_types settlement_kind)');
  });
});
