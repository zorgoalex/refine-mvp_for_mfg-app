#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$PROJECT_DIR/.env"
COMPOSE_FILE="$PROJECT_DIR/docker-compose.yml"
MAIN_DUMP=""
GLOBALS_DUMP=""
CONFIRM=""
SKIP_PRE_BACKUP=0
STOP_HASURA=1
START_HASURA=1
STOP_WRITERS=1
START_WRITERS=1
RESTORE_GLOBALS=0
RESET_SEQUENCES=1
KEEP_ONEC_STATE=0
ENV_FILE_ARG_SET=0
COMPOSE_FILE_ARG_SET=0
RESTORE_STARTED=0
RESTORE_COMPLETED=0
# set when the old database is dropped: from then on a failure may leave restored data (DB reader keys) behind
DB_REPLACED=0
# set once the database is fully restored (before services are started again)
DB_RESTORED=0
pre_dump=""
pre_dump_candidate=""
globals_log=""
stopped_services=()

usage() {
  cat <<'EOF'
restore-prod-backup.sh

Restore a PostgreSQL custom dump into the local postgresdb compose service.
This drops and recreates the target DB. Use only on a prepared target VPS.

Usage:
  ops/restore-prod-backup.sh --main-dump PATH --confirm-db DB_NAME [options]

Options:
  --project-dir PATH       Runtime project directory for backups/pre_restore.
  --globals-dump PATH      Optional globals SQL dump, plain .sql or .sql.gz
  --restore-globals        Restore globals before main dump
  --skip-pre-backup        Do not create a pre-restore dump of the current DB
  --no-stop-hasura         Keep Hasura running during restore
  --no-start-hasura        Do not start Hasura after restore
  --no-stop-writers        Keep backend/CNC writer running during restore
  --no-start-writers       Do not restart backend/CNC writer after restore
  --no-reset-sequences     Skip the post-restore identity-sequence realignment
  --keep-onec-state        Do not renew the 1C source generations and do not block publishing to
                           agents. Only for a rollback on the same server: the dump was taken with
                           --include-onec-etl-data while the writers were stopped, and no 1C agent
                           has exchanged runs or configuration with a backend since that moment
EOF
}

log() {
  printf '[%s] %s\n' "$(date +'%F %T')" "$*"
}

fail() {
  printf '[%s] ERROR: %s\n' "$(date +'%F %T')" "$*" >&2
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project-dir) PROJECT_DIR="$2"; shift 2 ;;
    --env-file) ENV_FILE="$2"; ENV_FILE_ARG_SET=1; shift 2 ;;
    --compose-file) COMPOSE_FILE="$2"; COMPOSE_FILE_ARG_SET=1; shift 2 ;;
    --main-dump) MAIN_DUMP="$2"; shift 2 ;;
    --globals-dump) GLOBALS_DUMP="$2"; shift 2 ;;
    --restore-globals) RESTORE_GLOBALS=1; shift ;;
    --confirm-db) CONFIRM="$2"; shift 2 ;;
    --skip-pre-backup) SKIP_PRE_BACKUP=1; shift ;;
    --no-stop-hasura) STOP_HASURA=0; shift ;;
    --no-start-hasura) START_HASURA=0; shift ;;
    --no-stop-writers) STOP_WRITERS=0; shift ;;
    --no-start-writers) START_WRITERS=0; shift ;;
    --no-reset-sequences) RESET_SEQUENCES=0; shift ;;
    --keep-onec-state) KEEP_ONEC_STATE=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) fail "Unknown argument: $1" ;;
  esac
done

PROJECT_DIR="$(cd "$PROJECT_DIR" && pwd)"
[[ "$ENV_FILE_ARG_SET" == "0" ]] && ENV_FILE="$PROJECT_DIR/.env"
[[ "$COMPOSE_FILE_ARG_SET" == "0" ]] && COMPOSE_FILE="$PROJECT_DIR/docker-compose.yml"
[[ "$ENV_FILE" = /* ]] || ENV_FILE="$PROJECT_DIR/$ENV_FILE"
[[ "$COMPOSE_FILE" = /* ]] || COMPOSE_FILE="$PROJECT_DIR/$COMPOSE_FILE"
[[ -f "$ENV_FILE" ]] || fail "Env file not found: $ENV_FILE"
[[ -f "$COMPOSE_FILE" ]] || fail "Compose file not found: $COMPOSE_FILE"
[[ -n "$MAIN_DUMP" ]] || fail "--main-dump is required"
[[ -f "$MAIN_DUMP" ]] || fail "Main dump not found: $MAIN_DUMP"

# Literal .env reading: an unquoted `$` in an unrelated secret must not abort
# under `set -u`; docker compose reads the same file via --env-file.
# shellcheck source=lib/env-file.sh
source "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/lib/env-file.sh"
# Export the whole file (as `set -a; source` did): its COMPOSE_PROJECT_NAME must
# override one inherited from the caller, or compose would target another stack.
load_env_file "$ENV_FILE" || fail "Cannot parse env file: $ENV_FILE"

# Backend owned by the production gate (ERP_BACKEND_OWNER=gate, ops/prod-gate) runs in the gate's own Compose project:
# this script neither sees nor stops it, and the gate's timer would start it again — on a database that is being
# replaced. The server owner pauses the gate first (sudo erp-prod-hold on <reason>): under the pause the gate stops
# its services and starts none — by timer, deploy, rollback or restart — until the owner lifts it. Checked before
# anything is touched and once more right before the database is dropped.
# The pause file alone is not enough: `erp-prod-hold on` writes it first and adds the line `confirmed <time>` only
# when it has seen the services stopped with no Docker operation outstanding (its exit code 0).
case "${ERP_BACKEND_OWNER:-}" in
  ""|gate) ;;
  *) fail "ERP_BACKEND_OWNER must be empty or 'gate'" ;;
esac
assert_gate_paused() {
  [[ "${ERP_BACKEND_OWNER:-}" == "gate" ]] || return 0
  # The path is the gate's own and fixed (ops/prod-gate, Paths.hold): a file anywhere else would prove nothing.
  local hold="/etc/erp-prod/hold" project="${ERP_PROD_GATE_PROJECT:-erp-prod}" running
  [[ "$STOP_WRITERS" == "1" ]] \
    || fail "ERP_BACKEND_OWNER=gate: --no-stop-writers is not supported — the gate's backend must be stopped for the restore (sudo erp-prod-hold on <reason>)."
  [[ -f "$hold" && ! -L "$hold" ]] \
    || fail "ERP_BACKEND_OWNER=gate: the gate is not paused ($hold is missing or is not a regular file). Run: sudo erp-prod-hold on 'database restore' — it stops the gate's backend and keeps it stopped; then repeat the restore."
  tail -n +2 -- "$hold" | grep -q '^confirmed ' \
    || fail "ERP_BACKEND_OWNER=gate: the gate is paused, but the stop of its services is not confirmed. Repeat: sudo erp-prod-hold on 'database restore' until it answers with code 0; then repeat the restore."
  running="$(docker ps --quiet --filter "label=com.docker.compose.project=$project")" \
    || fail "ERP_BACKEND_OWNER=gate: cannot list the gate's containers (project $project); the restore cannot continue safely."
  [[ -z "$running" ]] \
    || fail "ERP_BACKEND_OWNER=gate: the gate is paused, but its containers still run (project $project). Repeat: sudo erp-prod-hold on 'database restore' and check its answer; then repeat the restore."
}
assert_gate_paused

[[ -n "${PG_DB:-}" ]] || fail "PG_DB is required in .env"
[[ -n "${PG_USER:-}" ]] || fail "PG_USER is required in .env"
[[ -n "${PG_PASSWORD:-}" ]] || fail "PG_PASSWORD is required in .env"
[[ "$CONFIRM" == "$PG_DB" ]] || fail "Pass --confirm-db $PG_DB to confirm destructive restore"

if [[ "$RESTORE_GLOBALS" == "1" ]]; then
  [[ -n "$GLOBALS_DUMP" ]] || fail "--globals-dump is required with --restore-globals"
  [[ -f "$GLOBALS_DUMP" ]] || fail "Globals dump not found: $GLOBALS_DUMP"
fi

cd "$PROJECT_DIR"
compose=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")
timestamp="$(date +%Y%m%d_%H%M%S)"
mkdir -p "$PROJECT_DIR/backups/pre_restore"
script_path="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
writer_services=(backend cnc-telegram-worker)
configured_services=()
running_services=()

# DB reader connector (plan §17.7): a restored database brings back keys of external agents that were revoked after
# the backup was taken (or keys of another environment), and the connector's own pause flag of the backup. Right after
# the data section — before anything else can fail — every key still open is revoked (reason «restore», system actor,
# one audit row each) and the connector is paused by the operator flag (unpause: ops/db-reader, after a check); the
# failure trap does the same best-effort, so even an interrupted restore leaves no restored key working.
# A repeated run finds nothing left to revoke.
revoke_db_reader_keys() {
  # in the failure trap the whole call is bounded (DBR_REVOKE_TIMEOUT, server lock/statement limits): a guard kills the
  # process group 10 s after its first signal
  timeout "${DBR_REVOKE_TIMEOUT:-900}" "${compose[@]}" exec -T -e PGPASSWORD="$PG_PASSWORD" -e PGOPTIONS="${DBR_REVOKE_PGOPTIONS:-}" postgresdb \
    psql -X -q -U "$PG_USER" -d "$PG_DB" -v ON_ERROR_STOP=1 -v restore_id="restore-$timestamp" <<'SQL'
SELECT set_config('erp.db_reader_restore_id', :'restore_id', false);
-- 1. pause + revoke, committed on their own (psql autocommit): a later check can never roll them back
DO $$
DECLARE
  r record;
  restore_id text := current_setting('erp.db_reader_restore_id');
BEGIN
  IF to_regclass('db_reader.state') IS NOT NULL THEN
    EXECUTE 'UPDATE db_reader.state SET operator_paused = true, operator_paused_reason = ''restore''';
    -- a restore stopped inside the data section may not have loaded the singleton row yet: a paused one is created
    -- (no ON CONFLICT: the primary key comes only with post-data)
    EXECUTE 'INSERT INTO db_reader.state (singleton, operator_paused, operator_paused_reason)
             SELECT true, true, ''restore'' WHERE NOT EXISTS (SELECT 1 FROM db_reader.state)';
  END IF;
  IF to_regclass('db_reader.agents') IS NULL THEN
    RETURN;
  END IF;
  FOR r IN EXECUTE
    'UPDATE db_reader.agents SET revoked_at = now(), revoked_by = NULL, revoked_reason = ''restore''
      WHERE revoked_at IS NULL
      RETURNING agent_id, name'
  LOOP
    IF to_regclass('public.audit_log') IS NOT NULL THEN
      EXECUTE 'INSERT INTO audit_log (event, entity_type, entity_id, username, request_id, source, before_json, after_json)
               VALUES (''db_reader.agent.revoked'', ''db_reader_agent'', $1, ''restore-prod-backup'', $2, ''ops_restore'',
                       jsonb_build_object(''name'', $3::text, ''revoked'', false),
                       jsonb_build_object(''name'', $3::text, ''revoked'', true, ''reason'', ''restore''))'
        USING r.agent_id::text, restore_id, r.name;
    END IF;
  END LOOP;
END $$;
-- 2. verified, not assumed — a separate statement; dynamic SQL only for tables that exist (a dump older than
-- migration 303 has none of them)
DO $$
DECLARE
  n bigint;
BEGIN
  IF to_regclass('db_reader.state') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) FROM db_reader.state WHERE NOT operator_paused' INTO n;
    IF n > 0 THEN RAISE EXCEPTION 'db_reader.state: the connector pause is not in force'; END IF;
    EXECUTE 'SELECT count(*) FROM db_reader.state WHERE singleton AND operator_paused' INTO n;
    IF n = 0 THEN RAISE EXCEPTION 'db_reader.state: the connector pause is not in force'; END IF;
  END IF;
  IF to_regclass('db_reader.agents') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) FROM db_reader.agents WHERE revoked_at IS NULL' INTO n;
    IF n > 0 THEN RAISE EXCEPTION 'db_reader.agents: a key is still unrevoked'; END IF;
  END IF;
END $$;
SELECT 'dbr-cleanup:' || CASE WHEN to_regclass('db_reader.agents') IS NULL THEN 'absent' ELSE 'confirmed' END;
SQL
}

cleanup_and_report_failure() {
  local status=$?
  [[ -z "$globals_log" ]] || rm -f "$globals_log"
  if [[ -n "$pre_dump_candidate" && -z "$pre_dump" ]]; then
    rm -f "$pre_dump_candidate"
  fi

  if [[ "$RESTORE_STARTED" == "1" && "$RESTORE_COMPLETED" == "0" && "$DB_RESTORED" == "1" ]]; then
    printf '[%s] ERROR: the database %s IS restored, but starting the services failed — start them by hand (some may already run)\n' \
      "$(date +'%F %T')" "$PG_DB" >&2
  elif [[ "$RESTORE_STARTED" == "1" && "$RESTORE_COMPLETED" == "0" ]]; then
    printf '[%s] ERROR: Restore failed; database writers remain stopped\n' "$(date +'%F %T')" >&2
    if [[ "$DB_REPLACED" == "1" ]]; then
      # An aborted script (a guard, an interrupt) may leave pg_restore running INSIDE the database container: it would
      # keep loading data — DB reader keys too — after the revoke below. Its sessions are ended first (pg_restore
      # connects as application «pg_restore»), then the keys of whatever got loaded are revoked.
      printf '[%s] Stopping a pg_restore still loading into %s\n' "$(date +'%F %T')" "$PG_DB" >&2
      # one short attempt (terminate, wait 2 s, count; 4 s in all): the trap must finish inside a guard's 10 s window
      local restore_left="?"
      restore_left="$(printf '%s\n' \
          "SELECT pg_terminate_backend(pid, 2000) FROM pg_stat_activity WHERE datname = :'db' AND application_name = 'pg_restore';" \
          "SELECT count(*) FROM pg_stat_activity WHERE datname = :'db' AND application_name = 'pg_restore';" \
        | timeout 4 "${compose[@]}" exec -T -e PGPASSWORD="$PG_PASSWORD" postgresdb \
            psql -X -q -At -v ON_ERROR_STOP=1 -U "$PG_USER" -d postgres -v db="$PG_DB" 2>/dev/null | tail -1)" || restore_left="?"
      if [[ "$restore_left" == "0" ]]; then
        printf '[%s] No pg_restore session is left in %s\n' "$(date +'%F %T')" "$PG_DB" >&2
      else
        printf '[%s] WARNING: pg_restore sessions in %s NOT confirmed stopped (answer: %s) — stop the restore in the postgresdb container by hand\n' \
          "$(date +'%F %T')" "$PG_DB" "$restore_left" >&2
      fi
      printf '[%s] Revoking DB reader agent keys of the partly restored database\n' "$(date +'%F %T')" >&2
      local cleanup=""
      cleanup="$(DBR_REVOKE_TIMEOUT=5 DBR_REVOKE_PGOPTIONS='-c lock_timeout=2s -c statement_timeout=4s' revoke_db_reader_keys 2>/dev/null \
        | grep -o 'dbr-cleanup:[a-z]*' | tail -1)" || cleanup=""
      case "$cleanup:$restore_left" in
        dbr-cleanup:confirmed:0)
          printf '[%s] DB reader keys: revoked and the connector paused (verified)\n' "$(date +'%F %T')" >&2 ;;
        dbr-cleanup:absent:0)
          printf '[%s] DB reader tables are not restored yet — no keys to revoke\n' "$(date +'%F %T')" >&2 ;;
        dbr-cleanup:*)
          printf '[%s] WARNING: DB reader keys revoked for now, but pg_restore is NOT confirmed stopped — more keys may load: keep the backend stopped\n' "$(date +'%F %T')" >&2 ;;
        *)
          printf '[%s] WARNING: DB reader keys NOT confirmed revoked — keep the backend stopped\n' "$(date +'%F %T')" >&2 ;;
      esac
      printf '[%s] The database %s is INVALID (partly restored): repeat the whole restore before starting writers (marker %s)\n' \
        "$(date +'%F %T')" "$PG_DB" "$PROJECT_DIR/RESTORE_INCOMPLETE" >&2
    fi
    if [[ -n "$pre_dump" ]]; then
      printf '[%s] Pre-restore backup: %s\n' "$(date +'%F %T')" "$pre_dump" >&2
      printf '[%s] Recovery command:' "$(date +'%F %T')" >&2
      printf ' %q' "$script_path" \
        --project-dir "$PROJECT_DIR" \
        --env-file "$ENV_FILE" \
        --compose-file "$COMPOSE_FILE" \
        --main-dump "$pre_dump" \
        --confirm-db "$PG_DB" \
        --skip-pre-backup \
        --no-reset-sequences >&2
      printf '\n' >&2
    else
      printf '[%s] No pre-restore backup is available; do not start writers until the DB is recovered\n' "$(date +'%F %T')" >&2
    fi
  fi

  exit "$status"
}
trap cleanup_and_report_failure EXIT
# a signal to the script itself (Ctrl-C, a guard's TERM) goes through the same failure path, with the usual exit codes
trap 'exit 130' INT
trap 'exit 143' TERM

array_contains() {
  local needle="$1"
  shift
  local item
  for item in "$@"; do
    [[ "$item" == "$needle" ]] && return 0
  done
  return 1
}

configured_services_output="$("${compose[@]}" config --services)"
# a restarting container (restart: unless-stopped) comes back by itself: it counts as running and is stopped too
running_services_output="$("${compose[@]}" ps --services --status running --status restarting)"
mapfile -t configured_services <<<"$configured_services_output"
mapfile -t running_services <<<"$running_services_output"

stop_if_running() {
  local service="$1"
  array_contains "$service" "${configured_services[@]}" || return 0
  array_contains "$service" "${running_services[@]}" || return 0
  log "Stopping $service before restore"
  "${compose[@]}" stop "$service" >/dev/null
  stopped_services+=("$service")
}

db_exists() {
  "${compose[@]}" exec -T -e PGPASSWORD="$PG_PASSWORD" postgresdb \
    psql -U "$PG_USER" -d postgres -tA --set=db_name="$PG_DB" <<'SQL' | grep -qx '1'
SELECT 1 FROM pg_database WHERE datname = :'db_name';
SQL
}

defer_cut_result_check() {
  "${compose[@]}" exec -T -e PGPASSWORD="$PG_PASSWORD" postgresdb \
    psql -U "$PG_USER" -d "$PG_DB" -v ON_ERROR_STOP=1 <<'SQL'
CREATE SCHEMA erp_restore_support;
CREATE TABLE erp_restore_support.deferred_check (
  table_schema text NOT NULL,
  table_name text NOT NULL,
  constraint_name text NOT NULL,
  constraint_definition text NOT NULL,
  was_validated boolean NOT NULL,
  constraint_comment text
);

INSERT INTO erp_restore_support.deferred_check
SELECT n.nspname,
       cls.relname,
       c.conname,
       pg_get_constraintdef(c.oid, true),
       c.convalidated,
       obj_description(c.oid, 'pg_constraint')
FROM pg_constraint c
JOIN pg_class cls ON cls.oid = c.conrelid
JOIN pg_namespace n ON n.oid = cls.relnamespace
WHERE c.conrelid = to_regclass('public.cut_result')
  AND c.conname = 'chk_cut_result_snapshot_shape'
  AND c.contype = 'c';

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM erp_restore_support.deferred_check LOOP
    EXECUTE format('ALTER TABLE %I.%I DROP CONSTRAINT %I',
                   r.table_schema, r.table_name, r.constraint_name);
  END LOOP;
END $$;
SQL
}

restore_cut_result_check() {
  "${compose[@]}" exec -T -e PGPASSWORD="$PG_PASSWORD" postgresdb \
    psql -U "$PG_USER" -d "$PG_DB" -v ON_ERROR_STOP=1 <<'SQL'
DO $$
DECLARE
  r record;
  definition_without_validation text;
BEGIN
  FOR r IN SELECT * FROM erp_restore_support.deferred_check LOOP
    definition_without_validation := regexp_replace(
      r.constraint_definition,
      '[[:space:]]+NOT VALID[[:space:]]*$',
      '',
      'i'
    );
    EXECUTE format('ALTER TABLE %I.%I ADD CONSTRAINT %I %s NOT VALID',
                   r.table_schema, r.table_name, r.constraint_name,
                   definition_without_validation);
    IF r.was_validated THEN
      EXECUTE format('ALTER TABLE %I.%I VALIDATE CONSTRAINT %I',
                     r.table_schema, r.table_name, r.constraint_name);
    END IF;
    IF r.constraint_comment IS NOT NULL THEN
      EXECUTE format('COMMENT ON CONSTRAINT %I ON %I.%I IS %L',
                     r.constraint_name, r.table_schema, r.table_name,
                     r.constraint_comment);
    END IF;
  END LOOP;
END $$;
DROP SCHEMA erp_restore_support CASCADE;
SQL
}

# Globals of a running connector bring its roles with LOGIN (and REPLICATION for the replicator) into a cluster whose
# pg_hba has no connector block yet: both roles are made NOLOGIN NOREPLICATION right after the globals ran — whatever
# their outcome, before any error check can stop the script — and checked; only ops/db-reader/bootstrap-roles.sh gives
# LOGIN back after its pg_hba block is in place.
# The globals stream never gives these roles LOGIN or REPLICATION (pg_dumpall writes their attributes in one
# `ALTER ROLE … WITH …;` line): even an interrupted restore cannot leave them able to log in.
strip_db_reader_logins() {
  sed -E '/^ALTER ROLE "?(erp_db_reader|erp_replicator)"? /{s/ LOGIN([ ;])/ NOLOGIN\1/g; s/ REPLICATION([ ;])/ NOREPLICATION\1/g}'
}

disable_db_reader_logins() {
  log "Disabling login of the DB reader roles (if present)"
  "${compose[@]}" exec -T -e PGPASSWORD="$PG_PASSWORD" postgresdb \
    psql -X -v ON_ERROR_STOP=1 -q -U "$PG_USER" -d postgres -c \
    "DO \$\$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY['erp_db_reader', 'erp_replicator'] LOOP IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('ALTER ROLE %I NOLOGIN NOREPLICATION', r); END IF; END LOOP; IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('erp_db_reader', 'erp_replicator') AND (rolcanlogin OR rolreplication)) THEN RAISE EXCEPTION 'DB reader roles still can log in'; END IF; END \$\$;"
}

restore_globals() {
  local globals_rc=0
  globals_log="$(mktemp "$PROJECT_DIR/backups/pre_restore/globals_restore.XXXXXX.log")"
  if [[ "$GLOBALS_DUMP" == *.gz ]]; then
    gzip -dc "$GLOBALS_DUMP" | strip_db_reader_logins | "${compose[@]}" exec -T -e PGPASSWORD="$PG_PASSWORD" postgresdb \
      psql -U "$PG_USER" -d postgres -v ON_ERROR_STOP=0 >"$globals_log" 2>&1 || globals_rc=$?
  else
    strip_db_reader_logins < "$GLOBALS_DUMP" | "${compose[@]}" exec -T -e PGPASSWORD="$PG_PASSWORD" postgresdb \
      psql -U "$PG_USER" -d postgres -v ON_ERROR_STOP=0 >"$globals_log" 2>&1 || globals_rc=$?
  fi
  disable_db_reader_logins
  (( globals_rc == 0 )) || fail "restoring globals failed (exit $globals_rc)"

  local unexpected_errors
  unexpected_errors="$(grep -E '(^|: )(ERROR|FATAL):' "$globals_log" \
    | grep -Ev 'ERROR:[[:space:]]+role ".*" already exists$' || true)"
  if [[ -n "$unexpected_errors" ]]; then
    printf '%s\n' "$unexpected_errors" >&2
    fail "Unexpected error while restoring globals"
  fi
  rm -f "$globals_log"
  globals_log=""
}

# DB reader connector (plan §17.7): a backend that keeps running through the restore would accept keys of the restored
# database (revoked after the backup was taken) from the moment their table is loaded until they are revoked again.
# With the agents' API on — in the env file or in the running container (it may run an older configuration), in any
# spelling the backend accepts (1/true/yes/on, any case) — the backend must be stopped for the restore.
db_reader_http_on() {
  local value="${1,,}"
  [[ "$value" == "1" || "$value" == "true" || "$value" == "yes" || "$value" == "on" ]]
}
if [[ "$STOP_WRITERS" == "0" ]]; then
  running_http=""
  if array_contains backend "${running_services[@]}"; then
    running_http="$("${compose[@]}" exec -T backend sh -c 'printf %s "${BACKEND_ENABLE_DB_READER_HTTP:-}"' 2>/dev/null)" \
      || fail "--no-stop-writers: cannot read the DB reader API flag of the running backend; stop writers (default) instead."
  fi
  if db_reader_http_on "${BACKEND_ENABLE_DB_READER_HTTP:-}" || db_reader_http_on "$running_http"; then
    fail "--no-stop-writers with the DB reader agents API on: restored keys could be used during the restore. Stop writers (default) or turn the agents' API off and recreate the backend first."
  fi
fi

RESTORE_STARTED=1

if [[ "$STOP_WRITERS" == "1" ]]; then
  for service in "${writer_services[@]}"; do
    stop_if_running "$service"
  done
fi
if [[ "$STOP_HASURA" == "1" ]]; then
  stop_if_running hasura
fi

# DB reader connector: no backend may serve while the database is replaced (restored keys would be accepted until
# they are revoked again) — whatever its state was when the services were listed.
if [[ "$STOP_WRITERS" == "1" ]]; then
  still_up="$("${compose[@]}" ps --services --status running --status restarting)"
  if grep -qx backend <<<"$still_up"; then
    "${compose[@]}" stop backend >/dev/null
    array_contains backend "${stopped_services[@]}" || stopped_services+=(backend)
    still_up="$("${compose[@]}" ps --services --status running --status restarting)"
    grep -qx backend <<<"$still_up" && fail "backend is still running after stop; the restore cannot continue safely"
  fi
fi

# A previous restore that did not finish left RESTORE_INCOMPLETE: the current database is partly restored — never dump
# it as a rollback backup; the last known-good pre-restore backup named in the marker stays the recovery source.
previous_good=""
if [[ -e "$PROJECT_DIR/RESTORE_INCOMPLETE" ]]; then
  previous_good="$(sed -n 's/^pre_restore=//p' "$PROJECT_DIR/RESTORE_INCOMPLETE" | tail -1)"
  log "WARNING: a previous restore did not finish ($PROJECT_DIR/RESTORE_INCOMPLETE): the current database is not dumped"
  if [[ -n "$previous_good" && -f "$previous_good" ]]; then
    log "Last known-good pre-restore backup: $previous_good"
    pre_dump="$previous_good"
  else
    previous_good=""
    log "No known-good pre-restore backup is recorded"
  fi
elif [[ "$SKIP_PRE_BACKUP" == "0" ]] && db_exists; then
  pre_dump_candidate="$PROJECT_DIR/backups/pre_restore/pre_restore_${PG_DB}_${timestamp}.dump"
  log "Creating pre-restore dump: $pre_dump_candidate"
  "${compose[@]}" exec -T -e PGPASSWORD="$PG_PASSWORD" postgresdb \
    pg_dump -U "$PG_USER" -d "$PG_DB" -Fc > "$pre_dump_candidate"
  pre_dump="$pre_dump_candidate"
fi

if [[ "$RESTORE_GLOBALS" == "1" ]]; then
  log "Restoring globals"
  restore_globals
fi

# The dump carries the column grants of the DB reader connector (migration 303) to the role erp_db_reader; on a
# cluster without that role the fail-fast pg_restore would stop after the database was dropped. The role is
# cluster-wide: create it NOLOGIN through the maintenance database (bootstrap-roles.sh gives LOGIN later, if wanted).
log "Ensuring the DB reader role exists (NOLOGIN) for the grants in the dump"
"${compose[@]}" exec -T -e PGPASSWORD="$PG_PASSWORD" postgresdb \
  psql -X -v ON_ERROR_STOP=1 -q -U "$PG_USER" -d postgres -c \
  "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_db_reader') THEN CREATE ROLE erp_db_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS; END IF; END \$\$;"

# A marker that survives even a SIGKILL of this script: the database is being replaced; it goes away (renamed) only
# when the restore completes. While it exists, writers must not be started (see ops/README.md).
assert_gate_paused
printf 'restore of %s started %s (%s)\npre_restore=%s\n' "$PG_DB" "$(date -u +%FT%TZ)" "$MAIN_DUMP" "$pre_dump" > "$PROJECT_DIR/RESTORE_INCOMPLETE"
log "Dropping and recreating database $PG_DB"
"${compose[@]}" exec -T -e PGPASSWORD="$PG_PASSWORD" postgresdb \
  dropdb -U "$PG_USER" --force --if-exists "$PG_DB"
# only now is the original database gone (a failed drop leaves its keys and pause state alone)
DB_REPLACED=1
"${compose[@]}" exec -T -e PGPASSWORD="$PG_PASSWORD" postgresdb \
  createdb -U "$PG_USER" -O "$PG_USER" "$PG_DB"

log "Restoring main dump: pre-data"
"${compose[@]}" exec -T -e PGPASSWORD="$PG_PASSWORD" postgresdb \
  pg_restore -U "$PG_USER" -d "$PG_DB" --no-owner --role "$PG_USER" \
    --exit-on-error --section=pre-data < "$MAIN_DUMP"

log "Deferring order-sensitive cut-result CHECK during COPY"
defer_cut_result_check

log "Restoring main dump: data"
"${compose[@]}" exec -T -e PGPASSWORD="$PG_PASSWORD" postgresdb \
  pg_restore -U "$PG_USER" -d "$PG_DB" --no-owner --role "$PG_USER" \
    --exit-on-error --section=data < "$MAIN_DUMP"

log "DB reader: revoking every agent key of the restored database, connector paused"
revoke_db_reader_keys

log "Restoring main dump: post-data"
"${compose[@]}" exec -T -e PGPASSWORD="$PG_PASSWORD" postgresdb \
  pg_restore -U "$PG_USER" -d "$PG_DB" --no-owner --role "$PG_USER" \
    --exit-on-error --section=post-data < "$MAIN_DUMP"

log "Restoring deferred cut-result CHECK"
restore_cut_result_check

log "Running basic DB check"
"${compose[@]}" exec -T -e PGPASSWORD="$PG_PASSWORD" postgresdb \
  psql -U "$PG_USER" -d "$PG_DB" -tAc "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public';"

if [[ "$RESET_SEQUENCES" == "1" ]]; then
  # A pg_restore'd dump leaves identity/serial sequences behind the column max,
  # so the first INSERT after restore collides on the PK (HTTP 500). Realign every
  # public sequence to MAX(col) so new inserts continue cleanly. Idempotent.
  log "Realigning identity sequences to column max (post-restore drift guard)"
  "${compose[@]}" exec -T -e PGPASSWORD="$PG_PASSWORD" postgresdb \
    psql -U "$PG_USER" -d "$PG_DB" -v ON_ERROR_STOP=1 <<'SQL'
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT n.nspname AS sch, c.relname AS tbl, a.attname AS col,
           pg_get_serial_sequence(format('%I.%I', n.nspname, c.relname), a.attname) AS seq
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    WHERE n.nspname = 'public' AND c.relkind = 'r'
      AND pg_get_serial_sequence(format('%I.%I', n.nspname, c.relname), a.attname) IS NOT NULL
  LOOP
    EXECUTE format('SELECT setval(%L, COALESCE((SELECT MAX(%I) FROM %I.%I), 1))',
                   r.seq, r.col, r.sch, r.tbl);
  END LOOP;
END $$;
SQL
fi

# 1C agent integration (plan §6.8): the 1C data copy (onec_etl_*) is not in the dump, and
# agents may already hold configuration versions/runs newer than the backup. Every source gets
# a new generation (runs of the old one are refused 409 RUN_GENERATION_CLOSED) and publishing
# to agents stays blocked until each agent's first heartbeat after the restore (fresh
# activeConfigVersion). Then: publish with PauseEtl, start_full_sync, mode Normal (ops/README).
if [[ "$KEEP_ONEC_STATE" == "1" ]]; then
  # Rollback on the same server from a copy that holds the 1C data too (--include-onec-etl-data), taken with the
  # writers stopped: the agents have seen no backend since, so their runs and configuration versions are exactly
  # what this database says. A new generation would refuse their runs and force a full export for nothing.
  log "1C agent: state kept as restored (--keep-onec-state): source generations and publishing are not touched"
else
log "1C agent: new source generations, configuration publishing blocked until fresh heartbeats"
ONEC_RESTORE_ID="restore-$(date -u +%Y%m%dT%H%M%SZ)"
"${compose[@]}" exec -T -e PGPASSWORD="$PG_PASSWORD" postgresdb \
  psql -U "$PG_USER" -d "$PG_DB" -v ON_ERROR_STOP=1 -v restore_id="$ONEC_RESTORE_ID" <<'SQL'
SELECT set_config('erp.onec_restore_id', :'restore_id', false);
DO $$
DECLARE
  r record;
  restore_id text := current_setting('erp.onec_restore_id');
  audit uuid;
BEGIN
  IF to_regclass('public.onec_sources') IS NULL THEN
    RETURN;
  END IF;
  FOR r IN
    UPDATE onec_sources s SET generation = s.generation + 1, generation_ref = gen_random_uuid(), updated_at = now()
      FROM (SELECT source_id, generation AS old_generation FROM onec_sources) o
     WHERE o.source_id = s.source_id
     RETURNING s.source_id, o.old_generation, s.generation
  LOOP
    -- Audit of the transition (plan §8.1): system actor, the restore operation id, before/after.
    INSERT INTO audit_log (event, entity_type, entity_id, username, request_id, source, before_json, after_json)
    VALUES ('onec.source.generation_bumped', 'onec_source', r.source_id::text, 'restore-prod-backup', restore_id, 'ops_restore',
            jsonb_build_object('generation', r.old_generation), jsonb_build_object('generation', r.generation, 'reason', 'restore'))
    RETURNING audit_id INTO audit;
    INSERT INTO onec_audit_links (audit_id, actor_kind, source_id, source_generation, request_id)
    VALUES (audit, 'system', r.source_id, r.generation, restore_id);
  END LOOP;
  UPDATE onec_agents SET config_publish_blocked = true, config_publish_blocked_at = now();
  IF to_regclass('public.onec_etl_runs') IS NOT NULL THEN
    UPDATE onec_etl_runs SET status = 'abandoned', updated_at = now() WHERE status = 'receiving';
  END IF;
  -- Entity state survives the dump (revocation bans stay); what described the missing copy is reset.
  IF to_regclass('public.onec_etl_entity_state') IS NOT NULL THEN
    UPDATE onec_etl_entity_state SET last_run_id = NULL, last_run_at = NULL, last_status = NULL, last_read_scope = NULL,
           last_completeness = NULL, last_completeness_reason = NULL, last_snapshot_at = NULL, last_full_run_id = NULL,
           last_full_at = NULL, last_error_code = NULL, last_error_message = NULL, row_count = 0, deleted_count = 0,
           missing_count = 0, updated_at = now();
    -- Snapshot columns exist from migration 200 on (the dump may predate it).
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'onec_etl_entity_state' AND column_name = 'snapshot_version') THEN
      EXECUTE 'UPDATE onec_etl_entity_state SET snapshot_version = NULL, snapshot_rejected_reason = NULL';
    END IF;
  END IF;
END $$;
SQL
fi

# The database itself is complete from here on: the marker goes away BEFORE writers start (a failure while starting
# them is a service problem, not a reason to restore again).
mv -f "$PROJECT_DIR/RESTORE_INCOMPLETE" "$PROJECT_DIR/RESTORE_INCOMPLETE.done-$(date -u +%Y%m%dT%H%M%SZ)" \
  || fail "cannot rename $PROJECT_DIR/RESTORE_INCOMPLETE — the database is restored, but writers are not started"
DB_RESTORED=1
log "Database restored; starting the stopped services"
if [[ "${ERP_BACKEND_OWNER:-}" == "gate" ]]; then
  log "The backend belongs to the production gate and stays stopped under the owner's pause: after the checks of this restore, lift it — sudo erp-prod-hold off"
fi
services_to_restart=()
restart_command=(up -d)
if [[ "${ERP_BACKEND_OWNER:-}" == "gate" ]]; then
  # Under the gate the services stopped above are started as they are, not brought `up`. `start` creates nothing:
  # it cannot start the backend as the worker's dependency (the stack's compose file still lists it; deploy-stack.sh
  # removes it with an overlay this script does not use) — a second backend outside the gate and under the owner's
  # pause. Nor can it recreate a service from the base file alone, dropping what its overlays gave it: the worker
  # would lose its data directory (ERP_BACKEND_DATA_DIR) and write CNC media where the gate's backend does not look.
  restart_command=(start)
fi
for service in "${stopped_services[@]}"; do
  if [[ "$service" == "backend" && "${ERP_BACKEND_OWNER:-}" == "gate" ]]; then
    log "A backend of this stack was running besides the gate's one and was stopped: it is NOT started again (the backend belongs to the gate)"
  elif [[ "$service" == "hasura" && "$START_HASURA" == "1" ]]; then
    services_to_restart+=("$service")
  elif [[ "$service" != "hasura" && "$START_WRITERS" == "1" ]]; then
    services_to_restart+=("$service")
  fi
done

if [[ "${#services_to_restart[@]}" -gt 0 ]]; then
  log "Restarting services: ${services_to_restart[*]}"
  "${compose[@]}" "${restart_command[@]}" "${services_to_restart[@]}"
fi
if [[ "${ERP_BACKEND_OWNER:-}" == "gate" ]]; then
  stack_running="$("${compose[@]}" ps --services --status running --status restarting)" \
    || fail "the database is restored, but the services of this stack cannot be listed: check that no backend runs in it (the backend belongs to the gate)"
  if grep -qx backend <<<"$stack_running"; then
    fail "the database is restored, but a backend runs in this stack besides the gate's one: stop it (docker compose stop backend) before lifting the pause"
  fi
fi

RESTORE_COMPLETED=1
log "Restore complete"
