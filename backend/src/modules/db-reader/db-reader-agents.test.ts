import { describe, expect, it } from 'vitest';
import { DbReaderAgentsRepository, DbReaderQueryLog, DENIAL_WINDOWS_MAX, sha256 } from './db-reader-agents';

interface Call { text: string; params: readonly unknown[]; options?: unknown }

function fakeDb(answers: Array<{ match: RegExp; rows?: unknown[]; rowCount?: number }> = []) {
  const calls: Call[] = [];
  return {
    calls,
    db: {
      query: async (text: string, params: readonly unknown[] = [], options?: unknown) => {
        calls.push({ text, params, options });
        const answer = answers.find((a) => a.match.test(text));
        return { rows: answer?.rows ?? [], rowCount: answer?.rowCount ?? (answer?.rows?.length ?? 0) };
      },
    },
  };
}

describe('agent keys', () => {
  it('a key is looked up by its SHA-256 with the current epoch and not revoked; the key itself is never sent', async () => {
    const key = 'k'.repeat(43);
    const { db, calls } = fakeDb([{ match: /FROM db_reader\.agents/, rows: [{ agent_id: 'a1', name: 'Агент', key_sha256: sha256(key) }] }]);
    const repo = new DbReaderAgentsRepository(db as never);
    expect(await repo.findActiveByKey(key, 'e1')).toEqual({ agentId: 'a1', name: 'Агент' });
    expect(calls[0].text).toMatch(/revoked_at IS NULL AND key_epoch = \$2/);
    expect(calls[0].params).toEqual([sha256(key), 'e1']);
    expect(JSON.stringify(calls)).not.toContain(key);
  });

  it('a row whose hash does not match (another key) is not an agent', async () => {
    const { db } = fakeDb([{ match: /FROM db_reader\.agents/, rows: [{ agent_id: 'a1', name: 'x', key_sha256: sha256('other') }] }]);
    expect(await new DbReaderAgentsRepository(db as never).findActiveByKey('k'.repeat(43), 'e1')).toBeNull();
  });
});

describe('the query journal', () => {
  it('start writes a started row with the normalized SQL only; finish updates only that started row, with a timeout', async () => {
    const { db, calls } = fakeDb([{ match: /^UPDATE db_reader\.query_log/, rowCount: 1 }]);
    const log = new DbReaderQueryLog(db as never);
    const handle = await log.start({
      agentId: 'a1', requestId: 'r1', endpoint: 'query', fingerprint: 'f', normalized: 'SELECT $1', clientIp: '100.64.0.9',
    });
    await log.finish(handle, { outcome: 'ok', rowCount: 3, truncated: false, durationMs: 12 }, 1500);
    expect(calls[0].text).toMatch(/INSERT INTO db_reader\.query_log[\s\S]*'started'/);
    expect(calls[0].params).toContain('SELECT $1');
    expect(calls[1].text).toMatch(/WHERE logged_at = \$1 AND query_id = \$2 AND outcome = 'started'/);
    expect(calls[1].params.slice(0, 2)).toEqual([handle.loggedAt, handle.queryId]);
    expect(calls[1].options).toEqual({ timeoutMs: 1500 });
  });

  it('finish of a row that is not started any more (or never was) throws — the caller must not give out data', async () => {
    const { db } = fakeDb([{ match: /^UPDATE db_reader\.query_log/, rowCount: 0 }]);
    const log = new DbReaderQueryLog(db as never);
    await expect(log.finish({ loggedAt: new Date(), queryId: 'q' }, { outcome: 'ok' })).rejects.toThrow(/started row was not found/);
  });

  it('an address that is not an IP is not written (the INET column would fail the request)', async () => {
    const { db, calls } = fakeDb();
    const log = new DbReaderQueryLog(db as never);
    await log.start({ agentId: 'a1', requestId: null, endpoint: 'me', clientIp: '100.64.0.1:54321' });
    await log.start({ agentId: 'a1', requestId: null, endpoint: 'me', clientIp: '100.64.0.1' });
    expect(calls[0].params.at(-1)).toBeNull();
    expect(calls[1].params.at(-1)).toBe('100.64.0.1');
  });

  it('denials: one row per (reason, address) an hour; refusals: one per (agent, reason) in 10 minutes, whichever endpoint', async () => {
    const { db, calls } = fakeDb();
    const log = new DbReaderQueryLog(db as never);
    await log.denied('auth', 'unknown_or_revoked_key', '100.64.0.9', null);
    await log.denied('auth', 'unknown_or_revoked_key', '100.64.0.9', null);
    await log.denied('auth', 'unknown_or_revoked_key', '100.64.0.10', null);
    await log.refused('a1', 'daily_quota', null, null, 'query');
    await log.refused('a1', 'daily_quota', null, null, 'rows');
    await log.refused('a2', 'daily_quota', null, null, 'rows');
    expect(calls).toHaveLength(4);
    expect(calls.every((call) => !call.params.some((p) => typeof p === 'string' && /SELECT/i.test(p)))).toBe(true);
  });

  it('a refusal row that failed to be written does not suppress the next one', async () => {
    let fail = true;
    const calls: string[] = [];
    const db = { query: async (text: string) => { calls.push(text); if (fail) { fail = false; throw new Error('db down'); } return { rows: [], rowCount: 1 }; } };
    const log = new DbReaderQueryLog(db as never);
    await log.denied('auth', 'key_required', '100.64.0.9', null);
    await log.denied('auth', 'key_required', '100.64.0.9', null);
    expect(calls).toHaveLength(2);
    await log.denied('auth', 'key_required', '100.64.0.9', null);
    expect(calls).toHaveLength(2); // the second one was written: now suppressed
  });

  it('under capacity pressure only the oldest window goes — a fresh one keeps suppressing', async () => {
    const { db, calls } = fakeDb();
    const log = new DbReaderQueryLog(db as never);
    await log.refused('watched', 'minute_limit', null, null);
    for (let i = 0; i < DENIAL_WINDOWS_MAX + 5; i += 1) await log.denied('auth', 'key_required', `100.64.${Math.floor(i / 250)}.${i % 250}`, null);
    const before = calls.length;
    // the window of the first refusal was the oldest and may be gone; the latest denial is still suppressed
    await log.denied('auth', 'key_required', `100.64.${Math.floor((DENIAL_WINDOWS_MAX + 4) / 250)}.${(DENIAL_WINDOWS_MAX + 4) % 250}`, null);
    expect(calls.length).toBe(before);
  });

  it('housekeeping keeps partitions, closes interrupted rows and pauses the connector when the journal is too large', async () => {
    const small = fakeDb([{ match: /pg_partition_tree/, rows: [{ bytes: '1000' }] }]);
    await new DbReaderQueryLog(small.db as never).housekeeping(10_000);
    expect(small.calls.map((c) => c.text.split('\n')[0].trim())).toEqual([
      'SELECT db_reader.ensure_query_log_partitions(7)',
      'SELECT db_reader.drop_old_query_log_partitions(30)',
      "UPDATE db_reader.query_log SET outcome = 'interrupted', finished_at = now()",
      'SELECT coalesce(sum(pg_total_relation_size(relid)), 0)::bigint::text AS bytes',
    ]);
    const big = fakeDb([{ match: /pg_partition_tree/, rows: [{ bytes: String(2 * 1024 ** 3) }] }]);
    await new DbReaderQueryLog(big.db as never).housekeeping(1024 ** 3);
    expect(big.calls.at(-1)?.text).toMatch(/UPDATE db_reader\.state SET operator_paused = true/);
  });
});
