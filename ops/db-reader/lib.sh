# shellcheck shell=bash
# Shared helpers of the DB reader connector ops scripts (source this file, do not execute it).
#
# The connector lets an external agent read the ERP database through the backend gateway; the agent queries a
# dedicated hot-standby replica (`postgres-reader`), never the primary. These scripts run on the server, in the
# project directory (stage: erp_dev, prod: $RT): they create the database roles, the replica and its watchdog.
# Secrets are read from .env without printing them and are passed to psql through stdin, never through argv.

DB_READER_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../lib/env-file.sh
source "$DB_READER_LIB_DIR/../lib/env-file.sh"

DB_READER_ROLE="erp_db_reader"
DB_READER_REPLICATOR="erp_replicator"
DB_READER_SLOT="erp_reader_slot"
DB_READER_HBA_BEGIN="# >>> db-reader connector (managed by ops/db-reader/bootstrap-roles.sh) >>>"
DB_READER_HBA_END="# <<< db-reader connector <<<"

log() { printf '[db-reader] %s\n' "$*" >&2; }
fail() { printf '[db-reader] ERROR: %s\n' "$*" >&2; exit 1; }

# PROJECT_DIR (where .env, docker-compose.yml, data/ and config/ live) and the running primary container.
db_reader_init() {
  PROJECT_DIR="$(cd "${PROJECT_DIR:-$(pwd)}" && pwd)"
  ENV_FILE="${ENV_FILE:-$PROJECT_DIR/.env}"
  [[ -f "$ENV_FILE" ]] || fail "no .env in $PROJECT_DIR (set PROJECT_DIR)"
  load_env_file "$ENV_FILE" || fail "cannot read $ENV_FILE"
  # a replica container named explicitly (environment or .env), before any discovery
  READER_CONTAINER_EXPLICIT="${READER_CONTAINER:-}"
  : "${PG_USER:?PG_USER is not set in .env}"
  : "${PG_DB:?PG_DB is not set in .env}"
  PRIMARY_CONTAINER="${PRIMARY_CONTAINER:-$(docker ps --filter label=com.docker.compose.service=postgresdb \
    --filter "label=com.docker.compose.project.working_dir=$PROJECT_DIR" --format '{{.Names}}' | awk 'NR == 1')}"
  [[ -n "$PRIMARY_CONTAINER" ]] || fail "the postgresdb container of $PROJECT_DIR is not running"
  READER_CONTAINER="${READER_CONTAINER:-$(docker ps -a --filter label=com.docker.compose.service=postgres-reader \
    --filter "label=com.docker.compose.project.working_dir=$PROJECT_DIR" --format '{{.Names}}' | awk 'NR == 1')}"
}

# Subnets of the stack's internal network (the backend and the replica live there): pg_hba rules use them, not
# hard-coded private ranges (Docker may hand out 192.168.0.0/16 too).
back_network() {
  docker inspect "$PRIMARY_CONTAINER" --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}' \
    | tr ' ' '\n' | awk '/_back$/ && !found { print; found = 1 }'
}
back_subnets() {
  local net; net="$(back_network)"
  [ -n "$net" ] || fail "cannot find the back network of $PRIMARY_CONTAINER"
  docker network inspect "$net" --format '{{range .IPAM.Config}}{{.Subnet}} {{end}}' | tr ' ' '\n' | grep -v '^$'
}

# psql on the primary as the superuser; SQL comes from stdin.
primary_psql() {
  docker exec -i "$PRIMARY_CONTAINER" psql -X -v ON_ERROR_STOP=1 -q -At -U "$PG_USER" -d "$PG_DB" "$@"
}

# psql on the replica as the superuser (local socket, trust inside the container); SQL comes from stdin.
reader_psql() {
  [[ -n "${READER_CONTAINER:-}" ]] || fail "the postgres-reader container does not exist"
  docker exec -i "$READER_CONTAINER" psql -X -v ON_ERROR_STOP=1 -q -At -U "$PG_USER" -d "$PG_DB" "$@"
}

# Generated secrets only: no quoting is needed and nothing can break out of the SQL literal.
require_secret() {
  local name="$1" value="${!1:-}"
  [[ -n "$value" ]] || fail "$name is not set in .env"
  [[ "$value" =~ ^[A-Za-z0-9_-]{24,}$ ]] || fail "$name must be at least 24 characters of [A-Za-z0-9_-] (generate it)"
}
