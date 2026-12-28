import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '324_mdf_ledger_detail_totals.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');
const TOTALS = ['mdf_card_progress', 'mdf_bath_reservations', 'mdf_card_states'];

describe('migration 324: MDF ledger totals', () => {
  it('is one transaction under bounded timeouts', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code).toContain("SET LOCAL statement_timeout = '60s';");
  });

  it('stops on a missing mode row, a mode other than legacy and once opened writes', () => {
    expect(code).toMatch(/FROM mdf_ledger_mode WHERE singleton FOR UPDATE/);
    const raised = [...code.matchAll(/RAISE EXCEPTION '(MDF_LEDGER_MIGRATION_324_\w+):[^;]*?USING ERRCODE = '55000'/g)].map((m) => m[1]);
    expect(raised.sort()).toEqual(['MDF_LEDGER_MIGRATION_324_MODE_NOT_LEGACY', 'MDF_LEDGER_MIGRATION_324_MODE_ROW_MISSING',
      'MDF_LEDGER_MIGRATION_324_WRITES_OPENED']);
    expect(code.match(/RAISE EXCEPTION/g)).toHaveLength(3);
  });

  it('drops without CASCADE and leaves the mode table and both guard functions alone', () => {
    expect(code).not.toMatch(/\bCASCADE\b/i);
    const drops = code.match(/\bDROP\s[^;]+;/g) ?? [];
    expect(drops.filter((drop) => /^DROP\s+TABLE\b/.test(drop))).toHaveLength(1);
    for (const drop of drops) {
      expect(drop).not.toMatch(/\b(mdf_ledger_mode|mdf_ledger_mode_guard|mdf_ledger_write_guard|mdf_ledger_shadow_\w+)\b/);
    }
    expect(code).not.toMatch(/\b(UPDATE|INSERT INTO|DELETE FROM|ALTER TABLE)\s+mdf_ledger_mode\b/i);
    expect(code).not.toMatch(/CREATE (OR REPLACE )?FUNCTION/i);
  });

  it('runs in the order preconditions, drop, create, reset of the shadow data', () => {
    const steps = ['DO $$', 'DROP TABLE IF EXISTS', 'DROP FUNCTION IF EXISTS', 'CREATE TABLE ', 'CREATE TRIGGER ',
      'DELETE FROM mdf_ledger_shadow_source_state', 'DELETE FROM mdf_ledger_shadow_runs', 'COMMIT;'].map((step) => code.indexOf(step));
    expect(steps).not.toContain(-1);
    expect(steps).toEqual([...steps].sort((x, y) => x - y));
  });

  it('creates three guarded tables without references to other tables', () => {
    expect([...code.matchAll(/CREATE TABLE (\w+)/g)].map((m) => m[1])).toEqual(TOTALS);
    expect(code).not.toMatch(/\bREFERENCES\b/i);
    for (const table of TOTALS) {
      expect(code).toContain(`CREATE TRIGGER mdf_ledger_write_guard BEFORE INSERT OR UPDATE OR DELETE ON ${table}\n`);
      expect(code).toContain(`CREATE TRIGGER mdf_ledger_truncate_guard BEFORE TRUNCATE ON ${table}\n`);
    }
  });

  it('switches the guard of the shadow source state back on after its reset', () => {
    expect(code).toMatch(new RegExp(['ALTER TABLE mdf_ledger_shadow_source_state DISABLE TRIGGER USER;',
      'DELETE FROM mdf_ledger_shadow_source_state;', 'ALTER TABLE mdf_ledger_shadow_source_state ENABLE TRIGGER USER;'].join('\\s+')));
  });

  it('has an end-state probe and a post-apply check in the migration runner', () => {
    expect(runner).toContain('324_mdf_ledger_detail_totals*) probe_324_endstate ;;');
    expect(runner.match(/324_mdf_ledger_detail_totals\*\)/g)).toHaveLength(2);
  });
});
