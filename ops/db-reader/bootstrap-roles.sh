#!/usr/bin/env bash
# Database roles of the DB reader connector — idempotent, safe to repeat.
#
#   PROJECT_DIR=/path/to/project ops/db-reader/bootstrap-roles.sh [--no-login]
#
# 1. Creates `erp_db_reader` (the agent's role, used only by the backend gateway against the replica) and
#    `erp_replicator` (streaming replication of the replica) as NOLOGIN if they are missing — this part needs no
#    secrets and runs BEFORE an ACL restore (restore-prod-backup.sh), so dumps with grants to the role restore.
# 2. Brings their attributes to the contract: no superuser, no memberships, no BYPASSRLS; the reader is read-only
#    by default, has a connection limit, timeouts, and its statements/errors are never written to the PostgreSQL log.
# 3. pg_hba.conf of the primary (config/postgres/pg_hba.conf): the reader may never connect to the primary (it reads
#    only the replica), replication only for erp_replicator from the docker network; reload and a check of the EFFECTIVE rules.
# 4. Only then, unless --no-login: LOGIN and the passwords from .env (DB_READER_DB_PASSWORD,
#    DB_READER_REPLICATION_PASSWORD); --no-login sets NOLOGIN on both roles.
set -Eeuo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

WITH_LOGIN=1
for arg in "$@"; do
  case "$arg" in
    --no-login) WITH_LOGIN=0 ;;
    *) fail "unknown argument: $arg" ;;
  esac
done

db_reader_init

log "roles: create missing as NOLOGIN, reconcile attributes"
primary_psql <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$DB_READER_ROLE') THEN
    CREATE ROLE $DB_READER_ROLE NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$DB_READER_REPLICATOR') THEN
    CREATE ROLE $DB_READER_REPLICATOR NOLOGIN;
  END IF;
END
\$\$;
ALTER ROLE $DB_READER_ROLE NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 12;
ALTER ROLE $DB_READER_REPLICATOR NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT REPLICATION NOBYPASSRLS CONNECTION LIMIT 2;
-- no memberships: the roles get nothing through other roles
DO \$\$
DECLARE r record;
BEGIN
  FOR r IN SELECT g.rolname AS grp, m.rolname AS member
             FROM pg_auth_members am
             JOIN pg_roles g ON g.oid = am.roleid
             JOIN pg_roles m ON m.oid = am.member
            WHERE m.rolname IN ('$DB_READER_ROLE', '$DB_READER_REPLICATOR')
  LOOP
    EXECUTE format('REVOKE %I FROM %I', r.grp, r.member);
  END LOOP;
END
\$\$;
-- defaults of the reader sessions (the gateway also sets them per transaction)
ALTER ROLE $DB_READER_ROLE SET default_transaction_read_only = on;
ALTER ROLE $DB_READER_ROLE SET statement_timeout = '30s';
ALTER ROLE $DB_READER_ROLE SET idle_in_transaction_session_timeout = '10s';
ALTER ROLE $DB_READER_ROLE SET idle_session_timeout = '10min';
-- nothing the agent sends (SQL text, literals, parameter values) reaches the PostgreSQL log; superuser-only
-- settings, so the reader cannot change them back
ALTER ROLE $DB_READER_ROLE SET log_min_duration_statement = -1;
ALTER ROLE $DB_READER_ROLE SET log_statement = 'none';
ALTER ROLE $DB_READER_ROLE SET log_min_error_statement = 'panic';
ALTER ROLE $DB_READER_ROLE SET log_min_messages = 'fatal';
ALTER ROLE $DB_READER_ROLE SET log_parameter_max_length_on_error = 0;
ALTER ROLE $DB_READER_ROLE SET temp_file_limit = '512MB';
SQL

HBA="$PROJECT_DIR/config/postgres/pg_hba.conf"
[[ -f "$HBA" ]] || fail "no $HBA"
SUBNET_LIST="$(back_subnets)" || fail "cannot read the subnets of the back network"
mapfile -t SUBNETS <<< "$SUBNET_LIST"
[[ -n "$SUBNET_LIST" && ${#SUBNETS[@]} -gt 0 ]] || fail "the back network has no subnet — pg_hba would get no replication rule"
managed_block() {
  printf '%s\n' "$DB_READER_HBA_BEGIN"
  printf 'local   all             %s                                  reject\n' "$DB_READER_ROLE"
  printf 'host    all             %s           all                    reject\n' "$DB_READER_ROLE"
  printf 'local   all             %s                                 reject\n' "$DB_READER_REPLICATOR"
  printf 'host    all             %s          all                    reject\n' "$DB_READER_REPLICATOR"
  for subnet in "${SUBNETS[@]}"; do
    printf 'host    replication     %s          %-22s scram-sha-256\n' "$DB_READER_REPLICATOR" "$subnet"
  done
  # replication for the replicator only from those subnets; any lower replication rule is never reached
  printf 'local   replication     %s                                 reject\n' "$DB_READER_REPLICATOR"
  printf 'host    replication     %s          all                    reject\n' "$DB_READER_REPLICATOR"
  printf '%s\n' "$DB_READER_HBA_END"
}
begin_count="$(grep -cxF "$DB_READER_HBA_BEGIN" "$HBA" || true)"
end_count="$(grep -cxF "$DB_READER_HBA_END" "$HBA" || true)"
[ "$begin_count" = "$end_count" ] && [ "$begin_count" -le 1 ] \
  || fail "pg_hba.conf: unpaired or repeated connector markers ($begin_count begin, $end_count end) — fix the file by hand"
# the managed block must be exactly the reference one and stand first; anything else is rewritten
current_block="$(awk -v b="$DB_READER_HBA_BEGIN" -v e="$DB_READER_HBA_END" '$0==b{f=1} f{print} $0==e{f=0}' "$HBA")"
first_line="$(awk 'NF {print; exit}' "$HBA")"
if [[ "$current_block" != "$(managed_block)" || "$first_line" != "$DB_READER_HBA_BEGIN" ]]; then
  log "pg_hba.conf: writing the managed block first (the reader never on the primary; replication only erp_replicator)"
  [[ -f "$HBA.before-db-reader" ]] || cp -p "$HBA" "$HBA.before-db-reader"
  rest="$(awk -v b="$DB_READER_HBA_BEGIN" -v e="$DB_READER_HBA_END" '$0==b{f=1; next} $0==e{f=0; next} !f' "$HBA")"
  printf '%s\n%s\n' "$(managed_block)" "$rest" > "$HBA"
  log "pg_hba.conf: the version before the connector is kept as $HBA.before-db-reader"
else
  log "pg_hba.conf: the managed block is in place"
fi
printf 'SELECT pg_reload_conf();\n' | primary_psql >/dev/null
errors="$(printf "SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL;\n" | primary_psql)"
[[ "$errors" == "0" ]] || fail "pg_hba.conf has $errors invalid line(s) — LOGIN not enabled; check config/postgres/pg_hba.conf"
# effective rules: for both roles the first matching local rule and the first matching non-replication host rule
# must be reject for any address and any database
for role in "$DB_READER_ROLE" "$DB_READER_REPLICATOR"; do
  first_local="$(printf "SELECT auth_method || '|' || array_to_string(database, ',') FROM pg_hba_file_rules WHERE type = 'local' AND ('all' = ANY(user_name) OR '%s' = ANY(user_name)) ORDER BY rule_number LIMIT 1;\n" "$role" | primary_psql)"
  first_host="$(printf "SELECT auth_method || '|' || array_to_string(database, ',') || '|' || coalesce(address, '') FROM pg_hba_file_rules WHERE type LIKE 'host%%' AND NOT ('replication' = ANY(database)) AND ('all' = ANY(user_name) OR '%s' = ANY(user_name)) ORDER BY rule_number LIMIT 1;\n" "$role" | primary_psql)"
  [[ "$first_local" == "reject|all" && "$first_host" == "reject|all|all" ]] \
    || fail "effective pg_hba rules do not reject $role first (local=$first_local host=$first_host) — LOGIN not enabled"
done

if [[ "$WITH_LOGIN" == "1" ]]; then
  require_secret DB_READER_DB_PASSWORD
  require_secret DB_READER_REPLICATION_PASSWORD
  log "roles: LOGIN with the passwords from .env"
  # stdin, not argv: the passwords never appear in the process list
  printf "SET password_encryption = 'scram-sha-256';\nALTER ROLE %s LOGIN PASSWORD '%s';\nALTER ROLE %s LOGIN PASSWORD '%s';\n" \
    "$DB_READER_ROLE" "$DB_READER_DB_PASSWORD" "$DB_READER_REPLICATOR" "$DB_READER_REPLICATION_PASSWORD" \
    | primary_psql
else
  log "roles: --no-login — NOLOGIN for both roles"
  printf 'ALTER ROLE %s NOLOGIN;\nALTER ROLE %s NOLOGIN;\n' "$DB_READER_ROLE" "$DB_READER_REPLICATOR" | primary_psql
fi

# migration 303 already applied (the roles came later): grant the registry now, not at the next migration run
if [[ "$(printf "SELECT to_regnamespace('db_reader') IS NOT NULL;\n" | primary_psql)" == "t" ]]; then
  log "grants: db_reader.refresh_grants()"
  printf 'SELECT db_reader.refresh_grants();\n' | primary_psql >/dev/null
fi

log "done"
