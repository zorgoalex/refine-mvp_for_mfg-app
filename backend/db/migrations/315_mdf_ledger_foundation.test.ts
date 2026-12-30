import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '315_mdf_ledger_foundation.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');
const LEDGER_TABLES = ['mdf_ledger_mode', 'mdf_ledger_detail_owners', 'mdf_card_membership', 'mdf_card_progress', 'mdf_card_evidence',
  'mdf_signal_observations', 'mdf_supply_allocations', 'mdf_reattribution_ops', 'mdf_card_states',
  'mdf_card_hold_episodes', 'mdf_card_hold_reasons', 'mdf_work_items', 'mdf_quarantine'];

describe('migration 315: MDF ledger foundation', () => {
  it('is one transaction under bounded timeouts', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code).toContain("SET LOCAL statement_timeout = '60s';");
  });

  it('only creates its own ledger objects: no ALTER/DROP of existing tables, no data change outside the mode row', () => {
    const created = [...code.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((match) => match[1]);
    expect(created.sort()).toEqual([...LEDGER_TABLES].sort());
    // The only ALTER TABLE: the idempotent repair of the ledger's own membership → owner FK.
    expect([...code.matchAll(/\bALTER\s+TABLE\s+(\w+)\s+ADD\s+CONSTRAINT\s+(\w+)/gi)].map((m) => `${m[1]}.${m[2]}`))
      .toEqual(['mdf_card_membership.mdf_ledger_membership_detail_owner_fk']);
    expect(code.match(/\bALTER\s+TABLE\b/gi)).toHaveLength(1);
    expect(code).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect([...code.matchAll(/\bINSERT INTO (\w+)/g)].map((match) => match[1])).toEqual(['mdf_ledger_mode', 'mdf_ledger_detail_owners']);
    expect(code).not.toMatch(/\bUPDATE\s+(?!OF\b)\w+\s+SET\b/i);
  });

  it('references no live ERP table by foreign key', () => {
    const referenced = [...code.matchAll(/REFERENCES (\w+)/g)].map((match) => match[1]);
    expect(referenced.length).toBeGreaterThan(0);
    for (const table of referenced) expect(LEDGER_TABLES).toContain(table);
  });

  it('starts in legacy and guards every ledger table but the mode row', () => {
    expect(code).toMatch(/mode\s+text NOT NULL DEFAULT 'legacy'/);
    const guarded = code.match(/FOREACH t IN ARRAY ARRAY\[([^\]]+)\]/)?.[1] ?? '';
    const names = [...guarded.matchAll(/'(\w+)'/g)].map((match) => match[1]);
    expect(names.sort()).toEqual(LEDGER_TABLES.filter((table) => table !== 'mdf_ledger_mode').sort());
  });

  it('has an end-state probe and a post-apply check in the migration runner', () => {
    // After 324 the 315 tables are gone: its end state answers first, the own shape of 315 second.
    expect(runner).toMatch(
      /315_mdf_ledger_foundation\*\)\n\s+if probe_324_endstate; then return 0; fi\n\s+probe_all \\\n\s+"\$\(q_tbl mdf_ledger_mode\)"/);
    expect(runner.match(/315_mdf_ledger_foundation\*\)/g)).toHaveLength(2);
    const start = runner.indexOf('315_mdf_ledger_foundation*)');
    const ownShape = runner.slice(start, runner.indexOf(';;', runner.indexOf('probe_all', start)));
    for (const table of LEDGER_TABLES) expect(ownShape).toContain(`"$(q_tbl ${table})"`);
  });
});
