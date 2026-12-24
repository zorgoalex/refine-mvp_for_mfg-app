import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client, type PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { CurrentUser } from '../../permissions/current-user';
import type { TransactionClient } from '../../database/database.types';
import type { DatabaseTransactionOptions } from '../../database/database.service';
import { getPermissionsForRole } from '../../permissions/permissions';
import { enterMdfCommand, discardMdfCommandBoundary } from '../mdf-board/application/mdf-command-boundary';
import { beginTransactionHooks, flushTransactionHooks, discardTransactionHooks } from '../../database/transaction-hooks';
import { PgCncChatSignalsRepository, confirmResultOf } from './pg-cnc-chat-signals-repository';
import { PgAuditLogRepository } from '../audit/adapters/pg-audit-log-repository';
import { PgCncTelegramRepository, ingestCompletionUpdateSql } from '../cnc-telegram/adapters/pg-cnc-telegram-repository';

const enabled = process.env.CNC_SAWN_SIGNAL_INTEGRATION === '1';
const tables = [
  'orders', 'order_details', 'order_hdf_details', 'order_statuses', 'production_statuses', 'order_workshops', 'users',
  'cnc_telegram_packets', 'cnc_telegram_packet_items', 'cnc_telegram_packet_whole_order_keys', 'mdf_board_manual_moves',
  'cut_job', 'cut_result', 'cut_result_board_projection', 'cut_result_label_map_projection', 'cut_result_archive_state',
  'cut_result_placement', 'cut_result_sheet_map', 'cut_param_profiles', 'bazis_cut_sets', 'bazis_cut_set_details',
  'materials', 'sheet_material_types', 'app_settings', 'status_automation_rules', 'outbox_events', 'audit_log',
  'audit_log_related_entity', 'command_idempotency_keys', 'cnc_manual_svg_telegram_send_requests',
  'cnc_manual_svg_telegram_send_request_files', 'cnc_telegram_worker_operations', 'cnc_telegram_worker_session_leases',
  'order_import_entity_map', 'bazis_order_links', 'cnc_telegram_packet_evidence_set', 'cnc_telegram_packet_item_evidence',
  'cnc_telegram_label_sheet_map', 'cnc_telegram_label_placement',
];
const own = ['cnc_chat_signal_messages', 'cnc_chat_signal_claims', 'cnc_chat_sawn_packet_signals', 'cnc_chat_sawn_signals',
  'cnc_chat_signal_return_resets', 'cnc_chat_signal_commands'];
const packetId = '00000000-0000-0000-0000-000000000292';
const requestId = '00000000-0000-0000-0000-000000000293';
const chat = '-100292';
const lease = { sourceChatId: chat, leaseToken: 'E2E-lease-token-0123456789-0123456789', leaseGeneration: 1,
  workerInstanceId: '00000000-0000-0000-0000-000000000294' };
const worker: CurrentUser = { id: '1', username: 'E2E-Тест воркер', role: 'admin', roleId: 1,
  permissions: getPermissionsForRole('admin') };

describe.skipIf(!enabled)('«Распилено» from the CNC chat — real PostgreSQL, owned isolated schema', { timeout: 60_000 }, () => {
  const schema = `e2e_sawn_${randomUUID().replaceAll('-', '')}`;
  const client = new Client({
    host: process.env.PG_TAILSCALE_BIND_IP || process.env.PG_BIND_IP || '127.0.0.1',
    database: process.env.PG_DB, user: process.env.PG_USER, password: process.env.PG_PASSWORD,
    connectionTimeoutMillis: 5000,
    options: '-c statement_timeout=20000 -c lock_timeout=5000 -c max_parallel_workers_per_gather=0 -c jit=off',
  });
  const tx: TransactionClient = {
    query: (text, params) => client.query(text, params ? [...params] : []),
    raw: client as unknown as PoolClient,
  };
  const database = {
    query: (text: string, params?: unknown[]) => client.query(text, params ?? []),
    transaction: async <T>(handler: (tx: TransactionClient) => Promise<T>, options: DatabaseTransactionOptions = {}) => {
      const scoped: TransactionClient = { ...tx };
      await client.query('BEGIN');
      beginTransactionHooks(scoped);
      try {
        if (options.mdf) await enterMdfCommand(scoped, options.mdf);
        const result = await handler(scoped);
        await flushTransactionHooks(scoped);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        discardTransactionHooks(scoped);
        discardMdfCommandBoundary(scoped);
      }
    },
  };
  const repository = new PgCncChatSignalsRepository(database as never);
  const other = new Client({
    host: process.env.PG_TAILSCALE_BIND_IP || process.env.PG_BIND_IP || '127.0.0.1',
    database: process.env.PG_DB, user: process.env.PG_USER, password: process.env.PG_PASSWORD,
    connectionTimeoutMillis: 5000, options: '-c statement_timeout=20000 -c lock_timeout=5000',
  });
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const otherDb = {
    query: (text: string, params?: unknown[]) => other.query(text, params ?? []),
    transaction: async <T>(handler: (tx: TransactionClient) => Promise<T>, options: DatabaseTransactionOptions = {}) => {
      const scoped: TransactionClient = { query: (text, params) => other.query(text, params ? [...params] : []),
        raw: other as unknown as PoolClient };
      await other.query('BEGIN');
      beginTransactionHooks(scoped);
      try {
        if (options.mdf) await enterMdfCommand(scoped, options.mdf);
        const result = await handler(scoped);
        await flushTransactionHooks(scoped);
        await other.query('COMMIT');
        return result;
      } catch (error) {
        await other.query('ROLLBACK');
        throw error;
      } finally {
        discardTransactionHooks(scoped);
        discardMdfCommandBoundary(scoped);
      }
    },
  };
  const otherRepository = new PgCncChatSignalsRepository(otherDb as never);

  beforeAll(async () => {
    // Real status automation runtime with a real «МДФ-доска распилено» rule (seeded per test).
    vi.stubEnv('BACKEND_STATUS_AUTOMATION', 'true');
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}; SET search_path=${schema},public`);
    for (const table of tables) await client.query(`CREATE TABLE ${schema}.${table} AS TABLE public.${table} WITH NO DATA`);
    await client.query(`
      ALTER TABLE order_details ALTER COLUMN production_round SET DEFAULT 1;
      ALTER TABLE audit_log ALTER COLUMN audit_id SET DEFAULT gen_random_uuid();
      ALTER TABLE mdf_board_manual_moves ALTER COLUMN move_id SET DEFAULT 1;
      ALTER TABLE mdf_board_manual_moves ALTER COLUMN version SET DEFAULT 1;
      ALTER TABLE users ADD PRIMARY KEY (user_id);
      ALTER TABLE cnc_telegram_packets ADD PRIMARY KEY (packet_id);
      ALTER TABLE cnc_manual_svg_telegram_send_requests ADD PRIMARY KEY (request_id);
      CREATE UNIQUE INDEX sawn_settings_key ON app_settings(setting_key);
      CREATE UNIQUE INDEX sawn_move_key ON mdf_board_manual_moves(card_kind,card_id);
      CREATE UNIQUE INDEX sawn_idempotency_key ON command_idempotency_keys(idempotency_key);
      CREATE UNIQUE INDEX sawn_outbox_key ON outbox_events(idempotency_key);
      ALTER TABLE outbox_events ALTER COLUMN outbox_event_id SET DEFAULT gen_random_uuid();
      CREATE UNIQUE INDEX sawn_related_key ON audit_log_related_entity(audit_id,entity_type,entity_id);`);
    const migration = (file: string) => readFileSync(new URL(`../../../db/migrations/${file}`, import.meta.url), 'utf8')
      .replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '');
    for (const file of ['165_mdf_engine_foundation.sql', '166_mdf_engine_fences.sql']) {
      await client.query(readFileSync(new URL(`../../../db/migrations/${file}`, import.meta.url), 'utf8'));
    }
    await client.query(migration('292_cnc_chat_sawn_signals.sql'));
    // 317 qualifies its tables with public. — here they are the isolated copies.
    await client.query(migration('317_cnc_chat_sawn_reactions.sql').replaceAll('public.', `${schema}.`));
    await client.query(migration('325_cnc_chat_sawn_signal_reactions.sql').replaceAll('public.', `${schema}.`));
    await other.connect();
    await other.query(`SET search_path=${schema},public`);
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await other.end().catch(() => undefined);
    try {
      await client.query(`SET search_path=public; DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      expect((await client.query('SELECT 1 FROM pg_namespace WHERE nspname=$1', [schema])).rows).toHaveLength(0);
    } finally {
      await client.end();
    }
  });

  beforeEach(async () => {
    await client.query("UPDATE mdf_engine_state SET mode='legacy'");
    await client.query(`TRUNCATE ${[...tables, ...own].map((table) => `${schema}.${table}`).join(',')} CASCADE`);
    await client.query(`
      INSERT INTO users(user_id,username,is_active) VALUES(1,'E2E-Тест',true);
      INSERT INTO order_statuses(order_status_id,order_status_name,sort_order,is_active)
        VALUES(1,'В производстве',10,true),(3,'Выдан',30,true);
      INSERT INTO production_statuses(production_status_id,production_status_code,production_status_name,sort_order,is_active)
        VALUES(1,'drawn','Отрисован',10,true),(2,'cut','Распилен',20,true),(7,'packed','Упакован',80,true),(8,'issued','Выдан',90,true);
      INSERT INTO orders(order_id,order_name,order_kind,order_status_id,delete_flag,version,created_by)
        VALUES(1,'E2E-Тест 292','production_order',1,false,1,1);
      INSERT INTO order_details(detail_id,order_id,detail_number,quantity,production_status_id,delete_flag,width,height)
        VALUES(11,1,1,1,1,false,100,200),(12,1,2,1,1,false,100,200);
      INSERT INTO cnc_telegram_packets(packet_id,external_packet_key,source_chat_id,source_message_id,source_version,
        payload_hash,workday,completion_status,thumbs_up,material_name,program_name,mdf_board_card_kind,created_at,updated_at,
        parse_status,rework,mdf_completion_returned,cutting_sequence_no)
        VALUES('${packetId}','E2E-Тест-292','${chat}','1',1,'E2E-hash',CURRENT_DATE,'pending',false,'МДФ 10мм','E2E-292',
        'machine_file',now(),now(),'parsed',false,false,292);
      INSERT INTO cnc_telegram_packet_items(packet_item_id,packet_id,match_order_id,match_detail_id,quantity,order_name,
        detail_number,width_mm,height_mm,source,match_status)
        VALUES(gen_random_uuid(),'${packetId}',1,11,1,'E2E-Тест 292',1,100,200,'svg','matched');
      INSERT INTO cnc_manual_svg_telegram_send_requests(request_id,packet_id,status,finished_at,sent_chat_id,sent_message_ids_json)
        VALUES('${requestId}','${packetId}','sent',now() - interval '10 minutes','${chat}','["101","102"]');
      INSERT INTO cnc_manual_svg_telegram_send_request_files(request_id,file_id,send_order)
        VALUES('${requestId}',gen_random_uuid(),1);
      INSERT INTO cnc_telegram_worker_session_leases(source_chat_id,lease_token,lease_generation,worker_instance_id,expires_at)
        VALUES('${chat}','${lease.leaseToken}',1,'${lease.workerInstanceId}',now() + interval '1 hour');
      INSERT INTO status_automation_rules(id,name,event_type,action_type,target_status_id,conditions_json,priority,
        is_enabled,version,action_config_json)
        VALUES(920292,'E2E-Тест распилено → упакован','mdf.board.completed','change_details_production_status',7,'{}',10,
        true,1,'{}');
      INSERT INTO app_settings(setting_key,value_json,is_active) VALUES
        ('status_automation.cnc_mark_cut_details','{"value": true}',true),
        ('cnc_chat_signals.apply_to_packet','{"value": true}',true),
        ('cnc_chat_signals.activated_at', jsonb_build_object('value', to_char((now() - interval '1 day') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')), true);`);
  });

  const claimAndReport = async (messages: Array<{ messageId: number; thumbsCount: number; reactedAt?: string | null }>) => {
    const claim = await repository.claim({ currentUser: worker, lease, requestId: 'E2E-claim' });
    expect(claim.claim).not.toBeNull();
    const ids = claim.claim!.messages.map((message) => message.messageId);
    const report = {
      claimId: claim.claim!.claimId, claimToken: claim.claim!.claimToken, observedAt: new Date().toISOString(),
      messages: ids.map((messageId) => {
        const entry = messages.find((message) => message.messageId === messageId);
        const thumbs = entry?.thumbsCount ?? 0;
        return { messageId, present: true, thumbsCount: thumbs, canSeeList: true, readError: null,
          authors: thumbs > 0 ? { state: 'complete' as const, reactors: [{ peerType: 'user' as const, peerId: '777',
            displayName: 'E2E-Тест цех', username: null, reactedAt: entry?.reactedAt ?? new Date().toISOString() }] } : null };
      }),
    };
    return { claim, report, result: await repository.report({ currentUser: worker, lease, requestId: 'E2E-report', report }) };
  };
  const packetSignal = async () => (await client.query(
    'SELECT packet_signal_id, apply_state, origin, freshness FROM cnc_chat_sawn_packet_signals ORDER BY packet_signal_id')).rows;
  const packet = async () => (await client.query(
    'SELECT completion_status, thumbs_up FROM cnc_telegram_packets WHERE packet_id=$1', [packetId])).rows[0];
  const detailStatuses = async () => (await client.query(
    'SELECT detail_id, production_status_id FROM order_details ORDER BY detail_id')).rows;
  const outbox = async () => (await client.query('SELECT event_type FROM outbox_events ORDER BY event_type')).rows
    .map((row) => row.event_type);

  it('legacy: a fresh 👍 on a file journals, emits the events and completes the packet with «Распилен» on its detail', async () => {
    const { result } = await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
    expect(result.openedSignalIds).toHaveLength(1);
    const [signal] = await packetSignal();
    expect(signal).toMatchObject({ apply_state: 'pending', origin: 'live', freshness: 'fresh' });
    const outcome = await repository.applySignal({ packetSignalId: Number(signal.packet_signal_id), mode: 'auto',
      actor: worker, requestId: 'E2E-apply', idempotencyKey: `cnc-chat-signal:${signal.packet_signal_id}` });
    expect(outcome.result).toBe('applied');
    expect(await packet()).toEqual({ completion_status: 'completed', thumbs_up: true });
    // Auto-cut sets «Распилен», then the enabled «МДФ-доска распилено» rule moves the packet's detail on.
    expect(await detailStatuses()).toEqual([{ detail_id: '11', production_status_id: 7 }, { detail_id: '12', production_status_id: 1 }]);
    expect(await outbox()).toEqual(expect.arrayContaining(['cnc.chat_signal.sawn_received', 'cnc.telegram_packet.completed',
      'order.cnc_sawn_signal_received']));
    const journal = (await client.query('SELECT message_role, reactor_peer_id, packet_signal_id FROM cnc_chat_sawn_signals')).rows;
    expect(journal).toEqual([{ message_role: 'file', reactor_peer_id: '777', packet_signal_id: signal.packet_signal_id }]);
    expect((await packetSignal())[0].apply_state).toBe('applied');
  });

  it('a later pending ingest revision keeps the signal completion until the packet is returned', async () => {
    await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
    const id = Number((await packetSignal())[0].packet_signal_id);
    await repository.applySignal({ packetSignalId: id, mode: 'auto', actor: worker, requestId: 'E2E-a',
      idempotencyKey: `cnc-chat-signal:${id}` });
    const ingestPending = () => client.query(`UPDATE cnc_telegram_packets SET ${ingestCompletionUpdateSql('$2', '$3', '$4')}
      WHERE packet_id=$1`, [packetId, 'pending', false, null]);
    await ingestPending();
    expect(await packet()).toEqual({ completion_status: 'completed', thumbs_up: true });
    await client.query(`INSERT INTO audit_log(event,entity_type,entity_id,request_id,source,created_at)
      VALUES('mdf_board.production_returned','mdf_board_card',$1,'E2E-return','E2E',now())`, [`packet:${packetId}`]);
    await ingestPending();
    expect(await packet()).toEqual({ completion_status: 'pending', thumbs_up: false });
  });

  it('a 👍 only on the «Задание №…» comment is journalled without a packet signal', async () => {
    const { result } = await claimAndReport([{ messageId: 102, thumbsCount: 1 }]);
    expect(result.openedSignalIds).toEqual([]);
    expect(await packetSignal()).toEqual([]);
    expect((await client.query('SELECT message_role FROM cnc_chat_sawn_signals')).rows).toEqual([{ message_role: 'comment' }]);
  });

  it('the journal, its number filter and «Применить накопленные» use the number from the chat, not the cutting number', async () => {
    await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
    const list = (query: Record<string, unknown>) => repository.list({ page: 1, pageSize: 50, ...query } as never);
    expect((await list({})).items.map((item) => item.cutJobDisplayNumber)).toEqual([null]);
    await client.query(`INSERT INTO cut_job(cut_job_id,name,source_display_number) VALUES(9292,'E2E-Тест',' В-312 ')`);
    await client.query('UPDATE cnc_telegram_packets SET svg_cut_job_id=9292 WHERE packet_id=$1', [packetId]);
    const found = await list({ cutJobDisplayNumber: 'В-312' });
    expect(found.total).toBe(1);
    expect(found.items.map((item) => item.cutJobDisplayNumber)).toEqual(['В-312']);
    const [sent] = (await client.query(`SELECT m.send_finished_at, p.program_name FROM cnc_chat_signal_messages m
      JOIN cnc_telegram_packets p ON p.packet_id=$1 WHERE m.message_id=101`, [packetId])).rows;
    expect(found.items[0]).toMatchObject({ programName: sent.program_name, sentAt: new Date(sent.send_finished_at).toISOString() });
    const byCuttingNo = await list({ cutJobDisplayNumber: '292' });
    expect([byCuttingNo.total, byCuttingNo.items]).toEqual([0, []]);
    const id = Number((await packetSignal())[0].packet_signal_id);
    expect(await repository.manualCandidates([id])).toMatchObject([{ packetSignalId: id, cutJobDisplayNumber: 'В-312' }]);
  });

  it('a replayed report is effect-free', async () => {
    const { report } = await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
    const again = await repository.report({ currentUser: worker, lease, requestId: 'E2E-report-2', report });
    expect(again.replay).toBe(true);
    expect(await packetSignal()).toHaveLength(1);
  });

  it('an active return barrier holds the signal and leaves the packet pending', async () => {
    await client.query('UPDATE cnc_telegram_packets SET mdf_completion_returned=true WHERE packet_id=$1', [packetId]);
    await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
    const [signal] = await packetSignal();
    const outcome = await repository.applySignal({ packetSignalId: Number(signal.packet_signal_id), mode: 'auto',
      actor: worker, requestId: 'E2E-apply', idempotencyKey: `cnc-chat-signal:${signal.packet_signal_id}` });
    expect(outcome).toMatchObject({ result: 'held', state: 'held_return_barrier' });
    expect(await packet()).toEqual({ completion_status: 'pending', thumbs_up: false });
  });

  it('active MDF engine: held_engine, no write to the packet', async () => {
    await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
    await client.query("UPDATE mdf_engine_state SET mode='active'");
    const [signal] = await packetSignal();
    const outcome = await repository.applySignal({ packetSignalId: Number(signal.packet_signal_id), mode: 'auto',
      actor: worker, requestId: 'E2E-apply', idempotencyKey: `cnc-chat-signal:${signal.packet_signal_id}` });
    expect(outcome).toMatchObject({ result: 'held', state: 'held_engine' });
    expect(await packet()).toEqual({ completion_status: 'pending', thumbs_up: false });
  });

  it('baseline: preview shows the effect and rolls back; confirm applies; a changed effect is a stale conflict', async () => {
    await client.query(`UPDATE app_settings SET value_json=jsonb_build_object('value', to_char(now() AT TIME ZONE 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) WHERE setting_key='cnc_chat_signals.activated_at'`);
    await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
    const [signal] = await packetSignal();
    expect(signal).toMatchObject({ apply_state: 'held_baseline', origin: 'baseline', freshness: 'late' });
    expect(await outbox()).not.toContain('order.cnc_sawn_signal_received');
    const id = Number(signal.packet_signal_id);
    const preview = await repository.applySignal({ packetSignalId: id, mode: 'preview', actor: worker, requestId: 'E2E-preview',
      idempotencyKey: `cnc-chat-signal:${id}` });
    expect(preview).toMatchObject({ result: 'preview', eligible: true });
    if (preview.result !== 'preview') throw new Error('preview expected');
    expect(preview.effect.details).toEqual([expect.objectContaining({ detailId: 11, statusBefore: 'Отрисован', statusAfter: 'Упакован' })]);
    expect(await packet()).toEqual({ completion_status: 'pending', thumbs_up: false });
    // Someone moves the detail between preview and confirm → the confirmed effect differs.
    await client.query('UPDATE order_details SET production_status_id=7 WHERE detail_id=11');
    const stale = await repository.applySignal({ packetSignalId: id, mode: 'manual', actor: worker, requestId: 'E2E-confirm',
      expectedDigest: preview.effectDigest, idempotencyKey: `cnc-chat-signal:${id}` });
    expect(stale).toEqual({ result: 'stale_conflict' });
    expect(await packet()).toEqual({ completion_status: 'pending', thumbs_up: false });
    await client.query('UPDATE order_details SET production_status_id=1 WHERE detail_id=11');
    const fresh = await repository.applySignal({ packetSignalId: id, mode: 'preview', actor: worker, requestId: 'E2E-preview-2',
      idempotencyKey: `cnc-chat-signal:${id}` });
    if (fresh.result !== 'preview') throw new Error('preview expected');
    const applied = await repository.applySignal({ packetSignalId: id, mode: 'manual', actor: worker, requestId: 'E2E-confirm-2',
      expectedDigest: fresh.effectDigest, idempotencyKey: `cnc-chat-signal:${id}` });
    expect(applied.result).toBe('applied');
    expect(await packet()).toEqual({ completion_status: 'completed', thumbs_up: true });
  });

  it('removal of 👍 closes the signal without touching the packet', async () => {
    await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
    await client.query('UPDATE cnc_chat_signal_messages SET next_poll_at=now()');
    await claimAndReport([]);
    const [signal] = await packetSignal();
    expect(signal.apply_state).toBe('closed');
    expect((await client.query('SELECT count(*)::int AS open FROM cnc_chat_sawn_signals WHERE cleared_observed_at IS NULL'))
      .rows[0].open).toBe(0);
    expect(await packet()).toEqual({ completion_status: 'pending', thumbs_up: false });
  });

  const recordReturn = async (minutesAgo: number) => {
    await client.query(`UPDATE cnc_telegram_packets SET mdf_completion_returned=true, completion_status='pending',
      thumbs_up=false WHERE packet_id=$1`, [packetId]);
    const row = await client.query(`INSERT INTO audit_log(event,entity_type,entity_id,request_id,source,created_at)
      VALUES('mdf_board.production_returned','mdf_board_card',$1,'E2E-return','E2E',now() - make_interval(mins => $2))
      RETURNING audit_id::text`, [`packet:${packetId}`, minutesAgo]);
    return row.rows[0].audit_id as string;
  };
  const barrier = async () => (await client.query(
    'SELECT mdf_completion_returned AS returned FROM cnc_telegram_packets WHERE packet_id=$1', [packetId])).rows[0].returned;

  it('F16: «0 👍» after a return creates a reset bound to that return, and the reset clears the barrier', async () => {
    const ref = await recordReturn(30);
    await claimAndReport([]);
    const resets = (await client.query('SELECT reset_id, return_ref, state FROM cnc_chat_signal_return_resets')).rows;
    expect(resets).toEqual([{ reset_id: expect.anything(), return_ref: ref, state: 'pending' }]);
    expect(await repository.runReturnReset({ resetId: Number(resets[0].reset_id), actor: worker, requestId: 'E2E-reset' }))
      .toBe('done');
    expect(await barrier()).toBe(false);
  });

  it('F18: a return between claim issue and the report does not create a reset; a fresh poll asks again', async () => {
    await recordReturn(30);
    const claim = await repository.claim({ currentUser: worker, lease, requestId: 'E2E-claim' });
    await recordReturn(0); // newer return generation after the claim was issued
    const report = {
      claimId: claim.claim!.claimId, claimToken: claim.claim!.claimToken, observedAt: new Date().toISOString(),
      messages: claim.claim!.messages.map((message) => ({ messageId: message.messageId, present: true, thumbsCount: 0,
        canSeeList: true, readError: null, authors: null })),
    };
    await repository.report({ currentUser: worker, lease, requestId: 'E2E-report', report });
    expect((await client.query('SELECT count(*)::int AS n FROM cnc_chat_signal_return_resets')).rows[0].n).toBe(0);
    expect((await client.query('SELECT bool_and(next_poll_at <= now()) AS due FROM cnc_chat_signal_messages')).rows[0].due)
      .toBe(true);
    expect(await barrier()).toBe(true);
  });

  it('two concurrent runners of one reset: one clears the barrier, the other finds nothing to do', async () => {
    await recordReturn(30);
    await claimAndReport([]);
    const [reset] = (await client.query('SELECT reset_id FROM cnc_chat_signal_return_resets')).rows;
    const results = await Promise.all([
      repository.runReturnReset({ resetId: Number(reset.reset_id), actor: worker, requestId: 'E2E-ra' }),
      otherRepository.runReturnReset({ resetId: Number(reset.reset_id), actor: worker, requestId: 'E2E-rb' }),
    ]);
    expect(results.sort()).toEqual(['done', 'noop']);
    expect((await client.query('SELECT state FROM cnc_chat_signal_return_resets')).rows).toEqual([{ state: 'done' }]);
    expect(await barrier()).toBe(false);
  });

  it('F16: a delayed reset is cancelled when the packet was returned again', async () => {
    await recordReturn(30);
    await claimAndReport([]);
    const [reset] = (await client.query('SELECT reset_id FROM cnc_chat_signal_return_resets')).rows;
    await recordReturn(0);
    expect(await repository.runReturnReset({ resetId: Number(reset.reset_id), actor: worker, requestId: 'E2E-reset' }))
      .toBe('cancelled_stale');
    expect(await barrier()).toBe(true);
  });

  it('a claim of a previous session generation is refused after the same instance re-acquires the session', async () => {
    const claim = await repository.claim({ currentUser: worker, lease, requestId: 'E2E-claim' });
    await client.query('UPDATE cnc_telegram_worker_session_leases SET lease_generation=2');
    const report = { claimId: claim.claim!.claimId, claimToken: claim.claim!.claimToken, observedAt: new Date().toISOString(),
      messages: claim.claim!.messages.map((message) => ({ messageId: message.messageId, present: true, thumbsCount: 1,
        canSeeList: null, readError: null, authors: null })) };
    await expect(repository.report({ currentUser: worker, lease: { ...lease, leaseGeneration: 2 }, requestId: 'E2E-r',
      report })).rejects.toMatchObject({ code: 'CNC_SAWN_SIGNAL_CLAIM_STALE' });
    expect(await packetSignal()).toEqual([]);
  });

  it('automatic selection skips stale signals so a fresh one is not starved', async () => {
    await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
    await client.query("UPDATE cnc_chat_sawn_packet_signals SET last_positive_observed_at=now() - interval '1 hour'");
    expect(await repository.dueAutoApplies(20)).toEqual([]);
    await client.query('UPDATE cnc_chat_sawn_packet_signals SET last_positive_observed_at=now()');
    expect(await repository.dueAutoApplies(20)).toHaveLength(1);
  });

  it('F10: a rule changed between preview and confirm is a stale conflict', async () => {
    await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
    const [signal] = await packetSignal();
    const id = Number(signal.packet_signal_id);
    const preview = await repository.applySignal({ packetSignalId: id, mode: 'preview', actor: worker, requestId: 'E2E-p',
      idempotencyKey: `cnc-chat-signal:${id}` });
    if (preview.result !== 'preview') throw new Error('preview expected');
    await client.query('UPDATE status_automation_rules SET version=version+1 WHERE id=920292');
    expect(await repository.applySignal({ packetSignalId: id, mode: 'manual', actor: worker, requestId: 'E2E-c',
      expectedDigest: preview.effectDigest, idempotencyKey: `cnc-chat-signal:${id}` })).toEqual({ result: 'stale_conflict' });
    expect(await packet()).toEqual({ completion_status: 'pending', thumbs_up: false });
  });

  it('F13: a reset hitting read_only waits and completes after the return to legacy', async () => {
    await recordReturn(30);
    await claimAndReport([]);
    const [reset] = (await client.query('SELECT reset_id FROM cnc_chat_signal_return_resets')).rows;
    await client.query("UPDATE mdf_engine_state SET mode='read_only'");
    expect(await repository.runReturnReset({ resetId: Number(reset.reset_id), actor: worker, requestId: 'E2E-r1' }))
      .toBe('retry_wait');
    expect(await barrier()).toBe(true);
    await client.query("UPDATE mdf_engine_state SET mode='legacy'");
    expect(await repository.runReturnReset({ resetId: Number(reset.reset_id), actor: worker, requestId: 'E2E-r2' }))
      .toBe('done');
    expect(await barrier()).toBe(false);
  });

  it('a taken-over confirmation owner cannot commit an effect', async () => {
    await client.query(`UPDATE app_settings SET value_json=jsonb_build_object('value', to_char(now() AT TIME ZONE 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) WHERE setting_key='cnc_chat_signals.activated_at'`);
    await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
    const id = Number((await packetSignal())[0].packet_signal_id);
    await client.query(`INSERT INTO cnc_chat_signal_commands(idempotency_key,command,actor_user_id,request_hash,response)
      VALUES('E2E-confirm-key','apply_pending_confirm',1,'h','{"state":"in_progress","owner":"new-owner","results":{}}')`);
    await expect(repository.applySignal({ packetSignalId: id, mode: 'manual', actor: worker, requestId: 'E2E-old',
      idempotencyKey: `cnc-chat-signal:${id}`, commandItem: { key: 'E2E-confirm-key', owner: 'old-owner' } }))
      .rejects.toMatchObject({ code: 'CNC_SAWN_SIGNAL_CONFIRM_TAKEN_OVER' });
    expect(await packet()).toEqual({ completion_status: 'pending', thumbs_up: false });
  });

  it('confirm: a concurrent same-key request is refused; an expired lease is taken over keeping stored results', async () => {
    await client.query(`UPDATE app_settings SET value_json=jsonb_build_object('value', to_char(now() AT TIME ZONE 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) WHERE setting_key='cnc_chat_signals.activated_at'`);
    await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
    const id = Number((await packetSignal())[0].packet_signal_id);
    const preview = await repository.applySignal({ packetSignalId: id, mode: 'preview', actor: worker, requestId: 'E2E-p',
      idempotencyKey: `cnc-chat-signal:${id}` });
    if (preview.result !== 'preview') throw new Error('preview expected');
    const dto = { items: [{ packetSignalId: id, effectDigest: preview.effectDigest }], idempotencyKey: 'E2E-confirm-0001' };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const first = repository.confirmCommand({ actor: worker, dto, requestId: 'E2E-c1', applyItem: async (item, commandItem) => {
      await gate;
      return confirmResultOf(item.packetSignalId, await repository.applySignal({ packetSignalId: item.packetSignalId,
        mode: 'manual', actor: worker, requestId: 'E2E-c1', expectedDigest: item.effectDigest,
        idempotencyKey: `cnc-chat-signal:${item.packetSignalId}`, commandItem }));
    } });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await expect(otherRepository.confirmCommand({ actor: worker, dto, requestId: 'E2E-c2',
      applyItem: async () => { throw new Error('must not run'); } }))
      .rejects.toMatchObject({ code: 'CNC_SAWN_SIGNAL_CONFIRM_IN_PROGRESS' });
    release();
    expect(await first).toEqual({ results: [{ packetSignalId: id, result: 'applied' }] });
    // A replay of the finished command returns the stored receipt without running anything.
    expect(await repository.confirmCommand({ actor: worker, dto, requestId: 'E2E-c3',
      applyItem: async () => { throw new Error('must not run'); } })).toEqual({ results: [{ packetSignalId: id, result: 'applied' }] });
  });

  describe('F15: lock order is compatible with ingest and the auto-cut configuration (independent connections)', () => {

    const pendingSignal = async () => {
      await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
      return Number((await packetSignal())[0].packet_signal_id);
    };

    it('ingest holding the packet then the auto-cut lock: apply waits and completes, no deadlock', async () => {
      const id = await pendingSignal();
      await other.query('BEGIN');
      await other.query('SELECT 1 FROM cnc_telegram_packets WHERE packet_id=$1 FOR UPDATE', [packetId]);
      await other.query("SELECT pg_advisory_xact_lock(hashtext('status_automation.cnc_mark_cut_details'))");
      const applying = repository.applySignal({ packetSignalId: id, mode: 'auto', actor: worker, requestId: 'E2E-cc1',
        idempotencyKey: `cnc-chat-signal:${id}` });
      await wait(300);
      await other.query('UPDATE order_details SET version=version WHERE detail_id=11');
      await other.query('COMMIT');
      expect((await applying).result).toBe('applied');
    });

    it('the real configureAutoCutStatus on another connection runs concurrently with apply without deadlock', async () => {
      const id = await pendingSignal();
      const otherDatabase = {
        query: (text: string, params?: unknown[]) => other.query(text, params ?? []),
        transaction: async <T>(handler: (tx: TransactionClient) => Promise<T>) => {
          const scoped: TransactionClient = { query: (text, params) => other.query(text, params ? [...params] : []),
            raw: other as unknown as PoolClient };
          await other.query('BEGIN');
          beginTransactionHooks(scoped);
          try {
            const result = await handler(scoped);
            await flushTransactionHooks(scoped);
            await other.query('COMMIT');
            return result;
          } catch (error) {
            await other.query('ROLLBACK');
            throw error;
          } finally {
            discardTransactionHooks(scoped);
          }
        },
      };
      const cnc = new PgCncTelegramRepository(otherDatabase as never);
      const [configured, applied] = await Promise.all([
        cnc.configureAutoCutStatus({ currentUser: worker, enabled: true, idempotencyKey: `E2E-configure-${randomUUID()}` }),
        repository.applySignal({ packetSignalId: id, mode: 'auto', actor: worker, requestId: 'E2E-cc3',
          idempotencyKey: `cnc-chat-signal:${id}` }),
      ]);
      expect(configured).toBeTruthy();
      expect(applied.result).toBe('applied');
      expect(await detailStatuses()).toEqual([{ detail_id: '11', production_status_id: 7 }, { detail_id: '12', production_status_id: 1 }]);
    });

    it('report closing a returned packet vs preview: the report waits on the packet before its signal (no cycle)', async () => {
      const id = await pendingSignal();
      await recordReturn(30);
      await client.query('UPDATE cnc_chat_signal_messages SET next_poll_at=now()');
      const claim = await repository.claim({ currentUser: worker, lease, requestId: 'E2E-claim' });
      const report = { claimId: claim.claim!.claimId, claimToken: claim.claim!.claimToken, observedAt: new Date().toISOString(),
        messages: claim.claim!.messages.map(({ messageId }) => ({ messageId, present: true, thumbsCount: 0, canSeeList: true,
          readError: null, authors: null })) };
      await other.query('BEGIN');
      await other.query('SELECT 1 FROM cnc_telegram_packets WHERE packet_id=$1 FOR UPDATE', [packetId]); // apply's 1st lock
      const reporting = repository.report({ currentUser: worker, lease, requestId: 'E2E-report-cc', report });
      await wait(300);
      // apply's 2nd lock: the report must not hold the signal yet.
      await other.query('SELECT 1 FROM cnc_chat_sawn_packet_signals WHERE packet_signal_id=$1 FOR UPDATE NOWAIT', [id]);
      await other.query('COMMIT');
      expect((await reporting).accepted).toBe(true);
      expect((await packetSignal())[0].apply_state).toBe('closed');
    });

    it('two packets sharing an order are applied concurrently on two connections without deadlock', async () => {
      const second = '00000000-0000-0000-0000-000000000296';
      await client.query(`INSERT INTO cnc_telegram_packets(packet_id,external_packet_key,source_chat_id,source_message_id,
          source_version,payload_hash,workday,completion_status,thumbs_up,material_name,program_name,mdf_board_card_kind,
          created_at,updated_at,parse_status,rework,mdf_completion_returned,cutting_sequence_no)
        VALUES($1,'E2E-Тест-296',$2,'2',1,'E2E-hash',CURRENT_DATE,'pending',false,'МДФ 10мм','E2E-296','machine_file',now(),now(),
          'parsed',false,false,296);
        INSERT INTO cnc_telegram_packet_items(packet_item_id,packet_id,match_order_id,match_detail_id,quantity,order_name,
          detail_number,width_mm,height_mm,source,match_status)
        VALUES(gen_random_uuid(),$1,1,12,1,'E2E-Тест 292',2,100,200,'svg','matched');
        INSERT INTO cnc_manual_svg_telegram_send_requests(request_id,packet_id,status,finished_at,sent_chat_id,sent_message_ids_json)
        VALUES('00000000-0000-0000-0000-000000000297',$1,'sent',now() - interval '10 minutes',$2,'["201","202"]');
        INSERT INTO cnc_manual_svg_telegram_send_request_files(request_id,file_id,send_order)
        VALUES('00000000-0000-0000-0000-000000000297',gen_random_uuid(),1);`.replaceAll('$1', `'${second}'`).replaceAll('$2', `'${chat}'`));
      await claimAndReport([{ messageId: 101, thumbsCount: 1 }, { messageId: 201, thumbsCount: 1 }]);
      const ids = (await packetSignal()).map((row) => Number(row.packet_signal_id));
      expect(ids).toHaveLength(2);
      const results = await Promise.all([
        repository.applySignal({ packetSignalId: ids[0]!, mode: 'auto', actor: worker, requestId: 'E2E-s1',
          idempotencyKey: `cnc-chat-signal:${ids[0]}` }),
        otherRepository.applySignal({ packetSignalId: ids[1]!, mode: 'auto', actor: worker, requestId: 'E2E-s2',
          idempotencyKey: `cnc-chat-signal:${ids[1]}` }),
      ]);
      expect(results.map((result) => result.result)).toEqual(['applied', 'applied']);
    });

    it('the real ingest of a pending revision of the same packet runs concurrently with apply; completion survives', async () => {
      const id = await pendingSignal();
      const cnc = new PgCncTelegramRepository(otherDb as never);
      const ingest = cnc.ingest({ currentUser: worker, requestId: 'E2E-ingest', dto: {
        idempotencyKey: `E2E-ingest-${randomUUID()}`, externalPacketKey: 'E2E-Тест-292',
        source: { chatId: chat, messageId: 1, version: 2, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
        completionStatus: 'pending', thumbsUp: false, materialName: 'МДФ 10мм', programName: 'E2E-292',
        items: [{ sourceItemKey: 'E2E-1', orderName: 'E2E-Тест 292', detailNumber: 1, widthMm: 100, heightMm: 200, quantity: 1 }],
      } as never });
      const [ingested, applied] = await Promise.allSettled([ingest, repository.applySignal({ packetSignalId: id, mode: 'auto',
        actor: worker, requestId: 'E2E-cc4', idempotencyKey: `cnc-chat-signal:${id}` })]);
      expect(applied.status === 'fulfilled' ? applied.value.result : applied.reason).toBe('applied');
      expect(ingested.status === 'fulfilled' ? 'ok' : String((ingested as PromiseRejectedResult).reason)).toBe('ok');
      expect(await packet()).toEqual({ completion_status: 'completed', thumbs_up: true });
    });

    it('configuration holding the auto-cut lock and an order: apply waits and completes, no deadlock', async () => {
      const id = await pendingSignal();
      await other.query('BEGIN');
      await other.query("SELECT pg_advisory_xact_lock(hashtext('status_automation.cnc_mark_cut_details'))");
      await other.query('SELECT 1 FROM orders WHERE order_id=1 FOR UPDATE');
      const applying = repository.applySignal({ packetSignalId: id, mode: 'auto', actor: worker, requestId: 'E2E-cc2',
        idempotencyKey: `cnc-chat-signal:${id}` });
      await wait(300);
      await other.query('COMMIT');
      expect((await applying).result).toBe('applied');
    });
  });

  describe('configurable «Распилено» reactions (plan 2026-12-16 v3.1)', () => {
    const FIRE = '🔥';
    const setReactions = (reactions: string[], expected: number, key = `E2E-react-${randomUUID()}`) =>
      repository.updateSettings({ actor: worker, reactions, expectedReactionsRevision: expected, idempotencyKey: key,
        requestId: 'E2E-settings' });
    const awareReport = async (messages: Array<{ messageId: number; thumbsCount: number }>) => {
      const claim = await repository.claim({ currentUser: worker, lease, requestId: 'E2E-claim', reactionSetAware: true });
      expect(claim.claim).not.toBeNull();
      const report = {
        claimId: claim.claim!.claimId, claimToken: claim.claim!.claimToken, observedAt: new Date().toISOString(),
        messages: claim.claim!.messages.map(({ messageId }) => {
          const thumbs = messages.find((message) => message.messageId === messageId)?.thumbsCount ?? 0;
          return { messageId, present: true, thumbsCount: thumbs, canSeeList: true, readError: null,
            authors: thumbs > 0 ? { state: 'complete' as const, reactors: [{ peerType: 'user' as const, peerId: '888',
              displayName: 'E2E-Тест цех 2', username: null, reactedAt: null }] } : null };
        }),
      };
      return { claim, report, result: await repository.report({ currentUser: worker, lease, requestId: 'E2E-report', report }) };
    };
    const repollNow = () => client.query('UPDATE cnc_chat_signal_messages SET next_poll_at=now() - interval \'1 second\'');

    it('settings: a change raises the revision with audit; reorder is a no-op; a stale revision is 409; a retry replays', async () => {
      const key = `E2E-react-${randomUUID()}`;
      const changed = await setReactions([FIRE, '👍'], 0, key);
      expect(changed).toMatchObject({ reactions: [FIRE, '👍'], reactionsRevision: 1 });
      expect(await setReactions([FIRE, '👍'], 0, key)).toEqual(changed);
      expect((await setReactions(['👍', '🔥️'], 1)).reactionsRevision).toBe(1);
      await expect(setReactions(['👍'], 0)).rejects.toMatchObject({ code: 'CNC_SAWN_REACTIONS_CHANGED' });
      const audit = (await client.query(`SELECT before_json, after_json FROM audit_log
        WHERE event='cnc.chat_signal.setting_changed' AND entity_id='cnc_chat_signals.sawn_reactions'`)).rows;
      expect(audit).toHaveLength(1);
      expect(await repository.settings()).toMatchObject({ reactions: [FIRE, '👍'], reactionsRevision: 1 });
    });

    it('an older worker gets no claim once the set is not {👍}; an aware one gets the set and its revision', async () => {
      await setReactions([FIRE], 0);
      expect((await repository.claim({ currentUser: worker, lease, requestId: 'E2E-old' })).claim).toBeNull();
      expect((await client.query("SELECT count(*)::int AS n FROM audit_log WHERE event='cnc.chat_signal.worker_outdated'"))
        .rows[0].n).toBe(1);
      const claim = await repository.claim({ currentUser: worker, lease, requestId: 'E2E-new', reactionSetAware: true });
      expect(claim.claim).toMatchObject({ reactions: [FIRE], reactionsRevision: 1 });
      expect((await client.query('SELECT reactions_revision FROM cnc_chat_signal_claims')).rows)
        .toEqual([{ reactions_revision: 1 }]);
    });

    it('a report of a claim issued under the previous set is stale (A→B→A included)', async () => {
      const claim = await repository.claim({ currentUser: worker, lease, requestId: 'E2E-claim', reactionSetAware: true });
      await setReactions([FIRE], 0);
      await setReactions(['👍'], 1);
      const report = { claimId: claim.claim!.claimId, claimToken: claim.claim!.claimToken, observedAt: new Date().toISOString(),
        messages: claim.claim!.messages.map(({ messageId }) => ({ messageId, present: true, thumbsCount: 1, canSeeList: true,
          readError: null, authors: null })) };
      await expect(repository.report({ currentUser: worker, lease, requestId: 'E2E-report', report }))
        .rejects.toMatchObject({ code: 'CNC_SAWN_SIGNAL_CLAIM_STALE' });
      expect(await packetSignal()).toEqual([]);
    });

    it('a reaction that became visible because it was added to the set is baseline: held, not applied, no order event', async () => {
      await awareReport([]);                                   // observed with 0 👍 under the default set
      await setReactions(['👍', FIRE], 0);
      await repollNow();
      const { claim } = await awareReport([{ messageId: 101, thumbsCount: 1 }]);
      expect(claim.claim!.messages.find((message) => message.messageId === 101)?.authorsDue).toBe(false);
      const [signal] = await packetSignal();
      expect(signal).toMatchObject({ apply_state: 'held_baseline', origin: 'baseline', freshness: 'late' });
      expect(await repository.dueAutoApplies(20)).toEqual([]);
      expect(await outbox()).not.toContain('order.cnc_sawn_signal_received');
      expect(await packet()).toEqual({ completion_status: 'pending', thumbs_up: false });
    });

    it('authors are re-read on the first poll under a new set even when the count did not change', async () => {
      await awareReport([{ messageId: 101, thumbsCount: 1 }]);
      await setReactions([FIRE], 0);
      await repollNow();
      const claim = await repository.claim({ currentUser: worker, lease, requestId: 'E2E-claim', reactionSetAware: true });
      expect(claim.claim!.messages.find((message) => message.messageId === 101)).toMatchObject({ lastThumbsCount: 1,
        authorsDue: true });
    });

    it('an automatic signal kept alive only by a reaction first seen under a new set is held, also on later polls', async () => {
      await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
      await client.query(`UPDATE cnc_chat_sawn_packet_signals SET apply_state='retry_wait',
        last_positive_observed_at=now() - interval '1 hour', next_apply_at=now() - interval '1 minute'`);
      await setReactions([FIRE], 0);
      for (let poll = 0; poll < 2; poll += 1) {
        await repollNow();
        await awareReport([{ messageId: 101, thumbsCount: 1 }]);
        expect((await packetSignal()).map((row) => row.apply_state)).toEqual(['held_baseline']);
        expect(await repository.dueAutoApplies(20)).toEqual([]);
      }
      expect((await client.query("SELECT count(*)::int AS n FROM audit_log WHERE event='cnc.chat_signal.held_by_reaction_change'"))
        .rows[0].n).toBe(1);
      expect(await packet()).toEqual({ completion_status: 'pending', thumbs_up: false });
    });

    it('a message sent before the change but registered after it is baseline on its first poll', async () => {
      await setReactions(['👍', FIRE], 0);                    // no claim yet: 101/102 are registered by the next claim
      await awareReport([{ messageId: 101, thumbsCount: 1 }]);
      expect((await packetSignal())[0]).toMatchObject({ apply_state: 'held_baseline', origin: 'baseline', freshness: 'late' });
      expect(await outbox()).not.toContain('order.cnc_sawn_signal_received');
    });

    it('positive → set change → missing → present with zero keeps the return barrier', async () => {
      await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
      await client.query('UPDATE cnc_telegram_packets SET mdf_completion_returned=true WHERE packet_id=$1', [packetId]);
      await client.query(`INSERT INTO audit_log(event,entity_type,entity_id,request_id,source,created_at)
        VALUES('mdf_board.production_returned','mdf_board_card',$1,'E2E-return','E2E',now())`, [`packet:${packetId}`]);
      await setReactions([FIRE], 0);
      await repollNow();
      const claim = await repository.claim({ currentUser: worker, lease, requestId: 'E2E-claim', reactionSetAware: true });
      await repository.report({ currentUser: worker, lease, requestId: 'E2E-report', report: {
        claimId: claim.claim!.claimId, claimToken: claim.claim!.claimToken, observedAt: new Date().toISOString(),
        messages: claim.claim!.messages.map(({ messageId }) => ({ messageId, present: messageId !== 101, thumbsCount: 0,
          canSeeList: true, readError: null, authors: null })) } });
      await repollNow();
      await awareReport([]);
      expect((await client.query('SELECT count(*)::int AS n FROM cnc_chat_signal_return_resets')).rows[0].n).toBe(0);
    });

    it('removing the only reaction from the set closes the signal but never resets a return barrier, also on later polls', async () => {
      await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
      await client.query('UPDATE cnc_telegram_packets SET mdf_completion_returned=true WHERE packet_id=$1', [packetId]);
      await client.query(`INSERT INTO audit_log(event,entity_type,entity_id,request_id,source,created_at)
        VALUES('mdf_board.production_returned','mdf_board_card',$1,'E2E-return','E2E',now())`, [`packet:${packetId}`]);
      await setReactions([FIRE], 0);
      for (let poll = 0; poll < 2; poll += 1) {
        await repollNow();
        await awareReport([]);
      }
      expect((await packetSignal()).map((row) => row.apply_state)).toEqual(['closed']);
      expect((await client.query('SELECT count(*)::int AS n FROM cnc_chat_signal_return_resets')).rows[0].n).toBe(0);
      expect((await client.query('SELECT return_reset_suppressed FROM cnc_chat_signal_messages WHERE message_id=101'))
        .rows[0].return_reset_suppressed).toBe(true);
      // A real reaction under the current set lifts the suppression; its later removal resets as before.
      await repollNow();
      await awareReport([{ messageId: 101, thumbsCount: 1 }]);
      expect((await client.query('SELECT return_reset_suppressed FROM cnc_chat_signal_messages WHERE message_id=101'))
        .rows[0].return_reset_suppressed).toBe(false);
      await repollNow();
      await awareReport([]);
      expect((await client.query('SELECT count(*)::int AS n FROM cnc_chat_signal_return_resets')).rows[0].n).toBe(1);
    });

    it('a send still running when the set changed is baseline even though it finished after the change', async () => {
      await client.query(`UPDATE cnc_manual_svg_telegram_send_requests SET claimed_at=now() - interval '1 minute',
        finished_at=now() + interval '1 second'`);
      await setReactions(['👍', FIRE], 0);
      await client.query("UPDATE cnc_manual_svg_telegram_send_requests SET finished_at=now()");
      await awareReport([{ messageId: 101, thumbsCount: 1 }]);
      expect((await packetSignal())[0]).toMatchObject({ apply_state: 'held_baseline', origin: 'baseline' });
    });

    it('a message missing on its first poll under a new set keeps its baseline when it comes back with the reaction', async () => {
      await awareReport([]);
      await setReactions(['👍', FIRE], 0);
      await repollNow();
      const claim = await repository.claim({ currentUser: worker, lease, requestId: 'E2E-claim', reactionSetAware: true });
      await repository.report({ currentUser: worker, lease, requestId: 'E2E-report', report: {
        claimId: claim.claim!.claimId, claimToken: claim.claim!.claimToken, observedAt: new Date().toISOString(),
        messages: claim.claim!.messages.map(({ messageId }) => ({ messageId, present: messageId !== 101, thumbsCount: 0,
          canSeeList: true, readError: null, authors: null })) } });
      await repollNow();
      await awareReport([{ messageId: 101, thumbsCount: 1 }]);
      expect((await packetSignal())[0]).toMatchObject({ apply_state: 'held_baseline', origin: 'baseline' });
      expect(await outbox()).not.toContain('order.cnc_sawn_signal_received');
    });

    it('a still-fresh automatic retry is not applied before its file is read under the new set', async () => {
      await client.query("UPDATE app_settings SET value_json='{\"value\": false}' WHERE setting_key='cnc_chat_signals.apply_to_packet'");
      await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
      await client.query("UPDATE cnc_chat_sawn_packet_signals SET apply_state='retry_wait', next_apply_at=now() - interval '1 second'");
      await setReactions([FIRE], 0);
      expect(await repository.dueAutoApplies(20)).toEqual([]);
      const id = Number((await packetSignal())[0].packet_signal_id);
      const outcome = await repository.applySignal({ packetSignalId: id, mode: 'auto', actor: worker, requestId: 'E2E-auto',
        idempotencyKey: `cnc-chat-signal:${id}` });
      expect(outcome).toEqual({ result: 'blocked', reason: 'stale_observation' });
      expect(await packet()).toEqual({ completion_status: 'pending', thumbs_up: false });
    });

    it('the settings audit keeps the actor, the request and the real before/after of both fields', async () => {
      await client.query("UPDATE app_settings SET value_json='{\"value\": false}' WHERE setting_key='cnc_chat_signals.apply_to_packet'");
      await repository.updateSettings({ actor: worker, applyToPacket: true, reactions: ['👍', FIRE],
        expectedReactionsRevision: 0, idempotencyKey: `E2E-both-${randomUUID()}`, requestId: 'E2E-settings-both' });
      const rows = (await client.query(`SELECT entity_id, user_id::text AS actor_user_id, request_id, before_json, after_json, diff_json
        FROM audit_log WHERE event='cnc.chat_signal.setting_changed' ORDER BY entity_id`)).rows;
      expect(rows).toEqual([
        expect.objectContaining({ entity_id: 'cnc_chat_signals.apply_to_packet', actor_user_id: '1',
          request_id: 'E2E-settings-both', before_json: { applyToPacket: false }, after_json: { applyToPacket: true } }),
        expect.objectContaining({ entity_id: 'cnc_chat_signals.sawn_reactions', actor_user_id: '1',
          request_id: 'E2E-settings-both', before_json: { reactions: ['👍'], reactionsRevision: 0 },
          diff_json: { added: [FIRE], removed: [] } }),
      ]);
    });

    it('a baseline reaction stays baseline when its message goes missing and comes back unchanged', async () => {
      await awareReport([]);
      await setReactions(['👍', FIRE], 0);
      await repollNow();
      await awareReport([{ messageId: 101, thumbsCount: 1 }]);
      expect((await packetSignal()).map((row) => row.apply_state)).toEqual(['held_baseline']);
      await repollNow();
      const claim = await repository.claim({ currentUser: worker, lease, requestId: 'E2E-claim', reactionSetAware: true });
      await repository.report({ currentUser: worker, lease, requestId: 'E2E-report', report: {
        claimId: claim.claim!.claimId, claimToken: claim.claim!.claimToken, observedAt: new Date().toISOString(),
        messages: claim.claim!.messages.map(({ messageId }) => ({ messageId, present: messageId !== 101, thumbsCount: 0,
          canSeeList: true, readError: null, authors: null })) } });
      await repollNow();
      await awareReport([{ messageId: 101, thumbsCount: 1 }]);
      const states = (await packetSignal()).map((row) => row.apply_state);
      expect(states[states.length - 1]).toBe('held_baseline');
      expect(await repository.dueAutoApplies(20)).toEqual([]);
      expect(await packet()).toEqual({ completion_status: 'pending', thumbs_up: false });
    });

    it('missing under the old set, then the set changes and the message is back with zero: the barrier stays', async () => {
      await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
      await client.query('UPDATE cnc_telegram_packets SET mdf_completion_returned=true WHERE packet_id=$1', [packetId]);
      await client.query(`INSERT INTO audit_log(event,entity_type,entity_id,request_id,source,created_at)
        VALUES('mdf_board.production_returned','mdf_board_card',$1,'E2E-return','E2E',now())`, [`packet:${packetId}`]);
      await repollNow();
      const claim = await repository.claim({ currentUser: worker, lease, requestId: 'E2E-claim', reactionSetAware: true });
      await repository.report({ currentUser: worker, lease, requestId: 'E2E-report', report: {
        claimId: claim.claim!.claimId, claimToken: claim.claim!.claimToken, observedAt: new Date().toISOString(),
        messages: claim.claim!.messages.map(({ messageId }) => ({ messageId, present: messageId !== 101, thumbsCount: 0,
          canSeeList: true, readError: null, authors: null })) } });
      await setReactions([FIRE], 0);
      for (let poll = 0; poll < 2; poll += 1) {
        await repollNow();
        await awareReport([]);
      }
      expect((await client.query('SELECT count(*)::int AS n FROM cnc_chat_signal_return_resets')).rows[0].n).toBe(0);
    });

    it('preview and manual confirmation wait until the file is read under the new set', async () => {
      await client.query("UPDATE app_settings SET value_json='{\"value\": false}' WHERE setting_key='cnc_chat_signals.apply_to_packet'");
      await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
      const id = Number((await packetSignal())[0].packet_signal_id);
      await setReactions([FIRE], 0);
      const preview = await repository.applySignal({ packetSignalId: id, mode: 'preview', actor: worker,
        requestId: 'E2E-preview', idempotencyKey: `cnc-chat-signal:${id}` });
      expect(preview).toMatchObject({ result: 'preview', eligible: false, reason: 'stale_observation' });
      const manual = await repository.applySignal({ packetSignalId: id, mode: 'manual', actor: worker,
        requestId: 'E2E-manual', idempotencyKey: `cnc-chat-signal:${id}`, expectedDigest: '0'.repeat(64) });
      expect(manual).toEqual({ result: 'blocked', reason: 'stale_observation' });
    });

    it('an old reaction on a second file of the packet never renews an automatic signal (two files)', async () => {
      await client.query(`UPDATE cnc_manual_svg_telegram_send_requests SET sent_message_ids_json='["101","103","102"]'`);
      await client.query(`INSERT INTO cnc_manual_svg_telegram_send_request_files(request_id,file_id,send_order)
        VALUES($1,gen_random_uuid(),2)`, [requestId]);
      await awareReport([]);                                            // 101, 103 files; 102 comment — all 0
      await setReactions(['👍', FIRE], 0);
      await repollNow();
      await awareReport([{ messageId: 103, thumbsCount: 1 }]);          // 103: old 🔥 → baseline
      await repollNow();
      await awareReport([{ messageId: 101, thumbsCount: 1 }, { messageId: 103, thumbsCount: 1 }]);  // 101: live
      await client.query(`UPDATE cnc_chat_sawn_packet_signals SET apply_state='retry_wait', next_apply_at=now() - interval '1 second'`);
      await repollNow();
      await awareReport([{ messageId: 103, thumbsCount: 1 }]);          // live 101 gone, only the old 🔥 remains
      expect((await packetSignal()).map((row) => row.apply_state)).toEqual(['held_baseline']);
      expect(await repository.dueAutoApplies(20)).toEqual([]);
      expect(await packet()).toEqual({ completion_status: 'pending', thumbs_up: false });
    });

    it('without a set change a message back from missing with zero still clears a return barrier as before', async () => {
      await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
      await client.query('UPDATE cnc_telegram_packets SET mdf_completion_returned=true WHERE packet_id=$1', [packetId]);
      await client.query(`INSERT INTO audit_log(event,entity_type,entity_id,request_id,source,created_at)
        VALUES('mdf_board.production_returned','mdf_board_card',$1,'E2E-return','E2E',now())`, [`packet:${packetId}`]);
      await repollNow();
      const claim = await repository.claim({ currentUser: worker, lease, requestId: 'E2E-claim', reactionSetAware: true });
      await repository.report({ currentUser: worker, lease, requestId: 'E2E-report', report: {
        claimId: claim.claim!.claimId, claimToken: claim.claim!.claimToken, observedAt: new Date().toISOString(),
        messages: claim.claim!.messages.map(({ messageId }) => ({ messageId, present: messageId !== 101, thumbsCount: 0,
          canSeeList: true, readError: null, authors: null })) } });
      await repollNow();
      await awareReport([]);
      expect((await client.query('SELECT count(*)::int AS n FROM cnc_chat_signal_return_resets')).rows[0].n).toBe(1);
    });

    it('an accumulated signal stays manually applicable while its old reaction keeps being read (aged baseline)', async () => {
      await awareReport([]);
      await setReactions(['👍', FIRE], 0);
      await repollNow();
      await awareReport([{ messageId: 101, thumbsCount: 1 }]);
      await client.query("UPDATE cnc_chat_sawn_packet_signals SET last_positive_observed_at=now() - interval '20 minutes'");
      await repollNow();
      await awareReport([{ messageId: 101, thumbsCount: 1 }]);
      const id = Number((await packetSignal())[0].packet_signal_id);
      const preview = await repository.applySignal({ packetSignalId: id, mode: 'preview', actor: worker,
        requestId: 'E2E-preview', idempotencyKey: `cnc-chat-signal:${id}` });
      expect(preview).toMatchObject({ result: 'preview', eligible: true });
      const applied = await repository.applySignal({ packetSignalId: id, mode: 'manual', actor: worker,
        requestId: 'E2E-confirm', idempotencyKey: `cnc-chat-signal:${id}`,
        expectedDigest: (preview as { effectDigest: string }).effectDigest });
      expect(applied.result).toBe('applied');
    });

    it('a sibling file read error does not downgrade a signal that still has live evidence on that file', async () => {
      await client.query(`UPDATE cnc_manual_svg_telegram_send_requests SET sent_message_ids_json='["101","103","102"]'`);
      await client.query(`INSERT INTO cnc_manual_svg_telegram_send_request_files(request_id,file_id,send_order)
        VALUES($1,gen_random_uuid(),2)`, [requestId]);
      await awareReport([]);
      await setReactions(['👍', FIRE], 0);
      await repollNow();
      await awareReport([{ messageId: 103, thumbsCount: 1 }]);          // 103 baseline
      await repollNow();
      await awareReport([{ messageId: 101, thumbsCount: 1 }, { messageId: 103, thumbsCount: 1 }]);  // 101 live
      await client.query("UPDATE cnc_chat_sawn_packet_signals SET apply_state='retry_wait', origin='live'");
      await repollNow();
      const claim = await repository.claim({ currentUser: worker, lease, requestId: 'E2E-claim', reactionSetAware: true });
      await repository.report({ currentUser: worker, lease, requestId: 'E2E-report', report: {
        claimId: claim.claim!.claimId, claimToken: claim.claim!.claimToken, observedAt: new Date().toISOString(),
        messages: claim.claim!.messages.map(({ messageId }) => messageId === 101
          ? { messageId, present: true, thumbsCount: 0, canSeeList: null, readError: 'READ_ERROR', authors: null }
          : { messageId, present: true, thumbsCount: messageId === 103 ? 1 : 0, canSeeList: true, readError: null,
              authors: null }) } });
      expect((await packetSignal()).map((row) => row.apply_state)).toEqual(['retry_wait']);
    });

    it('the reaction set is pinned in the preview digest', async () => {
      await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
      const id = Number((await packetSignal())[0].packet_signal_id);
      await client.query("UPDATE cnc_chat_sawn_packet_signals SET apply_state='held_disabled'");
      const preview = await repository.applySignal({ packetSignalId: id, mode: 'preview', actor: worker,
        requestId: 'E2E-preview', idempotencyKey: `cnc-chat-signal:${id}` });
      expect(preview.result).toBe('preview');
      await setReactions(['👍', FIRE], 0);
      await repollNow();
      await awareReport([{ messageId: 101, thumbsCount: 1 }]);   // 👍 is still in the set: current evidence exists
      const confirmed = await repository.applySignal({ packetSignalId: id, mode: 'manual', actor: worker,
        requestId: 'E2E-confirm', idempotencyKey: `cnc-chat-signal:${id}`,
        expectedDigest: (preview as { effectDigest: string }).effectDigest });
      expect(confirmed.result).toBe('stale_conflict');
    });

    it('final #1: a pre-activation reaction read first on a sibling file never keeps an automatic signal applicable', async () => {
      await client.query(`UPDATE cnc_manual_svg_telegram_send_requests SET sent_message_ids_json='["101","103","102"]'`);
      await client.query(`INSERT INTO cnc_manual_svg_telegram_send_request_files(request_id,file_id,send_order)
        VALUES($1,gen_random_uuid(),2)`, [requestId]);
      await client.query(`UPDATE app_settings SET value_json=jsonb_build_object('value', to_char(now() AT TIME ZONE 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) WHERE setting_key='cnc_chat_signals.activated_at'`);
      const reportWith = async (files: Record<number, number | 'error'>) => {
        const claim = await repository.claim({ currentUser: worker, lease, requestId: 'E2E-claim', reactionSetAware: true });
        await repository.report({ currentUser: worker, lease, requestId: 'E2E-report', report: {
          claimId: claim.claim!.claimId, claimToken: claim.claim!.claimToken, observedAt: new Date().toISOString(),
          messages: claim.claim!.messages.map(({ messageId }) => (files[messageId] === 'error'
            ? { messageId, present: true, thumbsCount: 0, canSeeList: null, readError: 'READ_ERROR', authors: null }
            : { messageId, present: true, thumbsCount: Number(files[messageId] ?? 0), canSeeList: true, readError: null,
                authors: null })) } });
        await repollNow();
      };
      await reportWith({ 101: 0, 103: 'error' });                  // 101 read as zero, 103 unreadable
      await reportWith({ 101: 1, 103: 'error' });                  // a live reaction on 101 opens the signal
      expect((await packetSignal()).map((row) => row.origin)).toEqual(['live']);
      await client.query("UPDATE cnc_chat_sawn_packet_signals SET apply_state='retry_wait', next_apply_at=now() - interval '1 second'");
      await reportWith({ 101: 0, 103: 1 });                        // 101 cleared; 103 first read with its old reaction
      expect((await client.query('SELECT reaction_baseline FROM cnc_chat_signal_messages WHERE message_id=103')).rows)
        .toEqual([{ reaction_baseline: true }]);
      expect((await packetSignal()).map((row) => row.apply_state)).toEqual(['held_baseline']);
      expect(await repository.dueAutoApplies(20)).toEqual([]);
      expect(await packet()).toEqual({ completion_status: 'pending', thumbs_up: false });
    });

    it('final #1: a pre-activation positive file stored before the flag existed is not live evidence', async () => {
      await claimAndReport([{ messageId: 101, thumbsCount: 1 }]);
      await client.query("UPDATE cnc_chat_sawn_packet_signals SET apply_state='retry_wait', next_apply_at=now() - interval '1 second'");
      expect(await repository.dueAutoApplies(20)).toHaveLength(1);
      // The same row as a pre-activation reaction read before migration 317 (flag false, never seen at zero).
      await client.query(`UPDATE app_settings SET value_json=jsonb_build_object('value', to_char((now() + interval '1 minute')
        AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) WHERE setting_key='cnc_chat_signals.activated_at'`);
      await client.query('UPDATE cnc_chat_signal_messages SET reaction_baseline=false, last_negative_observed_at=NULL');
      expect(await repository.dueAutoApplies(20)).toEqual([]);
    });

    it('final #3: a deferred return reset is cancelled when the set changed before it ran (barrier stays)', async () => {
      await recordReturn(30);
      await awareReport([]);                                       // zero under {👍} → reset intent
      const [reset] = (await client.query('SELECT reset_id FROM cnc_chat_signal_return_resets')).rows;
      await client.query("UPDATE mdf_engine_state SET mode='read_only'");
      expect(await repository.runReturnReset({ resetId: Number(reset.reset_id), actor: worker, requestId: 'E2E-r1' }))
        .toBe('retry_wait');
      await setReactions(['👍', FIRE], 0);                         // 🔥 may already sit on the file
      await client.query("UPDATE mdf_engine_state SET mode='legacy'");
      expect(await repository.runReturnReset({ resetId: Number(reset.reset_id), actor: worker, requestId: 'E2E-r2' }))
        .toBe('cancelled_stale');
      expect(await barrier()).toBe(true);
    });
  });

  describe('which reaction was put (plan 2026-12-23)', () => {
    const HUNDRED = '💯';
    type Person = { peerId: string; reactions?: string[] };
    type Seen = { count: number; reactions?: string[]; state?: 'complete' | 'partial' | 'unavailable'; people?: Person[] };
    const read = async (seen: Seen) => {
      await client.query("UPDATE cnc_chat_signal_messages SET next_poll_at=now() - interval '1 second'");
      const claim = await repository.claim({ currentUser: worker, lease, requestId: 'E2E-claim', reactionSetAware: true });
      expect(claim.claim!.reactionDetails).toBe(true);
      const report = { claimId: claim.claim!.claimId, claimToken: claim.claim!.claimToken, observedAt: new Date().toISOString(),
        messages: claim.claim!.messages.map(({ messageId }) => {
          const here = messageId === 101 ? seen : { count: 0 } as Seen;
          return { messageId, present: true, thumbsCount: here.count, canSeeList: true, readError: null,
            ...(here.reactions ? { reactions: here.reactions } : {}),
            authors: here.state ? { state: here.state, reactors: (here.people ?? []).map((person) => ({
              peerType: 'user' as const, displayName: `E2E-Тест ${person.peerId}`, username: null, reactedAt: null, ...person })) } : null };
        }) };
      await repository.report({ currentUser: worker, lease, requestId: 'E2E-report', report });
      return report;
    };
    const journal = async () => (await client.query(
      `SELECT signal_id::int AS id, reactor_peer_id AS who, reactions, cleared_observed_at IS NULL AS open
         FROM cnc_chat_sawn_signals ORDER BY signal_id`)).rows;
    const put = async () => (await journal()).map(({ who, reactions }) => [who, reactions]);
    const audit = async (event: string) => (await client.query(
      `SELECT audit_id, metadata_json AS metadata FROM audit_log WHERE event=$1 ORDER BY created_at`, [`cnc.chat_signal.${event}`])).rows;
    beforeEach(async () => {
      await repository.updateSettings({ actor: worker, reactions: ['👍', HUNDRED], expectedReactionsRevision: 0,
        idempotencyKey: `E2E-react-${randomUUID()}`, requestId: 'E2E-settings' });
    });

    it('stores what each person put, drops a foreign emoji and shows it in the journal and in the audit', async () => {
      await read({ count: 2, reactions: [HUNDRED, '👍'], state: 'complete',
        people: [{ peerId: '1', reactions: ['👍'] }, { peerId: '2', reactions: ['🔥', HUNDRED] }] });
      expect(await put()).toEqual([['1', ['👍']], ['2', [HUNDRED]]]);
      const items = (await repository.list({ page: 1, pageSize: 50 } as never)).items;
      expect(items.map((item) => item.reactions?.[0]).sort()).toEqual(['👍', HUNDRED].sort());
      expect((await audit('reaction_observed')).map((row) => row.metadata.reactions).sort()).toEqual([['👍'], [HUNDRED]].sort());
    });

    it('👍 → 💯 of the same people: one audit event tied to both records; no new record, signal or notification', async () => {
      const both = (reaction: string): Seen => ({ count: 2, reactions: [reaction], state: 'complete',
        people: [{ peerId: '1', reactions: [reaction] }, { peerId: '2', reactions: [reaction] }] });
      // 9 and 10: the order must be numeric, not the order of the text.
      await client.query(`SELECT setval(pg_get_serial_sequence('${schema}.cnc_chat_sawn_signals','signal_id'), 8)`);
      await read(both('👍'));
      const before = { signals: await packetSignal(), outbox: await outbox(), ids: (await journal()).map((row) => row.id) };
      expect(before.ids).toEqual([9, 10]);
      const report = await read(both(HUNDRED));
      expect(await put()).toEqual([['1', [HUNDRED]], ['2', [HUNDRED]]]);
      expect({ signals: await packetSignal(), outbox: await outbox(), ids: (await journal()).map((row) => row.id) }).toEqual(before);
      const events = await audit('reaction_changed_observed');
      expect(events).toHaveLength(1);
      expect(events[0].metadata.changes).toEqual(before.ids.map((signalId) => ({ signalId, before: ['👍'], after: [HUNDRED] })));
      const related = (await client.query(`SELECT entity_id::int AS id FROM audit_log_related_entity
        WHERE audit_id=$1 AND entity_type='cnc_chat_sawn_signal' ORDER BY entity_id`, [events[0].audit_id])).rows;
      expect(related.map((row) => row.id)).toEqual(before.ids);
      // The packet event of the same report shares its request id: the audit filter must not offer it either.
      const shared = (await client.query(`SELECT DISTINCT entity_type FROM audit_log WHERE request_id='E2E-report'`)).rows;
      expect(shared.length).toBeGreaterThan(1);
      const options = (await new PgAuditLogRepository(database as never).filterOptions({ currentUser: undefined, requestId: 'E2E-o' })).data;
      expect(options.requestIds).toContain('E2E-settings');
      expect(options.requestIds).not.toContain('E2E-report');
      expect((await repository.report({ currentUser: worker, lease, requestId: 'E2E-again', report })).replay).toBe(true);
      expect(await audit('reaction_changed_observed')).toHaveLength(1);
      // The message event just outside the 5000 newest rows, the packet event of the same request inside.
      // The isolated copy of audit_log has no created_at default.
      await client.query("UPDATE audit_log SET created_at=now() - interval '1 minute' WHERE created_at IS NULL");
      await client.query(`INSERT INTO audit_log(event,entity_type,entity_id,request_id,source,created_at)
        SELECT 'E2E', CASE n WHEN 0 THEN 'cnc_chat_message' ELSE 'cnc_telegram_packet' END, 'E2E',
               CASE WHEN n IN (0, 5000) THEN 'E2E-far' ELSE 'E2E-bulk' END, 'E2E', now() + n * interval '1 ms'
          FROM generate_series(0, 5000) n`);
      const far = (await new PgAuditLogRepository(database as never).filterOptions({ currentUser: undefined, requestId: 'E2E-o' })).data;
      expect(far.requestIds).toEqual(['E2E-bulk']);
    });

    it('an older worker leaves it unknown; a later reading fills it; a cut-off list or an old report does not spoil it', async () => {
      const old: Seen = { count: 1, state: 'complete', people: [{ peerId: '1' }] };
      await read(old);
      expect(await put()).toEqual([['1', null]]);
      await read({ count: 2, reactions: ['👍', HUNDRED], state: 'partial', people: [{ peerId: '1', reactions: ['👍'] }] });
      expect(await put()).toEqual([['1', ['👍']]]);
      await read({ count: 2, reactions: ['👍', HUNDRED], state: 'partial', people: [{ peerId: '1', reactions: [HUNDRED] }] });
      await read(old);
      expect(await put()).toEqual([['1', ['👍']]]);
      expect(await audit('reaction_changed_observed')).toHaveLength(1);
    });

    it('hidden authors: the record shows the reactions standing on the message', async () => {
      await read({ count: 1, reactions: [HUNDRED], state: 'unavailable' });
      expect(await put()).toEqual([['0', [HUNDRED]]]);
      await read({ count: 2, reactions: [HUNDRED, '👍'], state: 'unavailable' });
      expect(await put()).toEqual([['0', ['👍', HUNDRED]]]);
    });

    const histories: unknown[] = [];
    it.each([true, false])('the history of records, signals and notifications does not depend on the new fields (%s)', async (details) => {
      const only = (reactions: string[]) => (details ? { reactions } : {});
      await read({ count: 1, ...only(['👍']), state: 'complete', people: [{ peerId: '1', ...only(['👍']) }] });
      await read({ count: 1, ...only([HUNDRED]), state: 'complete', people: [{ peerId: '1', ...only([HUNDRED]) }] });
      await read({ count: 1, ...only([HUNDRED]), state: 'complete', people: [{ peerId: '2', ...only([HUNDRED]) }] });
      await read({ count: 0 });
      histories.push({ journal: (await journal()).map(({ who, open }) => ({ who, open })), outbox: await outbox(),
        signals: (await packetSignal()).map(({ apply_state, origin, freshness }) => ({ apply_state, origin, freshness })) });
      if (histories.length === 2) expect(histories[1]).toEqual(histories[0]);
      expect((await journal()).map(({ who, open }) => [who, open])).toEqual([['1', false], ['2', false]]);
    });
  });
});
