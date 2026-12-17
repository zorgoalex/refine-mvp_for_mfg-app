import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import 'reflect-metadata';
import { Reflector } from '@nestjs/core';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '../../common/errors/api-error';
import type { DatabaseService } from '../../database/database.service';
import { PermissionsGuard } from '../../permissions/permissions.guard';
import { PermissionsService } from '../../permissions/permissions.service';
import { REQUIRED_PERMISSIONS_METADATA_KEY } from '../../permissions/require-permissions.decorator';
import { PgBazisSawRepository, type BazisAgentContext } from '../bazis-saw-orders/adapters/pg-bazis-saw-repository';
import { sha256 } from '../bazis-saw-orders/adapters/pg-bazis-agents-repository';
import { BazisSawIngestService } from '../bazis-saw-orders/application/bazis-saw-ingest.service';
import { sha256Hex } from '../bazis-saw-orders/domain/bazis-order-document';
import { PgLabelPrintSawOrdersRepository } from '../label-print/adapters/pg-label-print-saw-orders-repository';
import { PgLdspBoardRepository } from './adapters/pg-ldsp-board-repository';
import { LdspBoardAutomationService } from './application/ldsp-board-automation.service';
import { LdspBoardController } from './http/ldsp-board.controller';
import type { LdspBoardRuntimeConfigService } from './ldsp-board-runtime-config.service';

const databaseUrl = process.env.TEST_DATABASE_URL;
const F1 = '1'.repeat(64);
const F2 = '2'.repeat(64);

describe.skipIf(!databaseUrl)('«ЛДСП-работы»: the stage of a saw order on the board (PostgreSQL, isolated schema)', () => {
  const schema = `e2e_ldsp_board_${randomUUID().replaceAll('-', '')}`;
  let pool: Pool;
  let client: PoolClient;
  let orders: PgBazisSawRepository;
  let ingest: BazisSawIngestService;
  let board: PgLdspBoardRepository;
  let automation: LdspBoardAutomationService;
  let enabled = true;
  const q = <T extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []) => client.query<T>(text, params);
  const scalar = async (text: string, params: unknown[] = []) => Number((await q<{ n: string }>(text, params)).rows[0]!.n);
  const failure = (promise: Promise<unknown>) => promise.then(() => 'ok', (error: unknown) => (error instanceof ApiError ? error.code : String(error)));
  const screen = () => new LdspBoardController(board, { enabled: () => enabled } as unknown as LdspBoardRuntimeConfigService);
  const request = (id = 'req-1') => ({ requestId: id, user: { id: '7', username: 'admin', role: 'admin', roleId: 1,
    permissions: ['ldsp_board.view', 'ldsp_board.manage'] } }) as never;

  const agent = async (machineName: string, options: { newWorkshop?: boolean } = {}): Promise<BazisAgentContext> => {
    const agentId = randomUUID();
    await q(`INSERT INTO bazis_agents (agent_id, machine_name, secret_sha256, is_new_workshop) VALUES ($1, $2, $3, $4)`,
      [agentId, machineName, sha256(agentId), options.newWorkshop ?? false]);
    return { agentId, machineName, isNewWorkshop: options.newWorkshop ?? false, managerUserId: null, mode: 'normal', requestId: `req-${machineName}` };
  };
  const put = async (who: BazisAgentContext, orderKey: string, revisionNo: number, fingerprint: string, totals: Record<string, unknown> = { edgeLengthM: 10, holes: 4 },
    document: Record<string, unknown> = {}) => {
    const json = Buffer.from(JSON.stringify({
      schema: 'bazis-order/v1', orderKey, header: { bazisOrderNumber: orderKey, partFingerprint: fingerprint },
      materials: [{ materialKey: 'ЛДСП-16-Белый-3', name: 'ЛДСП 16 Белый', thickness: 16, sheetsUsed: 2 }],
      totals: { materialCount: 1, sheetCount: 2, pieceCount: 9, ...totals }, salt: `${revisionNo}`, ...document,
    }));
    const body = gzipSync(json);
    const stored = await ingest.storeRevision(who, { rootId: 'main', orderKey, revisionNo, body, contentSha256: sha256Hex(body), revisionHash: sha256Hex(json) });
    return Number(stored.ack.erpOrderId);
  };
  type Card = { orderId: number; stage: string; version: number; orderVersion: number; compositionChanged: boolean; needsEdging: boolean; needsDrilling: boolean };
  const cardOf = async (orderId: number) => (await board.card(client, orderId)) as unknown as Card;
  const move = async (orderId: number, stage: string, extra: Record<string, unknown> = {}, id = `req-${randomUUID()}`) => {
    const card = await cardOf(orderId);
    return screen().move(String(orderId), { stage, version: card.version, orderVersion: card.orderVersion, ...extra }, request(id)) as unknown as Promise<Card>;
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 6 });
    pool.on('connect', (connection) => { void connection.query(`SET search_path="${schema}",public`); });
    client = await pool.connect();
    await q(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await q(`SET search_path="${schema}",public`);
    await q(`CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public`);
    await q(`CREATE TABLE users(user_id bigint PRIMARY KEY, username text, full_name text);
      CREATE TABLE onec_documents(source_id bigint, doc_kind text, onec_ref_key uuid, number text, doc_date date, posted boolean,
        deleted_in_onec boolean, counterparty_name text, amount numeric(14,2), currency char(3),
        missing_in_source_at timestamptz, load_conflict jsonb, onec_document_id bigserial, counterparty_ref_key uuid);
      CREATE TABLE clients(client_id bigint PRIMARY KEY, client_name text, ref_key_1c uuid UNIQUE);
      CREATE TABLE orders(order_id bigint PRIMARY KEY, order_name text, client_id bigint, deleted_at timestamptz, created_by bigint, manager_id bigint);
      CREATE TABLE bazis_cut_sets(bazis_cut_set_id bigint PRIMARY KEY, name text);
      CREATE TABLE bazis_cut_set_details(bazis_cut_set_id bigint, source_order_id bigint);
      CREATE TABLE onec_customer_orders(onec_document_id bigint PRIMARY KEY, state_name text, shipment_date date, payment_status text);
      CREATE TABLE audit_log(audit_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),event text NOT NULL,entity_type text,entity_id text,
        user_id bigint, username text,role_code text,role text,request_id text NOT NULL,source text,related_order_id bigint,
        related_client_id bigint,related_payment_id bigint,related_production_event_id bigint,related_deadline_id bigint,
        related_user_id bigint,status_field text,status_id bigint,status_name text,status_code text,stage_code text,
        before_json jsonb,after_json jsonb,diff_json jsonb,metadata_json jsonb,created_at timestamptz DEFAULT clock_timestamp());
      CREATE TABLE audit_log_related_entity(audit_id uuid NOT NULL,entity_type text NOT NULL,entity_id bigint NOT NULL,PRIMARY KEY(audit_id,entity_type,entity_id));
      CREATE TABLE outbox_events(outbox_event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_type text NOT NULL, aggregate_type text NOT NULL,
        aggregate_id text NOT NULL, payload_json jsonb NOT NULL, idempotency_key text UNIQUE);
      CREATE TABLE onec_sources(source_id bigint PRIMARY KEY);
      INSERT INTO onec_sources VALUES (1);
      CREATE TABLE roles(role_id integer PRIMARY KEY, role_code text UNIQUE);
      INSERT INTO roles VALUES (1,'superadmin'),(2,'admin'),(3,'top_manager'),(4,'manager'),(5,'viewer');
      CREATE TABLE permissions_state(id boolean PRIMARY KEY, version integer NOT NULL, updated_at timestamptz);
      INSERT INTO permissions_state VALUES (true, 1, now());
      CREATE TABLE permissions_catalog(permission_name text PRIMARY KEY, domain text, label text, description text, sort_order integer,
        is_dangerous boolean, is_active boolean, updated_at timestamptz DEFAULT now());
      CREATE TABLE role_permissions(role_id integer, permission_name text, is_enabled boolean, PRIMARY KEY(role_id, permission_name));`);
    const migration = (await readFile(new URL('../../../db/migrations/300_bazis_saw_orders.sql', import.meta.url), 'utf8')).replaceAll('public.', '');
    await q(migration);
    await q((await readFile(new URL('../../../db/migrations/301_bazis_saw_cutting_choices.sql', import.meta.url), 'utf8')).replaceAll('public.', ''));
    await q((await readFile(new URL('../../../db/migrations/302_bazis_saw_order_created_at.sql', import.meta.url), 'utf8')).replaceAll('public.', ''));
    await q((await readFile(new URL('../../../db/migrations/305_bazis_agent_display_name.sql', import.meta.url), 'utf8')).replaceAll('public.', ''));
    await q((await readFile(new URL('../../../db/migrations/306_bazis_saw_order_source_files.sql', import.meta.url), 'utf8')).replaceAll('public.', ''));
    await q((await readFile(new URL('../../../db/migrations/309_bazis_saw_part_labels.sql', import.meta.url), 'utf8')).replaceAll('public.', ''));
    await q((await readFile(new URL('../../../db/migrations/320_bazis_saw_cutting_files_in_force.sql', import.meta.url), 'utf8')).replaceAll('public.', ''));
    await q((await readFile(new URL('../../../db/migrations/308_ldsp_board.sql', import.meta.url), 'utf8')).replaceAll('public.', ''));
    // What migration 311 builds on: the rules of «Автостатусы» (the columns the engine reads) and the label prints.
    await q(`CREATE TABLE status_automation_rules(id bigserial PRIMARY KEY, name text NOT NULL, event_type text NOT NULL,
        action_type text NOT NULL CONSTRAINT status_automation_rules_action_type_check CHECK (action_type IN ('change_order_status')),
        target_status_id bigint NULL, conditions_json jsonb NOT NULL DEFAULT '{}', action_config_json jsonb NOT NULL DEFAULT '{}',
        priority integer NOT NULL DEFAULT 100, is_enabled boolean NOT NULL DEFAULT false, version integer NOT NULL DEFAULT 1);
      CREATE TABLE label_print_events(station_id bigint NOT NULL, event_id uuid NOT NULL DEFAULT gen_random_uuid(), event_type text NOT NULL,
        occurred_at timestamptz NOT NULL DEFAULT now(), received_at timestamptz NOT NULL DEFAULT clock_timestamp(), payload jsonb NOT NULL DEFAULT '{}',
        order_folder text, map_folder text, label_no integer, part_guid uuid, reprint_no integer, xbir_sha256 text, PRIMARY KEY(station_id, event_id));`);
    await q((await readFile(new URL('../../../db/migrations/311_ldsp_board_automation.sql', import.meta.url), 'utf8')).replaceAll('public.', ''));
    await q(`SET search_path="${schema}",public`);

    const database = {
      isConfigured: true,
      query: <T extends QueryResultRow = QueryResultRow>(text: string, params: readonly unknown[] = []) => pool.query<T>(text, [...params]),
      transaction: async <T>(handler: (tx: unknown) => Promise<T>) => {
        const connection = await pool.connect();
        try {
          await connection.query(`SET search_path="${schema}",public`);
          await connection.query('BEGIN');
          try {
            const value = await handler({ query: <R extends QueryResultRow = QueryResultRow>(text: string, params: readonly unknown[] = []) => connection.query<R>(text, [...params]) });
            await connection.query('COMMIT');
            return value;
          } catch (error) {
            await connection.query('ROLLBACK');
            throw error;
          }
        } finally {
          connection.release();
        }
      },
    } as unknown as DatabaseService;
    orders = new PgBazisSawRepository(database);
    ingest = new BazisSawIngestService(orders);
    board = new PgLdspBoardRepository(database);
    automation = new LdspBoardAutomationService(database, board, new PgLabelPrintSawOrdersRepository(database),
      { enabled: () => enabled } as unknown as LdspBoardRuntimeConfigService);
    await q(`INSERT INTO users VALUES (7, 'admin', 'Администратор') ON CONFLICT DO NOTHING`);
  });

  beforeEach(async () => {
    enabled = true;
    await q(`TRUNCATE ldsp_board_rule_runs, status_automation_rules, label_print_events, ldsp_board_moves, ldsp_board_cards, audit_log, outbox_events, bazis_saw_audit_links, bazis_saw_match_queue,
      bazis_saw_order_events, bazis_saw_source_states, bazis_saw_order_onec_links, bazis_saw_order_revisions,
      bazis_saw_order_materials, bazis_saw_order_cutting_choices, bazis_saw_order_sources, bazis_saw_orders,
      bazis_agent_roots, bazis_agent_registration_codes, bazis_agents CASCADE`);
  });

  afterAll(async () => {
    if (client) {
      await q(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => undefined);
      client.release();
    }
    await pool?.end();
  });

  const filter = { q: null, dateFrom: null, dateTo: null, workshopCopy: false, doneDays: 7 };
  const columns = async () => Object.fromEntries((await board.board(filter)).map((column) => [column.stage, column.cards.map((card) => card.folderName)]));

  it('the migration grants the board rights to the roles that hold the matching saw-order rights', async () => {
    expect(await scalar(`SELECT count(*) AS n FROM permissions_catalog WHERE permission_name LIKE 'ldsp_board.%' AND is_active`)).toBe(2);
    const granted = async (name: string) => (await q<{ role: string }>(
      `SELECT ro.role_code AS role FROM role_permissions rp JOIN roles ro USING (role_id) WHERE rp.permission_name = $1 AND rp.is_enabled ORDER BY 1`, [name])).rows.map((row) => row.role);
    expect(await granted('ldsp_board.view')).toEqual(await granted('bazis_saw_orders.view'));
    expect(await granted('ldsp_board.manage')).toEqual(await granted('bazis_saw_orders.manage'));
  });

  it('a new order stands in «К распилу»; a move writes the card, the journal, the audit and one outbox event', async () => {
    const pc = await agent('bazis2');
    const orderId = await put(pc, '3000', 1, F1);
    expect(await columns()).toEqual({ to_saw: ['3000'], sawn: [], edged: [], drilled: [], done: [] });
    expect(await cardOf(orderId)).toMatchObject({ stage: 'to_saw', version: 0, compositionChanged: false, needsEdging: true, needsDrilling: true });

    const moved = await move(orderId, 'sawn', {}, 'req-move');
    expect(moved).toMatchObject({ stage: 'sawn', version: 1, stageChangedBy: 'Администратор' });
    expect(await columns()).toMatchObject({ to_saw: [], sawn: ['3000'] });
    const journal = (await screen().moves(String(orderId))).items;
    expect(journal).toMatchObject([{ kind: 'move', fromStage: 'to_saw', toStage: 'sawn', origin: 'manual', movedBy: 'Администратор' }]);
    const audit = (await q(`SELECT event, entity_type, entity_id, user_id, request_id, source, stage_code, before_json, after_json, metadata_json
                              FROM audit_log WHERE event LIKE 'ldsp_board.%'`)).rows;
    expect(audit).toMatchObject([{ event: 'ldsp_board.card_moved', entity_type: 'bazis_saw_order', entity_id: String(orderId), user_id: '7',
      request_id: 'req-move', source: 'ldsp_board_screen', stage_code: 'sawn', before_json: { stage: 'to_saw', version: 0 },
      after_json: { stage: 'sawn', version: 1 }, metadata_json: { correlationId: 'req-move', folderName: '3000' } }]);
    const outbox = (await q(`SELECT event_type, aggregate_type, aggregate_id, payload_json, idempotency_key FROM outbox_events WHERE event_type LIKE 'ldsp_board.%'`)).rows;
    expect(outbox).toHaveLength(1);
    const moveId = (journal[0] as { moveId: number }).moveId;
    expect(outbox[0]).toMatchObject({ event_type: 'ldsp_board.card_moved', aggregate_type: 'bazis_saw_order', aggregate_id: String(orderId),
      idempotency_key: `ldsp_board:move:${moveId}`,
      payload_json: { moveId, bazisSawOrderId: orderId, folderName: '3000', fromStage: 'to_saw', toStage: 'sawn', origin: 'manual',
        actor: { userId: 7, username: 'admin' }, requestId: 'req-move', correlationId: 'req-move' } });
  });

  it('refuses a stale card, a jump over a needed stage and a stage the order does not need; a repeat changes nothing', async () => {
    const pc = await agent('bazis2');
    const orderId = await put(pc, '3001', 1, F1, { edgeLengthM: 0, holes: 3 });
    expect(await cardOf(orderId)).toMatchObject({ needsEdging: false, needsDrilling: true });
    expect(await failure(move(orderId, 'drilled'))).toBe('LDSP_BOARD_MOVE_NOT_ALLOWED');
    await move(orderId, 'sawn');
    expect(await failure(move(orderId, 'edged'))).toBe('LDSP_BOARD_MOVE_NOT_ALLOWED');
    // The screen still holds the card of before the move.
    const order = await cardOf(orderId);
    expect(await failure(screen().move(String(orderId), { stage: 'drilled', version: 0, orderVersion: order.orderVersion }, request()))).toBe('LDSP_BOARD_STALE');
    expect(await failure(screen().move(String(orderId), { stage: 'drilled', version: order.version, orderVersion: order.orderVersion + 5 }, request()))).toBe('LDSP_BOARD_STALE');
    // The exact repeat of the move already made, with the old version: the same card, no second record.
    expect(await screen().move(String(orderId), { stage: 'sawn', version: 0, orderVersion: order.orderVersion }, request())).toMatchObject({ stage: 'sawn', version: 1 });
    expect(await scalar(`SELECT count(*) AS n FROM ldsp_board_moves`)).toBe(1);
    expect(await scalar(`SELECT count(*) AS n FROM outbox_events WHERE event_type = 'ldsp_board.card_moved'`)).toBe(1);
    // The stage the order does not need is passed over; back goes to any earlier stage.
    expect(await move(orderId, 'drilled')).toMatchObject({ stage: 'drilled', version: 2 });
    expect(await move(orderId, 'done')).toMatchObject({ stage: 'done', version: 3 });
    expect(await move(orderId, 'to_saw')).toMatchObject({ stage: 'to_saw', version: 4 });
    expect(await failure(screen().move('999999', { stage: 'sawn', version: 0, orderVersion: 1 }, request()))).toBe('LDSP_BOARD_ORDER_NOT_FOUND');
    expect(await failure(screen().move(String(orderId), { stage: 'nowhere', version: 4, orderVersion: 1 }, request()))).toBe('VALIDATION_ERROR');
  });

  it('two first moves of one card at once: one is written, the other is told the card is stale', async () => {
    const pc = await agent('bazis2');
    const orderId = await put(pc, '3002', 1, F1);
    const card = await cardOf(orderId);
    const body = { stage: 'sawn', version: 0, orderVersion: card.orderVersion };
    // Different targets cannot both be the «same» repeat: the second one sees version 1.
    const results = await Promise.all([
      failure(screen().move(String(orderId), body, request('req-a'))),
      failure(screen().move(String(orderId), { ...body, stage: 'to_saw' }, request('req-b'))),
      failure(screen().move(String(orderId), body, request('req-c'))),
    ]);
    expect(await scalar(`SELECT count(*) AS n FROM ldsp_board_moves`)).toBe(1);
    expect(await scalar(`SELECT count(*) AS n FROM ldsp_board_cards`)).toBe(1);
    expect(results.filter((result) => result === 'ok').length).toBeGreaterThanOrEqual(2);
    expect(await cardOf(orderId)).toMatchObject({ stage: 'sawn', version: 1 });
  });

  it('a stage set on a copy survives its merge into the original, also when the original has no card', async () => {
    const workshop = await agent('bazis6-muka4', { newWorkshop: true });
    const intake = await agent('bazis2');
    const copyId = await put(workshop, '3003', 1, F1);
    await move(copyId, 'sawn');
    await move(copyId, 'edged');
    // The original arrives later; the copy becomes a second source of the same order.
    const originalId = await put(intake, '3003', 1, F1);
    const live = (await q<{ id: string }>(`SELECT bazis_saw_order_id AS id FROM bazis_saw_orders WHERE merged_into_order_id IS NULL`)).rows.map((row) => Number(row.id));
    expect(live).toHaveLength(1);
    const canonical = live[0]!;
    expect(await cardOf(canonical)).toMatchObject({ stage: 'edged', version: 2 });
    expect(await columns()).toMatchObject({ to_saw: [], edged: ['3003'] });
    // The next move writes the row of the canonical order from the inherited state; the journal shows both.
    expect(await move(canonical, 'drilled')).toMatchObject({ stage: 'drilled', version: 3 });
    expect((await screen().moves(String(canonical))).items.map((item) => (item as { toStage: string }).toStage)).toEqual(['drilled', 'edged', 'sawn']);
    for (const merged of [copyId, originalId].filter((id) => id !== canonical)) {
      expect(await failure(screen().move(String(merged), { stage: 'done', version: 3, orderVersion: 1 }, request()))).toBe('LDSP_BOARD_ORDER_MERGED');
      expect(await failure(screen().moves(String(merged)))).toBe('LDSP_BOARD_ORDER_NOT_FOUND');
    }
  });

  it('a new composition after a mark is flagged; the card goes on only after the composition is confirmed', async () => {
    const pc = await agent('bazis2');
    const orderId = await put(pc, '3004', 1, F1);
    await move(orderId, 'sawn');
    expect(await cardOf(orderId)).toMatchObject({ compositionChanged: false });
    await put(pc, '3004', 2, F2);
    expect(await cardOf(orderId)).toMatchObject({ stage: 'sawn', compositionChanged: true });
    expect(await failure(move(orderId, 'edged'))).toBe('LDSP_BOARD_COMPOSITION_CHANGED');
    // Confirming keeps the stage, writes the journal and the audit, and no outbox event.
    expect(await move(orderId, 'sawn', { confirmComposition: true })).toMatchObject({ stage: 'sawn', version: 2, compositionChanged: false });
    expect(await scalar(`SELECT count(*) AS n FROM ldsp_board_moves WHERE kind = 'confirm_composition'`)).toBe(1);
    expect(await scalar(`SELECT count(*) AS n FROM audit_log WHERE event = 'ldsp_board.composition_confirmed'`)).toBe(1);
    expect(await scalar(`SELECT count(*) AS n FROM outbox_events WHERE event_type = 'ldsp_board.card_moved'`)).toBe(1);
    expect(await move(orderId, 'edged')).toMatchObject({ stage: 'edged', version: 3 });
    // A move forward together with the confirmation, and a move back without one.
    await put(pc, '3004', 3, F1);
    expect(await move(orderId, 'sawn')).toMatchObject({ stage: 'sawn', compositionChanged: false });
    await put(pc, '3004', 4, F2);
    expect(await move(orderId, 'edged', { confirmComposition: true })).toMatchObject({ stage: 'edged', compositionChanged: false });
    // The same parts (the same GUIDs) with other drilling: the composition changed all the same.
    await put(pc, '3004', 5, F2, { edgeLengthM: 10, holes: 40 });
    expect(await cardOf(orderId)).toMatchObject({ stage: 'edged', compositionChanged: true });
    expect(await failure(move(orderId, 'drilled'))).toBe('LDSP_BOARD_COMPOSITION_CHANGED');
    // A revision that changes nothing of the production (the folder was only saved again) raises no flag.
    await move(orderId, 'edged', { confirmComposition: true });
    await put(pc, '3004', 6, F2, { edgeLengthM: 10, holes: 40 });
    expect(await cardOf(orderId)).toMatchObject({ compositionChanged: false });
  });

  it('a finished order whose days are over comes back to the board when its composition changes', async () => {
    const pc = await agent('bazis2');
    const orderId = await put(pc, '3006', 1, F1, { edgeLengthM: 0, holes: 0 });
    await move(orderId, 'sawn');
    await move(orderId, 'done');
    await q(`UPDATE ldsp_board_cards SET stage_changed_at = now() - interval '8 days'`);
    expect(await columns()).toMatchObject({ done: [] });
    await put(pc, '3006', 2, F2, { edgeLengthM: 0, holes: 0 });
    expect(await columns()).toMatchObject({ done: ['3006'] });
    expect(await cardOf(orderId)).toMatchObject({ stage: 'done', compositionChanged: true });
    await move(orderId, 'done', { confirmComposition: true });
    await q(`UPDATE ldsp_board_cards SET stage_changed_at = now() - interval '8 days'`);
    expect(await columns()).toMatchObject({ done: [] });
  });

  it('every route asks for its own right, checked literally; a refusal writes nothing', async () => {
    const guard = new PermissionsGuard(new Reflector(), new PermissionsService());
    const allowed = (handler: (...args: never[]) => unknown, permissions: string[], role = 'manager') => {
      const context = { getHandler: () => handler, getClass: () => LdspBoardController,
        switchToHttp: () => ({ getRequest: () => ({ user: { id: '7', username: 'u', role, roleId: 4, permissions } }) }) };
      try { return guard.canActivate(context as never); } catch (error) { return error instanceof ApiError ? error.code : String(error); }
    };
    const proto = LdspBoardController.prototype;
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_METADATA_KEY, proto.index)).toEqual(['ldsp_board.view']);
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_METADATA_KEY, proto.moves)).toEqual(['ldsp_board.view']);
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_METADATA_KEY, proto.move)).toEqual(['ldsp_board.manage']);
    expect((Reflect.getMetadata('__guards__', LdspBoardController) as unknown[]).includes(PermissionsGuard)).toBe(true);
    expect(allowed(proto.index as never, ['ldsp_board.view'])).toBe(true);
    expect(allowed(proto.index as never, ['bazis_saw_orders.view', 'ldsp_board.manage'])).toBe('PERMISSION_DENIED');
    expect(allowed(proto.moves as never, ['bazis_saw_orders.view'])).toBe('PERMISSION_DENIED');
    expect(allowed(proto.move as never, ['ldsp_board.view'])).toBe('PERMISSION_DENIED');
    // The name of the role gives nothing: an administrator without the right itself is refused too.
    expect(allowed(proto.move as never, ['ldsp_board.view', 'bazis_saw_orders.manage'], 'admin')).toBe('PERMISSION_DENIED');
    expect(allowed(proto.move as never, ['ldsp_board.manage'], 'admin')).toBe(true);
    expect(await scalar(`SELECT count(*) AS n FROM ldsp_board_moves`)).toBe(0);
    expect(await scalar(`SELECT count(*) AS n FROM audit_log WHERE event LIKE 'ldsp_board.%'`)).toBe(0);
  });

  it('«Готово» leaves the board after its days; the filters narrow it; a switched-off board answers 503 everywhere', async () => {
    const pc = await agent('bazis2');
    const done = await put(pc, '3005', 1, F1, { edgeLengthM: 0, holes: 0 });
    await put(pc, 'БР-7-МДФ', 1, F2);
    await move(done, 'sawn');
    await move(done, 'done');
    expect(await columns()).toMatchObject({ to_saw: ['БР-7-МДФ'], done: ['3005'] });
    await q(`UPDATE ldsp_board_cards SET stage_changed_at = now() - interval '8 days'`);
    expect(await columns()).toMatchObject({ done: [] });
    expect((await board.board({ ...filter, doneDays: 30 })).find((column) => column.stage === 'done')!.total).toBe(1);
    expect((await board.board({ ...filter, q: 'бр-7' })).map((column) => column.total)).toEqual([1, 0, 0, 0, 0]);
    expect((await board.board({ ...filter, workshopCopy: true })).map((column) => column.total)).toEqual([0, 0, 0, 0, 0]);

    enabled = false;
    expect(await failure(screen().index({}, request()))).toBe('LDSP_BOARD_DISABLED');
    expect(await failure(screen().move(String(done), { stage: 'to_saw', version: 2, orderVersion: 1 }, request()))).toBe('LDSP_BOARD_DISABLED');
    expect(await failure(screen().moves(String(done)))).toBe('LDSP_BOARD_DISABLED');
  });
  describe('cards moved by the rules of «Автостатусы» on printed labels', () => {
    const H = (digit: string) => digit.repeat(64);
    const WINDOW = 60;
    const oak = { materialKey: 'Дуб', name: 'Дуб', thickness: 16, sheetsUsed: 1, partCount: 2, pieceCount: 3 };
    const file = [{ relativePath: 'Дуб/a.xbir', sha256: H('a') }];
    // Labels 2 and 5 of the file are offcuts: the parts hold 1, 3 and 4.
    const parts = [{ materialKey: 'Дуб', placements: [{ label: 4 }, { label: 1 }] }, { materialKey: 'Дуб', placements: [{ label: 3 }] }];
    const known = { materials: [oak], sourceFiles: file, parts };
    const rule = async (eventType: string, stage: string, extra: { name?: string; enabled?: boolean; priority?: number } = {}) => Number((await q<{ id: string }>(
      `INSERT INTO status_automation_rules (name, event_type, action_type, action_config_json, is_enabled, priority)
       VALUES ($1, $2, 'move_ldsp_board_card', $3::jsonb, $4, $5) RETURNING id`,
      [extra.name ?? 'Распилено по биркам', eventType, JSON.stringify({ ldspStage: stage }), extra.enabled ?? true, extra.priority ?? 100])).rows[0]!.id);
    const printed = async (...labels: number[]) => {
      for (const label of labels) {
        await q(`INSERT INTO label_print_events (station_id, event_type, label_no, reprint_no, xbir_sha256) VALUES (1, 'label_printed', $1, 0, $2)`, [label, H('a')]);
      }
    };
    const runs = async () => (await q(`SELECT rule_id::int AS rule, outcome, reason FROM ldsp_board_rule_runs ORDER BY rule_id`)).rows;

    it('«распилены все детали»: the card goes to its next stage when the labels of all parts are printed — once', async () => {
      const pc = await agent('bazis2');
      const orderId = await put(pc, '4000', 1, F1, undefined, known);
      const ruleId = await rule('ldsp.saw_order.sawn', 'sawn');

      await printed(1, 3, 2, 5); // two parts of three and both offcuts
      expect(await automation.sweep(WINDOW)).toMatchObject({ rules: 1, candidates: 1, moved: 0, skipped: 0, failed: 0 });
      expect(await cardOf(orderId)).toMatchObject({ stage: 'to_saw', version: 0 });
      expect(await runs()).toEqual([]);

      await printed(4);
      expect(await automation.sweep(WINDOW)).toMatchObject({ moved: 1, failed: 0 });
      expect(await cardOf(orderId)).toMatchObject({ stage: 'sawn', version: 1, stageChangedBy: null });
      expect(await runs()).toEqual([{ rule: ruleId, outcome: 'moved', reason: null }]);
      const journal = (await screen().moves(String(orderId))).items;
      expect(journal).toMatchObject([{ kind: 'move', fromStage: 'to_saw', toStage: 'sawn', origin: 'automation', movedBy: null, ruleName: 'Распилено по биркам' }]);
      const audit = (await q(`SELECT event, entity_type, entity_id, user_id, username, source, stage_code, metadata_json FROM audit_log ORDER BY created_at`)).rows
        .filter((row) => row.event !== 'bazis_saw_orders.order_received' && !String(row.event).startsWith('bazis_saw'));
      expect(audit).toMatchObject([
        { event: 'ldsp_board.card_moved', entity_type: 'bazis_saw_order', entity_id: String(orderId), user_id: null, username: 'status-automation',
          source: 'backend-status-automation', stage_code: 'sawn',
          metadata_json: { origin: 'automation', ruleId, ruleName: 'Распилено по биркам', eventType: 'ldsp.saw_order.sawn', printedCount: 3, pieceCount: 3 } },
        { event: 'status_automation.rule_applied', entity_type: 'status_automation_rule', entity_id: String(ruleId), user_id: null,
          source: 'backend-status-automation',
          metadata_json: { actionType: 'move_ldsp_board_card', ldspStage: 'sawn', fromStage: 'to_saw', bazisSawOrderId: orderId, folderName: '4000' } },
      ]);
      expect((await q(`SELECT r.entity_type, r.entity_id::int AS id FROM audit_log_related_entity r JOIN audit_log a USING (audit_id)
                        WHERE a.event = 'status_automation.rule_applied'`)).rows).toEqual([{ entity_type: 'bazis_saw_order', id: orderId }]);
      const outbox = (await q(`SELECT payload_json FROM outbox_events WHERE event_type = 'ldsp_board.card_moved'`)).rows;
      expect(outbox).toMatchObject([{ payload_json: { bazisSawOrderId: orderId, toStage: 'sawn', origin: 'automation', rule: { ruleId }, actor: { userId: null } } }]);

      // The rule has worked on the order: a card taken back by hand stays where the person put it.
      expect(await automation.sweep(WINDOW)).toMatchObject({ candidates: 0, moved: 0 });
      await move(orderId, 'to_saw');
      await printed(4);
      expect(await automation.sweep(WINDOW)).toMatchObject({ candidates: 0, moved: 0 });
      expect(await cardOf(orderId)).toMatchObject({ stage: 'to_saw' });
    });

    it('«напечатана бирка детали» fires on the first label of a part, not on an offcut; a disabled rule does nothing', async () => {
      const pc = await agent('bazis2');
      const orderId = await put(pc, '4001', 1, F1, undefined, known);
      await rule('ldsp.saw_order.label_printed', 'sawn', { name: 'Распил начат' });
      await rule('ldsp.saw_order.sawn', 'edged', { enabled: false });
      await printed(2);
      expect(await automation.sweep(WINDOW)).toMatchObject({ rules: 1, moved: 0 });
      await printed(3);
      expect(await automation.sweep(WINDOW)).toMatchObject({ moved: 1 });
      expect(await cardOf(orderId)).toMatchObject({ stage: 'sawn' });
      await printed(1, 4);
      expect(await automation.sweep(WINDOW)).toMatchObject({ moved: 0 });
      expect(await cardOf(orderId)).toMatchObject({ stage: 'sawn' });
    });

    it('label numbers of the parts are not known: the order never counts as sawn in full, the first label still counts', async () => {
      const pc = await agent('bazis2');
      const orderId = await put(pc, '4002', 1, F1, undefined, { materials: [oak], sourceFiles: file });
      await rule('ldsp.saw_order.sawn', 'sawn');
      await printed(1, 2, 3, 4, 5);
      expect(await automation.sweep(WINDOW)).toMatchObject({ candidates: 1, moved: 0, skipped: 0 });
      expect(await cardOf(orderId)).toMatchObject({ stage: 'to_saw' });
      await rule('ldsp.saw_order.label_printed', 'sawn');
      expect(await automation.sweep(WINDOW)).toMatchObject({ moved: 1 });
    });

    it('a rule never takes a card back, never jumps over a stage and never goes to a stage the order does not need', async () => {
      const pc = await agent('bazis2');
      const ahead = await put(pc, '4003', 1, F1, undefined, known);
      await move(ahead, 'sawn');
      await move(ahead, 'edged');
      const back = await rule('ldsp.saw_order.sawn', 'sawn', { priority: 1 });
      const jump = await rule('ldsp.saw_order.sawn', 'done', { priority: 2 });
      await printed(1, 3, 4);
      expect(await automation.sweep(WINDOW)).toMatchObject({ moved: 0, skipped: 2 });
      expect(await cardOf(ahead)).toMatchObject({ stage: 'edged' });
      expect(await runs()).toEqual([
        { rule: back, outcome: 'skipped', reason: 'already_there_or_further' },
        { rule: jump, outcome: 'skipped', reason: 'not_next_stage' },
      ]);
      expect(await scalar(`SELECT count(*) AS n FROM audit_log WHERE event = 'status_automation.rule_skipped'`)).toBe(2);
      expect(await scalar(`SELECT count(*) AS n FROM ldsp_board_moves WHERE origin = 'automation'`)).toBe(0);

      await q(`TRUNCATE ldsp_board_rule_runs, status_automation_rules`);
      await q(`UPDATE bazis_saw_orders SET totals = totals || '{"edgeLengthM": 0}'::jsonb`);
      await move(ahead, 'sawn', { confirmComposition: true });
      const unneeded = await rule('ldsp.saw_order.sawn', 'edged');
      expect(await automation.sweep(WINDOW)).toMatchObject({ moved: 0, skipped: 1 });
      expect(await runs()).toEqual([{ rule: unneeded, outcome: 'skipped', reason: 'stage_not_needed' }]);
    });

    it('a composition changed after a mark: the rule waits until a person confirms it, then moves the card', async () => {
      const pc = await agent('bazis2');
      const orderId = await put(pc, '4004', 1, F1, undefined, known);
      await move(orderId, 'sawn');
      await move(orderId, 'to_saw');
      await put(pc, '4004', 2, F2, undefined, known);
      expect(await cardOf(orderId)).toMatchObject({ stage: 'to_saw', compositionChanged: true });
      await rule('ldsp.saw_order.sawn', 'sawn');
      await printed(1, 3, 4);
      expect(await automation.sweep(WINDOW)).toMatchObject({ candidates: 1, moved: 0, skipped: 0 });
      expect(await runs()).toEqual([]);
      await move(orderId, 'to_saw', { confirmComposition: true });
      expect(await automation.sweep(WINDOW)).toMatchObject({ moved: 1 });
      expect(await cardOf(orderId)).toMatchObject({ stage: 'sawn', compositionChanged: false });
    });

    it('a rule that worked on an order does not work again on the order it was merged into', async () => {
      const pc = await agent('bazis2');
      const copy = await put(pc, '4006', 1, F1, undefined, known);
      const ruleId = await rule('ldsp.saw_order.sawn', 'sawn');
      await printed(1, 3, 4);
      expect(await automation.sweep(WINDOW)).toMatchObject({ moved: 1 });
      await move(copy, 'to_saw'); // a person takes the card back
      // The same production under another order (the same cutting file), and the first one merged into it.
      const original = await put(pc, '4007', 1, F1, undefined, known);
      await q(`UPDATE bazis_saw_orders SET merged_into_order_id = $2, merged_at = now() WHERE bazis_saw_order_id = $1`, [copy, original]);
      expect(await cardOf(original)).toMatchObject({ stage: 'to_saw', version: 2 });
      await printed(4);
      expect(await automation.sweep(WINDOW)).toMatchObject({ candidates: 0, moved: 0 });
      expect(await cardOf(original)).toMatchObject({ stage: 'to_saw' });
      expect(await runs()).toEqual([{ rule: ruleId, outcome: 'moved', reason: null }]);
      expect(await scalar(`SELECT count(*) AS n FROM ldsp_board_moves WHERE origin = 'automation'`)).toBe(1);
      // Without the merge the second order is the rule's own business.
      await q(`UPDATE bazis_saw_orders SET merged_into_order_id = NULL, merged_at = NULL WHERE bazis_saw_order_id = $1`, [copy]);
      expect(await automation.sweep(WINDOW)).toMatchObject({ candidates: 1, moved: 1 });
    });

    it('orders that are not ready never keep a later ready order from being moved, page after page', async () => {
      const pc = await agent('bazis2');
      const other = (digit: string) => ({ materials: [oak], sourceFiles: [{ relativePath: 'Дуб/a.xbir', sha256: H(digit) }], parts });
      const waiting = [await put(pc, '4010', 1, F1, undefined, other('b')), await put(pc, '4011', 1, F1, undefined, other('c'))];
      const ready = await put(pc, '4012', 1, F1, undefined, known);
      await rule('ldsp.saw_order.sawn', 'sawn');
      await q(`INSERT INTO label_print_events (station_id, event_type, label_no, reprint_no, xbir_sha256) VALUES (1, 'label_printed', 1, 0, $1), (1, 'label_printed', 1, 0, $2)`, [H('b'), H('c')]);
      await printed(1, 3, 4);
      automation.pageSize = 1;
      try {
        expect(await automation.sweep(WINDOW)).toMatchObject({ candidates: 3, moved: 1 });
      } finally {
        automation.pageSize = 500;
      }
      expect(await cardOf(ready)).toMatchObject({ stage: 'sawn' });
      for (const orderId of waiting) expect(await cardOf(orderId)).toMatchObject({ stage: 'to_saw' });
    });

    it('labels older than the window are left to the full sweep; the timer step does nothing while the engine is off', async () => {
      const pc = await agent('bazis2');
      const orderId = await put(pc, '4005', 1, F1, undefined, known);
      await rule('ldsp.saw_order.sawn', 'sawn');
      await printed(1, 3, 4);
      await q(`UPDATE label_print_events SET received_at = now() - interval '3 hours'`);
      expect(await automation.sweep(10)).toMatchObject({ candidates: 0, moved: 0 });
      const before = process.env.BACKEND_STATUS_AUTOMATION;
      try {
        process.env.BACKEND_STATUS_AUTOMATION = 'false';
        await automation.tick();
        expect(await cardOf(orderId)).toMatchObject({ stage: 'to_saw' });
        process.env.BACKEND_STATUS_AUTOMATION = 'true';
        await automation.tick(); // the first step after a start is a full sweep
        expect(await cardOf(orderId)).toMatchObject({ stage: 'sawn' });
      } finally {
        if (before === undefined) delete process.env.BACKEND_STATUS_AUTOMATION; else process.env.BACKEND_STATUS_AUTOMATION = before;
      }
    });
  });
});
