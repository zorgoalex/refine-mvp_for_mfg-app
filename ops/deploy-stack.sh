#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT_DIR="$REPO_DIR"
ENV_FILE="$PROJECT_DIR/.env"
COMPOSE_FILE="$PROJECT_DIR/docker-compose.yml"
CNC_TELEGRAM_OVERLAY="$REPO_DIR/ops/templates/docker-compose.cnc-telegram-worker.yml"
ONEC_AGENT_OVERLAY="$REPO_DIR/ops/templates/docker-compose.onec-agent.yml"
TRAEFIK_DYNAMIC_SRC="$REPO_DIR/ops/traefik/dynamic"
BACKEND_IDENTITY_OVERLAY="$REPO_DIR/ops/templates/docker-compose.backend-build-identity.yml"
BACKEND_OWNER_GATE_OVERLAY="$REPO_DIR/ops/templates/docker-compose.backend-owner-gate.yml"
BACKEND_DATA_DIRS_OVERLAY="$REPO_DIR/ops/templates/docker-compose.backend-data-dirs.yml"
BACKEND_OWNER=""
PRINT_BACKEND_CONFIG=0
STACK_ENV_OVERLAY=""
COMPOSE_FILE_ARGS=()
PULL=1
BUILD=1
FORCE_RECREATE=0
SKIP_CHECK=0
BUILD_ONLY=0
ENV_FILE_ARG_SET=0
COMPOSE_FILE_ARG_SET=0

resolve_backend_build_sha() {
  local revision requested requested_context backend_context resolved_context requested_image expected_image
  revision="$(git -C "$REPO_DIR" rev-parse --verify HEAD 2>/dev/null || true)"
  [[ "$revision" =~ ^[0-9a-f]{40}$ ]] || fail "cannot resolve immutable backend build SHA"
  [[ -z "$(git -C "$REPO_DIR" status --porcelain --untracked-files=normal)" ]] \
    || fail "repository must be clean before publishing BACKEND_BUILD_SHA"
  requested="${BACKEND_BUILD_SHA:-}"
  if [[ -n "$requested" && "$requested" != "$revision" ]]; then
    fail "BACKEND_BUILD_SHA does not match exact repository HEAD"
  fi
  backend_context="$(cd "$REPO_DIR/backend" && pwd -P)"
  requested_context="${BACKEND_BUILD_CONTEXT:-}"
  if [[ -n "$requested_context" ]]; then
    if [[ "$requested_context" = /* ]]; then
      resolved_context="$(cd "$requested_context" 2>/dev/null && pwd -P || true)"
    else
      resolved_context="$(cd "$PROJECT_DIR/$requested_context" 2>/dev/null && pwd -P || true)"
    fi
    [[ "$resolved_context" == "$backend_context" ]] \
      || fail "BACKEND_BUILD_CONTEXT must resolve to this exact repository backend"
  fi
  export BACKEND_BUILD_SHA="$revision"
  export BACKEND_BUILD_CONTEXT="$backend_context"
  expected_image="erp-backend:${revision}"
  requested_image="${BACKEND_BUILD_IMAGE:-}"
  if [[ -n "$requested_image" && "$requested_image" != "$expected_image" ]]; then
    fail "BACKEND_BUILD_IMAGE does not match exact repository HEAD"
  fi
  export BACKEND_BUILD_IMAGE="$expected_image"
}

usage() {
  cat <<'EOF'
deploy-stack.sh

Deploy or update the ERP VPS Docker stack.

Usage:
  ops/deploy-stack.sh [--project-dir PATH] [--env-file PATH] [--compose-file PATH] [--no-pull]
                      [--no-build] [--build-only] [--force-recreate] [--skip-check]
  ops/deploy-stack.sh --print-backend-config-json [--project-dir PATH] [--env-file PATH]
                      [--compose-file PATH]

--print-backend-config-json changes nothing: it prints the merged Compose
configuration (JSON, with secrets) that includes the backend service, for
ops/prod-gate/backend/render-backend-env.sh. Do not show its output.

With ERP_BACKEND_OWNER=gate in the env file the backend belongs to the
production gate (ops/prod-gate): this script neither builds nor starts it.
EOF
}

log() {
  printf '[%s] %s\n' "$(date +'%F %T')" "$*"
}

fail() {
  printf '[%s] ERROR: %s\n' "$(date +'%F %T')" "$*" >&2
  exit 1
}

load_compose_profiles() {
  local line raw
  line="$(grep -E '^[[:space:]]*COMPOSE_PROFILES=' "$ENV_FILE" 2>/dev/null | tail -n 1 || true)"
  [[ -n "$line" ]] || return 0
  raw="${line#*=}"
  raw="${raw%\"}"; raw="${raw#\"}"
  raw="${raw%\'}"; raw="${raw#\'}"
  export COMPOSE_PROFILES="$raw"
}

env_file_value() {
  local name="$1" line raw
  line="$(grep -E "^[[:space:]]*${name}=" "$ENV_FILE" 2>/dev/null | tail -n 1 || true)"
  raw="${line#*=}"
  raw="${raw%\"}"; raw="${raw#\"}"
  raw="${raw%\'}"; raw="${raw#\'}"
  printf '%s' "$raw"
}

compose_profile_enabled() {
  local needle="$1" csv="${COMPOSE_PROFILES:-}" part
  local -a parts
  IFS=',' read -ra parts <<< "$csv"
  for part in "${parts[@]}"; do
    part="${part#"${part%%[![:space:]]*}"}"
    part="${part%"${part##*[![:space:]]}"}"
    [[ "$part" == "$needle" ]] && return 0
  done
  return 1
}

require_compose_override_support() {
  local raw version major minor patch
  raw="$(docker compose version --short 2>/dev/null)" \
    || fail "docker compose is required for the CNC Telegram overlay"
  version="${raw#v}"
  version="${version%%[-+]*}"   # 2.40.3+ds1-0ubuntu1 (Ubuntu package) -> 2.40.3
  IFS='.' read -r major minor patch <<< "$version"
  if [[ ! "$major" =~ ^[0-9]+$ || ! "$minor" =~ ^[0-9]+$ || ! "$patch" =~ ^[0-9]+$ ]]; then
    fail "cannot parse docker compose version '$raw'; CNC Telegram overlay requires >= 2.24.4"
  fi
  if (( major < 2 || (major == 2 && minor < 24) || (major == 2 && minor == 24 && patch < 4) )); then
    fail "docker compose >= 2.24.4 is required for CNC Telegram profile overrides (found $raw)"
  fi
}

prepare_compose_file_args() {
  local stack_env
  COMPOSE_FILE_ARGS=(-f "$COMPOSE_FILE")
  if compose_profile_enabled cnc-telegram; then
    require_compose_override_support
    [[ -f "$CNC_TELEGRAM_OVERLAY" ]] || fail "CNC Telegram overlay not found: $CNC_TELEGRAM_OVERLAY"
    COMPOSE_FILE_ARGS+=(-f "$CNC_TELEGRAM_OVERLAY")
    log "Using CNC Telegram overlay to enforce worker and GLM fallback profiles"
  fi
  if [[ "$(env_file_value BACKEND_ENABLE_ONEC_AGENT)" == "true" ]]; then
    [[ -n "$(env_file_value ONEC_AGENT_FQDN)" ]] || fail "ONEC_AGENT_FQDN is required when BACKEND_ENABLE_ONEC_AGENT=true"
    [[ -n "$(env_file_value ONEC_INGRESS_SECRET)" ]] || fail "ONEC_INGRESS_SECRET is required when BACKEND_ENABLE_ONEC_AGENT=true"
    [[ -f "$ONEC_AGENT_OVERLAY" ]] || fail "1C agent overlay not found: $ONEC_AGENT_OVERLAY"
    COMPOSE_FILE_ARGS+=(-f "$ONEC_AGENT_OVERLAY")
    log "Using 1C agent mTLS ingress overlay"
  fi
  stack_env="$(env_file_value ERP_STACK_ENV)"
  stack_env="${stack_env:-test}"
  STACK_ENV_OVERLAY="$REPO_DIR/ops/templates/docker-compose.${stack_env}.yml"
  if [[ -f "$STACK_ENV_OVERLAY" ]]; then
    COMPOSE_FILE_ARGS+=(-f "$STACK_ENV_OVERLAY")
    log "Using $stack_env Compose overlay"
  fi
  [[ -f "$BACKEND_IDENTITY_OVERLAY" ]] \
    || fail "Backend build identity overlay not found: $BACKEND_IDENTITY_OVERLAY"
  COMPOSE_FILE_ARGS+=(-f "$BACKEND_IDENTITY_OVERLAY")
  # Backend data in host directories (the layout the production gate mounts) instead of named volumes.
  local data_dir name
  data_dir="$(env_file_get "$ENV_FILE" ERP_BACKEND_DATA_DIR)" \
    || fail "cannot read ERP_BACKEND_DATA_DIR from $ENV_FILE"
  if [[ -n "$data_dir" ]]; then
    [[ "$data_dir" == /* ]] || fail "ERP_BACKEND_DATA_DIR must be an absolute path"
    for name in cnc-telegram-media whatsapp-daily-digest onec-etl-spool; do
      [[ -d "$data_dir/$name" && ! -L "$data_dir/$name" ]] \
        || fail "ERP_BACKEND_DATA_DIR: directory $name is missing (the owner creates and fills it, see ops/prod-gate/README.md)"
    done
    [[ -f "$BACKEND_DATA_DIRS_OVERLAY" ]] \
      || fail "Backend data directories overlay not found: $BACKEND_DATA_DIRS_OVERLAY"
    COMPOSE_FILE_ARGS+=(-f "$BACKEND_DATA_DIRS_OVERLAY")
    log "Backend data lives in host directories (ERP_BACKEND_DATA_DIR)"
  fi
  if [[ "$BACKEND_OWNER" == "gate" ]]; then
    require_compose_override_support
    [[ -f "$BACKEND_OWNER_GATE_OVERLAY" ]] \
      || fail "Backend owner overlay not found: $BACKEND_OWNER_GATE_OVERLAY"
    COMPOSE_FILE_ARGS+=(-f "$BACKEND_OWNER_GATE_OVERLAY")
    log "Backend is owned by the production gate: this run does not build or start it"
  fi
}

# The gate is the only starter of the backend: a second backend next to the
# gate's one would process the same queues and timers.
assert_backend_not_in_this_run() {
  local services
  services="$(docker_compose config --services)" \
    || fail "failed to render merged Compose config"
  if grep -qx 'backend' <<<"$services"; then
    fail "ERP_BACKEND_OWNER=gate, but this run would start the backend (check COMPOSE_PROFILES for legacy-backend)"
  fi
}

docker_compose() {
  docker compose --env-file "$ENV_FILE" "${COMPOSE_FILE_ARGS[@]}" "$@"
}

assert_backend_image_revision() {
  local image_ref image_revision
  image_ref="$(docker_compose config --format json 2>/dev/null \
    | python3 -c 'import json, sys; print(json.load(sys.stdin)["services"]["backend"]["image"])' \
    2>/dev/null || true)"
  [[ -n "$image_ref" ]] || fail "cannot resolve the rendered backend image reference"
  image_revision="$(docker image inspect \
    --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' \
    "$image_ref" 2>/dev/null || true)"
  [[ "$image_revision" == "$BACKEND_BUILD_SHA" ]] \
    || fail "backend image revision does not match exact repository HEAD"
}

ensure_worker_build_identity() {
  local revision worker_context requested_context resolved_context
  revision="$(git -C "$REPO_DIR" rev-parse --verify HEAD 2>/dev/null || true)"
  if [[ ! "$revision" =~ ^[0-9a-f]{40}$ ]]; then
    revision="${CNC_TELEGRAM_WORKER_IMAGE_REVISION:-$(env_file_value CNC_TELEGRAM_WORKER_IMAGE_REVISION)}"
  fi
  [[ "$revision" =~ ^[0-9a-f]{7,64}$ ]] \
    || fail "CNC_TELEGRAM_WORKER_IMAGE_REVISION must be an immutable git revision"
  worker_context="$(cd "$REPO_DIR/cnc-telegram-worker" && pwd -P)"
  requested_context="${CNC_TELEGRAM_WORKER_BUILD_CONTEXT:-}"
  if [[ -n "$requested_context" ]]; then
    if [[ "$requested_context" = /* ]]; then
      resolved_context="$(cd "$requested_context" 2>/dev/null && pwd -P || true)"
    else
      resolved_context="$(cd "$PROJECT_DIR/$requested_context" 2>/dev/null && pwd -P || true)"
    fi
    [[ "$resolved_context" == "$worker_context" ]] \
      || fail "CNC_TELEGRAM_WORKER_BUILD_CONTEXT must resolve to this exact repository worker"
  fi
  export CNC_TELEGRAM_WORKER_IMAGE_REVISION="$revision"
  export CNC_TELEGRAM_WORKER_BUILD_CONTEXT="$worker_context"
}

assert_rendered_worker_serve_command() {
  local rendered
  rendered="$(docker_compose config --format json 2>/dev/null)" \
    || fail "failed to render merged Compose config"
  python3 -c 'import json, sys
data = json.load(sys.stdin)
command = data.get("services", {}).get("cnc-telegram-worker", {}).get("command")
if command != ["serve"]:
    raise SystemExit(f"rendered worker command must be exactly [serve], got {command!r}")
' <<<"$rendered" \
    || fail "rendered CNC Telegram worker command must be exactly serve"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project-dir) PROJECT_DIR="$2"; shift 2 ;;
    --env-file) ENV_FILE="$2"; ENV_FILE_ARG_SET=1; shift 2 ;;
    --compose-file) COMPOSE_FILE="$2"; COMPOSE_FILE_ARG_SET=1; shift 2 ;;
    --no-pull) PULL=0; shift ;;
    --no-build) BUILD=0; shift ;;
    --build-only) BUILD_ONLY=1; shift ;;
    --force-recreate) FORCE_RECREATE=1; shift ;;
    --skip-check) SKIP_CHECK=1; shift ;;
    --print-backend-config-json) PRINT_BACKEND_CONFIG=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) fail "Unknown argument: $1" ;;
  esac
done

PROJECT_DIR="$(cd "$PROJECT_DIR" && pwd)"
REPO_DIR="$(cd "$REPO_DIR" && pwd)"
[[ "$ENV_FILE_ARG_SET" == "0" ]] && ENV_FILE="$PROJECT_DIR/.env"
[[ "$COMPOSE_FILE_ARG_SET" == "0" ]] && COMPOSE_FILE="$PROJECT_DIR/docker-compose.yml"
[[ "$ENV_FILE" = /* ]] || ENV_FILE="$PROJECT_DIR/$ENV_FILE"
[[ "$COMPOSE_FILE" = /* ]] || COMPOSE_FILE="$PROJECT_DIR/$COMPOSE_FILE"
[[ -f "$ENV_FILE" ]] || fail "Env file not found: $ENV_FILE"
load_compose_profiles
# Read as the restore script reads it (ops/lib/env-file.sh: `export `, spaces around `=`, quotes): a spelling the
# other scripts understand must not turn the gate's ownership off here.
source "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/lib/env-file.sh"
BACKEND_OWNER="$(env_file_get "$ENV_FILE" ERP_BACKEND_OWNER)" \
  || fail "cannot read ERP_BACKEND_OWNER from $ENV_FILE"
case "$BACKEND_OWNER" in
  ""|gate) ;;
  *) fail "ERP_BACKEND_OWNER must be empty or 'gate'" ;;
esac
resolve_backend_build_sha

if [[ "$PRINT_BACKEND_CONFIG" == "1" ]]; then
  [[ -f "$COMPOSE_FILE" ]] || fail "Compose file not found: $COMPOSE_FILE"
  prepare_compose_file_args >&2
  # Compose interpolates every service, the worker included, even when its profile is off.
  ensure_worker_build_identity
  cd "$PROJECT_DIR"
  # The env file must be the only source of product settings: a variable left in the
  # caller's shell would silently win over it. Only Docker client variables and the
  # build identity computed above pass through.
  clean_env=(PATH="$PATH" HOME="${HOME:-/}")
  for name in DOCKER_HOST DOCKER_CONFIG DOCKER_CONTEXT XDG_RUNTIME_DIR \
              BACKEND_BUILD_SHA BACKEND_BUILD_CONTEXT BACKEND_BUILD_IMAGE \
              CNC_TELEGRAM_WORKER_IMAGE_REVISION CNC_TELEGRAM_WORKER_BUILD_CONTEXT; do
    [[ -n "${!name:-}" ]] && clean_env+=("$name=${!name}")
  done
  # legacy-backend: under ERP_BACKEND_OWNER=gate the backend is kept behind this profile.
  env -i "${clean_env[@]}" docker compose --env-file "$ENV_FILE" "${COMPOSE_FILE_ARGS[@]}" \
    --profile legacy-backend config --format json
  exit $?
fi

if [[ ! -f "$COMPOSE_FILE" ]]; then
  cp "$REPO_DIR/ops/templates/docker-compose.vps.yml" "$COMPOSE_FILE"
  log "Created $COMPOSE_FILE from template"
fi
prepare_compose_file_args
if compose_profile_enabled cnc-telegram; then
  ensure_worker_build_identity
  assert_rendered_worker_serve_command
fi
if [[ "$BACKEND_OWNER" == "gate" ]]; then
  assert_backend_not_in_this_run
fi

mkdir -p \
  "$PROJECT_DIR/config/postgres" \
  "$PROJECT_DIR/data/postgres/main" \
  "$PROJECT_DIR/data/postgres/hasura_md" \
  "$PROJECT_DIR/data/traefik" \
  "$PROJECT_DIR/data/traefik/dynamic" \
  "$PROJECT_DIR/backups" \
  "$PROJECT_DIR/restore"

# Traefik file-provider config (TLS options) is versioned in the repo.
cp "$TRAEFIK_DYNAMIC_SRC"/*.yml "$PROJECT_DIR/data/traefik/dynamic/"

if [[ ! -f "$PROJECT_DIR/config/postgres/pg_hba.conf" ]]; then
  cp "$REPO_DIR/ops/templates/pg_hba.vps.conf" "$PROJECT_DIR/config/postgres/pg_hba.conf"
  log "Created config/postgres/pg_hba.conf from template"
fi

if [[ "$SKIP_CHECK" == "0" ]]; then
  "$REPO_DIR/ops/check-env.sh" --env-file "$ENV_FILE" --compose-file "$COMPOSE_FILE"
fi

cd "$PROJECT_DIR"

if [[ "$PULL" == "1" ]]; then
  log "Pulling base images"
  docker_compose pull traefik postgresdb hasura_metadata_db hasura
fi

if [[ "$BUILD_ONLY" == "1" ]]; then
  [[ "$BUILD" == "1" ]] || fail "--build-only cannot be combined with --no-build"
  log "Building source images"
  docker_compose build
  [[ "$BACKEND_OWNER" == "gate" ]] || assert_backend_image_revision
  exit 0
fi

if [[ "$BUILD" == "1" ]]; then
  log "Building source images"
  docker_compose build
fi
[[ "$BACKEND_OWNER" == "gate" ]] || assert_backend_image_revision

up_args=(up -d)
[[ "$FORCE_RECREATE" == "1" ]] && up_args+=(--force-recreate)

# An interrupted ops/restore-prod-backup.sh leaves RESTORE_INCOMPLETE: the database is partly restored and writers
# must not start against it. Repeat the restore (it needs only postgresdb running), see ops/README.md.
if [[ -e "$PROJECT_DIR/RESTORE_INCOMPLETE" ]]; then
  fail "$PROJECT_DIR/RESTORE_INCOMPLETE exists: a database restore did not finish — the stack is not started; repeat the restore with ops/restore-prod-backup.sh (see ops/README.md)"
fi

log "Starting stack"
docker_compose "${up_args[@]}"

log "Current services"
docker_compose ps
