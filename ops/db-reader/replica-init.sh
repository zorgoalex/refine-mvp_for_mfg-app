#!/usr/bin/env bash
# Creates (or re-seeds) the read-only replica `postgres-reader` of the DB reader connector.
#
#   PROJECT_DIR=/path/to/project ops/db-reader/replica-init.sh [--reseed]
#
# Order: preflight (WAL settings, free disk) → slot erp_reader_slot + max_slot_wal_keep_size on the primary →
# config of the replica (capacities not lower than the primary's — a hot standby with lower values pauses recovery)
# → pg_basebackup into data/postgres/reader → start the container with the overlay
# ops/templates/docker-compose.db-reader.yml (its own compose project) → wait until it is a replica that replays.
# --reseed: an existing data/postgres/reader is moved aside (data/postgres/reader.old-<time>), never deleted.
# Run ops/db-reader/bootstrap-roles.sh first (roles, LOGIN, pg_hba).
set -Eeuo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"
REPO_DIR="$(cd "$DB_READER_LIB_DIR/../.." && pwd)"
OVERLAY="$REPO_DIR/ops/templates/docker-compose.db-reader.yml"

RESEED=0
SHARED_WAL_LIMIT=0
# pg_basebackup reads the whole cluster: without a limit its disk I/O alone stalls a shared host (a heavy guard aborts
# it on persistent D-state). pg_basebackup --max-rate accepts 32k..1024M; a unit is required here (a bare number would
# mean kB/s). Checked before anything is touched.
BASEBACKUP_MAX_RATE="${DB_READER_BASEBACKUP_MAX_RATE:-24M}"
rate_ok=0
if [[ "$BASEBACKUP_MAX_RATE" =~ ^([1-9][0-9]{0,6})([kM])$ ]]; then
  rate_kb="${BASH_REMATCH[1]}"; [[ "${BASH_REMATCH[2]}" == "M" ]] && rate_kb=$(( rate_kb * 1024 ))
  (( rate_kb >= 32 && rate_kb <= 1048576 )) && rate_ok=1
fi
(( rate_ok == 1 )) || { printf '[db-reader] DB_READER_BASEBACKUP_MAX_RATE: 32k..1024M with a unit, like 24M or 4000k\n' >&2; exit 1; }
# the copy is stopped when free disk falls below this reserve (streamed WAL is not rate-limited and lands on the same disk)
BASEBACKUP_MIN_FREE_GB="${DB_READER_WATCHDOG_MIN_FREE_GB:-8}"
[[ "$BASEBACKUP_MIN_FREE_GB" =~ ^(0|[1-9][0-9]{0,6})$ ]] || { printf '[db-reader] DB_READER_WATCHDOG_MIN_FREE_GB: a whole number\n' >&2; exit 1; }
# a named container: a failed or aborted run stops it (an aborted docker client leaves a --rm container running)
BASEBACKUP_CONTAINER="db-reader-basebackup-$$"
for arg in "$@"; do
  case "$arg" in
    --reseed) RESEED=1 ;;
    --shared-wal-limit) SHARED_WAL_LIMIT=1 ;;  # only after the user decided: other slots share the global limit
    *) fail "unknown argument: $arg" ;;
  esac
done

db_reader_init
# a replica container named explicitly (environment or .env — lib.sh records it before discovery) is kept under the lock
READER_CONTAINER_GIVEN="${READER_CONTAINER_EXPLICIT:-}"
require_secret DB_READER_REPLICATION_PASSWORD
[[ -f "$OVERLAY" ]] || fail "overlay not found: $OVERLAY"

show() { printf 'SHOW %s;\n' "$1" | primary_psql; }

log "preflight"
wal_level="$(show wal_level)"
[[ "$wal_level" == "replica" || "$wal_level" == "logical" ]] \
  || fail "wal_level on the primary is '$wal_level' — needs 'replica' (a primary restart is required to change it)"
senders="$(show max_wal_senders)"
(( senders >= 2 )) || fail "max_wal_senders on the primary is $senders — needs at least 2"
db_bytes="$(printf "SELECT sum(pg_database_size(datname))::bigint FROM pg_database WHERE datallowconn;\n" | primary_psql)"
# the filesystem the copy is written to (data/postgres holds the replica)
DISK_PATH="$PROJECT_DIR/data/postgres"; [[ -d "$DISK_PATH" ]] || DISK_PATH="$PROJECT_DIR/data"
# free KiB of the replica's filesystem; an unreadable or malformed answer is an error (fail closed)
free_kib_now() {
  local v
  # bounded: a stalled filesystem must not hold the script (and a signal to it) indefinitely
  v="$(timeout -k 2 10 df -Pk "$DISK_PATH" | awk 'NR == 2 { print $4 }')"
  [[ "$v" =~ ^-?[0-9]+$ ]] || fail "cannot read free space of $DISK_PATH"
  printf '%s\n' "$v"
}
# the replica copies the whole cluster; plus retained WAL (2 GB) and the configured reserve the watchdog keeps
need_kb=$(( BASEBACKUP_MIN_FREE_GB * 1024 * 1024 + db_bytes / 1024 + 2 * 1024 * 1024 ))
check_capacity() {
  local free_kb
  free_kb="$(free_kib_now)" || exit 1
  (( free_kb >= need_kb )) || fail "free disk $((free_kb / 1024)) MB is below the reserve ${BASEBACKUP_MIN_FREE_GB} GB + database size + 2 GB of WAL ($((need_kb / 1024)) MB)"
  log "free disk $((free_kb / 1024 / 1024)) GB, cluster $((db_bytes / 1024 / 1024)) MB"
}
check_capacity
# The disk watchdog (watchdog.sh) may hold a recorded trip whose slot drop is not settled yet: it is reconciled against
# the ORIGINAL slot before this run touches it, and the watchdog lock is held for the whole run (no trip while the
# slot is replaced).
WD_STATE="$PROJECT_DIR/logs/db-reader-watchdog"
mkdir -p "$WD_STATE"
exec 7>"$WD_STATE/lock"
flock -w 120 7 || fail "the disk watchdog holds its lock for more than 120 s — retry later"
# again under the lock: another reseed may have used the space, or started a replica, while this run waited
db_bytes="$(printf "SELECT sum(pg_database_size(datname))::bigint FROM pg_database WHERE datallowconn;\n" | primary_psql)"
need_kb=$(( BASEBACKUP_MIN_FREE_GB * 1024 * 1024 + db_bytes / 1024 + 2 * 1024 * 1024 ))
check_capacity
if [[ -n "$READER_CONTAINER_GIVEN" ]]; then
  # an explicit name must still exist: otherwise nothing is moved
  docker inspect --type container -f '{{.Name}}' "$READER_CONTAINER_GIVEN" >/dev/null 2>&1 \
    || fail "READER_CONTAINER=$READER_CONTAINER_GIVEN is not a container — nothing changed"
  READER_CONTAINER="$READER_CONTAINER_GIVEN"
else
  READER_CONTAINER="$(docker ps -a --filter label=com.docker.compose.service=postgres-reader \
    --filter "label=com.docker.compose.project.working_dir=$PROJECT_DIR" --format '{{.Names}}' | awk 'NR == 1')"
fi
DB_READER_WATCHDOG_DRY_RUN=0 DB_READER_WATCHDOG_LOCK_HELD=1 DB_READER_WATCHDOG_RECONCILE_ONLY=1 PROJECT_DIR="$PROJECT_DIR" "$DB_READER_LIB_DIR/watchdog.sh" \
  || log "WARNING: the watchdog reconciliation reported outstanding steps (see above)"
if compgen -G "$WD_STATE/trip.*.sql" >/dev/null; then
  fail "the disk watchdog has a trip that is not settled ($WD_STATE/trip.*.sql): the primary does not answer the check — retry once it does"
fi

# a slot with our name must be ours: physical, and replaced only on an explicit --reseed
own_slot="$(printf "SELECT coalesce(string_agg(slot_type, ','), '') FROM pg_replication_slots WHERE slot_name = '%s';\n" "$DB_READER_SLOT" | primary_psql)"
case "$own_slot" in
  '') ;;
  physical) [[ "$RESEED" == "1" ]] || fail "slot $DB_READER_SLOT already exists on the primary — use --reseed to replace it" ;;
  *) fail "slot $DB_READER_SLOT exists but is '$own_slot', not a physical slot of the connector — nothing changed; resolve by hand" ;;
esac
others="$(printf "SELECT coalesce(string_agg(slot_name, ', '), '') FROM pg_replication_slots WHERE slot_name <> '%s';\n" "$DB_READER_SLOT" | primary_psql)"
if [[ -n "$others" && "$SHARED_WAL_LIMIT" != "1" ]]; then
  fail "other replication slots exist on the primary ($others): max_slot_wal_keep_size is global and could invalidate them — decide with the owner, then rerun with --shared-wal-limit"
fi
PRIMARY_IMAGE="$(docker inspect "$PRIMARY_CONTAINER" --format '{{.Config.Image}}')"
[[ -n "$PRIMARY_IMAGE" ]] || fail "cannot read the image of $PRIMARY_CONTAINER"
# the network and its subnets are checked before anything is stopped or changed (§17.12)
NETWORK="$(back_network)"
[[ -n "$NETWORK" ]] || fail "cannot find the back network of $PRIMARY_CONTAINER"
SUBNET_LIST="$(back_subnets)" || fail "cannot read the subnets of the back network"
[[ -n "$SUBNET_LIST" ]] || fail "the back network has no subnet"

DATA_PARENT="$PROJECT_DIR/data/postgres"
DATA_DIR="$DATA_PARENT/reader"
if [[ -n "${READER_CONTAINER:-}" ]]; then
  [[ "$RESEED" == "1" ]] || fail "the replica container $READER_CONTAINER exists — use --reseed to rebuild it"
  log "stopping the old replica container (it is started again on the new data below)"
  docker stop "$READER_CONTAINER" >/dev/null
  # the walsender of the stopped replica goes away asynchronously: the slot must be inactive before it is touched
  for _ in $(seq 1 30); do
    active="$(printf "SELECT count(*) FROM pg_replication_slots WHERE slot_name = '%s' AND active;\n" "$DB_READER_SLOT" | primary_psql)"
    [[ "$active" == "0" ]] && break
    sleep 1
  done
  [[ "$active" == "0" ]] || fail "slot $DB_READER_SLOT is still active 30 s after the replica stopped — nothing changed on the primary"
fi
# the data directory belongs to the postgres user of the image (uid 70): look into it through the image
data_entries="$(docker run --rm -v "$DATA_PARENT:/d" "$PRIMARY_IMAGE" sh -c 'ls -A /d/reader 2>/dev/null | head -n1')"
if [[ -n "$data_entries" ]]; then
  [[ "$RESEED" == "1" ]] || fail "$DATA_DIR is not empty — use --reseed (it is moved aside, not deleted)"
  aside="$DATA_PARENT/reader.old-$(date -u +%Y%m%dT%H%M%SZ)"
  log "moving the old replica data to $aside"
  docker run --rm -v "$DATA_PARENT:/d" "$PRIMARY_IMAGE" mv /d/reader "/d/$(basename "$aside")"
fi

CONF_DIR="$PROJECT_DIR/config/postgres/reader"
mkdir -p "$CONF_DIR"
if [[ ! -f "$CONF_DIR/primary-settings.before" ]]; then
  printf 'max_slot_wal_keep_size=%s\n' "$(show max_slot_wal_keep_size)" > "$CONF_DIR/primary-settings.before"
  log "previous primary settings saved to $CONF_DIR/primary-settings.before"
fi
# what this very run must restore on failure (primary-settings.before is the value before the connector, kept for a
# full removal; it may be older than an operator's later change)
RUN_PREV_WAL_KEEP="$(show max_slot_wal_keep_size)"
SLOT_CREATED=0
BASEBACKUP_STARTED=0
basebackup_pid=""
# SQL on the primary during the rollback: bounded on both sides (the watchdog lock is held meanwhile)
rollback_psql() {
  timeout -k 2 10 docker exec -i -e PGOPTIONS='-c lock_timeout=5s -c statement_timeout=8s' "$PRIMARY_CONTAINER" \
    psql -X -v ON_ERROR_STOP=1 -q -At -U "$PG_USER" -d "$PG_DB"
}
cleanup_on_failure() {
  local rc=$?
  (( rc == 0 )) && return
  # the rollback runs to its end: errors do not stop it, and later signals are ignored by it and its commands
  # (bounded commands use timeout -k: a KILL still ends them)
  set +e
  trap '' INT TERM
  log "failed (exit $rc): undoing what this run created on the primary"
  # The base backup first: while it streams, the slot is active and cannot be dropped. The stop is attempted whenever
  # the copy was started — also before docker registered the container (the client is ended too, so it cannot start
  # one later) — and its absence is confirmed afterwards.
  if (( BASEBACKUP_STARTED == 1 )); then
    log "stopping the base backup container $BASEBACKUP_CONTAINER"
    local i still="?"
    for i in 1 2 3; do
      timeout -k 2 8 docker stop -t 3 "$BASEBACKUP_CONTAINER" >/dev/null 2>&1
      # a container that was only created (never started) is not ended by stop: removed (it is this run's copy)
      [[ -n "$(timeout -k 2 5 docker ps -a -q --filter "name=^${BASEBACKUP_CONTAINER}\$" --filter status=created 2>/dev/null)" ]] \
        && timeout -k 2 5 docker rm "$BASEBACKUP_CONTAINER" >/dev/null 2>&1
      if [[ -n "$basebackup_pid" ]] && kill -0 "$basebackup_pid" 2>/dev/null; then
        # the client may still be attached (or still creating the container): end it, bounded
        kill -TERM "$basebackup_pid" 2>/dev/null; sleep 1
        kill -0 "$basebackup_pid" 2>/dev/null && kill -KILL "$basebackup_pid" 2>/dev/null
        wait "$basebackup_pid" 2>/dev/null
      fi
      still="$(timeout -k 2 5 docker ps -a -q --filter "name=^${BASEBACKUP_CONTAINER}\$" --filter status=created --filter status=running --filter status=restarting)" || still="?"
      [[ -z "$still" ]] && break
      sleep 1
    done
    [[ -z "$still" ]] \
      || log "WARNING: $BASEBACKUP_CONTAINER not confirmed stopped — stop it by hand (docker stop $BASEBACKUP_CONTAINER)"
  fi
  if (( SLOT_CREATED == 1 )); then
    # the walsender of the stopped copy releases the slot asynchronously: up to 30 s for it to become inactive
    # (an interrupted rollback leaves an inactive slot: the disk watchdog drops it after its grace period)
    local deadline now left_active="?" tries=0
    deadline=$(( $(date +%s 2>/dev/null || echo 0) + 30 ))
    while (( tries < 30 )); do
      tries=$(( tries + 1 ))
      left_active="$(printf "SELECT count(*) FROM pg_replication_slots WHERE slot_name = '%s' AND active;\n" "$DB_READER_SLOT" \
        | rollback_psql 2>/dev/null)" || left_active="?"
      [[ "$left_active" == "0" ]] && break
      now="$(date +%s)"; [[ "$now" =~ ^[0-9]+$ ]] && (( now >= deadline )) && break
      sleep 1
    done
    printf "SELECT pg_drop_replication_slot('%s') FROM pg_replication_slots WHERE slot_name = '%s' AND slot_type = 'physical' AND NOT active;\n" \
      "$DB_READER_SLOT" "$DB_READER_SLOT" | rollback_psql >/dev/null 2>&1
  fi
  # the global WAL limit goes back only once no slot of ours is left: a kept inactive slot under an unlimited
  # max_slot_wal_keep_size would retain WAL without bound
  left="$(printf "SELECT count(*) FROM pg_replication_slots WHERE slot_name = '%s';\n" "$DB_READER_SLOT" | rollback_psql 2>/dev/null)" || left="?"
  if [[ "$left" == "0" ]]; then
    printf "ALTER SYSTEM SET max_slot_wal_keep_size = '%s';\nSELECT pg_reload_conf();\n" "$RUN_PREV_WAL_KEEP" | rollback_psql >/dev/null 2>&1
    sleep 1
    now_keep="$(printf 'SHOW max_slot_wal_keep_size;\n' | rollback_psql 2>/dev/null)" || now_keep="?"
    [[ "$now_keep" == "$RUN_PREV_WAL_KEEP" ]] \
      || log "WARNING: max_slot_wal_keep_size is '$now_keep', expected '$RUN_PREV_WAL_KEEP' after the rollback — check by hand"
  else
    log "slot $DB_READER_SLOT is still on the primary (count: $left) — max_slot_wal_keep_size stays 2GB; drop the slot by hand or rerun --reseed"
  fi
}
trap cleanup_on_failure EXIT
# a signal (a guard, Ctrl-C) ends the script through the EXIT trap above
trap 'exit 130' INT
trap 'exit 143' TERM
# hold a signal across a step that must not be split (it is acted on right after)
PENDING_SIGNAL=""
defer_signals() { PENDING_SIGNAL=""; trap 'PENDING_SIGNAL=130' INT; trap 'PENDING_SIGNAL=143' TERM; }
release_signals() {
  trap 'exit 130' INT; trap 'exit 143' TERM
  [[ -z "$PENDING_SIGNAL" ]] || exit "$PENDING_SIGNAL"
}
log "primary: slot $DB_READER_SLOT (re)created by this run, max_slot_wal_keep_size = 2GB"
primary_psql <<SQL >/dev/null
ALTER SYSTEM SET max_slot_wal_keep_size = '2GB';
SELECT pg_reload_conf();
SQL
# the old slot goes only when --reseed asked to replace the physical slot seen above (a slot that appeared since is
# not touched: the create below then fails safely)
if [[ "$RESEED" == "1" && "$own_slot" == "physical" ]]; then
  primary_psql >/dev/null <<SQL
SELECT pg_drop_replication_slot('$DB_READER_SLOT')
  FROM pg_replication_slots WHERE slot_name = '$DB_READER_SLOT' AND slot_type = 'physical' AND NOT active;
SQL
fi
# The create and its ownership record are one step for signals: a signal arriving meanwhile is held and acted on right
# after. Ownership only once this run's create succeeded (a failed create — the name taken by someone else — is not
# ours to drop).
pre_count="$(printf "SELECT count(*) FROM pg_replication_slots WHERE slot_name = '%s';\n" "$DB_READER_SLOT" | primary_psql)"
[[ "$pre_count" == "0" ]] || fail "slot $DB_READER_SLOT could not be replaced (still present) — nothing created"
defer_signals
# the create itself ignores signals (a signal to the whole process group would otherwise kill it mid-way and leave
# its outcome unknown); bounded: timeout ends it with KILL
if ( trap '' INT TERM
     printf "SELECT pg_create_physical_replication_slot('%s', true);\n" "$DB_READER_SLOT" \
       | timeout -k 2 30 docker exec -i -e PGOPTIONS='-c lock_timeout=10s -c statement_timeout=20s' "$PRIMARY_CONTAINER" \
           psql -X -v ON_ERROR_STOP=1 -q -At -U "$PG_USER" -d "$PG_DB" >/dev/null ); then
  SLOT_CREATED=1
fi
release_signals
(( SLOT_CREATED == 1 )) || fail "slot $DB_READER_SLOT was not created"
effective="$(printf 'SHOW max_slot_wal_keep_size;\n' | primary_psql)"
[[ "$effective" == "2GB" ]] || fail "max_slot_wal_keep_size is '$effective' after reload, expected 2GB"

log "replica config: $CONF_DIR"
{
  printf '# Generated by ops/db-reader/replica-init.sh — the read-only replica of the DB reader connector.\n'
  printf "listen_addresses = '*'\nport = 5432\nhba_file = '/etc/postgresql_reader/reader_hba.conf'\n"
  printf 'hot_standby = on\nhot_standby_feedback = off\n'
  printf 'max_standby_streaming_delay = 30s\nmax_standby_archive_delay = 30s\n'
  for name in max_connections max_worker_processes max_wal_senders max_prepared_transactions max_locks_per_transaction; do
    printf '%s = %s\n' "$name" "$(show "$name")"
  done
  printf 'shared_buffers = 128MB\nwork_mem = 8MB\nhash_mem_multiplier = 1.0\nmaintenance_work_mem = 64MB\n'
  printf 'max_parallel_workers_per_gather = 0\nmax_parallel_workers = 0\ntemp_file_limit = 512MB\n'
  printf 'max_wal_size = 512MB\n'
  printf "timezone = 'Asia/Almaty'\nlog_timezone = 'Asia/Almaty'\n"
  printf "log_min_duration_statement = -1\nlog_statement = 'none'\nlog_min_error_statement = 'panic'\n"
} > "$CONF_DIR/reader.conf"
{
  printf '# Generated by ops/db-reader/replica-init.sh: only the connector role, only the ERP database, only from the docker network.\n'
  printf 'local   all             all                                     trust\n'
  while IFS= read -r subnet; do
    # only the ERP database: a role pointed at another database of the cluster is refused
    printf 'host    %-15s %s           %-22s scram-sha-256\n' "$PG_DB" "$DB_READER_ROLE" "$subnet"
  done <<< "$SUBNET_LIST"
  printf 'host    all             all             all                    reject\n'
  printf 'host    replication     all             all                    reject\n'
} > "$CONF_DIR/reader_hba.conf"
chmod 644 "$CONF_DIR/reader.conf" "$CONF_DIR/reader_hba.conf"


log "base backup into $DATA_DIR (network $NETWORK, at most $BASEBACKUP_MAX_RATE/s)"
docker run --rm -v "$DATA_PARENT:/d" "$PRIMARY_IMAGE" sh -c 'mkdir -p /d/reader && chown 70:70 /d/reader && chmod 700 /d/reader'
# --env NAME without a value: docker takes it from this environment — the password never appears in argv
# In the background + wait: a signal to this script alone interrupts the wait at once (a foreground command would defer
# the trap until the whole copy ends). Free disk is watched meanwhile.
# the start and the PID record are one step for signals: the rollback always knows the client it must end
defer_signals
BASEBACKUP_STARTED=1
PGPASSWORD="$DB_READER_REPLICATION_PASSWORD" docker run --rm --init --name "$BASEBACKUP_CONTAINER" --user 70:70 --network "$NETWORK" \
  --env PGPASSWORD -v "$DATA_DIR:/var/lib/postgresql/data" "$PRIMARY_IMAGE" \
  pg_basebackup -h postgresdb -U "$DB_READER_REPLICATOR" -D /var/lib/postgresql/data \
    -X stream -S "$DB_READER_SLOT" -R --no-password --max-rate="$BASEBACKUP_MAX_RATE" &
basebackup_pid=$!
release_signals
disk_reserve_check() {
  local free_now_kb
  free_now_kb="$(free_kib_now)" || exit 1
  (( free_now_kb >= BASEBACKUP_MIN_FREE_GB * 1024 * 1024 )) \
    || fail "free disk fell below ${BASEBACKUP_MIN_FREE_GB} GB during the base backup — stopped"
}
while kill -0 "$basebackup_pid" 2>/dev/null; do
  disk_reserve_check
  sleep 5 & wait $! || true
done
wait "$basebackup_pid" || fail "pg_basebackup failed"
# the last interval too: the replica does not start on a disk already below the reserve
disk_reserve_check
BASEBACKUP_STARTED=0

# postgresql.auto.conf of the primary came along and would override reader.conf (memory, parallel, logging):
# keep only what pg_basebackup -R wrote for the standby
docker run --rm --user 70:70 -v "$DATA_DIR:/d" "$PRIMARY_IMAGE" sh -c \
  'grep -E "^(primary_conninfo|primary_slot_name)[[:space:]]*=" /d/postgresql.auto.conf > /d/postgresql.auto.conf.new \
   && mv /d/postgresql.auto.conf.new /d/postgresql.auto.conf && chmod 600 /d/postgresql.auto.conf'

PROJECT_NAME="$(docker inspect "$PRIMARY_CONTAINER" --format '{{index .Config.Labels "com.docker.compose.project"}}')"
# a separate compose project with the stack network attached as external (see the template): the main stack is
# never touched by this command
compose_args=(-p "${PROJECT_NAME}-db-reader" --project-directory "$PROJECT_DIR" -f "$OVERLAY")
export DB_READER_STACK_NETWORK="$NETWORK"
export DB_READER_IMAGE="$PRIMARY_IMAGE"
log "starting postgres-reader"
docker compose "${compose_args[@]}" up -d --no-deps postgres-reader

READER_CONTAINER="$(docker ps --filter label=com.docker.compose.service=postgres-reader \
  --filter "label=com.docker.compose.project.working_dir=$PROJECT_DIR" --format '{{.Names}}' | awk 'NR == 1')"
for _ in $(seq 1 60); do
  state="$(printf 'SELECT pg_is_in_recovery();\n' | reader_psql 2>/dev/null || true)"
  [[ "$state" == "t" ]] && break
  sleep 2
done
[[ "${state:-}" == "t" ]] || fail "the replica did not come up as a standby — see docker logs $READER_CONTAINER"
# a standby in recovery is not enough: the slot must be active, the sender streaming, and the replica must reach a
# primary LSN taken now — otherwise the gateway would serve stale data
target_lsn="$(printf 'SELECT pg_current_wal_lsn();\n' | primary_psql)"
caught_up=0
for _ in $(seq 1 60); do
  slot_active="$(printf "SELECT coalesce((SELECT active FROM pg_replication_slots WHERE slot_name = '%s'), false);\n" "$DB_READER_SLOT" | primary_psql)"
  streaming="$(printf "SELECT count(*) FROM pg_stat_replication r JOIN pg_replication_slots s ON s.active_pid = r.pid WHERE s.slot_name = '%s' AND r.state = 'streaming';\n" "$DB_READER_SLOT" | primary_psql)"
  replayed="$(printf "SELECT pg_last_wal_replay_lsn() >= '%s'::pg_lsn;\n" "$target_lsn" | reader_psql 2>/dev/null || echo f)"
  if [[ "$slot_active" == "t" && "$streaming" == "1" && "$replayed" == "t" ]]; then caught_up=1; break; fi
  sleep 2
done
(( caught_up == 1 )) || fail "the replica is not streaming through $DB_READER_SLOT or did not reach LSN $target_lsn in 120 s (slot active=$slot_active, streaming=$streaming, replayed=$replayed)"
for check in "shared_buffers=128MB" "work_mem=8MB" "max_parallel_workers_per_gather=0" "temp_file_limit=512MB" "hot_standby_feedback=off"; do
  name="${check%%=*}"; want="${check#*=}"
  got="$(printf 'SHOW %s;\n' "$name" | reader_psql)"
  [[ "$got" == "$want" ]] || fail "replica setting $name is '$got', expected '$want' (postgresql.auto.conf overrides?)"
done
log "replica is up: streaming through $DB_READER_SLOT, caught up with LSN $target_lsn"
trap - EXIT
