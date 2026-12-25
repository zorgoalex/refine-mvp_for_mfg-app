import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { Client } from 'pg';
import { afterAll, beforeAll, expect, it, describe } from 'vitest';
import { RequestContextService } from '../common/request-context/request-context.service';
import type { BackendEnv } from '../config/env.validation';
import type { PerformanceQueryTelemetryService } from '../performance/performance-query-telemetry.service';
import { DatabaseService } from './database.service';

const databaseUrl = process.env.TEST_DATABASE_URL;

/** A SERIALIZABLE command of an HTTP request that locks its tables first reads what was committed before the lock was granted. */
describe.skipIf(!databaseUrl)('DatabaseService: LOCK TABLE before the snapshot (PostgreSQL)', () => {
  const table = `e2e_lock_snapshot_${randomUUID().replaceAll('-', '')}`;
  const writer = new Client({ connectionString: databaseUrl });
  const contexts = new RequestContextService();
  let database: DatabaseService;

  beforeAll(async () => {
    await writer.connect();
    await writer.query(`CREATE TABLE ${table}(v int)`);
    const values: Partial<BackendEnv> = { DATABASE_URL: databaseUrl, DATABASE_QUERY_TIMEOUT_MS: 10_000, DATABASE_SSL: false, DATABASE_POOL_MIN: 0, DATABASE_POOL_MAX: 2 };
    database = new DatabaseService({ get: (key: keyof BackendEnv) => values[key] } as ConfigService<BackendEnv, true>,
      { measure: <T>(_sql: string, operation: () => Promise<T>) => operation() } as PerformanceQueryTelemetryService, contexts);
  });
  afterAll(async () => {
    await database?.onModuleDestroy();
    try { await writer.query(`DROP TABLE IF EXISTS ${table}`); } finally { await writer.end(); }
  });

  it('sees the row of the writer the lock waited for, and keeps the request id for the audit triggers', async () => {
    await writer.query('BEGIN');
    await writer.query(`INSERT INTO ${table} VALUES (1)`);
    const command = contexts.run({ requestId: 'req_lock_it', method: 'POST', route: '/api/v1/*' }, () => database.transaction(async (tx) => {
      await tx.query(`LOCK TABLE ${table} IN SHARE ROW EXCLUSIVE MODE`);
      return (await tx.query<{ rows: number; request_id: string; isolation: string }>(
        `SELECT (SELECT count(*)::int FROM ${table}) AS rows, current_setting('erp.request_id') AS request_id, current_setting('transaction_isolation') AS isolation`)).rows[0];
    }, { isolation: 'serializable' }));
    // The command is really waiting for the writer before the writer commits.
    for (let i = 0; ; i += 1) {
      const waiting = (await writer.query('SELECT 1 FROM pg_locks WHERE relation = $1::regclass AND NOT granted', [table])).rowCount;
      if (waiting) break;
      if (i > 100) throw new Error('the command did not reach the lock');
      await new Promise((resolve) => { setTimeout(resolve, 50); });
    }
    await writer.query('COMMIT');
    expect(await command).toEqual({ rows: 1, request_id: 'req_lock_it', isolation: 'serializable' });
  });
});
