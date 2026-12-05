#!/usr/bin/env bash
# Проверяет предел одновременных SSH-соединений по ключу выкладки на сервере продукта.
# Запускается на сервере разработки; соединения пустые (без команд) и в конце закрываются.
#   ops/prod-gate/probe-connections.sh
# Предел задаёт AGENT_TASKS_MAX при установке: это число процессов и потоков для всех сеансов
# учётной записи выкладки. Одно соединение занимает два процесса. Значение, с которым ставился
# сервер, передаётся в ERP_PROD_TASKS_MAX (по умолчанию 256).
#
# Что считается подтверждением, все пункты обязательны:
#   1. status называет предел, равный ожидаемому;
#   2. после открытия 16 пустых соединений сервер показывает на 32 занятых процесса больше —
#      пустые соединения считаются в той же группе, к которой относится предел;
#   3. при запросе соединений больше предела принято не больше предела и не намного меньше;
#   4. команды после измерения выполняются.
# Счётчик отказов группы (pids.events) печатается для сведения: в части ядер отказ
# учитывается в группе отдельного сеанса, а не в группе учётной записи, и здесь не виден.
# Что отказывал именно этот предел, подтверждается на сервере, пока соединения открыты
# (ERP_PROD_PROBE_HOLD): sudo erp-prod-sessions — все процессы в группе, занято под
# предел; и сообщением ядра: sudo dmesg | grep "fork rejected by pids controller".
set -uo pipefail
TASKS="${ERP_PROD_TASKS_MAX:-256}"
[[ "$TASKS" =~ ^[0-9]{2,4}$ ]] || { echo "ERP_PROD_TASKS_MAX должно быть числом" >&2; exit 64; }
LIMIT=$(( TASKS / 2 ))            # столько соединений помещается в предел
WANT=$(( LIMIT + 24 ))            # запрашиваем заведомо больше
FLOOR=$(( LIMIT - 24 ))           # меньше — отказы начались раньше расчётного предела
FIRST=16                          # соединений на шаге 2
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST="${ERP_PROD_HOST:?задайте ERP_PROD_HOST: адрес сервера продукта в закрытой сети}"
KEY="${ERP_PROD_KEY:-$HOME/.ssh/erp_prod_deploy_ed25519}"
KNOWN="${ERP_PROD_KNOWN_HOSTS:-$HOME/.ssh/erp_prod_known_hosts}"
[[ -f "$KNOWN" ]] || { echo "нет файла $KNOWN с ключом сервера продукта" >&2; exit 78; }
TARGET="erp-prod-deploy@$HOST"
fails=0
bad() { echo "СБОЙ: $*"; fails=$((fails + 1)); }

# Числа из строки status: занято, предел, отказов по пределу.
facts() {
  local out
  out="$("$HERE/prodctl" status 2>&1)" || return 1
  grep 'соединения агента: занято' <<<"$out" | grep -o '[0-9]\+' | head -3 | tr '\n' ' '
}
read -r USED0 MAX0 HITS0 < <(facts) || true
[[ -n "${HITS0:-}" ]] || { echo "СБОЙ: status не показал предел для соединений агента — измерять нечего"; exit 1; }
[[ "$MAX0" == "$TASKS" ]] || bad "предел на сервере $MAX0, ожидался $TASKS"

DIR="$(mktemp -d "$HOME/.ssh/probe.XXXXXX")"     # путь к сокету должен быть коротким
close_all() {
  for s in "$DIR"/*; do [[ -S "$s" ]] && ssh -S "$s" -O exit "$TARGET" >/dev/null 2>&1; done
  rm -rf "$DIR"
}
trap close_all EXIT
open() {   # open <с> <по>
  for i in $(seq "$1" "$2"); do
    ssh -M -S "$DIR/$i" -N -f -i "$KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes \
      -o UserKnownHostsFile="$KNOWN" -o ConnectTimeout=10 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 \
      "$TARGET" >/dev/null 2>&1
  done
}
alive() { local n=0 s; for s in "$DIR"/*; do [[ -S "$s" ]] && ssh -S "$s" -O check "$TARGET" >/dev/null 2>&1 && n=$((n + 1)); done; echo "$n"; }

open 1 "$FIRST"; sleep 3
read -r USED1 _ _ < <(facts) || true
if [[ -n "${USED1:-}" ]]; then
  DELTA=$(( USED1 - USED0 ))
  echo "шаг 2: открыто $FIRST соединений, держится $(alive); занято процессов было $USED0, стало $USED1 (прирост $DELTA)"
  (( DELTA >= 2 * FIRST - 2 && DELTA <= 2 * FIRST + 2 )) \
    || bad "прирост занятых процессов $DELTA вместо $((2 * FIRST)): пустые соединения не считаются в группе предела"
else
  bad "status при $FIRST открытых соединениях не ответил"
fi

open "$((FIRST + 1))" "$WANT"; sleep 12
KEPT="$(alive)"
echo "шаг 3: запрошено $WANT соединений при пределе $LIMIT; держится $KEPT"
# Пауза для владельца сервера: пока соединения открыты, он на сервере продукта выполняет
#   sudo erp-prod-sessions
# и сверяет: вне группы нет ни одного процесса, а процессов в группе вдвое больше, чем
# соединений здесь. Длительность паузы — ERP_PROD_PROBE_HOLD секунд (по умолчанию 0).
HOLD="${ERP_PROD_PROBE_HOLD:-0}"
if [[ "$HOLD" =~ ^[0-9]{1,4}$ ]] && (( HOLD > 0 )); then
  echo "пауза $HOLD с: на сервере продукта выполните  sudo erp-prod-sessions"
  echo "ожидается: вне группы 0, в группе $((KEPT * 2)) процессов (по два на соединение)"
  sleep "$HOLD"
  echo "после паузы держится $(alive) соединений"
fi
(( KEPT <= LIMIT )) || bad "принято больше предела — предел не действует"
(( KEPT >= FLOOR )) || bad "принято меньше $FLOOR — отказы начались раньше расчётного предела"

close_all; trap - EXIT
sleep 4
read -r USED2 _ HITS2 < <(facts) || true
if [[ -n "${HITS2:-}" ]]; then
  echo "для сведения: отказов по пределу в группе учётной записи было $HITS0, стало $HITS2; занято процессов $USED2"
else
  bad "status после измерения не ответил"
fi
sleep 3
if "$HERE/prodctl" help 2>&1 | grep -q 'status'; then echo "шаг 4: команды после измерения выполняются"
else bad "после измерения команда не выполняется"; fi

echo
if (( fails == 0 )); then echo "Предел соединений подтверждён."; else echo "Не подтверждено пунктов: $fails"; fi
exit $(( fails > 0 ))
