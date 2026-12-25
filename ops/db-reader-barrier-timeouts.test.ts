import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const BARRIER = fileURLToPath(new URL('./db-reader/migration-barrier.sh', import.meta.url));

// Source the barrier with stubs of the runner's helpers and call one of its functions.
function call(fn: string, env: Record<string, string> = {}, withRunnerLimits = true): string {
  const runnerLimits = withRunnerLimits
    ? `pg_session_limits() {
         [ -z "\${LOCK_TIMEOUT:-}" ] || printf "SET lock_timeout = '%s';\\n" "$LOCK_TIMEOUT"
         [ -z "\${STATEMENT_TIMEOUT:-}" ] || printf "SET statement_timeout = '%s';\\n" "$STATEMENT_TIMEOUT"
       }`
    : '';
  const script = `
    set -u
    _exec() { printf 'STDIN<%s>\n' "$(cat | tr '\n' ' ')"; }; err() { :; }; die() { echo "DIE $*"; exit 9; }
    pg_query() { printf 'QUERY<%s>\\n' "$1"; }
    ${runnerLimits}
    source "${BARRIER}"
    ${fn}
  `;
  const r = spawnSync('bash', ['-c', script], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr || r.stdout);
  return r.stdout.trim();
}

describe('migration barrier: the operator timeouts', () => {
  it('every barrier query carries --lock-timeout / --statement-timeout of the runner', () => {
    // separate statements on stdin (like pg_apply_file), not one -c string
    const out = call(`dbr_q "SELECT 1;"`, { LOCK_TIMEOUT: '5s', STATEMENT_TIMEOUT: '60s' });
    expect(out).toBe("STDIN<SET lock_timeout = '5s'; SET statement_timeout = '60s'; SELECT 1; >");
  });

  it('without the flags (or with a runner that has none) a query is sent as before', () => {
    expect(call(`dbr_q "SELECT 1;"`)).toBe('QUERY<SELECT 1;>');
    expect(call(`dbr_q "SELECT 1;"`, { LOCK_TIMEOUT: '5s' }, false)).toBe('QUERY<SELECT 1;>');
  });

  it('the advisory-lock session gets the values as given; the shell waits the shorter one, rounded up', () => {
    expect(call('dbr_lock_session_settings', { LOCK_TIMEOUT: '500ms' })).toBe("SET lock_timeout = '500ms';");
    expect(call('dbr_lock_wait_s', { LOCK_TIMEOUT: '500ms' })).toBe('1');
    expect(call('dbr_lock_wait_s', { LOCK_TIMEOUT: '2min' })).toBe('120');
    expect(call('dbr_lock_wait_s', { LOCK_TIMEOUT: '30s', STATEMENT_TIMEOUT: '5s' })).toBe('5');
    expect(call('dbr_lock_session_settings', { STATEMENT_TIMEOUT: '5s' })).toBe("SET lock_timeout = '120s';\nSET statement_timeout = '5s';");
    expect(call('dbr_lock_wait_s', { STATEMENT_TIMEOUT: '5s' })).toBe('5');
  });

  it('absent or invalid values fall back to 120 s, never to an unbounded 0', () => {
    expect(call('dbr_lock_wait_s')).toBe('120');
    for (const bad of ['0s', '0ms', 'yes', '5', '-1s']) {
      expect(call('dbr_lock_wait_s', { LOCK_TIMEOUT: bad })).toBe('120');
      expect(call('dbr_lock_session_settings', { LOCK_TIMEOUT: bad })).toBe("SET lock_timeout = '120s';");
    }
  });

  it('replica queries are bounded on the server too', () => {
    expect(call('dbr_replica_pgoptions')).toBe('-c statement_timeout=10s');
    // capped below the host timeout of each replica probe
    expect(call('dbr_replica_pgoptions', { LOCK_TIMEOUT: '5s', STATEMENT_TIMEOUT: '60s' })).toBe('-c lock_timeout=5s -c statement_timeout=20s');
    expect(call('dbr_replica_pgoptions', { STATEMENT_TIMEOUT: '15s' })).toBe('-c statement_timeout=15s');
  });
});

describe('migration barrier: a replica probe never reads the terminal', () => {
  // `timeout` puts its child into a background process group: a `docker exec -i` that inherits the operator's
  // terminal as stdin is stopped by SIGTTIN and the run hangs with the connector paused.
  it('the probe runs without -i, with stdin from /dev/null and a KILL fallback', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dbr-barrier-'));
    try {
      const stub = (name: string, body: string) => writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
      stub('timeout', `printf 'TIMEOUT<%s>\\n' "$*" >&2; while [ $# -gt 0 ] && [ "$1" != docker ]; do shift; done; [ $# -gt 0 ] || exit 127; exec "$@"`);
      stub('docker', `printf 'STDIN<%s> ARGS<%s>\\n' "$(readlink /proc/self/fd/0)" "$*"`);
      const script = `
        set -u
        err() { :; }; die() { echo "DIE $*"; exit 9; }
        source "${BARRIER}"
        DBR_SUPERUSER=u DBR_DATABASE=d
        dbr_replica_psql replica-1 "SELECT 1;"
      `;
      // the caller's own stdin is a pipe here; the probe must replace it, not inherit it
      const r = spawnSync('bash', ['-c', script], { env: { PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8', input: '', timeout: 20000 });
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('STDIN</dev/null>');
      expect(r.stdout).toMatch(/ARGS<exec -e DBR_U=u -e DBR_D=d -e DBR_Q=SELECT 1; -e PGOPTIONS=-c statement_timeout=10s replica-1 sh -c /);
      expect(r.stdout).not.toMatch(/ARGS<exec .*(?: -i | --interactive ).*\breplica-1 /);
      expect(r.stderr).toMatch(/TIMEOUT<-k 5 30 docker exec /);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
