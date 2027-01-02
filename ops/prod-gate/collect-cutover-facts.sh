#!/usr/bin/env bash
# Снимок сервера перед переводом backend под ограничитель. Только чтение: ничего не меняет,
# не останавливает и не перезапускает. Значения секретов в снимок не попадают: из .env берутся
# только имена ключей (и значения короткого списка несекретных ключей), из описания служб —
# текст с подстановками ${...} как есть, буквальные значения у ключей, похожих на секрет,
# заменяются на <скрыто>; у меток контейнера значения заголовков тоже скрываются.
#
#   ops/prod-gate/collect-cutover-facts.sh --project-dir <каталог стека> [--project <проект compose>] [--out <каталог>]
#
# Пишет каталог со снимком и архив рядом; путь к архиву печатает в конце. Размеры томов читаются
# через sudo (каталоги томов Docker доступны только root); без sudo размеры пропускаются.
set -uo pipefail

PROJECT_DIR=""
PROJECT=""
OUT=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --project-dir) PROJECT_DIR="${2:?}"; shift 2 ;;
    --project) PROJECT="${2:?}"; shift 2 ;;
    --out) OUT="${2:?}"; shift 2 ;;
    *) printf 'неизвестный аргумент: %s\n' "$1" >&2; exit 2 ;;
  esac
done
[[ -n "$PROJECT_DIR" && -d "$PROJECT_DIR" ]] || { printf 'укажите --project-dir: каталог стека с .env и docker-compose.yml\n' >&2; exit 2; }
PROJECT_DIR="$(cd "$PROJECT_DIR" && pwd)"
ENV_FILE="$PROJECT_DIR/.env"
COMPOSE_FILE="$PROJECT_DIR/docker-compose.yml"
[[ -f "$ENV_FILE" && -f "$COMPOSE_FILE" ]] || { printf 'в %s нет .env или docker-compose.yml\n' "$PROJECT_DIR" >&2; exit 2; }
command -v docker >/dev/null || { printf 'не найден docker\n' >&2; exit 2; }
command -v python3 >/dev/null || { printf 'не найден python3\n' >&2; exit 2; }
# Docker без прав у пользователя: читаем через sudo, если он не спрашивает пароль.
if ! docker ps >/dev/null 2>&1; then
  sudo -n docker ps >/dev/null 2>&1 || { printf 'нет доступа к Docker: запустите от пользователя из группы docker либо через sudo\n' >&2; exit 2; }
  docker() { sudo -n docker "$@"; }
fi

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="${OUT:-$PROJECT_DIR/logs/cutover-facts-$STAMP}"
mkdir -p "$OUT" && chmod 700 "$OUT" || { printf 'не удалось создать %s\n' "$OUT" >&2; exit 2; }

section() { printf '\n== %s\n' "$*"; }
try() { "$@" 2>&1 || printf '(не удалось: %s)\n' "$*"; }

# Проект compose: явно, иначе по меткам работающих контейнеров этого каталога, иначе по имени каталога.
if [[ -z "$PROJECT" ]]; then
  PROJECT="$(docker ps --filter "label=com.docker.compose.project.working_dir=$PROJECT_DIR" \
    --format '{{.Label "com.docker.compose.project"}}' 2>/dev/null | sort | uniq -c | sort -rn | awk 'NR==1 {print $2}')"
fi
[[ -n "$PROJECT" ]] || PROJECT="$(basename "$PROJECT_DIR" | tr '[:upper:]' '[:lower:]')"

# 1. Описание служб: подстановки остаются, буквальные значения секретных ключей скрываются.
python3 - "$COMPOSE_FILE" > "$OUT/docker-compose.masked.yml" <<'PY'
import re, sys
secret = re.compile(r'(PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|PRIVATE|CREDENTIAL|_KEY\b|_DSN\b|DATABASE_URL|WEBHOOK_URL)', re.I)
url_auth = re.compile(r'://[^/\s:@]+:[^@\s/]+@')
for line in open(sys.argv[1], encoding='utf-8', errors='replace'):
    text = line.rstrip('\n')
    m = re.match(r'^(\s*-?\s*)([A-Za-z_][\w.\-]*)(\s*[:=]\s*)(.*)$', text)
    if m and secret.search(m.group(2)):
        value = m.group(4).strip()
        # Допустимо показать только чистую подстановку ${NAME}, ${NAME:-}, ${NAME:?...} без буквального остатка.
        if value and not re.fullmatch(r'''["']?\$\{[A-Za-z_]\w*(:?[-?+][^}]*)?\}["']?''', value):
            keep = re.findall(r'\$\{[A-Za-z_]\w*', value)
            text = f"{m.group(1)}{m.group(2)}{m.group(3)}<скрыто; подстановки: {' '.join(k[2:] for k in keep) or 'нет'}>"
    text = url_auth.sub('://<скрыто>@', text)
    print(text)
PY
sha256sum "$COMPOSE_FILE" | cut -d' ' -f1 > "$OUT/docker-compose.sha256"

# 2. Настройки: только имена ключей; значения — у короткого списка несекретных.
python3 - "$ENV_FILE" > "$OUT/env-keys.txt" <<'PY'
import re, sys
show = {
    'COMPOSE_PROFILES', 'ERP_STACK_ENV', 'ERP_BACKEND_OWNER', 'ERP_BACKEND_DATA_DIR', 'EDGE_NETWORK_NAME',
    'BACK_NETWORK_NAME', 'BACKEND_ENABLE_ONEC_AGENT', 'ONEC_AGENT_PORT', 'BAZIS_AGENT_PORT', 'DB_READER_PORT',
    'CNC_TELEGRAM_MEDIA_DIR', 'CNC_MEDIA_DIR', 'WHATSAPP_DAILY_DIGEST_DIR', 'ONEC_ETL_SPOOL_DIR',
    'ONEC_ETL_SPOOL_MIN_FREE_BYTES', 'CNC_TELEGRAM_WORKER_ROLE', 'PORT', 'NODE_ENV',
}
seen = {}
for n, line in enumerate(open(sys.argv[1], encoding='utf-8', errors='replace'), 1):
    m = re.match(r'^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$', line.rstrip('\n'))
    if not m:
        continue
    key, value = m.group(1), m.group(2).strip()
    note = 'пусто' if value in ('', '""', "''") else 'задано'
    extra = []
    if value[:1] not in ('"', "'") and value != value.strip():
        extra.append('пробелы')
    if "'" in value.strip("'") or value.endswith('\\'):
        extra.append('кавычка-или-обратный-слеш')
    if key in seen:
        extra.append(f'повтор строки {seen[key]}')
    seen[key] = n
    shown = f' = {value}' if key in show else ''
    print(f"{key}: {note}{shown}{(' [' + ', '.join(extra) + ']') if extra else ''}")
PY

{
  section "время и система"
  date -u +%Y-%m-%dT%H:%M:%SZ
  try uname -srm
  (. /etc/os-release 2>/dev/null && printf '%s\n' "${PRETTY_NAME:-?}")
  try nproc
  try free -h
  section "диски"
  try df -h / /var/lib/docker "$PROJECT_DIR"
  try lsblk -o NAME,SIZE,TYPE,FSTYPE,MOUNTPOINT
  try findmnt -rn -o TARGET,SOURCE,FSTYPE -t ext4,xfs,btrfs
  section "инструменты"
  try docker version --format 'docker server {{.Server.Version}} client {{.Client.Version}}'
  try docker compose version --short
  try python3 --version
  (sudo -V 2>/dev/null | head -1) || printf '(sudo недоступен)\n'
  try git -C "$PROJECT_DIR/repo_erp" log -1 --format='checkout %H %cI'
  try git -C "$PROJECT_DIR/repo_erp" status --short --branch
  section "проект compose: $PROJECT"
  try docker ps -a --format '{{.Names}}\t{{.Status}}\t{{.Image}}'
  section "сети"
  try docker network ls --format '{{.Name}}\t{{.Driver}}\t{{.Scope}}'
  for net in $(docker network ls --format '{{.Name}}' | grep -E "^${PROJECT}_" || true); do
    try docker network inspect "$net" --format '{{.Name}} internal={{.Internal}} subnets={{range .IPAM.Config}}{{.Subnet}} {{end}}containers={{range .Containers}}{{.Name}} {{end}}'
  done
  section "тома"
  try docker volume ls --format '{{.Name}}\t{{.Driver}}'
  for name in cnc-telegram-media whatsapp-daily-digest onec-etl-spool cnc-telegram-worker-data; do
    vol="${PROJECT}_${name}"
    mp="$(docker volume inspect --format '{{.Mountpoint}}' "$vol" 2>/dev/null)" || { printf '%s: тома нет\n' "$vol"; continue; }
    if size="$(sudo -n du -sh "$mp" 2>/dev/null | cut -f1)" && [[ -n "$size" ]]; then
      files="$(sudo -n find "$mp" -type f 2>/dev/null | wc -l)"
      owner="$(sudo -n stat -c '%u:%g %a' "$mp" 2>/dev/null)"
      printf '%s: %s, файлов %s, корень %s\n' "$vol" "$size" "$files" "$owner"
    else
      printf '%s: есть; размер не прочитан (нужен sudo без пароля либо запуск от root)\n' "$vol"
    fi
  done
  section "файлы стека"
  (cd "$PROJECT_DIR" && ls -la --time-style=long-iso . 2>&1 | grep -E 'docker-compose|backend-release|\.env|RESTORE_INCOMPLETE' | awk '{print $1, $3, $4, $5, $6, $7, $8}')
  try ls -la --time-style=long-iso "$PROJECT_DIR/data/traefik/dynamic"
  for f in backend-release.env backend-release.candidate.env; do
    [[ -f "$PROJECT_DIR/$f" ]] && { printf '%s:\n' "$f"; sed -n 's/^\(BACKEND_BUILD_[A-Z]*=\)/  \1/p' "$PROJECT_DIR/$f"; }
  done
  section "crontab пользователя $(id -un)"
  (crontab -l 2>/dev/null | grep -v '^\s*#' | grep -v '^\s*$') || printf '(пусто)\n'
  section "crontab root"
  (sudo -n crontab -l 2>/dev/null | grep -v '^\s*#' | grep -v '^\s*$') || printf '(пусто либо нет sudo без пароля)\n'
  section "ограничитель"
  if [[ -e /etc/erp-prod || -e /usr/local/sbin/erp-prod-gate ]]; then printf 'следы установки есть\n'; else printf 'не установлен\n'; fi
  try systemctl is-active ssh
  (tailscale debug prefs 2>/dev/null | grep -i '"RunSSH"') || printf '(tailscale prefs не прочитаны)\n'
} > "$OUT/host.txt" 2>&1

# 3. Контейнеры backend и воркера: без значений окружения и без значений заголовков в метках.
for svc in backend cnc-telegram-worker traefik waha; do
  cid="$(docker ps -a --filter "label=com.docker.compose.project=$PROJECT" \
    --filter "label=com.docker.compose.service=$svc" --format '{{.ID}}' | head -1)"
  [[ -n "$cid" ]] || { printf '%s: контейнера нет\n' "$svc" > "$OUT/container-$svc.txt"; continue; }
  docker inspect "$cid" | python3 -c '
import json, re, sys
c = json.load(sys.stdin)[0]
cfg, host, state = c.get("Config", {}), c.get("HostConfig", {}), c.get("State", {})
print("name:", c.get("Name"))
print("image:", cfg.get("Image"), c.get("Image"))
print("state:", state.get("Status"), "health:", (state.get("Health") or {}).get("Status"), "started:", state.get("StartedAt"))
print("user:", repr(cfg.get("User")), "workdir:", cfg.get("WorkingDir"), "readonly:", host.get("ReadonlyRootfs"))
print("restart:", (host.get("RestartPolicy") or {}).get("Name"), "init:", host.get("Init"), "log:", json.dumps(host.get("LogConfig")))
print("limits: memory", host.get("Memory"), "nanocpus", host.get("NanoCpus"), "pids", host.get("PidsLimit"))
print("stop:", cfg.get("StopSignal"), cfg.get("StopTimeout"))
print("healthcheck:", json.dumps((cfg.get("Healthcheck") or {}).get("Test")))
print("exposed:", sorted((cfg.get("ExposedPorts") or {}).keys()), "published:", json.dumps(host.get("PortBindings")))
print("extra_hosts:", host.get("ExtraHosts"), "cap_add:", host.get("CapAdd"), "cap_drop:", host.get("CapDrop"), "security_opt:", host.get("SecurityOpt"))
print("mounts:")
for m in c.get("Mounts", []):
    print("  ", m.get("Type"), m.get("Name") or m.get("Source"), "->", m.get("Destination"), "rw" if m.get("RW") else "ro")
print("networks:")
for name, n in (c.get("NetworkSettings", {}).get("Networks") or {}).items():
    print("  ", name, "aliases:", n.get("Aliases"))
print("env keys (значения не выводятся):")
print("  ", " ".join(sorted(e.split("=", 1)[0] for e in cfg.get("Env") or [])))
print("labels:")
for k, v in sorted((cfg.get("Labels") or {}).items()):
    if re.search(r"customrequestheaders|secret|password|token", k, re.I):
        v = "<пусто>" if v == "" else "<скрыто>"
    print("  ", k, "=", v)
' > "$OUT/container-$svc.txt" 2>&1
done

ARCHIVE="$OUT.tar.gz"
tar -C "$(dirname "$OUT")" -czf "$ARCHIVE" "$(basename "$OUT")" && chmod 600 "$ARCHIVE"
printf 'Снимок: %s\nАрхив:  %s\n' "$OUT" "$ARCHIVE"
printf 'Перед отправкой откройте docker-compose.masked.yml и env-keys.txt: значений секретов в них быть не должно.\n'
