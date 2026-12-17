import { describe, expect, it } from 'vitest';
import { DbReaderSqlRejectedError, normalizeSql, validateAgentSql, validateParams, type SqlRejectReason } from './db-reader-sql';

async function reason(sql: string): Promise<SqlRejectReason | 'ok'> {
  try {
    await validateAgentSql(sql);
    return 'ok';
  } catch (error) {
    if (error instanceof DbReaderSqlRejectedError) return error.reason;
    throw error;
  }
}

describe('agent SQL: allowed', () => {
  it.each([
    'SELECT order_id, order_name FROM orders WHERE order_id = $1',
    'select o.order_id, count(*) from public.orders o join order_details d using (order_id) group by 1 order by 2 desc limit 10',
    'WITH recent AS (SELECT * FROM orders WHERE created_at > now() - interval \'7 days\') SELECT count(*) FROM recent',
    'SELECT date_trunc(\'month\', created_at) m, sum(total_amount) FROM orders GROUP BY 1',
    'SELECT extract(year FROM created_at), coalesce(note, \'\'), greatest(1, 2), nullif(a, b) FROM orders',
    'SELECT jsonb_build_object(\'id\', order_id), row_number() OVER (ORDER BY order_id) FROM orders',
    'SELECT * FROM generate_series(1, 10) g',
    'SELECT x FROM orders, LATERAL unnest(ARRAY[1,2]) x',
    'SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = \'public\'',
    'SELECT c.relname, obj_description(c.oid) FROM pg_catalog.pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace',
    'SELECT 1 WHERE \'a\' ILIKE \'A\' AND 2 BETWEEN 1 AND 3 AND 3 IN (1, 2, 3) AND NOT EXISTS (SELECT 1 FROM orders)',
    'SELECT name FROM clients WHERE name ~* $1 UNION ALL SELECT name FROM suppliers',
    'VALUES (1), (2)',
    'SELECT created_at AT TIME ZONE \'Asia/Almaty\' FROM orders',
    'SELECT pg_catalog.lower(name) FROM clients',
  ])('%s', async (sql) => {
    expect(await reason(sql)).toBe('ok');
  });
});

describe('agent SQL: refused', () => {
  it.each<[string, SqlRejectReason]>([
    ['SELECT 1; SELECT 2', 'not_one_statement'],
    ['', 'syntax'],
    ['SELEC 1', 'syntax'],
    ['UPDATE orders SET order_name = \'x\'', 'not_select'],
    ['DELETE FROM orders', 'not_select'],
    ['SET statement_timeout = 0', 'not_select'],
    ['COPY orders TO STDOUT', 'not_select'],
    ['EXPLAIN ANALYZE SELECT 1', 'not_select'],
    ['WITH d AS (DELETE FROM orders RETURNING *) SELECT * FROM d', 'not_select'],
    ['SELECT * INTO new_orders FROM orders', 'into'],
    ['SELECT * FROM orders FOR UPDATE', 'locking'],
    ['SELECT * FROM orders FOR SHARE', 'locking'],
    // nested execution and side effects
    ['SELECT query_to_xml(\'select * from users\', true, true, \'\')', 'function_not_allowed'],
    ['SELECT table_to_xml(\'users\', true, true, \'\')', 'function_not_allowed'],
    ['SELECT * FROM cursor_to_xml(\'c\', 1, true, true, \'\')', 'function_not_allowed'],
    ['SELECT pg_advisory_lock(1)', 'function_not_allowed'],
    ['SELECT set_config(\'search_path\', \'x\', false)', 'function_not_allowed'],
    ['SELECT pg_terminate_backend(1)', 'function_not_allowed'],
    ['SELECT pg_sleep(100)', 'function_not_allowed'],
    ['SELECT PG_SLEEP(1)', 'function_not_allowed'],
    ['SELECT "pg_sleep"(1)', 'function_not_allowed'],
    ['SELECT pg_read_file(\'/etc/passwd\')', 'function_not_allowed'],
    ['SELECT lo_import(\'/etc/passwd\')', 'function_not_allowed'],
    ['SELECT dblink(\'x\', \'y\')', 'function_not_allowed'],
    ['SELECT current_setting(\'is_superuser\')', 'function_not_allowed'],
    ['SELECT public.lower(name) FROM clients', 'function_not_allowed'],
    ['SELECT db_reader.gate()', 'function_not_allowed'],
    ['SELECT * FROM db_reader.gate()', 'function_not_allowed'],
    ['SELECT digest(\'x\', \'sha256\')', 'function_not_allowed'],
    ['SELECT crypt(\'x\', gen_salt(\'bf\'))', 'function_not_allowed'],
    ['SELECT postgres_fdw_get_connections()', 'function_not_allowed'],
    ['SELECT * FROM orders ORDER BY (SELECT pg_sleep(1))', 'function_not_allowed'],
    ['SELECT * FROM orders, LATERAL (SELECT pg_sleep(1)) s', 'function_not_allowed'],
    ['SELECT xmlelement(name x)', 'construct_not_allowed'],
    ['SELECT * FROM orders TABLESAMPLE SYSTEM (10)', 'construct_not_allowed'],
    // catalogue: no sessions, locks, statistics, function sources, other schemas
    ['SELECT * FROM pg_stat_activity', 'relation_not_allowed'],
    ['SELECT * FROM pg_catalog.pg_stat_activity', 'relation_not_allowed'],
    ['SELECT * FROM pg_locks', 'relation_not_allowed'],
    ['SELECT prosrc FROM pg_proc', 'relation_not_allowed'],
    ['SELECT * FROM pg_authid', 'relation_not_allowed'],
    ['SELECT * FROM information_schema.routines', 'relation_not_allowed'],
    ['SELECT * FROM db_reader.query_log', 'relation_not_allowed'],
    ['SELECT * FROM other_db.public.orders', 'relation_not_allowed'],
    ['SELECT 1 FROM orders WHERE 1 OPERATOR(public.=) 1', 'operator_not_allowed'],
    ['SELECT 1 INTO tmp UNION SELECT 2', 'into'],
    ['SELECT 1 UNION SELECT 1 INTO tmp', 'into'],
    ['(SELECT 1 FROM orders FOR UPDATE) UNION SELECT 1', 'locking'],
    ['SELECT 1 UNION (SELECT 1 FROM orders FOR SHARE)', 'locking'],
    ['SELECT (o.order_name).show_trgm FROM orders o', 'construct_not_allowed'],
    ['SELECT (ROW(1)).pg_typeof', 'construct_not_allowed'],
    ['SELECT q.s.pg_sleep FROM (SELECT 1.0::float8 AS s) q', 'construct_not_allowed'],
    ['SELECT public.orders.order_id.pg_advisory_lock FROM public.orders', 'construct_not_allowed'],
    ['SELECT public.orders.order_id FROM public.orders', 'construct_not_allowed'],
    ['SELECT * FROM orders ORDER BY order_id USING OPERATOR(public.<)', 'operator_not_allowed'],
  ])('%s → %s', async (sql, expected) => {
    expect(await reason(sql)).toBe(expected);
  });

  it('refuses SQL longer than 16 KB', async () => {
    expect(await reason(`SELECT ${'1,'.repeat(9000)}1`)).toBe('too_long');
  });
});

describe('agent SQL: parameters', () => {
  it('accepts strings ≤ 1 KB, numbers, booleans and null; refuses the rest', () => {
    expect(validateParams(undefined)).toEqual([]);
    expect(validateParams(['a', 1, true, null])).toEqual(['a', 1, true, null]);
    expect(() => validateParams(['x'.repeat(1025)])).toThrow(DbReaderSqlRejectedError);
    expect(() => validateParams([{}])).toThrow(DbReaderSqlRejectedError);
    expect(() => validateParams([Number.NaN])).toThrow(DbReaderSqlRejectedError);
    expect(() => validateParams(new Array(51).fill(1))).toThrow(DbReaderSqlRejectedError);
    expect(() => validateParams('x')).toThrow(DbReaderSqlRejectedError);
  });
});

describe('agent SQL: the journal form', () => {
  it('replaces literals by $n after the agent parameters, drops comments, keeps quoted identifiers', async () => {
    const result = await validateAgentSql(
      "SELECT \"Order\".x, 'secret value', 42, E'it\\'s', $$dollar$$ -- note 'x'\nFROM orders \"Order\" /* hidden 7 */ WHERE id = $2 AND d > date '2026-01-01'",
    );
    expect(result.normalized).toBe('SELECT "Order".x, $3, $4, $5, $6 FROM orders "Order" WHERE id = $2 AND d > date $7');
    expect(result.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    const same = await validateAgentSql('select "Order".x, \'other\', 1, E\'a\', $$b$$ from orders "Order" where id = $2 and d > date \'2025-01-01\'');
    expect(same.normalized?.toLowerCase()).toBe(result.normalized?.toLowerCase());
  });

  it('cuts literals by UTF-8 byte offsets (Cyrillic before a literal does not shift it)', async () => {
    const result = await validateAgentSql("SELECT 'кухня' AS a, 7 AS b FROM orders WHERE order_name ILIKE 'шкаф%'");
    expect(result.normalized).toBe('SELECT $1 AS a, $2 AS b FROM orders WHERE order_name ILIKE $3');
  });

  it('runs the statement itself: a trailing semicolon and text after it are dropped', async () => {
    expect((await validateAgentSql('SELECT 1 AS a; -- tail')).sql).toBe('SELECT 1 AS a');
    expect((await validateAgentSql("  SELECT 'ё' AS a ;")).sql).toBe("  SELECT 'ё' AS a ");
  });

  it('a string split over lines (one constant for the parser) and nested comments never reach the journal', async () => {
    const split = await validateAgentSql("SELECT 'a'\n'secret_phone'");
    expect(split.normalized).toBeNull();
    expect(split.fingerprint).toBeNull();
    const nested = await validateAgentSql('SELECT /* outer /* inner */ secret_comment */ 1');
    expect(nested.normalized).toBe('SELECT $1');
    expect(JSON.stringify(await validateAgentSql("SELECT 'x' AS a /* /* deep */ 'y' */"))).not.toContain('secret');
  });

  it('keeps array subscripts and .* on a parenthesized expression', async () => {
    await expect(validateAgentSql('SELECT (ARRAY[1,2])[1]')).resolves.toBeTruthy();
    await expect(validateAgentSql('SELECT (o).* FROM orders o')).resolves.toBeTruthy();
  });

  it('booleans, "$digits" inside a literal and numbers with separators leave no value in the journal', async () => {
    expect((await validateAgentSql('SELECT TRUE AS flag, false AS b')).normalized).toBe('SELECT $1 AS flag, $2 AS b');
    expect((await validateAgentSql("SELECT '$12345' AS amount WHERE id = $2")).normalized).toBe('SELECT $3 AS amount WHERE id = $2');
    const separated = (await validateAgentSql('SELECT .1_2345 AS a, 1_000.5 AS b')).normalized;
    expect(separated === null || !/[0-9]{2,}/.test(separated.replace(/\$\d+/g, ''))).toBe(true);
  });

  it('the journal text is at most 4 KB of UTF-8, cut on a character boundary', async () => {
    const wide = `SELECT ${Array.from({ length: 400 }, (_, i) => `"столбец_${i}"`).join(', ')} FROM orders`;
    const result = await validateAgentSql(wide);
    expect(Buffer.byteLength(result.normalized ?? '')).toBeLessThanOrEqual(4096);
    expect(result.normalized?.endsWith('…')).toBe(true);
    expect(result.normalized).not.toContain('\uFFFD');
  });

  it('a line comment ends at CR as well: a block comment hidden after it never reaches the journal', async () => {
    const result = await validateAgentSql('SELECT 1 -- note\r/*\nAS "internal memo" -- */');
    expect(result.normalized ?? '').not.toContain('internal memo');
    expect(result.normalized).toBe('SELECT $1');
  });

  it('EXTRACT(field FROM …) keeps a journal form', async () => {
    expect((await validateAgentSql("SELECT extract(year FROM created_at) FROM orders WHERE note = 'x'")).normalized)
      .toBe('SELECT extract($1 FROM created_at) FROM orders WHERE note = $2');
  });

  it('integers beyond 2^53 (already rounded by JSON) are refused — exact big integers travel as strings', () => {
    expect(() => validateParams([9007199254740993])).toThrow(DbReaderSqlRejectedError);
    expect(validateParams(['9007199254740993', 9007199254740991, 1.5])).toEqual(['9007199254740993', 9007199254740991, 1.5]);
  });

  it('never keeps a literal value; an unparseable literal gives no normalized text', () => {
    expect(normalizeSql("SELECT 'a", [7])).toBeNull();
  });
});
