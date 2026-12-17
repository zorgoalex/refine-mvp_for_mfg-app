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
ENV_FILE_ARG_SET=0
COMPOSE_FILE_ARG_SET=0
RESTORE_STARTED=0
RESTORE_COMPLETED=0
# set when the old database is dropped: from then on a failure may leave restored data (DB reader keys) behind
DB_REPLACED=0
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
  "${compose[@]}" exec -T -e PGPASSWORD="$PG_PASSWORD" postgresdb \
    psql -X -q -U "$PG_USER" -d "$PG_DB" -v ON_ERROR_STOP=1 -v restore_id="restore-$timestamp" <<'SQL'
SELECT set_config('erp.db_reader_restore_id', :'restore_id', false);
DO $$
DECLARE
  r record;
  restore_id text := current_setting('erp.db_reader_restore_id');
BEGIN
  IF to_regclass('db_reader.state') IS NOT NULL THEN
    UPDATE db_reader.state SET operator_paused = true, operator_paused_reason = 'restore';
  END IF;
  IF to_regclass('db_reader.agents') IS NULL THEN
    RETURN;
  END IF;
  FOR r IN
    UPDATE db_reader.agents SET revoked_at = now(), revoked_by = NULL, revoked_reason = 'restore'
     WHERE revoked_at IS NULL
     RETURNING agent_id, name
  LOOP
    IF to_regclass('public.audit_log') IS NOT NULL THEN
      INSERT INTO audit_log (event, entity_type, entity_id, username, request_id, source, before_json, after_json)
      VALUES ('db_reader.agent.revoked', 'db_reader_agent', r.agent_id::text, 'restore-prod-backup', restore_id, 'ops_restore',
              jsonb_build_object('name', r.name, 'revoked', false),
              jsonb_build_object('name', r.name, 'revoked', true, 'reason', 'restore'));
    END IF;
  END LOOP;
END $$;
SQL
}

cleanup_and_report_failure() {
  local status=$?
  [[ -z "$globals_log" ]] || rm -f "$globals_log"
  if [[ -n "$pre_dump_candidate" && -z "$pre_dump" ]]; then
    rm -f "$pre_dump_candidate"
  fi

  if [[ "$RESTORE_STARTED" == "1" && "$RESTORE_COMPLETED" == "0" ]]; then
    printf '[%s] ERROR: Restore failed; database writers remain stopped\n' "$(date +'%F %T')" >&2
    if [[ "$DB_REPLACED" == "1" ]]; then
      printf '[%s] Revoking DB reader agent keys of the partly restored database (best effort)\n' "$(date +'%F %T')" >&2
      revoke_db_reader_keys >/dev/null 2>&1 || true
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

if [[ "$SKIP_PRE_BACKUP" == "0" ]] && db_exists; then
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

services_to_restart=()
for service in "${stopped_services[@]}"; do
  if [[ "$service" == "hasura" && "$START_HASURA" == "1" ]]; then
    services_to_restart+=("$service")
  elif [[ "$service" != "hasura" && "$START_WRITERS" == "1" ]]; then
    services_to_restart+=("$service")
  fi
done

if [[ "${#services_to_restart[@]}" -gt 0 ]]; then
  log "Restarting services: ${services_to_restart[*]}"
  "${compose[@]}" up -d "${services_to_restart[@]}"
fi

RESTORE_COMPLETED=1
log "Restore complete"
