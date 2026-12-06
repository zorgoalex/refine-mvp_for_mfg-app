#!/usr/bin/env bash
# Сверяет настройки backend: действующие настройки стека, /etc/erp-prod/prod.env, работающий
# контейнер и — когда backend запускает ограничитель — действующий маршрут Traefik.
# Запускает владелец на сервере продукта, от root:
#   sudo ops/prod-gate/backend/verify-backend-env.sh --project-dir /путь/к/стеку [--container ИМЯ]
# Печатает только отпечатки и имена ключей. Код 0 — совпадает, 1 — расхождение, 2 — ошибка.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$HERE/../../.." && pwd)"
PROJECT_DIR=""
PASS=()
EXTRA=()

stop() { printf 'ОШИБКА: %s\n' "$*" >&2; exit 2; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project-dir) PROJECT_DIR="${2:?}"; PASS+=("$1" "$2"); shift 2 ;;
    --env-file|--compose-file) PASS+=("$1" "${2:?}"); shift 2 ;;
    --env-out|--route-live|--container) EXTRA+=("$1" "${2:?}"); shift 2 ;;
    --no-container|--require-file) EXTRA+=("$1"); shift ;;
    *) stop "неизвестный аргумент: $1" ;;
  esac
done
[[ -n "$PROJECT_DIR" ]] || stop "укажите --project-dir: каталог стека с .env и docker-compose.yml"
PROJECT_DIR="$(cd "$PROJECT_DIR" && pwd)"

# Сообщения Compose об ошибке разбора могут содержать значение настройки — они гасятся.
CONFIG="$("$REPO_DIR/ops/deploy-stack.sh" --print-backend-config-json "${PASS[@]}" 2>/dev/null)" \
  || stop "не удалось получить итоговую конфигурацию стека (подробности намеренно скрыты: в них могут быть значения настроек; проверьте чистоту репозитория и файл настроек)"

printf '%s' "$CONFIG" | python3 "$HERE/backend_settings.py" verify --config - \
  --route-live "$PROJECT_DIR/data/traefik/dynamic/erp-backend-gate.yml" "${EXTRA[@]}"
