import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '326_doweling_order_design_engineer_optional.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const down = readFileSync(resolve(__dirname, '../rollback/326_doweling_order_design_engineer_optional.down.sql'), 'utf8')
  .replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

describe('migration 326: a Bazis project card without a design engineer', () => {
  it('is one transaction under bounded timeouts', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code).toContain("SET LOCAL statement_timeout = '60s';");
  });

  it('only lifts NOT NULL and changes no data', () => {
    expect(code.replace(/\s+/g, ' ')).toContain('ALTER TABLE public.doweling_orders ALTER COLUMN design_engineer_id DROP NOT NULL;');
    expect(code).not.toMatch(/\b(INSERT INTO|DELETE FROM|UPDATE public|TRUNCATE)\b/);
  });

  it('keeps a set design engineer in the database itself, with a named constraint for the API error', () => {
    expect(code).toContain('BEFORE UPDATE OF design_engineer_id ON public.doweling_orders');
    expect(code).toContain('OLD.design_engineer_id IS NOT NULL AND NEW.design_engineer_id IS NULL');
    expect(code).toContain("ERRCODE = '23514', CONSTRAINT = 'chk_doweling_orders_design_engineer_kept'");
    expect(code).toContain('DROP TRIGGER IF EXISTS trg_doweling_orders_keep_design_engineer');
  });

  it('has an end-state probe (nullable column and the trigger) and a post-apply check in the migration runner', () => {
    expect(runner.match(/326_doweling_order_design_engineer_optional\*\)/g)).toHaveLength(2);
    expect(runner).toContain("attrelid = 'public.doweling_orders'::regclass AND attname = 'design_engineer_id' AND NOT attnotnull");
    // the trigger is this one: on this table, calling this function, firing for ordinary writes (not disabled and not
    // replica-only), FOR EACH ROW (1) BEFORE (2) UPDATE (16) — not just a name
    expect(runner).toContain("t.tgname = 'trg_doweling_orders_keep_design_engineer' AND t.tgrelid = 'public.doweling_orders'::regclass");
    expect(runner).toContain("p.proname = 'doweling_orders_keep_design_engineer' AND p.pronamespace = 'public'::regnamespace");
    expect(runner).toContain("t.tgenabled IN ('O', 'A') AND NOT t.tgisinternal AND (t.tgtype & 1) = 1 AND (t.tgtype & 2) = 2 AND (t.tgtype & 16) = 16");
  });

  it('rolls back only when no card is without an engineer, and checks before lifting the protection', () => {
    const check = down.indexOf('design_engineer_id IS NULL');
    const raise = down.indexOf('RAISE EXCEPTION');
    const setNotNull = down.indexOf('SET NOT NULL');
    const dropTrigger = down.indexOf('DROP TRIGGER');
    expect(down).toContain('LOCK TABLE public.doweling_orders IN SHARE ROW EXCLUSIVE MODE;');
    expect(check).toBeGreaterThan(0);
    expect(raise).toBeGreaterThan(check);
    expect(setNotNull).toBeGreaterThan(raise);
    expect(dropTrigger).toBeGreaterThan(setNotNull);
  });
});
