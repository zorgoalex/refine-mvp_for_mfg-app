import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError } from '../../common/errors/api-error';
import type { DatabaseService } from '../../database/database.service';
import { PgLabelPrintSawOrdersRepository } from './adapters/pg-label-print-saw-orders-repository';
import { LabelPrintSawOrdersController, parseSawOrderIds } from './http/label-print-saw-orders.controller';
import type { LabelPrintRuntimeConfigService } from './label-print-runtime-config.service';

const databaseUrl = process.env.TEST_DATABASE_URL;
const sha = (seed: string) => seed.repeat(64).slice(0, 64);

describe('parseSawOrderIds', () => {
  it('takes a comma list of ids, a page at most, without repeats', () => {
    expect(parseSawOrderIds('3, 1,3')).toEqual([3, 1]);
    for (const bad of [undefined, '', '1,,2', '0', '-1', '1.5', 'a', Array.from({ length: 101 }, (_, index) => index + 1).join(',')]) {
      expect(() => parseSawOrderIds(bad)).toThrow(ApiError);
    }
    expect(parseSawOrderIds(Array.from({ length: 100 }, (_, index) => index + 1).join(','))).toHaveLength(100);
  });
});

describe.skipIf(!databaseUrl)('«Распилено» of saw orders from label prints (PostgreSQL, isolated schema, the view of migration 320)', () => {
  const schema = `e2e_label_saw_${randomUUID().replaceAll('-', '')}`;
  let pool: Pool;
  let client: PoolClient;
  let api: LabelPrintSawOrdersController;
  let enabled = true;
  const q = <T extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []) => client.query<T>(text, params);
  let seq = 0;
  /** A «бирка напечатана» event as the intake stores it. */
  const printed = async (at: string, extra: { folder?: string; label?: number; hash?: string | null; reprint?: number; type?: string } = {}) => {
    seq += 1;
    const eventId = `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
    await q(`INSERT INTO label_print_events(station_id, event_id, event_type, occurred_at, payload, order_folder, map_folder, label_no, reprint_no, xbir_sha256)
             VALUES (1, $1, $2, $3, $4, $5, 'ЛДСП-3', $6, $7, $8)`,
    [eventId, extra.type ?? 'label_printed', at, JSON.stringify({ part: { partName: 'Фронтальная', position: 'п.01', length: 60, width: 1014, thickness: 16, sheetNo: 1, mapNo: 1 } }),
      extra.folder ?? '1791-3', extra.label ?? 1, extra.reprint ?? 0, extra.hash === undefined ? sha('a') : extra.hash]);
    return eventId;
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    pool.on('connect', (connection) => { void connection.query(`SET search_path="${schema}",public`); });
    client = await pool.connect();
    await q(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await q(`SET search_path="${schema}",public`);
    // The columns of the saw orders this module reads, and the events of label printing; nothing live is touched.
    await q(`CREATE TABLE bazis_saw_orders(bazis_saw_order_id bigint PRIMARY KEY, version integer NOT NULL DEFAULT 1, merged_into_order_id bigint NULL,
        number_prefix text NOT NULL DEFAULT '', number_value bigint NULL);
      CREATE TABLE bazis_saw_order_sources(bazis_saw_order_source_id bigint PRIMARY KEY, bazis_saw_order_id bigint NOT NULL, order_key text NOT NULL,
        replaced_by_source_id bigint NULL, role text NOT NULL DEFAULT 'intake', copy_state text NULL);
      CREATE TABLE bazis_saw_order_materials(bazis_saw_order_id bigint NOT NULL, material_key text NOT NULL, name text, piece_count integer,
        is_active boolean NOT NULL DEFAULT true, UNIQUE(bazis_saw_order_id, material_key));
      CREATE TABLE bazis_saw_order_source_files(bazis_saw_order_source_id bigint NOT NULL, relative_path text NOT NULL, sha256 text NOT NULL,
        material_key text NULL, part_labels integer[] NULL, PRIMARY KEY(bazis_saw_order_source_id, relative_path));
      CREATE TABLE label_print_stations(station_id bigint PRIMARY KEY, code text NOT NULL, title text NOT NULL);
      CREATE TABLE label_print_events(station_id bigint NOT NULL, event_id uuid NOT NULL, event_type text NOT NULL, occurred_at timestamptz NOT NULL,
        payload jsonb NOT NULL, order_folder text, map_folder text, label_no integer, part_guid uuid, reprint_no integer, xbir_sha256 text,
        PRIMARY KEY(station_id, event_id));
      CREATE TABLE bazis_cut_sets(bazis_cut_set_id bigint PRIMARY KEY, name varchar(200) NOT NULL);
      INSERT INTO label_print_stations VALUES (1, 'KS828D-01', 'Пильный центр');`);
    // The contract view exactly as migration 320 creates it, and the index of migration 307 (rerun-safe).
    const migration320 = (await readFile(new URL('../../../db/migrations/320_bazis_saw_cutting_files_in_force.sql', import.meta.url), 'utf8')).replaceAll('public.', '');
    const view = /CREATE OR REPLACE VIEW bazis_saw_order_cutting_files AS[\s\S]*?;/.exec(migration320.replace(/--.*$/gm, ''));
    expect(view).not.toBeNull();
    await q(view![0]);
    const migration307 = (await readFile(new URL('../../../db/migrations/307_label_print_events_xbir_index.sql', import.meta.url), 'utf8')).replaceAll('public.', '');
    await q(migration307);
    await q(`SET search_path="${schema}",public`);
    await q(migration307);
    await q(`SET search_path="${schema}",public`);

    // Order 10: an original and a workshop copy (the same file), a second cutting that is not in force, a replaced source.
    // Order 11: another order with the same folder name on another computer. Order 12: merged away.
    await q(`INSERT INTO bazis_saw_orders VALUES (10, 7, NULL), (11, 2, NULL), (12, 1, 10);
      INSERT INTO bazis_saw_order_sources VALUES (100, 10, '1791-3', NULL), (101, 10, '1791-3 копия', NULL), (102, 10, 'старое имя', 100), (110, 11, '1791-3', NULL);
      INSERT INTO bazis_saw_order_materials VALUES (10, 'ЛДСП-3', 'ЛДСП Дуб', 3, true), (10, 'ЛДСП-3/старый', 'ЛДСП Дуб (старый)', 5, false),
        (10, 'ХДФ', 'ХДФ белый', 2, true), (11, 'МДФ', 'МДФ', 4, true);
      INSERT INTO bazis_saw_order_source_files VALUES (100, 'ЛДСП-3/map.xbir', '${sha('a')}', 'ЛДСП-3'), (101, 'ЛДСП-3/map.xbir', '${sha('a')}', 'ЛДСП-3'),
        (100, 'ЛДСП-3/old.xbir', '${sha('b')}', 'ЛДСП-3/старый'), (100, 'ХДФ/map.xbir', '${sha('c')}', 'ХДФ'), (100, 'прочее/x.xbir', '${sha('d')}', NULL),
        (102, 'ЛДСП-3/gone.xbir', '${sha('e')}', 'ЛДСП-3'), (110, 'МДФ/map.xbir', '${sha('f')}', 'МДФ');`);

    const database = {
      isConfigured: true,
      query: <T extends QueryResultRow = QueryResultRow>(text: string, params: readonly unknown[] = []) => pool.query<T>(text, [...params]),
      transaction: async <T>(handler: (tx: unknown) => Promise<T>, options: { isolation?: string } = {}) => {
        const connection = await pool.connect();
        try {
          await connection.query(`SET search_path="${schema}",public`);
          await connection.query(`BEGIN ISOLATION LEVEL ${options.isolation ?? 'read committed'}`);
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
    api = new LabelPrintSawOrdersController(new PgLabelPrintSawOrdersRepository(database),
      { get: () => ({ enabled }) } as unknown as LabelPrintRuntimeConfigService);
  });

  afterAll(async () => {
    await q(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    client.release();
    await pool.end();
  });

  it('answers 0 of Y before anything is printed; merged and unknown orders are left out', async () => {
    const { marks } = await api.marks('10,11,12,999');
    expect(marks).toEqual([
      { orderId: 10, orderVersion: 7, pieceCount: 5, printedCount: 0, exact: true, lastPrintedAt: null },
      { orderId: 11, orderVersion: 2, pieceCount: 4, printedCount: 0, exact: true, lastPrintedAt: null },
    ]);
    const card = await api.prints('10');
    expect(card).toMatchObject({ orderId: 10, orderVersion: 7, pieceCount: 5, printedCount: 0, truncated: false, prints: [] });
  });

  it('counts a piece once whatever the number of prints, and only prints of a file of the order in force', async () => {
    const first = await printed('2026-12-06T05:00:00Z', { label: 1 });
    await printed('2026-12-06T05:01:00Z', { label: 1, reprint: 1 }); // reprint of the same piece
    await printed('2026-12-06T05:02:00Z', { label: 2 });
    await printed('2026-12-06T05:03:00Z', { label: 4 }); // above the number of pieces: offcut labels share the row of numbers
    await printed('2026-12-06T05:04:00Z', { label: 1, hash: sha('c') }); // label 1 of another material: another piece
    await printed('2026-12-06T05:05:00Z', { label: 1, hash: sha('b') }); // a cutting that is not in force
    await printed('2026-12-06T05:06:00Z', { label: 1, hash: sha('d') }); // a file of no material: unknown to the view
    await printed('2026-12-06T05:07:00Z', { label: 2, hash: sha('9') }); // the folder of the order, an unknown file
    await printed('2026-12-06T05:08:00Z', { label: 3, hash: null }); // no hash
    await printed('2026-12-06T05:09:00Z', { label: 3, hash: sha('e') }); // a file of a replaced source only
    await printed('2026-12-06T05:10:00Z', { label: 1, hash: sha('f') }); // the same folder name, a file of order 11
    await printed('2026-12-06T05:11:00Z', { label: 3, type: 'label_opened_not_printed' }); // opened, not printed
    await printed('2026-12-06T05:12:00Z', { label: 3, folder: 'другой заказ', hash: sha('8') }); // nothing of ours

    const { marks } = await api.marks('10,11');
    expect(marks).toEqual([
      { orderId: 10, orderVersion: 7, pieceCount: 5, printedCount: 4, exact: false, lastPrintedAt: '2026-12-06T05:04:00.000Z' },
      { orderId: 11, orderVersion: 2, pieceCount: 4, printedCount: 1, exact: false, lastPrintedAt: '2026-12-06T05:10:00.000Z' },
    ]);

    // The label numbers of the parts arrive (migration 309): label 4 of «ЛДСП-3» is an offcut and is not counted. The
    // copy of the file has no numbers yet — the view takes them from the source that has. «ХДФ» is still unknown.
    await q(`UPDATE bazis_saw_order_source_files SET part_labels = '{1,2,3}' WHERE bazis_saw_order_source_id = 100 AND sha256 = $1`, [sha('a')]);
    expect((await api.marks('10')).marks).toEqual([
      { orderId: 10, orderVersion: 7, pieceCount: 5, printedCount: 3, exact: false, lastPrintedAt: '2026-12-06T05:04:00.000Z' },
    ]);
    // Every printed file of the order has its numbers: the number is exact. An empty list means «unknown».
    await q(`UPDATE bazis_saw_order_source_files SET part_labels = '{1,2}' WHERE sha256 = $1`, [sha('c')]);
    expect((await api.marks('10')).marks[0]).toMatchObject({ printedCount: 3, exact: true });
    // Fewer numbers than pieces («ЛДСП-3» has 3): the list is not all of the parts, a label outside it may be a part —
    // nothing is filtered by it and the number is not exact.
    await q(`UPDATE bazis_saw_order_source_files SET part_labels = '{1,2}' WHERE bazis_saw_order_source_id = 100 AND sha256 = $1`, [sha('a')]);
    expect((await api.marks('10')).marks[0]).toMatchObject({ printedCount: 4, exact: false });
    await q(`UPDATE bazis_saw_order_source_files SET part_labels = '{1,2,3}' WHERE bazis_saw_order_source_id = 100 AND sha256 = $1`, [sha('a')]);
    expect((await api.marks('10')).marks[0]).toMatchObject({ printedCount: 3, exact: true });
    await q(`UPDATE bazis_saw_order_source_files SET part_labels = '{}' WHERE sha256 = $1`, [sha('c')]);
    expect((await api.marks('10')).marks[0]).toMatchObject({ printedCount: 3, exact: false });
    // Back to unknown numbers for the tests below: they describe the count without them.
    await q('UPDATE bazis_saw_order_source_files SET part_labels = NULL');
    expect((await api.marks('10')).marks[0]).toMatchObject({ printedCount: 4, exact: false });

    const card = await api.prints('10');
    expect(card).toMatchObject({ orderId: 10, orderVersion: 7, pieceCount: 5, printedCount: 4, truncated: false });
    expect(card.prints.map((print) => [String(print.occurredAt).slice(14, 16), print.kind, print.materialKey, print.labelNo])).toEqual([
      ['00', 'counted', 'ЛДСП-3', 1], ['01', 'counted', 'ЛДСП-3', 1], ['02', 'counted', 'ЛДСП-3', 2], ['03', 'counted', 'ЛДСП-3', 4],
      ['04', 'counted', 'ХДФ', 1], ['05', 'other_cutting', 'ЛДСП-3/старый', 1], ['06', 'other_version', null, 1],
      ['07', 'other_version', null, 2], ['08', 'unconfirmed', null, 3], ['09', 'other_version', null, 3],
    ]);
    expect(card.prints[0]).toMatchObject({
      eventId: first, stationCode: 'KS828D-01', occurredAt: '2026-12-06T05:00:00.000Z', materialName: 'ЛДСП Дуб', reprintNo: 0,
      partName: 'Фронтальная', position: 'п.01', length: 60, width: 1014, thickness: 16, sheetNo: 1, mapNo: 1, orderFolder: '1791-3',
    });

    // Order 11 shares the folder name: its own file is counted, the prints of order 10 are not shown in it,
    // the prints that only name the folder are shown in both as «другая версия» / «не подтверждено».
    const other = await api.prints('11');
    expect(other.prints.map((print) => [String(print.occurredAt).slice(14, 16), print.kind])).toEqual([
      ['06', 'other_version'], ['07', 'other_version'], ['08', 'unconfirmed'], ['09', 'other_version'], ['10', 'counted'],
    ]);
  });

  it('follows the cutting in force: after the choice changes the same prints count for the other cutting', async () => {
    await q(`UPDATE bazis_saw_order_materials SET is_active = (material_key = 'ЛДСП-3/старый') WHERE bazis_saw_order_id = 10 AND material_key LIKE 'ЛДСП-3%'`);
    await q(`UPDATE bazis_saw_orders SET version = 8 WHERE bazis_saw_order_id = 10`);
    const card = await api.prints('10');
    expect(card).toMatchObject({ orderVersion: 8, pieceCount: 7, printedCount: 2 });
    expect(card.prints.filter((print) => print.kind === 'counted').map((print) => [print.materialKey, print.labelNo])).toEqual([['ХДФ', 1], ['ЛДСП-3/старый', 1]]);
  });

  it('never shows more sawn pieces than the order has: offcut labels are numbered in the same row', async () => {
    for (const label of [2, 3, 4, 5, 6]) await printed(`2026-12-06T06:0${label}:00Z`, { label, hash: sha('f') });
    const { marks } = await api.marks('11');
    expect(marks[0]).toMatchObject({ pieceCount: 4, printedCount: 4, lastPrintedAt: '2026-12-06T06:06:00.000Z' });
    expect((await api.prints('11')).prints.filter((print) => print.kind === 'counted')).toHaveLength(6);
  });

  it('carries 5000 prints at most and says so; the numbers are still counted over all of them', async () => {
    // One label reprinted 5000 times before the label of another material of order 10 is printed for the first time.
    await q(`INSERT INTO label_print_events(station_id, event_id, event_type, occurred_at, payload, order_folder, map_folder, label_no, reprint_no, xbir_sha256)
             SELECT 1, gen_random_uuid(), 'label_printed', timestamptz '2026-12-07T00:00:00Z' + make_interval(secs => n), '{}'::jsonb, '1791-3', 'ХДФ', 1, n, $1
               FROM generate_series(1, 5000) AS n`, [sha('c')]);
    await printed('2026-12-08T00:00:00Z', { label: 2, hash: sha('c') });
    const card = await api.prints('10');
    expect(card.truncated).toBe(true);
    expect(card.prints).toHaveLength(5000);
    expect(card.prints.some((print) => print.materialKey === 'ХДФ' && print.labelNo === 2)).toBe(false);
    // «ХДФ» 1 and 2, «ЛДСП-3/старый» 1: the piece whose print was cut off is counted.
    expect(card).toMatchObject({ pieceCount: 7, printedCount: 3, lastPrintedAt: '2026-12-08T00:00:00.000Z' });
    }, 60_000);

  it('refuses an unknown or merged order and answers 503 while the section is off', async () => {
    const code = (promise: Promise<unknown>) => promise.then(() => 'ok', (error: unknown) => (error instanceof ApiError ? error.code : String(error)));
    expect(await code(api.prints('999'))).toBe('NOT_FOUND');
    expect(await code(api.prints('12'))).toBe('NOT_FOUND');
    expect(await code(api.prints('abc'))).toBe('NOT_FOUND');
    enabled = false;
    expect(await code(api.marks('10'))).toBe('LABEL_PRINT_DISABLED');
    expect(await code(api.prints('10'))).toBe('LABEL_PRINT_DISABLED');
    enabled = true;
  });

  it('journal links: the saw order of the file, else of the only folder of that name; the only set of the series «БР»; the check of the file', async () => {
    await q(`INSERT INTO bazis_cut_sets VALUES (5, 'БР-137'), (6, ' бр-140 '), (7, 'БР-141'), (8, 'БР-141'), (9, 'БР-15')`);
    await q(`INSERT INTO bazis_saw_orders VALUES (20, 1, NULL), (21, 1, 20), (22, 1, NULL), (23, 1, NULL);
      INSERT INTO bazis_saw_order_sources VALUES (200, 20, 'БР-137-МДФ', NULL), (210, 21, 'Кухня-merged', NULL), (220, 22, 'общий-A', NULL),
        (230, 23, 'общий-B', NULL);
      INSERT INTO bazis_saw_order_materials VALUES (22, 'ЛДСП', 'ЛДСП', 1, true), (23, 'ЛДСП', 'ЛДСП', 1, true);
      INSERT INTO bazis_saw_order_source_files VALUES (220, 'x.xbir', '${sha('6')}', 'ЛДСП'), (230, 'x.xbir', '${sha('6')}', 'ЛДСП')`);
    const ids = {
      byHash: await printed('2026-12-07T05:00:00Z', { hash: sha('f') }), // folder «1791-3» of two orders, file of order 11
      byFolderAmbiguous: await printed('2026-12-07T05:01:00Z', { hash: null }), // «1791-3»: orders 10 and 11 — no link
      byCopyFolder: await printed('2026-12-07T05:02:00Z', { folder: '1791-3 копия', hash: sha('7') }), // the copy of order 10
      replaced: await printed('2026-12-07T05:03:00Z', { folder: 'старое имя', hash: null }), // a replaced source only
      merged: await printed('2026-12-07T05:04:00Z', { folder: 'Кухня-merged', hash: null, type: 'label_opened_not_printed' }),
      cutSet: await printed('2026-12-07T05:05:00Z', { folder: 'БР-137-МДФ', hash: null }),
      cutSetZero: await printed('2026-12-07T05:06:00Z', { folder: 'бр 0140 ХДФ', hash: null }),
      cutSetTwins: await printed('2026-12-07T05:07:00Z', { folder: 'БР-141-ХДФ', hash: null }),
      notSeries: await printed('2026-12-07T05:08:00Z', { folder: '137-МДФ', hash: null }),
      longer: await printed('2026-12-07T05:09:00Z', { folder: 'БР-1370', hash: null }),
      // The file is of orders 22 and 23, the folder name is of order 20 only: the file decides — no link.
      sharedFile: await printed('2026-12-07T05:10:00Z', { folder: 'БР-137-МДФ', hash: sha('6') }),
      // A file of no order in a folder of no order: the set of the folder, else nothing.
      cutSetHashed: await printed('2026-12-07T05:11:00Z', { folder: 'бр 0140 ХДФ', hash: sha('1') }),
      noOrder: await printed('2026-12-07T05:12:00Z', { folder: 'нигде', hash: sha('2') }),
    };
    const repository = new PgLabelPrintSawOrdersRepository({ query: (text: string, params: unknown[]) => pool.query(text, params) } as unknown as DatabaseService);
    const keys = Object.values(ids).map((eventId) => ({ stationId: 1, eventId }));
    const links = new Map((await repository.journalLinks(keys, { sawOrders: true, cutSets: true })).map((link) => [link.eventId, link]));
    const of = (eventId: string) => [links.get(eventId)?.sawOrderId, links.get(eventId)?.cutSet?.name ?? null];
    expect(of(ids.byHash)).toEqual([11, null]);
    expect(of(ids.byFolderAmbiguous)).toEqual([null, null]);
    expect(of(ids.byCopyFolder)).toEqual([10, null]);
    expect(of(ids.replaced)).toEqual([null, null]);
    expect(of(ids.merged)).toEqual([20, null]);
    expect(of(ids.cutSet)).toEqual([20, 'БР-137']);
    expect(of(ids.cutSetZero)).toEqual([null, ' бр-140 ']);
    expect(of(ids.cutSetTwins)).toEqual([null, null]);
    expect(of(ids.notSeries)).toEqual([null, null]);
    expect(of(ids.longer)).toEqual([null, null]);
    expect(of(ids.sharedFile)).toEqual([null, 'БР-137']);
    // The check of the cutting file of a printed label.
    const check = (eventId: string) => links.get(eventId)?.xbirCheck;
    expect(check(ids.byHash)).toEqual({ state: 'matched', orders: 1, active: true });
    expect(check(ids.sharedFile)).toEqual({ state: 'matched', orders: 2, active: true });
    expect(check(ids.byCopyFolder)).toEqual({ state: 'mismatch' });
    expect(check(ids.byFolderAmbiguous)).toEqual({ state: 'no_file' });
    expect(check(ids.cutSet)).toEqual({ state: 'no_file' });
    expect(check(ids.cutSetHashed)).toEqual({ state: 'cut_set', setName: 'бр-140' });
    expect(check(ids.noOrder)).toEqual({ state: 'no_order' });
    expect(check(ids.merged)).toBeNull();
    // Only the links the reader may open are given; the check is for every reader of the journal.
    const sawOnly = await repository.journalLinks(keys, { sawOrders: true, cutSets: false });
    expect(sawOnly.every((link) => link.cutSet === null)).toBe(true);
    expect(sawOnly.find((link) => link.eventId === ids.cutSet)?.sawOrderId).toBe(20);
    const cutOnly = await repository.journalLinks(keys, { sawOrders: false, cutSets: true });
    expect(cutOnly.every((link) => link.sawOrderId === null)).toBe(true);
    const none = await repository.journalLinks(keys, { sawOrders: false, cutSets: false });
    expect(none.every((link) => link.sawOrderId === null && link.cutSet === null)).toBe(true);
    expect(none.find((link) => link.eventId === ids.byHash)?.xbirCheck).toEqual({ state: 'matched', orders: 1, active: true });
    expect(none.find((link) => link.eventId === ids.cutSetHashed)?.xbirCheck).toEqual({ state: 'cut_set', setName: 'бр-140' });
    expect(await repository.journalLinks([], { sawOrders: true, cutSets: true })).toEqual([]);

    // The labels of a set with no saw order at all, whatever the spelling of its folders; a reprint is one label.
    await q(`INSERT INTO bazis_cut_sets VALUES (11, 'БР-16'), (12, 'БР-17'), (13, 'БР-18'), (14, 'БР-19'), (15, 'Кухня')`);
    await printed('2026-12-08T04:59:59Z', { folder: 'бр', hash: null, label: 9 }); // no number: no set
    await printed('2026-12-08T05:00:00Z', { folder: 'БР-16-ХДФ', hash: null, label: 1 });
    await printed('2026-12-08T05:01:00Z', { folder: 'бр 016 ХДФ', hash: sha('3'), label: 2 });
    await printed('2026-12-08T05:02:00Z', { folder: 'Б-Р-16-ХДФ', hash: null, label: 3 }); // the journal's spelling rule
    await printed('2026-12-08T05:05:00Z', { folder: 'БР-160-ХДФ', hash: null, label: 6 }); // another set
    await printed('2026-12-08T05:06:00Z', { folder: 'БР-16-ХДФ', hash: null, type: 'label_opened_not_printed', label: 7 });
    await printed('2026-12-08T05:07:00Z', { folder: 'БР-16-ХДФ', hash: null, label: 1, reprint: 1 });
    const labelsOf = async (setId: number, limit = 100) => (await repository.cutSetLabels(setId, limit))?.map((row) => row.labelNo) ?? null;
    expect(await labelsOf(11)).toEqual([2, 3, 1]);
    expect((await repository.cutSetLabels(11, 100))?.[2]).toMatchObject({ orderFolder: 'БР-16-ХДФ', mapFolder: 'ЛДСП-3', position: 'п.01', thickness: 16,
      occurredAt: '2026-12-08T05:07:00.000Z' });
    expect(await labelsOf(11, 1)).toEqual([2, 3]);
    // Any saw order of the set — none of its labels count: a folder of it is a source of an order (even replaced) …
    await printed('2026-12-08T06:00:00Z', { folder: 'БР-17-ХДФ', hash: null, label: 1 });
    expect(await labelsOf(12)).toEqual([1]);
    // (the order's own number is another one; nothing was printed in its folder yet)
    await q(`INSERT INTO bazis_saw_orders VALUES (24, 1, NULL, 'бр', 99);
      INSERT INTO bazis_saw_order_sources VALUES (240, 24, 'Б-Р 17 МДФ', 241), (241, 24, 'Иное имя', NULL)`);
    expect(await labelsOf(12)).toEqual([]);
    // … a label of it was printed from a file of an order …
    await printed('2026-12-08T06:02:00Z', { folder: 'БР-18-ХДФ', hash: null, label: 1 });
    await printed('2026-12-08T06:03:00Z', { folder: 'БР-18-МДФ', hash: sha('6'), label: 2 });
    expect(await labelsOf(13)).toEqual([]);
    // … an order has its number.
    await q(`INSERT INTO bazis_saw_orders VALUES (25, 1, NULL, 'бр', 19)`);
    await printed('2026-12-08T06:04:00Z', { folder: 'БР-19-ХДФ', hash: null, label: 1 });
    expect(await labelsOf(14)).toEqual([]);
    expect(await labelsOf(7)).toEqual([]); // two sets of that name: neither has the labels
    expect(await labelsOf(15)).toEqual([]); // not a «БР-N» set
    expect(await labelsOf(999)).toBeNull();
  });
  it('an original that is not the main source does not count, even of the same parts: its prints are «недействующий раскрой»; a copy at the saw still counts', async () => {
    // Order 40: the main original (the freshest version), an older original of the same parts but another cutting and
    // a copy of the new workshop; one material of two pieces, a file of its own at each of them.
    await q(`INSERT INTO bazis_saw_orders VALUES (40, 1, NULL);
      INSERT INTO bazis_saw_order_sources VALUES (400, 40, '2001-Дуб', NULL, 'intake', NULL), (401, 40, '2001-Дуб', NULL, 'intake', 'same'),
        (402, 40, '2001-Дуб', NULL, 'workshop_copy', 'differs');
      INSERT INTO bazis_saw_order_materials VALUES (40, 'Дуб', 'ЛДСП Дуб', 2, true);
      INSERT INTO bazis_saw_order_source_files VALUES (400, 'Дуб/map.xbir', '${sha('p')}', 'Дуб'), (401, 'Дуб/map.xbir', '${sha('q')}', 'Дуб'),
        (402, 'Дуб/map.xbir', '${sha('r')}', 'Дуб');`);
    await printed('2026-12-16T05:00:00Z', { folder: '2001-Дуб', label: 1, hash: sha('q') });
    await printed('2026-12-16T05:01:00Z', { folder: '2001-Дуб', label: 2, hash: sha('r') });
    const card = await api.prints('40');
    expect(card).toMatchObject({ pieceCount: 2, printedCount: 1 });
    expect(card.prints.map((print) => [print.labelNo, print.kind])).toEqual([[1, 'other_cutting'], [2, 'counted']]);
  });
  it('one file at the main and at another original: in force, with the label numbers of whichever source has them', async () => {
    // Order 41: the main original stored the file without label numbers, the other original with them.
    await q(`INSERT INTO bazis_saw_orders VALUES (41, 1, NULL);
      INSERT INTO bazis_saw_order_sources VALUES (410, 41, '2002-Бук', NULL, 'intake', NULL), (411, 41, '2002-Бук', NULL, 'intake', 'same');
      INSERT INTO bazis_saw_order_materials VALUES (41, 'Бук', 'ЛДСП Бук', 2, true);
      INSERT INTO bazis_saw_order_source_files VALUES (410, 'Бук/map.xbir', '${sha('u')}', 'Бук', '{}'), (411, 'Бук/map.xbir', '${sha('u')}', 'Бук', '{1,2}');`);
    await printed('2026-12-16T06:00:00Z', { folder: '2002-Бук', label: 3, hash: sha('u') }); // an offcut
    expect(await api.prints('41')).toMatchObject({ pieceCount: 2, printedCount: 0 });
    await printed('2026-12-16T06:01:00Z', { folder: '2002-Бук', label: 1, hash: sha('u') });
    expect(await api.prints('41')).toMatchObject({ pieceCount: 2, printedCount: 1 });
  });
});
