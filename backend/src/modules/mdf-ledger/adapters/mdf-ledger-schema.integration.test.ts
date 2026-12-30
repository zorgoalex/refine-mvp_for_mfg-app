import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { classifyMdfDetail, mdfBazisRowSql, mdfDetailSql, mdfPacketSql } from '../domain/mdf-ledger-classification';
import { PACKET_FIXTURES } from '../domain/mdf-ledger.test-helpers';

const enabled = process.env.MDF_ENGINE_INTEGRATION === '1';
const read = (path: string) => readFileSync(new URL(`../../../../../${path}`, import.meta.url), 'utf8');
const foundation = ['315_mdf_ledger_foundation.sql', '316_mdf_ledger_shadow.sql'].map((file) => read(`backend/db/migrations/${file}`));
const totals = read('backend/db/migrations/324_mdf_ledger_detail_totals.sql');
const TABLES = ['mdf_card_progress', 'mdf_bath_reservations', 'mdf_card_states'];

describe.skipIf(!enabled)('MDF ledger schema (migrations 315, 316, 324) on real PostgreSQL', () => {
  const schema = `e2e_mdf_ledger_${randomUUID().replaceAll('-', '')}`;
  const connection = {
    host: process.env.PG_TAILSCALE_BIND_IP || process.env.PG_BIND_IP || '127.0.0.1',
    database: process.env.PG_DB, user: process.env.PG_USER, password: process.env.PG_PASSWORD,
    connectionTimeoutMillis: 5000,
    options: '-c statement_timeout=10000 -c lock_timeout=2000 -c jit=off',
  };
  const a = new Client(connection);
  const b = new Client(connection);
  const pids = new Map<Client, number>();
  let D = 10;

  async function asWriter(c: Client, writer: string) {
    await c.query(`SELECT set_config('mdf_ledger.writer', $1, true)`, [writer]);
  }
  async function tx<T>(c: Client, writer: string, body: () => Promise<T>): Promise<T> {
    await c.query('BEGIN');
    try {
      await asWriter(c, writer);
      const result = await body();
      await c.query('COMMIT');
      return result;
    } catch (error) { await c.query('ROLLBACK'); throw error; }
  }
  async function setMode(mode: string) {
    await a.query('UPDATE mdf_ledger_mode SET mode=$1', [mode]);
  }
  /** Runs a migration file; its open transaction is rolled back when it stops. */
  async function migrate(sql: string) {
    try { await a.query(sql); } catch (error) { await a.query('ROLLBACK'); throw error; }
  }
  const write = (sql: string, params: unknown[] = []) => tx(a, 'reconstructor', () => a.query(sql, params));
  const card = (name: string) => `E2E-${name}-${D}`;

  function addProgress(fields: { cardKind?: string; cardId?: string; kind?: string; roundId?: number | null; qty?: number }) {
    const { cardKind = 'packet', cardId = card('P'), kind = 'cut', roundId = null, qty = 1 } = fields;
    return write('INSERT INTO mdf_card_progress(card_kind,card_id,detail_id,kind,round_id,qty) VALUES($1,$2,$3,$4,$5,$6)',
      [cardKind, cardId, D, kind, roundId, qty]);
  }
  function addState(fields: { cardKind?: string; cardId?: string; version?: number; held?: string | null; rounds?: number[]; noRefill?: boolean }) {
    const { cardKind = 'packet', cardId = card('S'), version = 1, held = null, rounds = [], noRefill = false } = fields;
    return write('INSERT INTO mdf_card_states(card_kind,card_id,version,held_column,held_round_ids,no_refill) VALUES($1,$2,$3,$4,$5,$6)',
      [cardKind, cardId, version, held, rounds, noRefill]);
  }
  const addReservation = (bath: number, qty: number) =>
    write('INSERT INTO mdf_bath_reservations(bath_cut_result_id,detail_id,qty) VALUES($1,$2,$3)', [bath, D, qty]);

  /** Everything the preconditions must leave as it was: relations, their triggers and the mode row. */
  async function snapshot() {
    return (await a.query(`SELECT (SELECT array_agg(relname::text ORDER BY relname) FROM pg_class WHERE relnamespace=$1::regnamespace) AS relations,
      (SELECT array_agg(proname::text ORDER BY proname) FROM pg_proc WHERE pronamespace=$1::regnamespace) AS functions,
      (SELECT array_agg(concat_ws(' ', c.relname, t.tgname, t.tgenabled) ORDER BY c.relname, t.tgname) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
        WHERE c.relnamespace=$1::regnamespace AND NOT t.tgisinternal) AS triggers,
      (SELECT to_jsonb(m)::text FROM mdf_ledger_mode m) AS mode`, [schema])).rows[0];
  }

  /** Waits until `blocked` waits on a lock held by `blocker` (proves the contention really happened). */
  async function expectBlocked(blocked: Client, blocker: Client) {
    for (let i = 0; i < 100; i++) {
      const row = (await blocker.query('SELECT $2::int = ANY(pg_blocking_pids($1::int)) AS w', [pids.get(blocked), pids.get(blocker)])).rows[0];
      if (row.w === true) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('EXPECTED_LOCK_WAIT');
  }

  beforeAll(async () => {
    await a.connect(); await b.connect();
    for (const c of [a, b]) pids.set(c, (await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    await a.query(`CREATE SCHEMA ${schema}`);
    // Without public: DROP … IF EXISTS of 324 would otherwise find the ledger of the shared test database there.
    for (const c of [a, b]) await c.query(`SET search_path=${schema}`);
    for (const sql of [...foundation, totals]) await migrate(sql);
  });
  afterAll(async () => {
    try {
      await a.query(`SET search_path=public; DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      expect((await a.query('SELECT 1 FROM pg_namespace WHERE nspname=$1', [schema])).rows).toHaveLength(0);
    } finally { await a.end(); await b.end(); }
  });
  // Each test works on its own detail; no TRUNCATE between tests (its fsync stalls the shared host).
  beforeEach(async () => {
    D += 1;
    await setMode('shadow');
  });

  describe('migration 324', () => {
    it('is repeatable, keeps the mode row and clears the totals and the shadow data', async () => {
      await addProgress({});
      await addState({});
      await addReservation(101, 1);
      await write(`INSERT INTO mdf_ledger_shadow_source_state(source_kind,source_id,state_json) VALUES('detail',$1,'{}')`, [String(D)]);
      const run = (await a.query('INSERT INTO mdf_ledger_shadow_runs DEFAULT VALUES RETURNING run_id')).rows[0].run_id;
      await a.query(`INSERT INTO mdf_ledger_shadow_mismatches(run_id,kind,class,reason) VALUES($1,'card_column','unexpected','E2E')`, [run]);
      await setMode('legacy');
      const before = await snapshot();
      await migrate(totals);
      expect(await snapshot()).toEqual(before);
      for (const table of [...TABLES, 'mdf_ledger_shadow_source_state', 'mdf_ledger_shadow_runs', 'mdf_ledger_shadow_mismatches']) {
        expect((await a.query(`SELECT count(*)::int AS n FROM ${table}`)).rows, table).toEqual([{ n: 0 }]);
      }
    });

    it('stops unless the mode is legacy, and changes nothing', async () => {
      for (const mode of ['shadow', 'read_only']) {
        await setMode(mode);
        const before = await snapshot();
        await expect(migrate(totals)).rejects.toMatchObject({ code: '55000', message: expect.stringMatching(/^MDF_LEDGER_MIGRATION_324_MODE_NOT_LEGACY:/) });
        expect(await snapshot()).toEqual(before);
      }
    });

    it('stops when writes have been opened or the mode row is missing, and changes nothing', async () => {
      await setMode('legacy');
      const states = { WRITES_OPENED: 'UPDATE mdf_ledger_mode SET write_opened_at=now()', MODE_ROW_MISSING: 'DELETE FROM mdf_ledger_mode' };
      try {
        await a.query('ALTER TABLE mdf_ledger_mode DISABLE TRIGGER USER'); // the mode guard refuses both states
        for (const [code, change] of Object.entries(states)) {
          await a.query(change);
          const before = await snapshot();
          await expect(migrate(totals)).rejects.toMatchObject({ code: '55000',
            message: expect.stringMatching(new RegExp(`^MDF_LEDGER_MIGRATION_324_${code}:`)) });
          expect(await snapshot()).toEqual(before);
        }
      } finally {
        await a.query('DELETE FROM mdf_ledger_mode');
        await a.query('INSERT INTO mdf_ledger_mode(singleton) VALUES(true)');
        await a.query('ALTER TABLE mdf_ledger_mode ENABLE TRIGGER USER');
      }
    });

    it('is recognized by its probes, which fail on every part of the end state that is off', async () => {
      const runner = read('ops/apply-migrations.sh');
      const start = runner.indexOf('probe_324_endstate() {');
      const probes = [...runner.slice(start, runner.indexOf('\n}', start)).matchAll(/"(SELECT [^"]*)"/g)].map((m) => m[1]!.replaceAll('public', schema));
      expect(probes).toHaveLength(10);
      const present = async () => {
        for (const sql of probes) if (Object.values((await a.query(sql)).rows[0])[0] !== true) return false;
        return true;
      };
      expect(await present()).toBe(true);
      const broken = [
        'ALTER TABLE mdf_card_progress DISABLE TRIGGER mdf_ledger_write_guard',
        'ALTER TABLE mdf_card_states ENABLE REPLICA TRIGGER mdf_ledger_truncate_guard',
        'DROP TRIGGER mdf_ledger_write_guard ON mdf_bath_reservations',
        'ALTER TABLE mdf_ledger_mode DISABLE TRIGGER mdf_ledger_mode_truncate_guard',
        'ALTER FUNCTION mdf_ledger_write_guard() RESET search_path',
        'ALTER TABLE mdf_card_states ALTER COLUMN held_round_ids DROP NOT NULL',
        'ALTER TABLE mdf_card_states DROP COLUMN no_refill',
        `ALTER TABLE mdf_card_progress DROP CONSTRAINT uq_mdf_card_progress,
          ADD CONSTRAINT uq_mdf_card_progress UNIQUE (card_kind, card_id, detail_id, kind, round_id)`,
        'ALTER TABLE mdf_bath_reservations DROP CONSTRAINT mdf_bath_reservations_pkey',
        'CREATE TABLE mdf_card_membership (card_id text)',
        "CREATE FUNCTION mdf_ledger_forbid_change() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NULL; END'",
      ];
      for (const change of broken) {
        await a.query('BEGIN');
        try {
          await a.query(change);
          expect(await present(), change).toBe(false);
        } finally { await a.query('ROLLBACK'); }
      }
      // A later migration may add a column: 324 still reads as applied.
      await a.query('BEGIN');
      try {
        await a.query('ALTER TABLE mdf_card_states ADD COLUMN later text');
        expect(await present()).toBe(true);
      } finally { await a.query('ROLLBACK'); }
    });
  });

  describe('write guard and mode', () => {
    it('starts in legacy with writes not opened', async () => {
      const other = `${schema}_fresh`;
      try {
        await a.query(`CREATE SCHEMA ${other}`);
        await a.query(`SET search_path=${other}`);
        for (const sql of [...foundation, totals]) await migrate(sql);
        expect((await a.query('SELECT mode, write_opened_at FROM mdf_ledger_mode')).rows).toEqual([{ mode: 'legacy', write_opened_at: null }]);
      } finally {
        await a.query(`SET search_path=${schema}`);
        await a.query(`DROP SCHEMA IF EXISTS ${other} CASCADE`);
      }
    });

    it('refuses every write in legacy, read_only and without a writer flag, on each table', async () => {
      const writes = [`INSERT INTO mdf_card_progress(card_kind,card_id,detail_id,kind,qty) VALUES('packet','x',1,'cut',1)`,
        'INSERT INTO mdf_bath_reservations(bath_cut_result_id,detail_id,qty) VALUES(1,1,1)',
        `INSERT INTO mdf_card_states(card_kind,card_id) VALUES('packet','x')`,
        ...TABLES.map((table) => `UPDATE ${table} SET updated_at=now()`), ...TABLES.map((table) => `DELETE FROM ${table}`)];
      for (const [mode, writer] of [['legacy', 'reconstructor'], ['read_only', 'reconstructor'], ['shadow', ''], ['shadow', 'command']] as const) {
        await setMode(mode);
        for (const sql of writes) {
          await expect(tx(a, writer, () => a.query(sql)), `${mode} ${writer} ${sql}`)
            .rejects.toMatchObject({ code: '55000', message: 'MDF_LEDGER_WRITE_FORBIDDEN' });
        }
      }
    });

    it('lets the reconstructor insert, change and delete in shadow', async () => {
      await addProgress({ qty: 2 });
      await write('UPDATE mdf_card_progress SET qty=3 WHERE detail_id=$1', [D]);
      expect((await a.query('SELECT qty FROM mdf_card_progress WHERE detail_id=$1', [D])).rows).toEqual([{ qty: 3 }]);
      expect((await write('DELETE FROM mdf_card_progress WHERE detail_id=$1', [D])).rowCount).toBe(1);
    });

    it('refuses TRUNCATE of ledger tables outside the seed reset', async () => {
      for (const table of TABLES) {
        await setMode('legacy');
        await expect(tx(a, 'seed', () => a.query(`TRUNCATE ${table}`))).rejects.toMatchObject({ code: '55000', message: 'MDF_LEDGER_TRUNCATE_FORBIDDEN' });
        await setMode('shadow');
        await expect(tx(a, 'reconstructor', () => a.query(`TRUNCATE ${table}`)))
          .rejects.toMatchObject({ code: '55000', message: 'MDF_LEDGER_TRUNCATE_FORBIDDEN' });
      }
      await tx(a, 'seed', () => a.query('TRUNCATE mdf_bath_reservations'));
    });

    it('cannot switch to active before the stage-6 implementation', async () => {
      await expect(a.query("UPDATE mdf_ledger_mode SET mode='active'")).rejects.toMatchObject({ code: '55000' });
      await expect(a.query("UPDATE mdf_ledger_mode SET mode='active', impl_version=6")).rejects.toMatchObject({ code: '55000' });
      await expect(a.query('UPDATE mdf_ledger_mode SET write_opened_at=now()')).rejects.toMatchObject({ code: '55000' });
      await expect(a.query('DELETE FROM mdf_ledger_mode')).rejects.toMatchObject({ code: '55000' });
      await expect(a.query('TRUNCATE mdf_ledger_mode')).rejects.toMatchObject({ code: '55000' });
      await expect(a.query("INSERT INTO mdf_ledger_mode(singleton, mode) VALUES (true, 'active') ON CONFLICT DO NOTHING"))
        .rejects.toMatchObject({ code: '55000' });
      await a.query("UPDATE mdf_ledger_mode SET mode='read_only'");
      expect((await a.query('SELECT mode, version > 1 AS bumped FROM mdf_ledger_mode')).rows).toEqual([{ mode: 'read_only', bumped: true }]);
    });

    it('refuses writes outside READ COMMITTED', async () => {
      await a.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      try {
        await asWriter(a, 'reconstructor');
        await expect(a.query(`INSERT INTO mdf_card_states(card_kind,card_id) VALUES('packet',$1)`, [card('rr')]))
          .rejects.toMatchObject({ code: '55000', message: 'MDF_LEDGER_ISOLATION_FORBIDDEN' });
      } finally { await a.query('ROLLBACK'); }
    });

    it('reads the mode of its own schema, not of the caller\'s search_path', async () => {
      const other = `${schema}_b`;
      try {
        await a.query(`CREATE SCHEMA ${other}`);
        await a.query(`SET search_path=${other}`);
        for (const sql of [...foundation, totals]) await migrate(sql); // installed in `other`, mode legacy there
        await a.query(`SET search_path=${schema}`); // this schema is in shadow
        await expect(write(`INSERT INTO ${other}.mdf_card_states(card_kind,card_id) VALUES('packet','x')`)).rejects.toMatchObject({ code: '55000' });
      } finally {
        await a.query(`SET search_path=${schema}`);
        await a.query(`DROP SCHEMA IF EXISTS ${other} CASCADE`);
      }
    });

    it('is not fooled by a temporary table named like the mode table', async () => {
      await setMode('legacy');
      await a.query('CREATE TEMP TABLE mdf_ledger_mode (singleton boolean, mode text, write_opened_at timestamptz)');
      try {
        await a.query("INSERT INTO pg_temp.mdf_ledger_mode VALUES (true, 'shadow', NULL)");
        await expect(write(`INSERT INTO ${schema}.mdf_card_states(card_kind,card_id) VALUES('packet',$1)`, [card('tmp')]))
          .rejects.toMatchObject({ code: '55000' });
      } finally {
        await a.query('DROP TABLE IF EXISTS pg_temp.mdf_ledger_mode');
      }
    });

    it('makes a mode change wait for an admitted writer; writes after it follow the new mode', async () => {
      await b.query('BEGIN'); await asWriter(b, 'reconstructor');
      await b.query(`INSERT INTO mdf_card_states(card_kind,card_id) VALUES('packet',$1)`, [card('m1')]);
      const change = a.query("UPDATE mdf_ledger_mode SET mode='read_only'");
      change.catch(() => undefined);
      try {
        await expectBlocked(a, b);
        await b.query('COMMIT');
        await change;
        await expect(tx(b, 'reconstructor', () => b.query(`INSERT INTO mdf_card_states(card_kind,card_id) VALUES('packet',$1)`, [card('m2')])))
          .rejects.toMatchObject({ code: '55000' });
      } finally {
        await b.query('ROLLBACK').catch(() => undefined);
        await change.catch(() => undefined);
      }
    });
  });

  describe('constraints', () => {
    const violates = (constraint: string, code = '23514') => ({ code, constraint });

    it('checks the values of a progress row', async () => {
      await expect(addProgress({ cardKind: 'order' })).rejects.toMatchObject(violates('chk_mdf_card_progress_card_kind'));
      await expect(addProgress({ cardId: '' })).rejects.toMatchObject(violates('chk_mdf_card_progress_card_id'));
      await expect(addProgress({ cardId: 'x'.repeat(201) })).rejects.toMatchObject(violates('chk_mdf_card_progress_card_id'));
      await expect(addProgress({ kind: 'drilled' })).rejects.toMatchObject(violates('chk_mdf_card_progress_kind'));
      for (const qty of [0, -1]) await expect(addProgress({ qty })).rejects.toMatchObject(violates('chk_mdf_card_progress_qty'));
    });

    it('allows each kind of progress only on the cards that can do it', async () => {
      const allowed: Array<Parameters<typeof addProgress>[0]> = [
        { cardKind: 'packet', kind: 'cut' }, { cardKind: 'packet', kind: 'cut_whole_order' }, { cardKind: 'packet', kind: 'cut_rework' },
        { cardKind: 'packet', kind: 'cut_rework', roundId: 7 }, { cardKind: 'bazisCutSet', kind: 'cut' }, { cardKind: 'bath', kind: 'laminated' },
      ];
      for (const fields of allowed) await addProgress(fields);
      expect((await a.query('SELECT count(*)::int AS n FROM mdf_card_progress WHERE detail_id=$1', [D])).rows).toEqual([{ n: allowed.length }]);
      const refused: Array<[string, Parameters<typeof addProgress>[0]]> = [
        ['chk_mdf_card_progress_whole_order', { cardKind: 'bazisCutSet', kind: 'cut_whole_order' }],
        ['chk_mdf_card_progress_whole_order', { cardKind: 'packet', kind: 'cut_whole_order', roundId: 7 }],
        ['chk_mdf_card_progress_rework', { cardKind: 'bazisCutSet', kind: 'cut_rework' }],
        ['chk_mdf_card_progress_laminated', { cardKind: 'packet', kind: 'laminated' }],
        ['chk_mdf_card_progress_laminated', { cardKind: 'bath', kind: 'cut' }],
      ];
      for (const [constraint, fields] of refused) await expect(addProgress(fields)).rejects.toMatchObject(violates(constraint));
    });

    it('keeps one progress row per key, an empty round included', async () => {
      await addProgress({});
      await expect(addProgress({})).rejects.toMatchObject(violates('uq_mdf_card_progress', '23505'));
      for (const roundId of [2, 3]) await addProgress({ roundId });
      await expect(addProgress({ roundId: 2 })).rejects.toMatchObject(violates('uq_mdf_card_progress', '23505'));
    });

    it('keeps one positive reservation per bath and detail', async () => {
      await expect(addReservation(101, 0)).rejects.toMatchObject(violates('chk_mdf_bath_reservations_qty'));
      await addReservation(101, 2);
      await addReservation(102, 1);
      await expect(addReservation(101, 1)).rejects.toMatchObject(violates('mdf_bath_reservations_pkey', '23505'));
    });

    it('checks the identity and the version of a card state', async () => {
      await expect(addState({ cardKind: 'order' })).rejects.toMatchObject(violates('chk_mdf_card_states_card_kind'));
      await expect(addState({ cardId: '' })).rejects.toMatchObject(violates('chk_mdf_card_states_card_id'));
      await expect(addState({ version: 0 })).rejects.toMatchObject(violates('chk_mdf_card_states_version'));
      await addState({});
      await expect(addState({})).rejects.toMatchObject(violates('mdf_card_states_pkey', '23505'));
    });

    it('checks the held column by card kind and holds only together with its rounds', async () => {
      const cutColumns = ['parsed', 'completed', 'completed_laminated'];
      const bathColumns = ['baths', 'baths_ready', 'baths_laminated', 'completed_baths'];
      for (const cardKind of ['packet', 'bazisCutSet', 'bath']) {
        const own = cardKind === 'bath' ? bathColumns : cutColumns;
        for (const held of [...cutColumns, ...bathColumns]) {
          const result = addState({ cardKind, cardId: card(held), held, rounds: [7] });
          if (own.includes(held)) await result;
          else await expect(result, `${cardKind} ${held}`).rejects.toMatchObject(violates('chk_mdf_card_states_held_column'));
        }
      }
      await expect(addState({ held: 'parsed' })).rejects.toMatchObject(violates('chk_mdf_card_states_held'));
      await expect(addState({ rounds: [7] })).rejects.toMatchObject(violates('chk_mdf_card_states_held'));
    });

    it('allows the refill ban only on a bath', async () => {
      await addState({ cardKind: 'bath', noRefill: true });
      await expect(addState({ noRefill: true })).rejects.toMatchObject(violates('chk_mdf_card_states_no_refill'));
    });
  });

  it('classifies MDF in the generated SQL as the fixtures and the TS predicate say', async () => {
    for (const { args, mdf } of PACKET_FIXTURES) {
      const [material, program, key, comments] = args;
      const sql = mdfPacketSql('$1::text', '$2::text', '$3::text', '$4::jsonb');
      expect((await a.query(`SELECT ${sql} AS mdf`, [material, program, key, JSON.stringify(comments)])).rows).toEqual([{ mdf }]);
    }
    for (const [sheet, material] of [['МДФ 16', 'ЛДСП белый'], ['ЛДСП 16', 'МДФ'], [null, 'MDF 19мм'], [null, null], ['МДФ/ХДФ', null]] as const) {
      const row = (await a.query(`SELECT ${mdfDetailSql('$1::text', '$2::text')} AS mdf`, [sheet, material])).rows[0];
      expect(row.mdf).toBe(classifyMdfDetail(sheet, material));
    }
    for (const [material, hdf, mdf] of [['МДФ 16', false, true], ['МДФ 16', true, false], ['ДВП 3', false, false]] as const) {
      const row = (await a.query(`SELECT ${mdfBazisRowSql('$1::text', '$2::boolean')} AS mdf`, [material, hdf])).rows[0];
      expect(row.mdf).toBe(mdf);
    }
  });

  it('classifies a packet by its material, but not one whose program names another material', async () => {
    const sql = mdfPacketSql('$1::text', '$2::text', '$3::text', '$4::jsonb');
    for (const [program, mdf] of [['job_16.nc', true], ['fanera_18.nc', false]] as const) {
      expect((await a.query(`SELECT ${sql} AS mdf`, ['МДФ 16мм', program, 'k1', '[]'])).rows).toEqual([{ mdf }]);
    }
  });
});
