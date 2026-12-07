import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '304_label_print_tracking.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

const TABLES = ['label_print_stations', 'label_print_agents', 'label_print_registration_codes', 'label_print_events',
  'label_print_audit_links'];

describe('migration 304: label print tracking', () => {
  it('is one transaction under bounded timeouts, with permissions_state locked first', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code).toContain("SET LOCAL statement_timeout = '60s';");
    expect(code.indexOf('FROM public.permissions_state WHERE id = true FOR UPDATE')).toBeLessThan(code.indexOf('CREATE TABLE'));
  });

  it('only adds: five tables, their indexes and two permissions', () => {
    expect(code).not.toMatch(/\bDROP\b|\bDELETE FROM\b|\bTRUNCATE\b|\bALTER TABLE\b/);
    expect([...code.matchAll(/CREATE TABLE IF NOT EXISTS public\.(\w+)/g)].map((match) => match[1])).toEqual(TABLES);
    expect(code).not.toMatch(/CREATE TABLE (?!IF NOT EXISTS)/);
    expect(code).not.toMatch(/CREATE (UNIQUE )?INDEX (?!IF NOT EXISTS)/);
  });

  it('does not write to or reference the tables of other modules, except users, roles and the audit log', () => {
    // The names of the saw-order rights appear (their grants are copied); the tables of that module never do.
    expect(code).not.toMatch(/\b(FROM|JOIN|INTO|UPDATE|REFERENCES|TABLE)\s+(IF NOT EXISTS\s+)?(public\.)?(bazis_|onec_)/i);
    const referenced = new Set([...code.matchAll(/REFERENCES public\.(\w+)/g)].map((match) => match[1]));
    expect([...referenced].sort()).toEqual(['audit_log', 'label_print_agents', 'label_print_stations', 'users']);
  });

  it('keeps events unique within a station and never stores a key or a code', () => {
    expect(code).toContain('PRIMARY KEY (station_id, event_id)');
    expect(code).toContain('secret_sha256   bytea NOT NULL CHECK (octet_length(secret_sha256) = 32)');
    expect(code).toContain('code_sha256       bytea NOT NULL CHECK (octet_length(code_sha256) = 32)');
    expect(code).toMatch(/uq_label_print_agents_station_active\s+ON public\.label_print_agents \(station_id\) WHERE revoked_at IS NULL/);
  });

  it('marks the right to manage agents dangerous and copies the grants of the saw-order rights', () => {
    expect(code).toMatch(/'label_print\.view', 'bazis', 'Печать бирок: просмотр',[\s\S]*?, false\)/);
    expect(code).toMatch(/'label_print\.agents\.manage', 'bazis', 'Печать бирок: станки и агенты',[\s\S]*?, true\)/);
    expect(code).toContain("('bazis_saw_orders.view', 'label_print.view')");
    expect(code).toContain("('bazis_saw_orders.agents.manage', 'label_print.agents.manage')");
    expect(code).toContain('WHERE rp.is_enabled');
    expect(code).toContain("'migration-304', 'migration'");
  });

  it('is probed by the migration runner', () => {
    expect(runner).toContain('304_label_print_tracking*) probe_all');
    for (const table of TABLES) expect(runner).toContain(`$(q_tbl ${table})`);
    expect(runner.match(/304_label_print_tracking\*\)/g)).toHaveLength(2);
  });
});
