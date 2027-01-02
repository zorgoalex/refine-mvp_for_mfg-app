#!/usr/bin/env bash
# Проверки владельца вокруг пересоздания backend. Запускаются на сервере продукта пользователем с
# доступом к Docker (или от root). Читают базу и состояние контейнеров; значения настроек и строки
# журналов не печатают — только счётчики.
#
#   owner-checks.sh before  --project-dir <стек>      можно ли пересоздавать backend сейчас
#   owner-checks.sh after   --project-dir <стек> [--since <время UTC>]
#                                                     что осталось после пересоздания
#   owner-checks.sh requeue-orphans --project-dir <стек>
#                                                     вернуть в очередь события уведомлений, взятые
#                                                     прежним процессом backend (меняет базу)
#
# Общие ключи: --backend-container <имя> (иначе контейнер службы backend находится сам: под
# ограничителем — вне проекта стека, иначе — в проекте стека), --project <проект compose стека>.
#
# Коды: 0 — можно / замечаний нет; 1 — сейчас нельзя / есть что разобрать; 2 — проверить не удалось.
#
# before: пересоздание backend обрывает отправку WhatsApp, которая идёт в эту секунду, и повтора
# не будет; новый процесс отменяет очередь уведомлений прежнего. Поэтому выкладка через
# ограничитель (deploy, restart, повторная выкладка ради настроек) начинается, только когда
# before вернул 0. Окна без пересоздания проверяет сам ограничитель.
set -uo pipefail

MODE="${1:-}"
[[ $# -gt 0 ]] && shift
PROJECT_DIR=""
PROJECT=""
BACKEND=""
SINCE=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --project-dir) PROJECT_DIR="${2:?}"; shift 2 ;;
    --project) PROJECT="${2:?}"; shift 2 ;;
    --backend-container) BACKEND="${2:?}"; shift 2 ;;
    --since) SINCE="${2:?}"; shift 2 ;;
    *) printf 'неизвестный аргумент: %s\n' "$1" >&2; exit 2 ;;
  esac
done
case "$MODE" in before|after|requeue-orphans) ;; *) sed -n '2,20p' "$0" >&2; exit 2 ;; esac
[[ -n "$PROJECT_DIR" && -d "$PROJECT_DIR" ]] || { echo 'укажите --project-dir: каталог стека' >&2; exit 2; }
PROJECT_DIR="$(cd "$PROJECT_DIR" && pwd)"
command -v docker >/dev/null || { echo 'не найден docker' >&2; exit 2; }
docker ps >/dev/null 2>&1 || { echo 'нет доступа к Docker' >&2; exit 2; }

cannot() { printf 'НЕ ПРОВЕРЕНО: %s\n' "$*"; exit 2; }

# Контейнеры стека находятся по меткам compose этого каталога, а не по именам.
stack_container() {
  local service="$1" ids
  ids="$(docker ps --filter "label=com.docker.compose.project.working_dir=$PROJECT_DIR" \
    --filter "label=com.docker.compose.service=$service" ${PROJECT:+--filter "label=com.docker.compose.project=$PROJECT"} \
    --format '{{.ID}}')" || return 1
  [[ "$(wc -w <<<"$ids")" == 1 ]] || return 1
  printf '%s' "$ids"
}

POSTGRES="$(stack_container postgresdb)" || cannot "работающий контейнер postgresdb стека $PROJECT_DIR не найден однозначно"
[[ -n "$PROJECT" ]] || PROJECT="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "$POSTGRES")"

find_backend() {
  local rows stack=() other=() id project
  rows="$(docker ps --filter label=com.docker.compose.service=backend \
    --format '{{.ID}} {{.Label "com.docker.compose.project"}}')" || return 1
  while read -r id project; do
    [[ -n "$id" ]] || continue
    if [[ "$project" == "$PROJECT" ]]; then stack+=("$id"); else other+=("$id"); fi
  done <<<"$rows"
  if [[ "${#stack[@]}" -gt 0 && "${#other[@]}" -gt 0 ]]; then
    echo "ДВА backend: в проекте стека $PROJECT и вне его. Один из них лишний — остановите и удалите его." >&2
    return 2
  fi
  if [[ "${#stack[@]}" -eq 1 ]]; then printf '%s' "${stack[0]}"; return 0; fi
  if [[ "${#other[@]}" -eq 1 ]]; then printf '%s' "${other[0]}"; return 0; fi
  return 1
}

if [[ -z "$BACKEND" ]]; then
  BACKEND="$(find_backend)"; rc=$?
  [[ "$rc" != 2 ]] || exit 1
  [[ "$rc" == 0 && -n "$BACKEND" ]] || cannot 'работающий контейнер backend не найден однозначно; назовите его: --backend-container'
fi
BACKEND_NAME="$(docker inspect --format '{{.Name}}' "$BACKEND" 2>/dev/null | sed 's#^/##')" || cannot "контейнер $BACKEND не читается"
[[ "$(docker inspect --format '{{.State.Running}}' "$BACKEND" 2>/dev/null)" == true ]] || cannot "контейнер backend $BACKEND_NAME не работает"

sql() {
  docker exec -i "$POSTGRES" sh -c 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At'
}

backend_started() {
  local t
  t="$(docker inspect "$BACKEND" --format '{{.State.StartedAt}}')" || return 1
  [[ "$t" =~ ^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2})(\.([0-9]{1,6})[0-9]*)?Z$ ]] || return 1
  echo "${BASH_REMATCH[1]}.${BASH_REMATCH[3]:-0}Z"
}

backend_flag() {   # значение одной несекретной настройки работающего backend
  docker exec "$BACKEND" sh -c "printf %s \"\${$1:-}\"" </dev/null
}

log_count() {      # сколько строк журнала backend за срок содержат текст; сами строки не выводятся
  local since="$1" needle="$2" out
  out="$(docker logs --since "$since" "$BACKEND" 2>&1)" || return 1
  grep -c -F -- "$needle" <<<"$out" || true
}

worker_alive() {   # yes | no | unknown
  local id st hb
  id="$(docker ps -a --filter "label=com.docker.compose.project.working_dir=$PROJECT_DIR" \
    --filter label=com.docker.compose.service=cnc-telegram-worker --format '{{.ID}}')" || { echo unknown; return; }
  if [[ -z "$id" ]]; then st=absent; else st="$(docker inspect "$id" --format '{{.State.Running}}' 2>/dev/null)" || st=unknown; fi
  hb="$(sql <<'SQL' | tail -1
SET default_transaction_read_only = on;
SELECT coalesce(bool_or(heartbeat_at > now() - interval '3 minutes'), false) FROM cnc_telegram_worker_session_leases;
SQL
)" || hb=error
  case "$st/$hb" in
    true/t) echo yes ;;
    false/t|false/f|absent/t|absent/f|true/f) echo no ;;
    *) echo unknown ;;
  esac
}

# Семь счётчиков через «/»: WhatsApp — заказы, рассылки, сводка дня, автоответы, уведомления, рассылки по
# расписанию в ближайшие 5 минут; последний — уведомления Telegram (если их шлёт сам backend).
send_queues() {
  local tg
  tg="$(backend_flag BACKEND_ENABLE_TELEGRAM_NOTIFICATIONS)/$(backend_flag BACKEND_TELEGRAM_NOTIFICATION_RELAY_OWNER)" || return 1
  [[ "$tg" == true/in_process ]] && tg=true || tg=false
  sql <<SQL | tail -1
SET default_transaction_read_only = on;
SELECT concat_ws('/',
 (SELECT count(*) FROM whatsapp_order_sends WHERE state = 'sending'
     OR (state = 'queued' AND next_attempt_at <= now() + interval '3 minutes')),
 (SELECT count(*) FROM whatsapp_broadcast_messages m JOIN whatsapp_broadcast_runs r USING (run_id) WHERE m.state = 'sending'
     OR (m.state = 'pending' AND r.state IN ('queued','sending') AND m.next_attempt_at <= now() + interval '3 minutes'
         AND (m.expires_at IS NULL OR m.expires_at > now())))
  + (SELECT count(*) FROM whatsapp_broadcast_runs WHERE state = 'preparing' AND updated_at > now() - interval '1 hour'),
 (SELECT count(*) FROM whatsapp_daily_digest_pages p JOIN whatsapp_daily_digest_runs r USING (run_id) WHERE p.state = 'sending'
     OR (p.state = 'pending' AND r.state IN ('queued','sending') AND p.next_attempt_at <= now() + interval '3 minutes'
         AND (p.expires_at IS NULL OR p.expires_at > now()))),
 (SELECT count(*) FROM whatsapp_delivery_jobs WHERE state = 'processing'
     OR (state IN ('pending','retry_wait') AND next_attempt_at <= now() + interval '3 minutes')),
 (SELECT count(*) FROM whatsapp_notification_deliveries WHERE state = 'sending'
     OR (state = 'queued' AND (expires_at IS NULL OR expires_at > now()))),
 (SELECT count(*) FROM whatsapp_broadcasts b CROSS JOIN (SELECT now() AT TIME ZONE INTERVAL '+05:00' AS t) l
   LEFT JOIN whatsapp_broadcast_schedules s ON s.broadcast_id = b.broadcast_id AND s.business_date = l.t::date AND s.generation = b.schedule_generation
  WHERE b.enabled AND b.archived_at IS NULL AND b.group_chat_id IS NOT NULL AND extract(isodow FROM l.t)::int = ANY (b.weekdays::int[])
    AND NOT EXISTS (SELECT 1 FROM whatsapp_broadcast_runs r WHERE r.broadcast_id = b.broadcast_id AND r.business_date = l.t::date AND r.kind = 'auto' AND r.superseded_at IS NULL)
    AND CASE WHEN s.broadcast_id IS NOT NULL THEN s.scheduled_at BETWEEN now() - interval '2 minutes' AND now() + interval '5 minutes'
             ELSE l.t BETWEEN l.t::date + b.send_time - interval '5 minutes'
                          AND l.t::date + b.send_time + make_interval(mins => b.send_window_minutes + 2) END)
  + (SELECT count(*) FROM whatsapp_daily_digest_settings d CROSS JOIN (SELECT now() AT TIME ZONE INTERVAL '+05:00' AS t) l
   LEFT JOIN whatsapp_daily_digest_schedules s ON s.business_date = l.t::date
  WHERE d.enabled AND NOT EXISTS (SELECT 1 FROM whatsapp_daily_digest_runs r WHERE r.kind = 'auto' AND r.business_date = l.t::date)
    AND CASE WHEN s.business_date IS NOT NULL THEN s.scheduled_at BETWEEN now() - interval '2 minutes' AND now() + interval '5 minutes'
             ELSE l.t BETWEEN l.t::date + d.send_time - interval '5 minutes'
                          AND l.t::date + d.send_time + make_interval(mins => coalesce(d.send_window_minutes, 0) + 2) END),
 (SELECT count(*) FROM notification_channel_deliveries WHERE channel = 'telegram' AND $tg AND (status = 'processing'
     OR (status = 'pending' AND next_attempt_at <= now() + interval '3 minutes' AND updated_at > now() - interval '1 day'))));
SQL
}

telegram_send_queue() {
  sql <<'SQL' | tail -1
SET default_transaction_read_only = on;
SELECT count(*) FROM cnc_manual_svg_telegram_send_requests
 WHERE status = 'processing' OR (status = 'pending' AND updated_at > now() - interval '1 day');
SQL
}

STARTED="$(backend_started)" || cannot "время запуска контейнера $BACKEND_NAME не читается"
printf 'backend: %s, запущен %s\n' "$BACKEND_NAME" "$STARTED"

case "$MODE" in
before)
  q="$(send_queues)" && [[ "$q" =~ ^[0-9]+(/[0-9]+){6}$ ]] || cannot 'очереди отправок не читаются'
  if [[ "$q" != 0/0/0/0/0/0/0 ]]; then
    echo "НЕЛЬЗЯ: отправки ждут или идут (WhatsApp заказы/рассылки/сводка/автоответы/уведомления/по расписанию, уведомления Telegram: $q). Повторите через минуту."
    exit 1
  fi
  echo 'WhatsApp и уведомления Telegram: отправок нет'
  alive="$(worker_alive)"
  [[ "$alive" != unknown ]] || cannot 'состояние воркера чата CNC не читается'
  if [[ "$alive" == no ]]; then
    echo 'Telegram (SVG в чат): воркер не работает — оборвать нечего'
  else
    t="$(telegram_send_queue)" && [[ "$t" =~ ^[0-9]+$ ]] || cannot 'очередь отправок SVG в Telegram не читается'
    if [[ "$t" != 0 ]]; then
      echo "НЕЛЬЗЯ: отправки SVG в Telegram ждут или идут ($t). Повторите через минуту."
      exit 1
    fi
    echo 'Telegram (SVG в чат): отправок нет'
  fi
  p="$(sql <<'SQL' | tail -1
SET default_transaction_read_only = on;
SELECT count(*) FROM outbox_events WHERE status = 'processing';
SQL
)" && [[ "$p" =~ ^[0-9]+$ ]] || cannot 'очередь событий уведомлений не читается'
  echo "события уведомлений в обработке: $p (после пересоздания такие станут осиротевшими — их вернёт requeue-orphans)"
  echo 'МОЖНО: пересоздавать backend сейчас'
  exit 0
  ;;

requeue-orphans)
  sql <<SQL || cannot 'запрос не выполнен; база не изменена'
BEGIN;
SELECT 'возвращается: '||outbox_event_id||' '||event_type||' попыток='||attempts||' взято='||locked_at
  FROM outbox_events WHERE status = 'processing' AND locked_at < '$STARTED'::timestamptz ORDER BY locked_at LIMIT 20;
UPDATE outbox_events
   SET status = 'pending', locked_at = NULL, locked_by = NULL, next_attempt_at = now()
 WHERE status = 'processing' AND locked_at < '$STARTED'::timestamptz;
SELECT 'осиротевших осталось: '||count(*) FROM outbox_events WHERE status = 'processing' AND locked_at < '$STARTED'::timestamptz;
COMMIT;
SQL
  exit 0
  ;;

after)
  SINCE="${SINCE:-$STARTED}"
  [[ "$SINCE" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$ ]] || cannot '--since: время вида 2027-01-02T10:15:00Z'
  attention=0
  out="$(sql <<SQL
SET default_transaction_read_only = on;
SELECT 'outbox '||count(*) FILTER (WHERE status = 'processing')
     ||' '||count(*) FILTER (WHERE status = 'processing' AND locked_at < '$STARTED'::timestamptz)
     ||' '||count(*) FILTER (WHERE status = 'processing' AND locked_at < now() - interval '10 minutes')
  FROM outbox_events;
WITH w AS (
  SELECT state, updated_at, send_started_at AS started_at FROM whatsapp_order_sends
  UNION ALL SELECT state, updated_at, send_started_at FROM whatsapp_broadcast_messages
  UNION ALL SELECT state, updated_at, send_started_at FROM whatsapp_daily_digest_pages
  UNION ALL SELECT CASE WHEN state = 'failed' AND error_code = 'MAX_ATTEMPTS' THEN 'unknown' ELSE state END,
                   updated_at, coalesce(send_started_at, locked_at) FROM whatsapp_delivery_jobs
  UNION ALL SELECT CASE WHEN state = 'cancelled' AND reason = 'delivery_gap' THEN 'unknown' ELSE state END,
                   updated_at, intent_at FROM whatsapp_notification_deliveries
  UNION ALL SELECT CASE WHEN reason = 'MISSED_WINDOW' THEN 'unknown' ELSE state END, created_at, NULL
              FROM whatsapp_broadcast_runs WHERE kind = 'auto' AND state = 'skipped'
  UNION ALL SELECT CASE WHEN last_error_code = 'TELEGRAM_PRE_SEND_RETRY_EXHAUSTED' THEN 'unknown' ELSE status END,
                   updated_at, locked_at FROM notification_channel_deliveries WHERE channel = 'telegram')
SELECT 'sends '||count(*) FILTER (WHERE state = 'unknown' AND updated_at >= '$SINCE'::timestamptz)
     ||' '||count(*) FILTER (WHERE state IN ('sending','processing') AND started_at < '$STARTED'::timestamptz)
  FROM w;
SELECT 'svg '||count(*) FILTER (WHERE status = 'failed' AND updated_at >= '$SINCE'::timestamptz)
     ||' '||count(*) FILTER (WHERE status = 'unknown' AND updated_at >= '$SINCE'::timestamptz)
     ||' '||count(*) FILTER (WHERE status = 'processing' AND (claimed_at < '$STARTED'::timestamptz OR claimed_at < now() - interval '15 minutes'))
  FROM cnc_manual_svg_telegram_send_requests;
SELECT 'bitrix '||count(*) FILTER (WHERE status = 'failed')||' '||count(*) FILTER (WHERE status = 'pending' AND next_attempt_at <= now())
     ||' '||count(*) FILTER (WHERE status = 'processing' AND locked_at < '$STARTED'::timestamptz)
  FROM crm_sync_outbox;
SELECT 'worker '||count(*) FROM cnc_telegram_worker_session_leases
 WHERE expires_at > now() AND can_send_manual_svg_uploads AND heartbeat_at > '$STARTED'::timestamptz;
SELECT 'listen '||count(*) FROM pg_stat_activity WHERE query = 'LISTEN erp_user_notifications';
SQL
)" || cannot 'база не читается'
  read -r _ o_total o_orphan o_old <<<"$(grep '^outbox ' <<<"$out")"
  read -r _ s_unknown s_cut <<<"$(grep '^sends ' <<<"$out")"
  read -r _ v_failed v_unknown v_cut <<<"$(grep '^svg ' <<<"$out")"
  read -r _ b_failed b_due b_cut <<<"$(grep '^bitrix ' <<<"$out")"
  read -r _ w_sessions <<<"$(grep '^worker ' <<<"$out")"
  read -r _ listen <<<"$(grep '^listen ' <<<"$out")"

  echo "события уведомлений: в обработке $o_total, осиротевших (взяты до запуска backend) $o_orphan, старше 10 минут $o_old"
  if [[ "$o_orphan" != 0 ]]; then attention=1; echo '  -> вернуть в очередь: owner-checks.sh requeue-orphans'; fi
  if [[ "$o_orphan" == 0 && "$o_old" != 0 ]]; then attention=1; echo '  -> СТОП: событие в обработке дольше 10 минут при живом backend'; fi

  echo "отправки WhatsApp и уведомления Telegram с $SINCE: неизвестный исход $s_unknown, оборвано пересозданием $s_cut"
  [[ "$s_unknown" == 0 && "$s_cut" == 0 ]] || attention=1
  echo "отправки SVG в Telegram с $SINCE: неудач $v_failed, неизвестный исход $v_unknown, оборвано $v_cut"
  [[ "$v_failed" == 0 && "$v_unknown" == 0 && "$v_cut" == 0 ]] || attention=1

  relay="$(backend_flag BACKEND_ENABLE_BITRIX24_SYNC)/$(backend_flag BACKEND_BITRIX24_SYNC_RELAY_OWNER)/$(backend_flag BACKEND_BITRIX24_SYNC_DRY_RUN)" \
    || cannot 'настройки Bitrix в контейнере не читаются'
  ticks="$(log_count 5m crm_sync_relay_batch_finished)" && broken="$(log_count 5m crm_sync_scheduler_tick_failed)" \
    || cannot 'журнал backend не читается'
  echo "Bitrix24: режим $relay; проходов за 5 минут $ticks, сбоев прохода $broken; очередь: ошибок $b_failed, к отправке $b_due, оборвано $b_cut"
  [[ "$broken" == 0 && "$b_cut" == 0 ]] || attention=1

  alive="$(worker_alive)"
  echo "воркер чата CNC: работает — $alive; сессий, обновлённых после запуска backend: $w_sessions (после пересоздания backend воркер возвращается за 4–5 минут)"
  [[ "$alive" != yes || "$w_sessions" != 0 ]] || attention=1

  health="$(docker exec "$BACKEND" node -e '
    const ports = { api: process.env.PORT || 3000, onec: process.env.BACKEND_ENABLE_ONEC_AGENT === "true" ? (process.env.ONEC_AGENT_PORT || 3001) : "",
      agents: process.env.BACKEND_ENABLE_BAZIS_SAW_ORDERS === "true" || process.env.BACKEND_ENABLE_LABEL_PRINT_TRACKING === "true" ? (process.env.BAZIS_AGENT_PORT || 3002) : "",
      reader: process.env.BACKEND_ENABLE_DB_READER_HTTP === "true" ? (process.env.DB_READER_PORT || 3004) : "" };
    const probe = (p, path) => fetch("http://127.0.0.1:" + p + path, { signal: AbortSignal.timeout(8000) }).then(r => r.status, () => "нет ответа");
    (async () => {
      const ready = await fetch("http://127.0.0.1:" + ports.api + "/health/ready", { signal: AbortSignal.timeout(8000) }).then(r => r.json(), () => null);
      const parts = ["готовность: " + (ready ? ready.status + " (" + Object.entries(ready.checks || {}).map(([k, v]) => k + "=" + v.status).join(", ") + ")" : "нет ответа")];
      for (const [name, port] of Object.entries(ports)) if (name !== "api") parts.push(name + (port ? " :" + port + " -> " + await probe(port, "/") : " выключен"));
      console.log(parts.join("; "));
    })();' </dev/null 2>/dev/null)" || cannot 'backend не отвечает на запрос изнутри контейнера'
  echo "backend изнутри: $health"
  grep -q 'готовность: ready' <<<"$health" || attention=1
  ! grep -q 'нет ответа' <<<"$health" || attention=1

  stream="$(backend_flag BACKEND_NOTIFICATION_STREAM_ENABLED)"
  echo "поток уведомлений: включён — ${stream:-нет}; подключений LISTEN: $listen"
  [[ "$stream" != true || "$listen" == 1 ]] || attention=1

  errors="$(log_count "$STARTED" 'UnknownDependencies')" && nest="$(log_count "$STARTED" 'Nest can')" || cannot 'журнал backend не читается'
  echo "журнал с запуска: ошибок внедрения зависимостей $((errors + nest))"
  [[ "$((errors + nest))" == 0 ]] || attention=1

  if [[ "$attention" == 0 ]]; then echo 'ИТОГ: замечаний нет'; exit 0; fi
  echo 'ИТОГ: есть что разобрать (см. строки выше)'
  exit 1
  ;;
esac
