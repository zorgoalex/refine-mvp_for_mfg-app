import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '326_doweling_order_design_engineer_optional.sql'), 'utf8');
const down = readFileSync(resolve(__dirname, '../rollback/326_doweling_order_design_engineer_optional.down.sql'), 'utf8');
const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)('migration 326 (PostgreSQL, isolated schema)', () => {
  const schema = `e2e_migr_326_${randomUUID().replaceAll('-', '')}`;
  const db = new Client({ connectionString: databaseUrl });
  const scoped = (text: string) => text.replaceAll('public.', `"${schema}".`);
  const engineer = async (id: number) => (await db.query('SELECT design_engineer_id FROM doweling_orders WHERE doweling_order_id = $1', [id])).rows[0].design_engineer_id;
  const nullable = async () => !(await db.query(
    `SELECT attnotnull FROM pg_attribute WHERE attrelid = '"${schema}".doweling_orders'::regclass AND attname = 'design_engineer_id'`)).rows[0].attnotnull;

  beforeAll(async () => {
    await db.connect();
    await db.query(`CREATE SCHEMA "${schema}"; SET search_path = "${schema}";
      CREATE TABLE employees(employee_id bigint PRIMARY KEY);
      INSERT INTO employees VALUES (1), (2);
      CREATE TABLE doweling_orders(doweling_order_id bigint PRIMARY KEY,
        design_engineer_id bigint NOT NULL REFERENCES employees(employee_id), operator_id bigint)`);
  });
  afterAll(async () => { try { await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await db.end(); } });
  beforeEach(async () => {
    await db.query('TRUNCATE doweling_orders; INSERT INTO doweling_orders VALUES (10, 1, 1)');
  });

  it('lets a card have no engineer, keeps a set one, and is rerun-safe', async () => {
    await db.query(scoped(sql));
    await db.query(scoped(sql));
    expect(await nullable()).toBe(true);

    await db.query('INSERT INTO doweling_orders VALUES (11, NULL, NULL)');
    await db.query('UPDATE doweling_orders SET design_engineer_id = 2 WHERE doweling_order_id = 11');
    expect(Number(await engineer(11))).toBe(2);
    await db.query('UPDATE doweling_orders SET design_engineer_id = 1 WHERE doweling_order_id = 11');
    await db.query('UPDATE doweling_orders SET operator_id = NULL WHERE doweling_order_id = 11');

    await expect(db.query('UPDATE doweling_orders SET design_engineer_id = NULL WHERE doweling_order_id = 10'))
      .rejects.toMatchObject({ code: '23514', constraint: 'chk_doweling_orders_design_engineer_kept' });
    await expect(db.query('INSERT INTO doweling_orders VALUES (12, 99, NULL)')).rejects.toMatchObject({ code: '23503' });
    expect(Number(await engineer(10))).toBe(1);
  });

  it('the rollback is refused while a card has no engineer and leaves the protection in place', async () => {
    await db.query(scoped(sql));
    await db.query('INSERT INTO doweling_orders VALUES (11, NULL, NULL)');

    await expect(db.query(scoped(down))).rejects.toThrow('Откат 326 отклонён');
    await db.query('ROLLBACK');
    expect(await nullable()).toBe(true);
    await expect(db.query('UPDATE doweling_orders SET design_engineer_id = NULL WHERE doweling_order_id = 10'))
      .rejects.toMatchObject({ constraint: 'chk_doweling_orders_design_engineer_kept' });

    await db.query('UPDATE doweling_orders SET design_engineer_id = 2 WHERE doweling_order_id = 11');
    await db.query(scoped(down));
    expect(await nullable()).toBe(false);
    await expect(db.query('INSERT INTO doweling_orders VALUES (13, NULL, NULL)')).rejects.toMatchObject({ code: '23502' });
  });
});
