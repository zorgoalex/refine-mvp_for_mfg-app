import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const WATCHDOG = fileURLToPath(new URL('./db-reader/watchdog.sh', import.meta.url));

// A fake `docker`: containers pg-primary / pg-reader; psql answers come from files in $FAKE; every call is logged.
const FAKE_DOCKER = `#!/usr/bin/env bash
F="$FAKE"
echo "docker $*" >> "$F/calls.log"
case "$1" in
  ps)
    case "$*" in
      *service=postgresdb*) cat "$F/ps_primary" 2>/dev/null ;;
      *service=postgres-reader*) [ -f "$F/ps_fail" ] && exit 1; cat "$F/ps_reader" 2>/dev/null ;;
    esac ;;
  inspect)
    [ -f "$F/inspect_fail" ] && exit 1
    cat "$F/running" 2>/dev/null || echo false ;;
  stop)
    if [ -f "$F/stop_ok" ]; then echo false > "$F/running"; echo "$3"; else exit 1; fi ;;
  exec)
    sql="$(cat)"; printf '%s\\n---\\n' "$sql" >> "$F/sql.log"
    case "$sql" in
      *"slot_type ||"*) cat "$F/slot_info" 2>/dev/null ;;
      *"UPDATE db_reader.state SET operator_paused = true"*) [ -f "$F/update_fail" ] && exit 1; cat "$F/update_answer" 2>/dev/null ;;
      *"SELECT operator_paused::text"*) cat "$F/pause_now" 2>/dev/null ;;
      *"pg_drop_replication_slot"*) echo dropped >> "$F/drops.log"; cat "$F/left" 2>/dev/null || echo 0 ;;
      *"AND active;"*) cat "$F/active" 2>/dev/null || echo 0 ;;
      *"SELECT count(*) FROM pg_replication_slots WHERE slot_name ="*) [ -f "$F/slot_count_fail" ] && exit 1; cat "$F/slot_count" 2>/dev/null || echo 0 ;;
      *"pg_last_wal_receive_lsn"*) [ -f "$F/lag" ] && cat "$F/lag" || exit 1 ;;
      *"INSERT INTO audit_log"*) [ -f "$F/audit_fail" ] && exit 1; echo audit >> "$F/audits.log" ;;
    esac ;;
esac
exit 0
`;

interface Scenario { [file: string]: string }

function setup(scenario: Scenario) {
  const root = mkdtempSync(join(tmpdir(), 'dbr-watchdog-'));
  const project = join(root, 'project');
  const fake = join(root, 'fake');
  const bin = join(root, 'bin');
  mkdirSync(join(project, 'data', 'postgres'), { recursive: true });
  mkdirSync(fake); mkdirSync(bin);
  writeFileSync(join(project, '.env'), 'PG_USER=erp_user\nPG_DB=erpdb\n');
  writeFileSync(join(bin, 'docker'), FAKE_DOCKER); chmodSync(join(bin, 'docker'), 0o755);
  const realDf = spawnSync('bash', ['-c', 'command -v df'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(join(bin, 'df'), `#!/usr/bin/env bash\nif [ -f "$FAKE/df_avail" ]; then printf 'Avail\\n%s\\n' "$(cat "$FAKE/df_avail")"; else exec ${realDf} "$@"; fi\n`);
  chmodSync(join(bin, 'df'), 0o755);
  const files: Scenario = { ps_primary: 'pg-primary\n', ps_reader: 'pg-reader\n', running: 'true\n', stop_ok: '', ...scenario };
  for (const [name, content] of Object.entries(files)) writeFileSync(join(fake, name), content);
  const run = (env: Record<string, string> = {}) => spawnSync('bash', [WATCHDOG], {
    env: { PATH: `${bin}:${process.env.PATH}`, PROJECT_DIR: project, FAKE: fake, DB_READER_WATCHDOG_MIN_FREE_GB: '0', ...env },
    encoding: 'utf8', timeout: 60_000,
  });
  const read = (name: string) => (existsSync(join(fake, name)) ? readFileSync(join(fake, name), 'utf8') : '');
  const state = join(project, 'logs', 'db-reader-watchdog');
  return { run, read, fake, state, writeFake: (n: string, c: string) => writeFileSync(join(fake, n), c) };
}

describe('DB reader replica watchdog (behaviour with a fake docker)', () => {
  it('no slot: does nothing', () => {
    const t = setup({ slot_info: '' });
    const r = t.run();
    expect(r.status).toBe(0);
    expect(t.read('calls.log')).not.toMatch(/docker stop/);
    expect(t.read('drops.log')).toBe('');
  });

  it('a slot of another type is never touched', () => {
    const t = setup({ slot_info: 'logical|reserved|false|10\n' });
    const r = t.run({ DB_READER_WATCHDOG_MIN_FREE_GB: '999999' });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/not the connector's physical slot/);
    expect(t.read('drops.log')).toBe('');
  });

  it('healthy: no trip, no destructive step', () => {
    const t = setup({ slot_info: 'physical|reserved|true|3145728\n', lag: '0\n' });
    const r = t.run();
    expect(r.status).toBe(0);
    expect(t.read('sql.log')).not.toMatch(/operator_paused = true/);
    expect(t.read('calls.log')).not.toMatch(/docker stop/);
  });

  it('a lost slot (no restart_lsn) trips: pause, stop, inactive, drop, audit — in that order', () => {
    const t = setup({ slot_info: 'physical|lost|false|\n', lag: '0\n', update_answer: '1\n', pause_now: 'true|watchdog: slot wal_status is lost\n' });
    const r = t.run();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/TRIP: slot wal_status is lost/);
    const sql = t.read('sql.log');
    const order = ['UPDATE db_reader.state SET operator_paused = true', 'AND active;', 'pg_drop_replication_slot', 'INSERT INTO audit_log']
      .map((needle) => sql.indexOf(needle));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(t.read('calls.log')).toMatch(/docker stop pg-reader/);
    expect(t.read('drops.log')).toBe('dropped\n');
    expect(t.read('audits.log')).toBe('audit\n');
    expect(sql).toMatch(/'retainedMb', NULL/);
  });

  it('an existing pause (a privilege leak) keeps its reason: the update only sets a pause when none is in force', () => {
    const t = setup({ slot_info: 'physical|lost|false|\n', update_answer: '', pause_now: 'true|refresh_grants: 3 excess privileges\n' });
    const r = t.run();
    expect(r.status).toBe(0);
    const sql = t.read('sql.log');
    expect(sql).toMatch(/WHERE singleton AND NOT operator_paused RETURNING 1/);
    expect(sql).toMatch(/'pausedByWatchdog', false/);
    expect(r.stdout).toMatch(/connector paused \(refresh_grants: 3 excess privileges\)/);
  });

  it('a replica that does not stop: the slot is NOT dropped', () => {
    const t = setup({ slot_info: 'physical|lost|false|\n', update_answer: '1\n', pause_now: 'true|watchdog\n' });
    t.writeFake('running', 'true\n');
    // stop fails and the container stays running
    spawnSync('bash', ['-c', `mv "${join(t.fake, 'stop_ok')}" "${join(t.fake, 'stop_ok.off')}"`]);
    const r = t.run();
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/not confirmed stopped/);
    expect(t.read('drops.log')).toBe('');
  });

  it('a slot still active after the stop: NOT dropped', () => {
    const t = setup({ slot_info: 'physical|lost|false|\n', update_answer: '1\n', pause_now: 'true|watchdog\n', active: '1\n' });
    const r = t.run();
    expect(r.status).toBe(1);
    expect(t.read('drops.log')).toBe('');
  }, 60_000);

  it('a failed drop (the slot is still there): the recorded trip is not turned into an audit row', () => {
    const t = setup({ slot_info: 'physical|lost|false|\n', update_answer: '1\n', pause_now: 'true|watchdog\n', left: '1\n' });
    const r = t.run();
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/not confirmed dropped/);
    expect(readdirSync(t.state).some((n) => /^trip\..*\.sql$/.test(n))).toBe(true);
    // the next run finds the slot still there: the trip is kept as unconfirmed, no audit row
    t.writeFake('slot_count', '1\n');
    t.writeFake('slot_info', 'physical|reserved|true|3145728\n');
    t.writeFake('lag', '0\n');
    t.run();
    expect(readdirSync(t.state).some((n) => /\.sql\.unconfirmed$/.test(n))).toBe(true);
    expect(t.read('audits.log')).toBe('');
  });

  it('a drop whose answer was lost: the next run sees the slot gone and writes the audit row', () => {
    const t = setup({ slot_info: 'physical|lost|false|\n', update_answer: '1\n', pause_now: 'true|watchdog\n', left: '?\n' });
    const r = t.run();
    expect(r.status).toBe(1);
    expect(t.read('drops.log')).toBe('dropped\n');
    t.writeFake('slot_info', '');
    t.writeFake('slot_count', '0\n');
    const second = t.run();
    expect(second.status).toBe(0);
    expect(second.stdout).toMatch(/pending trip confirmed/);
    expect(t.read('audits.log')).toBe('audit\n');
  });

  it('two trips during an audit outage keep both audit rows', () => {
    const t = setup({ slot_info: 'physical|lost|false|\n', update_answer: '1\n', pause_now: 'true|watchdog\n', audit_fail: '' });
    expect(t.run().status).toBe(1);
    // the replica was reseeded, a new slot, a second trip — the audit still fails
    expect(t.run().status).toBe(1);
    const pending = readdirSync(t.state).filter((n) => /^audit\..*\.sql$/.test(n));
    expect(pending).toHaveLength(2);
    spawnSync('bash', ['-c', `mv "${join(t.fake, 'audit_fail')}" "${join(t.fake, 'audit_fail.off')}"`]);
    t.writeFake('slot_info', '');
    expect(t.run().status).toBe(0);
    expect(t.read('audits.log')).toBe('audit\naudit\n');
  });

  it('an inactive slot with a replica that answers (stale receive LSN, zero lag) counts as not streaming', () => {
    const t = setup({ slot_info: 'physical|reserved|false|3145728\n', lag: '0\n' });
    const r = t.run();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/replica does not stream \(slot active: false\)/);
    expect(existsSync(join(t.state, 'down.since'))).toBe(true);
  });

  it('a full state directory does not stop the drop: the audit row goes straight to the database', () => {
    const t = setup({ slot_info: 'physical|reserved|true|3145728\n', lag: '0\n' });
    expect(t.run().status).toBe(0);
    chmodSync(t.state, 0o555);
    try {
      t.writeFake('slot_info', 'physical|lost|false|\n');
      t.writeFake('update_answer', '1\n');
      t.writeFake('pause_now', 'true|watchdog\n');
      const r = t.run();
      expect(r.stdout).toMatch(/dropping the slot anyway/);
      expect(t.read('drops.log')).toBe('dropped\n');
      expect(t.read('audits.log')).toBe('audit\n');
      expect(r.status).toBe(0);
    } finally {
      chmodSync(t.state, 0o755);
    }
  });

  it('negative free space (reserved blocks) trips — the sign is kept', () => {
    const t = setup({ slot_info: 'physical|reserved|true|3145728\n', lag: '0\n', df_avail: '-9000000', update_answer: '1\n', pause_now: 'true|watchdog\n' });
    const r = t.run({ DB_READER_WATCHDOG_MIN_FREE_GB: '8' });
    expect(r.stdout).toMatch(/TRIP: free disk/);
    expect(t.read('drops.log')).toBe('dropped\n');
  });

  it('an outstanding trip whose reconciliation failed is retried under the same audit_id (no second row)', () => {
    const t = setup({ slot_info: 'physical|lost|false|\n', update_answer: '1\n', pause_now: 'true|watchdog\n', left: '?\n' });
    expect(t.run().status).toBe(1);
    const trip = readdirSync(t.state).find((n) => /^trip\..*\.sql$/.test(n))!;
    const id = trip.slice('trip.'.length, -'.sql'.length);
    // the next run cannot check the slot for the trip, but trips again — and this drop succeeds
    t.writeFake('slot_count_fail', '');
    t.writeFake('left', '0\n');
    expect(t.run().status).toBe(1);
    expect(t.read('audits.log')).toBe('audit\n');
    const inserts = t.read('sql.log').split('---').filter((q) => q.includes('INSERT INTO audit_log'));
    expect(inserts.every((q) => q.includes(`VALUES ('${id}'`))).toBe(true);
    expect(readdirSync(t.state).some((n) => /^trip\..*\.sql$/.test(n))).toBe(false);
  });

  it('reconcile-only (replica-init holds the lock): settles trips, never trips', () => {
    const t = setup({ slot_info: 'physical|lost|false|\n', update_answer: '1\n', pause_now: 'true|watchdog\n', left: '?\n' });
    t.run();
    t.writeFake('slot_count', '0\n');
    t.writeFake('left', '0\n');
    const r = t.run({ DB_READER_WATCHDOG_RECONCILE_ONLY: '1', DB_READER_WATCHDOG_LOCK_HELD: '1' });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/pending trip confirmed/);
    expect(t.read('drops.log')).toBe('dropped\n');
    expect(t.read('audits.log')).toBe('audit\n');
  });

  it('a gap of more than 3 minutes between observations restarts a timer', () => {
    const t = setup({ slot_info: 'physical|reserved|false|3145728\n' });
    t.writeFake('running', 'false\n');
    t.run();
    const now = Math.floor(Date.now() / 1000);
    // pretend the timer started 20 min ago but the last observation was 15 min ago
    writeFileSync(join(t.state, 'down.since'), `${now - 1200}\n`);
    writeFileSync(join(t.state, 'down.last'), `${now - 900}\n`);
    const r = t.run();
    expect(r.stdout).toMatch(/for 0 min/);
    expect(t.read('drops.log')).toBe('');
  });

  it('a failed audit write ends with 1, is retried by the next run with the same audit_id (idempotent)', () => {
    const t = setup({ slot_info: 'physical|lost|false|\n', update_answer: '1\n', pause_now: 'true|watchdog\n', audit_fail: '' });
    const first = t.run();
    expect(first.status).toBe(1);
    expect(t.read('drops.log')).toBe('dropped\n');
    const pendingName = readdirSync(t.state).find((n) => /^audit\..*\.sql$/.test(n))!;
    const pending = readFileSync(join(t.state, pendingName), 'utf8');
    expect(pending).toMatch(/ON CONFLICT \(audit_id\) DO NOTHING/);
    const id = /VALUES \('([0-9a-f-]{36})'/.exec(pending)?.[1];
    expect(id).toBeTruthy();
    t.writeFake('slot_info', '');
    // still failing: the no-slot run reports it too
    expect(t.run().status).toBe(1);
    spawnSync('bash', ['-c', `mv "${join(t.fake, 'audit_fail')}" "${join(t.fake, 'audit_fail.off')}"`]);
    const third = t.run();
    expect(third.status).toBe(0);
    expect(t.read('audits.log')).toBe('audit\n');
    expect(t.read('sql.log')).toContain(`VALUES ('${id}'`);
    expect(readdirSync(t.state).some((n) => /^audit\..*\.sql$/.test(n))).toBe(false);
  });

  it('an unconfirmed pause: the disk is still protected, the run ends with 1, the pause is retried even without the slot', () => {
    const t = setup({ slot_info: 'physical|lost|false|\n', update_fail: '', pause_now: 'false|\n' });
    const r = t.run();
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/pause is not confirmed/);
    expect(t.read('drops.log')).toBe('dropped\n');
    expect(existsSync(join(t.state, 'pause.pending'))).toBe(true);
    // next run: no slot, the pause goes through now
    t.writeFake('slot_info', '');
    spawnSync('bash', ['-c', `mv "${join(t.fake, 'update_fail')}" "${join(t.fake, 'update_fail.off')}"`]);
    t.writeFake('update_answer', '1\n');
    t.writeFake('pause_now', 'true|watchdog: slot wal_status is lost\n');
    const second = t.run();
    expect(second.status).toBe(0);
    expect(existsSync(join(t.state, 'pause.pending'))).toBe(false);
  });

  it('the lag timer does not run across an interval without a measurement', () => {
    const t = setup({ slot_info: 'physical|reserved|true|3145728\n', lag: String(900 * 1048576) + '\n' });
    t.run();
    expect(existsSync(join(t.state, 'lag.since'))).toBe(true);
    // the replica stops answering: the lag timer is dropped
    t.writeFake('running', 'false\n');
    t.run();
    expect(existsSync(join(t.state, 'lag.since'))).toBe(false);
    expect(existsSync(join(t.state, 'down.since'))).toBe(true);
  });

  it('free space below the threshold trips (KiB comparison)', () => {
    const t = setup({ slot_info: 'physical|reserved|true|3145728\n', lag: '0\n', update_answer: '1\n', pause_now: 'true|watchdog\n' });
    const r = t.run({ DB_READER_WATCHDOG_MIN_FREE_GB: '999999' });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/TRIP: free disk \d+ GB < 999999 GB/);
  });

  it('the replica down: a timer first, a trip only after the grace period', () => {
    const t = setup({ slot_info: 'physical|reserved|false|3145728\n', update_answer: '1\n', pause_now: 'true|watchdog\n' });
    t.writeFake('running', 'false\n');
    const r = t.run();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/replica does not stream \(slot active: false\) for 0 min/);
    expect(existsSync(join(t.state, 'down.since'))).toBe(true);
    expect(t.read('drops.log')).toBe('');
  });

  it('a dry run decides without acting and without touching the live timers', () => {
    const t = setup({ slot_info: 'physical|reserved|false|3145728\n' });
    t.writeFake('running', 'false\n');
    const r = t.run({ DB_READER_WATCHDOG_DRY_RUN: '1', DB_READER_WATCHDOG_GRACE_MIN: '0' });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/DRY RUN: would trip/);
    expect(t.read('sql.log')).not.toMatch(/operator_paused = true/);
    expect(t.read('calls.log')).not.toMatch(/docker stop/);
    expect(existsSync(join(t.state, 'down.since'))).toBe(false);
    expect(readdirSync(join(t.state, 'dry-run'))).toContain('down.since');
  });
});
