import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { classifyMdfBazisRow, classifyMdfDetail, classifyMdfPacket, classifyMdfPacketItem, mdfBazisRowSql, mdfDetailSql,
  mdfPacketItemSql, mdfPacketSql }
  from '../domain/mdf-ledger-classification';
import { PACKET_FIXTURES } from '../domain/mdf-ledger.test-helpers';

const enabled = process.env.MDF_ENGINE_INTEGRATION === '1';
const migration = readFileSync(new URL('../../../../db/migrations/315_mdf_ledger_foundation.sql', import.meta.url), 'utf8');

describe.skipIf(!enabled)('MDF ledger schema (migration 315) on real PostgreSQL', () => {
  const schema = `e2e_mdf_ledger_${randomUUID().replaceAll('-', '')}`;
  const connection = {
    host: process.env.PG_TAILSCALE_BIND_IP || process.env.PG_BIND_IP || '127.0.0.1',
    database: process.env.PG_DB, user: process.env.PG_USER, password: process.env.PG_PASSWORD,
    connectionTimeoutMillis: 5000,
    options: '-c statement_timeout=10000 -c lock_timeout=2000 -c jit=off',
  };
  const a = new Client(connection);
  const b = new Client(connection);
  let D = 10;

  async function asWriter(c: Client, writer: string, op = '', opKey = '') {
    await c.query(`SELECT set_config('mdf_ledger.writer', $1, true), set_config('mdf_ledger.op', $2, true),
      set_config('mdf_ledger.op_key', $3, true)`, [writer, op, opKey]);
  }
  async function tx<T>(c: Client, writer: string, body: () => Promise<T>, op = '', opKey = ''): Promise<T> {
    await c.query('BEGIN');
    try {
      await asWriter(c, writer, op, opKey);
      const result = await body();
      await c.query('COMMIT');
      return result;
    } catch (error) { await c.query('ROLLBACK'); throw error; }
  }
  async function setMode(mode: string) {
    await a.query("UPDATE mdf_ledger_mode SET mode=$1", [mode]);
  }
  /** A position membership and its ordinary cut balance (packet E2E-P, detail D of order 1). */
  async function seedBalance(done: number, card = 'E2E-P', detail = D): Promise<number> {
    return tx(a, 'reconstructor', async () => {
      await a.query(`INSERT INTO mdf_card_membership(card_kind,card_id,detail_id,scope,membership_generation,order_id)
        VALUES('packet',$1,$2,'position',1,1)`, [card, detail]);
      return Number((await a.query(`INSERT INTO mdf_card_progress(card_kind,card_id,detail_id,scope,membership_generation,
        order_id,stage,done_qty) VALUES('packet',$1,$2,'position',1,1,'cut',$3) RETURNING progress_id`,
        [card, detail, done])).rows[0].progress_id);
    });
  }
  async function reserve(c: Client, progressId: number, bath: number, qty = 1, detail = D) {
    return Number((await c.query(`INSERT INTO mdf_supply_allocations(progress_id,detail_id,order_id,bath_cut_result_id,qty,state,cause_key)
      VALUES($1,$2,1,$3,$4,'reserved','E2E-cause') RETURNING allocation_id`, [progressId, detail, bath, qty])).rows[0].allocation_id);
  }

  /** Waits until `blocked` waits on a lock held by `blocker` (proves the contention really happened). */
  async function expectBlocked(blocked: Client, blocker: Client) {
    const blockedPid = pids.get(blocked);
    const blockerPid = pids.get(blocker);
    for (let i = 0; i < 100; i++) {
      const row = (await blocker.query('SELECT $2::int = ANY(pg_blocking_pids($1::int)) AS w', [blockedPid, blockerPid])).rows[0];
      if (row.w === true) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('EXPECTED_LOCK_WAIT');
  }
  const pids = new Map<Client, number>();

  beforeAll(async () => {
    await a.connect(); await b.connect();
    for (const c of [a, b]) pids.set(c, (await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    await a.query(`CREATE SCHEMA ${schema}`);
    for (const c of [a, b]) await c.query(`SET search_path=${schema},public`);
    await a.query(migration);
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

  it('is repeatable and starts in legacy', async () => {
    await setMode('legacy');
    await a.query(migration);
    expect((await a.query('SELECT mode, write_opened_at FROM mdf_ledger_mode')).rows).toEqual([{ mode: 'legacy', write_opened_at: null }]);
  });

  it('refuses every write in legacy, read_only and without a writer flag', async () => {
    for (const mode of ['legacy', 'read_only']) {
      await setMode(mode);
      await expect(tx(a, 'reconstructor', () => a.query(`INSERT INTO mdf_card_states(card_kind,card_id) VALUES('packet','x')`)))
        .rejects.toMatchObject({ code: '55000' });
    }
    await setMode('shadow');
    await expect(tx(a, '', () => a.query(`INSERT INTO mdf_card_states(card_kind,card_id) VALUES('packet','x')`)))
      .rejects.toMatchObject({ code: '55000' });
    await expect(tx(a, 'command', () => a.query(`INSERT INTO mdf_card_states(card_kind,card_id) VALUES('packet','x')`)))
      .rejects.toMatchObject({ code: '55000' });
  });

  it('refuses TRUNCATE of ledger tables outside the seed reset', async () => {
    await setMode('legacy');
    await expect(tx(a, 'seed', () => a.query('TRUNCATE mdf_quarantine'))).rejects.toMatchObject({ code: '55000' });
    await setMode('shadow');
    await expect(tx(a, 'reconstructor', () => a.query('TRUNCATE mdf_quarantine'))).rejects.toMatchObject({ code: '55000' });
  });

  it('cannot switch to active before the stage-6 implementation', async () => {
    await expect(a.query("UPDATE mdf_ledger_mode SET mode='active'")).rejects.toMatchObject({ code: '55000' });
    await expect(a.query("UPDATE mdf_ledger_mode SET mode='active', impl_version=6")).rejects.toMatchObject({ code: '55000' });
    await expect(a.query("UPDATE mdf_ledger_mode SET write_opened_at=now()")).rejects.toMatchObject({ code: '55000' });
    await expect(a.query('DELETE FROM mdf_ledger_mode')).rejects.toMatchObject({ code: '55000' });
    await expect(a.query('TRUNCATE mdf_ledger_mode')).rejects.toMatchObject({ code: '55000' });
    await expect(a.query("INSERT INTO mdf_ledger_mode(singleton, mode) VALUES (true, 'active') ON CONFLICT DO NOTHING"))
      .rejects.toMatchObject({ code: '55000' });
    await a.query("UPDATE mdf_ledger_mode SET mode='read_only'");
    expect((await a.query('SELECT mode, version > 1 AS bumped FROM mdf_ledger_mode')).rows).toEqual([{ mode: 'read_only', bumped: true }]);
  });

  it('serializes concurrent reservations: one unit of supply goes to one bath', async () => {
    const progress = await seedBalance(1);
    await a.query('BEGIN'); await asWriter(a, 'reconstructor');
    await reserve(a, progress, 101);
    await b.query('BEGIN'); await asWriter(b, 'reconstructor');
    const second = reserve(b, progress, 102);
    second.catch(() => undefined);
    try {
      await expectBlocked(b, a);
      await a.query('COMMIT');
      await expect(second).rejects.toMatchObject({ code: '23514' });
    } finally {
      await a.query('ROLLBACK').catch(() => undefined);
      await second.catch(() => undefined);
      await b.query('ROLLBACK').catch(() => undefined);
    }
    expect((await a.query(`SELECT bath_cut_result_id FROM mdf_supply_allocations WHERE state<>'released' AND detail_id=$1`, [D])).rows)
      .toEqual([{ bath_cut_result_id: '101' }]);
  });

  it('does not count a changed allocation twice when its state changes', async () => {
    const progress = await seedBalance(1);
    const id = await tx(a, 'reconstructor', () => reserve(a, progress, 101));
    await tx(a, 'reconstructor', () => a.query(`UPDATE mdf_supply_allocations SET state='consumed' WHERE allocation_id=$1`, [id]),
      'lamination_confirm');
    await tx(a, 'reconstructor', () => a.query(`UPDATE mdf_supply_allocations SET state='reserved' WHERE allocation_id=$1`, [id]), 'return');
    expect((await a.query('SELECT state FROM mdf_supply_allocations WHERE detail_id=$1', [D])).rows).toEqual([{ state: 'reserved' }]);
  });

  it('allows only the listed allocation transitions', async () => {
    const progress = await seedBalance(2);
    const id = await tx(a, 'reconstructor', () => reserve(a, progress, 101));
    await expect(tx(a, 'reconstructor', () => a.query(`UPDATE mdf_supply_allocations SET state='consumed' WHERE allocation_id=$1`, [id])))
      .rejects.toMatchObject({ code: '55000' });
    await expect(tx(a, 'reconstructor', () => a.query(`INSERT INTO mdf_supply_allocations(progress_id,detail_id,order_id,
      bath_cut_result_id,qty,state,cause_key) VALUES($1,$2,1,102,1,'consumed','E2E')`, [progress, D])))
      .rejects.toMatchObject({ code: '55000' });
    await tx(a, 'reconstructor', () => a.query(`UPDATE mdf_supply_allocations SET state='released' WHERE allocation_id=$1`, [id]));
    await expect(tx(a, 'reconstructor', () => a.query(`UPDATE mdf_supply_allocations SET state='reserved' WHERE allocation_id=$1`, [id]), 'return'))
      .rejects.toMatchObject({ code: '55000' });
    await expect(tx(a, 'reconstructor', () => a.query('DELETE FROM mdf_supply_allocations WHERE detail_id=$1', [D]))).rejects.toMatchObject({ code: '55000' });
  });

  /** A membership + one progress row of card `card` for detail D (generic shape). */
  async function seedRow(card: string, fields: { scope?: string; stage?: string; roundId?: number | null; rework?: boolean;
    memberRework?: boolean; cardKind?: string; done?: number }): Promise<number> {
    const { scope = 'position', stage = 'cut', roundId = null, rework = false, cardKind = 'packet', done = 3 } = fields;
    const memberRework = fields.memberRework ?? rework;
    return tx(a, 'reconstructor', async () => {
      await a.query(`INSERT INTO mdf_card_membership(card_kind,card_id,detail_id,scope,membership_generation,order_id,is_rework)
        VALUES($1,$2,$3,$4,1,1,$5)`, [cardKind, card, D, scope, memberRework]);
      return Number((await a.query(`INSERT INTO mdf_card_progress(card_kind,card_id,detail_id,scope,membership_generation,
        order_id,stage,round_id,is_rework,done_qty) VALUES($1,$2,$3,$4,1,1,$5,$6,$7,$8) RETURNING progress_id`,
        [cardKind, card, D, scope, stage, roundId, rework, done])).rows[0].progress_id);
    });
  }

  it('refuses supply from a round, a rework, a whole-order declaration and a laminated balance, each separately', async () => {
    for (const [card, fields] of [['E2E-round', { roundId: 7 }], ['E2E-rework', { rework: true }],
      ['E2E-whole', { scope: 'whole_order', stage: 'whole_order' }], ['E2E-lam', { cardKind: 'bath', stage: 'laminated' }]] as const) {
      const progress = await seedRow(card, fields);
      await expect(tx(a, 'reconstructor', () => reserve(a, progress, 101)), card).rejects.toMatchObject({ code: '55000' });
    }
  });

  it('Codex 12: a progress row cannot differ from its membership in the rework mode', async () => {
    await expect(seedRow('E2E-mixed', { rework: false, memberRework: true })).rejects.toMatchObject({ code: '23514' });
  });

  it('keeps the balance at or above what is allocated at commit', async () => {
    const progress = await seedBalance(2);
    await tx(a, 'reconstructor', () => reserve(a, progress, 101, 2));
    await expect(tx(a, 'reconstructor', () => a.query('UPDATE mdf_card_progress SET done_qty=1 WHERE progress_id=$1', [progress])))
      .rejects.toMatchObject({ code: '23514' });
    // The same reduction together with a release in one transaction passes (deferred check).
    await tx(a, 'reconstructor', async () => {
      await a.query('UPDATE mdf_card_progress SET done_qty=1 WHERE progress_id=$1', [progress]);
      await a.query(`UPDATE mdf_supply_allocations SET state='released' WHERE progress_id=$1`, [progress]);
    });
  });

  it('reattribution must register each pair and preserve consumed per bath and detail', async () => {
    const first = await seedBalance(1, 'E2E-A');
    const second = await seedBalance(1, 'E2E-B');
    const id = await tx(a, 'reconstructor', () => reserve(a, first, 101));
    await tx(a, 'reconstructor', () => a.query(`UPDATE mdf_supply_allocations SET state='consumed' WHERE allocation_id=$1`, [id]),
      'lamination_confirm');
    // Not registered → refused.
    await expect(tx(a, 'reconstructor', () => a.query(`UPDATE mdf_supply_allocations SET state='released' WHERE allocation_id=$1`, [id]),
      'reattribute', 'E2E-op-0')).rejects.toMatchObject({ code: '55000' });
    // Registered and sum preserved → passes.
    await tx(a, 'reconstructor', async () => {
      await a.query(`INSERT INTO mdf_reattribution_ops(op_key,bath_cut_result_id,detail_id,consumed_before) VALUES('E2E-op-1',101,$1,1)`, [D]);
      await a.query(`UPDATE mdf_supply_allocations SET state='released' WHERE allocation_id=$1`, [id]);
      await a.query(`INSERT INTO mdf_supply_allocations(progress_id,detail_id,order_id,bath_cut_result_id,qty,state,cause_key)
        VALUES($1,$2,1,101,1,'consumed','E2E-reattribute')`, [second, D]);
    }, 'reattribute', 'E2E-op-1');
    // Registered but the sum changes → refused at commit.
    await expect(tx(a, 'reconstructor', async () => {
      await a.query(`INSERT INTO mdf_reattribution_ops(op_key,bath_cut_result_id,detail_id,consumed_before) VALUES('E2E-op-2',101,$1,1)`, [D]);
      await a.query(`UPDATE mdf_supply_allocations SET state='released' WHERE progress_id=$1 AND state='consumed'`, [second]);
    }, 'reattribute', 'E2E-op-2')).rejects.toMatchObject({ code: '23514' });
    // Codex 1 / agy 4: a committed registration does not authorize a later transaction.
    await expect(tx(a, 'reconstructor', () => a.query(`UPDATE mdf_supply_allocations SET state='released'
      WHERE progress_id=$1 AND state='consumed'`, [second]), 'reattribute', 'E2E-op-1')).rejects.toMatchObject({ code: '55000' });
    // A declared baseline that is not the actual Σ consumed is refused at registration.
    await expect(tx(a, 'reconstructor', () => a.query(`INSERT INTO mdf_reattribution_ops(op_key,bath_cut_result_id,detail_id,consumed_before)
      VALUES('E2E-op-3',101,$1,0)`, [D]), 'reattribute', 'E2E-op-3')).rejects.toMatchObject({ code: '23514' });
    expect((await a.query(`SELECT sum(qty)::int AS consumed FROM mdf_supply_allocations WHERE detail_id=$1 AND state='consumed'`, [D])).rows)
      .toEqual([{ consumed: 1 }]);
  });

  it('changes the owner of a balance only under the transfer flag', async () => {
    const progress = await seedBalance(5);
    await expect(tx(a, 'reconstructor', async () => {
      await a.query(`UPDATE mdf_card_membership SET order_id=2 WHERE card_id='E2E-P' AND detail_id=$1`, [D]);
      await a.query('UPDATE mdf_card_progress SET order_id=2 WHERE progress_id=$1', [progress]);
    })).rejects.toMatchObject({ code: '55000' });
    await tx(a, 'reconstructor', async () => {
      await a.query('UPDATE mdf_ledger_detail_owners SET order_id=2 WHERE detail_id=$1', [D]);
      await a.query(`UPDATE mdf_card_membership SET order_id=2 WHERE card_id='E2E-P' AND detail_id=$1`, [D]);
      await a.query('UPDATE mdf_card_progress SET order_id=2 WHERE progress_id=$1', [progress]);
    }, 'transfer');
    expect((await a.query('SELECT order_id, done_qty FROM mdf_card_progress WHERE progress_id=$1', [progress])).rows).toEqual([{ order_id: '2', done_qty: 5 }]);
  });

  it('Codex 3 / agy 7: a transfer must move every balance row and cannot carry live allocations', async () => {
    const progress = await seedBalance(5);
    await expect(tx(a, 'reconstructor', async () => {
      await a.query('UPDATE mdf_ledger_detail_owners SET order_id=2 WHERE detail_id=$1', [D]);
      await a.query(`UPDATE mdf_card_membership SET order_id=2 WHERE detail_id=$1`, [D]);
    }, 'transfer')).rejects.toMatchObject({ code: '23514' });
    // Membership before the detail owner → refused.
    await expect(tx(a, 'reconstructor', () => a.query(`UPDATE mdf_card_membership SET order_id=2 WHERE detail_id=$1`, [D]), 'transfer'))
      .rejects.toMatchObject({ code: '55000' });
    await tx(a, 'reconstructor', () => reserve(a, progress, 101));
    await expect(tx(a, 'reconstructor', async () => {
      await a.query('UPDATE mdf_ledger_detail_owners SET order_id=2 WHERE detail_id=$1', [D]);
      await a.query(`UPDATE mdf_card_membership SET order_id=2 WHERE detail_id=$1`, [D]);
      await a.query('UPDATE mdf_card_progress SET order_id=2 WHERE progress_id=$1', [progress]);
    }, 'transfer')).rejects.toMatchObject({ code: '55000' });
    // With only a historical released row the transfer passes.
    await tx(a, 'reconstructor', () => a.query(`UPDATE mdf_supply_allocations SET state='released' WHERE progress_id=$1`, [progress]));
    await tx(a, 'reconstructor', async () => {
      await a.query('UPDATE mdf_ledger_detail_owners SET order_id=2 WHERE detail_id=$1', [D]);
      await a.query(`UPDATE mdf_card_membership SET order_id=2 WHERE detail_id=$1`, [D]);
      await a.query('UPDATE mdf_card_progress SET order_id=2 WHERE progress_id=$1', [progress]);
    }, 'transfer');
  });

  it('refuses closing a membership generation that still has live allocations, and never reopens one', async () => {
    const progress = await seedBalance(1);
    await tx(a, 'reconstructor', () => reserve(a, progress, 101));
    await expect(tx(a, 'reconstructor', () => a.query(`UPDATE mdf_card_membership SET closed_at=now(), close_reason='removed' WHERE detail_id=$1`, [D])))
      .rejects.toMatchObject({ code: '23514' });
    await tx(a, 'reconstructor', async () => {
      await a.query(`UPDATE mdf_supply_allocations SET state='released' WHERE detail_id=$1`, [D]);
      await a.query(`UPDATE mdf_card_membership SET closed_at=now(), close_reason='removed' WHERE detail_id=$1`, [D]);
    });
    await expect(tx(a, 'reconstructor', () => a.query(`UPDATE mdf_card_membership SET closed_at=NULL, close_reason=NULL WHERE detail_id=$1`, [D])))
      .rejects.toMatchObject({ code: '55000' });
    await expect(tx(a, 'reconstructor', () => reserve(a, progress, 102))).rejects.toMatchObject({ code: '55000' });
  });

  it('keeps evidence and observations append-only and the open-quarantine identity unique', async () => {
    const progress = await seedBalance(1);
    await tx(a, 'reconstructor', () => a.query(`INSERT INTO mdf_card_evidence(progress_id,origin_key,kind,asserted_qty,
      balance_generation,recorded_order_id,system_reason) VALUES($1,'cmd:E2E:1','manual_confirm',1,1,1,'E2E')`, [progress]));
    await expect(tx(a, 'reconstructor', () => a.query('UPDATE mdf_card_evidence SET asserted_qty=2 WHERE progress_id=$1', [progress]))).rejects.toMatchObject({ code: '55000' });
    await tx(a, 'reconstructor', () => a.query(`INSERT INTO mdf_quarantine(order_id,detail_id,reason) VALUES(1,$1,'disputed_history')`, [D]));
    await expect(tx(a, 'reconstructor', () => a.query(`INSERT INTO mdf_quarantine(order_id,detail_id,reason) VALUES(1,$1,'disputed_history')`, [D])))
      .rejects.toMatchObject({ code: '23505' });
    // R3.6: resolution, then a new occurrence opens a new row.
    await tx(a, 'reconstructor', () => a.query(`UPDATE mdf_quarantine SET resolved_at=now(), resolved_by=1 WHERE detail_id=$1`, [D]));
    await tx(a, 'reconstructor', () => a.query(`INSERT INTO mdf_quarantine(order_id,detail_id,reason) VALUES(1,$1,'disputed_history')`, [D]));
    expect((await a.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE resolved_at IS NULL)::int AS open
      FROM mdf_quarantine WHERE detail_id=$1`, [D])).rows).toEqual([{ n: 2, open: 1 }]);
  });

  it('§11: one operation confirms several positions (origin_key unique per balance only)', async () => {
    const first = await seedBalance(1, 'E2E-M1');
    const second = await seedBalance(1, 'E2E-M2');
    await tx(a, 'reconstructor', async () => {
      for (const progress of [first, second]) {
        await a.query(`INSERT INTO mdf_card_evidence(progress_id,origin_key,kind,asserted_qty,balance_generation,recorded_order_id,system_reason)
          VALUES($1,'cnc:E2E:multi','cnc_signal',1,1,1,'E2E')`, [progress]);
      }
    });
    await expect(tx(a, 'reconstructor', () => a.query(`INSERT INTO mdf_card_evidence(progress_id,origin_key,kind,asserted_qty,
      balance_generation,recorded_order_id,system_reason) VALUES($1,'cnc:E2E:multi','cnc_signal',1,1,1,'E2E')`, [first])))
      .rejects.toMatchObject({ code: '23505' });
  });

  it('agy 10: manual and held columns are checked by card kind', async () => {
    await expect(tx(a, 'reconstructor', () => a.query(`INSERT INTO mdf_card_states(card_kind,card_id,manual_column) VALUES('packet',$1,'baths_ready')`,
      [`E2E-${D}`]))).rejects.toMatchObject({ code: '23514' });
    await expect(tx(a, 'reconstructor', () => a.query(`INSERT INTO mdf_card_hold_episodes(card_kind,card_id,held_column) VALUES('bath',$1,'completed')`,
      [`E2E-${D}`]))).rejects.toMatchObject({ code: '23514' });
  });

  it('R2.1/R4.2: the generated SQL classifies exactly as the TS predicates', async () => {
    for (const { args, mdf } of PACKET_FIXTURES) {
      const [material, program, key, comments] = args;
      const sql = mdfPacketSql('$1::text', '$2::text', '$3::text', '$4::jsonb');
      const row = (await a.query(`SELECT ${sql} AS mdf`, [material, program, key, JSON.stringify(comments)])).rows[0];
      expect(row.mdf).toBe(mdf);
      expect(classifyMdfPacket(...args)).toBe(mdf);
    }
    for (const [sheet, material] of [['МДФ 16', 'ЛДСП белый'], ['ЛДСП 16', 'МДФ'], [null, 'MDF 19мм'], [null, null], ['МДФ/ХДФ', null]]) {
      const row = (await a.query(`SELECT ${mdfDetailSql('$1::text', '$2::text')} AS mdf`, [sheet, material])).rows[0];
      expect(row.mdf).toBe(classifyMdfDetail(sheet, material));
    }
    for (const [material, hdf] of [['МДФ 16', false], ['МДФ 16', true], ['ДВП 3', false]] as const) {
      const row = (await a.query(`SELECT ${mdfBazisRowSql('$1::text', '$2::boolean')} AS mdf`, [material, hdf])).rows[0];
      expect(row.mdf).toBe(classifyMdfBazisRow(material, hdf));
    }
  });
  it('Codex 1: a progress row inserted concurrently with a transfer cannot stay with the old owner', async () => {
    await tx(a, 'reconstructor', () => a.query(`INSERT INTO mdf_card_membership(card_kind,card_id,detail_id,scope,membership_generation,order_id)
      VALUES('packet','E2E-C',$1,'position',1,1)`, [D]));
    await a.query('BEGIN'); await asWriter(a, 'reconstructor');
    await a.query(`INSERT INTO mdf_card_progress(card_kind,card_id,detail_id,scope,membership_generation,order_id,stage,done_qty)
      VALUES('packet','E2E-C',$1,'position',1,1,'cut',2)`, [D]);
    await b.query('BEGIN'); await asWriter(b, 'reconstructor', 'transfer');
    // The transfer starts with the detail owner, which the balance insert holds FOR SHARE: it waits there.
    const transfer = b.query('UPDATE mdf_ledger_detail_owners SET order_id=2 WHERE detail_id=$1', [D]);
    transfer.catch(() => undefined);
    try {
      await expectBlocked(b, a);
      await a.query('COMMIT');
      await transfer;
      await b.query(`UPDATE mdf_card_membership SET order_id=2 WHERE card_id='E2E-C' AND detail_id=$1`, [D]);
      await expect(b.query('COMMIT')).rejects.toMatchObject({ code: '23514' });
    } finally {
      await a.query('ROLLBACK').catch(() => undefined);
      await transfer.catch(() => undefined);
      await b.query('ROLLBACK').catch(() => undefined);
    }
    expect((await a.query(`SELECT m.order_id AS m, p.order_id AS p FROM mdf_card_membership m JOIN mdf_card_progress p
      USING (card_kind, card_id, detail_id, scope, membership_generation) WHERE m.card_id='E2E-C' AND m.detail_id=$1`, [D])).rows)
      .toEqual([{ m: '1', p: '1' }]);
  });

  it('Codex 2: checking the reattribution early does not let a later unbalanced release through', async () => {
    const progress = await seedBalance(1);
    const id = await tx(a, 'reconstructor', () => reserve(a, progress, 101));
    await tx(a, 'reconstructor', () => a.query(`UPDATE mdf_supply_allocations SET state='consumed' WHERE allocation_id=$1`, [id]), 'lamination_confirm');
    await expect(tx(a, 'reconstructor', async () => {
      await a.query(`INSERT INTO mdf_reattribution_ops(op_key,bath_cut_result_id,detail_id,consumed_before) VALUES('E2E-early',101,$1,1)`, [D]);
      await a.query('SET CONSTRAINTS mdf_ledger_reattribution_deferred_check IMMEDIATE');
      await a.query('SET CONSTRAINTS mdf_ledger_reattribution_deferred_check DEFERRED');
      await a.query(`UPDATE mdf_supply_allocations SET state='released' WHERE allocation_id=$1`, [id]);
    }, 'reattribute', 'E2E-early')).rejects.toMatchObject({ code: '23514' });
  });

  it('agy 8: a closed membership generation is immutable', async () => {
    await seedBalance(0);
    await tx(a, 'reconstructor', () => a.query(`UPDATE mdf_card_membership SET closed_at=now(), close_reason='removed' WHERE detail_id=$1`, [D]));
    await expect(tx(a, 'reconstructor', () => a.query(`UPDATE mdf_card_membership SET order_id=2 WHERE detail_id=$1`, [D]), 'transfer'))
      .rejects.toMatchObject({ code: '55000' });
  });

  it('Codex 3: reserved insert then lamination confirmation of the same row passes the migration', async () => {
    const progress = await seedBalance(1);
    await tx(a, 'reconstructor', async () => {
      const id = await reserve(a, progress, 101);
      await asWriter(a, 'reconstructor', 'lamination_confirm');
      await a.query(`UPDATE mdf_supply_allocations SET state='consumed' WHERE allocation_id=$1`, [id]);
    });
    expect((await a.query(`SELECT state FROM mdf_supply_allocations WHERE detail_id=$1`, [D])).rows).toEqual([{ state: 'consumed' }]);
  });
  it('Codex 1: a concurrent lamination confirmation of the same pair waits for an open reattribution', async () => {
    const first = await seedBalance(1, 'E2E-X');
    const second = await seedBalance(1, 'E2E-Y');
    const consumedId = await tx(a, 'reconstructor', () => reserve(a, first, 101));
    await tx(a, 'reconstructor', () => a.query(`UPDATE mdf_supply_allocations SET state='consumed' WHERE allocation_id=$1`, [consumedId]), 'lamination_confirm');
    const reservedId = await tx(a, 'reconstructor', () => reserve(a, second, 101));
    // r5 Codex 3: on any failure both transactions are rolled back, so later tests and the schema drop are not blocked.
    let confirm: Promise<unknown> | undefined;
    try {
      await a.query('BEGIN'); await asWriter(a, 'reconstructor', 'reattribute', 'E2E-conceal');
      await a.query(`INSERT INTO mdf_reattribution_ops(op_key,bath_cut_result_id,detail_id,consumed_before) VALUES('E2E-conceal',101,$1,1)`, [D]);
      await a.query(`UPDATE mdf_supply_allocations SET state='released' WHERE allocation_id=$1`, [consumedId]);
      await b.query('BEGIN'); await asWriter(b, 'reconstructor', 'lamination_confirm');
      const bPid = (await b.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      confirm = b.query(`UPDATE mdf_supply_allocations SET state='consumed' WHERE allocation_id=$1`, [reservedId]);
      // r4 Codex 2: prove T2 really waits on T1 (the pair lock), not merely that T1 fails on its own.
      const aPid = (await a.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      let waiting = false;
      for (let i = 0; i < 50 && !waiting; i++) {
        const row = (await a.query('SELECT $2::int = ANY(pg_blocking_pids($1::int)) AS w', [bPid, aPid])).rows[0];
        waiting = row.w === true;
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(waiting).toBe(true);
      await expect(a.query('COMMIT')).rejects.toMatchObject({ code: '23514' });
      await confirm;
      await b.query('COMMIT');
    } finally {
      await a.query('ROLLBACK').catch(() => undefined);
      await confirm?.catch(() => undefined);
      await b.query('ROLLBACK').catch(() => undefined);
    }
    expect((await a.query(`SELECT count(*)::int AS n FROM mdf_supply_allocations WHERE detail_id=$1 AND state='consumed'`, [D])).rows).toEqual([{ n: 2 }]);
  });

  it('agy 3: after a transfer, new allocations of the NEW owner in the same transaction are accepted', async () => {
    const progress = await seedBalance(2);
    await tx(a, 'reconstructor', async () => {
      await a.query('UPDATE mdf_ledger_detail_owners SET order_id=2 WHERE detail_id=$1', [D]);
      await a.query(`UPDATE mdf_card_membership SET order_id=2 WHERE detail_id=$1`, [D]);
      await a.query('UPDATE mdf_card_progress SET order_id=2 WHERE progress_id=$1', [progress]);
      await asWriter(a, 'reconstructor');
      await a.query(`INSERT INTO mdf_supply_allocations(progress_id,detail_id,order_id,bath_cut_result_id,qty,state,cause_key)
        VALUES($1,$2,2,101,1,'reserved','E2E')`, [progress, D]);
    }, 'transfer');
  });

  it('agy 4: writes outside READ COMMITTED are refused', async () => {
    await a.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await asWriter(a, 'reconstructor');
    await expect(a.query(`INSERT INTO mdf_card_states(card_kind,card_id) VALUES('packet',$1)`, [`E2E-rr-${D}`])).rejects.toMatchObject({ code: '55000' });
    await a.query('ROLLBACK');
  });

  it('Codex 6: composite allocation FK, one ordinary row per balance key, distinct rounds, immutable observations', async () => {
    const progress = await seedBalance(1);
    await seedBalance(1, 'E2E-FK', D + 100000); // the other detail has its owner (order 1): only the FK can refuse
    await expect(tx(a, 'reconstructor', () => a.query(`INSERT INTO mdf_supply_allocations(progress_id,detail_id,order_id,bath_cut_result_id,qty,state,cause_key)
      VALUES($1,$2,1,101,1,'reserved','E2E')`, [progress, D + 100000]))).rejects.toMatchObject({ code: '23503' });
    await expect(tx(a, 'reconstructor', () => a.query(`INSERT INTO mdf_card_progress(card_kind,card_id,detail_id,scope,membership_generation,order_id,stage,done_qty)
      VALUES('packet','E2E-P',$1,'position',1,1,'cut',1)`, [D]))).rejects.toMatchObject({ code: '23505' });
    await tx(a, 'reconstructor', async () => {
      for (const round of [2, 3]) {
        await a.query(`INSERT INTO mdf_card_progress(card_kind,card_id,detail_id,scope,membership_generation,order_id,stage,round_id,done_qty)
          VALUES('packet','E2E-P',$1,'position',1,1,'cut',$2,1)`, [D, round]);
      }
    });
    await expect(tx(a, 'reconstructor', () => a.query(`INSERT INTO mdf_card_progress(card_kind,card_id,detail_id,scope,membership_generation,order_id,stage,round_id,done_qty)
      VALUES('packet','E2E-P',$1,'position',1,1,'cut',2,1)`, [D]))).rejects.toMatchObject({ code: '23505' });
    await tx(a, 'reconstructor', () => a.query(`INSERT INTO mdf_signal_observations(observation_key,stage,detail_id,order_id,packet_id,observed_qty,packet_rework)
      VALUES('E2E-obs','cut',$1,1,'E2E',1,false)`, [D]));
    await expect(tx(a, 'reconstructor', () => a.query(`UPDATE mdf_signal_observations SET observed_qty=2 WHERE detail_id=$1`, [D]))).rejects.toMatchObject({ code: '55000' });
  });
  it('xhigh 1: a transfer covers the whole detail — a card added concurrently under the old owner cannot commit beside it', async () => {
    await seedBalance(1, 'E2E-TA');
    // T1 (a) transfers the detail; T2 (b) adds another card of the same detail under the old owner and waits.
    await a.query('BEGIN'); await asWriter(a, 'reconstructor', 'transfer');
    await a.query('UPDATE mdf_ledger_detail_owners SET order_id=2 WHERE detail_id=$1', [D]);
    await a.query(`UPDATE mdf_card_membership SET order_id=2 WHERE detail_id=$1`, [D]);
    await a.query(`UPDATE mdf_card_progress SET order_id=2 WHERE detail_id=$1`, [D]);
    await b.query('BEGIN'); await asWriter(b, 'reconstructor');
    const add = b.query(`INSERT INTO mdf_card_membership(card_kind,card_id,detail_id,scope,membership_generation,order_id)
      VALUES('packet','E2E-TB',$1,'position',1,1)`, [D]);
    add.catch(() => undefined);
    try {
      await expectBlocked(b, a);
      await a.query('COMMIT');
      await expect(add).rejects.toMatchObject({ code: '23514' });
    } finally {
      await a.query('ROLLBACK').catch(() => undefined);
      await b.query('ROLLBACK').catch(() => undefined);
    }
    expect((await a.query(`SELECT DISTINCT order_id FROM mdf_card_membership WHERE detail_id=$1`, [D])).rows).toEqual([{ order_id: '2' }]);
  });

  it('xhigh 1: a transfer refuses at commit while another card of the detail stays with the old owner', async () => {
    await seedBalance(1, 'E2E-TC');
    await seedBalance(1, 'E2E-TD');
    await expect(tx(a, 'reconstructor', async () => {
      await a.query('UPDATE mdf_ledger_detail_owners SET order_id=2 WHERE detail_id=$1', [D]);
      await a.query(`UPDATE mdf_card_membership SET order_id=2 WHERE detail_id=$1 AND card_id='E2E-TC'`, [D]);
      await a.query(`UPDATE mdf_card_progress SET order_id=2 WHERE detail_id=$1 AND card_id='E2E-TC'`, [D]);
    }, 'transfer')).rejects.toMatchObject({ code: '23514' });
  });

  it('xhigh 3: a held consumed row and a reattribution registration of its pair do not deadlock', async () => {
    const progress = await seedBalance(1);
    const id = await tx(a, 'reconstructor', () => reserve(a, progress, 101));
    await tx(a, 'reconstructor', () => a.query(`UPDATE mdf_supply_allocations SET state='consumed' WHERE allocation_id=$1`, [id]), 'lamination_confirm');
    await a.query('BEGIN'); await asWriter(a, 'reconstructor', 'return');
    await a.query('SELECT 1 FROM mdf_supply_allocations WHERE allocation_id=$1 FOR UPDATE', [id]);
    await b.query('BEGIN'); await asWriter(b, 'reconstructor', 'reattribute', 'E2E-dl');
    const register = b.query(`INSERT INTO mdf_reattribution_ops(op_key,bath_cut_result_id,detail_id,consumed_before) VALUES('E2E-dl',101,$1,0)`, [D]);
    register.catch(() => undefined);
    try {
      await expectBlocked(b, a);
      await a.query(`UPDATE mdf_supply_allocations SET state='released' WHERE allocation_id=$1`, [id]);
      await a.query('COMMIT');
      await register; // baseline read after the wait: 0 consumed now
      await b.query('COMMIT');
    } finally {
      await a.query('ROLLBACK').catch(() => undefined);
      await b.query('ROLLBACK').catch(() => undefined);
    }
  });

  it('xhigh 6: closing a membership waits for a concurrent reservation and then refuses', async () => {
    const progress = await seedBalance(1);
    await a.query('BEGIN'); await asWriter(a, 'reconstructor');
    await reserve(a, progress, 101);
    await b.query('BEGIN'); await asWriter(b, 'reconstructor');
    const close = b.query(`UPDATE mdf_card_membership SET closed_at=now(), close_reason='removed' WHERE detail_id=$1`, [D]);
    close.catch(() => undefined);
    try {
      await expectBlocked(b, a);
      await a.query('COMMIT');
      await close;
      await expect(b.query('COMMIT')).rejects.toMatchObject({ code: '23514' });
    } finally {
      await a.query('ROLLBACK').catch(() => undefined);
      await b.query('ROLLBACK').catch(() => undefined);
    }
  });

  it('xhigh 2: triggers use their own schema, not the caller\'s search_path', async () => {
    const other = `${schema}_b`;
    try {
      await a.query(`CREATE SCHEMA ${other}`);
      await a.query(`SET search_path=${other},public`);
      await a.query(migration); // installed in `other`, mode legacy there
      await a.query(`SET search_path=${schema},public`); // this schema is in shadow
      await expect(tx(a, 'reconstructor', () => a.query(`INSERT INTO ${other}.mdf_card_states(card_kind,card_id) VALUES('packet','x')`)))
        .rejects.toMatchObject({ code: '55000' });
    } finally {
      await a.query(`SET search_path=${schema},public`);
      await a.query(`DROP SCHEMA IF EXISTS ${other} CASCADE`);
    }
  });

  it('xhigh 8: every listed allocation transition, allowed and forbidden', async () => {
    const progress = await seedBalance(3);
    const insert = (state: string) => a.query(`INSERT INTO mdf_supply_allocations(progress_id,detail_id,order_id,bath_cut_result_id,qty,state,cause_key)
      VALUES($1,$2,1,101,1,$3,'E2E') RETURNING allocation_id`, [progress, D, state]).then((r) => Number(r.rows[0].allocation_id));
    const move = (id: number, state: string) => a.query(`UPDATE mdf_supply_allocations SET state=$2 WHERE allocation_id=$1`, [id, state]);
    // insert: reserved ok; consumed only by seed (or a registered reattribution)
    const r1 = await tx(a, 'reconstructor', () => insert('reserved'));
    await expect(tx(a, 'reconstructor', () => insert('consumed'))).rejects.toMatchObject({ code: '55000' });
    await expect(tx(a, 'reconstructor', () => insert('consumed'), 'lamination_confirm')).rejects.toMatchObject({ code: '55000' });
    const seeded = await tx(a, 'seed', () => insert('consumed'), 'seed');
    // reserved → consumed only under lamination_confirm
    await expect(tx(a, 'reconstructor', () => move(r1, 'consumed'), 'return')).rejects.toMatchObject({ code: '55000' });
    await tx(a, 'reconstructor', () => move(r1, 'consumed'), 'lamination_confirm');
    // consumed → reserved / released only under return (released also by a registered reattribution)
    await expect(tx(a, 'reconstructor', () => move(r1, 'reserved'))).rejects.toMatchObject({ code: '55000' });
    await expect(tx(a, 'reconstructor', () => move(r1, 'released'))).rejects.toMatchObject({ code: '55000' });
    await tx(a, 'reconstructor', () => move(r1, 'released'), 'return');
    await tx(a, 'reconstructor', () => move(seeded, 'reserved'), 'return');
    // qty and key fields are immutable; released is terminal
    await expect(tx(a, 'reconstructor', () => a.query(`UPDATE mdf_supply_allocations SET qty=2 WHERE allocation_id=$1`, [seeded])))
      .rejects.toMatchObject({ code: '55000' });
    await expect(tx(a, 'reconstructor', () => move(r1, 'reserved'), 'return')).rejects.toMatchObject({ code: '55000' });
  });

  it('R2.1 / xhigh 8: 7 matched MDF pieces → 7 through TS and SQL; the same file named fanera → 0', async () => {
    await a.query('CREATE TEMP TABLE e2e_packet(material text, program text, key text, comments jsonb) ON COMMIT PRESERVE ROWS');
    await a.query('CREATE TEMP TABLE e2e_item(sheet text, material text, qty int) ON COMMIT PRESERVE ROWS');
    try {
      await a.query(`INSERT INTO e2e_item SELECT NULL, 'МДФ 16мм', 1 FROM generate_series(1, 7)`);
      for (const [program, expected] of [['job_16.nc', 7], ['fanera_18.nc', 0]] as const) {
        await a.query('TRUNCATE e2e_packet');
        await a.query(`INSERT INTO e2e_packet VALUES('МДФ 16мм', $1, 'k1', '[]')`, [program]);
        const sql = (await a.query(`SELECT coalesce(sum(i.qty), 0)::int AS n FROM e2e_packet p CROSS JOIN e2e_item i
          WHERE ${mdfPacketSql('p.material', 'p.program', 'p.key', 'p.comments')} AND ${mdfPacketItemSql('i.sheet', 'i.material')}`)).rows[0].n;
        const ts = classifyMdfPacket('МДФ 16мм', program, 'k1', []) ? Array.from({ length: 7 }).filter(() => classifyMdfPacketItem(null, 'МДФ 16мм')).length : 0;
        expect([sql, ts]).toEqual([expected, expected]);
      }
    } finally {
      await a.query('DROP TABLE IF EXISTS e2e_packet, e2e_item');
    }
  });
  it('xhigh-r2 1: two cards created at once under different owners — the second waits and is refused', async () => {
    await a.query('BEGIN'); await asWriter(a, 'reconstructor');
    await a.query(`INSERT INTO mdf_card_membership(card_kind,card_id,detail_id,scope,membership_generation,order_id)
      VALUES('packet','E2E-OA',$1,'position',1,1)`, [D]);
    await b.query('BEGIN'); await asWriter(b, 'reconstructor');
    const second = b.query(`INSERT INTO mdf_card_membership(card_kind,card_id,detail_id,scope,membership_generation,order_id)
      VALUES('packet','E2E-OB',$1,'position',1,2)`, [D]);
    second.catch(() => undefined);
    try {
      await expectBlocked(b, a);
      await a.query('COMMIT');
      await expect(second).rejects.toMatchObject({ code: '23514' });
    } finally {
      await a.query('ROLLBACK').catch(() => undefined);
      await second.catch(() => undefined);
      await b.query('ROLLBACK').catch(() => undefined);
    }
    expect((await a.query('SELECT order_id FROM mdf_ledger_detail_owners WHERE detail_id=$1', [D])).rows).toEqual([{ order_id: '1' }]);
  });

  it('xhigh-r2 2: a «весь заказ» declaration is never transferred; every balance row of a moved membership must move', async () => {
    await seedRow('E2E-W', { scope: 'whole_order', stage: 'whole_order' });
    await expect(tx(a, 'reconstructor', async () => {
      await a.query('UPDATE mdf_ledger_detail_owners SET order_id=2 WHERE detail_id=$1', [D]);
      await a.query(`UPDATE mdf_card_membership SET order_id=2 WHERE detail_id=$1 AND scope='whole_order'`, [D]);
    }, 'transfer')).rejects.toMatchObject({ code: '55000' });
  });

  it('xhigh-r2 3: a reservation on another card of the detail waits for a transfer and is refused, without a deadlock', async () => {
    await seedBalance(1, 'E2E-RA');
    const other = await seedBalance(1, 'E2E-RB');
    await a.query('BEGIN'); await asWriter(a, 'reconstructor', 'transfer');
    await a.query('UPDATE mdf_ledger_detail_owners SET order_id=2 WHERE detail_id=$1', [D]);
    await b.query('BEGIN'); await asWriter(b, 'reconstructor');
    const reservation = reserve(b, other, 101);
    reservation.catch(() => undefined);
    try {
      await expectBlocked(b, a);
      await a.query(`UPDATE mdf_card_membership SET order_id=2 WHERE detail_id=$1`, [D]);
      await a.query(`UPDATE mdf_card_progress SET order_id=2 WHERE detail_id=$1`, [D]);
      await a.query('COMMIT');
      await expect(reservation).rejects.toMatchObject({ code: '23514' });
    } finally {
      await a.query('ROLLBACK').catch(() => undefined);
      await reservation.catch(() => undefined);
      await b.query('ROLLBACK').catch(() => undefined);
    }
  });

  it('xhigh-r2 5: a same-named temporary table cannot impersonate the ledger mode', async () => {
    await setMode('legacy');
    await a.query("CREATE TEMP TABLE mdf_ledger_mode (singleton boolean, mode text, write_opened_at timestamptz)");
    try {
      await a.query("INSERT INTO pg_temp.mdf_ledger_mode VALUES (true, 'shadow', NULL)");
      await expect(tx(a, 'reconstructor', () => a.query(`INSERT INTO ${schema}.mdf_card_states(card_kind,card_id) VALUES('packet',$1)`, [`E2E-tmp-${D}`])))
        .rejects.toMatchObject({ code: '55000' });
    } finally {
      await a.query('DROP TABLE IF EXISTS pg_temp.mdf_ledger_mode');
    }
  });

  it('xhigh-r2 6: a mode change waits for an admitted writer; writes after it follow the new mode', async () => {
    await b.query('BEGIN'); await asWriter(b, 'reconstructor');
    await b.query(`INSERT INTO mdf_card_states(card_kind,card_id) VALUES('packet',$1)`, [`E2E-m1-${D}`]);
    const change = a.query("UPDATE mdf_ledger_mode SET mode='read_only'");
    change.catch(() => undefined);
    try {
      await expectBlocked(a, b);
      await b.query('COMMIT');
      await change;
      await expect(tx(b, 'reconstructor', () => b.query(`INSERT INTO mdf_card_states(card_kind,card_id) VALUES('packet',$1)`, [`E2E-m2-${D}`])))
        .rejects.toMatchObject({ code: '55000' });
    } finally {
      await b.query('ROLLBACK').catch(() => undefined);
      await change.catch(() => undefined);
    }
  });

  it('xhigh-r2 7: the migration probes hold on a fresh install and fail on a replica-only trigger or a moved search_path', async () => {
    const runner = readFileSync(new URL('../../../../../ops/apply-migrations.sh', import.meta.url), 'utf8');
    const block = runner.slice(runner.indexOf('315_mdf_ledger_foundation*) probe_all'), runner.indexOf(';;', runner.indexOf('315_mdf_ledger_foundation*) probe_all')));
    const probes = [...block.matchAll(/"(SELECT \(SELECT count[^"]*)"/g)].map((m) => m[1]!.replaceAll('public', schema));
    expect(probes).toHaveLength(5);
    const all = async () => Promise.all(probes.map(async (sql) => Object.values((await a.query(sql)).rows[0])[0]));
    expect(await all()).toEqual([true, true, true, true, true]);
    try {
      await a.query('ALTER TABLE mdf_supply_allocations ENABLE REPLICA TRIGGER mdf_ledger_allocation_guard');
      expect((await all())[0]).toBe(false);
      await a.query('ALTER TABLE mdf_supply_allocations ENABLE TRIGGER mdf_ledger_allocation_guard');
      await a.query('ALTER FUNCTION mdf_ledger_write_guard() RESET search_path');
      expect((await all())[3]).toBe(false);
      // xhigh-r3 7: a deferred check bound to the wrong UPDATE OF column is caught.
      await a.query('DROP TRIGGER mdf_ledger_progress_deferred_check ON mdf_card_progress');
      await a.query(`CREATE CONSTRAINT TRIGGER mdf_ledger_progress_deferred_check AFTER UPDATE OF order_id ON mdf_card_progress
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION mdf_ledger_progress_deferred_check()`);
      expect((await all())[0]).toBe(false);
      // xhigh-r4 4: an installation without the membership → owner FK is not PRESENT; re-running repairs it.
      await a.query('ALTER TABLE mdf_card_membership DROP CONSTRAINT mdf_ledger_membership_detail_owner_fk');
      expect((await all())[4]).toBe(false);
    } finally {
      await a.query('ALTER TABLE mdf_supply_allocations ENABLE TRIGGER mdf_ledger_allocation_guard');
      await setMode('legacy');
      await a.query(migration);
    }
    expect(await all()).toEqual([true, true, true, true, true]);
  });
  it('xhigh-r3 1: a transfer must close the old owner\'s «весь заказ» and zero its supply row of the detail', async () => {
    const progress = await seedBalance(1);
    await seedRow('E2E-WD', { scope: 'whole_order', stage: 'whole_order', done: 3 });
    const orderRow = await seedRow('1', { cardKind: 'order', done: 2 });
    const move = async () => {
      await a.query('UPDATE mdf_ledger_detail_owners SET order_id=2 WHERE detail_id=$1', [D]);
      await a.query(`UPDATE mdf_card_membership SET order_id=2 WHERE detail_id=$1 AND scope='position' AND card_kind<>'order'`, [D]);
      await a.query('UPDATE mdf_card_progress SET order_id=2 WHERE progress_id=$1', [progress]);
    };
    await expect(tx(a, 'reconstructor', move, 'transfer')).rejects.toMatchObject({ code: '23514' });
    await tx(a, 'reconstructor', async () => {
      await move();
      await a.query(`UPDATE mdf_card_membership SET closed_at=now(), close_reason='transferred' WHERE detail_id=$1 AND scope='whole_order'`, [D]);
      await a.query('UPDATE mdf_card_progress SET done_qty=0 WHERE progress_id=$1', [orderRow]);
    }, 'transfer');
    // A declaration added later under the old owner is refused.
    await expect(seedRow('E2E-WD2', { scope: 'whole_order', stage: 'whole_order' })).rejects.toMatchObject({ code: '23514' });
  });

  it('xhigh-r3 2: creating a balance and reserving it while a transfer waits does not deadlock', async () => {
    await tx(a, 'reconstructor', () => a.query(`INSERT INTO mdf_card_membership(card_kind,card_id,detail_id,scope,membership_generation,order_id)
      VALUES('packet','E2E-N',$1,'position',1,1)`, [D]));
    await a.query('BEGIN'); await asWriter(a, 'reconstructor');
    const progress = Number((await a.query(`INSERT INTO mdf_card_progress(card_kind,card_id,detail_id,scope,membership_generation,order_id,stage,done_qty)
      VALUES('packet','E2E-N',$1,'position',1,1,'cut',1) RETURNING progress_id`, [D])).rows[0].progress_id);
    await b.query('BEGIN'); await asWriter(b, 'reconstructor', 'transfer');
    const transfer = b.query('UPDATE mdf_ledger_detail_owners SET order_id=2 WHERE detail_id=$1', [D]);
    transfer.catch(() => undefined);
    try {
      await expectBlocked(b, a);
      await reserve(a, progress, 101);
      await a.query('COMMIT');
      await transfer;
    } finally {
      await a.query('ROLLBACK').catch(() => undefined);
      await transfer.catch(() => undefined);
      await b.query('ROLLBACK').catch(() => undefined);
    }
  });

  it('xhigh-r3 3: a registration locks the reserved rows of its pair too — a concurrent confirmation waits, no deadlock', async () => {
    const first = await seedBalance(1, 'E2E-G1');
    const second = await seedBalance(1, 'E2E-G2');
    const consumedId = await tx(a, 'reconstructor', () => reserve(a, first, 101));
    await tx(a, 'reconstructor', () => a.query(`UPDATE mdf_supply_allocations SET state='consumed' WHERE allocation_id=$1`, [consumedId]), 'lamination_confirm');
    const reservedId = await tx(a, 'reconstructor', () => reserve(a, second, 101));
    await a.query('BEGIN'); await asWriter(a, 'reconstructor', 'reattribute', 'E2E-r3');
    await a.query(`INSERT INTO mdf_reattribution_ops(op_key,bath_cut_result_id,detail_id,consumed_before) VALUES('E2E-r3',101,$1,1)`, [D]);
    await b.query('BEGIN'); await asWriter(b, 'reconstructor', 'lamination_confirm');
    const confirm = b.query(`UPDATE mdf_supply_allocations SET state='consumed' WHERE allocation_id=$1`, [reservedId]);
    confirm.catch(() => undefined);
    try {
      await expectBlocked(b, a);
      await a.query(`UPDATE mdf_supply_allocations SET state='released' WHERE allocation_id=$1`, [reservedId]);
      await a.query('COMMIT');
      await expect(confirm).rejects.toMatchObject({ code: '55000' }); // the row it waited for is released (terminal)
    } finally {
      await a.query('ROLLBACK').catch(() => undefined);
      await confirm.catch(() => undefined);
      await b.query('ROLLBACK').catch(() => undefined);
    }
  });

  it('xhigh-r3 4: balances of a closed membership generation are history (no update, no new row)', async () => {
    const progress = await seedBalance(5);
    await tx(a, 'reconstructor', () => a.query(`UPDATE mdf_card_membership SET closed_at=now(), close_reason='removed' WHERE detail_id=$1`, [D]));
    await expect(tx(a, 'reconstructor', () => a.query('UPDATE mdf_card_progress SET done_qty=0 WHERE progress_id=$1', [progress])))
      .rejects.toMatchObject({ code: '55000' });
    await expect(tx(a, 'reconstructor', () => a.query(`INSERT INTO mdf_card_progress(card_kind,card_id,detail_id,scope,membership_generation,order_id,stage,done_qty)
      VALUES('packet','E2E-P',$1,'position',1,1,'laminated',1)`, [D]))).rejects.toMatchObject({ code: '55000' });
  });

  it('xhigh-r3 6: the owner table cannot be reset alone under memberships', async () => {
    await seedBalance(1);
    await expect(tx(a, 'seed', () => a.query('TRUNCATE mdf_ledger_detail_owners'))).rejects.toMatchObject({ code: '0A000' });
  });
  it('xhigh-r4 1: after a transfer a stale write cannot revive the old owner\'s supply or card work', async () => {
    const progress = await seedBalance(1);
    const orderRow = await seedRow('1', { cardKind: 'order', done: 2 });
    await tx(a, 'reconstructor', async () => {
      await a.query('UPDATE mdf_ledger_detail_owners SET order_id=2 WHERE detail_id=$1', [D]);
      await a.query(`UPDATE mdf_card_membership SET order_id=2 WHERE detail_id=$1 AND scope='position' AND card_kind<>'order'`, [D]);
      await a.query('UPDATE mdf_card_progress SET order_id=2 WHERE progress_id=$1', [progress]);
      await a.query('UPDATE mdf_card_progress SET done_qty=0 WHERE progress_id=$1', [orderRow]);
    }, 'transfer');
    await expect(tx(a, 'reconstructor', () => a.query('UPDATE mdf_card_progress SET done_qty=2 WHERE progress_id=$1', [orderRow])))
      .rejects.toMatchObject({ code: '23514' });
    await expect(tx(a, 'reconstructor', () => a.query(`INSERT INTO mdf_card_progress(card_kind,card_id,detail_id,scope,membership_generation,order_id,stage,done_qty)
      VALUES('order','1',$1,'position',1,1,'laminated',1)`, [D]))).rejects.toMatchObject({ code: '23514' });
  });

  it('xhigh-r4 3: a reservation created after a registration does not deadlock with it', async () => {
    const source = await seedBalance(1, 'E2E-S');
    const spare = await seedBalance(2, 'E2E-F');
    const consumedId = await tx(a, 'reconstructor', () => reserve(a, source, 101));
    await tx(a, 'reconstructor', () => a.query(`UPDATE mdf_supply_allocations SET state='consumed' WHERE allocation_id=$1`, [consumedId]), 'lamination_confirm');
    await a.query('BEGIN'); await asWriter(a, 'reconstructor', 'reattribute', 'E2E-r4');
    await a.query(`INSERT INTO mdf_reattribution_ops(op_key,bath_cut_result_id,detail_id,consumed_before) VALUES('E2E-r4',101,$1,1)`, [D]);
    await b.query('BEGIN'); await asWriter(b, 'reconstructor');
    // A plain reservation takes no pair lock: it does not wait for the registration and holds the balance briefly.
    const reservation = reserve(b, spare, 101);
    reservation.catch(() => undefined);
    try {
      await reservation;
      await b.query('COMMIT');
      await a.query(`UPDATE mdf_supply_allocations SET state='released' WHERE allocation_id=$1`, [consumedId]);
      await a.query(`INSERT INTO mdf_supply_allocations(progress_id,detail_id,order_id,bath_cut_result_id,qty,state,cause_key)
        VALUES($1,$2,1,101,1,'consumed','E2E-move')`, [spare, D]);
      await a.query('COMMIT');
    } finally {
      await a.query('ROLLBACK').catch(() => undefined);
      await reservation.catch(() => undefined);
      await b.query('ROLLBACK').catch(() => undefined);
    }
    expect((await a.query(`SELECT state, sum(qty)::int AS n FROM mdf_supply_allocations WHERE detail_id=$1 AND state<>'released' GROUP BY state ORDER BY state`, [D])).rows)
      .toEqual([{ state: 'consumed', n: 1 }, { state: 'reserved', n: 1 }]);
  });
  it('xhigh-r5 2: two transactions reserving from one balance into two baths do not deadlock', async () => {
    const source = await seedBalance(3);
    await a.query('BEGIN'); await asWriter(a, 'reconstructor');
    await reserve(a, source, 201);
    await b.query('BEGIN'); await asWriter(b, 'reconstructor');
    const other = reserve(b, source, 202);
    other.catch(() => undefined);
    try {
      await expectBlocked(b, a);
      await reserve(a, source, 202);
      await a.query('COMMIT');
      await other;
      await b.query('COMMIT');
    } finally {
      await a.query('ROLLBACK').catch(() => undefined);
      await other.catch(() => undefined);
      await b.query('ROLLBACK').catch(() => undefined);
    }
    expect((await a.query(`SELECT sum(qty)::int AS n FROM mdf_supply_allocations WHERE progress_id=$1 AND state='reserved'`, [source])).rows)
      .toEqual([{ n: 3 }]);
  });

  it('xhigh-r5 6: membership and balance rows cannot be deleted or re-keyed', async () => {
    const progress = await seedBalance(1);
    await expect(tx(a, 'reconstructor', () => a.query('DELETE FROM mdf_card_membership WHERE detail_id=$1', [D]))).rejects.toMatchObject({ code: '55000' });
    await expect(tx(a, 'reconstructor', () => a.query('DELETE FROM mdf_card_progress WHERE progress_id=$1', [progress]))).rejects.toMatchObject({ code: '55000' });
    await expect(tx(a, 'reconstructor', () => a.query(`UPDATE mdf_card_membership SET card_id='E2E-other' WHERE detail_id=$1`, [D]))).rejects.toMatchObject({ code: '55000' });
    await expect(tx(a, 'reconstructor', () => a.query(`UPDATE mdf_card_progress SET stage='laminated' WHERE progress_id=$1`, [progress]))).rejects.toMatchObject({ code: '55000' });
    await expect(tx(a, 'reconstructor', () => a.query('DELETE FROM mdf_ledger_detail_owners WHERE detail_id=$1', [D]))).rejects.toMatchObject({ code: '55000' });
  });

  it('xhigh-r5 6 / R3.5: a registered 2 → 1+1 reattribution commits with Σ consumed preserved', async () => {
    const source = await seedBalance(2, 'E2E-S2');
    const f1 = await seedBalance(1, 'E2E-F1');
    const f2 = await seedBalance(1, 'E2E-F2');
    const id = await tx(a, 'reconstructor', () => reserve(a, source, 101, 2));
    await tx(a, 'reconstructor', () => a.query(`UPDATE mdf_supply_allocations SET state='consumed' WHERE allocation_id=$1`, [id]), 'lamination_confirm');
    await tx(a, 'reconstructor', async () => {
      await a.query(`INSERT INTO mdf_reattribution_ops(op_key,bath_cut_result_id,detail_id,consumed_before) VALUES('E2E-split',101,$1,2)`, [D]);
      await a.query(`UPDATE mdf_supply_allocations SET state='released' WHERE allocation_id=$1`, [id]);
      for (const target of [f1, f2]) {
        await a.query(`INSERT INTO mdf_supply_allocations(progress_id,detail_id,order_id,bath_cut_result_id,qty,state,cause_key)
          VALUES($1,$2,1,101,1,'consumed','E2E-split')`, [target, D]);
      }
    }, 'reattribute', 'E2E-split');
    expect((await a.query(`SELECT count(*)::int AS n, sum(qty)::int AS q FROM mdf_supply_allocations WHERE detail_id=$1 AND state='consumed'`, [D])).rows)
      .toEqual([{ n: 2, q: 2 }]);
  });
});
