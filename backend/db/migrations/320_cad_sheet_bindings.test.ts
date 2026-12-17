import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { expectMigrationEffectGate } from '../../test-support/migration-runner';

it('gates planning assignments on their scope, unique key and revision', () => {
  const name = '320_cad_sheet_bindings.sql';
  const sql = readFileSync(resolve(__dirname, name), 'utf8');
  const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');
  expect(sql).toContain('UNIQUE(milling_id,scope,level,ordinal)');
  for (const key of ['cad_sheet_bindings revision', 'cad_sheet_binding_unique', 'cad_binding_scope'])
    expect(runner).toContain(key);
  expectMigrationEffectGate(runner, name);
});
