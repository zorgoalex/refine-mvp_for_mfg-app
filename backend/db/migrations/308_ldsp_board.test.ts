import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '308_ldsp_board.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

describe('migration 308: the «ЛДСП-работы» board', () => {
  it('is one transaction under bounded timeouts', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code).toContain("SET LOCAL statement_timeout = '60s';");
  });

  it('adds its own two tables and changes nothing of the saw orders or of 1C', () => {
    expect(code).not.toMatch(/\bDROP\b|\bDELETE FROM\b|\bTRUNCATE\b|ALTER TABLE/);
    expect([...code.matchAll(/CREATE TABLE IF NOT EXISTS public\.(\w+)/g)].map((match) => match[1])).toEqual(['ldsp_board_cards', 'ldsp_board_moves']);
    expect(code).not.toMatch(/\b(INTO|UPDATE)\s+(public\.)?(bazis_|onec_)/i);
    expect(code).toContain("CHECK (stage IN ('to_saw', 'sawn', 'edged', 'drilled', 'done'))");
    expect(code).toContain("CHECK (kind IN ('move', 'confirm_composition'))");
    expect(code).toMatch(/bazis_saw_order_id\s+bigint PRIMARY KEY REFERENCES public\.bazis_saw_orders\(bazis_saw_order_id\) ON DELETE CASCADE/);
  });

  it('adds two rights, neither dangerous, and copies the grants of the matching saw-order rights', () => {
    expect(code).toMatch(/'ldsp_board\.view', 'bazis', 'ЛДСП-работы: просмотр',[\s\S]*?, false\)/);
    expect(code).toMatch(/'ldsp_board\.manage', 'bazis', 'ЛДСП-работы: перенос карточек',[\s\S]*?, false\)/);
    expect(code).toContain("('bazis_saw_orders.view', 'ldsp_board.view')");
    expect(code).toContain("('bazis_saw_orders.manage', 'ldsp_board.manage')");
    expect(code).toContain('WHERE rp.is_enabled');
    expect(code).toContain("'migration-308', 'migration'");
    expect(code).not.toContain('label_print.');
  });

  it('is probed by the migration runner', () => {
    expect(runner).toContain('308_ldsp_board*) probe_all');
    expect(runner).toContain('$(q_tbl ldsp_board_cards)');
    expect(runner).toContain('$(q_tbl ldsp_board_moves)');
    expect(runner.match(/308_ldsp_board\*\)/g)).toHaveLength(2);
  });
});
