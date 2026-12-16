import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { expectMigrationEffectGate } from '../../test-support/migration-runner';

it('gates sheet plans on the table, index and source guard', () => {
  const name = '318_cad_sheet_plans.sql';
  const sql = readFileSync(resolve(__dirname, name), 'utf8');
  const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');
  expect(sql).toContain('NEW.revision<>OLD.revision+1');
  expect(sql).toContain('NEW.source<>OLD.source');
  for (const key of ['cad_sheet_plans state','cad_sheet_owner_updated','cad_sheet_guard']) expect(runner).toContain(key);
  expectMigrationEffectGate(runner,name);
});
