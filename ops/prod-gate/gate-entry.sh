#!/bin/sh
# Принудительная команда ключа выкладки. Аргументы не принимаются: ограничитель
# читает только SSH_ORIGINAL_COMMAND, который sudo пропускает по правилу sudoers.
#
# Число и частота запусков ограничены здесь, от имени пользователя выкладки, до
# запуска sudo и процесса root. Мест столько, сколько файлов в /etc/erp-prod/slots
# (файлы принадлежат root, для блокировки достаточно права чтения). Место занято,
# пока идёт команда, и не меньше секунды: одновременно выполняется не больше
# ENTRY_SLOTS команд, и за секунду запускается не больше ENTRY_SLOTS.
for slot in /etc/erp-prod/slots/*; do
  [ -f "$slot" ] && [ -r "$slot" ] || continue
  exec 9<"$slot"
  if /usr/bin/flock -n 9; then
    /bin/sleep 1 </dev/null >/dev/null 2>&1 &
    /usr/bin/sudo -n /usr/local/sbin/erp-prod-gate
    exit $?
  fi
  exec 9<&-
done
echo "ОТКАЗ: слишком много одновременных команд; повторите позже" >&2
exit 2
