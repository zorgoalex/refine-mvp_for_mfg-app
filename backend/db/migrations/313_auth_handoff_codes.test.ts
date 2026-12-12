import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '313_auth_handoff_codes.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

describe('migration 313: one-time handoff codes for the task board', () => {
  it('is one transaction under bounded timeouts', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code).toContain("SET LOCAL statement_timeout = '60s';");
  });

  it('only creates the new table and its indexes (rerun-safe, no existing table changes)', () => {
    const statements = code.split(';').map((statement) => statement.trim()).filter(Boolean)
      .filter((statement) => !/^(BEGIN|COMMIT|SET LOCAL)/.test(statement));
    expect(statements.map((statement) => statement.split(/\s+/).slice(0, 6).join(' '))).toEqual([
      'CREATE TABLE IF NOT EXISTS public.auth_handoff_codes',
      'CREATE INDEX IF NOT EXISTS idx_auth_handoff_codes_expires_at',
      'CREATE INDEX IF NOT EXISTS idx_auth_handoff_codes_user',
    ]);
    expect(code).not.toMatch(/ALTER TABLE|DROP |^\s*UPDATE |^\s*DELETE /im);
  });

  it('stores only hashes, one use, one target', () => {
    expect(code).toContain('code_hash BYTEA NOT NULL');
    expect(code).toContain('state_hash BYTEA NOT NULL');
    expect(code).toContain('CONSTRAINT uq_auth_handoff_codes_code_hash UNIQUE (code_hash)');
    expect(code).toContain("CHECK (target IN ('task-board'))");
    expect(code).toContain('CHECK (octet_length(code_hash) = 32 AND octet_length(state_hash) = 32)');
    expect(code).not.toMatch(/\bcode TEXT|\bstate TEXT/i);
  });

  it('has an end-state probe and a post-apply check in the migration runner', () => {
    expect(runner).toMatch(/313_auth_handoff_codes\*\) probe_all \\\n\s+"\$\(q_tbl auth_handoff_codes\)"/);
    expect(runner.match(/313_auth_handoff_codes\*\)/g)).toHaveLength(2);
  });
});
