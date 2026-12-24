import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('./db-reader/replica-init.sh', import.meta.url));
const source = readFileSync(SCRIPT, 'utf8');

// A fake `docker`: primary pg-primary, no replica container; the base backup runs while $FAKE/bb_running exists
// (`docker stop` of the copy removes it). Every call is logged.
const FAKE_DOCKER = `#!/usr/bin/env bash
F="$FAKE"
echo "docker $*" >> "$F/calls.log"
case "$1" in
  ps)
    case "$*" in
      *service=postgresdb*) echo pg-primary ;;
      *service=postgres-reader*)
        # a replica that appears while this run waits for the lock: absent at the first lookup only
        if [ -f "$F/reader_appears" ]; then
          n="$(cat "$F/reader_lookups" 2>/dev/null || echo 0)"; echo $((n + 1)) > "$F/reader_lookups"
          [ "$n" -ge 1 ] && echo pg-reader
        fi ;;
      *name=^db-reader-basebackup-*) [ -f "$F/bb_running" ] && echo bbid ;;
    esac ;;
  inspect)
    case "$*" in
      *Config.Image*) echo postgres:16-alpine ;;
      *Networks*) echo "stack_back " ;;
    esac ;;
  network) echo "192.0.2.0/24 " ;;
  stop)
    [ -f "$F/stop_fail_once" ] && { rm -f "$F/stop_fail_once"; exit 1; }
    for a in "$@"; do case "$a" in db-reader-basebackup-*) rm -f "$F/bb_running" ;; esac; done ;;
  run)
    case "$*" in
      *pg_basebackup*)
        touch "$F/bb_running"
        # an attached client that ignores signals (as when pg_basebackup is PID 1): only a docker stop ends it
        trap '' INT TERM
        while [ -f "$F/bb_running" ]; do
          if [ -f "$F/bb_ok" ]; then rm -f "$F/bb_running"; touch "$F/bb_done"; exit 0; fi
          sleep 0.2
        done
        exit 1 ;;
    esac ;;
  exec)
    sql="$(cat)"; printf '%s\\n---\\n' "$sql" >> "$F/sql.log"
    case "$sql" in
      *"SHOW wal_level"*) echo replica ;;
      *"SHOW max_slot_wal_keep_size"*)
        # '-1' (unlimited) before this run raised it, '2GB' after
        if grep -q "SET max_slot_wal_keep_size = '2GB'" "$F/sql.log" 2>/dev/null && ! grep -q "SET max_slot_wal_keep_size = '-1'" "$F/sql.log"; then echo 2GB; else echo -1; fi ;;
      *"SHOW "*) echo 100 ;;
      *"pg_database_size"*) echo 1048576 ;;
      *"string_agg"*) echo "" ;;
      *"pg_drop_replication_slot"*) echo dropped >> "$F/drops.log" ;;
      *"pg_create_physical_replication_slot"*)
        touch "$F/create_started"
        [ -f "$F/create_slow" ] && sleep 2
        [ -f "$F/create_fail" ] && { echo 'ERROR: replication slot already exists' >&2; exit 1; }
        touch "$F/created" ;;
      *"AND active;"*)
        n="$(cat "$F/active_left" 2>/dev/null || echo 0)"
        if [ "$n" -gt 0 ] 2>/dev/null; then echo $((n - 1)) > "$F/active_left"; touch "$F/rollback_polling"; echo 1; else echo 0; fi ;;
      *"SELECT count(*) FROM pg_replication_slots"*)
        if [ -f "$F/slot_appears" ]; then echo 1; elif [ -f "$F/created" ] && [ ! -f "$F/drops.log" ]; then echo 1; else echo 0; fi ;;
    esac ;;
esac
exit 0
`;

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dbr-replica-init-'));
  const project = join(root, 'project');
  const fake = join(root, 'fake');
  const bin = join(root, 'bin');
  mkdirSync(join(project, 'data', 'postgres'), { recursive: true });
  mkdirSync(fake); mkdirSync(bin);
  writeFileSync(join(project, '.env'), 'PG_USER=erp_user\nPG_DB=erpdb\nDB_READER_REPLICATION_PASSWORD=test-only-not-a-real-secret-value\n');
  writeFileSync(join(bin, 'docker'), FAKE_DOCKER); chmodSync(join(bin, 'docker'), 0o755);
  // df: plenty of space, until $FAKE/df_low exists while the copy runs
  writeFileSync(join(bin, 'df'), `#!/usr/bin/env bash
for p in "$@"; do path="$p"; done
if [ -f "$FAKE/pg_low" ] && [ "\${path%/data/postgres}" != "$path" ]; then
  printf 'Filesystem 1024-blocks Used Available Capacity Mounted\\nfake 100 99 1024 99%% /\\n'
elif [ -f "$FAKE/df_bad" ] && [ -f "$FAKE/bb_running" ]; then
  printf 'Filesystem 1024-blocks Used Available Capacity Mounted\\nfake 100 99 N/A 99%% /\\n'
elif [ -f "$FAKE/df_low_done" ] && [ -f "$FAKE/bb_done" ]; then
  printf 'Filesystem 1024-blocks Used Available Capacity Mounted\\nfake 100 99 1024 99%% /\\n'
elif [ -f "$FAKE/df_low" ] && [ -f "$FAKE/bb_running" ]; then
  printf 'Filesystem 1024-blocks Used Available Capacity Mounted\\nfake 100 99 1024 99%% /\\n'
else
  printf 'Filesystem 1024-blocks Used Available Capacity Mounted\\nfake 999999999 1 999999999 1%% /\\n'
fi
`);
  chmodSync(join(bin, 'df'), 0o755);
  const env = { PATH: `${bin}:${process.env.PATH}`, PROJECT_DIR: project, FAKE: fake };
  const read = (name: string) => (existsSync(join(fake, name)) ? readFileSync(join(fake, name), 'utf8') : '');
  return { env, fake, read };
}

async function waitFor(path: string, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (existsSync(path)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

function exitOf(child: ReturnType<typeof spawn>): Promise<{ code: number | null; out: string }> {
  let out = '';
  child.stdout?.on('data', (d) => { out += d; });
  child.stderr?.on('data', (d) => { out += d; });
  return new Promise((resolve) => child.on('close', (code) => resolve({ code, out })));
}

describe('replica-init.sh: the base backup on a shared host', () => {
  it('copies at a bounded rate in a named container with an init process, in the background', () => {
    expect(source).toContain('BASEBACKUP_MAX_RATE="${DB_READER_BASEBACKUP_MAX_RATE:-24M}"');
    expect(source).toContain('--max-rate="$BASEBACKUP_MAX_RATE" &');
    expect(source).toContain('docker run --rm --init --name "$BASEBACKUP_CONTAINER"');
  });

  it('rejects a rate outside 32k..1024M or without a unit, before touching anything', () => {
    for (const bad of ['0', '16', '31k', '1025M', '1048577k', '24G', 'fast', '24 M']) {
      const r = spawnSync('bash', [SCRIPT], { env: { PATH: process.env.PATH, DB_READER_BASEBACKUP_MAX_RATE: bad }, encoding: 'utf8' });
      expect(r.status, bad).toBe(1);
      expect(r.stderr).toContain('DB_READER_BASEBACKUP_MAX_RATE');
    }
  });

  it('a SIGTERM to the script alone stops the copy at once, then drops the slot it created', async () => {
    const t = setup();
    const child = spawn('bash', [SCRIPT], { env: t.env });
    const done = exitOf(child);
    expect(await waitFor(join(t.fake, 'bb_running'), 20_000)).toBe(true);
    const sent = Date.now();
    child.kill('SIGTERM');
    const { code, out } = await done;
    expect(code).toBe(143);
    expect(Date.now() - sent).toBeLessThan(15_000);
    expect(t.read('calls.log')).toMatch(/docker stop -t 3 db-reader-basebackup-\d+/);
    // a first init (no --reseed): no stale drop, only the rollback's
    expect(t.read('drops.log')).toBe('dropped\n');
    expect(out).not.toMatch(/not confirmed stopped/);
  }, 40_000);

  it('free disk falling below the reserve during the copy stops it and rolls back', async () => {
    const t = setup();
    writeFileSync(join(t.fake, 'df_low'), '');
    const child = spawn('bash', [SCRIPT], { env: t.env });
    const { code, out } = await exitOf(child);
    expect(code).toBe(1);
    expect(out).toMatch(/free disk fell below 8 GB during the base backup/);
    expect(t.read('calls.log')).toMatch(/docker stop -t 3 db-reader-basebackup-\d+/);
    // a first init (no --reseed): no stale drop, only the rollback's
    expect(t.read('drops.log')).toBe('dropped\n');
  }, 40_000);

  it('a first docker stop that fails while the client stays attached: the client is ended, the stop retried', async () => {
    const t = setup();
    const child = spawn('bash', [SCRIPT], { env: t.env });
    const done = exitOf(child);
    expect(await waitFor(join(t.fake, 'bb_running'), 20_000)).toBe(true);
    writeFileSync(join(t.fake, 'stop_fail_once'), '');
    child.kill('SIGTERM');
    const { code, out } = await done;
    expect(code).toBe(143);
    expect((t.read('calls.log').match(/docker stop -t 3 db-reader-basebackup-/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(out).not.toMatch(/not confirmed stopped/);
    expect(t.read('drops.log')).toBe('dropped\n');
  }, 40_000);

  it('a second signal to the whole process group during the rollback does not cut it short', async () => {
    const t = setup();
    writeFileSync(join(t.fake, 'active_left'), '4');
    const child = spawn('bash', [SCRIPT], { env: t.env, detached: true });
    const done = exitOf(child);
    expect(await waitFor(join(t.fake, 'bb_running'), 20_000)).toBe(true);
    process.kill(-child.pid!, 'SIGTERM');
    // the rollback is waiting for the slot to become inactive: signal the group again
    expect(await waitFor(join(t.fake, 'rollback_polling'), 20_000)).toBe(true);
    process.kill(-child.pid!, 'SIGTERM');
    process.kill(-child.pid!, 'SIGINT');
    const { code } = await done;
    expect(code).toBe(143);
    expect(t.read('drops.log')).toBe('dropped\n');
    // the restore runs AFTER the rollback drop: back to the value read before the run (the fake reports '-1' first)
    const sql = t.read('sql.log');
    const rollbackDrop = sql.lastIndexOf('pg_drop_replication_slot');
    expect(rollbackDrop).toBeGreaterThan(-1);
    expect(sql.slice(rollbackDrop)).toMatch(/ALTER SYSTEM SET max_slot_wal_keep_size = '-1';\nSELECT pg_reload_conf\(\);/);
  }, 60_000);

  it('preflight checks the replica filesystem against the configured reserve before anything changes', () => {
    const t = setup();
    writeFileSync(join(t.fake, 'pg_low'), '');
    const r = spawnSync('bash', [SCRIPT], { env: t.env, encoding: 'utf8', timeout: 30_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/below the reserve 8 GB/);
    const t2 = setup();
    const r2 = spawnSync('bash', [SCRIPT], { env: { ...t2.env, DB_READER_WATCHDOG_MIN_FREE_GB: '9999999' }, encoding: 'utf8', timeout: 30_000 });
    expect(r2.status).toBe(1);
    expect(r2.stderr).toMatch(/below the reserve 9999999 GB/);
    for (const calls of [t.read('calls.log'), t2.read('calls.log')]) {
      expect(calls).not.toMatch(/docker (stop|run)/);
    }
    expect(t.read('sql.log')).not.toMatch(/pg_create_physical_replication_slot|ALTER SYSTEM/);
  });

  it('a create that fails (the name taken meanwhile) is not ours: no rollback drop', () => {
    const t = setup();
    writeFileSync(join(t.fake, 'create_fail'), '');
    const r = spawnSync('bash', [SCRIPT], { env: t.env, encoding: 'utf8', timeout: 60_000 });
    expect(r.status).toBe(1);
    // no drop at all: the rollback leaves the other session's slot alone
    expect(t.read('drops.log')).toBe('');
  }, 60_000);

  it('a signal while the slot is being created is held until ownership is recorded, then rolled back', async () => {
    const t = setup();
    writeFileSync(join(t.fake, 'create_slow'), '');
    const child = spawn('bash', [SCRIPT], { env: t.env });
    const done = exitOf(child);
    expect(await waitFor(join(t.fake, 'create_started'), 20_000)).toBe(true);
    child.kill('SIGTERM');
    const { code } = await done;
    expect(code).toBe(143);
    expect(t.read('drops.log')).toBe('dropped\n');
    expect(t.read('calls.log')).not.toMatch(/pg_basebackup/);
  }, 40_000);

  it('a signal to the whole process group while the slot is created: the create completes, then the rollback', async () => {
    const t = setup();
    writeFileSync(join(t.fake, 'create_slow'), '');
    const child = spawn('bash', [SCRIPT], { env: t.env, detached: true });
    const done = exitOf(child);
    expect(await waitFor(join(t.fake, 'create_started'), 20_000)).toBe(true);
    process.kill(-child.pid!, 'SIGTERM');
    const { code } = await done;
    expect(code).toBe(143);
    expect(t.read('drops.log')).toBe('dropped\n');
    expect(t.read('calls.log')).not.toMatch(/pg_basebackup/);
  }, 40_000);

  it('a replica container that appeared while waiting for the lock is seen before anything is moved', () => {
    const t = setup();
    writeFileSync(join(t.fake, 'reader_appears'), '');
    const r = spawnSync('bash', [SCRIPT], { env: t.env, encoding: 'utf8', timeout: 60_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/the replica container pg-reader exists — use --reseed/);
    expect(t.read('calls.log')).not.toMatch(/docker (stop|run)/);
  }, 60_000);

  it('a first init never drops a slot that appeared meanwhile (no --reseed: no stale drop)', () => {
    const t = setup();
    writeFileSync(join(t.fake, 'slot_appears'), '');
    const r = spawnSync('bash', [SCRIPT], { env: t.env, encoding: 'utf8', timeout: 60_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/could not be replaced \(still present\)/);
    expect(t.read('drops.log')).toBe('');
  }, 60_000);

  it('an explicit READER_CONTAINER is kept under the lock', () => {
    const t = setup();
    const r = spawnSync('bash', [SCRIPT], { env: { ...t.env, READER_CONTAINER: 'pg-reader-explicit' }, encoding: 'utf8', timeout: 60_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/the replica container pg-reader-explicit exists — use --reseed/);
    expect(t.read('calls.log')).not.toMatch(/docker (stop|run)/);
  }, 60_000);

  it('a replica container named in .env is kept under the lock too', () => {
    const t = setup();
    const envFile = join(t.env.PROJECT_DIR, '.env');
    writeFileSync(envFile, readFileSync(envFile, 'utf8') + 'READER_CONTAINER=pg-reader-from-env\n');
    const r = spawnSync('bash', [SCRIPT], { env: t.env, encoding: 'utf8', timeout: 60_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/the replica container pg-reader-from-env exists — use --reseed/);
    expect(t.read('calls.log')).toMatch(/docker inspect --type container/);
  }, 60_000);

  it('an unreadable free-space answer during the copy fails closed', async () => {
    const t = setup();
    writeFileSync(join(t.fake, 'df_bad'), '');
    const { code, out } = await exitOf(spawn('bash', [SCRIPT], { env: t.env }));
    expect(code).toBe(1);
    expect(out).toMatch(/cannot read free space/);
    expect(t.read('drops.log')).toBe('dropped\n');
  }, 40_000);

  it('the reserve is checked once more after the copy ends: the replica is not started on a full disk', async () => {
    const t = setup();
    writeFileSync(join(t.fake, 'df_low_done'), '');
    // df is low only once the copy is done (bb_done): the copy itself finishes, the final check catches it
    const child = spawn('bash', [SCRIPT], { env: { ...t.env } });
    const done = exitOf(child);
    expect(await waitFor(join(t.fake, 'bb_running'), 20_000)).toBe(true);
    writeFileSync(join(t.fake, 'bb_ok'), '');
    const { code, out } = await done;
    expect(code).toBe(1);
    expect(out).toMatch(/fell below 8 GB during the base backup/);
    expect(t.read('calls.log')).not.toMatch(/compose .*up -d/);
  }, 40_000);

  it('the rollback ignores later signals and waits for an inactive slot before the drop (present, in order)', () => {
    const cleanup = source.slice(source.indexOf('cleanup_on_failure() {'), source.indexOf('trap cleanup_on_failure EXIT'));
    const ignore = cleanup.indexOf("trap '' INT TERM");
    const stop = cleanup.indexOf('docker stop -t 3');
    const probe = cleanup.indexOf('AND active;');
    const drop = cleanup.indexOf('pg_drop_replication_slot');
    for (const at of [ignore, stop, probe, drop]) expect(at).toBeGreaterThan(-1);
    expect(ignore).toBeLessThan(stop);
    expect(probe).toBeLessThan(drop);
    expect(cleanup).toContain('set +e');
  });
});
