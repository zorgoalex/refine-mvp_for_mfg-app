import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(
  new URL('./restore-prod-backup.sh', import.meta.url),
  'utf8',
);

describe('restore-prod-backup safety contract', () => {
  it('uses a fail-fast three-phase restore in the required order', () => {
    const preData = source.indexOf('--section=pre-data');
    const deferCheck = source.indexOf('\ndefer_cut_result_check\n', preData);
    const data = source.indexOf('--section=data');
    const postData = source.indexOf('--section=post-data');
    const restoreCheck = source.indexOf('\nrestore_cut_result_check\n', postData);

    expect(preData).toBeGreaterThan(-1);
    expect(preData).toBeLessThan(deferCheck);
    expect(deferCheck).toBeLessThan(data);
    expect(data).toBeLessThan(postData);
    expect(postData).toBeLessThan(restoreCheck);
    expect(source.match(/--exit-on-error/g)).toHaveLength(3);
  });

  it('creates the DB reader role (NOLOGIN, through the maintenance DB) before the database is dropped and restored', () => {
    const ensure = source.indexOf("rolname = 'erp_db_reader'");
    expect(ensure).toBeGreaterThan(-1);
    expect(source.slice(ensure - 400, ensure)).toContain('-d postgres');
    expect(source.slice(ensure, ensure + 200)).toContain('CREATE ROLE erp_db_reader NOLOGIN NOSUPERUSER');
    expect(ensure).toBeLessThan(source.indexOf('dropdb -U'));
    expect(ensure).toBeLessThan(source.indexOf('--section=pre-data'));
  });

  it('right after the globals ran — before their error check can stop the script — both DB reader roles lose LOGIN and REPLICATION (checked)', () => {
    const fn = source.indexOf('restore_globals() {');
    const body = source.slice(fn, source.indexOf('\n}\n', fn));
    // after both restore pipelines (gzip and plain), each of which exists
    for (const pipeline of ['gzip -dc "$GLOBALS_DUMP" | strip_db_reader_logins', 'strip_db_reader_logins < "$GLOBALS_DUMP"']) {
      expect(body.indexOf(pipeline)).toBeGreaterThan(-1);
      expect(body.indexOf('disable_db_reader_logins')).toBeGreaterThan(body.indexOf(pipeline));
    }
    expect(body.indexOf('disable_db_reader_logins')).toBeLessThan(body.indexOf('unexpected_errors='));
    expect(body.indexOf('disable_db_reader_logins')).toBeLessThan(body.indexOf('fail '));
    const disable = source.indexOf("ALTER ROLE %I NOLOGIN NOREPLICATION");
    expect(source.slice(disable, disable + 400)).toContain("RAISE EXCEPTION 'DB reader roles still can log in'");
    expect(source.slice(disable - 300, disable)).toContain("ARRAY['erp_db_reader', 'erp_replicator']");
  });

  it('the globals stream never gives the DB reader roles LOGIN or REPLICATION, in both dump forms', () => {
    expect(source).toContain("sed -E '/^ALTER ROLE \"?(erp_db_reader|erp_replicator)\"? /{s/ LOGIN([ ;])/ NOLOGIN\\1/g; s/ REPLICATION([ ;])/ NOREPLICATION\\1/g}'");
    expect(source).toContain('gzip -dc "$GLOBALS_DUMP" | strip_db_reader_logins |');
    expect(source).toContain('strip_db_reader_logins < "$GLOBALS_DUMP" |');
  });

  it('defers only the known order-sensitive CHECK and preserves its state', () => {
    expect(source).toContain('chk_cut_result_snapshot_shape');
    expect(source).toContain("to_regclass('public.cut_result')");
    expect(source).toContain('pg_get_constraintdef');
    expect(source).toContain('convalidated');
    expect(source).toContain('obj_description');
    expect(source).toContain('NOT VALID');
    expect(source).toContain('VALIDATE CONSTRAINT');
    expect(source).toContain('COMMENT ON CONSTRAINT');
    expect(source).not.toMatch(/DROP CONSTRAINT[\s\S]*contype\s*=\s*'c'/);
  });

  it('quotes database names through client arguments and psql variables', () => {
    expect(source).toContain('dropdb -U "$PG_USER" --force --if-exists "$PG_DB"');
    expect(source).toContain('createdb -U "$PG_USER" -O "$PG_USER" "$PG_DB"');
    expect(source).toContain('--set=db_name="$PG_DB"');
    expect(source).not.toContain('DROP DATABASE IF EXISTS');
    expect(source).not.toContain('CREATE DATABASE \\"${PG_DB}\\"');
  });

  it('quiesces writers and reports the pre-restore rollback artifact on failure', () => {
    expect(source).toContain('writer_services=(backend cnc-telegram-worker)');
    expect(source).toContain('--no-stop-writers');
    expect(source).toContain('--no-start-writers');
    expect(source).toContain('pre_dump');
    expect(source).toContain('Restore failed; database writers remain stopped');
  });

  it('reads .env through the literal loader before any destructive step', () => {
    const load = source.indexOf('load_env_file "$ENV_FILE" || fail');
    expect(load).toBeGreaterThan(-1);
    expect(source).not.toMatch(/^\s*(source|\.)\s+"\$ENV_FILE"/m);
    expect(load).toBeLessThan(source.indexOf('Pass --confirm-db'));
    expect(load).toBeLessThan(source.indexOf('\nRESTORE_STARTED=1\n'));
  });

  it('keeps setup-vps compatible arguments', () => {
    for (const argument of [
      '--project-dir',
      '--env-file',
      '--compose-file',
      '--main-dump',
      '--globals-dump',
      '--restore-globals',
      '--confirm-db',
      '--skip-pre-backup',
      '--no-stop-hasura',
      '--no-start-hasura',
      '--no-reset-sequences',
    ]) {
      expect(source).toContain(argument);
    }
  });

  it('revokes every DB reader agent key and pauses the connector right after the data section, and again in the failure trap', () => {
    const fn = source.indexOf('revoke_db_reader_keys() {');
    const body = source.slice(fn, source.indexOf('\n}\n', fn));
    expect(body).toContain('ON_ERROR_STOP=1');
    expect(body).toContain("IF to_regclass('db_reader.agents') IS NULL THEN");
    // dynamic SQL (a dump older than migration 303 has no such tables: a static reference would fail to plan)
    expect(body).toContain("EXECUTE 'UPDATE db_reader.state SET operator_paused = true, operator_paused_reason = ''restore''';");
    // a restore stopped inside the data section: the missing singleton row is created paused
    expect(body).toContain("SELECT true, true, ''restore'' WHERE NOT EXISTS (SELECT 1 FROM db_reader.state)");
    expect(body).toContain("revoked_reason = ''restore''");
    // the check is a separate statement: an error there cannot roll back the revocations (psql autocommit)
    const revokeAt = body.indexOf('FOR r IN EXECUTE');
    const checkAt = body.indexOf("RAISE EXCEPTION 'db_reader.state: the connector pause is not in force'");
    expect(body.slice(revokeAt, checkAt)).toMatch(/END \$\$;\n(--[^\n]*\n)*DO \$\$/);
    expect(body).toContain('WHERE revoked_at IS NULL');
    expect(body).toContain("''db_reader.agent.revoked'', ''db_reader_agent''");

    const call = source.indexOf('\nrevoke_db_reader_keys\n');
    expect(call).toBeGreaterThan(source.indexOf('--section=data <'));
    expect(call).toBeLessThan(source.indexOf('--section=post-data <'));

    const trap = source.slice(source.indexOf('cleanup_and_report_failure() {'), source.indexOf('trap cleanup_and_report_failure EXIT'));
    expect(trap).toContain('revoke_db_reader_keys 2>/dev/null');
    // only once the old database is gone: a failure before the drop leaves the live keys alone
    expect(trap).toContain('if [[ "$DB_REPLACED" == "1" ]]; then');
    // a pg_restore still loading inside the container is stopped BEFORE the keys are revoked — one bounded attempt
    // (terminate with a wait, then a count; an error is not «0»), a bounded revoke: the trap fits a guard's 10 s window
    const stop = trap.indexOf('pg_terminate_backend(pid, 2000)');
    expect(stop).toBeGreaterThan(-1);
    expect(trap).toContain("SELECT count(*) FROM pg_stat_activity WHERE datname = :'db' AND application_name = 'pg_restore';");
    expect(trap).toContain('| timeout 4 "${compose[@]}" exec');
    expect(trap).toContain('NOT confirmed stopped');
    const revoke = trap.indexOf("DBR_REVOKE_TIMEOUT=5 DBR_REVOKE_PGOPTIONS='-c lock_timeout=2s -c statement_timeout=4s' revoke_db_reader_keys");
    expect(revoke).toBeGreaterThan(stop);
    expect(source).toContain('timeout "${DBR_REVOKE_TIMEOUT:-900}"');
    expect(trap).toContain('DB reader keys NOT confirmed revoked');
    // the cleanup is verified, not assumed: an exception when the pause is missing or a key is left; an unconfirmed
    // termination keeps the status unconfirmed
    expect(source).toContain("RAISE EXCEPTION 'db_reader.state: the connector pause is not in force';");
    expect(source).toContain("RAISE EXCEPTION 'db_reader.agents: a key is still unrevoked';");
    expect(trap).toContain('dbr-cleanup:confirmed:0)');
    expect(trap).toContain('pg_restore is NOT confirmed stopped — more keys may load');
    // a retry after an unfinished restore never dumps the partly restored database as a rollback backup
    const retry = source.indexOf('if [[ -e "$PROJECT_DIR/RESTORE_INCOMPLETE" ]]; then');
    expect(retry).toBeGreaterThan(-1);
    expect(retry).toBeLessThan(source.indexOf('pg_dump -U "$PG_USER" -d "$PG_DB" -Fc'));
    expect(source).toContain("sed -n 's/^pre_restore=//p' \"$PROJECT_DIR/RESTORE_INCOMPLETE\"");
    expect(source).toContain("pre_restore=%s");
    expect(trap).toContain('is INVALID (partly restored): repeat the whole restore before starting writers');
    // a marker that survives even a SIGKILL: written before the drop, renamed only on completion
    const marker = source.indexOf('> "$PROJECT_DIR/RESTORE_INCOMPLETE"');
    expect(marker).toBeGreaterThan(-1);
    expect(marker).toBeLessThan(source.indexOf('dropdb -U "$PG_USER" --force --if-exists "$PG_DB"'));
    // renamed once the database is complete — BEFORE writers start; a later failure is reported as a service problem
    const rename = source.indexOf('mv -f "$PROJECT_DIR/RESTORE_INCOMPLETE"');
    expect(rename).toBeGreaterThan(source.indexOf('--section=post-data <'));
    expect(rename).toBeLessThan(source.indexOf('services_to_restart=()'));
    expect(source.indexOf('DB_RESTORED=1')).toBeLessThan(source.indexOf('services_to_restart=()'));
    expect(trap).toContain('IS restored, but starting the services failed');
    // a signal to the script itself runs the same failure path
    expect(source).toContain("trap 'exit 130' INT");
    expect(source).toContain("trap 'exit 143' TERM");
    expect(source.indexOf('DB_REPLACED=1')).toBeGreaterThan(source.indexOf('dropdb -U "$PG_USER" --force --if-exists "$PG_DB"'));
    expect(source.indexOf('DB_REPLACED=1')).toBeLessThan(source.indexOf('createdb -U "$PG_USER"'));
  });

  it('treats a restarting backend as running and checks after the stop that no backend serves during the restore', () => {
    expect(source).toContain('ps --services --status running --status restarting)"\nmapfile');
    const check = source.indexOf('no backend may serve while the database is replaced');
    expect(check).toBeGreaterThan(source.indexOf('stop_if_running hasura'));
    expect(check).toBeLessThan(source.indexOf('dropdb -U'));
    const block = source.slice(check, source.indexOf('\nfi\n', source.indexOf('still_up=', check) + 400));
    expect(block).toContain('"${compose[@]}" stop backend');
    expect(block).toContain('fail "backend is still running after stop');
  });

  it('refuses to restore with the backend running while the DB reader agents API is on (env file or running container, any truthy spelling)', () => {
    const fence = source.indexOf('if [[ "$STOP_WRITERS" == "0" ]]; then\n  running_http=');
    expect(fence).toBeGreaterThan(source.indexOf('mapfile -t running_services'));
    expect(fence).toBeLessThan(source.indexOf('\nRESTORE_STARTED=1\n'));
    const block = source.slice(fence, source.indexOf('\nRESTORE_STARTED=1\n'));
    expect(block).toContain('exec -T backend sh -c');
    expect(block).toContain('db_reader_http_on "${BACKEND_ENABLE_DB_READER_HTTP:-}" || db_reader_http_on "$running_http"');
    expect(block.match(/fail /g)).toHaveLength(2);
    const fn = source.slice(source.indexOf('db_reader_http_on() {'), source.indexOf('\n}\n', source.indexOf('db_reader_http_on() {')));
    expect(fn).toContain('local value="${1,,}"');
    for (const spelling of ['"1"', '"true"', '"yes"', '"on"']) expect(fn).toContain(`"$value" == ${spelling}`);
  });

  describe('backend owned by the production gate (ERP_BACKEND_OWNER=gate)', () => {
    const start = source.indexOf('assert_gate_paused() {');
    const fn = source.slice(start, source.indexOf('\n}\n', start) + 3);

    it('checks the gate pause before anything is touched and once more right before the database is dropped', () => {
      expect(start).toBeGreaterThan(source.indexOf('load_env_file "$ENV_FILE"'));
      const calls = [...source.matchAll(/^assert_gate_paused$/gm)].map((m) => m.index!);
      expect(calls).toHaveLength(2);
      expect(calls[0]).toBeLessThan(source.indexOf('mkdir -p "$PROJECT_DIR/backups/pre_restore"'));
      const marker = source.indexOf('> "$PROJECT_DIR/RESTORE_INCOMPLETE"');
      expect(calls[1]).toBeLessThan(marker);
      expect(marker - calls[1]).toBeLessThan(300);
      expect(marker).toBeLessThan(source.indexOf('dropdb -U'));
      expect(source).toContain('lift it — sudo erp-prod-hold off');
    });

    // The function alone, with `fail` and `docker` replaced: no database and no Docker are involved.
    const run = (env: Record<string, string>, running: string, stopWriters = '1') => {
      const dir = mkdtempSync(join(tmpdir(), 'restore-gate-'));
      const hold = join(dir, 'hold');
      if (env.HOLD === 'yes') writeFileSync(hold, '2026-01-01T00:00:00+00:00 restore\nconfirmed 2026-01-01T00:00:05+00:00\n');
      // a pause whose stop was not confirmed; the reason itself may say «confirmed» — only the second line counts
      if (env.HOLD === 'pending') writeFileSync(hold, 'confirmed by the owner\n');
      if (env.HOLD === 'link') {
        writeFileSync(join(dir, 'real'), 'x\nconfirmed 2026-01-01T00:00:05+00:00\n');
        symlinkSync(join(dir, 'real'), hold);
      }
      const script = [
        'set -euo pipefail',
        'fail() { echo "FAIL: $*"; exit 1; }',
        `docker() { [[ "$*" == "ps --quiet --filter label=com.docker.compose.project=${env.PROJECT ?? 'erp-prod'}" ]] || { echo "unexpected docker $*"; exit 9; }; ${running === 'error' ? 'return 1' : `printf '%s' '${running}'`}; }`,
        `STOP_WRITERS=${stopWriters}`,
        // the gate's path is fixed in the script; only this test points the function at a temporary file
        fn.replace('local hold="/etc/erp-prod/hold"', `local hold="${hold}"`),
        'assert_gate_paused',
        'echo PASSED',
      ].join('\n');
      const res = spawnSync('bash', ['-c', script], {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH ?? '',
          ...(env.OWNER ? { ERP_BACKEND_OWNER: env.OWNER } : {}),
          ...(env.PROJECT ? { ERP_PROD_GATE_PROJECT: env.PROJECT } : {}),
        },
      });
      return `${res.status}:${res.stdout.trim()}`;
    };

    it('does nothing when the backend is not owned by the gate', () => {
      expect(run({}, 'abc123')).toBe('0:PASSED');
      expect(run({}, 'abc123', '0')).toBe('0:PASSED');
    });

    it('refuses without the pause, with running gate containers, when they cannot be listed, and with --no-stop-writers', () => {
      expect(run({ OWNER: 'gate' }, '')).toMatch(/^1:FAIL: .*the gate is not paused/);
      expect(run({ OWNER: 'gate', HOLD: 'link' }, '')).toMatch(/^1:FAIL: .*the gate is not paused/);
      expect(run({ OWNER: 'gate', HOLD: 'pending' }, '')).toMatch(/^1:FAIL: .*stop of its services is not confirmed/);
      expect(run({ OWNER: 'gate', HOLD: 'yes' }, 'abc123')).toMatch(/^1:FAIL: .*its containers still run/);
      expect(run({ OWNER: 'gate', HOLD: 'yes' }, 'error')).toMatch(/^1:FAIL: .*cannot list the gate's containers/);
      expect(run({ OWNER: 'gate', HOLD: 'yes' }, '', '0')).toMatch(/^1:FAIL: .*--no-stop-writers is not supported/);
    });

    it('reads the pause only from the path the gate itself enforces', () => {
      expect(fn).toContain('local hold="/etc/erp-prod/hold"');
      expect(source).not.toContain('ERP_PROD_GATE_HOLD_FILE');
    });

    it('accepts only an empty owner or «gate»: a misspelt value does not silently skip the pause check', () => {
      const check = source.slice(source.indexOf('case "${ERP_BACKEND_OWNER:-}" in'), start);
      expect(check).toContain('""|gate) ;;');
      expect(check).toContain(`*) fail "ERP_BACKEND_OWNER must be empty or 'gate'" ;;`);
    });

    it('keeps the 1C state only when asked to: a same-server rollback from a copy with the 1C data', () => {
      expect(source).toContain('--keep-onec-state) KEEP_ONEC_STATE=1; shift ;;');
      const bump = source.indexOf('UPDATE onec_sources s SET generation = s.generation + 1');
      const guard = source.lastIndexOf('if [[ "$KEEP_ONEC_STATE" == "1" ]]; then', bump);
      const otherwise = source.lastIndexOf('\nelse\n', bump);
      expect(guard).toBeGreaterThan(-1);
      expect(otherwise).toBeGreaterThan(guard);
      // nothing else sits between the guard and the generation bump that could run in both cases
      expect(source.slice(guard, otherwise)).not.toContain('psql');
      // the default stays the safe one
      expect(source).toContain('KEEP_ONEC_STATE=0');
      const backup = readFileSync(join(__dirname, 'backup-prod-packet.sh'), 'utf8');
      expect(backup).toContain('--include-onec-etl-data) INCLUDE_ONEC_ETL_DATA="1"; shift ;;');
      expect(backup).toContain("onec_etl_excludes=(--exclude-table-data='public.onec_etl_runs'");
      expect(backup).toMatch(/if \[\[ "\$INCLUDE_ONEC_ETL_DATA" == "1" \]\]; then\n  onec_etl_excludes=\(\)/);
    });

    it('starts the stopped containers as they are and never the backend of the stack', () => {
      const tail = source.slice(source.indexOf('services_to_restart=()'));
      expect(tail).toContain('restart_command=(up -d)');
      expect(tail).toContain('restart_command=(start)');
      expect(tail).toContain('"${compose[@]}" "${restart_command[@]}" "${services_to_restart[@]}"');
      const skip = tail.indexOf('if [[ "$service" == "backend" && "${ERP_BACKEND_OWNER:-}" == "gate" ]]; then');
      expect(skip).toBeGreaterThan(-1);
      expect(skip).toBeLessThan(tail.indexOf('services_to_restart+=("$service")'));
      // and checks afterwards that no backend runs in the stack
      const after = tail.slice(tail.indexOf('"${compose[@]}" "${restart_command[@]}"'));
      expect(after).toContain('ps --services --status running --status restarting');
      expect(after).toContain('grep -qx backend');

      // the loop itself, with the surrounding script replaced
      const loop = tail.slice(0, tail.indexOf('if [[ "${#services_to_restart[@]}" -gt 0 ]]'));
      const pick = (owner: string) =>
        spawnSync(
          'bash',
          ['-c', ['set -euo pipefail', 'log() { :; }', 'stopped_services=(backend cnc-telegram-worker hasura)',
            'START_HASURA=1', 'START_WRITERS=1', loop, 'echo "${restart_command[*]}|${services_to_restart[*]}"'].join('\n')],
          { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', ...(owner ? { ERP_BACKEND_OWNER: owner } : {}) } },
        ).stdout.trim();
      // under the gate: `start` creates nothing — no dependency is pulled in, no service is recreated from the base file
      expect(pick('gate')).toBe('start|cnc-telegram-worker hasura');
      expect(pick('')).toBe('up -d|backend cnc-telegram-worker hasura');
    });

    it('passes under the pause with no gate container running, for the configured gate project', () => {
      expect(run({ OWNER: 'gate', HOLD: 'yes' }, '')).toBe('0:PASSED');
      expect(run({ OWNER: 'gate', HOLD: 'yes', PROJECT: 'erp-other' }, '')).toBe('0:PASSED');
    });
  });
});
