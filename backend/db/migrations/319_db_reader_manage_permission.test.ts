import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '319_db_reader_manage_permission.sql'), 'utf8').replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

describe('migration 319: db_reader.manage', () => {
  it('locks permissions_state first and registers the permission as dangerous', () => {
    expect(sql.indexOf('FROM public.permissions_state WHERE id = true FOR UPDATE'))
      .toBeLessThan(sql.indexOf('INSERT INTO public.permissions_catalog'));
    expect(sql).toMatch(/'db_reader\.manage', 'db_reader', 'Агенты чтения БД: ключи'/);
    expect(sql).toMatch(/is_dangerous = true/);
  });

  it('grants it to no role (explicit grant only), so no permissions version bump either', () => {
    expect(sql).not.toMatch(/role_permissions/i);
    expect(sql).not.toMatch(/permissions_state SET/i);
  });

  it('is registered in the migration runner with an end-state probe', () => {
    expect(runner).toMatch(/319_db_reader_manage_permission\*\) probe_all/);
    expect(runner).toMatch(/319_db_reader_manage_permission\*\)\n\s+probe_file/);
  });
});
