#!/usr/bin/env bash
# Отпечаток состояния сервера продукта и сравнение двух отпечатков. Нужен, чтобы возврат к состоянию
# «до перевода» (или «до обновления») проверялся механически: снимок до работ, снимок после
# восстановления, сравнение. Только чтение. Значения настроек и содержимое таблиц в снимок не
# попадают — только суммы SHA-256, числа строк и имена.
#
#   cutover-state.sh snapshot --project-dir <стек> --out <каталог> [--backend-container <имя>]
#   cutover-state.sh compare <каталог «до»> <каталог «после»> [--only часть[,часть…]]
#
# Снимок (каждая часть — отдельный файл, сравнивается отдельно):
#   config.txt     суммы .env, docker-compose.yml, backend-release.env и файлов маршрутов Traefik
#   db-rows.txt    точное число строк каждой таблицы схемы public
#   db-schema.txt  список применённых миграций и сумма описания схемы (pg_dump --schema-only)
#   data.txt       суммы и число файлов трёх хранилищ backend — как они подключены к контейнеру
#   backend.txt    контейнер backend: проект, образ, коммит, отпечаток окружения, монтирования, сети,
#                  метки маршрутов, политика перезапуска; ответ /health/ready изнутри
# Снимок снимается на спокойной системе: числа строк меняются от работы пользователей, поэтому
# сравнивать имеет смысл снимки, между которыми продукт не принимал запросы (backend остановлен
# или закрыт) либо база восстановлена из копии, снятой в момент первого снимка.
#
# compare: код 0 — все части совпали; 1 — есть расхождения (перечислены); 2 — сравнить не удалось.
# --only ограничивает сравнение частями (config, db-rows, db-schema, data, backend): базу и файлы
# сверяют, пока backend ещё не запущен (он сам пишет в базу), настройки и контейнер — после запуска.
set -uo pipefail

MODE="${1:-}"
[[ $# -gt 0 ]] && shift

if [[ "$MODE" == "compare" ]]; then
  A="${1:-}"; B="${2:-}"; ONLY="config,db-rows,db-schema,data,backend"
  if [[ "${3:-}" == "--only" && -n "${4:-}" ]]; then ONLY="$4"; elif [[ $# -gt 2 ]]; then A=""; fi
  [[ -d "$A" && -d "$B" && "$ONLY" =~ ^(config|db-rows|db-schema|data|backend)(,(config|db-rows|db-schema|data|backend))*$ ]] \
    || { echo 'использование: cutover-state.sh compare <каталог «до»> <каталог «после»> [--only config,db-rows,db-schema,data,backend]' >&2; exit 2; }
  rc=0
  for part in config.txt db-rows.txt db-schema.txt data.txt backend.txt; do
    [[ ",$ONLY," == *",${part%.txt},"* ]] || continue
    if [[ ! -f "$A/$part" || ! -f "$B/$part" ]]; then
      printf '%-14s НЕТ ФАЙЛА в одном из снимков\n' "$part"; rc=2; continue
    fi
    if cmp -s "$A/$part" "$B/$part"; then
      printf '%-14s СОВПАДАЕТ\n' "$part"
    else
      printf '%-14s РАСХОЖДЕНИЕ:\n' "$part"
      diff "$A/$part" "$B/$part" | grep '^[<>]' | sed 's/^</    было:  /; s/^>/    стало: /' | head -40
      [[ "$rc" == 2 ]] || rc=1
    fi
  done
  [[ "$rc" == 0 ]] && echo 'ИТОГ: состояние совпадает со снимком «до»' || echo 'ИТОГ: состояние отличается от снимка «до»'
  exit "$rc"
fi

[[ "$MODE" == "snapshot" ]] || { sed -n '2,8p' "$0" >&2; exit 2; }
PROJECT_DIR=""; OUT=""; BACKEND=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --project-dir) PROJECT_DIR="${2:?}"; shift 2 ;;
    --out) OUT="${2:?}"; shift 2 ;;
    --backend-container) BACKEND="${2:?}"; shift 2 ;;
    *) printf 'неизвестный аргумент: %s\n' "$1" >&2; exit 2 ;;
  esac
done
[[ -n "$PROJECT_DIR" && -d "$PROJECT_DIR" && -n "$OUT" ]] || { echo 'укажите --project-dir и --out' >&2; exit 2; }
PROJECT_DIR="$(cd "$PROJECT_DIR" && pwd)"
docker ps >/dev/null 2>&1 || { echo 'нет доступа к Docker' >&2; exit 2; }
fail() { printf 'СНИМОК НЕ СНЯТ: %s\n' "$*" >&2; exit 2; }
mkdir -p "$OUT" && chmod 700 "$OUT" || fail "не создать $OUT"

POSTGRES="$(docker ps --filter "label=com.docker.compose.project.working_dir=$PROJECT_DIR" \
  --filter label=com.docker.compose.service=postgresdb --format '{{.ID}}')"
[[ "$(wc -w <<<"$POSTGRES")" == 1 ]] || fail "контейнер postgresdb стека $PROJECT_DIR не найден однозначно"
PROJECT="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "$POSTGRES")"
PG_IMAGE="$(docker inspect --format '{{.Image}}' "$POSTGRES")"

if [[ -z "$BACKEND" ]]; then
  # Работающий backend; если не работает ни один (остановлен на время работ) — единственный существующий.
  ids="$(docker ps --filter label=com.docker.compose.service=backend --format '{{.ID}}')"
  [[ -n "$ids" ]] || ids="$(docker ps -a --filter label=com.docker.compose.service=backend --format '{{.ID}}')"
  [[ "$(wc -w <<<"$ids")" == 1 ]] || fail "контейнеров backend найдено $(wc -w <<<"$ids"): назовите нужный через --backend-container"
  BACKEND="$ids"
fi
docker inspect "$BACKEND" >/dev/null 2>&1 || fail "контейнер backend $BACKEND не читается"

# 1. Файлы настроек стека: только суммы.
{
  for f in .env docker-compose.yml backend-release.env; do
    if [[ -f "$PROJECT_DIR/$f" ]]; then printf '%s  %s\n' "$(sha256sum < "$PROJECT_DIR/$f" | cut -d' ' -f1)" "$f"; else printf 'нет  %s\n' "$f"; fi
  done
  dyn="$PROJECT_DIR/data/traefik/dynamic"
  if [[ -d "$dyn" ]]; then
    # файлы маршрутов бывают доступны только root: читаются разовым контейнером
    docker run --rm --network none --entrypoint sh --mount "type=bind,source=$dyn,target=/d,readonly" "$PG_IMAGE" \
      -c 'cd /d && for f in $(ls -A | LC_ALL=C sort); do [ -f "$f" ] && printf "%s  data/traefik/dynamic/%s\n" "$(sha256sum < "$f" | cut -d" " -f1)" "$f"; done' \
      || fail 'файлы маршрутов Traefik не читаются'
  fi
} > "$OUT/config.txt"

# 2. База: точные числа строк, миграции, описание схемы.
sql() { docker exec -i "$POSTGRES" sh -c 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At'; }
sql > "$OUT/db-rows.txt" <<'SQL' || fail 'числа строк таблиц не прочитаны'
SET default_transaction_read_only = on;
SELECT table_name || E'\t' ||
       (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text
  FROM information_schema.tables
 WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
 ORDER BY table_name;
SQL
{
  sql <<'SQL' || fail 'список миграций не прочитан'
SET default_transaction_read_only = on;
SELECT 'migration ' || filename FROM schema_migrations ORDER BY filename;
SQL
  schema="$(docker exec "$POSTGRES" sh -c 'pg_dump --schema-only --no-owner --no-privileges -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
    | grep -v -E '^(--|\\restrict|\\unrestrict|SET |SELECT pg_catalog\.set_config)' | sha256sum | cut -d' ' -f1)" || fail 'описание схемы не снято'
  printf 'schema %s\n' "$schema"
} > "$OUT/db-schema.txt"

# 3. Хранилища backend — ровно те, что подключены к контейнеру.
{
  docker inspect "$BACKEND" --format '{{range .Mounts}}{{.Type}}|{{if eq .Type "volume"}}{{.Name}}{{else}}{{.Source}}{{end}}|{{.Destination}}{{println}}{{end}}' \
    | grep -E '\|/data/' | LC_ALL=C sort -t'|' -k3 | while IFS='|' read -r type source dest; do
      [[ "$type" == "volume" || "$type" == "bind" ]] || continue
      # Внутри образа — BusyBox: только то, что он умеет (без find -printf), и с остановкой на любой ошибке,
      # чтобы недочитанное хранилище не дало «совпадающую» пустую сумму.
      sum="$(docker run --rm --network none --entrypoint sh --mount "type=$type,source=$source,target=/x,readonly" "$PG_IMAGE" -ec '
        cd /x
        find . -type f > /tmp/files
        LC_ALL=C sort /tmp/files > /tmp/sorted
        : > /tmp/list
        while IFS= read -r f; do sha256sum "$f" >> /tmp/list; done < /tmp/sorted
        find . -mindepth 1 > /tmp/all
        LC_ALL=C sort /tmp/all > /tmp/all.sorted
        while IFS= read -r f; do stat -c "%F %a %u %g %n" "$f" >> /tmp/list; done < /tmp/all.sorted
        sha256sum < /tmp/list | cut -d" " -f1
        wc -l < /tmp/sorted
        wc -l < /tmp/all.sorted')" \
        || { echo "ОШИБКА чтения $dest"; continue; }
      [[ "$(wc -l <<<"$sum")" == 3 && "$(sed -n 1p <<<"$sum")" =~ ^[0-9a-f]{64}$ ]] || { echo "ОШИБКА чтения $dest"; continue; }
      printf '%s  %s  %s %s  файлов %s, всего записей %s\n' "$(sed -n 1p <<<"$sum")" "$dest" "$type" "$source" \
        "$(sed -n 2p <<<"$sum" | tr -d ' ')" "$(sed -n 3p <<<"$sum" | tr -d ' ')"
    done
} > "$OUT/data.txt"
grep -q 'ОШИБКА' "$OUT/data.txt" && fail 'хранилище backend не читается'
[[ -s "$OUT/data.txt" ]] || fail 'у контейнера backend нет хранилищ /data/*'

# 4. Контейнер backend.
docker inspect "$BACKEND" | python3 -c '
import hashlib, json, sys
c = json.load(sys.stdin)[0]
cfg, host, state = c["Config"], c["HostConfig"], c["State"]
labels = cfg.get("Labels") or {}
env = sorted(e for e in (cfg.get("Env") or []) if not e.startswith("HOSTNAME="))
routes = sorted(f"{k}={v}" for k, v in labels.items() if k.startswith("traefik."))
print("имя:", c["Name"].lstrip("/"))
print("проект compose:", labels.get("com.docker.compose.project"), "| файлы:", labels.get("com.docker.compose.project.config_files"))
print("образ:", cfg.get("Image"), c.get("Image"))
print("коммит образа:", labels.get("org.opencontainers.image.revision"))
print("состояние:", state.get("Status"), "| здоровье:", (state.get("Health") or {}).get("Status"))
print("окружение: ключей", len(env), "сумма", hashlib.sha256("\n".join(env).encode()).hexdigest())
print("метки маршрутов: число", len(routes), "сумма", hashlib.sha256("\n".join(routes).encode()).hexdigest())
print("перезапуск:", (host.get("RestartPolicy") or {}).get("Name"), "| корень только для чтения:", host.get("ReadonlyRootfs"))
for m in sorted(c.get("Mounts") or [], key=lambda m: m.get("Destination", "")):
    print("монтирование:", m.get("Type"), m.get("Name") or m.get("Source"), "->", m.get("Destination"))
for name, n in sorted((c.get("NetworkSettings", {}).get("Networks") or {}).items()):
    print("сеть:", name, sorted(a for a in (n.get("Aliases") or []) if len(a) != 12))
' > "$OUT/backend.txt" || fail 'контейнер backend не разобран'
if [[ "$(docker inspect --format '{{.State.Running}}' "$BACKEND")" == true ]]; then
  docker exec "$BACKEND" node -e 'fetch("http://127.0.0.1:"+(process.env.PORT||3000)+"/health/ready",{signal:AbortSignal.timeout(8000)}).then(r=>r.json()).then(j=>console.log("готовность:",j.status,"| коммит:",j.deployment&&j.deployment.gitCommitSha,"|",Object.entries(j.checks||{}).map(([k,v])=>k+"="+v.status).join(",")),()=>console.log("готовность: нет ответа"))' \
    </dev/null >> "$OUT/backend.txt" 2>/dev/null || echo 'готовность: не прочитана' >> "$OUT/backend.txt"
else
  echo 'готовность: контейнер не работает' >> "$OUT/backend.txt"
fi

printf 'Снимок: %s (проект %s, backend %s, таблиц %s, миграций %s)\n' "$OUT" "$PROJECT" \
  "$(sed -n 's/^имя: //p' "$OUT/backend.txt")" "$(wc -l < "$OUT/db-rows.txt")" "$(grep -c '^migration ' "$OUT/db-schema.txt")"
