#!/usr/bin/env bash
# Выкладка одобренной версии backend ERP на сервер продукта и внешняя проверка.
# Запускается на сервере разработки:
#   ERP_PROD_HOST=… ERP_PROD_BACKEND_URL=https://… ops/prod-gate/backend/prod-deploy.sh <версия> <commit>
# Порядок: pull (в любое время) → deploy → status → /health/ready снаружи: готовность и тот же commit.
# Если ограничитель принял версию, а внешняя проверка не прошла, — rollback и код 3.
# Окна без пересоздания backend проверяет сервер; здесь только раннее предупреждение.
# Коды: 0 — выложено и проверено; 1 — ограничитель отказал (прежняя версия осталась или возвращена);
# 3 — внешняя проверка не прошла, выполнен rollback; 4 — rollback не выполнен: нужен владелец;
# 5 — внешняя проверка не прошла после повторной выкладки той же версии (новые настройки):
# rollback не делается, настройки возвращает владелец.
set -uo pipefail
[[ $# -eq 2 ]] || { echo "usage: prod-deploy.sh <версия> <полный хэш коммита>" >&2; exit 64; }
VERSION="$1"; COMMIT="$2"
[[ "$VERSION" =~ ^[0-9A-Za-z][0-9A-Za-z._-]{0,62}$ ]] || { echo "недопустимое имя версии" >&2; exit 64; }
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || { echo "commit — полный хэш коммита версии" >&2; exit 64; }
URL="${ERP_PROD_BACKEND_URL:?задайте ERP_PROD_BACKEND_URL: внешний адрес backend, например https://api.example}"
[[ "$URL" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || { echo "ERP_PROD_BACKEND_URL — https://узел без пути" >&2; exit 64; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PRODCTL="${ERP_PROD_PRODCTL:-$HERE/../prodctl}"
WAIT_SECONDS="${ERP_PROD_EXTERNAL_WAIT_SECONDS:-90}"

note() { printf '[%s UTC] %s\n' "$(date -u +%H:%M:%S)" "$*"; }

# Окна UTC без пересоздания backend: :00–:06 и :50–:56 каждого часа, 20:45–21:30, 23:35–00:20.
# Это только предупреждение: решает сервер по своему NO_RECREATE_WINDOWS_UTC.
# ERP_PROD_NOW_MINUTES — только для проверки самого скрипта.
window_warning() {
  local now="${ERP_PROD_NOW_MINUTES:-$((10#$(date -u +%H) * 60 + 10#$(date -u +%M)))}" soon start
  if (( now % 60 < 6 || now % 60 >= 50 || (now >= 1245 && now < 1290) || now >= 1415 || now < 20 )); then
    note "ПРЕДУПРЕЖДЕНИЕ: сейчас окно без пересоздания backend или промежуток между окнами — сервер откажет в deploy."
    return
  fi
  soon=$((50 - now % 60))
  for start in 1245 1415; do
    (( start > now && start - now < soon )) && soon=$((start - now))
  done
  if (( soon <= 6 )); then
    note "ПРЕДУПРЕЖДЕНИЕ: до окна без пересоздания backend ${soon} мин — сервер может отказать."
  fi
}

external_check() {
  local deadline=$((SECONDS + WAIT_SECONDS)) body
  while (( SECONDS < deadline )); do
    body="$(curl -fsS --max-time 10 "$URL/health/ready" 2>/dev/null || true)"
    if [[ -n "$body" ]] && python3 -c 'import json, sys
doc = json.loads(sys.argv[1])
ok = doc.get("status") == "ready" and (doc.get("deployment") or {}).get("gitCommitSha") == sys.argv[2]
sys.exit(0 if ok else 1)' "$body" "$COMMIT" 2>/dev/null; then
      return 0
    fi
    sleep 5
  done
  return 1
}

window_warning
note "pull $VERSION"
"$PRODCTL" pull "$VERSION" || { note "pull не удался — выкладка не начата"; exit 1; }
note "deploy $VERSION"
# Ответ сервера несёт идентификатор выкладки и признак повторной выкладки рабочей версии: оба
# определены сервером под его блокировкой в момент самой выкладки, а не отдельным чтением.
DEPLOY_OUT="$("$PRODCTL" deploy "$VERSION" 2>&1)"; DEPLOY_RC=$?
printf '%s\n' "$DEPLOY_OUT"
if (( DEPLOY_RC != 0 )); then
  note "ограничитель отказал или вернул прежнюю версию; состояние:"
  "$PRODCTL" status || true
  exit 1
fi
OP="$(printf '%s\n' "$DEPLOY_OUT" | grep -oE 'операция op-[0-9a-f]{12}' | tail -n 1 | cut -d' ' -f2)"
REDEPLOY=0
printf '%s\n' "$DEPLOY_OUT" | grep -q 'повторная выкладка рабочей версии' && REDEPLOY=1
"$PRODCTL" status || true
note "внешняя проверка $URL/health/ready: готовность и commit $COMMIT (до ${WAIT_SECONDS} с)"
if external_check; then
  note "ГОТОВО: версия $VERSION работает, commit совпадает."
  exit 0
fi
if (( REDEPLOY )); then
  # Прежняя версия — это другой выпуск с теми же новыми настройками: откат версии настройки не
  # вернёт и только сменит код. Настройки возвращает владелец (prod.env.prev), затем повтор.
  note "внешняя проверка НЕ прошла после повторной выкладки. Rollback не выполняется: нужен владелец."
  exit 5
fi
if [[ -z "$OP" ]]; then
  note "внешняя проверка НЕ прошла, а идентификатор выкладки в ответе сервера не найден. Rollback не выполняется: нужен владелец."
  exit 4
fi
note "внешняя проверка НЕ прошла — rollback $OP"
# Сервер выполнит откат, только если после этой выкладки не было другой (в том числе повторной
# выкладки той же версии другим сеансом) и она не была повторной выкладкой рабочей версии.
if "$PRODCTL" rollback "$OP"; then
  "$PRODCTL" status || true
  note "прежняя версия возвращена. Повторная выкладка — только новой версией. Сообщить владельцу."
  exit 3
fi
note "ROLLBACK НЕ ВЫПОЛНЕН (отказ сервера: была другая выкладка или ошибка) — нужен владелец сервера."
"$PRODCTL" status || true
exit 4
