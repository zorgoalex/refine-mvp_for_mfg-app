#!/usr/bin/env bash
# Настройка сервера продукта для ограниченной выкладки ERP.
# Запускает владелец сервера:
#   sudo DATA_MOUNT=/mnt/data DEV_IP=<адрес сервера разработки в Tailscale> bash bootstrap.sh
# Повторный запуск безопасен: файлы ограничителя обновляются, настройки, секреты
# и список одобренных версий не трогаются.
#
# Что делает: заводит отдельного пользователя без пароля, ставит ограничитель,
# разрешает этому пользователю запускать через sudo только его, ставит таймер,
# который поддерживает последнюю рабочую версию, и в самом конце, после
# самопроверки, прописывает один ключ с принудительной командой. Сетевой экран и
# настройки sshd не меняет. Каталог под точкой монтирования диска данных делает
# неизменяемым: без диска в нём ничего не создать.
# Все проверки выполняются до первого изменения на сервере. Файлы пишутся через
# временный файл и переименование, поэтому запись через чужую ссылку невозможна.
# При повторном запуске прежний доступ агента сначала отзывается целиком (ключ,
# право запуска, открытые соединения) и возвращается только после самопроверки.
#
# Параметры (переменные окружения):
#   DATA_MOUNT      обязательный: точка монтирования отдельного диска данных
#   DATA_DIR        каталог состояния продукта на этом диске (по умолчанию DATA_MOUNT/erp-prod)
#   DEV_IP          обязательный: адрес сервера разработки в сети Tailscale; ключ принимается
#                   только с него. Адрес в репозиторий не пишется: он задаётся при запуске
#   IMAGE_PREFIXES  реестры, из которых разрешено брать образы
#   WATCH_INTERVAL_SECONDS  как часто проверять, что рабочая версия запущена (по умолчанию 60)
#   ENTRY_SLOTS     сколько команд агента может выполняться одновременно (по умолчанию 4)
#   AGENT_TASKS_MAX сколько процессов и потоков могут занимать все соединения агента вместе
#                   (по умолчанию 256). Одно SSH-соединение занимает два процесса, поэтому это
#                   и предел числа одновременных соединений по ключу выкладки
set -euo pipefail
export LC_ALL=C

DEV_IP="${DEV_IP:-}"
DATA_MOUNT="${DATA_MOUNT:-}"
DATA_DIR="${DATA_DIR:-${DATA_MOUNT:+$DATA_MOUNT/erp-prod}}"
IMAGE_PREFIXES="${IMAGE_PREFIXES:-ghcr.io/zorgoalex/ docker.io/library/}"
WATCH_INTERVAL_SECONDS="${WATCH_INTERVAL_SECONDS:-60}"
ENTRY_SLOTS="${ENTRY_SLOTS:-4}"
AGENT_TASKS_MAX="${AGENT_TASKS_MAX:-256}"
DEPLOY_USER="erp-prod-deploy"
DEPLOY_HOME="/var/lib/erp-prod-deploy"
GATE="/usr/local/sbin/erp-prod-gate"
SUDO_RULE="(root) NOPASSWD: $GATE \"\""
UNIT="/etc/systemd/system/erp-prod-boot.service"
TIMER="/etc/systemd/system/erp-prod-boot.timer"
LOCK="/var/lib/erp-prod/lock"
LOAD_LOCK="/var/lib/erp-prod/load.lock"
ACCESS_LOCK="/var/lib/erp-prod/access.lock"
CLOSED="/etc/erp-prod/access-closed"
SLOTS="/etc/erp-prod/slots"
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Все каталоги, куда пишет установка и ограничитель, по всей цепочке доступны на запись только
# root. Поэтому журналы лежат в /var/lib/erp-prod/log, а не в /var/log: тот в Ubuntu открыт
# на запись группе syslog.
SYSTEM_DIRS=(/etc /etc/sudoers.d /etc/systemd/system /usr/local/sbin /usr/local/bin /usr/local/lib /var/lib /opt)
OUR_DIRS=(/etc/erp-prod /etc/erp-prod/docker /etc/erp-prod/slots /usr/local/lib/erp-prod /opt/erp-prod /opt/erp-prod/releases
          /var/lib/erp-prod /var/lib/erp-prod/incoming /var/lib/erp-prod/run /var/lib/erp-prod/log
          "$DEPLOY_HOME" "$DEPLOY_HOME/.ssh")
OUR_FILES=(/usr/local/lib/erp-prod/erp_prod_gate.py "$GATE" /usr/local/sbin/erp-prod-approve
           /usr/local/sbin/erp-prod-boot /usr/local/sbin/erp-prod-revoke-access
           /usr/local/sbin/erp-prod-sessions /usr/local/sbin/erp-prod-hold /etc/erp-prod/hold
           /usr/local/sbin/erp-prod-apply
           /usr/local/bin/erp-prod-gate-entry /etc/erp-prod/gate.conf /etc/erp-prod/prod.env
           /etc/erp-prod/approved-releases /etc/sudoers.d/erp-prod-gate "$UNIT" "$TIMER" "$LOCK"
           "$LOAD_LOCK" "$ACCESS_LOCK" "$CLOSED"
           "$DEPLOY_HOME/.ssh/authorized_keys")

fail() { echo "STOP: $*" >&2; exit 1; }
step() { echo "== $*"; }
# Настройка systemd для всех сеансов учётной записи выкладки: её соединения живут в
# user-<uid>.slice, и предел TasksMax этой группы ограничивает их число.
SLICE_CONF="50-erp-prod.conf"
slice_dir() { echo "/etc/systemd/system/user-$(id -u "$DEPLOY_USER").slice.d"; }
check_slice() {
  local d; d="$(slice_dir)"
  if [[ -e "$d" || -L "$d" ]]; then check_root_dir "$d"; fi
  check_dest_file "$d/$SLICE_CONF"
}

# Каталог: настоящий (не ссылка), принадлежит root, без записи для группы и остальных.
check_root_dir() {
  local p="$1" mode
  [[ -d "$p" && ! -L "$p" ]] || fail "$p — не обычный каталог"
  [[ "$(stat -c '%U' "$p")" == "root" ]] || fail "$p принадлежит не root — проверьте его вручную"
  mode="$(stat -c '%a' "$p")"
  (( (8#$mode & 8#022) == 0 )) || fail "$p доступен на запись группе или остальным"
}
# Файл назначения: либо отсутствует, либо обычный файл root. Ссылка — повод остановиться.
check_dest_file() {
  local p="$1"
  [[ -e "$p" || -L "$p" ]] || return 0
  [[ -f "$p" && ! -L "$p" ]] || fail "$p существует и это не обычный файл"
  [[ "$(stat -c '%U' "$p")" == "root" ]] || fail "$p принадлежит не root — проверьте его вручную"
}
# Запись файла без открытия существующего: временный файл рядом и переименование.
put_file() {   # put_file <источник> <назначение> <права> <группа>
  local tmp
  tmp="$(mktemp -p "$(dirname "$2")" ".$(basename "$2").XXXXXX")"
  cat "$1" > "$tmp"
  chown root:"$4" "$tmp" && chmod "$3" "$tmp"
  mv -T "$tmp" "$2"
}
# Правила sudo учётной записи, по одному на строку. Ошибка проверки отличается от отсутствия правил.
sudo_rules() {
  local out rc=0
  out="$(sudo -l -U "$DEPLOY_USER" 2>&1)" || rc=$?
  if grep -q 'is not allowed to run sudo' <<<"$out"; then return 0; fi
  [[ $rc -eq 0 ]] || fail "не удалось проверить правила sudo для $DEPLOY_USER: $(tail -1 <<<"$out")"
  sed -n 's/^[[:space:]]\+\((.*\)$/\1/p' <<<"$out"
}

# ── проверки, без изменений на сервере ─────────────────────────────────────
[[ $EUID -eq 0 ]] || fail "запустите через sudo"
[[ -n "$DEV_IP" ]] || fail "задайте DEV_IP — адрес сервера разработки в сети Tailscale (tailscale ip -4 на нём)"
[[ "$DEV_IP" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || fail "DEV_IP должен быть адресом IPv4"
[[ -n "$DATA_MOUNT" ]] || fail "задайте DATA_MOUNT — точку монтирования отдельного диска данных"
[[ "$WATCH_INTERVAL_SECONDS" =~ ^[0-9]{2,4}$ ]] && (( WATCH_INTERVAL_SECONDS >= 10 && WATCH_INTERVAL_SECONDS <= 3600 )) \
  || fail "WATCH_INTERVAL_SECONDS должно быть числом от 10 до 3600"
[[ "$ENTRY_SLOTS" =~ ^[0-9]{1,2}$ ]] && (( ENTRY_SLOTS >= 2 && ENTRY_SLOTS <= 16 )) \
  || fail "ENTRY_SLOTS должно быть числом от 2 до 16"
[[ "$AGENT_TASKS_MAX" =~ ^[0-9]{2,4}$ ]] && (( AGENT_TASKS_MAX >= 64 && AGENT_TASKS_MAX <= 4096 )) \
  || fail "AGENT_TASKS_MAX должно быть числом от 64 до 4096"
for f in erp_prod_gate.py gate approve boot hold apply revoke-access sessions gate-entry.sh deploy_key.pub; do
  [[ -f "$SRC/$f" ]] || fail "рядом со скриптом нет файла $f"
done
for c in docker python3 sudo visudo sshd getent useradd systemctl stat mountpoint findmnt unshare flock ss ps pgrep pkill chattr lsattr; do
  command -v "$c" >/dev/null 2>&1 || fail "не найдена команда $c"
done
docker compose version >/dev/null 2>&1 || fail "нет плагина docker compose"
[[ -S /run/docker.sock ]] || fail "нет сокета Docker /run/docker.sock"
[[ -x /usr/bin/flock && -x /usr/bin/sudo && -x /bin/sleep ]] || fail "нет /usr/bin/flock, /usr/bin/sudo или /bin/sleep"
[[ "$(wc -l < "$SRC/deploy_key.pub")" -eq 1 ]] || fail "в deploy_key.pub должна быть одна строка"
KEY="$(cat "$SRC/deploy_key.pub")"
[[ "$KEY" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ [A-Za-z0-9._@-]+)?$ ]] || fail "deploy_key.pub не похож на ключ ed25519"

# Настройки ограничителя проверяются тем же кодом, который будет их читать.
TMP_CONF="$(mktemp)"; TMP_SUDOERS="$(mktemp)"; TMP_UNIT="$(mktemp)"; TMP_TIMER="$(mktemp)"; TMP_EMPTY="$(mktemp)"
PEEK="$(mktemp -d)"
trap 'rm -f "$TMP_CONF" "$TMP_SUDOERS" "$TMP_UNIT" "$TMP_TIMER" "$TMP_EMPTY"; rmdir "$PEEK" 2>/dev/null || true' EXIT
printf '# Настройки ограничителя ERP. Формат: KEY=VALUE, файл не исполняется.\nPROJECT=erp-prod\nDATA_MOUNT=%s\nDATA_DIR=%s\nIMAGE_PREFIXES=%s\n' \
  "$DATA_MOUNT" "$DATA_DIR" "$IMAGE_PREFIXES" > "$TMP_CONF"
python3 -I - "$SRC" "$TMP_CONF" <<'PY' || fail "недопустимые DATA_MOUNT, DATA_DIR или IMAGE_PREFIXES"
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import erp_prod_gate as g
try:
    cfg = g.load_config(Path(sys.argv[2]))
    if not (cfg.data_mount and cfg.data_dir and cfg.image_prefixes):
        raise g.GateError("не заданы DATA_MOUNT, DATA_DIR или IMAGE_PREFIXES")
except g.GateError as exc:
    sys.exit(str(exc))
PY
# Существующие настройки не перезаписываются, поэтому они обязаны называть тот же диск,
# который здесь проверяется и защищается.
if [[ -f /etc/erp-prod/gate.conf && ! -L /etc/erp-prod/gate.conf ]]; then
  python3 -I - "$SRC" /etc/erp-prod/gate.conf "$DATA_MOUNT" "$DATA_DIR" <<'PY' || fail "в существующем /etc/erp-prod/gate.conf другие DATA_MOUNT или DATA_DIR — приведите файл или параметры к одному значению"
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import erp_prod_gate as g
try:
    cfg = g.load_config(Path(sys.argv[2]))
except g.GateError as exc:
    sys.exit(str(exc))
sys.exit(0 if (cfg.data_mount, cfg.data_dir) == (sys.argv[3], sys.argv[4]) else 1)
PY
fi
mountpoint -q "$DATA_MOUNT" || fail "диск данных $DATA_MOUNT не смонтирован (как подготовить диск — README.md, «Подготовка диска данных»)"
if [[ -e "$DATA_DIR" || -L "$DATA_DIR" ]]; then
  [[ -d "$DATA_DIR" && ! -L "$DATA_DIR" ]] || fail "$DATA_DIR существует и это не обычный каталог"
fi
[[ "$(stat -c '%d' "$(dirname "$DATA_DIR")")" == "$(stat -c '%d' "$DATA_MOUNT")" ]] \
  || fail "каталог для $DATA_DIR лежит не на диске $DATA_MOUNT"
# Под точкой монтирования на родительской файловой системе должно быть пусто: иначе при
# пропаже диска Docker подключил бы службам каталог системного диска. Смотрим туда через
# временное монтирование в отдельном пространстве имён; на сервере оно следов не оставляет.
PARENT_MNT="$(findmnt -n -o TARGET --target "$(dirname "$DATA_MOUNT")")" \
  || fail "не удалось определить файловую систему, на которой лежит точка монтирования $DATA_MOUNT"
UNDER_REL="${DATA_MOUNT#"${PARENT_MNT%/}"}"
LEFT="$(unshare -m sh -c 'mount --bind "$1" "$2" && ls -A "$2$3"' sh "$PARENT_MNT" "$PEEK" "$UNDER_REL")" \
  || fail "не удалось посмотреть каталог под точкой монтирования $DATA_MOUNT"
[[ -z "$LEFT" ]] || fail "под точкой монтирования $DATA_MOUNT на системном диске лежат файлы — уберите их:
$(head -3 <<<"$LEFT")"

# Имя проекта compose занято только ограничителем: по нему он находит контейнеры, которые
# останавливает и удаляет. Чужие контейнеры с тем же именем проекта — повод остановиться.
PROJECT_CONF="$TMP_CONF"
if [[ -f /etc/erp-prod/gate.conf && ! -L /etc/erp-prod/gate.conf ]]; then PROJECT_CONF=/etc/erp-prod/gate.conf; fi
GATE_FACTS="$(python3 -I -c 'import sys; from pathlib import Path; sys.path.insert(0, sys.argv[1]); import erp_prod_gate as g; c = g.load_config(Path(sys.argv[2])); print(c.project, c.boot_pass_seconds + c.stop_reserve_seconds + g.PASS_OVERHEAD_SECONDS)' "$SRC" "$PROJECT_CONF")" \
  || fail "настройки ограничителя не читаются новой версией — проверьте /etc/erp-prod/gate.conf"
read -r PROJECT PASS_LIMIT <<<"$GATE_FACTS"
# PASS_LIMIT — наибольшее время одного прохода таймера под общей блокировкой: бюджет прохода,
# резерв на аварийную остановку и запас. Столько же получает служба systemd: проход, который
# застрял (например, на записи на диск), она завершит, и блокировка освободится. Между
# проходами блокировка должна успеть побыть свободной.
SERVICE_TIMEOUT=$(( PASS_LIMIT - 5 ))
(( WATCH_INTERVAL_SECONDS >= PASS_LIMIT + 5 )) \
  || fail "WATCH_INTERVAL_SECONDS ($WATCH_INTERVAL_SECONDS) должен быть не меньше $((PASS_LIMIT + 5)): столько может занять один проход таймера"
FOREIGN="$(docker ps -a --filter "label=com.docker.compose.project=$PROJECT" \
  --format '{{.Names}} {{.Label "erp-prod.release"}}' | awk 'NF < 2 {print $1}' | head -5)" \
  || fail "не удалось получить список контейнеров Docker"
[[ -z "$FOREIGN" ]] || fail "на сервере есть контейнеры проекта compose «$PROJECT», запущенные не ограничителем — это имя должно быть занято только им:
$FOREIGN"

# Все пути назначения: системные каталоги — настоящие и принадлежат root; наши каталоги и
# файлы либо отсутствуют, либо настоящие и принадлежат root.
for d in "${SYSTEM_DIRS[@]}"; do check_root_dir "$d"; done
for d in "${OUR_DIRS[@]}"; do if [[ -e "$d" || -L "$d" ]]; then check_root_dir "$d"; fi; done
for f in "${OUR_FILES[@]}"; do check_dest_file "$f"; done
# Внутри наших каталогов не должно быть ни ссылок, ни чужих файлов: ограничитель и
# самопроверка пишут туда от root (журналы, состояние, описания версий).
for d in /etc/erp-prod /usr/local/lib/erp-prod /opt/erp-prod /var/lib/erp-prod "$DEPLOY_HOME"; do
  [[ -d "$d" ]] || continue
  STRANGE="$(find "$d" -xdev \( -type l -o ! -user root \) -print 2>/dev/null | head -5)"
  [[ -z "$STRANGE" ]] || fail "в $d есть ссылки или файлы не root — проверьте вручную:
$STRANGE"
done
for d in "$DEPLOY_HOME" "$DEPLOY_HOME/.ssh"; do
  [[ -d "$d" ]] || continue
  while IFS= read -r entry; do
    [[ "$d/$entry" == "$DEPLOY_HOME/.ssh" || "$d/$entry" == "$DEPLOY_HOME/.ssh/authorized_keys" ]] \
      || fail "в $d лишний файл: $entry"
  done < <(ls -A "$d")
done

# Учётная запись: если уже есть, она должна быть именно нашей и без других прав.
if id "$DEPLOY_USER" >/dev/null 2>&1; then
  [[ "$(getent passwd "$DEPLOY_USER" | cut -d: -f6)" == "$DEPLOY_HOME" ]] \
    || fail "пользователь $DEPLOY_USER уже есть, но с другим домашним каталогом — проверьте его вручную"
  [[ "$(id -nG "$DEPLOY_USER")" == "$DEPLOY_USER" ]] \
    || fail "пользователь $DEPLOY_USER входит в лишние группы: $(id -nG "$DEPLOY_USER")"
  [[ "$(getent passwd "$DEPLOY_USER" | cut -d: -f7)" == "/bin/sh" ]] \
    || fail "у пользователя $DEPLOY_USER оболочка не /bin/sh — проверьте его вручную"
  RULES="$(sudo_rules)"
  [[ -z "$RULES" || "$RULES" == "$SUDO_RULE" ]] || fail "у $DEPLOY_USER есть другие правила sudo:
$RULES"
  check_slice
fi

# Настройки sshd: ключи только из стандартного файла, без команд, сертификатов и
# принудительной команды сервера — для входа с адреса разработки и с любого другого.
SAFE_ENV='LANG|LANGUAGE|LC_\*|LC_[A-Z]+'
for addr in "$DEV_IP" 198.51.100.7; do
  SSHD_T="$(sshd -T -C "user=$DEPLOY_USER,host=localhost,addr=$addr" 2>/dev/null || true)"
  [[ -n "$SSHD_T" ]] || fail "не удалось прочитать действующие настройки sshd (sshd -T)"
  cfg() { awk -v k="$1" '$1==k {$1=""; sub(/^ /,""); print; exit}' <<<"$SSHD_T"; }
  [[ "$(cfg authorizedkeysfile)" == ".ssh/authorized_keys .ssh/authorized_keys2" \
     || "$(cfg authorizedkeysfile)" == ".ssh/authorized_keys" ]] \
    || fail "sshd читает ключи из нестандартного места: $(cfg authorizedkeysfile)"
  for key in authorizedkeyscommand trustedusercakeys authorizedprincipalsfile forcecommand; do
    [[ "$(cfg "$key")" == "none" ]] || fail "в sshd задан $key (адрес $addr)"
  done
  [[ "$(cfg pubkeyauthentication)" == "yes" ]] || fail "в sshd выключен вход по ключу"
  [[ "$(cfg permituserenvironment)" == "no" ]] || fail "в sshd включён PermitUserEnvironment"
  [[ "$(cfg strictmodes)" == "yes" ]] || fail "в sshd выключен StrictModes"
  [[ "$(cfg hostbasedauthentication)" == "no" ]] || fail "в sshd включён HostbasedAuthentication"
  # Переменные окружения клиента попадают в оболочку, которая запускает принудительную
  # команду: допустимы только языковые.
  ACCEPT_BAD="$(awk '$1 == "acceptenv" {for (i = 2; i <= NF; i++) print $i}' <<<"$SSHD_T" \
    | grep -v -x -E "$SAFE_ENV" || true)"
  [[ -z "$ACCEPT_BAD" ]] || fail "sshd принимает от клиента переменные окружения помимо LANG и LC_* (AcceptEnv, адрес $addr): $(tr '\n' ' ' <<<"$ACCEPT_BAD")"
done
# Те же правила не должны встречаться ни в одном файле настроек sshd, включая
# вложенные и условные блоки; подключение файлов из-за пределов /etc/ssh — повод остановиться.
SSHD_SOURCES=(/etc/ssh/sshd_config)
# Каталоги настроек — настоящие, не ссылки: иначе поиск ниже проверил бы не те файлы, что
# читает sshd, а время изменения считалось бы по ссылке, а не по каталогу.
[[ -d /etc/ssh && ! -L /etc/ssh ]] || fail "/etc/ssh — не обычный каталог"
[[ -f /etc/ssh/sshd_config && ! -L /etc/ssh/sshd_config ]] || fail "/etc/ssh/sshd_config — не обычный файл"
if [[ -e /etc/ssh/sshd_config.d || -L /etc/ssh/sshd_config.d ]]; then
  [[ -d /etc/ssh/sshd_config.d && ! -L /etc/ssh/sshd_config.d ]] \
    || fail "/etc/ssh/sshd_config.d — не обычный каталог: состав настроек sshd проверить нельзя"
  SSHD_SOURCES+=(/etc/ssh/sshd_config.d)
  LINKS="$(find /etc/ssh/sshd_config.d -mindepth 1 \( -type l -o -type d \) -print 2>/dev/null | head -5)"
  [[ -z "$LINKS" ]] || fail "в /etc/ssh/sshd_config.d есть ссылки или вложенные каталоги — проверьте вручную:
$LINKS"
fi
# OpenSSH принимает и «Директива значение», и «Директива=значение».
INCLUDES="$(grep -R -h -i -E '^[[:space:]]*Include([[:space:]]|=)' "${SSHD_SOURCES[@]}" 2>/dev/null \
  | grep -v -i -E '^[[:space:]]*Include[[:space:]]+(/etc/ssh/)?sshd_config\.d/\*\.conf[[:space:]]*$' || true)"
[[ -z "$INCLUDES" ]] || fail "sshd подключает дополнительные файлы настроек — проверьте их вручную:
$INCLUDES"
OVERRIDES="$(grep -R -H -i -E '^[[:space:]]*(AuthorizedKeysFile|AuthorizedKeysCommand|AuthorizedKeysCommandUser|TrustedUserCAKeys|AuthorizedPrincipalsFile|AuthorizedPrincipalsCommand|ForceCommand|PermitUserEnvironment|ChrootDirectory|SetEnv)([[:space:]]|=)' "${SSHD_SOURCES[@]}" 2>/dev/null \
  | grep -v -i -E ':[[:space:]]*AuthorizedKeysFile[[:space:]]+\.ssh/authorized_keys([[:space:]]+\.ssh/authorized_keys2)?[[:space:]]*$' || true)"
[[ -z "$OVERRIDES" ]] || fail "в настройках sshd есть правила об источниках ключей или командах — проверьте их вручную:
$OVERRIDES"
# То же для AcceptEnv в любом месте настроек, включая условные блоки Match.
ACCEPT_FILES="$(grep -R -h -i -E '^[[:space:]]*AcceptEnv([[:space:]]|=)' "${SSHD_SOURCES[@]}" 2>/dev/null \
  | sed -E 's/^[[:space:]]*[A-Za-z]+[[:space:]=]+//' | tr -s ' \t' '\n\n' | sed '/^$/d' | grep -v -x -E "$SAFE_ENV" || true)"
[[ -z "$ACCEPT_FILES" ]] || fail "в настройках sshd AcceptEnv разрешает переменные помимо LANG и LC_*: $(tr '\n' ' ' <<<"$ACCEPT_FILES")"
# Проверенные настройки должны быть настройками того sshd, который принимает соединения:
# он запущен без своих -f и -o и позже последнего изменения файлов настроек; на порту 22
# нет другого сервера.
LISTENERS="$(ps -eo pid=,args= | awk '$2 == "sshd:" && /\[listener\]/')"
[[ -n "$LISTENERS" ]] || fail "не найден работающий sshd, принимающий соединения — запустите: systemctl start ssh"
# Учитываются файлы и каталоги, время изменения содержимого и сведений о файле: удаление,
# замена или переименование файла настроек тоже считается изменением.
NEWEST_CONF="$( { find /etc/ssh -maxdepth 0 -printf '%T@\n%C@\n'; find "${SSHD_SOURCES[@]}" -printf '%T@\n%C@\n'; } \
  | sort -n | tail -1 | cut -d. -f1)"
while read -r pid args; do
  [[ "$args" =~ ^sshd:\ /usr/sbin/sshd(\ -D)?(\ -e)?\ \[listener\] ]] \
    || fail "sshd (pid $pid) запущен со своими параметрами — проверьте вручную: $args"
  STARTED="$(date -d "$(ps -o lstart= -p "$pid")" +%s)" || fail "не удалось узнать время запуска sshd (pid $pid)"
  (( NEWEST_CONF < STARTED )) \
    || fail "настройки sshd менялись после его запуска — перезапустите его: systemctl restart ssh (открытые соединения сохранятся)"
done <<<"$LISTENERS"
# Порт 22 должен обслуживать именно проверенный sshd. Допустимы только он сам и systemd,
# держащий сокет для него же (ssh.socket → ssh.service); любая неясность — остановка.
SSHD_PIDS="$(awk '{print $1}' <<<"$LISTENERS")"
SS_OUT="$(ss -H -ltnp 'sport = :22')" || fail "не удалось получить список слушателей порта 22 (ss)"
[[ -n "$SS_OUT" ]] || fail "порт 22 никто не слушает"
if grep -q -v 'users:' <<<"$SS_OUT"; then fail "у слушателя порта 22 не виден процесс — проверьте вручную:
$SS_OUT"; fi
SSHD_ON_22=0; SYSTEMD_ON_22=0
for pid in $(grep -o 'pid=[0-9]*' <<<"$SS_OUT" | cut -d= -f2 | sort -u); do
  if grep -q -x "$pid" <<<"$SSHD_PIDS"; then SSHD_ON_22=1
  elif [[ "$pid" == "1" ]]; then SYSTEMD_ON_22=1
  else fail "порт 22 слушает посторонний процесс (pid $pid): $(ps -o args= -p "$pid" 2>/dev/null)"; fi
done
[[ $SSHD_ON_22 -eq 1 ]] \
  || fail "порт 22 не держит проверенный sshd; если sshd запускается по обращению, подключитесь по SSH и повторите"
if [[ $SYSTEMD_ON_22 -eq 1 ]]; then
  SOCK_UNITS="$(systemctl list-sockets --no-legend | awk '$1 ~ /:22$/ {print $2 ">" $3}' | sort -u)"
  [[ "$SOCK_UNITS" == "ssh.socket>ssh.service" ]] \
    || fail "порт 22 держит systemd не только для ssh.service — проверьте вручную: $SOCK_UNITS"
  grep -q -x "$(systemctl show -p MainPID --value ssh.service)" <<<"$SSHD_PIDS" \
    || fail "ssh.service запущена не тем sshd, который проверен"
fi
# Tailscale SSH принимает соединения сам, минуя sshd: ограничения ключа на них не действуют.
if command -v tailscale >/dev/null 2>&1; then
  grep -q -E '"RunSSH":[[:space:]]*false' <<<"$(tailscale debug prefs 2>/dev/null || true)" \
    || fail "не удалось подтвердить, что Tailscale SSH выключен; если он включён, выключите: tailscale set --ssh=false"
fi

# Команда по ключу выполняется без терминала, поэтому требование терминала для ограничителя
# снимается. sudo-rs (sudo в Ubuntu 25.10 и новее) такой настройки не знает и терминала не
# требует никогда: там она не пишется. Знает ли её установленный sudo, показывает его же visudo.
NO_TTY=""
printf 'Defaults !requiretty\n' > "$TMP_SUDOERS"
if visudo -cf "$TMP_SUDOERS" >/dev/null 2>&1; then NO_TTY=", !requiretty"; fi
cat > "$TMP_SUDOERS" <<SUDOERS
# ERP: ключ выкладки запускает единственную программу без аргументов.
Defaults!$GATE env_reset, env_keep = "SSH_ORIGINAL_COMMAND SSH_CONNECTION"$NO_TTY
$DEPLOY_USER ALL=(root) NOPASSWD: $GATE ""
SUDOERS
visudo -cf "$TMP_SUDOERS" >/dev/null || fail "файл sudoers не прошёл проверку"
cat > "$TMP_UNIT" <<UNITFILE
[Unit]
Description=ERP: проверка и запуск последней рабочей одобренной версии
After=docker.service local-fs.target
ConditionPathExists=/run/docker.sock

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/erp-prod-boot
TimeoutStartSec=${SERVICE_TIMEOUT}
TimeoutStopSec=5
UNITFILE
# Таймер запускает службу после загрузки сервера и затем постоянно: запуск повторяется и
# после отказа (нет диска, идёт выкладка), поэтому отдельных зависимостей и повторов нет.
cat > "$TMP_TIMER" <<TIMERFILE
[Unit]
Description=ERP: постоянная проверка рабочей версии

[Timer]
OnBootSec=20s
OnUnitActiveSec=${WATCH_INTERVAL_SECONDS}s
AccuracySec=1s

[Install]
WantedBy=timers.target
TIMERFILE
echo "проверки пройдены, начинаю изменения"
# Каталог под точкой монтирования делается неизменяемым и это подтверждается: без диска
# данных в нём ничего не создать, и Docker не подключит службам каталог системного диска.
unshare -m sh -c 'mount --bind "$1" "$2" || exit 1; d="$2$3"
  lsattr -d "$d" | cut -d" " -f1 | grep -q i || chattr +i "$d" || exit 1
  lsattr -d "$d" | cut -d" " -f1 | grep -q i' sh "$PARENT_MNT" "$PEEK" "$UNDER_REL" \
  || fail "не удалось сделать неизменяемым каталог под точкой монтирования $DATA_MOUNT (chattr +i); без этой защиты установка не продолжается. Других изменений на сервере нет"
echo "каталог под точкой монтирования $DATA_MOUNT неизменяем (снять: chattr -i при размонтированном диске)"
# При обновлении прежний доступ агента сначала отзывается целиком: ключ, право запуска
# ограничителя, открытые соединения; принятая ранее команда доводится до конца.
systemctl stop erp-prod-boot.timer 2>/dev/null || true
if id "$DEPLOY_USER" >/dev/null 2>&1; then
  REVOKE_CODE=0
  bash "$SRC/revoke-access" || REVOKE_CODE=$?
  # Код 3: доступ отозван, но последняя операция Docker не сверена — установке это не мешает.
  [[ $REVOKE_CODE -eq 0 || $REVOKE_CODE -eq 3 ]] || fail "не удалось отозвать прежний доступ агента; файлы не менялись"
fi

# ── изменения ──────────────────────────────────────────────────────────────
step "пользователь $DEPLOY_USER"
if ! id "$DEPLOY_USER" >/dev/null 2>&1; then
  useradd --system --no-create-home --home-dir "$DEPLOY_HOME" --shell /bin/sh --user-group "$DEPLOY_USER"
fi
passwd -l "$DEPLOY_USER" >/dev/null
# Домашний каталог и всё в нём принадлежит root: пользователь не может подменить свои ключи.
install -d -m 0750 -o root -g "$DEPLOY_USER" "$DEPLOY_HOME" "$DEPLOY_HOME/.ssh"
# Предел процессов для всех соединений агента вместе; вступает в силу после daemon-reload ниже.
check_slice
install -d -m 0755 -o root -g root "$(slice_dir)"
printf '# Создано bootstrap.sh ERP: все соединения агента вместе занимают не больше стольких\n# процессов и потоков. Одно SSH-соединение — два процесса.\n[Slice]\nTasksMax=%s\n' \
  "$AGENT_TASKS_MAX" > "$TMP_EMPTY"
put_file "$TMP_EMPTY" "$(slice_dir)/$SLICE_CONF" 0644 root

step "каталоги"
install -d -m 0755 -o root -g root /etc/erp-prod /usr/local/lib/erp-prod /opt/erp-prod
install -d -m 0700 -o root -g root /etc/erp-prod/docker /opt/erp-prod/releases \
  /var/lib/erp-prod /var/lib/erp-prod/incoming /var/lib/erp-prod/run /var/lib/erp-prod/log
# Пока меняются файлы, держим блокировки ограничителя: ни одна его команда в это время не идёт.
for f in "$LOCK" "$LOAD_LOCK"; do [[ -e "$f" ]] || install -m 0600 -o root -g root /dev/null "$f"; done
exec 9<"$LOCK" 8<"$LOAD_LOCK"
flock -w 1800 9 && flock -w 300 8 || fail "не дождался окончания работающей команды ограничителя"
# Сколько команд агента выполняется одновременно: по одному файлу на место.
install -d -m 0755 -o root -g root "$SLOTS"
for f in "$SLOTS"/*; do if [[ -e "$f" || -L "$f" ]]; then rm -f "$f"; fi; done
for n in $(seq 1 "$ENTRY_SLOTS"); do install -m 0644 -o root -g root /dev/null "$SLOTS/$n"; done
if [[ ! -d "$DATA_DIR" ]]; then
  install -d -m 0750 -o root -g root "$DATA_DIR"
  echo "создан каталог данных $DATA_DIR"
else
  echo "каталог данных $DATA_DIR уже есть, права не менялись"
fi

step "ограничитель"
put_file "$SRC/erp_prod_gate.py" /usr/local/lib/erp-prod/erp_prod_gate.py 0644 root
put_file "$SRC/gate" "$GATE" 0755 root
put_file "$SRC/approve" /usr/local/sbin/erp-prod-approve 0755 root
put_file "$SRC/boot" /usr/local/sbin/erp-prod-boot 0755 root
put_file "$SRC/hold" /usr/local/sbin/erp-prod-hold 0755 root
put_file "$SRC/apply" /usr/local/sbin/erp-prod-apply 0755 root
put_file "$SRC/revoke-access" /usr/local/sbin/erp-prod-revoke-access 0755 root
put_file "$SRC/sessions" /usr/local/sbin/erp-prod-sessions 0755 root
put_file "$SRC/gate-entry.sh" /usr/local/bin/erp-prod-gate-entry 0755 root

step "настройки (существующие не меняются)"
if [[ ! -f /etc/erp-prod/gate.conf ]]; then
  put_file "$TMP_CONF" /etc/erp-prod/gate.conf 0644 root
else
  echo "существующий /etc/erp-prod/gate.conf оставлен; ожидаемые значения:"
  sed -n '3,5p' "$TMP_CONF" | sed 's/^/    /'
fi
if [[ ! -f /etc/erp-prod/prod.env ]]; then
  printf '# Секреты продукта: токен бота, ключи моделей, пароль базы.\n# Значения вносит владелец сервера. Ограничитель этот файл не показывает.\n' > "$TMP_EMPTY"
  put_file "$TMP_EMPTY" /etc/erp-prod/prod.env 0600 root
fi
if [[ ! -f /etc/erp-prod/approved-releases ]]; then
  : > "$TMP_EMPTY"
  put_file "$TMP_EMPTY" /etc/erp-prod/approved-releases 0644 root
fi
# Список отозванных версий создаётся заранее: дозаписи в существующий файл хватает сброса
# самого файла, без записи каталога.
if [[ ! -f /var/lib/erp-prod/revoked-versions ]]; then
  : > "$TMP_EMPTY"
  put_file "$TMP_EMPTY" /var/lib/erp-prod/revoked-versions 0600 root
fi

step "sudo: $DEPLOY_USER может запустить только ограничитель"
put_file "$TMP_SUDOERS" /etc/sudoers.d/erp-prod-gate 0440 root

step "поддержание рабочей версии: таймер erp-prod-boot (каждые $WATCH_INTERVAL_SECONDS с)"
put_file "$TMP_UNIT" "$UNIT" 0644 root
put_file "$TMP_TIMER" "$TIMER" 0644 root
systemctl daemon-reload
systemctl enable erp-prod-boot.timer >/dev/null
flock -u 9; flock -u 8; exec 9<&- 8<&-

# ── самопроверка: до того, как ключ начнёт действовать ─────────────────────
step "самопроверка"
# Допуск в ограничителе открывается только сейчас: ключа ещё нет, соединений агента нет.
rm -f "$CLOSED"
as_deploy() { su -s /bin/sh "$DEPLOY_USER" -c "$1"; }
if OUT="$(as_deploy 'SSH_ORIGINAL_COMMAND=help /usr/local/bin/erp-prod-gate-entry' 2>&1)" && grep -q 'status' <<<"$OUT"; then
  echo "ограничитель отвечает от имени $DEPLOY_USER"
else
  echo "$OUT" | tail -5
  fail "ограничитель не ответил от имени $DEPLOY_USER; ключ не установлен"
fi
RULES="$(sudo_rules)"
[[ "$RULES" == "$SUDO_RULE" ]] || fail "правила sudo для $DEPLOY_USER не равны единственному ожидаемому; ключ не установлен:
$RULES"
as_deploy 'sudo -n /usr/bin/id' >/dev/null 2>&1 && fail "$DEPLOY_USER может запускать через sudo не только ограничитель; ключ не установлен"
as_deploy "sudo -n $GATE status" >/dev/null 2>&1 && fail "ограничитель запускается с аргументами; ключ не установлен"
as_deploy 'sudo -n /usr/local/sbin/erp-prod-approve' >/dev/null 2>&1 && fail "$DEPLOY_USER может запускать одобрение; ключ не установлен"
as_deploy 'sudo -n /usr/local/sbin/erp-prod-boot' >/dev/null 2>&1 && fail "$DEPLOY_USER может запускать erp-prod-boot; ключ не установлен"
as_deploy 'sudo -n /usr/local/sbin/erp-prod-hold' >/dev/null 2>&1 && fail "$DEPLOY_USER может запускать erp-prod-hold; ключ не установлен"
as_deploy 'sudo -n /usr/local/sbin/erp-prod-apply' >/dev/null 2>&1 && fail "$DEPLOY_USER может запускать erp-prod-apply; ключ не установлен"
if as_deploy "touch '$DEPLOY_HOME/.ssh/x' || touch '$DEPLOY_HOME/x'" >/dev/null 2>&1; then
  rm -f "$DEPLOY_HOME/.ssh/x" "$DEPLOY_HOME/x"
  fail "$DEPLOY_USER может писать в свой домашний каталог; ключ не установлен"
fi
as_deploy 'cat /etc/erp-prod/prod.env' >/dev/null 2>&1 && fail "$DEPLOY_USER может прочитать файл секретов; ключ не установлен"
as_deploy 'ls /etc/erp-prod/docker /opt/erp-prod/releases /var/lib/erp-prod /var/lib/erp-prod/log' >/dev/null 2>&1 \
  && fail "$DEPLOY_USER видит каталоги ограничителя; ключ не установлен"
as_deploy 'docker ps' >/dev/null 2>&1 && fail "$DEPLOY_USER имеет доступ к Docker; ключ не установлен"
as_deploy ": > $SLOTS/1" >/dev/null 2>&1 && fail "$DEPLOY_USER может менять файлы мест; ключ не установлен"
# Все места заняты — команда отклоняется до запуска sudo. Пауза: место после команды
# остаётся занятым ещё секунду.
sleep 2
(
  for n in $(seq 1 "$ENTRY_SLOTS"); do eval "exec $((20 + n))<\"$SLOTS/$n\""; flock -n "$((20 + n))" || exit 1; done
  OUT="$(as_deploy 'SSH_ORIGINAL_COMMAND=help /usr/local/bin/erp-prod-gate-entry' 2>&1)" && exit 1
  grep -q 'слишком много одновременных команд' <<<"$OUT"
) || fail "ограничение числа одновременных команд не действует; ключ не установлен"
echo "sudo: только ограничитель без аргументов; домашний каталог, секреты, каталоги ограничителя и Docker пользователю недоступны"
# Здесь проверяется, что systemd принял настройку. Что сеансы SSH действительно попадают в эту
# группу, показывает строка «соединения агента» в status (её проверяет verify-access.sh), а сам
# предел — измерение probe-connections.sh с сервера разработки.
SLICE_UNIT="user-$(id -u "$DEPLOY_USER").slice"
TASKS_NOW="$(systemctl show "$SLICE_UNIT" -p TasksMax --value 2>/dev/null || true)"
[[ "$TASKS_NOW" == "$AGENT_TASKS_MAX" ]] \
  || fail "systemd не принял предел для соединений агента: TasksMax=$TASKS_NOW вместо $AGENT_TASKS_MAX ($SLICE_UNIT); ключ не установлен"
echo "предел для соединений агента: $AGENT_TASKS_MAX процессов и потоков ($SLICE_UNIT)"
if ! systemctl start erp-prod-boot.service; then
  BOOT_CODE="$(systemctl show -p ExecMainStatus --value erp-prod-boot.service)"
  [[ "$BOOT_CODE" == "2" || "$BOOT_CODE" == "75" ]] \
    || fail "служба erp-prod-boot не запускается (код $BOOT_CODE); ключ не установлен — см. sudo journalctl -u erp-prod-boot"
  echo "ВНИМАНИЕ: erp-prod-boot не подняла рабочую версию — причина в sudo tail /var/lib/erp-prod/log/gate.log"
fi
systemctl start erp-prod-boot.timer
[[ "$(systemctl is-enabled erp-prod-boot.timer 2>/dev/null)" == "enabled" \
   && "$(systemctl is-active erp-prod-boot.timer 2>/dev/null)" == "active" ]] \
  || fail "таймер erp-prod-boot не работает; ключ не установлен"
echo "таймер поддержания рабочей версии включён, служба отвечает"

step "ключ выкладки (принимается только с $DEV_IP)"
printf 'restrict,from="%s",command="/usr/local/bin/erp-prod-gate-entry" %s\n' "$DEV_IP" "$KEY" > "$TMP_EMPTY"
put_file "$TMP_EMPTY" "$DEPLOY_HOME/.ssh/authorized_keys" 0640 "$DEPLOY_USER"
[[ "$(ls -A "$DEPLOY_HOME/.ssh")" == "authorized_keys" ]] || fail "в $DEPLOY_HOME/.ssh не один файл"


echo
echo "Готово. Отпечаток ключа этого сервера — сообщите его агенту для сверки:"
[[ -f /etc/ssh/ssh_host_ed25519_key.pub ]] && ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
echo
echo "Дальше:"
echo "  секреты продукта:          sudo nano /etc/erp-prod/prod.env"
echo "  вход в закрытый реестр:    sudo docker --config /etc/erp-prod/docker login ghcr.io"
echo "  загруженные версии:        sudo erp-prod-approve"
echo "  одобрить версию:           sudo erp-prod-approve <версия>"
echo "  журнал команд агента:      sudo tail /var/lib/erp-prod/log/gate.log"
echo "  вывод выкладок:            sudo less /var/lib/erp-prod/log/operations.log"
echo "  отозвать доступ агента:    sudo erp-prod-revoke-access"
echo "  соединения агента сейчас:  sudo erp-prod-sessions"
echo "  пауза служб на время работ: sudo erp-prod-hold on <причина>   (снять: off)"
echo "  применить новые настройки: sudo erp-prod-apply   (в окно без пересоздания: --ignore-windows)"
echo "  приостановить автозапуск:  sudo systemctl stop erp-prod-boot.timer   (вернуть: start)"
