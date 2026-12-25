#!/usr/bin/env bash
# Prepares a fresh messenger («Чат»): the service administrator, the team, the ERP look, and — with --new-token — an
# access token for the ERP backend. Safe to run again; run it after every change of ops/messenger/erp-look.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FONTS_DIR="$SCRIPT_DIR/../../src/ui-evolution/fonts"
ADMIN_NAME="erp-service"
TEAM="${MESSENGER_TEAM:-erp}"
TEAM_TITLE="${MESSENGER_TEAM_TITLE:-Мебель}"
NEW_TOKEN=0
CONTAINER=""

usage() {
  cat <<'EOF'
Usage: ops/messenger/bootstrap.sh --container NAME [--new-token]

  --container NAME  the running messenger container (docker compose ps messenger)
  --new-token       print a new access token for BACKEND_MESSENGER_ADMIN_TOKEN (shown once)

MESSENGER_TEAM (default erp) must match BACKEND_MESSENGER_TEAM; MESSENGER_TEAM_TITLE is the name people see.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --container) CONTAINER="${2:?--container needs a value}"; shift 2 ;;
    --new-token) NEW_TOKEN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
done
[[ -n "$CONTAINER" ]] || { usage >&2; exit 2; }

mm() { docker exec "$CONTAINER" /mattermost/bin/mmctl --local --suppress-warnings "$@"; }

for _ in $(seq 60); do
  mm system status >/dev/null 2>&1 && break
  sleep 2
done
mm system status >/dev/null

if ! mm user search "$ADMIN_NAME" 2>/dev/null | grep -q "^username: $ADMIN_NAME$"; then
  # nobody signs in with this password: the ERP works by the token
  mm user create --system-admin --email-verified --disable-welcome-email --username "$ADMIN_NAME" \
    --email "$ADMIN_NAME@messenger.invalid" --password "Aa1!$(openssl rand -hex 24)" >/dev/null
  echo "Service administrator created: $ADMIN_NAME"
fi

if ! mm team list | grep -qx "$TEAM"; then
  mm team create --name "$TEAM" --display-name "$TEAM_TITLE" --private >/dev/null
  mm team users add "$TEAM" "$ADMIN_NAME" >/dev/null
  mm channel rename "$TEAM:town-square" --display-name "Общий" >/dev/null
  mm channel rename "$TEAM:off-topic" --display-name "Разговоры" >/dev/null
  echo "Team created: $TEAM"
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cp -r "$SCRIPT_DIR/erp-look" "$work/erp-look"
cp "$FONTS_DIR"/Onest-*.woff2 "$FONTS_DIR/OFL.txt" "$work/erp-look/webapp/"
chmod -R a+rX "$work"
tar -C "$work" -czf "$work/erp-look.tar.gz" erp-look
docker cp -q "$work/erp-look.tar.gz" "$CONTAINER:/tmp/erp-look.tar.gz"
mm plugin add --force /tmp/erp-look.tar.gz >/dev/null
mm plugin enable erp-look >/dev/null
echo "ERP look installed"

if [[ "$NEW_TOKEN" == 1 ]]; then
  echo "BACKEND_MESSENGER_ADMIN_TOKEN (shown once, keep it in .env only):"
  mm token generate "$ADMIN_NAME" "ERP backend $(date +%F)" | cut -d: -f1
fi
