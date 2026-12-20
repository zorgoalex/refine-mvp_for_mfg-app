#!/usr/bin/env bash
# Disk watchdog of the DB reader replica (plan §14.4). Run from the host cron every minute (ops/README.md):
#
#   * * * * * PROJECT_DIR=/path/to/project /path/to/repo/ops/db-reader/watchdog.sh >> /path/to/project/logs/db-reader-watchdog.log 2>&1
#
# It trips when ANY of these holds (only while the physical slot erp_reader_slot exists):
#   1. free space on the data disk (data/postgres) < DB_READER_WATCHDOG_MIN_FREE_GB (default 8; compared in KiB);
#   2. WAL retained by the slot > DB_READER_WATCHDOG_MAX_RETAINED_MB (default 1536; compared in bytes), or the slot is
#      'lost' / 'unreserved' (a lost slot has no restart_lsn: retained WAL unknown);
#   3. the replica streams (slot active on the primary, replica in recovery) but received − replayed WAL >
#      DB_READER_WATCHDOG_MAX_LAG_MB (default 512; in bytes), observed without a gap for longer than
#      DB_READER_WATCHDOG_GRACE_MIN minutes (default 10);
#   4. the replica does not stream — slot inactive, replica not answering / not in recovery / receiving nothing — for
#      longer than the same grace period, observed without a gap.
# A timer survives only consecutive observations (≤ 3 min apart): a failed probe or missed cron runs restart it.
# Trip: pause the connector — only if it is not paused already (an existing pause and its reason — a privilege leak,
# a restore — are kept); an unconfirmed pause stays pending and is retried every run; stop the replica and CONFIRM it
# stopped (or is absent); wait until the slot is inactive; record the trip as pending (own audit_id) BEFORE the drop;
# drop the slot (physical only). A pending trip becomes an audit row only once the slot is confirmed gone — now or
# in a later run (a lost answer of the drop, a killed run). Audit rows: idempotent insert, one pending file each.
# Recovery is manual: ops/db-reader/replica-init.sh --reseed, then lift the pause (ops/README.md).
#
# Exit 0 only when nothing is outstanding; 1 when anything (pause, audit, drop) is not confirmed — the next run
# retries what is pending. No ERP backend dependency: docker + psql in the containers only. One run at a time
# (flock, taken first). Every docker and psql call is bounded in time on both sides (timeout on the host,
# lock/statement timeouts in the server). Never deletes files. DB_READER_WATCHDOG_DRY_RUN=1: decide and report only,
# with its own state directory (live state untouched).
set -uo pipefail
umask 077

LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "${PROJECT_DIR:-$(pwd)}" && pwd)" || { echo "watchdog: bad PROJECT_DIR" >&2; exit 1; }
DRY_RUN="${DB_READER_WATCHDOG_DRY_RUN:-0}"
STATE_DIR="$PROJECT_DIR/logs/db-reader-watchdog"
[[ "$DRY_RUN" == "1" ]] && STATE_DIR="$STATE_DIR/dry-run"
mkdir -p "$STATE_DIR" || { echo "watchdog: cannot create $STATE_DIR" >&2; exit 1; }

ts() { date -u +%FT%TZ; }
say() { printf '%s %s\n' "$(ts)" "$*"; }

# the lock first: a stalled docker daemon cannot pile up cron runs. replica-init.sh holds the same lock for a whole
# reseed and runs the reconciliation itself (DB_READER_WATCHDOG_LOCK_HELD=1, DB_READER_WATCHDOG_RECONCILE_ONLY=1):
# a recorded trip is settled against the ORIGINAL slot, never against one a reseed has just created.
RECONCILE_ONLY="${DB_READER_WATCHDOG_RECONCILE_ONLY:-0}"
if [[ "${DB_READER_WATCHDOG_LOCK_HELD:-0}" != "1" ]]; then
  exec 9>"$STATE_DIR/lock" || { say "ERROR: cannot open the lock $STATE_DIR/lock — disk protection NOT running"; exit 1; }
  flock -n 9; lock_rc=$?
  if [[ "$lock_rc" == 1 ]]; then say "another watchdog run is in progress — skipped"; exit 0; fi
  [[ "$lock_rc" == 0 ]] || { say "ERROR: flock failed ($lock_rc) — disk protection NOT running"; exit 1; }
fi

MIN_FREE_GB="${DB_READER_WATCHDOG_MIN_FREE_GB:-8}"
MAX_RETAINED_MB="${DB_READER_WATCHDOG_MAX_RETAINED_MB:-1536}"
MAX_LAG_MB="${DB_READER_WATCHDOG_MAX_LAG_MB:-512}"
GRACE_MIN="${DB_READER_WATCHDOG_GRACE_MIN:-10}"
for v in MIN_FREE_GB MAX_RETAINED_MB MAX_LAG_MB GRACE_MIN; do
  [[ "${!v}" =~ ^(0|[1-9][0-9]{0,6})$ ]] || { say "ERROR: $v must be a whole number without leading zeros"; exit 1; }
done
MIB=1048576

source "$LIB_DIR/lib.sh"
D() { timeout 30 docker "$@"; }
# db_reader_init looks the containers up with docker; bounded here like every other docker call
docker() { command timeout 30 docker "$@"; }
db_reader_init
unset -f docker

# psql on the primary / replica: host timeout + server-side lock/statement limits (no orphaned server sessions)
PG_LIMITS='-c lock_timeout=10s -c statement_timeout=15s'
p_sql() { timeout 20 docker exec -i -e PGOPTIONS="$PG_LIMITS" "$PRIMARY_CONTAINER" psql -X -v ON_ERROR_STOP=1 -q -At -U "$PG_USER" -d "$PG_DB"; }
r_sql() { timeout 20 docker exec -i -e PGOPTIONS="$PG_LIMITS" "$READER_CONTAINER" psql -X -v ON_ERROR_STOP=1 -q -At -U "$PG_USER" -d "$PG_DB"; }

# Timers of the conditions that must last GRACE_MIN minutes: <name>.since (start) and <name>.last (last observation).
# A gap of more than 3 minutes since the last observation restarts the timer.
mark_age_min() {
  local since_f="$STATE_DIR/$1.since" last_f="$STATE_DIR/$1.last" now since last
  now=$(date +%s)
  since=$(cat "$since_f" 2>/dev/null); last=$(cat "$last_f" 2>/dev/null)
  if [[ ! "$since" =~ ^[0-9]+$ || ! "$last" =~ ^[0-9]+$ ]] || (( now - last > 180 )); then
    since=$now; printf '%s\n' "$now" > "$since_f"
  fi
  printf '%s\n' "$now" > "$last_f"
  echo $(( (now - since) / 60 ))
}
mark_clear() {
  local f
  for f in "$STATE_DIR/$1.since" "$STATE_DIR/$1.last"; do
    if [[ -f "$f" ]]; then mv -f "$f" "$f.old"; fi
  done
  :
}

OUTSTANDING=0   # anything pending (pause, audit, trip) → exit 1

# --- pending pause: set the connector pause unless one is in force; confirm by reading it back ---
PAUSE_PENDING="$STATE_DIR/pause.pending"
PAUSE_NOW="?"; PAUSED_BY_US=0
pause_try() {
  local reason="${1//\'/}" set_by_us now
  set_by_us="$(printf "UPDATE db_reader.state SET operator_paused = true, operator_paused_reason = 'watchdog: %s' WHERE singleton AND NOT operator_paused RETURNING 1;\n" "$reason" | p_sql)" || set_by_us="error"
  now="$(printf "SELECT operator_paused::text || '|' || coalesce(operator_paused_reason, '') FROM db_reader.state WHERE singleton;\n" | p_sql)" || now="?"
  PAUSE_NOW="$now"
  PAUSED_BY_US=0
  [[ "$set_by_us" == "1" ]] && PAUSED_BY_US=1
  case "$now" in
    true\|*)
      say "connector paused (${now#true|})$([[ "$PAUSED_BY_US" == 1 ]] && echo ' — by this run')"
      if [[ -f "$PAUSE_PENDING" ]]; then mv -f "$PAUSE_PENDING" "$PAUSE_PENDING.done"; fi
      return 0 ;;
  esac
  printf '%s\n' "$reason" > "$PAUSE_PENDING" || say "ERROR: cannot write $PAUSE_PENDING"
  say "ERROR: the connector pause is not confirmed (answer: $now) — retried next run"
  return 1
}

# --- trips and audit rows, one file per audit_id ---
#   trip.<id>.sql   — the trip is recorded, the drop not confirmed yet (becomes an audit row once the slot is gone)
#   audit.<id>.sql  — the drop is confirmed, the row is not written yet
slot_count() { printf "SELECT count(*) FROM pg_replication_slots WHERE slot_name = '%s';\n" "$DB_READER_SLOT" | p_sql; }
trips_reconcile() {
  local f n
  compgen -G "$STATE_DIR/trip.*.sql" >/dev/null || return 0
  n="$(slot_count)" || { say "ERROR: cannot check the slot for a pending trip"; return 1; }
  for f in "$STATE_DIR"/trip.*.sql; do
    if [[ "$n" == "0" ]]; then
      mv -f "$f" "$STATE_DIR/audit.${f#"$STATE_DIR"/trip.}" && say "pending trip confirmed: the slot is gone"
    else
      # the slot is there: this drop never happened (or a new replica was seeded since) — not a completed trip
      mv -f "$f" "$f.unconfirmed" && say "WARNING: a recorded trip found the slot still present — kept as ${f##*/}.unconfirmed"
    fi
  done
}
audit_flush() {
  local f rc=0
  compgen -G "$STATE_DIR/audit.*.sql" >/dev/null || return 0
  for f in "$STATE_DIR"/audit.*.sql; do
    if p_sql < "$f" >/dev/null; then
      mv -f "$f" "$f.written" || say "WARNING: audit written, ${f##*/} not archived (a retry inserts nothing: same audit_id)"
      say "audit row written (${f##*/})"
    else
      say "ERROR: audit row not written yet — retried next run (${f##*/})"
      rc=1
    fi
  done
  return "$rc"
}

if [[ "$DRY_RUN" != "1" ]]; then
  if [[ -s "$PAUSE_PENDING" ]]; then pause_try "$(head -1 "$PAUSE_PENDING")" || OUTSTANDING=1; fi
  trips_reconcile || OUTSTANDING=1
  audit_flush || OUTSTANDING=1
fi
[[ "$RECONCILE_ONLY" == "1" ]] && exit "$OUTSTANDING"

# ---- the slot (physical only); gone → nothing to protect ----
slot_info="$(printf "SELECT slot_type || '|' || coalesce(wal_status, '') || '|' || active::text || '|' || CASE WHEN restart_lsn IS NULL THEN '' ELSE greatest(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn), 0)::bigint::text END FROM pg_replication_slots WHERE slot_name = '%s';\n" "$DB_READER_SLOT" | p_sql)" \
  || { say "ERROR: the primary does not answer — nothing done"; mark_clear lag; mark_clear down; exit 1; }
if [[ -z "$slot_info" ]]; then
  mark_clear lag; mark_clear down
  exit "$OUTSTANDING"
fi
IFS='|' read -r slot_type wal_status slot_active retained_b <<< "$slot_info"
if [[ "$slot_type" != "physical" ]]; then
  say "ERROR: slot $DB_READER_SLOT is '$slot_type', not the connector's physical slot — not touched"
  exit 1
fi
retained_mb_shown=""
[[ "$retained_b" =~ ^[0-9]+$ ]] && retained_mb_shown=$(( retained_b / MIB ))

reason=""
# 1. free space, in KiB (no rounding)
# (signed: with reserved blocks «avail» can be negative — an over-full disk)
free_kib=$(df -k --output=avail "$PROJECT_DIR/data/postgres" | awk 'NR == 2 { print $1 }')
[[ "$free_kib" =~ ^-?[0-9]+$ ]] || { say "ERROR: cannot read free space — nothing done"; exit 1; }
free_gb_shown=$(( free_kib / MIB ))
if (( free_kib < MIN_FREE_GB * MIB )); then reason="free disk ${free_gb_shown} GB < ${MIN_FREE_GB} GB"; fi
# 2. retained WAL / slot state (bytes)
if [[ -z "$reason" ]]; then
  if [[ "$wal_status" == "lost" || "$wal_status" == "unreserved" ]]; then
    reason="slot wal_status is $wal_status"
  elif [[ "$retained_b" =~ ^[0-9]+$ ]] && (( retained_b > MAX_RETAINED_MB * MIB )); then
    reason="slot retains ${retained_mb_shown} MB > ${MAX_RETAINED_MB} MB"
  fi
fi
# 3./4. the replica streams? (slot active on the primary + replica in recovery and receiving) lag in bytes
if [[ -z "$reason" ]]; then
  lag_b=""
  if [[ "$slot_active" == "true" && -n "${READER_CONTAINER:-}" ]] \
     && [[ "$(D inspect -f '{{.State.Running}}' "$READER_CONTAINER" 2>/dev/null)" == "true" ]]; then
    lag_b="$(printf "SELECT CASE WHEN NOT pg_is_in_recovery() OR pg_last_wal_receive_lsn() IS NULL OR pg_last_wal_replay_lsn() IS NULL THEN '' ELSE greatest(pg_wal_lsn_diff(pg_last_wal_receive_lsn(), pg_last_wal_replay_lsn()), 0)::bigint::text END;\n" | r_sql 2>/dev/null)" || lag_b=""
  fi
  if [[ ! "$lag_b" =~ ^[0-9]+$ ]]; then
    # no measurement: the lag timer cannot continue across it
    mark_clear lag
    age=$(mark_age_min down)
    say "replica does not stream (slot active: $slot_active) for ${age} min (slot retains ${retained_mb_shown:-?} MB)"
    if (( age >= GRACE_MIN )); then reason="replica does not stream for ${age} min"; fi
  else
    mark_clear down
    if (( lag_b > MAX_LAG_MB * MIB )); then
      age=$(mark_age_min lag)
      say "replica replay lag $(( lag_b / MIB )) MB for ${age} min"
      if (( age >= GRACE_MIN )); then reason="replay lag $(( lag_b / MIB )) MB for ${age} min"; fi
    else
      mark_clear lag
    fi
  fi
else
  mark_clear lag; mark_clear down
fi
[[ -z "$reason" ]] && exit "$OUTSTANDING"

# ---- trip ----
if [[ "$DRY_RUN" == "1" ]]; then
  say "DRY RUN: would trip: $reason (nothing changed)"
  exit 0
fi
safe_reason="${reason//\'/}"
say "TRIP: $reason"

# 1. the pause (an unconfirmed pause does not stop the disk protection; it stays pending and the run ends with 1)
pause_try "$safe_reason" || OUTSTANDING=1

# 2. the replica must be confirmed stopped (or absent) before its slot goes
if [[ -n "${READER_CONTAINER:-}" ]]; then
  D stop "$READER_CONTAINER" >/dev/null 2>&1 || say "WARNING: docker stop $READER_CONTAINER returned an error"
  reader_state="$(D inspect -f '{{.State.Running}}' "$READER_CONTAINER" 2>/dev/null)" || reader_state="?"
  if [[ "$reader_state" != "false" ]]; then
    say "ERROR: the replica $READER_CONTAINER is not confirmed stopped (running: $reader_state) — slot NOT dropped"
    exit 1
  fi
else
  # no container known: confirm none of this project exists (an inconclusive docker answer stops the trip)
  listed="$(D ps -a --filter label=com.docker.compose.service=postgres-reader --filter "label=com.docker.compose.project.working_dir=$PROJECT_DIR" --format '{{.Names}}')" \
    || { say "ERROR: cannot list containers — slot NOT dropped"; exit 1; }
  [[ -z "$listed" ]] || { say "ERROR: a replica container appeared ($listed) — slot NOT dropped"; exit 1; }
fi

# 3. the slot inactive within 30 s (overall deadline, each probe bounded by the time left)
deadline=$(( $(date +%s) + 30 ))
active="?"
while (( $(date +%s) < deadline )); do
  left_s=$(( deadline - $(date +%s) )); (( left_s < 1 )) && left_s=1; (( left_s > 20 )) && left_s=20
  active="$(printf "SELECT count(*) FROM pg_replication_slots WHERE slot_name = '%s' AND active;\n" "$DB_READER_SLOT" \
    | timeout "$left_s" docker exec -i -e PGOPTIONS="$PG_LIMITS" "$PRIMARY_CONTAINER" psql -X -v ON_ERROR_STOP=1 -q -At -U "$PG_USER" -d "$PG_DB")" || active="?"
  [[ "$active" == "0" ]] && break
  sleep 1
done
if [[ "$active" != "0" ]]; then
  say "ERROR: slot $DB_READER_SLOT still active (or no answer) 30 s after the replica stopped — NOT dropped"
  exit 1
fi

# 4. the trip is recorded (own audit_id) BEFORE the drop: a lost answer or a killed run is reconciled next run.
# An outstanding trip of an earlier run (its reconciliation failed) is the same trip: its audit_id is reused, so the
# row cannot be written twice.
audit_id=""
for f in "$STATE_DIR"/trip.*.sql; do
  [[ -f "$f" ]] || continue
  f="${f##*/trip.}"; audit_id="${f%.sql}"; break
done
[[ "$audit_id" =~ ^[0-9a-f-]{36}$ ]] || audit_id="$(cat /proc/sys/kernel/random/uuid 2>/dev/null)"
[[ "$audit_id" =~ ^[0-9a-f-]{36}$ ]] || { say "ERROR: cannot make an audit id — slot NOT dropped"; exit 1; }
trip_f="$STATE_DIR/trip.$audit_id.sql"
audit_sql="$(printf "INSERT INTO audit_log (audit_id, event, entity_type, entity_id, username, request_id, source, before_json, after_json)
VALUES ('%s', 'db_reader.watchdog.tripped', 'db_reader_replica', '%s', 'db-reader-watchdog', 'watchdog-%s', 'ops_watchdog',
        jsonb_build_object('slot', '%s', 'retainedMb', %s, 'freeGb', %s, 'walStatus', '%s'),
        jsonb_build_object('slot', NULL, 'replicaStopped', true, 'pauseInForce', '%s', 'pausedByWatchdog', %s, 'reason', '%s'))
ON CONFLICT (audit_id) DO NOTHING;" \
  "$audit_id" "$DB_READER_SLOT" "$(date -u +%Y%m%dT%H%M%SZ)" "$DB_READER_SLOT" "${retained_mb_shown:-NULL}" "$free_gb_shown" "${wal_status//\'/}" \
  "${PAUSE_NOW//\'/}" "$([[ "$PAUSED_BY_US" == 1 ]] && echo true || echo false)" "$safe_reason")"
spooled=1
if [[ ! -f "$trip_f" ]]; then
  # one fixed temporary name: a failed write leaves nothing new behind
  if ! printf '%s\n' "$audit_sql" > "$STATE_DIR/trip.tmp" || ! mv -f "$STATE_DIR/trip.tmp" "$trip_f"; then
    # a full disk is what this watchdog exists for: the slot is dropped all the same, the row goes straight to the DB
    spooled=0
    say "ERROR: cannot record the trip in $STATE_DIR (disk full?) — dropping the slot anyway, the audit row is written directly"
  fi
fi

# 5. drop the inactive physical slot and confirm it is gone
left="$(printf "SELECT pg_drop_replication_slot('%s') FROM pg_replication_slots WHERE slot_name = '%s' AND slot_type = 'physical' AND NOT active;\nSELECT count(*) FROM pg_replication_slots WHERE slot_name = '%s';\n" \
  "$DB_READER_SLOT" "$DB_READER_SLOT" "$DB_READER_SLOT" | p_sql | tail -1)" || left="?"
if [[ "$left" != "0" ]]; then
  say "ERROR: slot $DB_READER_SLOT not confirmed dropped (left: $left) — the next run reconciles the recorded trip"
  exit 1
fi
mark_clear lag; mark_clear down
say "slot $DB_READER_SLOT dropped, replica stopped"
if [[ "$spooled" == 1 ]]; then
  mv -f "$trip_f" "$STATE_DIR/audit.$audit_id.sql" || { say "ERROR: cannot move the trip record — reconciled next run"; exit 1; }
  audit_flush || OUTSTANDING=1
elif ! printf '%s\n' "$audit_sql" | p_sql >/dev/null; then
  say "ERROR: the audit row is neither recorded nor written — write it by hand: $audit_sql"
  OUTSTANDING=1
else
  say "audit row written directly"
fi
if [[ "$OUTSTANDING" == 0 ]]; then
  say "TRIPPED. Rebuild: replica-init.sh --reseed, then lift a watchdog pause (ops/README.md)"
else
  say "TRIPPED with outstanding steps (see above) — retried next run"
fi
exit "$OUTSTANDING"
