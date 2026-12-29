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
import { OnecOutboxRelayKick } from '../onec-agent/application/onec-outbox-relay-kick';
import type { OnecRuntimeConfig, OnecRuntimeConfigService } from '../onec-agent/onec-runtime-config.service';
import { ClientCounterpartyRepository } from '../party-contacts/client-counterparty.repository';
import type { SupplierOnecContactsService } from '../party-contacts/supplier-onec-contacts.service';
import { ClientWriteKind } from './client-write.kind';
import { FilmNomenclatureRepository } from './film-nomenclature.repository';
import { FilmWriteKind } from './film-write.kind';
import { OnecWriteService } from './onec-write.service';

/** Same switch as the other 1C suites: needs the stage PostgreSQL container (an isolated schema in it). */
const suite = process.env.ONEC_AGENT_DOCKER_TEST === 'true' ? describe : describe.skip;

const PERMISSIONS = ['clients.view', 'clients.update', 'onec.write.request'] as const;
const FILM_PERMISSIONS = ['references.manage', 'onec.write.request'] as const;
const user: CurrentUser = { id: '7', username: 'E2E-Тест', role: 'admin', roleId: 1, permissions: [...PERMISSIONS] };
const ctx = (requestId = `r-${randomUUID()}`) => ({ requestId, correlationId: null });
const runtimeConfig: { -readonly [K in keyof OnecRuntimeConfig]: OnecRuntimeConfig[K] } = {
  enabled: true, agentPort: 3901, ingressSecrets: ['x'.repeat(40)], clientCertHeader: 'x-forwarded-tls-client-cert',
  sessionTtlMs: 600000, heartbeatIntervalMs: 60000, monitorOwner: 'none', monitorIntervalMs: 60000,
};
const runtime = { get: () => runtimeConfig, requireEnabled: () => undefined } as unknown as OnecRuntimeConfigService;
const CLEARED = ['onec_write_attempts', 'onec_write_intents', 'onec_agent_commands', 'onec_alerts', 'onec_alert_episodes', 'onec_outbox_events', 'onec_audit_links', 'onec_agent_incidents', 'onec_agent_certificates', 'onec_etl_mirror_rows', 'onec_etl_entity_state', 'onec_agent_config_versions', 'onec_agent_config_drafts', 'onec_agent_status', 'onec_agent_status_history', 'onec_agent_sessions', 'onec_agents', 'onec_sources', 'clients', 'client_phones', 'films', 'onec_write_mappings', 'outbox_events', 'command_idempotency_keys',
  'audit_log_related_entity', 'audit_log'];
const REF = '0a1b2c3d-4e5f-4061-8a7b-9c0d1e2f3a4b';
const OTHER_REF = '1b2c3d4e-5f60-4172-9b8c-0d1e2f3a4b5c';
const CONTRACT = '2c3d4e5f-6071-4283-8c9d-1e2f3a4b5c6d';

suite('ERP → 1C writes: a client and a film — isolated PostgreSQL', () => {
  const schema = `e2e_onec_write_${randomUUID().replaceAll('-', '')}`;
  let pool: Pool;
  let db: DatabaseService;
  let commands: OnecCommandsService;
  let monitor: OnecMonitorService;
  let writes: OnecWriteService;
  let links: ClientCounterpartyRepository;
  let films: FilmNomenclatureRepository;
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
      CREATE TABLE command_idempotency_keys(LIKE public.command_idempotency_keys INCLUDING ALL);
      CREATE TABLE clients(client_id bigint PRIMARY KEY, client_name citext NOT NULL, ref_key_1c uuid, edited_by bigint, is_active boolean NOT NULL DEFAULT true, person_type text);
      CREATE UNIQUE INDEX idx_clients__ref_key_1c ON clients(ref_key_1c) WHERE ref_key_1c IS NOT NULL;
      CREATE TABLE client_phones(phone_id bigserial PRIMARY KEY, client_id bigint NOT NULL, phone_number text NOT NULL, phone_type text, is_primary boolean);
      CREATE TABLE films(film_id bigint PRIMARY KEY, film_name varchar NOT NULL, vendor_id smallint, ref_key_1c uuid, canonical_film_id bigint, is_active boolean NOT NULL DEFAULT true, edited_by bigint);
      CREATE UNIQUE INDEX idx_films__ref_key_1c ON films(ref_key_1c) WHERE ref_key_1c IS NOT NULL;
      CREATE TABLE onec_write_mappings(source_id bigint, kind text, erp_key text, onec_ref uuid);`);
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
    await q(`SET search_path=${schema},public; ${readFileSync(new URL('../../../db/migrations/322_onec_write_delete_guard.sql', import.meta.url), 'utf8')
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
    films = new FilmNomenclatureRepository(db, permissions);
    const contacts = { syncClientsSoon: (ids: readonly number[]) => { synced.push(...ids); } } as unknown as SupplierOnecContactsService;
    writes = new OnecWriteService(db, commands, repo, hooks, [new ClientWriteKind(links, contacts), new FilmWriteKind(films)], permissions, runtime);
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
    // Plain deletes, not TRUNCATE: a truncate of two dozen tables per test makes PostgreSQL wait for the disk of the shared
    // host. `replica` — the guards of the module refuse these deletes on purpose; only this local transaction skips them.
    await q(`BEGIN; SET LOCAL session_replication_role = replica;
      ${CLEARED.map((table) => `DELETE FROM ${table};`).join(' ')}
      SELECT setval(pg_get_serial_sequence('onec_sources', 'source_id'), 1, false); COMMIT;
      INSERT INTO onec_sources (code, display_name) VALUES ('unf', 'Тест');
      INSERT INTO onec_agents (agent_id, source_id, site_id, display_name) VALUES ('agent-w', 1, 's', 'E2E');
      INSERT INTO onec_agent_config_versions (agent_id, config_version, status, configuration_canonical, config_hash, published_from_revision)
        VALUES ('agent-w', 1, 'published', '{"commandTypes":["counterparty.ensure","nomenclature.create"]}', 'h', 1);
      INSERT INTO onec_etl_entity_state (source_id, entity_code, last_status, last_snapshot_at, snapshot_version)
        VALUES (1, 'counterparties', 'done', now(), NULL), (1, 'counterparty_phones', 'done', now(), now()), (1, 'items', 'done', now(), NULL);
      INSERT INTO films (film_id, film_name) VALUES (7, 'Лен светлый Алер'), (8, 'Крем Брюле');
      INSERT INTO clients (client_id, client_name, person_type) VALUES (42, 'Тест Клиент Записи', 'individual'), (43, 'Тест Другой', 'legal');
      INSERT INTO client_phones (client_id, phone_number, phone_type, is_primary) VALUES (42, '8 701 555 44 33', 'mobile', true);`);
  });

  /** A new accepted snapshot of every 1C set. */
  const snapshotNow = () => q(`UPDATE onec_etl_entity_state SET last_snapshot_at = clock_timestamp(),
    snapshot_version = CASE WHEN snapshot_version IS NOT NULL THEN clock_timestamp() END`);
  const code = async (fn: () => Promise<unknown>) => {
    try { await fn(); return 'ok'; } catch (error) { if (error instanceof ApiError) return `${error.statusCode} ${error.code}`; throw error; }
  };
  const create = async (clientId = 42, key = `k-${randomUUID()}`) => {
    const state = await writes.state('client', clientId, user);
    // No preview while a write holds the client: the backend must refuse whatever hash is sent.
    return writes.create('client', clientId, { expectedPayloadHash: state.preview?.payloadHash ?? 'none' }, key, user, ctx());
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
    const state = await writes.state('client', 42, user);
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
    expect(await intent(created.intentId)).toMatchObject({ state: 'succeeded', objectCode: '00-77', attemptStatus: 'finished' });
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
    const hash = (await writes.state('client', 42, user)).preview!.payloadHash!;
    const first = await writes.create('client', 42, { expectedPayloadHash: hash }, key, user, ctx());
    // the answer was lost: the same click (same key, same payload the user saw) again
    const again = await writes.create('client', 42, { expectedPayloadHash: hash }, key, user, ctx());
    expect(again.intentId).toBe(first.intentId);
    expect(again.created).toBe(false);
    expect(await code(() => writes.create('client', 42, { expectedPayloadHash: 'other' }, key, user, ctx()))).toBe('409 ONEC_WRITE_IDEMPOTENCY_CONFLICT');
  });

  it('refuses before sending: a similar counterparty in 1C, a stale copy, a changed payload, not enabled, no right', async () => {
    await mirror(REF, 'Совсем другое имя', ['+7 (701) 555-44-33']);
    const state = await writes.state('client', 42, { ...user, permissions: [...PERMISSIONS, 'clients.onec_data.view'] });
    expect(state.preview!.candidates).toEqual([expect.objectContaining({ refKey1c: REF, matchedBy: ['phone'], linkedClientName: null })]);
    expect(await code(() => create())).toBe('409 ONEC_WRITE_CANDIDATES_FOUND');
    await q('DELETE FROM onec_etl_mirror_rows');

    await q(`UPDATE onec_etl_entity_state SET last_snapshot_at = now() - interval '3 hours' WHERE entity_code = 'counterparties'`);
    expect(await code(() => create())).toBe('409 ONEC_MIRROR_STALE');
    await q(`UPDATE onec_etl_entity_state SET last_snapshot_at = now()`);
    await q(`UPDATE onec_etl_entity_state SET revoked_at = now() WHERE entity_code = 'counterparty_phones'`);
    expect(await code(() => create())).toBe('409 ONEC_MIRROR_STALE');
    await q(`UPDATE onec_etl_entity_state SET revoked_at = NULL`);

    const hash = (await writes.state('client', 42, user)).preview!.payloadHash!;
    await q(`INSERT INTO client_phones (client_id, phone_number) VALUES (42, '8 702 000 00 00')`);
    expect(await code(() => writes.create('client', 42, { expectedPayloadHash: hash }, `k-${randomUUID()}`, user, ctx()))).toBe('409 ONEC_WRITE_PAYLOAD_CHANGED');

    rights = ['clients.view', 'clients.update'];
    expect(await code(() => create())).toBe('403 FORBIDDEN');
    rights = [...PERMISSIONS];
    runtimeConfig.enabled = false;
    expect((await writes.state('client', 42, user)).preview!.issues.map((issue) => issue.code)).toContain('ONEC_INTEGRATION_DISABLED');
    expect(await code(() => writes.create('client', 42, { expectedPayloadHash: 'x' }, `k-${randomUUID()}`, user, ctx()))).toBe('422 ONEC_INTEGRATION_DISABLED');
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
    // the copy is not newer than the answer of 1C: the same payload is not sent again
    expect(await code(() => create())).toBe('422 ONEC_WRITE_NOT_READY');
    await snapshotNow();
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
    const hash = (await writes.state('client', 42, user)).preview!.payloadHash!;
    const key = `k-${randomUUID()}`;
    const [a, b] = await Promise.all([
      writes.create('client', 42, { expectedPayloadHash: hash }, key, user, ctx()),
      writes.create('client', 42, { expectedPayloadHash: hash }, key, user, ctx()),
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
    // the relay does not promise the order of events: here it is the refusal first, on purpose
    for (const [commandId, status] of [[second, 'business_error'], [first, 'succeeded']] as const) {
      await db.transaction((tx) => writes.onCompleted(tx, { commandId, commandType: 'counterparty.ensure', status, sourceModule: 'onec-write' }));
    }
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
    expect((await writes.state('client', 42, user)).preview).toMatchObject({ candidates: [], ready: true });
    await mirror(OTHER_REF, 'Тест Клиент Записи');
    expect((await writes.state('client', 42, { ...user, permissions: [...PERMISSIONS, 'clients.onec_data.view'] })).preview!.candidates.map((candidate) => candidate.refKey1c)).toEqual([OTHER_REF]);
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
    const state = await writes.state('client', 42, { ...user, permissions: [...PERMISSIONS] });
    expect(state.preview).toMatchObject({ candidates: [], duplicateFound: true, ready: false });
    const withData = await writes.state('client', 42, { ...user, permissions: [...PERMISSIONS, 'clients.onec_data.view'] });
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

  // ------------------------------------------------------------------ films (slice C4)

  const filmUser: CurrentUser = { ...user, permissions: [...FILM_PERMISSIONS] };
  const item = (ref: string, name: string, extra: Record<string, unknown> = {}) =>
    q(`INSERT INTO onec_etl_mirror_rows (source_id, entity_code, source_key, deleted, data, row_hash, first_seen_run, last_run_id)
       VALUES (1, 'items', $1, false, $2::jsonb, 'h', gen_random_uuid(), gen_random_uuid())`,
    [ref, JSON.stringify({ Ref_Key: ref, Description: name, Code: '00-9', IsFolder: 'false', DeletionMark: 'false', ...extra })]);
  const filmRef = async (filmId = 7) => (await q('SELECT lower(ref_key_1c::text) AS ref FROM films WHERE film_id = $1', [filmId])).rows[0].ref as string | null;
  const createFilm = async (filmId = 7, confirm = false) => {
    rights = [...FILM_PERMISSIONS];
    const { preview } = await writes.state('film', filmId, filmUser);
    return writes.create('film', filmId, { expectedPayloadHash: preview?.payloadHash ?? 'none', ...(confirm && preview?.similarHash ? { confirmedSimilarHash: preview.similarHash } : {}) },
      `k-${randomUUID()}`, filmUser, ctx());
  };
  const filmDocument = (ref: string) => ({ type: 'nomenclature', erpKey: 'film:7', ref, code: 'НФ-1', unit: 'пог. м' });

  it('film: created and linked by the result; the client commands and rights stay apart', async () => {
    rights = [...PERMISSIONS];
    expect(await code(async () => writes.create('film', 7, { expectedPayloadHash: 'x' }, `k-${randomUUID()}`, filmUser, ctx()))).toBe('403 FORBIDDEN');
    const created = await createFilm();
    const command = await commandOf(created.intentId);
    expect((await q('SELECT command_type, payload_canonical::jsonb AS p, ordering_key, source_entity_type FROM onec_agent_commands WHERE command_id = $1', [command])).rows[0])
      .toEqual({ command_type: 'nomenclature.create', p: { erpKey: 'film:7', kind: 'film', name: 'Лен светлый Алер' }, ordering_key: 'film:7', source_entity_type: 'film' });
    await answer(command, { status: 'succeeded', document: filmDocument(REF) });
    expect(await filmRef()).toBe(REF);
    const audit = (await q(`SELECT a.event, a.related_client_id, r.entity_type, r.entity_id::int AS id FROM audit_log a JOIN audit_log_related_entity r USING (audit_id)
                             WHERE a.event IN ('film.nomenclature_linked', 'onec.write.succeeded') ORDER BY a.event`)).rows;
    expect(audit).toEqual([
      { event: 'film.nomenclature_linked', related_client_id: null, entity_type: 'film', id: 7 },
      { event: 'onec.write.succeeded', related_client_id: null, entity_type: 'film', id: 7 }]);
    // a document that is not a film nomenclature is never linked
    const second = await createFilm(8);
    await answer(await commandOf(second.intentId), { status: 'succeeded', document: { ...filmDocument(OTHER_REF), erpKey: 'film:8', unit: 'шт' } });
    expect(await intent(second.intentId)).toMatchObject({ state: 'needs_reconciliation', resultCode: 'RESULT_DOCUMENT_INVALID' });
    expect(await filmRef(8)).toBeNull();
  });

  it('the result of 1C is applied right after it is stored, without the monitor tick; the linked film names its nomenclature', async () => {
    rights = [...FILM_PERMISSIONS];
    expect(await films.linkedItem(7)).toBeNull();
    // The wiring of the module: the command service asks, the monitor relays.
    const kick = new OnecOutboxRelayKick();
    const kicked = new OnecCommandsService(new PgOnecCommandRepository(db), new PgOnecRepository(db), new OnecAuditWriter(new PgOnecRepository(db)), wakeups,
      runtime, new PgOnecEtlRepository(db), kick);
    kick.listen(() => monitor.relaySoon());
    try {
      const created = await createFilm();
      const commandId = await commandOf(created.intentId);
      await kicked.result(agent, commandId, Buffer.from(JSON.stringify({ commandId, resultVersion: 1, status: 'succeeded', document: filmDocument(REF) })));
      for (let i = 0; i < 100 && (await filmRef()) === null; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
      expect(await filmRef()).toBe(REF);
      expect(await intent(created.intentId)).toMatchObject({ state: 'succeeded' });
      // the early relay asks the database when the earliest event that was put off may be tried again
      const repo = new PgOnecRepository(db);
      expect(await repo.nextOutboxRetryInMs(65000)).toBeNull();
      await q(`UPDATE onec_outbox_events SET status = 'pending', next_attempt_at = now() + interval '3 seconds' WHERE event_type = 'onec.command.completed'`);
      const wait = await repo.nextOutboxRetryInMs(65000);
      expect(wait).toBeGreaterThan(2000);
      expect(wait).toBeLessThanOrEqual(3000);
      expect(await repo.nextOutboxRetryInMs(1000)).toBeNull(); // beyond the horizon: the tick's business
      // already due (it became due while a pass worked): zero, not «nothing»
      await q(`UPDATE onec_outbox_events SET next_attempt_at = now() - interval '1 second' WHERE event_type = 'onec.command.completed'`);
      expect(await repo.nextOutboxRetryInMs(65000)).toBe(0);
      // an early pass lets a failed event go exactly as it was
      await q(`UPDATE onec_outbox_events SET status = 'processing', locked_by = 'w', attempts = 3, next_attempt_at = now() - interval '5 seconds' WHERE event_type = 'onec.command.completed'`);
      const before = (await q(`SELECT event_id, next_attempt_at FROM onec_outbox_events WHERE event_type = 'onec.command.completed'`)).rows[0];
      await repo.releaseOutboxEvent(String(before.event_id), 'w', 'lock wait');
      expect((await q(`SELECT status, attempts, next_attempt_at, locked_by, last_error FROM onec_outbox_events WHERE event_id = $1`, [before.event_id])).rows[0])
        .toEqual({ status: 'pending', attempts: 3, next_attempt_at: before.next_attempt_at, locked_by: null, last_error: 'lock wait' });
      await q(`UPDATE onec_outbox_events SET status = 'processed' WHERE event_type = 'onec.command.completed'`);
    } finally {
      kick.listen(null);
    }
    // The 1C copy has not read the new item yet: the name and the code are those of ERP's own write.
    expect(await films.linkedItem(7)).toEqual({ name: 'Лен светлый Алер', code: filmDocument(REF).code });
    // The copy has it: its name and code, even when 1C renamed the item.
    await item(REF, 'Лен светлый AL55 ; Алер');
    expect(await films.linkedItem(7)).toMatchObject({ name: 'Лен светлый AL55 ; Алер' });
    expect(await films.linkedItem(8)).toBeNull();
    // a key in place of the name or the code (the copy or the answer of 1C) is never returned
    await q(`UPDATE onec_etl_mirror_rows SET data = data || jsonb_build_object('Description', $1::text, 'Code', upper($1::text)) WHERE entity_code = 'items' AND lower(source_key) = $1`, [REF]);
    expect(await films.linkedItem(7)).toEqual({ name: '—', code: null });
    await q(`UPDATE onec_etl_mirror_rows SET data = data || jsonb_build_object('Description', 'Плёнка (' || $1::text || ')', 'Code', 'НФ-7') WHERE entity_code = 'items' AND lower(source_key) = $1`, [REF]);
    expect(await films.linkedItem(7)).toEqual({ name: 'Плёнка', code: 'НФ-7' });
    await q(`UPDATE onec_etl_mirror_rows SET data = data || jsonb_build_object('Description', 'Film_' || $1::text || 'x', 'Code', 'AL-7-') WHERE entity_code = 'items' AND lower(source_key) = $1`, [REF]);
    expect(await films.linkedItem(7)).toEqual({ name: 'Filmx', code: 'AL-7-' });
    // a row marked for deletion or a folder is not the linked item either (the same rule as the search and the link)
    for (const flag of ['DeletionMark', 'IsFolder']) {
      await q(`UPDATE onec_etl_mirror_rows SET data = data || jsonb_build_object($2::text, 'true') WHERE entity_code = 'items' AND lower(source_key) = $1`, [REF, flag]);
      expect(await films.linkedItem(7)).toEqual({ name: 'Лен светлый Алер', code: filmDocument(REF).code });
      await q(`UPDATE onec_etl_mirror_rows SET data = data - $2::text WHERE entity_code = 'items' AND lower(source_key) = $1`, [REF, flag]);
    }
    // an item that is gone from the base is not what the film is shown as linked to (the write below is used instead)
    await q(`UPDATE onec_etl_mirror_rows SET missing_in_source_at = now() WHERE entity_code = 'items' AND lower(source_key) = $1`, [REF]);
    expect(await films.linkedItem(7)).toEqual({ name: 'Лен светлый Алер', code: filmDocument(REF).code });
    await q(`DELETE FROM onec_etl_mirror_rows WHERE entity_code = 'items'`);
    await q(`UPDATE onec_write_intents SET result_facts = result_facts || jsonb_build_object('objectCode', $1::text) WHERE entity_id = 7`, [REF]);
    expect(await films.linkedItem(7)).toEqual({ name: 'Лен светлый Алер', code: null });
  });

  it('film: the same name in 1C refuses the creation (any case and spaces), whoever confirms', async () => {
    await item(REF, 'ЛЕН  светлый алер');
    rights = [...FILM_PERMISSIONS];
    expect((await writes.state('film', 7, filmUser)).preview).toMatchObject({ duplicateFound: true, ready: false, candidates: [{ refKey1c: REF }], similar: [] });
    expect(await code(() => createFilm(7, true))).toBe('409 ONEC_WRITE_CANDIDATES_FOUND');
    // a folder or a marked one is not a duplicate
    await q(`UPDATE onec_etl_mirror_rows SET data = data || '{"DeletionMark":"true"}' WHERE entity_code = 'items'`);
    expect((await createFilm()).created).toBe(true);
  });

  it('film: similar names need the confirmation of exactly the list the person saw; it is kept with the approval', async () => {
    await item(REF, 'Лен светлый AL55 пленка ; Алер');
    await item(OTHER_REF, 'Бетон графит ; Kira');
    rights = [...FILM_PERMISSIONS];
    const { preview } = await writes.state('film', 7, filmUser);
    expect(preview).toMatchObject({ duplicateFound: false, ready: true, similar: [{ refKey1c: REF, name: 'Лен светлый AL55 пленка ; Алер', linkedFilmName: null }] });
    expect(await code(() => createFilm())).toBe('409 ONEC_WRITE_SIMILAR_UNCONFIRMED');
    // the list changed after the person looked: the old confirmation is about another list
    await item(CONTRACT, 'Лен светлый матовый ; Алер');
    expect(await code(() => writes.create('film', 7, { expectedPayloadHash: preview!.payloadHash!, confirmedSimilarHash: preview!.similarHash! }, `k-${randomUUID()}`, filmUser, ctx())))
      .toBe('409 ONEC_WRITE_SIMILAR_UNCONFIRMED');
    // the same object, but its name in 1C is another one now: the person has not seen it
    const seenNow = (await writes.state('film', 7, filmUser)).preview!;
    await q(`UPDATE onec_etl_mirror_rows SET data = data || '{"Description":"Лен светлый AL77 пленка ; Алер"}' WHERE entity_code = 'items' AND source_key = $1`, [REF]);
    expect(await code(() => writes.create('film', 7, { expectedPayloadHash: seenNow.payloadHash!, confirmedSimilarHash: seenNow.similarHash! }, `k-${randomUUID()}`, filmUser, ctx())))
      .toBe('409 ONEC_WRITE_SIMILAR_UNCONFIRMED');
    // another name of the film (here only another case, so the list is the same): the confirmation was about the other one
    const before = (await writes.state('film', 7, filmUser)).preview!;
    await q(`UPDATE films SET film_name = 'Лен СВЕТЛЫЙ Алер' WHERE film_id = 7`);
    const renamed = (await writes.state('film', 7, filmUser)).preview!;
    expect(renamed.similar).toEqual(before.similar);
    expect(await code(() => writes.create('film', 7, { expectedPayloadHash: renamed.payloadHash!, confirmedSimilarHash: before.similarHash! }, `k-${randomUUID()}`, filmUser, ctx())))
      .toBe('409 ONEC_WRITE_SIMILAR_UNCONFIRMED');
    const created = await createFilm(7, true);
    const kept = (await q(`SELECT cross_check->'confirmedSimilar' AS list FROM onec_write_intents WHERE intent_id = $1`, [created.intentId])).rows[0].list as Array<{ refKey1c: string }>;
    expect(kept.map((entry) => entry.refKey1c).sort()).toEqual([REF, CONTRACT].sort());
    const approved = (await q(`SELECT after_json->'confirmedSimilar' AS list FROM audit_log WHERE event = 'onec.write.approved'`)).rows[0].list as string[];
    expect([...approved].sort()).toEqual([REF, CONTRACT].sort());
  });

  it('film: NAME_EXISTS of 1C is final with the named nomenclature; «Связать» then links it', async () => {
    const created = await createFilm();
    await answer(await commandOf(created.intentId), { status: 'business_error', error: { code: 'NAME_EXISTS', message: 'm', retryable: false, details: { ref: REF } } });
    expect((await writes.intentById(db, created.intentId, true)).intent).toMatchObject({ state: 'failed_final', resultCode: 'NAME_EXISTS', candidates: [{ ref: REF, matchedBy: 'name' }] });
    expect(await code(() => films.setLink(7, REF, null, `k-${randomUUID()}`, filmUser, { requestId: 'r', correlationId: null }))).toBe('422 FILM_NOMENCLATURE_UNKNOWN');
    // until the copy is newer than that answer nothing is sent again; a renamed film is another request
    const commandsSent = async () => (await q('SELECT count(*)::int AS n FROM onec_agent_commands')).rows[0].n as number;
    expect((await writes.state('film', 7, filmUser)).preview).toMatchObject({ ready: false, issues: [{ code: 'ONEC_WRITE_EXISTS_PENDING' }] });
    expect(await code(() => createFilm())).toBe('422 ONEC_WRITE_NOT_READY');
    expect(await commandsSent()).toBe(1);
    await q(`UPDATE films SET film_name = 'Лен тёмный Алер' WHERE film_id = 7`);
    expect((await writes.state('film', 7, filmUser)).preview).toMatchObject({ ready: true });
    await q(`UPDATE films SET film_name = 'Лен светлый Алер' WHERE film_id = 7`);
    await item(REF, 'Лен светлый Алер');
    await snapshotNow();
    expect(await code(() => createFilm())).toBe('409 ONEC_WRITE_CANDIDATES_FOUND');
    await films.setLink(7, REF, null, `k-${randomUUID()}`, filmUser, { requestId: 'r', correlationId: null });
    expect(await filmRef()).toBe(REF);
    expect(await code(() => films.setLink(8, REF, null, `k-${randomUUID()}`, filmUser, { requestId: 'r', correlationId: null }))).toBe('409 FILM_NOMENCLATURE_TAKEN');
    expect(await code(() => films.setLink(7, OTHER_REF, null, `k-${randomUUID()}`, filmUser, { requestId: 'r', correlationId: null }))).toBe('409 FILM_NOMENCLATURE_CONFLICT');
  });

  it('film: nomenclature taken by another film needs a person; the film is held and cannot be linked or deleted meanwhile', async () => {
    await q('UPDATE films SET ref_key_1c = $1 WHERE film_id = 8', [REF]);
    await item(OTHER_REF, 'Совсем другая');
    const created = await createFilm();
    expect(await code(() => films.setLink(7, OTHER_REF, null, `k-${randomUUID()}`, filmUser, { requestId: 'r', correlationId: null }))).toBe('409 ONEC_WRITE_IN_PROGRESS');
    await expect(q('DELETE FROM films WHERE film_id = 7')).rejects.toMatchObject({ code: '23503', constraint: 'onec_write_delete_guard' });
    await answer(await commandOf(created.intentId), { status: 'succeeded', document: filmDocument(REF) });
    expect(await intent(created.intentId)).toMatchObject({ state: 'needs_reconciliation', resultCode: 'LINK_REF_TAKEN' });
    expect(await filmRef()).toBeNull();
    // a person of the other kind of right cannot decide it
    rights = [...PERMISSIONS];
    expect(await code(async () => writes.resolve(created.intentId, { action: 'absent' }, await seen(created.intentId, 'needs_reconciliation', 1), user, ctx()))).toBe('403 FORBIDDEN');
    rights = [...FILM_PERMISSIONS];
    await writes.resolve(created.intentId, { action: 'link', refKey1c: OTHER_REF }, await seen(created.intentId, 'needs_reconciliation', 1), filmUser, ctx());
    expect(await filmRef()).toBe(OTHER_REF);
    // the write was closed by a person's «Связать» with another object: its approved name is not that object's name
    expect(await films.linkedItem(7)).toEqual({ name: 'Совсем другая', code: '00-9' });
    await q(`DELETE FROM onec_etl_mirror_rows WHERE entity_code = 'items' AND lower(source_key) = $1`, [OTHER_REF]);
    expect(await films.linkedItem(7)).toBeNull();
    await q('DELETE FROM films WHERE film_id = 7'); // a finished write does not hold
  });

  it('film: an alias or an inactive film is not written; a client with a live write cannot be deleted either', async () => {
    await q('UPDATE films SET canonical_film_id = 8 WHERE film_id = 7');
    expect(await code(() => createFilm())).toBe('422 ONEC_WRITE_NOT_READY');
    await q('UPDATE films SET canonical_film_id = NULL, is_active = false WHERE film_id = 7');
    expect(await code(() => createFilm())).toBe('422 ONEC_WRITE_NOT_READY');
    rights = [...PERMISSIONS];
    await create();
    await expect(q('DELETE FROM clients WHERE client_id = 42')).rejects.toMatchObject({ code: '23503', constraint: 'onec_write_delete_guard' });
    await q('DELETE FROM clients WHERE client_id = 43');
  });

  it('film: a manual link is one command per key: one event and one audit; the right is read again in the transaction', async () => {
    rights = [...FILM_PERMISSIONS];
    await item(REF, 'Лен светлый');
    await item(OTHER_REF, 'Лен другой');
    const key = `k-${randomUUID()}`;
    const events = async () => (await q(`SELECT payload_json->>'refKey1c' AS ref, payload_json->>'via' AS via FROM outbox_events WHERE event_type = 'film.nomenclature_linked' ORDER BY created_at`)).rows;
    await Promise.all([films.setLink(7, REF, null, key, filmUser, { requestId: 'r1', correlationId: null }), films.setLink(7, REF, null, key, filmUser, { requestId: 'r2', correlationId: null })]);
    expect(await events()).toEqual([{ ref: REF, via: 'card' }]);
    // relinked meanwhile: the old click repeated changes nothing back
    await films.setLink(7, OTHER_REF, REF, `k-${randomUUID()}`, filmUser, { requestId: 'r3', correlationId: null });
    expect(await films.setLink(7, REF, null, key, filmUser, { requestId: 'r4', correlationId: null })).toEqual({ filmId: 7, refKey1c: REF });
    expect(await filmRef()).toBe(OTHER_REF);
    expect(await events()).toHaveLength(2);
    expect((await q(`SELECT count(*)::int AS n FROM audit_log WHERE event = 'film.nomenclature_linked'`)).rows[0].n).toBe(2);
    expect(await code(() => films.setLink(8, REF, null, key, filmUser, { requestId: 'r5', correlationId: null }))).toBe('422 IDEMPOTENCY_KEY_REUSED');
    // revoked after the route let the request in
    rights = ['onec.write.request'];
    expect(await code(() => films.setLink(8, REF, null, `k-${randomUUID()}`, filmUser, { requestId: 'r6', correlationId: null }))).toBe('403 FORBIDDEN');
    expect(await filmRef(8)).toBeNull();
  });

  it('film: 1C answers after the write was resolved and the film deleted: the answer is kept, nothing is retried for ever', async () => {
    const created = await createFilm();
    const command = await commandOf(created.intentId);
    await q(`UPDATE onec_agent_commands SET status = 'received', lease_count = 1, received_at = now() - interval '3 hours' WHERE command_id = $1`, [command]);
    await writes.sweep();
    await writes.resolve(created.intentId, { action: 'absent' }, await seen(created.intentId, 'outcome_unknown', 1), filmUser, ctx());
    await q('DELETE FROM films WHERE film_id = 7');
    await answer(command, { status: 'succeeded', document: filmDocument(REF) });
    expect((await q('SELECT state, result_code, result_ref::text AS ref FROM onec_write_intents WHERE intent_id = $1', [created.intentId])).rows[0])
      .toEqual({ state: 'failed_final', result_code: 'LATE_EVIDENCE_ENTITY_DELETED', ref: REF });
    expect((await q(`SELECT count(*)::int AS n FROM onec_agent_incidents WHERE kind = 'onec_write_late_success'`)).rows[0].n).toBe(1);
    expect((await q('SELECT count(*)::int AS n FROM onec_outbox_events WHERE processed_at IS NULL')).rows[0].n).toBe(0);
    await q(`UPDATE onec_agent_commands SET updated_at = now() - interval '5 minutes' WHERE command_id = $1`, [command]);
    expect(await writes.sweep()).toBe(0);
  });

  /** An overdue film write a person has decided on; its command may still be answered. */
  const decidedOverdue = async (decision: { action: 'absent' } | { action: 'link'; refKey1c: string }) => {
    const created = await createFilm();
    const command = await commandOf(created.intentId);
    await q(`UPDATE onec_agent_commands SET status = 'received', lease_count = 1, received_at = now() - interval '3 hours' WHERE command_id = $1`, [command]);
    await writes.sweep();
    await writes.resolve(created.intentId, decision, await seen(created.intentId, 'outcome_unknown', 1), filmUser, ctx());
    return { intentId: created.intentId, command };
  };
  const row = async (intentId: string) =>
    (await q(`SELECT state, result_code, result_ref::text AS ref, result_facts->>'otherRef' AS other FROM onec_write_intents WHERE intent_id = $1`, [intentId])).rows[0];
  const nameExists = { status: 'business_error', error: { code: 'NAME_EXISTS', message: 'm', retryable: false, details: { ref: REF } } };

  it('film: a late NAME_EXISTS after «в 1С нет» keeps the creation refused until a newer copy, also over a cancelled generation', async () => {
    const first = await decidedOverdue({ action: 'absent' });
    await snapshotNow();
    // a newer generation, dropped before 1C got it
    const second = await createFilm();
    await q(`UPDATE onec_agent_commands SET status = 'expired_undelivered', updated_at = now() - interval '5 minutes' WHERE command_id = $1`, [await commandOf(second.intentId)]);
    await writes.sweep();
    await writes.resolve(second.intentId, { action: 'cancel' }, await seen(second.intentId, 'in_flight', 1), filmUser, ctx());
    await answer(first.command, nameExists);
    expect(await row(first.intentId)).toMatchObject({ state: 'failed_final', result_code: 'RESOLVED_ABSENT' });
    expect(await code(() => createFilm())).toBe('422 ONEC_WRITE_NOT_READY');
    expect((await q('SELECT count(*)::int AS n FROM onec_agent_commands')).rows[0].n).toBe(2);
    await snapshotNow();
    expect((await createFilm()).created).toBe(true);
  });

  it.each(['client', 'film'] as const)('%s: a late «already there» of an earlier write ends «Повторить» of the next one; a new write passes every check again', async (type) => {
    const who = type === 'film' ? filmUser : user;
    const make = () => (type === 'film' ? createFilm() : create());
    const first = await make();
    const command = await commandOf(first.intentId);
    await q(`UPDATE onec_agent_commands SET status = 'received', lease_count = 1, received_at = now() - interval '3 hours' WHERE command_id = $1`, [command]);
    await writes.sweep();
    await writes.resolve(first.intentId, { action: 'absent' }, await seen(first.intentId, 'outcome_unknown', 1), who, ctx());
    // the next generation did not reach 1C and may be repeated
    const second = await make();
    await q(`UPDATE onec_agent_commands SET status = 'expired_undelivered', updated_at = now() - interval '5 minutes' WHERE command_id = $1`, [await commandOf(second.intentId)]);
    await writes.sweep();
    expect(await intent(second.intentId)).toMatchObject({ state: 'in_flight', attemptStatus: 'finished' });
    await answer(command, type === 'film' ? nameExists
      : { status: 'business_error', error: { code: 'COUNTERPARTY_EXISTS', retryable: false, details: { refs: [{ ref: REF, matchedBy: 'name' }] } } });
    const sent = async () => (await q('SELECT count(*)::int AS n FROM onec_agent_commands')).rows[0].n as number;
    expect(await code(() => writes.retry(second.intentId, 1, who, ctx()))).toBe('409 ONEC_WRITE_EXISTS_REFUSED');
    expect(await intent(second.intentId)).toMatchObject({ state: 'in_flight', canRetry: false, existsRefused: true, canCancel: true });
    // a newer copy does not bring the retry back, whether it has the object or not: the retry would not look into it
    await snapshotNow();
    await (type === 'film' ? item(REF, 'Лен светлый Алер') : mirror(REF, 'Тест Клиент Записи'));
    expect(await code(() => writes.retry(second.intentId, 1, who, ctx()))).toBe('409 ONEC_WRITE_EXISTS_REFUSED');
    await writes.resolve(second.intentId, { action: 'cancel' }, await seen(second.intentId, 'in_flight', 1), who, ctx());
    expect(await code(make)).toBe('409 ONEC_WRITE_CANDIDATES_FOUND');
    expect(await sent()).toBe(2);
    await q('DELETE FROM onec_etl_mirror_rows');
    expect((await make()).created).toBe(true);
    expect(await sent()).toBe(3);
  });

  it('client: a snapshot that was tried but not published does not release the answer «already there»', async () => {
    const created = await create();
    await answer(await commandOf(created.intentId), { status: 'business_error', error: { code: 'COUNTERPARTY_EXISTS', retryable: false, details: { refs: [{ ref: REF, matchedBy: 'phone' }] } } });
    const issues = async () => (await writes.state('client', 42, user)).preview!.issues.map((issue) => issue.code);
    // the counterparties came, the phones were rejected: the copy still has the old phones
    await q(`UPDATE onec_etl_entity_state SET last_snapshot_at = clock_timestamp(), snapshot_rejected_reason = CASE WHEN entity_code = 'counterparty_phones' THEN 'ROWS_MISMATCH' END`);
    expect(await issues()).toEqual(['ONEC_WRITE_EXISTS_PENDING']);
    expect(await code(() => create())).toBe('409 ONEC_MIRROR_STALE');
    // a read of an ordinary set that failed has a newer moment too
    await snapshotNow();
    await q(`UPDATE onec_etl_entity_state SET snapshot_rejected_reason = NULL, last_status = CASE WHEN entity_code = 'counterparties' THEN 'failed' ELSE last_status END`);
    expect(await issues()).toEqual(['ONEC_WRITE_EXISTS_PENDING']);
    await q(`UPDATE onec_etl_entity_state SET last_status = 'done'`);
    expect(await issues()).toEqual([]);
    expect((await create()).created).toBe(true);
  });

  it.each(['client', 'film'] as const)('%s: «Оставить» keeps the link of this moment, not the one the card was showing', async (type) => {
    const who = type === 'film' ? filmUser : user;
    const THIRD = '3d4e5f60-7182-4394-9dae-2f3a4b5c6d7e';
    const created = await (type === 'film' ? createFilm() : create());
    const command = await commandOf(created.intentId);
    const refNow = () => (type === 'film' ? filmRef() : clientRef());
    for (const [ref, name] of [[REF, 'Первая'], [OTHER_REF, 'Вторая']] as const) await (type === 'film' ? item(ref, name) : mirror(ref, name));
    await q(`UPDATE onec_agent_commands SET status = 'received', lease_count = 1, received_at = now() - interval '3 hours' WHERE command_id = $1`, [command]);
    await writes.sweep();
    // «Оставить» needs a link
    expect(await code(async () => writes.resolve(created.intentId, { action: 'keep' }, await seen(created.intentId, 'outcome_unknown', 1), who, ctx()))).toBe('409 ONEC_WRITE_CHANGED');
    // the card is opened with the first link; somebody relinks; then 1C names a third object
    await writes.resolve(created.intentId, { action: 'link', refKey1c: REF }, await seen(created.intentId, 'outcome_unknown', 1), who, ctx());
    if (type === 'film') await films.setLink(7, OTHER_REF, REF, `k-${randomUUID()}`, filmUser, { requestId: 'r', correlationId: null });
    else await links.setLink(42, OTHER_REF, REF, user, 'r-manual');
    await answer(command, { status: 'succeeded', document: type === 'film' ? filmDocument(THIRD)
      : { type: 'counterparty', erpKey: 'client:42', ref: THIRD, code: '00-78', contractRef: CONTRACT } });
    expect(await intent(created.intentId)).toMatchObject({ state: 'needs_reconciliation', resultCode: 'TWO_SUCCESSES' });
    // the panel of the previous version sends the ref it was showing as an ordinary link: refused, not brought back
    expect(await code(async () => writes.resolve(created.intentId, { action: 'link', refKey1c: REF }, await seen(created.intentId, 'needs_reconciliation', 1), who, ctx()))).toBe('409 ONEC_WRITE_CHANGED');
    await writes.resolve(created.intentId, { action: 'keep' }, await seen(created.intentId, 'needs_reconciliation', 1), who, ctx());
    expect(await refNow()).toBe(OTHER_REF);
    expect(await row(created.intentId)).toEqual({ state: 'succeeded', result_code: 'RESOLVED_LINKED', ref: OTHER_REF, other: null });
    expect((await q(`SELECT after_json AS after FROM audit_log WHERE event = 'onec.write.resolved' ORDER BY created_at DESC LIMIT 1`)).rows[0].after)
      .toMatchObject({ action: 'keep', refKey1c: OTHER_REF });
  });

  it('film: an attempt repeated in the same write is refused too when 1C names the object by the earlier one', async () => {
    const created = await createFilm();
    const command = await commandOf(created.intentId);
    await q(`UPDATE onec_agent_commands SET status = 'received', lease_count = 1, received_at = now() - interval '3 hours' WHERE command_id = $1`, [command]);
    await writes.sweep();
    await writes.retry(created.intentId, 1, filmUser, ctx());
    await q(`UPDATE onec_agent_commands SET status = 'expired_undelivered', updated_at = now() - interval '5 minutes' WHERE command_id = $1`, [await commandOf(created.intentId)]);
    await writes.sweep();
    await answer(command, nameExists);
    expect(await code(() => writes.retry(created.intentId, 2, filmUser, ctx()))).toBe('409 ONEC_WRITE_EXISTS_REFUSED');
    expect(await intent(created.intentId)).toMatchObject({ state: 'outcome_unknown', canRetry: false, existsRefused: true, canResolve: true });
  });

  it('film: a refused name written in another case is the same request to 1C; another name is not', async () => {
    const created = await createFilm();
    await answer(await commandOf(created.intentId), nameExists);
    await q(`UPDATE films SET film_name = 'ЛЕН  светлый АЛЕР' WHERE film_id = 7`);
    expect((await writes.state('film', 7, filmUser)).preview).toMatchObject({ ready: false, issues: [{ code: 'ONEC_WRITE_EXISTS_PENDING' }] });
    expect(await code(() => createFilm())).toBe('422 ONEC_WRITE_NOT_READY');
    await q(`UPDATE films SET film_name = 'Лен светлый Алер 2' WHERE film_id = 7`);
    expect((await createFilm()).created).toBe(true);
  });

  it('client: the refused name and phones written another way are the same request; another number is another one', async () => {
    const created = await create();
    await answer(await commandOf(created.intentId), { status: 'business_error', error: { code: 'COUNTERPARTY_EXISTS', retryable: false, details: { refs: [{ ref: REF, matchedBy: 'phone' }] } } });
    const pending = async () => expect((await writes.state('client', 42, user)).preview).toMatchObject({ ready: false, issues: [{ code: 'ONEC_WRITE_EXISTS_PENDING' }] });
    await q(`UPDATE clients SET client_name = 'ТЕСТ клиент записи' WHERE client_id = 42`);
    await pending();
    await q(`UPDATE client_phones SET phone_number = '+7 (701) 555-44-33' WHERE client_id = 42`);
    await pending();
    await q(`INSERT INTO client_phones (client_id, phone_number, phone_type, is_primary) VALUES (42, '87015554433', 'work', false)`);
    await pending();
    await q(`UPDATE client_phones SET phone_number = '8 701 555 44 34' WHERE client_id = 42`);
    expect((await create()).created).toBe(true);
  });

  it('film: the link by a result keeps the correlation of the person who asked for the write', async () => {
    const correlationId = randomUUID();
    rights = [...FILM_PERMISSIONS];
    const { preview } = await writes.state('film', 7, filmUser);
    const created = await writes.create('film', 7, { expectedPayloadHash: preview!.payloadHash! }, `k-${randomUUID()}`, filmUser, { requestId: 'r-ask', correlationId });
    await answer(await commandOf(created.intentId), { status: 'succeeded', document: filmDocument(REF) });
    const event = (await q(`SELECT payload_json->>'correlationId' AS c, payload_json->>'requestId' AS r FROM outbox_events WHERE event_type = 'film.nomenclature_linked'`)).rows;
    expect(event).toEqual([{ c: correlationId, r: expect.stringMatching(/^onec-write:/) }]);
    expect((await q(`SELECT metadata_json->>'correlationId' AS c FROM audit_log WHERE event = 'film.nomenclature_linked'`)).rows).toEqual([{ c: correlationId }]);
  });

  it('film: a manual link that meets the catalog import on the same nomenclature is a conflict, not a failure', async () => {
    rights = [...FILM_PERMISSIONS];
    await item(REF, 'Лен светлый');
    const importer = await pool.connect();
    try {
      // the import has written the key to its film and has not committed yet
      await importer.query('BEGIN');
      await importer.query('UPDATE films SET ref_key_1c = $1 WHERE film_id = 8', [REF]);
      const linking = code(() => films.setLink(7, REF, null, `k-${randomUUID()}`, filmUser, { requestId: 'r', correlationId: null }));
      await expect.poll(async () => (await q(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'UPDATE films SET ref_key_1c%'`)).rows[0].n, { timeout: 10_000 }).toBeGreaterThan(0);
      await importer.query('COMMIT');
      expect(await linking).toBe('409 FILM_NOMENCLATURE_TAKEN');
    } finally {
      await importer.query('ROLLBACK');
      importer.release();
    }
    expect(await filmRef()).toBeNull();
  });

  it('film: a second object of 1C for a deleted film does not reopen its finished write', async () => {
    await item(OTHER_REF, 'Бетон графит');
    const write = await decidedOverdue({ action: 'link', refKey1c: OTHER_REF });
    await q('DELETE FROM films WHERE film_id = 7');
    await answer(write.command, { status: 'succeeded', document: filmDocument(REF) });
    expect(await row(write.intentId)).toEqual({ state: 'succeeded', result_code: 'TWO_SUCCESSES_ENTITY_DELETED', ref: OTHER_REF, other: REF });
    expect((await q(`SELECT count(*)::int AS n FROM onec_agent_incidents WHERE kind = 'onec_write_two_successes'`)).rows[0].n).toBe(1);
  });

  it('film: a late success after the film was merged holds nothing; unmerged, the film gets its object by its key', async () => {
    const write = await decidedOverdue({ action: 'absent' });
    await q('UPDATE films SET canonical_film_id = 8, is_active = false WHERE film_id = 7');
    await answer(write.command, { status: 'succeeded', document: filmDocument(REF) });
    expect(await row(write.intentId)).toMatchObject({ state: 'failed_final', result_code: 'LATE_EVIDENCE_ENTITY_MERGED', ref: REF });
    expect((await q(`SELECT count(*)::int AS n FROM onec_agent_incidents WHERE kind = 'onec_write_late_success'`)).rows[0].n).toBe(1);
    // the merge is reverted (nothing reserves the film); the same key finds the object 1C has already created
    await q('UPDATE films SET canonical_film_id = NULL, is_active = true WHERE film_id = 7');
    const again = await createFilm();
    const hash = (await q('SELECT approved_payload_hash AS h FROM onec_write_intents WHERE intent_id = $1', [again.intentId])).rows[0].h;
    await answer(await commandOf(again.intentId), { status: 'business_error', error: { code: 'DUPLICATE_ERP_KEY', retryable: false, details: { ref: REF, payloadHash: hash } } });
    expect(await filmRef()).toBe(REF);
  });

  it('film: the journal shows the bodies only with the rights on films; the rights on clients do not help', async () => {
    const created = await createFilm();
    const command = await commandOf(created.intentId);
    expect(await commands.get(command, ['onec.view', ...PERMISSIONS, 'clients.onec_data.view'])).toMatchObject({ payload: { redacted: true }, entityLabel: null });
    expect(await commands.get(command, ['onec.view', 'references.manage'])).toMatchObject({ payload: { redacted: true }, entityLabel: 'Лен светлый Алер' });
    expect(await commands.get(command, ['onec.view', ...FILM_PERMISSIONS])).toMatchObject({ payload: { erpKey: 'film:7', name: 'Лен светлый Алер' } });
  });
});
