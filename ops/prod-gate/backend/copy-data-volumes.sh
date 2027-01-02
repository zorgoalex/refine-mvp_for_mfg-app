#!/usr/bin/env bash
# Переносит файлы backend из трёх томов Docker в каталоги диска данных (и обратно при откате).
# Запускает владелец на сервере продукта, от root, при остановленных backend и worker чата CNC:
#   sudo ops/prod-gate/backend/copy-data-volumes.sh --project <проект compose> --data-dir <каталог>
#   sudo ops/prod-gate/backend/copy-data-volumes.sh --project <проект compose> --data-dir <каталог> --check
#   sudo ops/prod-gate/backend/copy-data-volumes.sh --project <проект compose> --data-dir <каталог> --reverse
# Без ключей: копирует том -> каталог; каталог должен существовать и быть пустым. Исходные тома
# не меняются и не удаляются. --check: только сверка тома и каталога. --reverse: каталог -> том
# (откат переноса): файлы каталога записываются поверх тома, лишние файлы тома остаются.
# После копирования всегда идёт сверка: имена, типы, владельцы, права и SHA-256 каждого файла.
set -euo pipefail

NAMES=(cnc-telegram-media whatsapp-daily-digest onec-etl-spool)
PROJECT=""
DATA_DIR=""
MODE="copy"

stop() { printf 'ОШИБКА: %s\n' "$*" >&2; exit 2; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project) PROJECT="${2:?}"; shift 2 ;;
    --data-dir) DATA_DIR="${2:?}"; shift 2 ;;
    --check) MODE="check"; shift ;;
    --reverse) MODE="reverse"; shift ;;
    *) stop "неизвестный аргумент: $1" ;;
  esac
done
[[ -n "$PROJECT" ]] || stop "укажите --project: имя проекта compose действующего стека"
[[ "$PROJECT" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || stop "--project: недопустимое имя проекта compose"
[[ "$DATA_DIR" == /* ]] || stop "укажите --data-dir: абсолютный путь каталога данных"
[[ "$(id -u)" == 0 ]] || stop "запускайте от root: нужны чтение томов Docker и сохранение владельцев файлов"
command -v docker >/dev/null || stop "не найден docker"

# Список «тип права владелец группа [размер] путь» и SHA-256 каждого файла — одной суммой.
# Время изменения в сверку не входит: важны содержимое и права.
fingerprint() {
  local dir="$1"
  (
    cd "$dir"
    find . -mindepth 1 \( -type f -printf 'f %m %U %G %s %P\0' \) -o \( -printf '%y %m %U %G - %P\0' \) | LC_ALL=C sort -z | tr '\0' '\n'
    find . -type f -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum
  ) | sha256sum | cut -d' ' -f1
}

count_files() { find "$1" -type f | wc -l; }

volume_path() {
  local volume="$1" path
  path="$(docker volume inspect --format '{{.Mountpoint}}' "$volume" 2>/dev/null)" \
    || stop "тома $volume нет: проверьте имя проекта (--project)"
  [[ -d "$path" ]] || stop "каталог тома $volume недоступен"
  printf '%s' "$path"
}

assert_no_writers() {
  local volume="$1" users
  users="$(docker ps --filter "volume=$volume" --format '{{.Names}}')" \
    || stop "не удалось опросить Docker"
  [[ -z "$users" ]] || stop "том $volume используют работающие контейнеры: $(tr '\n' ' ' <<<"$users")— сначала остановите их"
}

assert_dir_idle() {
  local dir="$1" users
  users="$(docker ps --quiet | xargs -r docker inspect \
    --format '{{.Name}}{{range .Mounts}} {{.Source}}{{end}}' | awk -v d="$dir" '{for (i = 2; i <= NF; i++) if ($i == d) print $1}')" \
    || stop "не удалось опросить Docker"
  [[ -z "$users" ]] || stop "каталог $dir используют работающие контейнеры: $(tr '\n' ' ' <<<"$users")— сначала остановите их"
}

failed=0
for name in "${NAMES[@]}"; do
  volume="${PROJECT}_${name}"
  dir="$DATA_DIR/$name"
  source_path="$(volume_path "$volume")"
  [[ -d "$dir" && ! -L "$dir" ]] || stop "каталога $dir нет: создайте его (владелец и права — как у корня тома)"

  case "$MODE" in
    copy)
      assert_no_writers "$volume"
      assert_dir_idle "$dir"
      [[ -z "$(find "$dir" -mindepth 1 -print -quit)" ]] \
        || stop "каталог $dir не пуст: перенос в непустой каталог не выполняется (сверка — ключ --check)"
      chown --reference="$source_path" "$dir"
      chmod --reference="$source_path" "$dir"
      cp -a "$source_path/." "$dir/"
      ;;
    reverse)
      assert_no_writers "$volume"
      assert_dir_idle "$dir"
      cp -a "$dir/." "$source_path/"
      ;;
    check) ;;
  esac

  if [[ "$MODE" == "reverse" ]]; then
    # После обратной копии в томе могут остаться файлы, которых уже нет в каталоге: сверяется
    # только то, что каждый файл каталога лежит в томе с тем же содержимым.
    sums="$(cd "$dir" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum)"
    if [[ -z "$sums" ]] || (cd "$source_path" && sha256sum --check --quiet --strict - <<<"$sums"); then
      printf '%s: файлов в каталоге %s, все есть в томе с тем же содержимым\n' "$name" "$(count_files "$dir")"
    else
      printf '%s: РАСХОЖДЕНИЕ после обратной копии\n' "$name" >&2
      failed=1
    fi
    continue
  fi

  a="$(fingerprint "$source_path")"
  b="$(fingerprint "$dir")"
  if [[ "$a" == "$b" ]]; then
    printf '%s: СОВПАДАЕТ, файлов %s\n' "$name" "$(count_files "$dir")"
  else
    printf '%s: РАСХОЖДЕНИЕ — в томе файлов %s, в каталоге %s\n' "$name" "$(count_files "$source_path")" "$(count_files "$dir")" >&2
    failed=1
  fi
done

if [[ "$failed" != 0 ]]; then
  printf 'ИТОГ: есть расхождения, переключать службы на каталоги нельзя\n' >&2
  exit 1
fi
printf 'ИТОГ: тома и каталоги сверены\n'
