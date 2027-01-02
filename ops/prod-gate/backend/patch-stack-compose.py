#!/usr/bin/env python3
"""Правка файла compose действующего стека для перевода backend под ограничитель.

Файл на сервере правился вручную и не совпадает с шаблоном репозитория, а команды прежних
инструкций (`docker compose -f docker-compose.yml ... up ... backend`) overlay'и репозитория не
подключают. Поэтому нужное вносится в сам файл — двумя независимыми шагами:

  patch-stack-compose.py data-dirs  ВХОД ВЫХОД
      backend и cnc-telegram-worker получают каталоги диска данных вместо именованных томов:
      ${ERP_BACKEND_DATA_DIR}/cnc-telegram-media и т. д. Выполняется ещё на прежнем backend.

  patch-stack-compose.py gate-owner ВХОД ВЫХОД
      у службы backend ноль экземпляров (никакая команда этого стека её не запустит) и
      необязательные подстановки версии (командам стека больше не нужен файл версии backend),
      у cnc-telegram-worker снята зависимость от backend.

Правка текстовая и точечная: каждая заменяемая строка должна встретиться в своей службе ровно один
раз, иначе — остановка без записи. Остальные строки файла не меняются. Повторный запуск шага на уже
исправленном файле ничего не меняет и сообщает об этом. ВХОД не изменяется; ВЫХОД пишется рядом
через временный файл с правами входного файла. Итог сверяет владелец: `docker compose config`
до и после (шаги инструкции перевода).
"""
import os
import re
import sys
from typing import List, Tuple

DATA_DIRS = ("cnc-telegram-media", "whatsapp-daily-digest", "onec-etl-spool")
DATA_VAR = "${ERP_BACKEND_DATA_DIR:?ERP_BACKEND_DATA_DIR must be an absolute path}"
GATE_NOTE = (
    "    # Backend is run by the production gate (ops/prod-gate). This service stays as the source of its\n"
    "    # settings; with zero replicas no `docker compose up` of this stack starts a second backend.\n"
    "    deploy:\n"
    "      replicas: 0\n"
)


class PatchError(Exception):
    pass


def service_block(lines: List[str], name: str) -> Tuple[int, int]:
    """Границы службы: от её заголовка до следующего ключа того же или меньшего отступа."""
    try:
        services = next(i for i, line in enumerate(lines) if line.rstrip("\n") == "services:")
    except StopIteration:
        raise PatchError("в файле нет раздела services:") from None
    end_of_services = next((i for i in range(services + 1, len(lines)) if re.match(r"^\S", lines[i])), len(lines))
    heads = [i for i in range(services + 1, end_of_services) if lines[i].rstrip("\n") == f"  {name}:"]
    if len(heads) != 1:
        raise PatchError(f"служба {name}: заголовков найдено {len(heads)}, нужен один")
    start = heads[0]
    end = next((i for i in range(start + 1, end_of_services) if re.match(r"^  \S", lines[i])), end_of_services)
    return start, end


def bind_lines(name: str) -> List[str]:
    return [
        "      - type: bind\n",
        f"        source: {DATA_VAR}/{name}\n",
        f"        target: /data/{name}\n",
        "        bind:\n",
        "          create_host_path: false\n",
    ]


def volume_to_bind(lines: List[str], service: str, name: str) -> Tuple[List[str], bool]:
    """Одна строка тома службы -> каталог диска данных. Возвращает строки и признак «изменено»."""
    start, end = service_block(lines, service)
    block = lines[start:end]
    done = [i for i, line in enumerate(block) if line.rstrip("\n") == f"        source: {DATA_VAR}/{name}"]
    wanted = re.compile(rf"^      - {re.escape(name)}:/data/{re.escape(name)}\s*$")
    old = [i for i, line in enumerate(block) if wanted.match(line)]
    if done and not old:
        if len(done) != 1:
            raise PatchError(f"служба {service}: каталог {name} подключён {len(done)} раз")
        return lines, False
    if len(old) != 1 or done:
        raise PatchError(
            f"служба {service}: строка тома «- {name}:/data/{name}» найдена {len(old)} раз(а), нужна одна "
            "(и каталог ещё не должен быть подключён)")
    at = start + old[0]
    return lines[:at] + bind_lines(name) + lines[at + 1:], True


def step_data_dirs(lines: List[str]) -> Tuple[List[str], List[str]]:
    notes = []
    for service, names in (("backend", DATA_DIRS), ("cnc-telegram-worker", ("cnc-telegram-media",))):
        for name in names:
            lines, changed = volume_to_bind(lines, service, name)
            notes.append(f"{service}: {name} — " + ("том заменён каталогом" if changed else "уже каталог"))
    return lines, notes


def step_gate_owner(lines: List[str]) -> Tuple[List[str], List[str]]:
    notes = []
    start, end = service_block(lines, "backend")
    block = lines[start:end]
    deploy = [i for i, line in enumerate(block) if re.match(r"^    deploy:\s*$", line)]
    if deploy:
        rest = "".join(block[deploy[0]:deploy[0] + 2])
        if len(deploy) != 1 or not re.match(r"^    deploy:\s*\n      replicas: 0\s*\n", rest):
            raise PatchError("служба backend: раздел deploy уже есть, и это не «replicas: 0» — правьте вручную")
        notes.append("backend: ноль экземпляров — уже задано")
    else:
        lines = lines[:start + 1] + GATE_NOTE.splitlines(keepends=True) + lines[start + 1:]
        notes.append("backend: задано ноль экземпляров")

    # Обязательные подстановки версии прежнего backend. Пока они обязательны, любая команда этого
    # стека (Traefik, FreeCut, воркер, резервная копия, восстановление базы) требует файл версии
    # backend, которого после перевода никто не ведёт. Служба backend здесь больше не запускается,
    # поэтому подстановки становятся необязательными; версию теперь задаёт ограничитель.
    for pattern, replacement, what in (
        (r"^    image: \$\{BACKEND_BUILD_IMAGE:\?[^}]*\}\s*$",
         "    image: ${BACKEND_BUILD_IMAGE:-erp-backend:run-by-the-production-gate}\n", "образ"),
        (r"^      BACKEND_BUILD_SHA: \$\{BACKEND_BUILD_SHA:\?[^}]*\}\s*$",
         "      BACKEND_BUILD_SHA: ${BACKEND_BUILD_SHA:-}\n", "BACKEND_BUILD_SHA"),
    ):
        start, end = service_block(lines, "backend")
        hits = [i for i in range(start, end) if re.match(pattern, lines[i])]
        if len(hits) > 1:
            raise PatchError(f"служба backend: обязательная подстановка ({what}) встречается несколько раз")
        if hits:
            lines = lines[:hits[0]] + [replacement] + lines[hits[0] + 1:]
            notes.append(f"backend: подстановка версии ({what}) больше не обязательна")

    start, end = service_block(lines, "cnc-telegram-worker")
    block = lines[start:end]
    dep = [i for i, line in enumerate(block) if re.match(r"^    depends_on:\s*$", line)]
    if len(dep) > 1:
        raise PatchError("служба cnc-telegram-worker: несколько разделов depends_on")
    if not dep:
        notes.append("cnc-telegram-worker: зависимостей нет — менять нечего")
        return lines, notes
    first = dep[0] + 1
    last = next((i for i in range(first, len(block)) if re.match(r"^    \S", block[i])), len(block))
    body = block[first:last]
    hits = [i for i, line in enumerate(body) if re.match(r"^      backend:\s*$", line)]
    if not hits:
        if any(re.match(r"^      - backend\s*$", line) for line in body):
            raise PatchError("служба cnc-telegram-worker: depends_on записан списком — правьте вручную")
        notes.append("cnc-telegram-worker: зависимости от backend нет — уже снята")
        return lines, notes
    if len(hits) != 1:
        raise PatchError("служба cnc-telegram-worker: зависимость от backend названа несколько раз")
    stop = next((i for i in range(hits[0] + 1, len(body)) if not re.match(r"^        \S", body[i])), len(body))
    kept = body[:hits[0]] + body[stop:]
    if any(re.match(r"^      \S", line) for line in kept):
        new_block = block[:first] + kept + block[last:]
    else:
        # backend был единственной зависимостью: пустой раздел depends_on недопустим, убирается целиком
        new_block = block[:dep[0]] + kept + block[last:]
    lines = lines[:start] + new_block + lines[end:]
    notes.append("cnc-telegram-worker: зависимость от backend снята")
    return lines, notes


STEPS = {"data-dirs": step_data_dirs, "gate-owner": step_gate_owner}


def main(argv: List[str]) -> int:
    if len(argv) != 4 or argv[1] not in STEPS:
        sys.stderr.write(__doc__ or "")
        return 64
    step, src, dst = argv[1], argv[2], argv[3]
    if os.path.realpath(src) == os.path.realpath(dst):
        sys.stderr.write("ОШИБКА: ВХОД и ВЫХОД — один файл; действующий файл заменяется отдельным шагом\n")
        return 2
    try:
        with open(src, encoding="utf-8") as fh:
            text = fh.read()
        if "\r" in text or "\t" in text:
            raise PatchError("в файле есть возврат каретки или табуляция: отступы разобрать нельзя")
        lines = text.splitlines(keepends=True)
        new_lines, notes = STEPS[step](lines)
        # Самопроверка: повтор шага на результате ничего не меняет.
        again, _ = STEPS[step](list(new_lines))
        if again != new_lines:
            raise PatchError("повтор шага изменил бы результат: правка неоднозначна")
    except (OSError, UnicodeDecodeError) as exc:
        sys.stderr.write(f"ОШИБКА: {exc.__class__.__name__}: {src}\n")
        return 2
    except PatchError as exc:
        sys.stderr.write(f"ОШИБКА: {exc}\n")
        return 2
    tmp = f"{dst}.tmp.{os.getpid()}"
    try:
        with open(tmp, "w", encoding="utf-8") as fh:
            fh.write("".join(new_lines))
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp, os.stat(src).st_mode & 0o777)
        os.replace(tmp, dst)
    except OSError as exc:
        sys.stderr.write(f"ОШИБКА: не удалось записать {dst}: {exc.__class__.__name__}\n")
        return 2
    for note in notes:
        print(note)
    added = len(new_lines) - len(lines)
    print(f"Строк было {len(lines)}, стало {len(new_lines)} ({added:+d}); записано: {dst}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
