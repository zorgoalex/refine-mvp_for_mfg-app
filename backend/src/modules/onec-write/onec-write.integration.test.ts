import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '../../common/errors/api-error';
import type { BackendEnv } from '../../config/env.validation';
import { DatabaseService } from '../../database/database.service';
import type { PerformanceQueryTelemetryService } from '../../performance/performance-query-telemetry.service';
import type { CurrentUser } from '../../permissions/current-user';
import type { PermissionsService } from '../../permissions/permissions.service';
import { PgOnecCommandRepository } from '../onec-agent/adapters/pg-onec-command-repository';
import { PgOnecEtlRepository } from '../onec-agent/adapters/pg-onec-etl-repository';
import { PgOnecRepository } from '../onec-agent/adapters/pg-onec-repository';
import { OnecAlertProjector } from '../onec-agent/application/onec-alert-projector';
import { OnecAuditWriter, type OnecAgentContext } from '../onec-agent/application/onec-audit';
import { OnecCommandCompletionHooks } from '../onec-agent/application/onec-command-completion-hooks';
import { OnecCommandWakeups } from '../onec-agent/application/onec-command-wakeups';
import { OnecCommandsService } from '../onec-agent/application/onec-commands.service';
import { OnecEtlRevocationService } from '../onec-agent/application/onec-etl-revocation.service';
import { OnecMonitorService } from '../onec-agent/application/onec-monitor.service';
import type { OnecRuntimeConfig, OnecRuntimeConfigService } from '../onec-agent/onec-runtime-config.service';
import { ClientCounterpartyRepository } from '../party-contacts/client-counterparty.repository';
import type { SupplierOnecContactsService } from '../party-contacts/supplier-onec-contacts.service';
import { OnecWriteService } from './onec-write.service';

/** Same switch as the other 1C suites: needs the stage PostgreSQL container (an isolated schema in it). */
const suite = process.env.ONEC_AGENT_DOCKER_TEST === 'true' ? describe : describe.skip;

const PERMISSIONS = ['clients.view', 'clients.update', 'onec.write.request'] as const;
const user: CurrentUser = { id: '7', username: 'E2E-Тест', role: 'admin', roleId: 1, permissions: [...PERMISSIONS] };
const ctx = (requestId = `r-${randomUUID()}`) => ({ requestId, correlationId: null });
const runtimeConfig: { -readonly [K in keyof OnecRuntimeConfig]: OnecRuntimeConfig[K] } = {
  enabled: true, agentPort: 3901, ingressSecrets: ['x'.repeat(40)], clientCertHeader: 'x-forwarded-tls-client-cert',
  sessionTtlMs: 600000, heartbeatIntervalMs: 60000, monitorOwner: 'none', monitorIntervalMs: 60000,
};
const runtime = { get: () => runtimeConfig, requireEnabled: () => undefined } as unknown as OnecRuntimeConfigService;
const REF = '0a1b2c3d-4e5f-4061-8a7b-9c0d1e2f3a4b';
const OTHER_REF = '1b2c3d4e-5f60-4172-9b8c-0d1e2f3a4b5c';
const CONTRACT = '2c3d4e5f-6071-4283-8c9d-1e2f3a4b5c6d';

suite('ERP → 1C writes: counterparty of a client — isolated PostgreSQL', () => {
  const schema = `e2e_onec_write_${randomUUID().replaceAll('-', '')}`;
  let pool: Pool;
  let db: DatabaseService;
  let commands: OnecCommandsService;
  let monitor: OnecMonitorService;
  let writes: OnecWriteService;
  let links: ClientCounterpartyRepository;
  let wakeups: OnecCommandWakeups;
  let rights: string[] = [...PERMISSIONS];
  const synced: number[] = [];
  const agent: OnecAgentContext = { agentId: 'agent-w', sourceId: 1, certId: 1, requestId: 'r-agent', correlationId: null };
  const q = (sql: string, params: unknown[] = []) => pool.query(sql, params);

  beforeAll(async () => {
    const [container] = JSON.parse(execFileSync('docker', ['inspect', 'erp_test-postgresdb-1'], { encoding: 'utf8' }));
    const env = Object.fromEntries(container.Config.Env.map((entry: string) => { const i = entry.indexOf('='); return [entry.slice(0, i), entry.slice(i + 1)]; }));
    const network = Object.values(container.NetworkSettings.Networks)[0] as { IPAddress: string };
    const url = new URL(`postgresql://${network.IPAddress}:5432/${env.POSTGRES_DB ?? 'erpdb'}`);
    url.username = env.POSTGRES_USER;
    url.password = env.POSTGRES_PASSWORD;
    url.searchParams.set('options', `-c search_path=${schema},public,pg_catalog -c jit=off -c lock_timeout=5000`);
    pool = new Pool({ connectionString: url.toString(), max: 6, statement_timeout: 15000 });
    await q(`CREATE SCHEMA ${schema}; SET search_path=${schema},public;
      CREATE TABLE users(user_id bigint PRIMARY KEY, username text); INSERT INTO users VALUES (7, 'E2E-Тест');
      CREATE TABLE roles(role_id bigint, role_code text); INSERT INTO roles VALUES (1, 'admin');
      CREATE TABLE permissions_catalog(permission_name text PRIMARY KEY, domain text, label text, description text, sort_order integer, is_dangerous boolean, is_active boolean, updated_at timestamptz);
      CREATE TABLE role_permissions(role_id bigint, permission_name text, is_enabled boolean, PRIMARY KEY(role_id, permission_name));
      CREATE TABLE permissions_state(id boolean, version integer, updated_at timestamptz); INSERT INTO permissions_state VALUES (true, 1, now());
      CREATE TABLE audit_log(LIKE public.audit_log INCLUDING ALL);
      CREATE TABLE audit_log_related_entity(LIKE public.audit_log_related_entity INCLUDING ALL);
      CREATE TABLE outbox_events(LIKE public.outbox_events INCLUDING ALL);
      CREATE TABLE clients(client_id bigint PRIMARY KEY, client_name citext NOT NULL, ref_key_1c uuid, edited_by bigint, is_active boolean NOT NULL DEFAULT true, person_type text);
      CREATE UNIQUE INDEX idx_clients__ref_key_1c ON clients(ref_key_1c) WHERE ref_key_1c IS NOT NULL;
      CREATE TABLE client_phones(phone_id bigserial PRIMARY KEY, client_id bigint NOT NULL, phone_number text NOT NULL, phone_type text, is_primary boolean);`);
    for (const file of ['193_onec_agent_foundation.sql', '196_onec_agent_commands.sql', '198_onec_etl.sql', '200_onec_etl_snapshots_revocation.sql',
      '247_onec_agent_expected_silence.sql', '250_onec_stock_snapshots.sql', '262_onec_alert_episodes.sql']) {
      await q(`SET search_path=${schema},public; ${readFileSync(new URL(`../../../db/migrations/${file}`, import.meta.url), 'utf8')}`);
    }
    const m314 = readFileSync(new URL('../../../db/migrations/314_onec_write_cash_only_and_command_names.sql', import.meta.url), 'utf8');
    const queuePart = m314.slice(m314.indexOf('ALTER TABLE public.onec_agent_commands DROP CONSTRAINT'), m314.indexOf('ALTER TABLE public.payment_types'));
    await q(`SET search_path=${schema},public; ${queuePart.replaceAll('public.onec_agent_commands', 'onec_agent_commands')}`);
    // Migration 321 as it is, inside the schema (its permission row goes to the local catalog).
    await q(`SET search_path=${schema},public; ${readFileSync(new URL('../../../db/migrations/321_onec_write_intents.sql', import.meta.url), 'utf8')
      .replaceAll('public.', '')}`);
    const values: Partial<BackendEnv> = { DATABASE_URL: url.toString(), DATABASE_QUERY_TIMEOUT_MS: 15000, DATABASE_POOL_MIN: 0, DATABASE_POOL_MAX: 6, DATABASE_SSL: false };
    db = new DatabaseService(
      { get: (key: keyof BackendEnv) => values[key] } as ConfigService<BackendEnv, true>,
      { measure: <T>(_sql: string, op: () => Promise<T>) => op() } as PerformanceQueryTelemetryService,
    );
    const repo = new PgOnecRepository(db);
    const commandsRepo = new PgOnecCommandRepository(db);
    wakeups = new OnecCommandWakeups(db, runtime);
    commands = new OnecCommandsService(commandsRepo, repo, new OnecAuditWriter(repo), wakeups, runtime, new PgOnecEtlRepository(db));
    const hooks = new OnecCommandCompletionHooks();
    monitor = new OnecMonitorService(runtime, repo, db, new OnecAlertProjector(repo), commandsRepo, new PgOnecEtlRepository(db), new OnecAuditWriter(repo),
      new OnecEtlRevocationService(new PgOnecEtlRepository(db), runtime), undefined, commands, hooks);
    links = new ClientCounterpartyRepository(db);
    const permissions = {
      loadUserAuthorization: async () => ({ userId: '7', username: 'E2E-Тест', isActive: true, permissions: rights }),
    } as unknown as PermissionsService;
    const contacts = { syncClientsSoon: (ids: readonly number[]) => { synced.push(...ids); } } as unknown as SupplierOnecContactsService;
    writes = new OnecWriteService(db, commands, repo, hooks, links, permissions, contacts, runtime);
    writes.onModuleInit();
  }, 60000);

  afterAll(async () => {
    writes?.onModuleDestroy();
    await wakeups?.onModuleDestroy();
    await db?.onModuleDestroy();
    if (pool) {
      try { await q(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); } finally { await pool.end(); }
    }
  });

  const mirror = async (ref: string, name: string, phones: string[] = []) => {
    await q(`INSERT INTO onec_etl_mirror_rows (source_id, entity_code, source_key, deleted, data, row_hash, first_seen_run, last_run_id)
             VALUES (1, 'counterparties', $1, false, $2::jsonb, 'h', gen_random_uuid(), gen_random_uuid())`,
      [ref, JSON.stringify({ Ref_Key: ref, Description: name, Code: '00-1', IsFolder: false, DeletionMark: false })]);
    for (const phone of phones) {
      await q(`INSERT INTO onec_etl_mirror_rows (source_id, entity_code, source_key, deleted, data, row_hash, first_seen_run, last_run_id)
               VALUES (1, 'counterparty_phones', $1, false, $2::jsonb, 'h', gen_random_uuid(), gen_random_uuid())`,
        [`${ref}:${phone}`, JSON.stringify({ Ref_Key: ref, Представление: phone })]);
    }
  };

  beforeEach(async () => {
    rights = [...PERMISSIONS];
    runtimeConfig.enabled = true;
    await q(`TRUNCATE onec_write_attempts, onec_write_intents, onec_agent_commands, onec_alerts, onec_alert_episodes, onec_outbox_events,
        onec_audit_links, onec_agent_incidents, onec_agent_certificates, onec_etl_mirror_rows, onec_etl_entity_state, onec_agents, onec_sources,
        clients, client_phones, outbox_events RESTART IDENTITY CASCADE;
      DELETE FROM audit_log_related_entity; DELETE FROM audit_log;
      INSERT INTO onec_sources (code, display_name) VALUES ('unf', 'Тест');
      INSERT INTO onec_agents (agent_id, source_id, site_id, display_name) VALUES ('agent-w', 1, 's', 'E2E');
      INSERT INTO onec_agent_config_versions (agent_id, config_version, status, configuration_canonical, config_hash, published_from_revision)
        VALUES ('agent-w', 1, 'published', '{"commandTypes":["counterparty.ensure"]}', 'h', 1);
      INSERT INTO onec_etl_entity_state (source_id, entity_code, last_status, last_snapshot_at, snapshot_version)
        VALUES (1, 'counterparties', 'done', now(), NULL), (1, 'counterparty_phones', 'done', now(), now());
      INSERT INTO clients (client_id, client_name, person_type) VALUES (42, 'Тест Клиент Записи', 'individual'), (43, 'Тест Другой', 'legal');
      INSERT INTO client_phones (client_id, phone_number, phone_type, is_primary) VALUES (42, '8 701 555 44 33', 'mobile', true);`);
  });

  const code = async (fn: () => Promise<unknown>) => {
    try { await fn(); return 'ok'; } catch (error) { if (error instanceof ApiError) return `${error.statusCode} ${error.code}`; throw error; }
  };
  const create = async (clientId = 42, key = `k-${randomUUID()}`) => {
    const state = await writes.counterpartyState(clientId, user);
    // No preview while a write holds the client: the backend must refuse whatever hash is sent.
    return writes.createCounterparty(clientId, { expectedPayloadHash: state.preview?.payloadHash ?? 'none' }, key, user, ctx());
  };
  const commandOf = async (intentId: string) =>
    (await q(`SELECT a.command_id FROM onec_write_attempts a WHERE a.intent_id = $1 ORDER BY attempt_no DESC LIMIT 1`, [intentId])).rows[0].command_id as string;
  const answer = async (commandId: string, body: Record<string, unknown>) => {
    await commands.result(agent, commandId, Buffer.from(JSON.stringify({ commandId, resultVersion: 1, ...body })));
    await monitor.relayOutbox();
  };
  const intent = async (intentId: string) => (await writes.intentById(db, intentId)).intent;
  /** What a person saw: the given state and attempt, and the evidence the write has now. */
  const seen = async (intentId: string, state: string, attemptNo: number) => ({ state, attemptNo, evidenceSeq: (await intent(intentId)).evidenceSeq });
  const clientRef = async (clientId = 42) => (await q('SELECT lower(ref_key_1c::text) AS ref FROM clients WHERE client_id = $1', [clientId])).rows[0].ref as string | null;

  it('creates: frozen payload = queued command, success links the client through the relay, audited as erp_created', async () => {
    const state = await writes.counterpartyState(42, user);
    expect(state.preview).toMatchObject({ ready: true, candidates: [], stale: null,
      payload: { erpKey: 'client:42', name: 'Тест Клиент Записи', kind: 'individual', phone: '+77015554433', phones: ['8 701 555 44 33'] } });
    const created = await create();
    expect(created.intent).toMatchObject({ state: 'in_flight', attemptNo: 1, attemptStatus: 'queued' });
    const commandId = await commandOf(created.intentId);
    const command = (await q('SELECT command_type, payload_hash, source_module, ordering_key FROM onec_agent_commands WHERE command_id = $1', [commandId])).rows[0];
    const stored = (await q('SELECT approved_payload_hash FROM onec_write_intents WHERE intent_id = $1', [created.intentId])).rows[0];
    expect(command).toEqual({ command_type: 'counterparty.ensure', payload_hash: stored.approved_payload_hash, source_module: 'onec-write', ordering_key: 'client:42' });
    // while it is in flight the client is held
    expect(await code(() => links.setLink(42, REF, null, user, 'r-manual'))).toBe('409 ONEC_WRITE_IN_PROGRESS');
    expect(await code(() => create())).toBe('409 ONEC_WRITE_IN_PROGRESS');

    await answer(commandId, { status: 'succeeded', document: { type: 'counterparty', erpKey: 'client:42', ref: REF, code: '00-77', contractRef: CONTRACT } });
    expect(await intent(created.intentId)).toMatchObject({ state: 'succeeded', counterpartyCode: '00-77', attemptStatus: 'finished' });
    expect(await clientRef()).toBe(REF);
    const audit = (await q(`SELECT user_id AS actor_user_id, related_user_id, metadata_json->>'via' AS via FROM audit_log WHERE event = 'client.counterparty_linked'`)).rows;
    expect(audit).toEqual([{ actor_user_id: null, related_user_id: '7', via: 'erp_created' }]);
    // the business audit is linked to the command and carries one correlation from the request to the result
    const linked = (await q(`SELECT a.event, l.actor_kind, l.correlation_id::text AS correlation FROM audit_log a JOIN onec_audit_links l ON l.audit_id = a.audit_id
                              WHERE l.command_id = $1 AND a.event LIKE 'onec.write.%' ORDER BY a.created_at`, [commandId])).rows;
    expect(linked.map((row) => [row.event, row.actor_kind])).toEqual([
      ['onec.write.approved', 'user'], ['onec.write.attempt_queued', 'user'], ['onec.write.succeeded', 'system']]);
    expect(new Set(linked.map((row) => row.correlation)).size).toBe(1);
    // the same answer handled again (sweeper) changes nothing
    await writes.sweep();
    expect((await q(`SELECT count(*)::int AS n FROM audit_log WHERE event = 'client.counterparty_linked'`)).rows[0].n).toBe(1);
  });

  it('a repeat with the same Idempotency-Key returns the same write; another payload under it is a conflict', async () => {
    const key = `k-${randomUUID()}`;
    const hash = (await writes.counterpartyState(42, user)).preview!.payloadHash!;
    const first = await writes.createCounterparty(42, { expectedPayloadHash: hash }, key, user, ctx());
    // the answer was lost: the same click (same key, same payload the user saw) again
    const again = await writes.createCounterparty(42, { expectedPayloadHash: hash }, key, user, ctx());
    expect(again.intentId).toBe(first.intentId);
    expect(again.created).toBe(false);
    expect(await code(() => writes.createCounterparty(42, { expectedPayloadHash: 'other' }, key, user, ctx()))).toBe('409 ONEC_WRITE_IDEMPOTENCY_CONFLICT');
  });

  it('refuses before sending: a similar counterparty in 1C, a stale copy, a changed payload, not enabled, no right', async () => {
    await mirror(REF, 'Совсем другое имя', ['+7 (701) 555-44-33']);
    const state = await writes.counterpartyState(42, { ...user, permissions: [...PERMISSIONS, 'clients.onec_data.view'] });
    expect(state.preview!.candidates).toEqual([expect.objectContaining({ refKey1c: REF, matchedBy: ['phone'], linkedClientName: null })]);
    expect(await code(() => create())).toBe('409 ONEC_WRITE_CANDIDATES_FOUND');
    await q('DELETE FROM onec_etl_mirror_rows');

    await q(`UPDATE onec_etl_entity_state SET last_snapshot_at = now() - interval '3 hours' WHERE entity_code = 'counterparties'`);
    expect(await code(() => create())).toBe('409 ONEC_MIRROR_STALE');
    await q(`UPDATE onec_etl_entity_state SET last_snapshot_at = now()`);
    await q(`UPDATE onec_etl_entity_state SET revoked_at = now() WHERE entity_code = 'counterparty_phones'`);
    expect(await code(() => create())).toBe('409 ONEC_MIRROR_STALE');
    await q(`UPDATE onec_etl_entity_state SET revoked_at = NULL`);

    const hash = (await writes.counterpartyState(42, user)).preview!.payloadHash!;
    await q(`INSERT INTO client_phones (client_id, phone_number) VALUES (42, '8 702 000 00 00')`);
    expect(await code(() => writes.createCounterparty(42, { expectedPayloadHash: hash }, `k-${randomUUID()}`, user, ctx()))).toBe('409 ONEC_WRITE_PAYLOAD_CHANGED');

    rights = ['clients.view', 'clients.update'];
    expect(await code(() => create())).toBe('403 FORBIDDEN');
    rights = [...PERMISSIONS];
    runtimeConfig.enabled = false;
    expect((await writes.counterpartyState(42, user)).preview!.issues.map((issue) => issue.code)).toContain('ONEC_INTEGRATION_DISABLED');
    expect(await code(() => writes.createCounterparty(42, { expectedPayloadHash: 'x' }, `k-${randomUUID()}`, user, ctx()))).toBe('422 ONEC_INTEGRATION_DISABLED');
    runtimeConfig.enabled = true;
    rights = [...PERMISSIONS];
    await q(`UPDATE onec_agent_config_versions SET status = 'superseded'`); // nothing published: the command is not enabled
    expect(await code(() => create())).toBe('422 ONEC_WRITE_NOT_ENABLED');
    expect((await q('SELECT count(*)::int AS n FROM onec_agent_commands')).rows[0].n).toBe(0);
  });

  it('COUNTERPARTY_EXISTS is final with its candidates and frees the client; a new generation may follow', async () => {
    const first = await create();
    await answer(await commandOf(first.intentId), { status: 'business_error', error: { code: 'COUNTERPARTY_EXISTS', message: 'm', retryable: false,
      details: { refs: [{ ref: REF, matchedBy: 'name' }] } } });
    // which counterparty 1C named is 1C data: only with «данные контрагента 1С»
    expect(await intent(first.intentId)).toMatchObject({ state: 'failed_final', resultCode: 'COUNTERPARTY_EXISTS', candidates: [] });
    expect((await writes.intentById(db, first.intentId, true)).intent.candidates).toEqual([{ ref: REF, matchedBy: 'name' }]);
    expect(await clientRef()).toBeNull();
    const second = await create();
    expect((await q('SELECT generation FROM onec_write_intents WHERE intent_id = $1', [second.intentId])).rows[0].generation).toBe(2);
  });

  it('DUPLICATE_ERP_KEY: our hash — success; another hash — needs reconciliation, then «Разрешить» links or closes', async () => {
    const ok = await create();
    const hash = (await q('SELECT approved_payload_hash FROM onec_write_intents WHERE intent_id = $1', [ok.intentId])).rows[0].approved_payload_hash;
    await answer(await commandOf(ok.intentId), { status: 'business_error', error: { code: 'DUPLICATE_ERP_KEY', retryable: false, details: { ref: REF, payloadHash: hash } } });
    expect(await intent(ok.intentId)).toMatchObject({ state: 'succeeded', resultCode: 'DUPLICATE_ERP_KEY' });
    expect(await clientRef()).toBe(REF);

    await q(`INSERT INTO client_phones (client_id, phone_number) VALUES (43, '8 777 111 22 33')`);
    const other = await create(43);
    await answer(await commandOf(other.intentId), { status: 'business_error', error: { code: 'DUPLICATE_ERP_KEY', retryable: false, details: { ref: OTHER_REF, payloadHash: 'x' } } });
    expect(await intent(other.intentId)).toMatchObject({ state: 'needs_reconciliation', canResolve: true });
    expect(await code(() => links.setLink(43, OTHER_REF, null, user, 'r-manual'))).toBe('409 ONEC_WRITE_IN_PROGRESS');
    // the ref must be in the 1C copy and free
    expect(await code(async () => writes.resolve(other.intentId, { action: 'link', refKey1c: OTHER_REF }, await seen(other.intentId, 'needs_reconciliation', 1), user, ctx()))).toBe('422 CLIENT_COUNTERPARTY_UNKNOWN');
    await mirror(OTHER_REF, 'Тест Другой');
    await q(`UPDATE onec_etl_mirror_rows SET data = data || '{"DeletionMark": true}' WHERE source_key = $1`, [OTHER_REF]);
    expect(await code(async () => writes.resolve(other.intentId, { action: 'link', refKey1c: OTHER_REF }, await seen(other.intentId, 'needs_reconciliation', 1), user, ctx())))
      .toBe('422 CLIENT_COUNTERPARTY_UNKNOWN');
    await q(`UPDATE onec_etl_mirror_rows SET data = data || '{"DeletionMark": false}' WHERE source_key = $1`, [OTHER_REF]);
    expect(await code(async () => writes.resolve(other.intentId, { action: 'link', refKey1c: OTHER_REF }, await seen(other.intentId, 'outcome_unknown', 1), user, ctx()))).toBe('409 ONEC_WRITE_CHANGED');
    const resolved = await writes.resolve(other.intentId, { action: 'link', refKey1c: OTHER_REF }, await seen(other.intentId, 'needs_reconciliation', 1), user, ctx());
    expect(resolved.intent).toMatchObject({ state: 'succeeded', resultCode: 'RESOLVED_LINKED' });
    expect(await clientRef(43)).toBe(OTHER_REF);
    const event = (await q(`SELECT user_id AS actor_user_id, metadata_json->>'via' AS via FROM audit_log WHERE event = 'client.counterparty_linked' AND entity_id = '43'`)).rows;
    expect(event).toEqual([{ actor_user_id: '7', via: 'erp_resolved' }]);
    expect(synced).toContain(43); // the contacts of the counterparty follow after the commit
  });

  it('an attempt that ended without an answer waits for «Повторить»: the same payload, a new command; a repeated click adds nothing', async () => {
    const created = await create();
    const firstCommand = await commandOf(created.intentId);
    await q(`UPDATE onec_agent_commands SET status = 'expired_undelivered', updated_at = now() - interval '5 minutes' WHERE command_id = $1`, [firstCommand]);
    expect(await writes.sweep()).toBe(1);
    expect(await intent(created.intentId)).toMatchObject({ state: 'in_flight', attemptStatus: 'finished', attemptResult: 'expired_undelivered', canRetry: true });
    expect(await code(() => links.setLink(42, REF, null, user, 'r-manual'))).toBe('409 ONEC_WRITE_IN_PROGRESS');
    await writes.retry(created.intentId, 1, user, ctx());
    await writes.retry(created.intentId, 1, user, ctx()); // the same click again
    const attempts = (await q('SELECT attempt_no, payload_hash, status FROM onec_write_attempts WHERE intent_id = $1 ORDER BY attempt_no', [created.intentId])).rows;
    expect(attempts.map((row) => [row.attempt_no, row.status])).toEqual([[1, 'finished'], [2, 'queued']]);
    expect(attempts[0].payload_hash).toBe(attempts[1].payload_hash);
    expect(await code(() => writes.retry(created.intentId, 2, user, ctx()))).toBe('409 ONEC_WRITE_ATTEMPT_OPEN');
    // a late success of the first (cancelled) attempt still counts: the intent succeeds
    await answer(firstCommand, { status: 'succeeded', document: { type: 'counterparty', erpKey: 'client:42', ref: REF, code: '1', contractRef: CONTRACT } });
    expect((await intent(created.intentId)).state).toBe('succeeded');
  });

  it('an unknown outcome waits for a person: «В 1С нет» closes the write and frees the client', async () => {
    const created = await create();
    await answer(await commandOf(created.intentId), { status: 'dead_letter', error: { code: 'ADMINISTRATIVE_EXECUTION_UNKNOWN', retryable: false, details: { outcomeUnknown: true } } });
    expect(await intent(created.intentId)).toMatchObject({ state: 'outcome_unknown', canRetry: true, canResolve: true });
    expect((await q(`SELECT count(*)::int AS n FROM outbox_events WHERE event_type = 'onec.write.attention'`)).rows[0].n).toBe(1);
    await writes.resolve(created.intentId, { action: 'absent' }, await seen(created.intentId, 'outcome_unknown', 1), user, ctx());
    expect((await intent(created.intentId)).state).toBe('failed_final');
    expect(await code(() => links.setLink(42, REF, null, user, 'r-manual'))).not.toBe('409 ONEC_WRITE_IN_PROGRESS');
  });

  it('a refusal of a retry does not release the client while an earlier delivered attempt has no answer', async () => {
    const created = await create();
    const firstCommand = await commandOf(created.intentId);
    // the agent got attempt 1 (a lease) and never answered; it was cancelled locally
    await q(`UPDATE onec_agent_commands SET status = 'cancelled', lease_count = 1, updated_at = now() - interval '5 minutes' WHERE command_id = $1`, [firstCommand]);
    await writes.sweep();
    await writes.retry(created.intentId, 1, user, ctx());
    await answer(await commandOf(created.intentId), { status: 'business_error', error: { code: 'COUNTERPARTY_EXISTS', retryable: false, details: { refs: [{ ref: REF, matchedBy: 'name' }] } } });
    expect(await intent(created.intentId)).toMatchObject({ state: 'needs_reconciliation', resultCode: 'EARLIER_ATTEMPT_UNPROVEN' });
    expect(await code(() => links.setLink(42, REF, null, user, 'r-manual'))).toBe('409 ONEC_WRITE_IN_PROGRESS');
    expect(await code(() => create())).toBe('409 ONEC_WRITE_IN_PROGRESS');
    // a decision about attempt 1 is stale once attempt 2 ended
    expect(await code(async () => writes.resolve(created.intentId, { action: 'absent' }, await seen(created.intentId, 'needs_reconciliation', 1), user, ctx()))).toBe('409 ONEC_WRITE_CHANGED');
  });

  it('a late answer of 1C after a local expiry is applied once; the same answer again changes nothing', async () => {
    const created = await create();
    const commandId = await commandOf(created.intentId);
    await q(`UPDATE onec_agent_commands SET status = 'expired_undelivered', updated_at = now() - interval '5 minutes' WHERE command_id = $1`, [commandId]);
    await writes.sweep();
    expect(await intent(created.intentId)).toMatchObject({ state: 'in_flight', attemptResult: 'expired_undelivered' });
    await answer(commandId, { status: 'business_error', error: { code: 'COUNTERPARTY_EXISTS', retryable: false, details: { refs: [] } } });
    expect(await intent(created.intentId)).toMatchObject({ state: 'failed_final', resultCode: 'COUNTERPARTY_EXISTS', attemptResult: 'business_error' });
    const events = async () => (await q(`SELECT count(*)::int AS n FROM audit_log WHERE event LIKE 'onec.write.%'`)).rows[0].n as number;
    const before = await events();
    // the relay retried and the sweeper ran: the same body is never applied twice
    await q(`UPDATE onec_agent_commands SET updated_at = now() - interval '5 minutes' WHERE command_id = $1`, [commandId]);
    await writes.sweep();
    await db.transaction((tx) => writes.onCompleted(tx, { commandId, commandType: 'counterparty.ensure', status: 'business_error', sourceModule: 'onec-write' }));
    expect(await events()).toBe(before);
    expect((await q(`SELECT count(*)::int AS n FROM onec_agent_incidents WHERE kind LIKE 'onec_write_%'`)).rows[0].n).toBe(0);
  });

  it('the same key sent twice at the same moment: one write, the other request replays it', async () => {
    const hash = (await writes.counterpartyState(42, user)).preview!.payloadHash!;
    const key = `k-${randomUUID()}`;
    const [a, b] = await Promise.all([
      writes.createCounterparty(42, { expectedPayloadHash: hash }, key, user, ctx()),
      writes.createCounterparty(42, { expectedPayloadHash: hash }, key, user, ctx()),
    ]);
    expect(a.intentId).toBe(b.intentId);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    expect((await q('SELECT count(*)::int AS n FROM onec_agent_commands')).rows[0].n).toBe(1);
  });

  it('bulk confirmation of a held client is a deterministic conflict', async () => {
    await create();
    await mirror(REF, 'Тест Клиент Записи');
    const [result] = await links.confirm([{ clientId: 42, refKey1c: REF }], user, 'r-bulk');
    expect(result).toMatchObject({ status: 'conflict' });
  });

  it('both answers stored before the relay: the refusal of the retry waits for the earlier attempt; its success then closes the write', async () => {
    const created = await create();
    const first = await commandOf(created.intentId);
    await q(`UPDATE onec_agent_commands SET status = 'cancelled', lease_count = 1, updated_at = now() - interval '5 minutes' WHERE command_id = $1`, [first]);
    await writes.sweep();
    await writes.retry(created.intentId, 1, user, ctx());
    const second = await commandOf(created.intentId);
    // both bodies are stored, the relay has not run yet; it then handles the refusal first
    await commands.result(agent, second, Buffer.from(JSON.stringify({ commandId: second, resultVersion: 1, status: 'business_error',
      error: { code: 'COUNTERPARTY_EXISTS', retryable: false, details: { refs: [{ ref: REF, matchedBy: 'name' }] } } })));
    await commands.result(agent, first, Buffer.from(JSON.stringify({ commandId: first, resultVersion: 1, status: 'succeeded',
      document: { type: 'counterparty', erpKey: 'client:42', ref: REF, code: '00-1', contractRef: CONTRACT } })));
    const preparedBefore = await seen(created.intentId, 'needs_reconciliation', 2);
    await monitor.relayOutbox();
    expect(await intent(created.intentId)).toMatchObject({ state: 'succeeded', resultCode: 'LATE_SUCCESS' });
    expect(await clientRef()).toBe(REF);
    // a decision prepared before the late success is stale
    expect(await code(() => writes.resolve(created.intentId, { action: 'absent' }, preparedBefore, user, ctx()))).toBe('409 ONEC_WRITE_CHANGED');
  });

  it('a counterparty of another 1C base is not a duplicate of the base the write goes to', async () => {
    await q(`INSERT INTO onec_sources (code, display_name) VALUES ('other', 'Тест Другая')`);
    await q(`INSERT INTO onec_etl_mirror_rows (source_id, entity_code, source_key, deleted, data, row_hash, first_seen_run, last_run_id)
             VALUES (2, 'counterparties', $1, false, $2::jsonb, 'h', gen_random_uuid(), gen_random_uuid())`,
      [REF, JSON.stringify({ Ref_Key: REF, Description: 'Тест Клиент Записи', IsFolder: false, DeletionMark: false })]);
    expect((await writes.counterpartyState(42, user)).preview).toMatchObject({ candidates: [], ready: true });
    await mirror(OTHER_REF, 'Тест Клиент Записи');
    expect((await writes.counterpartyState(42, { ...user, permissions: [...PERMISSIONS, 'clients.onec_data.view'] })).preview!.candidates.map((candidate) => candidate.refKey1c)).toEqual([OTHER_REF]);
  });

  it('a write that never reached 1C may be cancelled; one the agent received without an answer may not; «В 1С нет» is refused for a linked client', async () => {
    const created = await create();
    const commandId = await commandOf(created.intentId);
    // received by the agent (a lease) and no answer: not «never reached 1C» — the write asks a person, «Отменить» is not offered
    await q(`UPDATE onec_agent_commands SET status = 'cancelled', lease_count = 1, updated_at = now() - interval '5 minutes' WHERE command_id = $1`, [commandId]);
    await writes.sweep();
    expect(await intent(created.intentId)).toMatchObject({ state: 'outcome_unknown', canCancel: false, canResolve: true, canRetry: true });
    expect(await code(async () => writes.resolve(created.intentId, { action: 'cancel' }, await seen(created.intentId, 'outcome_unknown', 1), user, ctx()))).toBe('409 ONEC_WRITE_NOT_RESOLVABLE');
    await writes.resolve(created.intentId, { action: 'absent' }, await seen(created.intentId, 'outcome_unknown', 1), user, ctx());
    // never delivered: may be cancelled
    const second = await create();
    const secondCommand = await commandOf(second.intentId);
    await q(`UPDATE onec_agent_commands SET status = 'expired_undelivered', updated_at = now() - interval '5 minutes' WHERE command_id = $1`, [secondCommand]);
    await writes.sweep();
    expect(await intent(second.intentId)).toMatchObject({ state: 'in_flight', canCancel: true });
    const cancelled = await writes.resolve(second.intentId, { action: 'cancel' }, await seen(second.intentId, 'in_flight', 1), user, ctx());
    expect(cancelled.intent).toMatchObject({ state: 'cancelled' });
    expect(await code(() => links.setLink(42, REF, null, user, 'r-manual'))).not.toBe('409 ONEC_WRITE_IN_PROGRESS');

    await q(`INSERT INTO client_phones (client_id, phone_number) VALUES (43, '8 777 111 22 33')`);
    const other = await create(43);
    await answer(await commandOf(other.intentId), { status: 'dead_letter', error: { code: 'X', retryable: false, details: { outcomeUnknown: true } } });
    await q(`UPDATE clients SET ref_key_1c = $1 WHERE client_id = 43`, [OTHER_REF]); // linked meanwhile (e.g. two successes)
    expect(await code(async () => writes.resolve(other.intentId, { action: 'absent' }, await seen(other.intentId, 'outcome_unknown', 1), user, ctx()))).toBe('409 ONEC_WRITE_CLIENT_LINKED');
    // keeping the counterparty the client holds is allowed even when the copy does not offer it
    const kept = await writes.resolve(other.intentId, { action: 'link', refKey1c: OTHER_REF }, await seen(other.intentId, 'outcome_unknown', 1), user, ctx());
    expect(kept.intent).toMatchObject({ state: 'succeeded' });
  });

  it('a key conflict reported by an older attempt holds the client, whatever the order of the answers', async () => {
    const created = await create();
    const first = await commandOf(created.intentId);
    await q(`UPDATE onec_agent_commands SET status = 'expired_undelivered', updated_at = now() - interval '5 minutes' WHERE command_id = $1`, [first]);
    await writes.sweep();
    await writes.retry(created.intentId, 1, user, ctx());
    // the older attempt answers late: 1C has the key of this client with another payload
    await answer(first, { status: 'business_error', error: { code: 'DUPLICATE_ERP_KEY', retryable: false, details: { ref: OTHER_REF, payloadHash: 'other' } } });
    expect(await intent(created.intentId)).toMatchObject({ state: 'needs_reconciliation', resultCode: 'DUPLICATE_ERP_KEY' });
    // the refusal of the retry changes nothing: the client stays held
    await answer(await commandOf(created.intentId), { status: 'business_error', error: { code: 'DEFAULTS_INCOMPLETE', retryable: false } });
    expect((await intent(created.intentId)).state).toBe('needs_reconciliation');
    expect(await code(() => links.setLink(42, REF, null, user, 'r-manual'))).toBe('409 ONEC_WRITE_IN_PROGRESS');
  });

  it('«Разрешить» is refused while an answer of 1C is stored but not applied yet', async () => {
    const created = await create();
    const commandId = await commandOf(created.intentId);
    await answer(commandId, { status: 'dead_letter', error: { code: 'X', retryable: false, details: { outcomeUnknown: true } } });
    const prepared = await seen(created.intentId, 'outcome_unknown', 1);
    // a new answer for the same command can only be a conflicting body; emulate «stored, relay not run» on the attempt
    await q(`UPDATE onec_write_attempts SET result_sha256 = 'older' WHERE command_id = $1`, [commandId]);
    expect(await code(() => writes.resolve(created.intentId, { action: 'absent' }, prepared, user, ctx()))).toBe('409 ONEC_WRITE_CHANGED');
  });

  it('a command the agent received and never answered is closed as overdue: the write asks a person; a late answer still counts', async () => {
    const created = await create();
    const commandId = await commandOf(created.intentId);
    await q(`UPDATE onec_agent_commands SET status = 'received', lease_count = 1, received_at = now() - interval '3 hours' WHERE command_id = $1`, [commandId]);
    await writes.sweep();
    expect(await intent(created.intentId)).toMatchObject({ state: 'outcome_unknown', attemptResult: 'overdue', attemptStatus: 'finished', canRetry: true, canResolve: true });
    await answer(commandId, { status: 'succeeded', document: { type: 'counterparty', erpKey: 'client:42', ref: REF, code: '1', contractRef: CONTRACT } });
    expect((await intent(created.intentId)).state).toBe('succeeded');
    expect(await clientRef()).toBe(REF);
  });

  it('without «данные контрагента 1С» the preview says a duplicate exists but not which one', async () => {
    await mirror(REF, 'Совсем другое имя', ['+7 (701) 555-44-33']);
    const state = await writes.counterpartyState(42, { ...user, permissions: [...PERMISSIONS] });
    expect(state.preview).toMatchObject({ candidates: [], duplicateFound: true, ready: false });
    const withData = await writes.counterpartyState(42, { ...user, permissions: [...PERMISSIONS, 'clients.onec_data.view'] });
    expect(withData.preview!.candidates).toHaveLength(1);
  });

  it('a late answer of an earlier generation holds the live one: it cannot be cancelled or released as if 1C had nothing', async () => {
    const gen1 = await create();
    const first = await commandOf(gen1.intentId);
    await q(`UPDATE onec_agent_commands SET status = 'received', lease_count = 1, received_at = now() - interval '3 hours' WHERE command_id = $1`, [first]);
    await writes.sweep();
    await writes.resolve(gen1.intentId, { action: 'absent' }, await seen(gen1.intentId, 'outcome_unknown', 1), user, ctx());
    const gen2 = await create();
    const seenBefore = await seen(gen2.intentId, 'in_flight', 1);
    await answer(first, { status: 'succeeded', document: { type: 'counterparty', erpKey: 'client:42', ref: REF, code: '1', contractRef: CONTRACT } });
    expect(await intent(gen2.intentId)).toMatchObject({ state: 'needs_reconciliation', resultCode: 'LATE_EVIDENCE', canCancel: false });
    expect((await intent(gen1.intentId)).state).toBe('failed_final');
    expect(await code(() => links.setLink(42, REF, null, user, 'r-manual'))).toBe('409 ONEC_WRITE_IN_PROGRESS');
    expect(await code(() => writes.resolve(gen2.intentId, { action: 'cancel' }, seenBefore, user, ctx()))).toBe('409 ONEC_WRITE_CHANGED');
  });

  it('an answer stored for an earlier generation and not applied yet blocks every decision on the live one', async () => {
    const gen1 = await create();
    const first = await commandOf(gen1.intentId);
    await q(`UPDATE onec_agent_commands SET status = 'received', lease_count = 1, received_at = now() - interval '3 hours' WHERE command_id = $1`, [first]);
    await writes.sweep();
    await writes.resolve(gen1.intentId, { action: 'absent' }, await seen(gen1.intentId, 'outcome_unknown', 1), user, ctx());
    const gen2 = await create();
    const second = await commandOf(gen2.intentId);
    await q(`UPDATE onec_agent_commands SET status = 'expired_undelivered', updated_at = now() - interval '5 minutes' WHERE command_id = $1`, [second]);
    await writes.sweep();
    expect(await intent(gen2.intentId)).toMatchObject({ state: 'in_flight', canCancel: true });
    // generation 1 answers; the relay has not run
    await commands.result(agent, first, Buffer.from(JSON.stringify({ commandId: first, resultVersion: 1, status: 'succeeded',
      document: { type: 'counterparty', erpKey: 'client:42', ref: REF, code: '1', contractRef: CONTRACT } })));
    expect(await code(async () => writes.resolve(gen2.intentId, { action: 'cancel' }, await seen(gen2.intentId, 'in_flight', 1), user, ctx()))).toBe('409 ONEC_WRITE_CHANGED');
    expect(await code(() => writes.retry(gen2.intentId, 1, user, ctx()))).toBe('409 ONEC_WRITE_CHANGED');
    await monitor.relayOutbox();
    expect(await intent(gen2.intentId)).toMatchObject({ state: 'needs_reconciliation', resultCode: 'LATE_EVIDENCE' });
  });

  it('an earlier generation success joins a reconciliation in progress: no self-closing with another counterparty', async () => {
    const gen1 = await create();
    const first = await commandOf(gen1.intentId);
    await q(`UPDATE onec_agent_commands SET status = 'received', lease_count = 1, received_at = now() - interval '3 hours' WHERE command_id = $1`, [first]);
    await writes.sweep();
    await writes.resolve(gen1.intentId, { action: 'absent' }, await seen(gen1.intentId, 'outcome_unknown', 1), user, ctx());
    const gen2 = await create();
    const a1 = await commandOf(gen2.intentId);
    await q(`UPDATE onec_agent_commands SET status = 'cancelled', lease_count = 1, updated_at = now() - interval '5 minutes' WHERE command_id = $1`, [a1]);
    await writes.sweep();
    await writes.retry(gen2.intentId, 1, user, ctx());
    await answer(await commandOf(gen2.intentId), { status: 'business_error', error: { code: 'COUNTERPARTY_EXISTS', retryable: false, details: { refs: [] } } });
    expect(await intent(gen2.intentId)).toMatchObject({ state: 'needs_reconciliation', resultCode: 'EARLIER_ATTEMPT_UNPROVEN' });
    await answer(first, { status: 'succeeded', document: { type: 'counterparty', erpKey: 'client:42', ref: REF, code: '1', contractRef: CONTRACT } });
    expect(await intent(gen2.intentId)).toMatchObject({ state: 'needs_reconciliation', resultCode: 'LATE_EVIDENCE' });
    await answer(a1, { status: 'succeeded', document: { type: 'counterparty', erpKey: 'client:42', ref: OTHER_REF, code: '2', contractRef: CONTRACT } });
    expect(await intent(gen2.intentId)).toMatchObject({ state: 'needs_reconciliation', resultCode: 'TWO_SUCCESSES' });
    expect(await clientRef()).toBeNull();
  });

  it('the newer success applied before a stored earlier one does not close the reconciliation by itself', async () => {
    const gen1 = await create();
    const first = await commandOf(gen1.intentId);
    await q(`UPDATE onec_agent_commands SET status = 'received', lease_count = 1, received_at = now() - interval '3 hours' WHERE command_id = $1`, [first]);
    await writes.sweep();
    await writes.resolve(gen1.intentId, { action: 'absent' }, await seen(gen1.intentId, 'outcome_unknown', 1), user, ctx());
    const gen2 = await create();
    const a1 = await commandOf(gen2.intentId);
    await q(`UPDATE onec_agent_commands SET status = 'cancelled', lease_count = 1, updated_at = now() - interval '5 minutes' WHERE command_id = $1`, [a1]);
    await writes.sweep();
    await writes.retry(gen2.intentId, 1, user, ctx());
    await answer(await commandOf(gen2.intentId), { status: 'business_error', error: { code: 'COUNTERPARTY_EXISTS', retryable: false, details: { refs: [] } } });
    expect(await intent(gen2.intentId)).toMatchObject({ state: 'needs_reconciliation', resultCode: 'EARLIER_ATTEMPT_UNPROVEN' });
    // both successes stored; the relay handles B (generation 2) before A (generation 1)
    await commands.result(agent, a1, Buffer.from(JSON.stringify({ commandId: a1, resultVersion: 1, status: 'succeeded',
      document: { type: 'counterparty', erpKey: 'client:42', ref: OTHER_REF, code: '2', contractRef: CONTRACT } })));
    await commands.result(agent, first, Buffer.from(JSON.stringify({ commandId: first, resultVersion: 1, status: 'succeeded',
      document: { type: 'counterparty', erpKey: 'client:42', ref: REF, code: '1', contractRef: CONTRACT } })));
    await db.transaction((tx) => writes.onCompleted(tx, { commandId: a1, commandType: 'counterparty.ensure', status: 'succeeded', sourceModule: 'onec-write' }));
    expect(await intent(gen2.intentId)).toMatchObject({ state: 'needs_reconciliation', resultCode: 'LATE_EVIDENCE' });
    expect(await clientRef()).toBeNull();
    await db.transaction((tx) => writes.onCompleted(tx, { commandId: first, commandType: 'counterparty.ensure', status: 'succeeded', sourceModule: 'onec-write' }));
    expect(await intent(gen2.intentId)).toMatchObject({ state: 'needs_reconciliation', resultCode: 'TWO_SUCCESSES' });
    expect(await clientRef()).toBeNull();
  });

  it('an overdue lease is retired: the agent can never get the command again; «Повторить» is refused while an answer waits to be applied', async () => {
    const created = await create();
    const commandId = await commandOf(created.intentId);
    await q(`UPDATE onec_agent_commands SET status = 'leased', lease_count = 1, leased_at = now() - interval '3 hours', lease_expires_at = now() - interval '3 hours'
             WHERE command_id = $1`, [commandId]);
    await writes.sweep();
    expect((await q('SELECT status FROM onec_agent_commands WHERE command_id = $1', [commandId])).rows[0].status).toBe('cancelled');
    expect(await intent(created.intentId)).toMatchObject({ state: 'outcome_unknown', attemptResult: 'overdue' });
    // the answer is stored, the relay has not run: a retry now would send a second command blind
    await commands.result(agent, commandId, Buffer.from(JSON.stringify({ commandId, resultVersion: 1, status: 'business_error',
      error: { code: 'DEFAULTS_INCOMPLETE', retryable: false } })));
    expect(await code(() => writes.retry(created.intentId, 1, user, ctx()))).toBe('409 ONEC_WRITE_CHANGED');
    await monitor.relayOutbox();
    expect((await intent(created.intentId)).state).toBe('failed_final');
  });

  it('the command journal shows the bodies of a write only to whoever has the rights on the client', async () => {
    const created = await create();
    const commandId = await commandOf(created.intentId);
    await answer(commandId, { status: 'succeeded', document: { type: 'counterparty', erpKey: 'client:42', ref: REF, code: '00-77', contractRef: CONTRACT } });
    const operator = await commands.get(commandId, ['onec.view', 'onec.manage', 'onec.commands.send']);
    expect(operator).toMatchObject({ payload: { redacted: true }, result: { redacted: true }, entityLabel: null });
    expect(JSON.stringify(operator)).not.toContain(REF);
    // the rights on the client without «данные контрагента 1С» still see no bodies (the result names 1C counterparties)
    expect(await commands.get(commandId, ['onec.view', ...PERMISSIONS])).toMatchObject({ payload: { redacted: true } });
    const owner = await commands.get(commandId, ['onec.view', ...PERMISSIONS, 'clients.onec_data.view']);
    expect(owner).toMatchObject({ payload: { erpKey: 'client:42', name: 'Тест Клиент Записи' }, result: { status: 'succeeded' }, entityLabel: 'Тест Клиент Записи' });
    const listed = await commands.list({ agentId: 'agent-w' }, ['onec.view']);
    expect(listed[0]).not.toHaveProperty('payload');
  });
});
