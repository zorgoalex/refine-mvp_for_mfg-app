import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '../../common/errors/api-error';
import type { DatabaseService } from '../../database/database.service';
import type { RequestWithCurrentUser } from '../../permissions/current-user';
import { PgLabelPrintOrdersRepository } from './adapters/pg-label-print-orders-repository';
import { PgLabelPrintSawOrdersRepository } from './adapters/pg-label-print-saw-orders-repository';
import { LabelPrintOrdersController } from './http/label-print-orders.controller';
import type { LabelPrintRuntimeConfigService } from './label-print-runtime-config.service';

const databaseUrl = process.env.TEST_DATABASE_URL;
const sha = (seed: string) => seed.repeat(64).slice(0, 64);
const HOUR = 3_600_000;

describe.skipIf(!databaseUrl)('«Печать бирок → Заказы» (PostgreSQL, isolated schema, migrations 320 and 328)', () => {
  const schema = `e2e_label_orders_${randomUUID().replaceAll('-', '')}`;
  let pool: Pool;
  let client: PoolClient;
  let api: LabelPrintOrdersController;
  let enabled = true;
  const start = Date.now();
  const at = (hoursAgo: number) => new Date(start - hoursAgo * HOUR);
  const q = <T extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []) => client.query<T>(text, params);
  const reader = (...permissions: string[]) => ({ user: { id: '9', permissions: ['label_print.view', ...permissions] }, requestId: 'r' }) as unknown as RequestWithCurrentUser;
  const failure = (promise: Promise<unknown>) => promise.then(() => 'ok', (error: unknown) => (error instanceof ApiError ? error.code : String(error)));

  const print = (folder: string | null, map: string | null, label: number, hoursAgo: number, extra: { hash?: string | null; reprint?: number; type?: string; station?: number } = {}) =>
    q(`INSERT INTO label_print_events(station_id, event_id, event_type, occurred_at, payload, order_folder, map_folder, label_no, reprint_no, xbir_sha256)
       VALUES ($1, gen_random_uuid(), $2, $3, $4, $5, $6, $7, $8, $9)`,
    [extra.station ?? 1, extra.type ?? 'label_printed', at(hoursAgo), JSON.stringify({ part: { partName: `Деталь ${label}`, position: `п.${label}`, length: 60, width: 10, thickness: 16 } }),
      folder, map, label, extra.reprint ?? 0, extra.hash === undefined ? sha('a') : extra.hash]);
  const snapshot = (folder: string, hoursAgo: number, maps: Record<string, number[] | null>, extra: { station?: number; hash?: string; ambiguous?: boolean } = {}) =>
    q(`INSERT INTO label_print_xbir_reads(station_id, event_id, agent_id, payload_sha256, occurred_at, order_folder, ambiguous, maps)
       VALUES ($1, gen_random_uuid(), '00000000-0000-4000-8000-000000000001', $2, $3, $4, $5, $6)`,
    [extra.station ?? 1, sha('0'), at(hoursAgo), folder, extra.ambiguous ?? false, JSON.stringify(Object.entries(maps).map(([mapFolder, labelNos]) => ({
      mapFolder, xbir: labelNos ? { fileName: `${mapFolder}.xbir`, sha256: extra.hash ?? sha('a'), modifiedAt: null, labelNos } : null })))]);
  const list = async (query: Record<string, unknown> = {}, ...permissions: string[]) => api.list(query, reader(...permissions));
  const row = async (folder: string, ...permissions: string[]) => (await list({ q: folder }, ...permissions)).items.find((item) => item.orderFolder === folder)!;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    pool.on('connect', (connection) => { void connection.query(`SET search_path="${schema}",public; SET TIME ZONE 'Asia/Almaty'`); });
    client = await pool.connect();
    await q(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await q(`SET search_path="${schema}",public`);
    await q(`CREATE TABLE bazis_saw_orders(bazis_saw_order_id bigint PRIMARY KEY, version integer NOT NULL DEFAULT 1, merged_into_order_id bigint NULL);
      CREATE TABLE bazis_saw_order_sources(bazis_saw_order_source_id bigint PRIMARY KEY, bazis_saw_order_id bigint NOT NULL, order_key text NOT NULL,
        replaced_by_source_id bigint NULL, role text NOT NULL DEFAULT 'intake', copy_state text NULL);
      CREATE TABLE bazis_saw_order_materials(bazis_saw_order_id bigint NOT NULL, material_key text NOT NULL, name text, piece_count integer, is_active boolean NOT NULL DEFAULT true);
      CREATE TABLE bazis_saw_order_source_files(bazis_saw_order_source_id bigint NOT NULL, sha256 text NOT NULL, material_key text NULL, part_labels integer[] NULL);
      CREATE TABLE label_print_stations(station_id bigint PRIMARY KEY, code text NOT NULL, title text NOT NULL);
      CREATE TABLE label_print_agents(agent_id uuid PRIMARY KEY);
      CREATE TABLE label_print_events(station_id bigint NOT NULL, event_id uuid NOT NULL, event_type text NOT NULL, occurred_at timestamptz NOT NULL,
        payload jsonb NOT NULL, order_folder text, map_folder text, label_no integer, reprint_no integer, xbir_sha256 text, PRIMARY KEY(station_id, event_id));
      CREATE TABLE bazis_cut_sets(bazis_cut_set_id bigint PRIMARY KEY, name varchar(200) NOT NULL);
      INSERT INTO label_print_stations VALUES (1, 'S1', 'Пильный центр'), (2, 'S2', 'Второй станок');
      INSERT INTO label_print_agents VALUES ('00000000-0000-4000-8000-000000000001');
      INSERT INTO bazis_saw_orders VALUES (10, 1, NULL), (11, 1, NULL);
      INSERT INTO bazis_saw_order_sources VALUES (100, 10, '1811', NULL), (110, 11, '1900', NULL);
      INSERT INTO bazis_saw_order_materials VALUES (10, 'A', 'ЛДСП', 2, true), (11, 'A', 'ЛДСП', 2, true), (11, 'N', 'МДФ', 2, true);
      INSERT INTO bazis_saw_order_source_files VALUES (100, '${sha('b')}', 'A', '{1,3}'), (110, '${sha('c')}', 'A', '{1,2}'),
        (100, '${sha('d')}', 'A', '{1,2}'), (110, '${sha('d')}', 'N', NULL);
      INSERT INTO bazis_cut_sets VALUES (5, 'БР-146');`);
    const view = /CREATE OR REPLACE VIEW bazis_saw_order_cutting_files AS[\s\S]*?;/.exec(
      (await readFile(new URL('../../../db/migrations/320_bazis_saw_cutting_files_in_force.sql', import.meta.url), 'utf8')).replaceAll('public.', '').replace(/--.*$/gm, ''));
    await q(view![0]);
    await q((await readFile(new URL('../../../db/migrations/328_label_print_xbir_reads.sql', import.meta.url), 'utf8')).replaceAll('public.', ''));
    await q(`SET search_path="${schema}",public`);
    const database = {
      isConfigured: true,
      query: <T extends QueryResultRow = QueryResultRow>(text: string, params: readonly unknown[] = []) => pool.query<T>(text, [...params]),
      transaction: async <T>(handler: (tx: unknown) => Promise<T>, options: { isolation?: string } = {}) => {
        const connection = await pool.connect();
        try {
          await connection.query(`BEGIN ISOLATION LEVEL ${options.isolation ?? 'read committed'}`);
          const value = await handler({ query: (text: string, params: readonly unknown[] = []) => connection.query(text, [...params]) });
          await connection.query('COMMIT');
          return value;
        } catch (error) { await connection.query('ROLLBACK'); throw error; } finally { connection.release(); }
      },
    } as unknown as DatabaseService;
    api = new LabelPrintOrdersController(new PgLabelPrintOrdersRepository(database), new PgLabelPrintSawOrdersRepository(database),
      { get: () => ({ enabled }) } as unknown as LabelPrintRuntimeConfigService);
  });
  beforeEach(async () => { await q('TRUNCATE label_print_events, label_print_xbir_reads'); });
  afterAll(async () => {
    if (client) { await q(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); client.release(); }
    await pool?.end();
  });

  it('counts over the whole history, the period only chooses the folders', async () => {
    await snapshot('1811', 1, { A: [1, 2, 3], B: [1, 2], 'Без файла': null });
    await print('1811', 'A', 1, 24 * 50);
    await print('1811', 'A', 2, 2);
    await print('1811', 'A', 2, 1.5, { reprint: 1 });
    await print('1811', 'A', 77, 2); // not of the sheet
    await print('1811', null, 5, 2, { type: 'label_opened_not_printed' });
    await print('старый', 'A', 1, 24 * 50);
    await print(null, null, 1, 2, { type: 'label_opened_not_printed' });
    const answer = await list();
    expect(answer.items.map((item) => item.orderFolder)).toEqual(['1811']);
    expect(answer.items[0]).toMatchObject({ stationTitle: 'Пильный центр', state: 'active', labels: 5, printed: 2, percent: 40, mapsTotal: 2, mapsDone: 0, mapsStarted: 1,
      mapsNotStarted: 1, reprints: 1, openedNotPrinted: 1, firstPrintAt: at(24 * 50).toISOString(), lastPrintAt: at(1.5).toISOString() });
    expect(answer.counts).toMatchObject({ all: 1, active: 1, done: 0 });
  });

  it('the latest snapshot by its own time is in force, in whatever order they came', async () => {
    await print('1811', 'A', 1, 48);
    await snapshot('1811', 5, { A: [1] });
    await snapshot('1811', 9, { A: [1, 2, 3], B: [1] }); // delivered later, taken earlier
    expect(await row('1811')).toMatchObject({ state: 'done', labels: 1, printed: 1, percent: 100, mapsTotal: 1 });
  });

  it('a map finished before its folder was cleaned stays finished; an unfinished one and later prints do not count', async () => {
    await snapshot('1811', 20, { A: [1, 2], B: [1, 2] });
    await print('1811', 'A', 1, 60); await print('1811', 'A', 2, 60);
    await print('1811', 'B', 1, 60);
    await snapshot('1811', 10, {});
    await snapshot('1811', 9, { C: [1] });
    await print('1811', 'B', 2, 8); // after the sheet was gone: does not finish it
    expect(await row('1811')).toMatchObject({ state: 'active', labels: 3, printed: 2, percent: null, mapsTotal: 3, mapsDone: 1, mapsNotStarted: 1, mapsWithoutSummary: 1 });
    await print('1811', 'A', 3, 7); // the finished map is worked on again
    expect(await row('1811')).toMatchObject({ labels: 1, printed: 0, mapsWithoutSummary: 2 });
  });

  it('keeps folders of one name on two machines apart, orders them, filters by state and counts before the filter', async () => {
    await snapshot('X', 1, { A: [1] }); await print('X', 'A', 1, 3);
    await snapshot('X', 1, { A: [1, 2] }, { station: 2 }); await print('X', 'A', 1, 2, { station: 2 });
    await print('Y', 'A', 1, 48);
    const all = await list();
    expect(all.items.map((item) => [item.stationId, item.orderFolder, item.state])).toEqual([[2, 'X', 'active'], [1, 'X', 'done'], [1, 'Y', 'incomplete']]);
    const done = await list({ state: 'done' });
    expect(done).toMatchObject({ total: 1, counts: { all: 3, done: 1, active: 1, incomplete: 1 } });
    expect((await list({ unfinished: 'true' })).total).toBe(2);
    expect((await list({ unfinished: 'true', state: 'done' })).total).toBe(0);
    expect((await list({ stationId: '2' })).total).toBe(1);
    const second = await list({ page: '2', pageSize: '2' });
    expect([second.total, second.items.map((item) => item.orderFolder)]).toEqual([3, ['Y']]);
    expect((await list({ q: '%' })).total).toBe(0);
  });

  it('links a folder by its files, then by its name, only for a reader of those screens', async () => {
    await print('чужое имя', 'A', 1, 2, { hash: sha('b') });
    await print('1811', 'A', 1, 2, { hash: null });
    await print('смешанная', 'A', 1, 2, { hash: sha('b') }); await print('смешанная', 'B', 1, 2, { hash: sha('c') });
    await print('по снимку', 'A', 1, 2, { hash: null }); await snapshot('по снимку', 1, { A: [1] }, { hash: sha('c') });
    await print('БР-146-ХДФ', 'A', 1, 2, { hash: null });
    const both = ['bazis_saw_orders.view', 'cut.view'];
    expect((await row('чужое имя', ...both)).sawOrderId).toBe(10);
    expect((await row('1811', ...both)).sawOrderId).toBe(10);
    expect((await row('смешанная', ...both)).sawOrderId).toBeNull();
    expect((await row('по снимку', ...both)).sawOrderId).toBe(11);
    expect(await row('БР-146-ХДФ', ...both)).toMatchObject({ sawOrderId: null, cutSet: { cutSetId: 5, name: 'БР-146' } });
    expect(await row('БР-146-ХДФ', 'bazis_saw_orders.view')).toMatchObject({ cutSet: null });
    expect(await row('1811')).toMatchObject({ sawOrderId: null, cutSet: null });
  });

  it('a map cleaned long ago still says whose order the folder is: two orders give no link', async () => {
    await print('папка', 'A', 1, 30, { hash: null });
    await snapshot('папка', 40, { A: [1] }, { hash: sha('b') });
    await snapshot('папка', 1, { B: [1] }, { hash: sha('c') });
    expect((await row('папка', 'bazis_saw_orders.view')).sawOrderId).toBeNull();
  });

  it('a map named without a sheet: a print without a hash after the snapshot changes nothing, one with a hash waits for the next snapshot', async () => {
    await snapshot('1811', 5, { A: null });
    await print('1811', 'A', 1, 4, { hash: null });
    expect(await row('1811')).toMatchObject({ state: 'no_xbir', mapsWithoutFile: 1, mapsWithoutSummary: 0 });
    await print('1811', 'A', 2, 3);
    expect(await row('1811')).toMatchObject({ mapsWithoutFile: 0, mapsWithoutSummary: 1 });
  });

  it('a print from another file after the snapshot: the order is not finished until the next snapshot', async () => {
    await snapshot('1811', 10, { A: [1] }, { hash: sha('b') });
    await print('1811', 'A', 1, 12, { hash: sha('c') }); // before the snapshot: an earlier version of the sheet
    expect(await row('1811')).toMatchObject({ state: 'done' });
    await print('1811', 'A', 1, 5, { hash: sha('c') });
    expect(await row('1811')).toMatchObject({ state: 'active', percent: null, mapsDone: 0, mapsWithoutSummary: 1 });
    await print('1811', 'A', 1, 4.5, { hash: sha('b') }); // the first file again: the other one is still not known
    expect(await row('1811')).toMatchObject({ state: 'active', mapsDone: 0, mapsWithoutSummary: 1 });
    await snapshot('1811', 4, { A: [1, 2] }, { hash: sha('c') });
    expect(await row('1811')).toMatchObject({ state: 'active', labels: 2, printed: 1, percent: 50, mapsWithoutSummary: 0 });
  });

  it('a map replaced and removed between two snapshots is not finished by its earlier sheet', async () => {
    await snapshot('1811', 10, { A: [1], B: [1] }, { hash: sha('b') });
    await print('1811', 'A', 1, 9, { hash: sha('c') });
    await print('1811', 'B', 1, 9, { hash: sha('b') });
    await snapshot('1811', 8, {});
    expect(await row('1811')).toMatchObject({ state: 'active', percent: null, mapsTotal: 2, mapsDone: 1, mapsWithoutFile: 1 });
  });

  it('two folders of one name on the machine: never finished by itself, whatever snapshots come later', async () => {
    await snapshot('1811', 10, { A: [1], B: [1], N: [1, 2] });
    await print('1811', 'A', 1, 11); await print('1811', 'B', 1, 11); await print('1811', 'N', 1, 11); await print('1811', 'N', 2, 11);
    expect(await row('1811')).toMatchObject({ state: 'done', ambiguous: false });
    await snapshot('1811', 9, {}, { ambiguous: true });
    expect(await row('1811')).toMatchObject({ state: 'active', ambiguous: true, percent: null, mapsTotal: 3, mapsDone: 0, mapsWithoutSummary: 0 });
    await snapshot('1811', 8, { A: [1], C: [1, 2] }); // the only folder again; B is gone, C is new
    expect(await row('1811')).toMatchObject({ state: 'active', ambiguous: true, labels: 2, printed: 0, percent: null, mapsTotal: 4, mapsDone: 0, mapsNotStarted: 1 });
    await print('1811', 'C', 1, 7); await print('1811', 'C', 2, 7);
    expect(await row('1811')).toMatchObject({ state: 'active', ambiguous: true, mapsDone: 0 });
    const opened = await api.maps({ stationId: '1', orderFolder: '1811' });
    expect(opened.maps.map((map) => map.kind)).toEqual(['two_folders', 'two_folders', 'two_folders', 'two_folders']);
    expect(opened.maps.every((map) => map.labels === null && map.missingLabels.length === 0 && map.extraLabels.length === 0 && map.bazis === null)).toBe(true);
    // The same name on another machine is another order.
    await snapshot('1811', 10, { A: [1] }, { station: 2 }); await print('1811', 'A', 1, 11, { station: 2 });
    expect((await api.list({ q: '1811', stationId: '2' }, reader())).items[0]).toMatchObject({ state: 'done', ambiguous: false });
  });

  it('the labels of a folder that is gone do not finish the other one of its name', async () => {
    await snapshot('1811', 10, { A: [1, 3] }, { hash: sha('b') });
    await print('1811', 'A', 1, 9.5, { hash: sha('b') });
    await snapshot('1811', 8, { A: [1, 2] }, { hash: sha('c') }); // the first folder is gone
    await print('1811', 'A', 2, 7, { hash: sha('c') });
    expect(await row('1811')).toMatchObject({ state: 'done' }); // nothing tells of the second folder yet
    await snapshot('1811', 9, {}, { ambiguous: true }); // delivered late
    expect(await row('1811')).toMatchObject({ state: 'active', ambiguous: true, percent: null, mapsDone: 0 });
    await snapshot('1811', 6, {}); // the map is cleaned
    expect(await row('1811')).toMatchObject({ state: 'active', ambiguous: true, mapsDone: 0 });
  });

  it('cuts only the list of labels at 5000: the numbers are of all of them', async () => {
    await q(`INSERT INTO label_print_events (station_id, event_id, event_type, occurred_at, payload, order_folder, map_folder, label_no)
      SELECT 1, gen_random_uuid(), 'label_printed', $1, '{}', 'большая', CASE WHEN n > 4000 THEN 'B' ELSE 'A' END, n FROM generate_series(1, 6000) n`, [at(2)]);
    await snapshot('большая', 1, { A: [1, 2, 9000], B: [5999, 6000] });
    const answer = await api.maps({ stationId: '1', orderFolder: 'большая' });
    expect(answer).toMatchObject({ truncated: true });
    expect(answer.labels).toHaveLength(5000);
    const maps = Object.fromEntries(answer.maps.map((map) => [map.mapFolder, map]));
    expect(maps.A).toMatchObject({ labels: 3, printed: 2, missingLabels: [9000] });
    expect(maps.B).toMatchObject({ labels: 2, printed: 2, missingLabels: [] });
    expect(maps.B!.extraLabels).toHaveLength(1998);
  });

  it('opens an order: missing and extra labels, one row per label, the last sheet of a cleaned map', async () => {
    await snapshot('1811', 20, { Z: [1] }); await print('1811', 'Z', 1, 30);
    await snapshot('1811', 1, { A: [1, 2, 3], N: null });
    await print('1811', 'A', 1, 5); await print('1811', 'A', 1, 4, { reprint: 1 }); await print('1811', 'A', 9, 3);
    await print('1811', 'N', 1, 3, { hash: null });
    const answer = await api.maps({ stationId: '1', orderFolder: '1811' });
    const maps = Object.fromEntries(answer.maps.map((map) => [map.mapFolder, map]));
    expect(maps.A).toMatchObject({ kind: 'current', labels: 3, printed: 1, fileName: 'A.xbir', missingLabels: [2, 3], extraLabels: [9], reprints: 1, bazis: null });
    expect(maps.Z).toMatchObject({ kind: 'finished_removed', labels: 1, printed: 1, fileName: 'Z.xbir', missingLabels: [] });
    expect(maps.N).toMatchObject({ kind: 'no_file', labels: null, printed: 1, fileName: null, missingLabels: [], extraLabels: [] });
    const first = answer.labels.find((label) => label.mapFolder === 'A' && label.labelNo === 1)!;
    expect(first).toMatchObject({ prints: 2, firstPrintAt: at(5).toISOString(), lastPrintAt: at(4).toISOString(), partName: 'Деталь 1', length: 60 });
    expect(answer).toMatchObject({ truncated: false, snapshotAt: at(1).toISOString() });
    expect(answer.labels).toHaveLength(4);
  });

  it('estimates a map without a snapshot from the saw orders only when its file is certain', async () => {
    const estimate = async (folder: string) => (await api.maps({ stationId: '1', orderFolder: folder })).maps[0]!.bazis;
    // Label 2 is an offcut: it is in neither number.
    for (const label of [1, 2, 3]) await print('точно', 'A', label, 2, { hash: sha('b') });
    expect(await estimate('точно')).toEqual({ labels: 2, printed: 2 });
    await print('без хеша', 'A', 1, 2, { hash: sha('b') }); await print('без хеша', 'A', 3, 2, { hash: null });
    expect(await estimate('без хеша')).toBeNull();
    await print('два файла', 'A', 1, 2, { hash: sha('b') }); await print('два файла', 'A', 3, 2, { hash: sha('c') });
    expect(await estimate('два файла')).toBeNull();
    // The file is of two orders and one of them does not know its labels.
    await print('неполный', 'A', 1, 2, { hash: sha('d') });
    expect(await estimate('неполный')).toBeNull();
    await print('неизвестный', 'A', 1, 2, { hash: sha('9') });
    expect(await estimate('неизвестный')).toBeNull();
  });

  it('refuses wrong filters, an unknown folder and a switched-off section', async () => {
    for (const query of [{ dateFrom: '2026-02-30' }, { dateFrom: '2026-12-02', dateTo: '2026-12-01' }, { state: 'x' }, { tzOffset: '9999' }]) {
      expect(await failure(list(query))).toBe('VALIDATION_ERROR');
    }
    expect(await failure(api.maps({ stationId: '1', orderFolder: 'нет такой' }))).toBe('NOT_FOUND');
    expect(await failure(api.maps({ stationId: 'x', orderFolder: 'A' }))).toBe('VALIDATION_ERROR');
    enabled = false;
    try {
      expect(await failure(list())).toBe('LABEL_PRINT_DISABLED');
      expect(await failure(api.maps({ stationId: '1', orderFolder: 'A' }))).toBe('LABEL_PRINT_DISABLED');
    } finally { enabled = true; }
  });
});
