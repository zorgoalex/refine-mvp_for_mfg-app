import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DANGEROUS_PERMISSIONS } from '../../src/permissions/permissions.service';

const sql = readFileSync(resolve(__dirname, '300_bazis_saw_orders.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

const TABLES = [
  'bazis_agents', 'bazis_agent_registration_codes', 'bazis_agent_roots', 'bazis_saw_orders', 'bazis_saw_order_sources',
  'bazis_saw_order_materials', 'bazis_saw_order_revisions', 'bazis_saw_order_events', 'bazis_saw_source_states',
  'bazis_saw_order_onec_links', 'bazis_saw_onec_doc_seen_tails', 'bazis_saw_match_queue', 'bazis_saw_audit_links',
];

describe('migration 300: «Заказы Базис-распила»', () => {
  it('is one transaction under bounded timeouts and takes permissions_state before anything else', () => {
    expect(code).toMatch(/^BEGIN;\s*$/m);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(code).toContain("SET LOCAL lock_timeout = '5s';");
    expect(code).toContain("SET LOCAL statement_timeout = '60s';");
    const state = code.indexOf('FROM public.permissions_state WHERE id = true FOR UPDATE');
    expect(state).toBeGreaterThan(0);
    expect(code.indexOf('CREATE TABLE')).toBeGreaterThan(state);
  });

  it('is additive and rerun-safe: only creates, never alters or drops what exists', () => {
    for (const table of TABLES) expect(code).toContain(`CREATE TABLE IF NOT EXISTS public.${table} (`);
    expect(code.match(/CREATE TABLE /g)).toHaveLength(TABLES.length);
    expect(code).not.toMatch(/\bALTER TABLE\b|\bDROP\b|\bDELETE FROM\b|\bTRUNCATE\b/);
    for (const index of code.match(/CREATE (UNIQUE )?INDEX [^\n]*/g) ?? []) expect(index).toContain('IF NOT EXISTS');
  });

  it('never stores the agent key or a registration code, only their SHA-256', () => {
    expect(code).toContain('secret_sha256     bytea NOT NULL CHECK (octet_length(secret_sha256) = 32)');
    expect(code).toContain('code_sha256       bytea NOT NULL CHECK (octet_length(code_sha256) = 32)');
    expect(code).not.toMatch(/\b(agent_secret|secret|registration_code|code)\s+text\b/);
  });

  it('keeps one working agent per computer so that a reinstall supersedes the previous agent', () => {
    expect(code).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS uq_bazis_agents_machine_active\s+ON public\.bazis_agents \(lower\(machine_name\)\) WHERE revoked_at IS NULL;/);
    expect(code).toContain("revoked_reason    text NULL CHECK (revoked_reason IN ('manual', 'superseded'))");
    expect(runner).toContain('$(q_idx uq_bazis_agents_machine_active)');
  });

  it('keeps the contract key on the source, so a copy in the new workshop is a second source of one order', () => {
    expect(code).toContain('CONSTRAINT uq_bazis_saw_order_sources_key UNIQUE (agent_id, root_id, order_key)');
    expect(code).toContain("role                       text NOT NULL CHECK (role IN ('intake', 'workshop_copy'))");
    expect(code).toContain("copy_state                 text NULL CHECK (copy_state IN ('same', 'differs'))");
    const orders = code.slice(code.indexOf('CREATE TABLE IF NOT EXISTS public.bazis_saw_orders ('),
      code.indexOf('CREATE INDEX IF NOT EXISTS idx_bazis_saw_orders_number'));
    expect(orders).not.toMatch(/\bagent_id\b|\broot_id\b|\border_key\b|UNIQUE/);
    expect(orders).toContain('merged_into_order_id bigint NULL REFERENCES public.bazis_saw_orders(bazis_saw_order_id)');
    expect(code).toContain("CHECK (attach_basis IN ('own', 'fingerprint', 'successor', 'manual'))");
    expect(code).toContain("pairing_basis              text NULL CHECK (pairing_basis IN ('auto', 'manual'))");
    expect(code).toContain("pairing_state              text NULL CHECK (pairing_state IN ('confirmed', 'ambiguous'))");
    expect(code).toContain('replaced_by_source_id      bigint NULL REFERENCES public.bazis_saw_order_sources');
    expect(code).toMatch(/bazis_saw_order_revisions \([\s\S]*?part_fingerprint\s+text NULL/);
    expect(code).toMatch(/bazis_saw_audit_links \([\s\S]*?bazis_saw_order_source_id\s+bigint NULL[\s\S]*?onec_source_id\s+bigint NULL/);
    expect(code).not.toMatch(/UNIQUE[^\n]*number_value/);
    expect(code).toContain('CONSTRAINT uq_bazis_saw_order_revisions_no UNIQUE (bazis_saw_order_source_id, revision_no)');
  });

  it('dedups agent events by the idempotency key and keeps the folder state apart from the order', () => {
    expect(code).toContain('CONSTRAINT uq_bazis_saw_order_events_idem UNIQUE (agent_id, idempotency_key)');
    expect(code).toMatch(/CREATE TABLE IF NOT EXISTS public\.bazis_saw_source_states \([\s\S]*?PRIMARY KEY \(agent_id, root_id, order_key\)/);
    expect(code).not.toContain('source_removed_at');
  });

  it('allows one active 1C link per order and closes links instead of deleting them', () => {
    expect(code).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS uq_bazis_saw_order_onec_links_active\s+ON public\.bazis_saw_order_onec_links \(bazis_saw_order_id\) WHERE removed_at IS NULL;/);
    expect(code).toContain("(kind = 'linked' AND source_id IS NOT NULL AND onec_ref_key IS NOT NULL)");
    expect(code).toContain("OR (kind = 'not_in_onec' AND source_id IS NULL AND onec_ref_key IS NULL AND origin = 'manual'))");
    expect(code).toContain('CHECK ((removed_at IS NULL) = (removed_reason IS NULL))');
  });

  it('keeps a repeated match signal: the queue row has a generation', () => {
    expect(code).toMatch(/CREATE TABLE IF NOT EXISTS public\.bazis_saw_match_queue \([\s\S]*?generation\s+bigint NOT NULL DEFAULT 1[\s\S]*?PRIMARY KEY \(kind, key\)/);
    expect(code).toMatch(/bazis_saw_onec_doc_seen_tails \([\s\S]*?PRIMARY KEY \(source_id, onec_ref_key, number_tail\)/);
  });

  it('grants the screen rights by role and audits only what it changed', () => {
    for (const name of ['bazis_saw_orders.view', 'bazis_saw_orders.view_financials', 'bazis_saw_orders.manage',
      'bazis_saw_orders.agents.manage']) {
      expect(code).toContain(`'${name}', 'bazis'`);
    }
    expect(code).toContain("('manager', 'bazis_saw_orders.view')");
    expect(code).toContain("('manager', 'bazis_saw_orders.view_financials')");
    expect(code).not.toContain("('manager', 'bazis_saw_orders.manage')");
    expect(code).not.toMatch(/\('(manager|top_manager)', 'bazis_saw_orders\.agents\.manage'\)/);
    expect(code).toContain('ON CONFLICT (role_id, permission_name) DO NOTHING');
    expect(code).toMatch(/IF cardinality\(role_ids\) = 0 THEN\s+RETURN;/);
    expect(code).toContain('UPDATE public.permissions_state SET version = version + 1');
    expect(code).toContain("'migration-300'");
  });

  it('has an end-state probe in the migration runner, also after apply', () => {
    expect(runner).toContain('300_bazis_saw_orders*) probe_all');
    expect(runner).toMatch(/300_bazis_saw_orders\*\)\n\s+probe_file "\$f"/);
    for (const table of TABLES) expect(runner).toContain(`$(q_tbl ${table})`);
  });

  it('the right marked dangerous here stays dangerous when the backend reseeds the catalog', () => {
    // The backend rewrites is_dangerous from its own list every time the matrix is opened.
    expect(sql).toMatch(/'bazis_saw_orders\.agents\.manage'[^\n]*\n[^\n]*, true\)/);
    expect(DANGEROUS_PERMISSIONS.has('bazis_saw_orders.agents.manage')).toBe(true);
  });
});
