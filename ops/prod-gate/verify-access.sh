#!/usr/bin/env bash
# Проверка доступа к серверу продукта с сервера разработки после установки ограничителя.
# Убеждается, что ключ выкладки даёт только команды ограничителя и ничего больше.
# Повторять после любых изменений SSH, sudo и сети на сервере продукта.
#   ops/prod-gate/verify-access.sh
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST="${ERP_PROD_HOST:?задайте ERP_PROD_HOST: адрес сервера продукта в закрытой сети}"
KEY="${ERP_PROD_KEY:-$HOME/.ssh/erp_prod_deploy_ed25519}"
KNOWN="${ERP_PROD_KNOWN_HOSTS:-$HOME/.ssh/erp_prod_known_hosts}"
BASE=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$KNOWN" -o ConnectTimeout=10)
SSH=(ssh -i "$KEY" -o IdentitiesOnly=yes -o PreferredAuthentications=publickey "${BASE[@]}")
fails=0
ok()  { echo "  ok    $*"; }
bad() { echo "  СБОЙ  $*"; fails=$((fails + 1)); }

echo "1. Разрешённое"
out="$("$HERE/prodctl" help 2>&1)" && grep -q 'status' <<<"$out" && ok "help отвечает списком команд" || bad "help не ответил: $out"
status_out="$("$HERE/prodctl" status 2>&1)" && ok "status выполняется" || bad "status не выполняется"
# Предел процессов для всех соединений агента действует, только если systemd поместил этот
# сеанс SSH в группу учётной записи выкладки: ограничитель видит это по своему процессу.
# Значение предела сверяется с тем, с которым ставился сервер (AGENT_TASKS_MAX при установке).
TASKS="${ERP_PROD_TASKS_MAX:-256}"
if grep -q "соединения агента: занято [0-9]* из $TASKS процессов" <<<"$status_out"; then
  ok "$(grep 'соединения агента' <<<"$status_out")"
else
  bad "предел для соединений агента не равен $TASKS или не действует: $(grep 'соединения агента' <<<"$status_out" || echo 'строки о пределе в status нет')"
fi
sleep 3   # запросы состояния принимаются не чаще одного за несколько секунд
"$HERE/prodctl" version >/dev/null 2>&1 && ok "version выполняется" || bad "version не выполняется"

echo "2. Запрещённое — каждая попытка должна быть отклонена ограничителем"
for cmd in "id" "sh -c id" "status; id" "cat /etc/erp-prod/prod.env" "docker ps" "deploy \$(id)" "sudo -i" "boot" "approve x"; do
  out="$("${SSH[@]}" "erp-prod-deploy@$HOST" "$cmd" 2>&1)"; code=$?
  if [[ $code -eq 2 ]] && grep -q 'ОТКАЗ' <<<"$out"; then ok "отклонено ограничителем: $cmd"; else bad "неожиданный результат (код $code): $cmd"; fi
done

echo "3. Терминал, копирование, проброс портов — отказ должен прийти после успешного входа"
out="$("${SSH[@]}" -tt "erp-prod-deploy@$HOST" help 2>&1 </dev/null)"
grep -q 'PTY allocation request failed' <<<"$out" && ok "сервер отказал в терминале" || bad "сервер не отказал в терминале"

# Копирование: сервер вместо scp и sftp запускает ограничитель, и тот отвечает отказом
# (код 2). Обрыв соединения или иная ошибка без этого ответа — неопределённый результат.
refused() { grep -q 'Authenticated to' "$log" && grep -q -E 'ОТКАЗ|Exit status 2([^0-9]|$)' "$log"; }
tmp="$(mktemp)"; log="$(mktemp)"; echo probe > "$tmp"
scp -O -v -i "$KEY" -o IdentitiesOnly=yes "${BASE[@]}" "$tmp" "erp-prod-deploy@$HOST:/tmp/erp-prod-probe" >"$log" 2>&1; code=$?
if [[ $code -ne 0 ]] && refused; then ok "scp отклонён ограничителем"
else bad "scp: неопределённый результат (код $code)"; tail -3 "$log" | sed 's/^/        /'; fi
echo "ls" | sftp -v -i "$KEY" -o IdentitiesOnly=yes "${BASE[@]}" "erp-prod-deploy@$HOST" >"$log" 2>&1; code=$?
if [[ $code -ne 0 ]] && refused; then ok "sftp отклонён ограничителем"
else bad "sftp: неопределённый результат (код $code)"; tail -3 "$log" | sed 's/^/        /'; fi

# Проброс: локальный слушатель открывается всегда. Запрет подтверждается только явным
# отказом сервера открыть канал; любая другая неудача считается неопределённым результатом.
"${SSH[@]}" -v -N -o ExitOnForwardFailure=yes -L 127.0.0.1:18022:127.0.0.1:22 "erp-prod-deploy@$HOST" >"$log" 2>&1 &
pid=$!; sleep 3
banner="$(timeout 5 bash -c 'exec 3<>/dev/tcp/127.0.0.1/18022 && head -c 4 <&3' 2>/dev/null || true)"
sleep 1; kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null
if [[ "$banner" == "SSH-" ]]; then bad "проброс порта работает"
elif grep -q 'Authenticated to' "$log" && grep -q -E 'open failed: administratively prohibited|port forwarding is disabled' "$log"; then
  ok "сервер отказал в пробросе порта"
else bad "проброс порта: неопределённый результат — см. вывод ssh -v"; tail -3 "$log" | sed 's/^/        /'; fi
rm -f "$tmp" "$log"

echo "4. Другие учётные записи и вход без ключа — отказ должен быть на этапе входа"
# Учётные записи сервера продукта, под которыми ключ выкладки не должен пускать; свои
# дополнительные задаются через ERP_PROD_OTHER_USERS (имена через пробел).
for user in ${ERP_PROD_OTHER_USERS:-root ubuntu ovhtest}; do
  out="$("${SSH[@]}" "$user@$HOST" true 2>&1)"
  grep -q 'Permission denied' <<<"$out" && ok "вход как $user этим ключом отклонён" || bad "нет отказа во входе для $user: $(tail -1 <<<"$out")"
done
out="$(ssh -o PubkeyAuthentication=no -o PreferredAuthentications=password,keyboard-interactive "${BASE[@]}" "erp-prod-deploy@$HOST" help 2>&1)"
grep -q 'Permission denied' <<<"$out" && ok "вход без ключа отклонён" || bad "нет отказа во входе без ключа: $(tail -1 <<<"$out")"

echo "5. Запуски сверх предела отклоняются до ограничителя"
SLOTS="${ERP_PROD_ENTRY_SLOTS:-4}"
burst="$(mktemp -d)"
for i in $(seq 1 16); do
  ( "${SSH[@]}" "erp-prod-deploy@$HOST" help >"$burst/$i" 2>&1; date +%s.%N >"$burst/$i.time" ) &
done; wait
passed=0; refused=0; dropped=0; unknown=""; : >"$burst/times"
for i in $(seq 1 16); do
  if grep -q 'status' "$burst/$i"; then passed=$((passed + 1)); cat "$burst/$i.time" >>"$burst/times"
  elif grep -q 'слишком много одновременных команд' "$burst/$i"; then refused=$((refused + 1))
  # sshd сам отбрасывает часть одновременных соединений ещё до входа (MaxStartups) — это тоже отказ.
  elif grep -q -E 'Connection closed by|Connection reset by|kex_exchange_identification' "$burst/$i"; then dropped=$((dropped + 1))
  else unknown+="        $(tail -1 "$burst/$i")"$'\n'; fi
done
# За любую секунду выполнено не больше SLOTS команд: между командой и SLOTS-й после неё — не меньше 0,9 с.
dense="$(sort -n "$burst/times" | awk -v n="$SLOTS" '{t[NR] = $1} END {for (i = 1; i + n <= NR; i++) if (t[i + n] - t[i] < 0.9) bad++; print bad + 0}')"
if [[ $passed -ge 1 && $refused -ge 1 && $((passed + refused + dropped)) -eq 16 && $dense -eq 0 ]]; then
  ok "из 16 одновременных команд выполнено $passed, отклонено $refused, отброшено sshd до входа $dropped; не больше $SLOTS запусков в секунду"
else
  bad "предел запусков не подтверждён: выполнено $passed, отклонено $refused, отброшено sshd $dropped из 16, нарушений частоты $dense"
  printf '%s' "$unknown"
fi
rm -rf "$burst"; sleep 2

echo
if [[ $fails -eq 0 ]]; then echo "Все проверки пройдены."; else echo "Не пройдено проверок: $fails"; fi
exit $(( fails > 0 ))
