# shellcheck shell=bash
# The migration barrier (plan §§14.1, 15, 17.4, 18.5, 19.4). Sourced by ops/apply-migrations.sh; uses its
# _exec / pg_query / err / die, $CONTAINER and APPLIED_SUM (the ledger the plan was made from).
#
# begin: one long-lived psql session takes an advisory lock and keeps it for the whole mutating run (two runs never
#        overlap); under the lock the ledger must still equal APPLIED_SUM (else: stop, rerun to plan again). If the DB
#        reader schema exists: db_reader.state.migration_paused = true with this run as owner (taking over a crashed
#        run's pause), wait until the replica has REPLAYED the pause (every new reader transaction then sees it in
#        gate()), then wait until no non-idle erp_db_reader session is left there — terminating the rest, confirming 0.
# each file (pg_apply_file): the lock session must be alive and still hold the lock; a file that created the schema
#        (303) gets the pause right after it, before the next file.
# end:   if the schema exists: db_reader.refresh_grants() and clear the pause this run owns (checked by RETURNING).
# Anything that cannot be confirmed stops the run with the pause kept (fail-closed); the next run — even with nothing
# to apply — takes a left pause over and clears it.

DBR_LOCK_KEY=734201300303
DBR_RUN_ID="${DBR_RUN_ID:-migrations-$(date -u +%Y%m%dT%H%M%SZ)-$$}"
DBR_LOCKED=0
DBR_LOCK_DIR=""
DBR_LOCK_PID=""
DBR_LOCK_BACKEND=""
DBR_LOCK_IN=""

# The operator's limits (--lock-timeout / --statement-timeout of apply-migrations.sh, when that runner has them) apply
# to every barrier statement too: a row lock on db_reader.state or a slow grant refresh cannot hold the run unbounded.
# The SET lines and the statement go to psql on stdin — separate statements, like pg_apply_file does — so the limits
# are in force when the statement starts (a SET inside one `psql -c` string is not).
dbr_limits() {
  if declare -F pg_session_limits >/dev/null; then pg_session_limits; fi
}
dbr_q() {
  local limits
  limits="$(dbr_limits)"
  if [ -z "$limits" ]; then
    pg_query "$1"
    return
  fi
  { printf '%s\n' "$limits"; printf '%s\n' "$1"; } \
    | _exec sh -c 'psql -X -U "${MIG_USER:-$POSTGRES_USER}" -d "${MIG_DB:-$POSTGRES_DB}" -v ON_ERROR_STOP=1 -qtAF "|"'
}
# A PostgreSQL duration as the operator passed it (validated like apply-migrations.sh does) → whole seconds, rounded up.
dbr_valid_timeout() { [[ "${1:-}" =~ ^[1-9][0-9]{0,5}(ms|s|min)$ ]]; }
dbr_ceil_s() {
  case "$1" in
    *ms) echo $(( (${1%ms} + 999) / 1000 )) ;;
    *min) echo $(( ${1%min} * 60 )) ;;
    *s) echo "${1%s}" ;;
  esac
}
# The advisory-lock session: lock_timeout = --lock-timeout as given (else 120s), statement_timeout = --statement-timeout
# when given; the shell waits for the answer the shorter of the two (in whole seconds) + 10 s.
dbr_lock_session_settings() {
  local lt=120s
  dbr_valid_timeout "${LOCK_TIMEOUT:-}" && lt="$LOCK_TIMEOUT"
  printf "SET lock_timeout = '%s';\n" "$lt"
  if dbr_valid_timeout "${STATEMENT_TIMEOUT:-}"; then printf "SET statement_timeout = '%s';\n" "$STATEMENT_TIMEOUT"; fi
}
dbr_lock_wait_s() {
  local w=120 st
  dbr_valid_timeout "${LOCK_TIMEOUT:-}" && w="$(dbr_ceil_s "$LOCK_TIMEOUT")"
  if dbr_valid_timeout "${STATEMENT_TIMEOUT:-}"; then
    st="$(dbr_ceil_s "$STATEMENT_TIMEOUT")"
    (( st < w )) && w="$st"
  fi
  echo "$w"
}
# Server-side limits of the replica queries: the operator's, else statement_timeout 10s (a stuck replica query must not
# stall the drain loops, which count wall-clock time).
dbr_replica_pgoptions() {
  local o=""
  if dbr_valid_timeout "${LOCK_TIMEOUT:-}"; then o="-c lock_timeout=$LOCK_TIMEOUT"; fi
  # statement_timeout: the operator's, capped at 20s (below the host `timeout 30` of each replica probe); else 10s
  if dbr_valid_timeout "${STATEMENT_TIMEOUT:-}" && [ "$(dbr_ceil_s "$STATEMENT_TIMEOUT")" -le 20 ]; then
    o="$o -c statement_timeout=$STATEMENT_TIMEOUT"
  elif dbr_valid_timeout "${STATEMENT_TIMEOUT:-}"; then
    o="$o -c statement_timeout=20s"
  else
    o="$o -c statement_timeout=10s"
  fi
  echo "${o# }"
}

# true / false; dies when the primary cannot answer (an error is not "no schema").
dbr_schema_exists() {
  local answer
  answer="$(dbr_q "SELECT to_regnamespace('db_reader') IS NOT NULL;")" \
    || die "db-reader barrier: cannot query the primary — stopped"
  [ "$answer" = "t" ]
}

# md5 of the sorted "filename:checksum" lines: of APPLIED_SUM (the plan) and of the ledger now.
dbr_plan_fp() {
  local k
  for k in "${!APPLIED_SUM[@]}"; do printf '%s:%s\n' "$k" "${APPLIED_SUM[$k]}"; done | LC_ALL=C sort | md5sum | cut -d' ' -f1
}
dbr_ledger_fp() {
  local exists lines
  exists="$(dbr_q "SELECT to_regclass('public.schema_migrations') IS NOT NULL;")" || return 1
  if [ "$exists" = "t" ]; then
    lines="$(dbr_q "SELECT filename || ':' || checksum FROM schema_migrations;")" || return 1
  else
    lines=""
  fi
  if [ -n "$lines" ]; then printf '%s\n' "$lines"; fi | LC_ALL=C sort | md5sum | cut -d' ' -f1
}

dbr_release_lock() {
  if [ -n "$DBR_LOCK_IN" ]; then
    exec {DBR_LOCK_IN}>&-
    DBR_LOCK_IN=""
  fi
  if [ -n "$DBR_LOCK_PID" ]; then
    # closing stdin ends the psql session and with it the lock
    if kill -0 "$DBR_LOCK_PID" 2>/dev/null; then
      sleep 1
      kill "$DBR_LOCK_PID" 2>/dev/null || true
    fi
    wait "$DBR_LOCK_PID" 2>/dev/null || true
    DBR_LOCK_PID=""
  fi
  if [ -n "$DBR_LOCK_DIR" ]; then
    mv "$DBR_LOCK_DIR" "${DBR_LOCK_DIR}.done" 2>/dev/null || true   # temp dir, cleaned by the system; no rm in scripts
    DBR_LOCK_DIR=""
  fi
  DBR_LOCKED=0
}

dbr_take_lock() {
  local answer="" line wait_s
  DBR_LOCK_DIR="$(mktemp -d)"
  trap dbr_release_lock EXIT
  mkfifo "$DBR_LOCK_DIR/in" "$DBR_LOCK_DIR/out"
  _exec sh -c 'psql -X -U "${MIG_USER:-$POSTGRES_USER}" -d "${MIG_DB:-$POSTGRES_DB}" -v ON_ERROR_STOP=1 -qtA' \
    < "$DBR_LOCK_DIR/in" > "$DBR_LOCK_DIR/out" &
  DBR_LOCK_PID=$!
  exec {DBR_LOCK_IN}>"$DBR_LOCK_DIR/in"
  exec {DBR_LOCK_OUT}<"$DBR_LOCK_DIR/out"
  # the session must outlive the run: no server-side idle timeouts; the wait for the lock itself is bounded
  wait_s="$(dbr_lock_wait_s)"
  { dbr_lock_session_settings
    printf "SET idle_session_timeout = 0;\nSET idle_in_transaction_session_timeout = 0;\nSELECT pg_advisory_lock(%s);\nSELECT 'db-reader-locked:' || pg_backend_pid();\n" \
      "$DBR_LOCK_KEY"; } >&"$DBR_LOCK_IN"
  while IFS= read -r -t "$((wait_s + 10))" line <&"$DBR_LOCK_OUT"; do
    case "$line" in db-reader-locked:*) answer="${line#db-reader-locked:}"; break ;; esac
  done
  exec {DBR_LOCK_OUT}<&-
  [ -n "$answer" ] || die "db-reader barrier: could not take the migration lock in ${wait_s} s (another migration run?)"
  DBR_LOCK_BACKEND="$answer"
  DBR_LOCKED=1
}

# Outside a barrier: nothing to check. Inside: the lock session process is alive and its backend still holds the lock.
dbr_assert_lock() {
  [ "$DBR_LOCKED" = "1" ] || return 0
  local held
  if ! kill -0 "$DBR_LOCK_PID" 2>/dev/null; then
    err "db-reader barrier: the migration lock session ended — stopped"
    return 1
  fi
  held="$(dbr_q "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND granted AND pid = $DBR_LOCK_BACKEND
                      AND ((classid::bigint << 32) | objid::bigint) = $DBR_LOCK_KEY AND objsubid = 1;")" || held="?"
  if [ "$held" != "1" ]; then
    err "db-reader barrier: the migration lock is no longer held (answer: $held) — stopped"
    return 1
  fi
}

# The replica container of the same compose project directory as the primary container (label working_dir).
dbr_replica_container() {
  local dir
  dir="$(docker inspect "$CONTAINER" --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}')" \
    || return 1
  [ -n "$dir" ] || return 0
  docker ps --filter label=com.docker.compose.service=postgres-reader \
    --filter "label=com.docker.compose.project.working_dir=$dir" --format '{{.Names}}' | awk 'NR == 1'
}

dbr_replica_psql() {
  # same superuser and database as the primary (the replica is a physical copy); local socket inside the container
  # The query travels in the environment, so the command needs no stdin — and must not inherit one: `timeout` runs
  # its child in a background process group, where `docker exec -i` reading the operator's terminal is stopped by
  # SIGTTIN for good and the limit never fires (a production run hung this way with the connector paused).
  # Hence no -i, stdin from /dev/null, and -k so that even a stopped child ends.
  local replica="$1" sql="$2"
  timeout -k 5 30 docker exec -e DBR_U="$DBR_SUPERUSER" -e DBR_D="$DBR_DATABASE" -e DBR_Q="$sql" \
    -e PGOPTIONS="$(dbr_replica_pgoptions)" "$replica" \
    sh -c 'psql -X -U "$DBR_U" -d "$DBR_D" -v ON_ERROR_STOP=1 -qtA -c "$DBR_Q"' </dev/null
}

# Pause owned by this run + drain of the replica. Returns 1 (with the pause kept) when anything is unconfirmed.
dbr_pause_and_drain() {
  local replica active paused waited=0 terminated=0 started terminated_at=0
  dbr_q "UPDATE db_reader.state SET migration_paused = true, migration_owner = '$DBR_RUN_ID' WHERE singleton;" >/dev/null \
    || { err "db-reader barrier: could not set the migration pause"; return 1; }
  err "db-reader barrier: connector paused for migrations (run $DBR_RUN_ID)"

  replica="$(dbr_replica_container)" || { err "db-reader barrier: cannot inspect $CONTAINER — stopped, the connector stays paused"; return 1; }
  if [ -z "$replica" ]; then
    err "db-reader barrier: no running replica container — nothing to drain"
    return 0
  fi
  DBR_SUPERUSER="$(dbr_q "SELECT current_user;")" || return 1
  DBR_DATABASE="$(dbr_q "SELECT current_database();")" || return 1

  # 1. the replica must have replayed THIS run's pause: from then on every new reader transaction sees it in gate()
  started=$(date +%s)
  while :; do
    # this run's pause, not a previous run's one the lagging replica still shows
    paused="$(dbr_replica_psql "$replica" "SELECT (migration_paused AND migration_owner = '$DBR_RUN_ID')::text FROM db_reader.state WHERE singleton;" 2>/dev/null || echo "?")"
    [ "$paused" = "true" ] && break
    waited=$(( $(date +%s) - started ))
    if [ "$waited" -ge 60 ]; then
      err "db-reader barrier: the replica has not replayed the pause in 60 s (answer: $paused) — stopped, the connector stays paused"
      return 1
    fi
    sleep 1
  done

  # 2. no reader session may still run a statement or hold a transaction (any state but idle, NULL included)
  started=$(date +%s)
  local q="SELECT count(*) FROM pg_stat_activity WHERE usename = 'erp_db_reader' AND state IS DISTINCT FROM 'idle';"
  while :; do
    active="$(dbr_replica_psql "$replica" "$q" 2>/dev/null || echo "?")"
    [ "$active" = "0" ] && return 0
    waited=$(( $(date +%s) - started ))
    if [ "$waited" -ge 60 ] && [ "$terminated" -eq 0 ]; then
      err "db-reader barrier: reader sessions still busy after 60 s ($active) — terminating them"
      dbr_replica_psql "$replica" "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'erp_db_reader' AND state IS DISTINCT FROM 'idle';" >/dev/null \
        || { err "db-reader barrier: cannot terminate the reader sessions — stopped, the connector stays paused"; return 1; }
      terminated=1
      terminated_at=$(date +%s)
      sleep 1
      continue
    fi
    # after the termination: 15 s for the sessions to go, counted from the termination itself
    if [ "$terminated" -eq 1 ] && [ $(( $(date +%s) - terminated_at )) -ge 15 ]; then
      err "db-reader barrier: reader sessions still busy ($active) — stopped, the connector stays paused"
      return 1
    fi
    sleep 1
  done
}

# Under the lock, before any change: a HARD-STOP sentinel another run wrote meanwhile stops this one too. A failed read
# stops it as well (never "no sentinel" on error).
dbr_hard_stop_check() {
  local exists found
  exists="$(dbr_q "SELECT to_regclass('public.schema_migrations') IS NOT NULL;")" \
    || die "db-reader barrier: cannot read the migration ledger"
  [ "$exists" = "t" ] || return 0
  found="$(dbr_q "SELECT count(*) FROM schema_migrations WHERE filename LIKE '${HARD_STOP_PREFIX:?}%';")" \
    || die "db-reader barrier: cannot read the migration ledger"
  [ "$found" = "0" ] || hard_stop_gate
  [ "$found" = "0" ] || die "HARD-STOP sentinel present — stopped"
}

db_reader_barrier_begin() {
  local plan_fp now_fp
  plan_fp="$(dbr_plan_fp)"
  dbr_take_lock
  now_fp="$(dbr_ledger_fp)" || die "db-reader barrier: cannot read the migration ledger"
  [ "$now_fp" = "$plan_fp" ] \
    || die "the migration ledger is not the one this plan was made from (another run applied migrations, or the ledger read failed) — rerun to plan again"
  dbr_hard_stop_check
  dbr_schema_exists || return 0
  dbr_pause_and_drain || die "db-reader barrier: stopped before any migration"
}

# After each applied file inside a barrier: once the schema exists, the connector must be paused by this run.
dbr_after_apply() {
  [ "$DBR_LOCKED" = "1" ] || return 0
  local exists ours
  # never touch the pause without the lock (another run may own the barrier now)
  dbr_assert_lock || return 1
  # two queries: a reference to a missing table fails at parse time even inside a CASE branch
  exists="$(dbr_q "SELECT to_regclass('db_reader.state') IS NOT NULL;")" \
    || { err "db-reader barrier: cannot query the primary"; return 1; }
  [ "$exists" = "t" ] || return 0
  ours="$(dbr_q "SELECT (migration_paused AND migration_owner = '$DBR_RUN_ID')::text FROM db_reader.state WHERE singleton;")" \
    || { err "db-reader barrier: cannot read db_reader.state"; return 1; }
  [ "$ours" = "true" ] && return 0
  err "db-reader barrier: the connector schema appeared in this run — pausing it before the next migration"
  dbr_pause_and_drain
}

db_reader_barrier_end() {
  local cleared
  [ "$DBR_LOCKED" = "1" ] || dbr_take_lock
  dbr_assert_lock || die "db-reader barrier: the connector stays paused"
  if dbr_schema_exists; then
    dbr_q "SELECT db_reader.refresh_grants();" >/dev/null \
      || die "db-reader barrier: refresh_grants() failed — the connector stays paused"
    cleared="$(dbr_q "UPDATE db_reader.state SET migration_paused = false, migration_owner = NULL
                          WHERE singleton AND (migration_owner = '$DBR_RUN_ID' OR (migration_owner IS NULL AND NOT migration_paused))
                          RETURNING 1;")" || die "db-reader barrier: could not clear the migration pause"
    [ "$cleared" = "1" ] \
      || die "db-reader barrier: the migration pause belongs to another run — left as is"
    err "db-reader barrier: grants refreshed, migration pause cleared"
  fi
  dbr_release_lock
}

# Nothing to apply: under the lock, refresh the grants anyway (a restored dump may lack them, the roles may have come
# after 303) and take over and clear a pause a crashed run left.
db_reader_barrier_reconcile() {
  local paused
  dbr_schema_exists || return 0
  dbr_take_lock
  dbr_hard_stop_check
  paused="$(dbr_q "SELECT migration_paused FROM db_reader.state WHERE singleton;")" \
    || die "db-reader barrier: cannot read db_reader.state"
  if [ "$paused" = "t" ]; then
    err "db-reader barrier: a previous run left the connector paused — taking it over"
    dbr_q "UPDATE db_reader.state SET migration_owner = '$DBR_RUN_ID' WHERE singleton;" >/dev/null \
      || die "db-reader barrier: could not take the pause over"
  fi
  db_reader_barrier_end
}
