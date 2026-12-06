#!/usr/bin/env bash
# Готовит настройки backend для ограничителя из действующих настроек стека.
# Запускает владелец на сервере продукта, от root:
#   sudo ops/prod-gate/backend/render-backend-env.sh --project-dir /путь/к/стеку [--check]
#   sudo ops/prod-gate/backend/render-backend-env.sh --project-dir /путь/к/стеку --publish-route
# Без --publish-route: пишет /etc/erp-prod/prod.env и заготовку маршрута Traefik (не действует).
# С --publish-route: заготовка становится действующим маршрутом — только когда работающий backend
# уже запущен с этими настройками. Значения настроек не печатаются.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$HERE/../../.." && pwd)"
PROJECT_DIR=""
COMMAND="render"
PASS=()
EXTRA=()

stop() { printf 'ОШИБКА: %s\n' "$*" >&2; exit 2; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project-dir) PROJECT_DIR="${2:?}"; PASS+=(--project-dir "$2"); shift 2 ;;
    --env-file|--compose-file) PASS+=("$1" "${2:?}"); shift 2 ;;
    --env-out|--route-staged|--route-live|--container) EXTRA+=("$1" "${2:?}"); shift 2 ;;
    --check) EXTRA+=(--check); shift ;;
    --publish-route) COMMAND="publish-route"; shift ;;
    *) stop "неизвестный аргумент: $1" ;;
  esac
done
[[ -n "$PROJECT_DIR" ]] || stop "укажите --project-dir: каталог стека с .env и docker-compose.yml"
PROJECT_DIR="$(cd "$PROJECT_DIR" && pwd)"

# Итоговая конфигурация содержит секреты: только в переменной и в канале, не в файле и не на
# экране. Сообщения Compose об ошибке разбора могут содержать значение настройки — они гасятся.
CONFIG="$("$REPO_DIR/ops/deploy-stack.sh" --print-backend-config-json "${PASS[@]}" 2>/dev/null)" \
  || stop "не удалось получить итоговую конфигурацию стека (подробности намеренно скрыты: в них могут быть значения настроек; проверьте чистоту репозитория и файл настроек)"

printf '%s' "$CONFIG" | python3 "$HERE/backend_settings.py" "$COMMAND" --config - \
  --route-live "$PROJECT_DIR/data/traefik/dynamic/erp-backend-gate.yml" "${EXTRA[@]}"
