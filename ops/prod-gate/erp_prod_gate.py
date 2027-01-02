"""Ограничитель выкладки ERP на сервере продукта.

Ключ выкладки на сервере продукта не даёт оболочки: sshd запускает только эту
программу (через sudo), а она исполняет команды из фиксированного списка.

Главные правила:

- Версия — это маленький JSON-документ: имя, commit и описание служб. Образы в
  нём названы по неизменяемому хэшу (`реестр/имя@sha256:…`) и только из разрешённых
  реестров. Архивов с образами нет.
- `load` только проверяет документ средствами Python и кладёт его в карантин.
  До одобрения ничего не передаётся ни в Docker, ни в docker compose.
- Запускается только версия, которую владелец сервера одобрил командой
  `erp-prod-approve`: в списке одобренных хранятся версия и SHA-256 документа.
  Имя версии используется один раз: удалённую версию нельзя загрузить заново.
- Одобрение и запуск работают с одним снимком байтов документа: хэш, показ
  владельцу и описание для Docker получаются из одного и того же чтения.
- Каждый контейнер помечается хэшем своей версии. Состояние служб считается
  подтверждённым, только если метка, монтирования и политика перезапуска
  контейнера совпадают с одобренным описанием.
- Корневая файловая система служб только для чтения; состояние хранится только
  на отдельном смонтированном диске данных.
- Вывод Docker клиенту не передаётся: он пишется в журнал на сервере.
- Docker сам ничего не перезапускает: политика перезапуска контейнеров всегда
  `no`. Последнюю рабочую версию поддерживает `erp-prod-boot`: он запускается
  по таймеру, каждый раз проверяет одобрение и диск данных и поднимает службы
  после перезагрузки сервера, сбоя службы и прерванной выкладки.
- Неудачная выкладка сама возвращает последнюю рабочую версию.
- Отзыв одобрения останавливает и удаляет контейнеры версии; записи одобрений
  и состояния сбрасываются на диск до подтверждения команды.

Копии базы, миграции, чтение журналов и счётчиков сюда намеренно не входят:
они появятся вместе с продуктом отдельным изменением.

Модуль не читает переменные окружения, кроме SSH_ORIGINAL_COMMAND и
SSH_CONNECTION, ничего не запускает через оболочку, передаёт Docker
фиксированное окружение и не открывает свои файлы через символические ссылки.
"""

from __future__ import annotations

import contextlib
import copy
import dataclasses
import datetime as dt
import difflib
import errno
import fcntl
import hashlib
import json
import math
import os
import re
import select
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Callable, Sequence

VERSION_RE = re.compile(r"^[0-9A-Za-z][0-9A-Za-z._-]{0,62}$")
WORD_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
COMMAND_RE = re.compile(r"^[a-z][a-z-]{1,20}( [A-Za-z0-9][A-Za-z0-9._-]{0,63}){0,1}$")
SHA_RE = re.compile(r"^[0-9a-f]{64}$")
# Идентификатор выкладки: по нему rollback отличает «свою» выкладку от более поздней чужой.
OP_RE = re.compile(r"^op-[0-9a-f]{12}$")
# Реестр задаётся явным доменом с точкой: имя без точки Docker понял бы как раздел Docker Hub.
_HOST = r"[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+(:[0-9]{1,5})?"
_PART = r"[a-z0-9]([a-z0-9._-]{0,61}[a-z0-9])?"
IMAGE_REF_RE = re.compile(rf"^{_HOST}(/{_PART}){{1,6}}@sha256:[0-9a-f]{{64}}$")
IMAGE_PREFIX_RE = re.compile(rf"^{_HOST}/({_PART}/){{0,5}}$")
PATH_RE = re.compile(r"^(/[A-Za-z0-9._-]+)+$")
LOG_SIZE_RE = re.compile(r"^[1-9][0-9]{0,3}[km]$")

RELEASE_LIMIT = 1024 * 1024
SYSTEM_DIRS = ("/bin", "/boot", "/dev", "/etc", "/home", "/lib", "/lib64", "/opt", "/proc",
               "/root", "/run", "/sbin", "/srv", "/sys", "/tmp", "/usr", "/var", "/mnt", "/media")
DOCKER_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
LABEL_VERSION = "erp-prod.release"
LABEL_SHA = "erp-prod.release-sha"
EXIT_BUSY = 75
KILL_WAIT_SECONDS = 5           # сколько ждать завершения клиента Docker после принудительной остановки
PASS_OVERHEAD_SECONDS = 15      # запас прохода таймера сверх бюджета: запуск, файлы, завершение клиента, срок systemd
MAX_STOP_GRACE_SECONDS = 300    # наибольший stop_grace_period службы
GATE_LOG_LIMIT = 5 * 1024 * 1024
COMMIT_RE = re.compile(r"^[0-9a-f]{40}$")
WINDOW_RE = re.compile(r"^([01][0-9]|2[0-3]):([0-5][0-9])-([01][0-9]|2[0-3]):([0-5][0-9])$")
HOURLY_WINDOW_RE = re.compile(r"^\*:([0-5][0-9])-\*:([0-5][0-9])$")   # окно в каждом часе
REVISION_LABEL = "org.opencontainers.image.revision"
UP_LIMIT_SECONDS = 900          # предел одного вызова compose up, если окна без пересоздания не заданы
SWITCH_SLACK_SECONDS = 60       # наименьшее время на сам compose up внутри SWITCH_BUDGET_SECONDS
SWITCH_MARGIN_SECONDS = 2       # запас срока переключения на завершение клиента Docker после тайм-аута

HELP = """Команды ограничителя ERP:
  status             версии, итог последней выкладки, состояние служб, диск данных
  version            загруженные версии и какие из них одобрены
  load <версия>      принять описание версии со стандартного ввода в карантин
  discard <версия>   удалить загруженную версию, которая не работает
  pull <версия>      заранее скачать образы одобренной версии; службы не меняются
  deploy <версия>    запустить одобренную версию; при неудаче возвращается последняя рабочая
  rollback           вернуть предыдущую рабочую версию
  rollback <операция>  то же, но только если последней была выкладка с этим идентификатором
                     (его печатает deploy) и она сменила версию; иначе отказ без изменений
  restart <служба>   перезапустить службу рабочей версии
Одобрение версии выполняет владелец сервера: sudo erp-prod-approve <версия>"""


class GateError(Exception):
    """Отказ с понятным сообщением; код возврата 2."""


HOLD_CONFIRMED_PREFIX = "confirmed "   # вторая строка файла паузы: остановка служб подтверждена
HOLD_TEXT = ("службы приостановлены владельцем сервера: запуск невозможен, пока действует пауза "
             "(снять: sudo erp-prod-hold off)")


class GateBusy(GateError):
    """Блокировка занята другой командой."""


class UnsyncedError(OSError):
    """Файл уже заменён новым, но сброс каталога на диск не подтверждён: после аварии возможно любое из двух содержимых."""


# ── работа с файлами без следования по ссылкам ─────────────────────────────
def _own_regular(fd: int) -> None:
    st = os.fstat(fd)
    if not stat.S_ISREG(st.st_mode) or st.st_uid != os.geteuid():
        raise OSError("не обычный файл или чужой владелец")


def write_all(fd: int, data: bytes) -> None:
    """Записывает буфер целиком: короткая запись продолжается, запись без продвижения — ошибка."""
    view = memoryview(data)
    while view:
        done = os.write(fd, view)
        if done <= 0:
            raise OSError(errno.EIO, "запись не продвигается")
        view = view[done:]


def read_nofollow(path: Path, limit: int) -> bytes:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        _own_regular(fd)
        data = os.read(fd, limit + 1)
    finally:
        os.close(fd)
    if len(data) > limit:
        raise OSError("файл слишком велик")
    return data


def sync_dir(path: Path) -> None:
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def append_nofollow(path: Path, text: str, durable: bool = False) -> None:
    """Дозапись в свой обычный файл; ссылка или чужой файл на этом месте — отказ."""
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        _own_regular(fd)
        write_all(fd, text.encode("utf-8"))
        if durable:
            os.fsync(fd)
    finally:
        os.close(fd)
    if durable:
        sync_dir(path.parent)


def append_log(path: Path, text: str, limit: int = GATE_LOG_LIMIT) -> None:
    """Дозапись в журнал с пределом размера: переполненный журнал уходит в одну прежнюю копию."""
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        try:
            if os.lstat(path).st_size > limit:
                os.replace(path, path.with_name(path.name + ".1"))
        except OSError:
            pass
        append_nofollow(path, text)
    except OSError:
        pass


def write_atomic(path: Path, data: bytes, mode: int = 0o600) -> None:
    """Запись через новый временный файл и переименование: существующий файл не открывается.

    Возвращается только после сброса данных и каталога на диск: запись переживает
    аварийную перезагрузку. Ошибка до замены — OSError, прежний файл цел; ошибка после
    замены — UnsyncedError: новое содержимое уже действует, но может не пережить аварию.
    """
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix="." + path.name + ".")
    try:
        try:
            write_all(fd, data)
            os.fchmod(fd, mode)
            os.fsync(fd)
        finally:
            os.close(fd)
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise
    try:
        sync_dir(path.parent)
    except OSError as exc:
        raise UnsyncedError(exc.errno, "замена файла не подтверждена на диске") from exc


def check_abs_path(value: str, what: str) -> str:
    """Абсолютный путь из простых имён: без «..», «.», двойных косых и системных каталогов."""
    if not isinstance(value, str) or not PATH_RE.match(value) \
            or any(part in (".", "..") for part in value.split("/")) or value in SYSTEM_DIRS:
        raise GateError(f"{what} должен быть абсолютным путём из простых имён и не системным каталогом")
    return value


def read_mountpoints() -> list[str]:
    """Точки монтирования хоста по /proc/self/mountinfo."""
    points = []
    with open("/proc/self/mountinfo", encoding="utf-8", errors="replace") as f:
        for line in f:
            fields = line.split(" ")
            if len(fields) > 4:
                points.append(re.sub(r"\\([0-7]{3})", lambda m: chr(int(m.group(1), 8)), fields[4]))
    return points


@dataclasses.dataclass(frozen=True)
class Paths:
    root: Path = Path("/")

    def _p(self, rel: str) -> Path:
        return self.root / rel

    @property
    def conf(self) -> Path:
        return self._p("etc/erp-prod/gate.conf")

    @property
    def env_file(self) -> Path:
        return self._p("etc/erp-prod/prod.env")

    @property
    def docker_config(self) -> Path:
        return self._p("etc/erp-prod/docker")

    @property
    def approved(self) -> Path:
        return self._p("etc/erp-prod/approved-releases")

    @property
    def closed(self) -> Path:
        """Есть этот файл — доступ агента закрыт владельцем: ограничитель не принимает команд."""
        return self._p("etc/erp-prod/access-closed")

    @property
    def hold(self) -> Path:
        """Есть этот файл — владелец приостановил службы продукта: они остановлены и не запускаются."""
        return self._p("etc/erp-prod/hold")

    @property
    def releases(self) -> Path:
        return self._p("opt/erp-prod/releases")

    @property
    def state(self) -> Path:
        return self._p("var/lib/erp-prod")

    @property
    def access_lock(self) -> Path:
        """Команда агента держит этот файл общей блокировкой весь срок работы; отзыв доступа ждёт исключительную."""
        return self.state / "access.lock"

    @property
    def revoked(self) -> Path:
        """Версии с отозванным одобрением: второй признак отзыва, независимый от списка одобренных."""
        return self.state / "revoked-versions"

    @property
    def unsettled(self) -> Path:
        """Есть этот файл — операция Docker не завершилась вовремя, и состояние служб с тех пор не сверено."""
        return self.state / "docker-unsettled"

    @property
    def incoming(self) -> Path:
        return self.state / "incoming"

    @property
    def run(self) -> Path:
        return self.state / "run"

    @property
    def log_dir(self) -> Path:
        return self.state / "log"


@dataclasses.dataclass
class Config:
    project: str = "erp-prod"
    data_mount: str = ""          # точка монтирования диска данных; без неё службы не запускаются
    data_dir: str = ""            # каталог состояния продукта внутри диска данных
    image_prefixes: tuple[str, ...] = ()
    max_loaded_versions: int = 10
    load_idle_seconds: int = 30
    load_total_seconds: int = 120
    health_wait_seconds: int = 120
    boot_lock_wait_seconds: int = 20
    log_max_size: str = "10m"     # предел журнала контейнера, если версия не задала свой
    log_max_file: int = 5
    read_min_interval_seconds: int = 2   # не чаще одного запроса состояния за это время
    heal_interval_seconds: int = 600     # не чаще одного пересоздания нездоровой службы за это время
    boot_pass_seconds: int = 30          # сколько один проход таймера держит общую блокировку
    stop_reserve_seconds: int = 10       # отдельный срок прохода на аварийную остановку при пропаже диска
    command_lock_wait_seconds: int = 60  # сколько команда агента и одобрение ждут блокировку
    unsettled_hold_seconds: int = 600    # сколько после незавершённой операции Docker нельзя снять отметку
    external_networks: tuple[str, ...] = ()     # сети Docker вне проекта, к которым версия может подключить службы
    require_image_revision: bool = False        # метка revision образа обязана совпадать с commit описания версии
    no_recreate_windows: tuple[tuple[int, int], ...] = ()   # окна UTC в минутах суток: (начало, конец)
    switch_budget_seconds: int = 300            # срок переключения версии: запуск и ожидание здоровья


INT_KEYS = ("MAX_LOADED_VERSIONS", "LOAD_IDLE_SECONDS", "LOAD_TOTAL_SECONDS", "HEALTH_WAIT_SECONDS",
            "BOOT_LOCK_WAIT_SECONDS", "LOG_MAX_FILE", "READ_MIN_INTERVAL_SECONDS", "HEAL_INTERVAL_SECONDS",
            "BOOT_PASS_SECONDS", "STOP_RESERVE_SECONDS", "COMMAND_LOCK_WAIT_SECONDS", "UNSETTLED_HOLD_SECONDS",
            "SWITCH_BUDGET_SECONDS")


def load_config(path: Path) -> Config:
    """Читает KEY=VALUE. Файл не исполняется; неизвестные ключи — ошибка."""
    cfg = Config()
    if not path.exists():
        return cfg
    for n, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        key, sep, value = line.partition("=")
        key, value = key.strip(), value.strip()
        if not sep:
            raise GateError(f"gate.conf, строка {n}: ожидается KEY=VALUE")
        if key == "PROJECT":
            if not WORD_RE.match(value):
                raise GateError("gate.conf: недопустимое имя проекта")
            cfg.project = value
        elif key == "DATA_DIR":
            cfg.data_dir = check_abs_path(value, "DATA_DIR")
        elif key == "DATA_MOUNT":
            cfg.data_mount = check_abs_path(value, "DATA_MOUNT")
        elif key == "IMAGE_PREFIXES":
            prefixes = tuple(value.split())
            if not prefixes or any(not IMAGE_PREFIX_RE.match(p) for p in prefixes):
                raise GateError("gate.conf: IMAGE_PREFIXES — список вида домен.реестра/владелец/ через пробел")
            cfg.image_prefixes = prefixes
        elif key == "LOG_MAX_SIZE":
            if not LOG_SIZE_RE.match(value):
                raise GateError("gate.conf: LOG_MAX_SIZE — число с буквой k или m, например 10m")
            cfg.log_max_size = value
        elif key == "EXTERNAL_NETWORKS":
            names = tuple(value.split())
            if any(not WORD_RE.match(n) for n in names) or len(set(names)) != len(names):
                raise GateError("gate.conf: EXTERNAL_NETWORKS — имена сетей Docker через пробел, без повторов")
            cfg.external_networks = names
        elif key == "REQUIRE_IMAGE_REVISION":
            if value not in ("0", "1"):
                raise GateError("gate.conf: REQUIRE_IMAGE_REVISION — 0 или 1")
            cfg.require_image_revision = value == "1"
        elif key == "NO_RECREATE_WINDOWS_UTC":
            windows = []
            for item in value.split():
                hourly = HOURLY_WINDOW_RE.match(item)
                if hourly:
                    # «*:50-*:56» — одно и то же окно в каждом часе; «*:56-*:04» переходит через час.
                    first, last = int(hourly[1]), int(hourly[2])
                    if first == last:
                        raise GateError("gate.conf: NO_RECREATE_WINDOWS_UTC — начало и конец окна совпадают")
                    for hour in range(24):
                        start = hour * 60 + first
                        windows.append((start, (start + (last - first) % 60) % (24 * 60)))
                    continue
                m = WINDOW_RE.match(item)
                if not m:
                    raise GateError("gate.conf: NO_RECREATE_WINDOWS_UTC — окна вида ЧЧ:ММ-ЧЧ:ММ или "
                                    "*:ММ-*:ММ (каждый час) через пробел")
                start, end = int(m[1]) * 60 + int(m[2]), int(m[3]) * 60 + int(m[4])
                if start == end:
                    raise GateError("gate.conf: NO_RECREATE_WINDOWS_UTC — начало и конец окна совпадают")
                windows.append((start, end))
            cfg.no_recreate_windows = tuple(windows)
        elif key in INT_KEYS:
            if not value.isdigit() or int(value) <= 0:
                raise GateError(f"gate.conf: {key} должно быть положительным числом")
            if key == "LOG_MAX_FILE" and int(value) > 99:
                raise GateError("gate.conf: LOG_MAX_FILE — число до 99")
            setattr(cfg, key.lower(), int(value))
        else:
            raise GateError(f"gate.conf, строка {n}: неизвестный ключ {key}")
    if cfg.data_dir and cfg.data_mount and not (
            cfg.data_dir == cfg.data_mount or cfg.data_dir.startswith(cfg.data_mount + "/")):
        raise GateError("gate.conf: DATA_DIR должен лежать внутри DATA_MOUNT")
    if cfg.command_lock_wait_seconds < cfg.boot_pass_seconds + cfg.stop_reserve_seconds + PASS_OVERHEAD_SECONDS:
        raise GateError("gate.conf: COMMAND_LOCK_WAIT_SECONDS должно быть не меньше BOOT_PASS_SECONDS + "
                        f"STOP_RESERVE_SECONDS + {PASS_OVERHEAD_SECONDS} — иначе команда не переждёт проход таймера")
    if cfg.switch_budget_seconds < cfg.health_wait_seconds + SWITCH_SLACK_SECONDS:
        raise GateError(f"gate.conf: SWITCH_BUDGET_SECONDS должно быть не меньше HEALTH_WAIT_SECONDS + "
                        f"{SWITCH_SLACK_SECONDS} — в срок переключения входят запуск и ожидание здоровья")
    if cfg.unsettled_hold_seconds < MAX_STOP_GRACE_SECONDS + 60:
        raise GateError(f"gate.conf: UNSETTLED_HOLD_SECONDS должно быть не меньше {MAX_STOP_GRACE_SECONDS + 60} — "
                        "дольше, чем Docker может останавливать службу")
    return cfg


Runner = Callable[..., "subprocess.CompletedProcess[str]"]


def make_runner(docker_config: Path) -> Runner:
    """Запуск Docker с фиксированным окружением: учётные данные реестра — только из своего каталога.

    Команда выполняется в собственной группе процессов. По тайм-ауту завершается вся
    группа: `docker compose` — это клиент и дочерний процесс-плагин, и оставшийся плагин
    продолжал бы менять контейнеры после того, как ограничитель отпустил блокировку.
    """
    env = {"PATH": DOCKER_PATH, "HOME": "/root", "DOCKER_CONFIG": str(docker_config), "LC_ALL": "C"}

    def run(argv: Sequence[str], *, timeout: int = 600) -> "subprocess.CompletedProcess[str]":
        proc = subprocess.Popen(list(argv), stdin=subprocess.DEVNULL, text=True, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, env=env, start_new_session=True)
        try:
            out, _ = proc.communicate(timeout=timeout)
        except BaseException as exc:
            with contextlib.suppress(OSError):
                os.killpg(proc.pid, signal.SIGKILL)
            try:
                out, _ = proc.communicate(timeout=KILL_WAIT_SECONDS)
            except subprocess.TimeoutExpired:
                out = ""    # вывод держит посторонний процесс: ждать его под блокировкой нельзя
                if proc.stdout:
                    proc.stdout.close()
            if isinstance(exc, subprocess.TimeoutExpired):
                raise subprocess.TimeoutExpired(list(argv), timeout, output=out) from None
            raise
        return subprocess.CompletedProcess(list(argv), proc.returncode, out, "")

    return run


def read_approved(path: Path, strict: bool = False) -> dict[str, str]:
    """Возвращает {версия: sha256}. Строка: `версия sha256 [что угодно]`.

    Нечитаемый список означает «ничего не одобрено». strict — для действий, которые по
    этому списку что-то удаляют: нечитаемый (но существующий) список там — ошибка.
    """
    result: dict[str, str] = {}
    try:
        text = read_nofollow(path, RELEASE_LIMIT).decode("utf-8", errors="replace")
    except FileNotFoundError:
        return result
    except OSError as exc:
        if strict:
            raise GateError("список одобренных версий недоступен") from exc
        return result
    for raw in text.splitlines():
        parts = raw.split()
        if len(parts) < 2 or parts[0].startswith("#"):
            continue
        if VERSION_RE.match(parts[0]) and SHA_RE.match(parts[1]):
            result[parts[0]] = parts[1]
    return result


def read_revoked(path: Path) -> set[str]:
    """Версии с отозванным одобрением. Нечитаемый (но существующий) файл — ошибка."""
    try:
        text = read_nofollow(path, RELEASE_LIMIT).decode("utf-8", errors="replace")
    except FileNotFoundError:
        return set()
    except OSError as exc:
        raise GateError("список отозванных версий недоступен") from exc
    names = (line.split()[0] for line in text.splitlines() if line.split())
    return {name for name in names if VERSION_RE.match(name)}


def write_revoked(path: Path, versions: set[str]) -> None:
    """Список отозванных пишется заменой файла со сбросом на диск: оборванной строки в нём быть не может."""
    path.parent.mkdir(parents=True, exist_ok=True)
    write_atomic(path, "".join(name + "\n" for name in sorted(versions)).encode("utf-8"))


def mark_revoked(path: Path, version: str) -> None:
    """Вносит версию в список отозванных и подтверждает запись.

    Файл переписывается и сбрасывается на диск всегда, даже если версия в нём уже есть:
    прошлая попытка могла записать её, но не подтвердить. После записи файл перечитывается.
    """
    write_revoked(path, read_revoked(path) | {version})
    if version not in read_revoked(path):
        raise OSError(errno.EIO, "отметка об отзыве не читается после записи")


def effective_approved(paths: "Paths", strict: bool = False) -> dict[str, str]:
    """Одобренные версии: есть в списке одобренных и нет среди отозванных.

    Отзыв записывается в два независимых файла; версия считается одобренной, только если
    отзыва нет ни в одном. Если список отозванных прочитать нельзя, одобренным не считается
    ничего (strict — это ошибка, как и для списка одобренных).
    """
    approved = read_approved(paths.approved, strict)
    if not approved:
        return approved
    try:
        revoked = read_revoked(paths.revoked)
    except GateError:
        if strict:
            raise
        return {}
    return {version: sha for version, sha in approved.items() if version not in revoked}


def parse_json_strict(data: bytes) -> Any:
    """JSON без повторяющихся ключей: владелец и Docker должны видеть один и тот же документ."""
    def pairs(items: list[tuple[str, Any]]) -> dict:
        keys = [k for k, _ in items]
        if len(keys) != len(set(keys)):
            raise GateError("в описании версии повторяется ключ")
        return dict(items)

    try:
        return json.loads(data.decode("utf-8"), object_pairs_hook=pairs)
    except (UnicodeDecodeError, ValueError, RecursionError) as exc:
        raise GateError("описание версии не читается как JSON") from exc


# ── проверка описания служб ────────────────────────────────────────────────
TOP_KEYS = {"services", "networks"}
SERVICE_KEYS = {
    "image", "command", "entrypoint", "environment", "env_file", "restart", "healthcheck",
    "depends_on", "networks", "ports", "expose", "volumes", "read_only", "user",
    "working_dir", "stop_grace_period", "stop_signal", "init", "hostname",
    "mem_limit", "cpus", "pids_limit", "shm_size", "cap_drop", "security_opt", "logging",
}
PORT_KEYS = {"target", "published", "protocol", "host_ip"}
LOG_OPTION_KEYS = {"max-size", "max-file"}


def _any_text(value: Any, test: Callable[[str], bool]) -> bool:
    """Верно, если условие выполняется хотя бы для одной строки документа, включая ключи."""
    if isinstance(value, str):
        return test(value)
    if isinstance(value, dict):
        return any(_any_text(k, test) or _any_text(v, test) for k, v in value.items())
    if isinstance(value, list):
        return any(_any_text(v, test) for v in value)
    return False


def log_bytes(size: str) -> int:
    """Размер вида 10m или 512k в байтах."""
    return int(size[:-1]) * (1024 if size[-1] == "k" else 1024 * 1024)


def _not_plain(text: str) -> bool:
    return any(not " " <= ch <= "~" for ch in text)


def validate_compose(doc: Any, data_dir: str, env_file: str, image_prefixes: Sequence[str],
                     external_networks: Sequence[str] = ()) -> list[str]:
    """Проверяет описание служб по перечню разрешённого. Файлы и Docker не трогает.

    Это страховка от ошибки, а не песочница: основная защита — одобрение
    версии владельцем сервера.
    """
    problems: list[str] = []
    if not isinstance(doc, dict):
        return ["описание служб должно быть объектом JSON"]
    for key in doc:
        if key not in TOP_KEYS:
            problems.append(f"раздел {key!r} не разрешён")
    if _any_text(doc, lambda text: "$" in text):
        problems.append("знак $ запрещён: подстановка переменных не используется")
    if _any_text(doc, _not_plain):
        # Невидимые и похожие по начертанию символы владелец не отличил бы при одобрении.
        problems.append("в описании служб допустимы только печатные символы ASCII")
    services = doc.get("services")
    if not isinstance(services, dict) or not services:
        return problems + ["нет служб"]
    if not data_dir:
        problems.append("в gate.conf не задан DATA_DIR")
    if not image_prefixes:
        problems.append("в gate.conf не задан IMAGE_PREFIXES")
    networks = doc.get("networks") or {}
    if not isinstance(networks, dict):
        problems.append("раздел networks должен быть объектом")
        networks = {}
    external_names: list[str] = []
    for nname, ndef in networks.items():
        if not WORD_RE.match(str(nname)):
            problems.append(f"сеть с недопустимым именем: {nname!r}")
        if isinstance(ndef, dict) and "external" in ndef:
            # Сеть вне проекта: ограничитель её не создаёт и не удаляет. Имя — только из списка
            # владельца сервера: по этой сети служба дотягивается до соседних контейнеров.
            target = ndef.get("name")
            if set(ndef) != {"external", "name"} or ndef["external"] is not True \
                    or not isinstance(target, str) or not WORD_RE.match(target):
                problems.append(f"сеть {nname}: внешняя сеть задаётся только полями external: true и name")
            elif target not in external_networks:
                problems.append(f"сеть {nname}: внешней сети {target} нет в EXTERNAL_NETWORKS")
            else:
                if target in external_names:
                    problems.append(f"сеть {nname}: внешняя сеть {target} объявлена дважды")
                external_names.append(target)
        elif ndef not in (None, {}) and (not isinstance(ndef, dict) or set(ndef) - {"internal"}
                                         or not isinstance(ndef.get("internal"), bool)):
            problems.append(f"сеть {nname}: разрешена только настройка internal или внешняя сеть из списка")

    for name, svc in services.items():
        if not WORD_RE.match(str(name)):
            problems.append(f"служба с недопустимым именем: {name!r}")
            continue
        if not isinstance(svc, dict):
            problems.append(f"{name}: описание службы должно быть объектом")
            continue
        for key in svc:
            if key not in SERVICE_KEYS:
                problems.append(f"{name}: поле {key!r} не разрешено")
        image = svc.get("image")
        if not isinstance(image, str) or not IMAGE_REF_RE.match(image):
            problems.append(f"{name}: image должен быть вида домен.реестра/имя@sha256:… — по хэшу, без метки")
        elif not any(image.startswith(p) for p in image_prefixes):
            problems.append(f"{name}: образ не из разрешённых реестров (IMAGE_PREFIXES)")
        if svc.get("read_only") is not True:
            problems.append(f"{name}: нужно read_only: true — служба пишет только в каталоги диска данных и tmpfs")
        if svc.get("restart", "no") != "no":
            problems.append(f"{name}: restart допустим только no — после сбоя и перезагрузки службы "
                            "поднимает erp-prod-boot, проверяя одобрение и диск данных")
        grace = svc.get("stop_grace_period")
        if grace is not None and not (isinstance(grace, str) and re.match(r"^[1-9][0-9]{0,2}s$", grace)
                                      and int(grace[:-1]) <= MAX_STOP_GRACE_SECONDS):
            problems.append(f"{name}: stop_grace_period — число секунд с буквой s, не больше "
                            f"{MAX_STOP_GRACE_SECONDS}s")
        for opt in svc.get("security_opt") or []:
            if opt != "no-new-privileges:true":
                problems.append(f"{name}: security_opt {opt!r} не разрешён")
        logging = svc.get("logging")
        if logging is not None:
            options = logging.get("options", {}) if isinstance(logging, dict) else None
            if not isinstance(logging, dict) or set(logging) - {"driver", "options"} \
                    or logging.get("driver", "json-file") not in ("json-file", "local") \
                    or not isinstance(options, dict) or set(options) - LOG_OPTION_KEYS \
                    or not LOG_SIZE_RE.match(str(options.get("max-size", "1m"))) \
                    or not re.match(r"^[1-9][0-9]?$", str(options.get("max-file", "1"))):
                problems.append(f"{name}: logging — только драйвер json-file или local и параметры "
                                "max-size (например 10m) и max-file (число до 99)")
        for ef in svc.get("env_file") or []:
            if ef != env_file:
                problems.append(f"{name}: env_file разрешён только строкой {env_file}")
        for port in svc.get("ports") or []:
            if not isinstance(port, dict) or set(port) - PORT_KEYS or "target" not in port:
                problems.append(f"{name}: порт задаётся объектом с полями target, published, protocol, host_ip")
        svc_networks = svc.get("networks", [])
        if not isinstance(svc_networks, list) or any(not isinstance(n, str) or n not in networks
                                                     for n in svc_networks) \
                or len(set(svc_networks)) != len(svc_networks):
            problems.append(f"{name}: networks — список имён сетей, объявленных в разделе networks, без повторов")
        targets: set[str] = set()
        for vol in svc.get("volumes") or []:
            if not isinstance(vol, dict):
                problems.append(f"{name}: том задаётся объектом")
                continue
            kind, src, target = vol.get("type"), vol.get("source"), vol.get("target")
            if not isinstance(target, str) or not PATH_RE.match(target) or target in targets:
                problems.append(f"{name}: target тома должен быть абсолютным путём из простых имён, без повторов")
            else:
                targets.add(target)
            if kind == "bind":
                if set(vol) - {"type", "source", "target", "read_only", "bind"} \
                        or not isinstance(vol.get("read_only", False), bool):
                    problems.append(f"{name}: лишние или неверные поля у каталога хоста")
                ok = bool(data_dir) and isinstance(src, str) and bool(PATH_RE.match(src)) \
                    and not any(p in (".", "..") for p in src.split("/")) \
                    and (src == data_dir or src.startswith(data_dir + "/"))
                if not ok:
                    problems.append(f"{name}: каталог хоста {src!r} вне каталога данных")
                if vol.get("bind") != {"create_host_path": False}:
                    problems.append(f"{name}: для каталога хоста нужно bind.create_host_path=false")
            elif kind == "tmpfs":
                if set(vol) - {"type", "target"}:
                    problems.append(f"{name}: у tmpfs допустимы только поля type и target")
            else:
                problems.append(f"{name}: тип тома {kind!r} не разрешён — состояние хранится "
                                "только в каталогах диска данных")
    return problems


def expected_mounts(svc: dict) -> set[tuple[str, str, str, bool]]:
    """Монтирования службы по описанию: (тип, источник, цель, запись разрешена)."""
    result = set()
    for vol in svc.get("volumes") or []:
        if vol["type"] == "bind":
            result.add(("bind", vol["source"], vol["target"], not vol.get("read_only", False)))
        else:
            result.add(("tmpfs", "", vol["target"], True))
    return result


def external_network_names(compose: dict) -> list[str]:
    """Имена внешних сетей Docker, названных в описании служб."""
    networks = compose.get("networks")
    if not isinstance(networks, dict):
        return []
    return sorted({ndef["name"] for ndef in networks.values()
                   if isinstance(ndef, dict) and ndef.get("external") is True and isinstance(ndef.get("name"), str)})


def expected_networks(compose: dict, service: str, project: str) -> set[str]:
    """Сети Docker, к которым по описанию подключена служба: внешние — по имени, свои — с именем проекта."""
    networks = compose.get("networks") or {}
    result = set()
    for key in compose["services"][service].get("networks") or ["default"]:
        ndef = networks.get(key)
        if isinstance(ndef, dict) and ndef.get("external") is True:
            result.add(ndef["name"])
        else:
            result.add(f"{project}_{key}")
    return result


@dataclasses.dataclass(frozen=True)
class Release:
    """Один снимок описания версии: хэш и содержимое получены из одного чтения."""
    version: str
    sha: str
    doc: dict

    @property
    def compose(self) -> dict:
        return self.doc["compose"]

    @property
    def images(self) -> list[str]:
        return sorted({svc["image"] for svc in self.compose["services"].values()})


def session_limit(uid: str, cgroup_file: Path = Path("/proc/self/cgroup"),
                  cgroup_root: Path = Path("/sys/fs/cgroup")) -> str:
    """Строка для status: действует ли предел процессов для сеансов учётной записи выкладки.

    Предел задаёт установка (TasksMax группы user-<uid>.slice). Он работает, только если
    systemd поместил SSH-сеанс в эту группу; здесь это видно по собственному процессу.
    """
    unit = f"user-{uid}.slice"
    try:
        lines = cgroup_file.read_text(encoding="ascii", errors="replace").splitlines()
        path = next((line.split("::", 1)[1] for line in lines if line.startswith("0::")), "")
        parts = [part for part in path.split("/") if part]
        if not uid.isdigit() or unit not in parts:
            return f"соединения агента: ПРЕДЕЛ НЕ ДЕЙСТВУЕТ — сеанс вне группы {unit}"
        base = cgroup_root.joinpath(*parts[:parts.index(unit) + 1])
        limit = (base / "pids.max").read_text(encoding="ascii").strip()
        used = (base / "pids.current").read_text(encoding="ascii").strip()
        events = dict(line.split()[:2] for line in (base / "pids.events").read_text(encoding="ascii").splitlines()
                      if len(line.split()) >= 2)
    except (OSError, ValueError):
        return "соединения агента: предел определить не удалось"
    hits = events.get("max", "")
    if not limit.isdigit() or not used.isdigit() or not hits.isdigit():
        return f"соединения агента: ПРЕДЕЛ НЕ ЗАДАН — в группе {unit} он равен {limit[:20]}"
    return (f"соединения агента: занято {used} из {limit} процессов и потоков, "
            f"отказов по пределу {hits} (группа {unit})")


class Gate:
    def __init__(self, paths: Paths | None = None, config: Config | None = None,
                 runner: Runner | None = None, out=None,
                 ismount: Callable[[str], bool] = os.path.ismount,
                 mountpoints: Callable[[], list[str]] = read_mountpoints,
                 clock: Callable[[], float] = time.time,
                 monotonic: Callable[[], float] = time.monotonic) -> None:
        self.paths = paths or Paths()
        self.cfg = config if config is not None else load_config(self.paths.conf)
        self._runner = runner or make_runner(self.paths.docker_config)
        self.out = out or sys.stdout
        self.ismount = ismount
        self.mountpoints = mountpoints
        self.clock = clock
        self.monotonic = monotonic
        self._switch_until: float | None = None  # конец срока переключения версии командой агента; None — срока нет
        self.ignore_windows = False     # только команда владельца erp-prod-apply --ignore-windows
        self._held_dev: int | None = None
        self._deadline: float | None = None     # конец бюджета прохода таймера; None — бюджета нет
        self._reserve_until: float | None = None    # конец резерва прохода на аварийную остановку

    def run(self, argv: Sequence[str], timeout: int) -> subprocess.CompletedProcess:
        """Вызов Docker. В проходе таймера время вызова ограничено остатком бюджета прохода."""
        if self._deadline is not None:
            left = self._deadline - time.monotonic()
            if left <= 0:
                raise GateError(f"проход не уложился в {self.cfg.boot_pass_seconds} с; "
                                "его продолжит следующая проверка")
            timeout = max(1, min(timeout, math.ceil(left)))
        elif self._switch_until is not None:
            # Команда агента при заданных окнах: все вызовы Docker вместе укладываются в один срок.
            # Остаток не округляется вверх: вызов не должен пережить срок.
            left = self._switch_until - self.monotonic()
            if left <= 0:
                raise subprocess.TimeoutExpired(list(argv), 0)
            timeout = min(timeout, left)
        return self._runner(argv, timeout=timeout)

    # ── вспомогательное ────────────────────────────────────────────────────
    def say(self, text: str = "") -> None:
        try:
            print(text, file=self.out, flush=True)
        except OSError:
            pass    # клиент отключился: команда доводится до конца, итог останется в журнале

    def state(self) -> dict[str, str]:
        """current — что запускали последним; good — последняя подтверждённо рабочая версия."""
        try:
            data = json.loads(read_nofollow(self.paths.state / "state.json", RELEASE_LIMIT).decode("utf-8"))
        except (OSError, ValueError):
            data = {}
        clean = {}
        for key in ("current", "good", "prev_good"):
            value = data.get(key, "") if isinstance(data, dict) else ""
            clean[key] = value if isinstance(value, str) and VERSION_RE.match(value) else ""
        phase = data.get("phase", "") if isinstance(data, dict) else ""
        clean["phase"] = phase if phase in ("ok", "deploying", "failed") else ""
        op = data.get("op", "") if isinstance(data, dict) else ""
        clean["op"] = op if isinstance(op, str) and OP_RE.match(op) else ""
        kind = data.get("op_kind", "") if isinstance(data, dict) else ""
        clean["op_kind"] = kind if kind in ("deploy", "redeploy") else ""
        # Версия, выкладка которой не удалась или оборвалась последней; пусто после успешной выкладки.
        failed = data.get("last_failed", "") if isinstance(data, dict) else ""
        clean["last_failed"] = failed if isinstance(failed, str) and VERSION_RE.match(failed) else ""
        return clean

    def _set_state(self, **changes: str) -> None:
        state = {**self.state(), **changes}
        self.paths.state.mkdir(parents=True, exist_ok=True)
        write_atomic(self.paths.state / "state.json", (json.dumps(state, ensure_ascii=False) + "\n").encode())

    def release_dir(self, version: str) -> Path:
        if not VERSION_RE.match(version):
            raise GateError("недопустимое имя версии")
        return self.paths.releases / version

    def snapshot(self, version: str) -> Release:
        """Читает описание версии один раз: хэш и разобранный документ — из одних и тех же байтов."""
        try:
            raw = read_nofollow(self.release_dir(version) / "release.json", RELEASE_LIMIT)
        except OSError as exc:
            raise GateError(f"версия {version} не загружена") from exc
        return Release(version, hashlib.sha256(raw).hexdigest(), self._check_release(parse_json_strict(raw), version))

    def loaded_versions(self) -> list[str]:
        if not self.paths.releases.exists():
            return []
        return sorted(p.name for p in self.paths.releases.iterdir()
                      if p.is_dir() and not p.is_symlink() and VERSION_RE.match(p.name)
                      and (p / "release.json").exists())

    def used_versions(self) -> set[str]:
        """Имена, которые уже занимались: повторно под ними ничего не загружается."""
        try:
            text = read_nofollow(self.paths.state / "used-versions", 16 * RELEASE_LIMIT).decode("utf-8")
        except FileNotFoundError:
            return set()
        except (OSError, ValueError) as exc:
            # Без этого списка имя удалённой версии можно было бы занять заново: приём закрыт.
            raise GateError("список использованных имён версий недоступен; "
                            "приём версий закрыт до проверки владельцем сервера") from exc
        return {line.strip() for line in text.splitlines() if VERSION_RE.match(line.strip())}

    def _require_approved(self, rel: Release) -> None:
        approved_sha = effective_approved(self.paths).get(rel.version)
        if approved_sha is None:
            raise GateError(f"версия {rel.version} не одобрена: sudo erp-prod-approve {rel.version}")
        if approved_sha != rel.sha:
            raise GateError(f"одобрено другое описание версии {rel.version}: контрольные суммы не совпадают")

    def compose_problems(self, rel: Release) -> list[str]:
        return validate_compose(rel.compose, self.cfg.data_dir, str(self.paths.env_file), self.cfg.image_prefixes,
                                self.cfg.external_networks)

    def _write_run(self, rel: Release) -> Path:
        """Описание для Docker строится из снимка версии: метки, политика перезапуска и пределы журнала задаёт ограничитель."""
        doc = copy.deepcopy(rel.compose)
        for svc in doc["services"].values():
            svc["labels"] = {LABEL_VERSION: rel.version, LABEL_SHA: rel.sha}
            svc["restart"] = "no"
            logging = dict(svc.get("logging") or {})
            options = dict(logging.get("options") or {})
            size = str(options.get("max-size", self.cfg.log_max_size))
            if log_bytes(size) > log_bytes(self.cfg.log_max_size):
                size = self.cfg.log_max_size
            files = min(int(options.get("max-file", self.cfg.log_max_file)), self.cfg.log_max_file)
            svc["logging"] = {"driver": logging.get("driver", "json-file"),
                              "options": {"max-size": size, "max-file": str(files)}}
        run_dir = self.paths.run / rel.version
        run_dir.mkdir(parents=True, exist_ok=True)
        os.chmod(run_dir, 0o700)
        expected = {"empty.env": b"",
                    "compose.json": json.dumps(doc, ensure_ascii=True, indent=1, sort_keys=True).encode()}
        for name, data in expected.items():
            try:
                same = read_nofollow(run_dir / name, 4 * RELEASE_LIMIT) == data
            except OSError:
                same = False
            if not same:
                write_atomic(run_dir / name, data)
        return run_dir

    def _compose(self, rel: Release) -> list[str]:
        """Команда compose. Описание каждый раз сверяется со снимком версии: готовым файлам на диске доверия нет."""
        run_dir = self._write_run(rel)
        return ["docker", "compose", "-p", self.cfg.project, "-f", str(run_dir / "compose.json"),
                "--project-directory", str(run_dir), "--env-file", str(run_dir / "empty.env")]

    def _oplog(self, title: str, text: str) -> None:
        """Вывод Docker остаётся на сервере, клиенту не уходит."""
        stamp = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")
        append_log(self.paths.log_dir / "operations.log",
                   f"\n===== {stamp} {title} =====\n{text[-200_000:]}\n", 2 * GATE_LOG_LIMIT)

    def _run_quiet(self, title: str, argv: Sequence[str], timeout: int) -> tuple[int, str]:
        """Код возврата и вывод; тайм-аут считается сбоем (код 124), а не исключением."""
        changing = any(word in argv for word in ("up", "start", "stop", "rm", "down"))
        earlier = 0
        if changing:
            earlier = self._unsettled_hold()    # срок более ранней операции, конца которой не дождались
            self.mark_unsettled(title)
        try:
            res = self.run(argv, timeout=timeout)
        except subprocess.TimeoutExpired:
            self._oplog(title, "тайм-аут")
            if changing:
                # Исход неизвестен с этой минуты: срок отсчитывается заново, от потери ответа.
                self._write_unsettled(title, int(time.time()) + self.cfg.unsettled_hold_seconds, strict=False)
            return 124, ""
        if changing:
            # Клиент дождался ответа движка об успехе: у этой операции незавершённого нет, и
            # в силе остаётся только срок более ранней операции, если он не истёк. Ошибка
            # клиента (в том числе обрыв связи с движком) успеха не подтверждает: срок
            # отсчитывается заново. Саму отметку по-прежнему снимает только сверка служб.
            hold = int(time.time()) + self.cfg.unsettled_hold_seconds if res.returncode != 0 \
                else (earlier if earlier > time.time() else 0)
            self._write_unsettled(title, hold, strict=False)
        self._oplog(title, res.stdout or "")
        return res.returncode, res.stdout or ""

    def mark_unsettled(self, title: str) -> None:
        """Отметка «службы меняются и с тех пор не сверены» ставится до операции Docker.

        Клиент может не дождаться конца операции или погибнуть, а движок — довести её до
        конца позже. Поэтому отметка пишется заранее вместе со сроком, раньше которого её
        нельзя снять (UNSETTLED_HOLD_SECONDS — дольше, чем движок может останавливать
        службу). Срок отменяется, только когда клиент дождался ответа движка. Если отметку
        записать нельзя, операция не начинается.
        """
        self._write_unsettled(title, int(time.time()) + self.cfg.unsettled_hold_seconds, strict=True)

    def _write_unsettled(self, title: str, hold_until: int, strict: bool) -> None:
        stamp = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")
        try:
            self.paths.state.mkdir(parents=True, exist_ok=True)
            write_atomic(self.paths.unsettled, f"{stamp} {title}\nhold {hold_until}\n".encode("utf-8"))
        except UnsyncedError:
            pass    # отметка действует; после перезагрузки незавершённых операций движка нет
        except OSError as exc:
            if strict:
                raise GateError("не удалось отметить начало операции Docker; операция не запущена") from exc

    def _unsettled_hold(self) -> int:
        """Срок, до которого отметку нельзя снять; 0 — срока нет или отметки нет.

        Отметка, которую не удалось прочитать, считается бессрочной: её нельзя снять.
        """
        try:
            text = read_nofollow(self.paths.unsettled, 4096).decode("utf-8", errors="replace")
        except FileNotFoundError:
            return 0
        except OSError:
            return 2 ** 62
        for line in text.splitlines():
            parts = line.split()
            if len(parts) == 2 and parts[0] == "hold" and parts[1].isdigit():
                return int(parts[1])
        return 0

    def clear_unsettled(self) -> bool:
        """Состояние служб сверено с одобренным описанием: отметка снимается.

        Не снимается, пока не истёк срок после операции, конца которой клиент не дождался:
        движок мог ещё не закончить её, и нынешняя сверка ничего не говорит о её итоге.
        """
        if self._unsettled_hold() > time.time():
            return False
        with contextlib.suppress(OSError):   # не снялась — остаётся: это безопасная сторона
            os.unlink(self.paths.unsettled)
        return True

    # ── диск данных ────────────────────────────────────────────────────────
    def check_data_disk(self, compose: dict) -> None:
        """Состояние живёт только на смонтированном диске данных; без него службы не запускаются.

        Пауза владельца проверяется здесь же: эта проверка стоит перед каждым запуском служб и
        повторяется после него, поэтому пауза закрывает deploy, rollback, restart и таймер, а
        включённая посреди запуска — останавливает уже запущенное.
        """
        if self.on_hold():
            raise GateError(HOLD_TEXT)
        mount, data_dir = self.cfg.data_mount, self.cfg.data_dir
        if not mount or not data_dir:
            raise GateError("в gate.conf не заданы DATA_MOUNT и DATA_DIR")
        if not self.ismount(mount):
            raise GateError(f"диск данных {mount} не смонтирован")
        mount_real, data_real = os.path.realpath(mount), os.path.realpath(data_dir)
        if not os.path.isdir(data_real):
            raise GateError(f"каталога данных {data_dir} нет")
        mount_dev = os.stat(mount_real).st_dev
        points = [os.path.realpath(p) for p in self.mountpoints()]

        def on_disk(real: str) -> bool:
            inside = real == mount_real or real.startswith(mount_real.rstrip("/") + "/")
            return inside and os.stat(real).st_dev == mount_dev

        if not on_disk(data_real):
            raise GateError(f"каталог данных {data_dir} лежит не на диске данных {mount}")
        for svc in compose["services"].values():
            for vol in svc.get("volumes") or []:
                if vol.get("type") != "bind":
                    continue
                src = vol["source"]
                real = os.path.realpath(src)
                if not os.path.isdir(real):
                    raise GateError(f"каталога {src} нет: его создаёт владелец сервера")
                if not (real == data_real or real.startswith(data_real + "/")) or not on_disk(real):
                    raise GateError(f"каталог {src} ведёт за пределы каталога данных")
                if any(p.startswith(real + "/") for p in points):
                    raise GateError(f"внутри каталога {src} смонтирована другая файловая система")

    def hold_confirmed(self) -> bool:
        """Пауза включена, и остановка служб была подтверждена командой erp-prod-hold on (код 0)."""
        try:
            text = read_nofollow(self.paths.hold, 4096).decode("utf-8", errors="replace")
        except OSError:
            return False
        return any(line.startswith(HOLD_CONFIRMED_PREFIX) for line in text.splitlines()[1:])

    def hold_status_text(self) -> str:
        """Пауза и подтверждение остановки сообщаются раздельно: признак паузы сам ничего не останавливает."""
        try:
            running = bool(self.running_containers())
        except (GateError, OSError, subprocess.TimeoutExpired):
            running = None
        if running:
            return ("пауза ВКЛЮЧЕНА, но службы продукта ещё РАБОТАЮТ: повторите sudo erp-prod-hold on "
                    "и дождитесь кода 0")
        if running is None:
            return ("пауза ВКЛЮЧЕНА, запуск служб запрещён; состояние служб Docker не сообщил: "
                    "повторите sudo erp-prod-hold on и дождитесь кода 0")
        if not self.hold_confirmed():
            return ("пауза ВКЛЮЧЕНА, запуск служб запрещён, но их остановка НЕ подтверждена: "
                    "повторите sudo erp-prod-hold on и дождитесь кода 0")
        return "пауза ВКЛЮЧЕНА: службы продукта остановлены и не запускаются"

    def on_hold(self) -> bool:
        """Пауза действует, пока на месте файла есть что угодно, включая ссылку или каталог.

        Паузы нет, только если файла точно нет: при любой другой ошибке проверки (сбой диска,
        нет доступа) она считается действующей — запуск служб вслепую опаснее отказа.
        """
        try:
            os.lstat(self.paths.hold)
        except (FileNotFoundError, NotADirectoryError):
            return False
        except OSError:
            return True
        return True

    @contextlib.contextmanager
    def data_disk_held(self, compose: dict):
        """Проверяет диск данных и держит его занятым на время запуска: размонтировать его в это время нельзя."""
        self.check_data_disk(compose)
        fd = os.open(os.path.realpath(self.cfg.data_dir), os.O_RDONLY | os.O_DIRECTORY)
        try:
            self._held_dev = os.fstat(fd).st_dev
            self.check_data_disk(compose)   # удерживается именно проверенный диск
            yield
        finally:
            self._held_dev = None
            os.close(fd)

    def _disk_lost(self, compose: dict) -> str:
        """Пустая строка, если после запуска на месте тот же диск данных; иначе причина."""
        try:
            self.check_data_disk(compose)
            dev = os.stat(os.path.realpath(self.cfg.data_dir)).st_dev
        except (GateError, OSError) as exc:
            return str(exc)
        if self._held_dev is not None and dev != self._held_dev:
            return "каталог данных оказался на другой файловой системе"
        return ""

    def _stop_if_disk_lost(self, rel: Release) -> list[str]:
        """Если диск данных пропал во время запуска, службы останавливаются: без него они не работают.

        Остановка подтверждается по состоянию контейнеров и повторяется: Docker может
        ещё завершать запуск, принятый до неё.
        """
        lost = self._disk_lost(rel.compose)
        if not lost:
            return []
        stopped = False
        with self._emergency():
            for _ in range(3):
                try:
                    self._run_quiet(f"stop {rel.version}", self._compose(rel) + ["stop"], 300)
                    stopped = not [row for row in self._containers(rel)
                                   if str(row.get("State", "")) not in ("exited", "created", "dead")]
                except (GateError, subprocess.TimeoutExpired):
                    stopped = False
                if stopped:
                    break
        what = "пауза включена во время запуска" if self.on_hold() else f"диск данных пропал во время запуска ({lost})"
        return [what + "; " + ("службы остановлены" if stopped else "ОСТАНОВИТЬ СЛУЖБЫ НЕ УДАЛОСЬ")]

    @contextlib.contextmanager
    def _emergency(self):
        """Аварийная остановка в проходе таймера идёт в свой срок, который обычная работа прохода
        израсходовать не может. Срок один на проход и не продлевается."""
        saved, saved_switch = self._deadline, self._switch_until
        self._switch_until = None       # срок переключения аварийную остановку не ограничивает
        if saved is not None:
            if self._reserve_until is None:
                self._reserve_until = time.monotonic() + self.cfg.stop_reserve_seconds
            self._deadline = self._reserve_until
        try:
            yield
        finally:
            self._deadline, self._switch_until = saved, saved_switch

    # ── приём описания версии в карантин ───────────────────────────────────
    @staticmethod
    def _check_release(doc: Any, version: str) -> dict:
        if not isinstance(doc, dict) or set(doc) - {"version", "commit", "created", "compose"}:
            raise GateError("описание версии: допустимы только поля version, commit, created, compose")
        if doc.get("version") != version:
            raise GateError("версия в описании не совпадает с именем в команде")
        for key in ("commit", "created"):
            if not re.match(r"^[A-Za-z0-9:+.T-]{0,64}$", str(doc.get(key, ""))):
                raise GateError(f"описание версии: недопустимое значение {key}")
        compose = doc.get("compose")
        if not isinstance(compose, dict) or not isinstance(compose.get("services"), dict) \
                or not all(isinstance(s, dict) and isinstance(s.get("image"), str)
                           for s in compose["services"].values()):
            raise GateError("описание версии: нет раздела compose со службами и образами")
        return doc

    def load(self, version: str, stream) -> None:
        target = self.release_dir(version)
        self.paths.incoming.mkdir(parents=True, exist_ok=True)
        # Одновременно принимается одно описание; эксплуатационные команды при этом не блокируются.
        with self._lock("load.lock", "уже идёт приём другого описания версии"):
            if target.exists() or version in self.used_versions():
                raise GateError(f"имя версии {version} уже использовалось; описание версии не заменяется, "
                                "возьмите новое имя")
            if len(self.loaded_versions()) >= self.cfg.max_loaded_versions:
                raise GateError("слишком много загруженных версий: удалите ненужные командой discard")
            raw = self._receive(stream)
            rel = Release(version, hashlib.sha256(raw).hexdigest(),
                          self._check_release(parse_json_strict(raw), version))
            problems = self.compose_problems(rel)
            if problems:
                raise GateError("описание служб не прошло проверку:\n  - " + "\n  - ".join(problems))
            work = Path(tempfile.mkdtemp(prefix="release-", dir=self.paths.incoming))
            try:
                write_atomic(work / "release.json", raw)
                self.paths.releases.mkdir(parents=True, exist_ok=True)
                with self._lock(wait_seconds=self.cfg.command_lock_wait_seconds):
                    if target.exists() or version in self.used_versions():
                        raise GateError(f"имя версии {version} уже использовалось")
                    append_nofollow(self.paths.state / "used-versions", version + "\n", durable=True)
                    os.replace(work, target)
                    sync_dir(self.paths.releases)
            except BaseException:
                shutil.rmtree(work, ignore_errors=True)
                raise
        self.say(f"версия {version} принята в карантин")
        self.say(f"sha256 описания: {rel.sha}")
        self.say(f"commit: {rel.doc.get('commit') or '—'}; образов: {len(rel.images)}")
        self.say(f"ждёт одобрения владельцем сервера: sudo erp-prod-approve {version}")

    def _receive(self, stream) -> bytes:
        """Читает описание версии в память с пределами размера, простоя и общего времени."""
        chunks: list[bytes] = []
        size = 0
        deadline = time.monotonic() + self.cfg.load_total_seconds
        try:
            fd = stream.fileno()
        except (AttributeError, OSError, ValueError):
            fd = None
        while True:
            if time.monotonic() > deadline:
                raise GateError("описание версии не было передано за отведённое время")
            if fd is not None:
                ready, _, _ = select.select([fd], [], [], self.cfg.load_idle_seconds)
                if not ready:
                    raise GateError("передача описания версии остановилась")
                chunk = os.read(fd, 65536)
            else:
                chunk = stream.read(65536)
            if not chunk:
                break
            size += len(chunk)
            if size > RELEASE_LIMIT:
                raise GateError("описание версии больше 1 МБ")
            chunks.append(chunk)
        if size == 0:
            raise GateError("описание версии пусто: подайте его на стандартный ввод")
        return b"".join(chunks)

    def cmd_discard(self, version: str) -> None:
        state = self.state()
        target = self.release_dir(version)
        if not target.exists():
            raise GateError(f"версия {version} не загружена")
        if version in (state["current"], state["good"], state["prev_good"]):
            raise GateError("нельзя удалить текущую версию и рабочие версии, на которые возможен откат")
        shutil.rmtree(target)
        sync_dir(self.paths.releases)
        shutil.rmtree(self.paths.run / version, ignore_errors=True)
        self.say(f"версия {version} удалена; её имя повторно использовать нельзя")

    # ── подготовка одобренной версии к запуску ─────────────────────────────
    def _pull(self, rel: Release) -> None:
        """Скачивает образы по хэшам из одобренного описания и проверяет объявленные ими тома."""
        pulled: set[str] = set()
        for name, svc in sorted(rel.compose["services"].items()):
            ref = svc["image"]
            if ref not in pulled:
                # Образ назван по хэшу: если он уже есть на сервере, это тот же образ, и реестр
                # не нужен — выкладка и возврат версии не зависят от его доступности.
                present = self.run(["docker", "image", "inspect", "--format", "{{.Id}}", ref], timeout=60)
                if present.returncode != 0:
                    code, _ = self._run_quiet(f"pull {rel.version}", ["docker", "pull", ref], 1800)
                    if code != 0:
                        raise GateError("не удалось скачать образ из реестра; подробности в журнале на сервере")
                pulled.add(ref)
            code, text = self._run_quiet(f"inspect {rel.version}", ["docker", "image", "inspect", "--format",
                                                                    "{{json .Config.Volumes}}", ref], 60)
            try:
                declared = json.loads(text.strip() or "null") if code == 0 else None
            except ValueError:
                code, declared = 1, None
            if code != 0 or not isinstance(declared, (dict, type(None))):
                raise GateError("не удалось прочитать сведения об образе; подробности в журнале на сервере")
            mounted = {vol.get("target") for vol in svc.get("volumes") or []}
            missing = sorted(p for p in (declared or {}) if p not in mounted)
            if missing:
                raise GateError(f"{name}: образ хранит данные в {', '.join(missing)} — подключите эти пути "
                                "каталогами диска данных или tmpfs, иначе Docker создаст том на системном диске")
            if self.cfg.require_image_revision:
                self._check_revision(rel, name, ref)

    def _check_revision(self, rel: Release, name: str, ref: str) -> None:
        """Метка revision образа должна совпадать с commit описания версии.

        Это сверка согласованности, а не происхождения: метку ставит сборка образа.
        """
        commit = str(rel.doc.get("commit", ""))
        if not COMMIT_RE.match(commit):
            raise GateError("в описании версии commit должен быть полным хэшем коммита (40 знаков): "
                            "по нему сверяется метка образа")
        code, text = self._run_quiet(f"inspect {rel.version}", ["docker", "image", "inspect", "--format",
                                                                "{{json .Config.Labels}}", ref], 60)
        try:
            labels = json.loads(text.strip() or "null") if code == 0 else None
        except ValueError:
            code, labels = 1, None
        if code != 0 or not isinstance(labels, (dict, type(None))):
            raise GateError("не удалось прочитать сведения об образе; подробности в журнале на сервере")
        if (labels or {}).get(REVISION_LABEL) != commit:
            raise GateError(f"{name}: метка {REVISION_LABEL} образа не совпадает с commit описания версии")

    def check_networks(self, rel: Release) -> None:
        """Внешние сети из описания должны существовать: ограничитель их не создаёт."""
        for network in external_network_names(rel.compose):
            res = self.run(["docker", "network", "inspect", "--format", "{{.Name}}", network], timeout=60)
            if res.returncode != 0 or (res.stdout or "").strip() != network:
                raise GateError(f"внешней сети {network} на сервере нет: её создаёт владелец сервера")

    def foreign_twins(self, rel: Release) -> list[str]:
        """Чужие работающие контейнеры, занявшие в общей сети имя службы этой версии.

        Compose даёт контейнеру сетевое имя его службы. Если в той же внешней сети работает контейнер
        другого проекта с таким же именем службы, запросы по этому имени делятся между ним и службой
        ограничителя, а фоновые задания выполняются дважды. Так выглядит прежний экземпляр службы,
        запущенный в обход ограничителя. Свои сети проекта чужим контейнерам недоступны.
        """
        found: list[str] = []
        for network in external_network_names(rel.compose):
            for service in sorted(rel.compose["services"]):
                res = self.run(["docker", "ps", "--filter", f"network={network}",
                                "--filter", f"label=com.docker.compose.service={service}",
                                "--format", '{{.Names}}\t{{.Label "com.docker.compose.project"}}'], timeout=60)
                if res.returncode != 0:
                    raise GateError(f"не удалось опросить контейнеры сети {network}")
                for line in (res.stdout or "").splitlines():
                    name, _, project = line.strip().partition("\t")
                    if name and project != self.cfg.project:
                        shown = name if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", name) else "контейнер"
                        text = f"{shown} (служба {service}, сеть {network})"
                        if text not in found:
                            found.append(text)
        return found

    def check_switch_window(self) -> None:
        """Отказ, если сейчас окно без пересоздания служб или до него меньше срока переключения.

        Вызывается под общей блокировкой непосредственно перед изменением контейнеров. Возврат
        рабочей версии после неудачной выкладки и проходы таймера окнами не ограничены.
        """
        if not self.cfg.no_recreate_windows or self.ignore_windows:
            return
        now = dt.datetime.fromtimestamp(self.clock(), dt.timezone.utc)
        second = now.hour * 3600 + now.minute * 60 + now.second + now.microsecond / 1e6
        day = 24 * 3600
        nearest = float(day)
        for start, end in self.cfg.no_recreate_windows:
            length = ((end - start) % (24 * 60)) * 60
            since = (second - start * 60) % day          # сколько секунд назад окно началось
            if since < length:
                raise GateError(f"сейчас окно без пересоздания служб ({start // 60:02d}:{start % 60:02d}–"
                                f"{end // 60:02d}:{end % 60:02d} UTC); повторите после него")
            until = (start * 60 - second) % day
            nearest = min(nearest, until)
            if until < self.cfg.switch_budget_seconds:
                raise GateError(f"до окна без пересоздания служб ({start // 60:02d}:{start % 60:02d} UTC) "
                                f"меньше {self.cfg.switch_budget_seconds} с; повторите после него")
        # С этой минуты все вызовы Docker команды вместе ограничены сроком переключения: ни
        # медленная остановка, ни ожидание здоровья не сдвинут изменение служб в окно.
        # Срок кончается не позже начала ближайшего окна, с запасом на завершение клиента Docker.
        self._switch_until = (self.monotonic() + min(self.cfg.switch_budget_seconds, nearest)
                              - SWITCH_MARGIN_SECONDS)

    def _switch_limit(self) -> int:
        """Предел времени compose up для команды агента."""
        if not self.cfg.no_recreate_windows or self.ignore_windows:
            return UP_LIMIT_SECONDS
        return min(UP_LIMIT_SECONDS, self.cfg.switch_budget_seconds - self.cfg.health_wait_seconds
                   - SWITCH_MARGIN_SECONDS)

    # ── фактическое состояние контейнеров ──────────────────────────────────
    def _containers(self, rel: Release) -> list[dict]:
        res = self.run(self._compose(rel) + ["ps", "--all", "--format", "json"], timeout=60)
        if res.returncode != 0:
            raise GateError("не удалось получить состояние служб")
        text = (res.stdout or "").strip()
        if not text:
            return []
        try:
            try:
                data = json.loads(text)
            except json.JSONDecodeError:
                data = [json.loads(line) for line in text.splitlines() if line.strip().startswith("{")]
        except ValueError as exc:
            raise GateError("не удалось разобрать состояние служб") from exc
        rows = data if isinstance(data, list) else [data]
        if not all(isinstance(row, dict) for row in rows):
            raise GateError("не удалось разобрать состояние служб")
        return rows

    def _inspect(self, container_id: str) -> dict:
        res = self.run(["docker", "inspect", "--format",
                        '{"mounts": {{json .Mounts}}, "restart": {{json .HostConfig.RestartPolicy.Name}}, '
                        '"read_only": {{json .HostConfig.ReadonlyRootfs}}, '
                        '"networks": {{json .NetworkSettings.Networks}}}', container_id], timeout=60)
        try:
            data = json.loads(res.stdout or "") if res.returncode == 0 else None
        except ValueError:
            data = None
        if not isinstance(data, dict):
            raise GateError("не удалось прочитать сведения о контейнере")
        return data

    def service_issues(self, rel: Release) -> list[tuple[str, str, str]]:
        """Сверяет все контейнеры проекта с одобренным описанием: (служба, вид расхождения, текст).

        Виды: extra — лишний контейнер; missing, stopped — службы нет или она не работает;
        version — контейнер другой версии; starting, unhealthy — по проверке здоровья;
        drift — работающий контейнер отличается от описания (монтирования, корень, перезапуск).
        """
        rows = self._containers(rel)
        services = rel.compose["services"]
        by_service: dict[str, dict] = {}
        bad: list[tuple[str, str, str]] = []
        for row in rows:
            service = str(row.get("Service", ""))
            if service not in services or service in by_service:
                bad.append(("", "extra", "запущен лишний контейнер"))
                continue
            by_service[service] = row
        for name in sorted(services):
            row, svc = by_service.get(name), services[name]
            if row is None:
                bad.append((name, "missing", f"{name}: не запущена"))
                continue
            labels = dict(item.split("=", 1) for item in str(row.get("Labels", "")).split(",") if "=" in item)
            if labels.get(LABEL_SHA) != rel.sha or labels.get(LABEL_VERSION) != rel.version:
                bad.append((name, "version", f"{name}: запущен контейнер другой версии"))
                continue
            state, health = str(row.get("State", "")), str(row.get("Health", ""))
            container_id = str(row.get("ID", ""))
            if state != "running" or not re.match(r"^[0-9a-f]{12,64}$", container_id):
                bad.append((name, "stopped", f"{name}: {state if WORD_RE.match(state) else '?'}"))
                continue
            if health not in ("", "healthy"):
                bad.append((name, "starting" if health == "starting" else "unhealthy",
                            f"{name}: {state}/{health if WORD_RE.match(health) else '?'}"))
                continue
            info = self._inspect(container_id)
            actual = {(str(m.get("Type")), str(m.get("Source", "")) if m.get("Type") == "bind" else "",
                       str(m.get("Destination")), bool(m.get("RW"))) for m in info.get("mounts") or []}
            if actual != expected_mounts(svc):
                bad.append((name, "drift", f"{name}: монтирования контейнера не совпадают с одобренным описанием"))
            if info.get("read_only") is not True:
                bad.append((name, "drift", f"{name}: корневая файловая система контейнера доступна на запись"))
            if info.get("restart") != "no":
                bad.append((name, "drift", f"{name}: у контейнера включён самостоятельный перезапуск Docker"))
            attached = info.get("networks")
            if not isinstance(attached, dict) \
                    or set(attached) != expected_networks(rel.compose, name, self.cfg.project):
                bad.append((name, "drift", f"{name}: сети контейнера не совпадают с одобренным описанием"))
        return bad

    def service_problems(self, rel: Release) -> list[str]:
        return [text for _, _, text in self.service_issues(rel)]

    def version_containers(self, version: str) -> list[str]:
        """Контейнеры версии по меткам проекта и версии — независимо от записи о состоянии."""
        res = self.run(["docker", "ps", "--all", "--quiet", "--no-trunc",
                        "--filter", f"label=com.docker.compose.project={self.cfg.project}",
                        "--filter", f"label={LABEL_VERSION}={version}"], timeout=60)
        ids = (res.stdout or "").split()
        if res.returncode != 0 or not all(re.match(r"^[0-9a-f]{12,64}$", i) for i in ids):
            raise GateError("не удалось получить список контейнеров версии")
        return ids

    def sweep_unapproved(self) -> list[str]:
        """Удаляет контейнеры проекта, версия которых не одобрена, и возвращает их версии.

        Так доводится до конца отзыв одобрения, прерванный после записи отзыва.
        """
        fmt = '{{.ID}} {{.Label "%s"}} {{.Label "%s"}}' % (LABEL_VERSION, LABEL_SHA)
        res = self.run(["docker", "ps", "--all", "--no-trunc", "--format", fmt,
                        "--filter", f"label=com.docker.compose.project={self.cfg.project}"], timeout=60)
        if res.returncode != 0:
            raise GateError("не удалось получить список контейнеров проекта")
        approved = effective_approved(self.paths, strict=True)
        doomed: dict[str, str] = {}
        for line in (res.stdout or "").splitlines():
            parts = line.split()
            if not parts or not re.match(r"^[0-9a-f]{12,64}$", parts[0]):
                continue
            version, sha = (parts[1:] + ["", ""])[:2]
            if not (VERSION_RE.match(version) and approved.get(version) == sha):
                doomed[parts[0]] = version if VERSION_RE.match(version) else "?"
        if doomed:
            code, _ = self._run_quiet("remove unapproved", ["docker", "rm", "--force", *doomed], 300)
            if code != 0:
                raise GateError("контейнеры неодобренной версии удалить не удалось")
        return sorted(set(doomed.values()))

    def stop_version(self, version: str) -> None:
        """Останавливает и удаляет контейнеры версии и убеждается, что их не осталось.

        Удаление отменяет и операцию Docker, которая ещё не завершилась: запустить
        удалённый контейнер нельзя.
        """
        for _ in range(3):
            ids = self.version_containers(version)
            if not ids:
                return
            self._run_quiet(f"remove {version}", ["docker", "rm", "--force", *ids], 300)
        if self.version_containers(version):
            raise GateError(f"контейнеры версии {version} удалить не удалось")

    def _wait_healthy(self, rel: Release, service: str | None = None) -> list[str]:
        """Ждёт, пока службы (или одна служба) не станут здоровы; возвращает оставшиеся расхождения."""
        def problems() -> list[str]:
            return [text for name, _, text in self.service_issues(rel) if service is None or name == service]

        deadline = time.monotonic() + self.cfg.health_wait_seconds
        try:
            bad = problems()
            while bad and time.monotonic() < deadline:
                time.sleep(3)
                bad = problems()
        except subprocess.TimeoutExpired:
            return ["срок переключения исчерпан до подтверждения здоровья служб"]
        return bad

    def _working(self) -> Release:
        """Версия, с которой разрешены restart и boot: рабочая, совпадает с текущей и одобрена."""
        state = self.state()
        if not state["current"]:
            raise GateError("ни одна версия ещё не выложена")
        if state["phase"] != "ok" or state["current"] != state["good"]:
            raise GateError("последняя выкладка не завершилась успешно: сначала rollback или deploy")
        rel = self.snapshot(state["good"])
        self._require_approved(rel)
        return rel

    # ── команды чтения ─────────────────────────────────────────────────────
    @contextlib.contextmanager
    def _read_slot(self):
        """Запросы состояния идут по одному и не чаще заданного: ключ выкладки не может нагрузить ими Docker."""
        with self._lock("read.lock", "уже выполняется другой запрос состояния"):
            stamp = self.paths.state / "read.last"
            try:
                age = time.time() - os.lstat(stamp).st_mtime
            except OSError:
                age = None
            if age is not None and 0 <= age < self.cfg.read_min_interval_seconds:
                raise GateBusy("запросы состояния идут слишком часто; повторите через несколько секунд")
            write_atomic(stamp, b"")
            yield

    def cmd_status(self) -> None:
        with self._read_slot():
            self._status()

    def _status(self) -> None:
        state = self.state()
        current = state["current"]
        last = state["phase"] or "—"
        if state["phase"] == "ok" and state["last_failed"]:
            # Запись о состоянии сверена, но последняя попытка выкладки не удалась: «ok» читалось бы
            # как её успех. Это история, а не состояние служб — о нём следующая строка.
            failed = state["last_failed"]
            last = (f"повторная выкладка {failed} не завершилась" if failed == state["good"]
                    else f"{failed} не удалась, возвращена {state['good'] or '—'}")
        self.say(f"текущая версия: {current or '—'}; последняя рабочая: {state['good'] or '—'}; "
                 f"предыдущая рабочая: {state['prev_good'] or '—'}; последняя выкладка: {last}")
        # Пауза сообщается до опроса служб: он может не дождаться Docker, а о паузе агент знать должен.
        # Признак читается один раз: владелец может включить или снять паузу посреди этого вывода.
        held = self.on_hold()
        if held:
            self.say("пауза владельца: " + self.hold_status_text().replace("пауза ВКЛЮЧЕНА", "ВКЛЮЧЕНА", 1)
                     + " (снять: sudo erp-prod-hold off)")
        settled = bool(current) and state["phase"] == "ok" and current == state["good"]
        if settled and held:
            pass    # службы остановлены паузой: о них уже сказала строка о паузе, «ПРОБЛЕМЫ» здесь ложны
        elif settled:
            try:
                issues = self.service_issues(self._working())
                texts = "; ".join(text for _, _, text in issues)
                if not issues:
                    self.say("службы: соответствуют одобренной версии и здоровы")
                elif all(kind == "starting" for _, kind, _ in issues):
                    self.say("службы: запускаются — " + texts)
                else:
                    self.say("службы: ПРОБЛЕМЫ — " + texts)
            except GateError as exc:
                self.say(f"службы: ВНИМАНИЕ — {exc}")
        elif current:
            self.say("службы: состояние не подтверждено — последняя выкладка не завершилась успешно"
                     + ("; рабочей версии нет, нужен deploy" if not state["good"]
                        else f"; рабочую версию {state['good']} erp-prod-boot вернёт после снятия паузы"
                        if held
                        else f"; erp-prod-boot возвращает рабочую версию {state['good']}"))
        known = state["good"] or current
        if known:
            try:
                twins = self.foreign_twins(self.snapshot(known))
                if twins:
                    self.say("ВНИМАНИЕ: имя службы в общей сети занято посторонним контейнером — "
                             + "; ".join(twins) + ". Запросы и фоновые задания делятся между ним и службой "
                             "ограничителя; владелец сервера останавливает и удаляет его")
            except GateError as exc:
                self.say(f"посторонние контейнеры: не проверено — {str(exc).splitlines()[0][:200]}")
        uid = os.environ.get("SUDO_UID", "")
        if uid:
            self.say(session_limit(uid))
        if self.cfg.data_mount:
            self.say(f"диск данных {self.cfg.data_mount}: "
                     + ("смонтирован" if self.ismount(self.cfg.data_mount) else "НЕ СМОНТИРОВАН"))
        else:
            self.say("диск данных: DATA_MOUNT не задан в gate.conf")
        for label, path in (("системный диск", "/"), ("каталог данных", self.cfg.data_dir)):
            try:
                usage = shutil.disk_usage(path or "/nonexistent")
                self.say(f"{label}: свободно {usage.free // 2**30} ГБ из {usage.total // 2**30} ГБ")
            except OSError:
                self.say(f"{label}: недоступен")

    def cmd_version(self) -> None:
        with self._read_slot():
            self._version()

    def _version(self) -> None:
        approved = effective_approved(self.paths)
        state = self.state()
        versions = self.loaded_versions()
        if not versions:
            self.say("загруженных версий нет")
        for v in versions:
            try:
                sha = self.snapshot(v).sha
            except GateError:
                self.say(f"{v}  описание повреждено")
                continue
            marks = [m for m, on in (("текущая", v == state["current"]), ("рабочая", v == state["good"]),
                                     ("предыдущая рабочая", v == state["prev_good"])) if on]
            marks.append("одобрена" if approved.get(v) == sha else "НЕ одобрена")
            self.say(f"{v}  sha256:{sha[:16]}…  {', '.join(marks)}")

    # ── команды, меняющие состояние ────────────────────────────────────────
    def cmd_restart(self, service: str) -> None:
        rel = self._working()
        if service not in rel.compose["services"]:
            raise GateError(f"службы {service} нет в рабочей версии")
        with self.data_disk_held(rel.compose):
            # Остановка и запуск — две отдельные операции Docker. Если клиент не дождался
            # остановки, движок доведёт до конца только её: сам службу он уже не запустит.
            code, bad, others = 0, [], []
            try:
                stale = [text for _, kind, text in self.service_issues(rel) if kind in ("extra", "version", "drift")]
                if stale:
                    raise GateError("запущенные контейнеры не соответствуют одобренной версии: " + "; ".join(stale)
                                    + ". Нужен deploy")
                self.check_switch_window()
                code, _ = self._run_quiet(f"stop {service}", self._compose(rel) + ["stop", service], 300)
                if code == 0:
                    # Пауза, включённая за время остановки: служба остаётся остановленной, start не выдаётся.
                    if self.on_hold():
                        raise GateError(HOLD_TEXT)
                    code, _ = self._run_quiet(f"start {service}", self._compose(rel) + ["start", service], 300)
                if code == 0 and not self._disk_lost(rel.compose):
                    bad = self._wait_healthy(rel, service)
                    others = [] if bad else self.service_problems(rel)
            except BaseException as exc:
                # Диск сверяется при любом исходе, в том числе при неожиданной ошибке: без
                # диска службы останавливаются, а исходная причина остаётся в журнале.
                lost = self._stop_if_disk_lost(rel)
                if lost:
                    self._oplog(f"restart {service}", f"ошибка до сверки диска: {type(exc).__name__}")
                    raise GateError("; ".join(lost)) from exc
                raise
            lost = self._stop_if_disk_lost(rel)
        self._switch_until = None
        if lost:
            raise GateError("; ".join(lost))
        if code != 0:
            raise GateError("перезапуск не удался; подробности в журнале на сервере")
        if bad:
            raise GateError(f"служба {service} перезапущена, но не здорова: " + "; ".join(bad))
        if not others:
            self.clear_unsettled()      # сверены все службы версии, а не только перезапущенная
        self.say(f"служба {service} перезапущена и здорова")

    def cmd_pull(self, version: str) -> None:
        rel = self.snapshot(version)
        self._require_approved(rel)
        problems = self.compose_problems(rel)
        if problems:
            raise GateError("описание служб не прошло проверку:\n  - " + "\n  - ".join(problems))
        self._pull(rel)
        self.say(f"образы версии {version} скачаны; службы не менялись")

    def cmd_deploy(self, version: str) -> None:
        self._deploy(version)
        state = self.state()
        note = "; повторная выкладка рабочей версии" if state["op_kind"] == "redeploy" else ""
        self.say(f"версия {version} работает, службы здоровы; операция {state['op']}{note}")

    def cmd_rollback(self, expected_op: str | None = None) -> None:
        state = self.state()
        if expected_op is not None:
            # Между выкладкой и её откатом другой сеанс мог выложить что-то ещё — другую версию или
            # эту же заново. Возвращать «предыдущую» поверх чужого результата нельзя.
            if state["op"] != expected_op:
                raise GateError(f"rollback {expected_op} не выполнен: после этой выкладки была другая "
                                f"(сейчас версия {state['current'] or '—'}); службы не менялись")
            if state["op_kind"] != "deploy":
                # Повторная выкладка рабочей версии меняет только настройки: предыдущая версия — другой
                # выпуск с теми же настройками, её возврат настройки не вернёт.
                raise GateError(f"rollback {expected_op} не выполнен: это была повторная выкладка рабочей "
                                "версии; настройки возвращает владелец сервера; службы не менялись")
        # Обычно — возврат к версии, работавшей до текущей. Если последняя выкладка не завершена
        # и вернуть рабочую версию ещё не удалось — к последней рабочей.
        target = state["prev_good"] if state["phase"] == "ok" else state["good"]
        if self.on_hold():
            # И возврат версии, и остановка неудавшейся первой выкладки меняют службы: под паузой — отказ.
            raise GateError(HOLD_TEXT)
        if target:
            self._deploy(target, guard_twins=False)
            self.say(f"возвращена версия {target}, службы здоровы")
            return
        if state["phase"] == "ok" or not state["current"]:
            raise GateError("предыдущей рабочей версии нет")
        current = state["current"]
        code, _ = self._run_quiet(f"down {current}", self._compose(self.snapshot(current))
                                  + ["down", "--remove-orphans"], 600)
        if code != 0:
            raise GateError("остановить версию не удалось; подробности в журнале на сервере")
        self._set_state(current="", phase="", last_failed="")
        if not self.project_containers(everything=True):
            self.clear_unsettled()
        self.say(f"рабочей версии не было: версия {current} остановлена")

    def _up(self, rel: Release, title: str, recreate: Sequence[str] = (), fresh: bool = True,
            wait: bool = True, limit: int = UP_LIMIT_SECONDS) -> list[str]:
        """Запуск описания версии. Вызывается при удерживаемом диске данных.

        wait=False — проход таймера: здоровье служб не ожидается, а весь проход ограничен
        BOOT_PASS_SECONDS. Compose ждёт здоровья служб, от которых зависят другие
        (`depends_on`); если не уложился, клиент завершается, а запуск продолжит следующий
        проход — блокировка на это время не занята.

        fresh — все контейнеры создаются заново и не наследуют монтирований прежних: так
        запускается версия при выкладке и возврате. Без fresh остановленные службы просто
        запускаются, а работающие не трогаются: так поддерживается уже работающая версия.
        recreate — службы, контейнеры которых пересоздаются, даже если описание не менялось.
        """
        base = ["--no-build", "--pull", "never"]
        # limit — предел одного вызова; в проходе таймера он дополнительно ограничен остатком бюджета прохода
        code = 0
        try:
            if self.on_hold():
                # Проверка стоит прямо перед каждой командой запуска: пауза могла появиться после
                # сверки диска, пока шла подготовка (загрузка образов, ожидание окна).
                raise GateError(HOLD_TEXT)
            if recreate:
                code, _ = self._run_quiet(title + " (пересоздание)", self._compose(rel)
                                          + ["up", "-d", "--force-recreate", "--no-deps", "--renew-anon-volumes",
                                             *base, *recreate], limit)
            if code == 0 and recreate and self.on_hold():
                # Пауза, включённая за время пересоздания: второй запуск не выдаётся, а уже запущенное
                # останавливает сверка в обработчике ниже.
                raise GateError(HOLD_TEXT)
            if code == 0:
                # Compose 5 с --renew-anon-volumes пересоздаёт каждый контейнер, поэтому флаг ставится
                # только там, где пересоздание и нужно.
                code, _ = self._run_quiet(title, self._compose(rel) + ["up", "-d", "--remove-orphans", *base]
                                          + (["--renew-anon-volumes"] if fresh else []), limit)
        except BaseException:
            # Любой выход после обращения к Docker, в том числе исчерпанный бюджет прохода,
            # не отменяет сверку диска: без диска службы останавливаются.
            with contextlib.suppress(Exception):
                self._stop_if_disk_lost(rel)
            raise
        bad = self._stop_if_disk_lost(rel)
        if not wait:
            if bad or code == 0:
                return bad
            return [f"запуск не уложился в {self.cfg.boot_pass_seconds} с; его продолжит следующая проверка"
                    if code == 124 else "запуск завершился с ошибкой"]
        if not bad:
            try:
                bad = ["запуск завершился с ошибкой"] if code != 0 else self._wait_healthy(rel)
            except Exception as exc:  # noqa: BLE001 — любая ошибка сверки не отменяет сверку диска ниже
                self._oplog(title, f"состояние служб получить не удалось: {type(exc).__name__}")
                bad = ["состояние служб получить не удалось"]
            # Диск сверяется при любом исходе: службы здоровы, проверка не прошла или не выполнилась.
            bad = self._stop_if_disk_lost(rel) + bad
        if bad:
            # Журналы контейнеров неудачного запуска остаются на сервере: после возврата версии их уже не будет.
            self._run_quiet(f"logs {rel.version}", self._compose(rel) + ["logs", "--no-color", "--tail", "100"], 60)
        return bad

    def _deploy(self, version: str, guard_twins: bool = True) -> None:
        rel = self.snapshot(version)
        self._require_approved(rel)
        problems = self.compose_problems(rel)
        if problems:
            raise GateError("описание служб не прошло проверку:\n  - " + "\n  - ".join(problems))
        with self.data_disk_held(rel.compose):
            self._pull(rel)
            # После скачивания одобрение и диск сверяются ещё раз. До этой точки ни контейнеры,
            # ни запись о состоянии не менялись: отказ здесь оставляет рабочую версию как была.
            self._require_approved(rel)
            self.check_data_disk(rel.compose)
            self.check_networks(rel)
            # Возврат прежней версии (rollback) этим не ограничен: продукт уже работает рядом с
            # посторонним контейнером, и отказ в возврате только продлил бы работу неудачной версии.
            twins = self.foreign_twins(rel) if guard_twins else []
            if twins:
                raise GateError("в общей сети работает посторонний контейнер с именем службы этой версии: "
                                + "; ".join(twins) + ". Запросы делились бы между ним и службой ограничителя. "
                                "Владелец сервера останавливает и удаляет его, затем выкладка повторяется")
            # Окно сверяется после скачивания образов: долгое скачивание не сдвигает
            # пересоздание служб в окно.
            self.check_switch_window()
            # Новый идентификатор — у каждой выкладки, дошедшей до пересоздания служб, включая
            # возврат (rollback) и повторную выкладку той же версии.
            self._set_state(current=version, phase="deploying", op="op-" + os.urandom(6).hex(),
                            op_kind="redeploy" if self.state()["good"] == version else "deploy")
            try:
                bad = self._up(rel, f"up {version}", limit=self._switch_limit())
            except GateError:
                # Отказ запуска (пауза владельца, пропавший диск) — тоже неудавшаяся выкладка: без этой
                # записи первая выкладка навсегда осталась бы «deploying». Рабочую версию вернёт таймер.
                self._set_state(phase="failed", last_failed=version)
                raise
            except OSError:
                # Отказ файловой системы при подготовке запуска — то же самое. Если не пишется и запись
                # о состоянии, наружу уходит исходная ошибка, а не ошибка этой записи.
                with contextlib.suppress(Exception):
                    self._set_state(phase="failed", last_failed=version)
                raise
            finally:
                self._switch_until = None   # возврат рабочей версии ниже сроком переключения не ограничен
        state = self.state()
        if not bad:
            if state["good"] != version:
                self._set_state(prev_good=state["good"], good=version, phase="ok", last_failed="")
            else:
                self._set_state(phase="ok", last_failed="")
            self.clear_unsettled()
            return
        self._set_state(phase="failed", last_failed=version)
        good = state["good"]
        if not good:
            outcome = "рабочей версии нет; rollback остановит службы"
        elif good == version:
            outcome = "erp-prod-boot будет повторять запуск"
        else:
            try:
                self.boot()
                outcome = f"возвращена рабочая версия {good}"
            except GateError as exc:
                outcome = (f"вернуть рабочую версию {good} не удалось ({str(exc).splitlines()[0][:200]}); "
                           "erp-prod-boot будет повторять попытки")
        raise GateError(f"версия {version} не заработала: " + "; ".join(bad)
                        + f". Подробности в журнале на сервере; {outcome}")

    def _heal_due(self) -> bool:
        """Пересоздание нездоровой службы — не чаще одного раза за HEAL_INTERVAL_SECONDS."""
        stamp = self.paths.state / "heal.last"
        try:
            age = time.time() - os.lstat(stamp).st_mtime
        except OSError:
            age = None
        if age is not None and 0 <= age < self.cfg.heal_interval_seconds:
            return False
        write_atomic(stamp, b"")
        return True

    def project_containers(self, everything: bool = False) -> list[str]:
        """Контейнеры проекта любой версии: работающие или все, включая созданные и остановленные."""
        res = self.run(["docker", "ps", "--quiet", "--no-trunc", *(["--all"] if everything else []),
                        "--filter", f"label=com.docker.compose.project={self.cfg.project}"], timeout=60)
        ids = (res.stdout or "").split()
        if res.returncode != 0 or not all(re.match(r"^[0-9a-f]{12,64}$", i) for i in ids):
            raise GateError("не удалось получить список контейнеров проекта")
        return ids

    def running_containers(self) -> list[str]:
        return self.project_containers()

    def stop_without_disk(self) -> None:
        """Без смонтированного диска данных службы проекта не работают: работающие останавливаются.

        Так доводится до конца остановка при пропаже диска, если её не удалось подтвердить
        сразу или Docker завершил принятый ранее запуск уже после неё.
        """
        if not self.on_hold() and (not self.cfg.data_mount or not self.cfg.data_dir):
            return
        try:
            self.check_data_disk({"services": {}})
            return
        except (GateError, OSError) as exc:
            # Ошибка доступа к диску — тот же случай, что и его отсутствие: службы останавливаются.
            reason = str(exc) if isinstance(exc, GateError) else \
                f"диск данных {self.cfg.data_mount} недоступен ({exc.strerror or type(exc).__name__})"
        held = self.on_hold()
        ids = self.running_containers()
        if not ids:
            if held:
                # Под паузой «ничего не работает» и есть сверенное состояние: отметка о незавершённой
                # операции Docker снимается (не раньше её срока), иначе она пережила бы всю паузу.
                self.clear_unsettled()
            return
        self._run_quiet("stop: пауза владельца" if held else "stop: нет диска данных",
                        ["docker", "stop", *ids], 300)
        left = self.running_containers()
        if held and not left:
            self.clear_unsettled()
        raise GateError(reason + ("; работавшие службы остановлены" if not left
                                  else "; ОСТАНОВИТЬ СЛУЖБЫ НЕ УДАЛОСЬ"))

    def boot(self, wait: bool = True) -> bool:
        """Поддержание последней рабочей версии.

        Вызывается под общей блокировкой: по таймеру, после загрузки сервера и после
        неудачной выкладки. Незавершённая выкладка под этой блокировкой означает, что
        она прервана. Сначала удаляет контейнеры неодобренных версий и останавливает
        службы, оставшиеся без диска данных. Запускает только последнюю рабочую
        одобренную версию и только при диске данных. Остановленные службы поднимает
        сразу; работающую, но нездоровую или отличающуюся от описания пересоздаёт не
        чаще заданного.

        wait=False — режим таймера: одно быстрое действие за запуск, здоровье служб не
        ожидается, его и запись о состоянии сверяет следующая проверка. Блокировка при
        этом занята секунды, и команды агента (deploy, rollback) не ждут таймер.
        Возвращает True, если что-то запускал или менял; если всё в порядке — False.
        Весь проход таймера укладывается в BOOT_PASS_SECONDS: каждый вызов Docker
        получает остаток этого времени, а недоделанное продолжает следующий проход.
        """
        if wait:
            return self._boot(wait)
        self._deadline = time.monotonic() + self.cfg.boot_pass_seconds
        self._reserve_until = None
        try:
            return self._boot(wait)
        finally:
            self._deadline = None
            self._reserve_until = None

    def _boot(self, wait: bool) -> bool:
        # Остановка без диска — первой: ей не нужен список одобренных, и его недоступность
        # не должна её отменять.
        self.stop_without_disk()
        swept = self.sweep_unapproved()
        if swept:
            self._oplog("boot", "удалены контейнеры неодобренных версий: " + ", ".join(swept))
        state = self.state()
        good = state["good"]
        if not good:
            if not self.project_containers(everything=True):
                self.clear_unsettled()      # контейнеров проекта нет вовсе: сверять нечего
            return False
        rel = self.snapshot(good)
        try:
            self._require_approved(rel)
        except GateError:
            # Одобрение рабочей версии отозвано. Если контейнеров проекта не осталось вовсе,
            # сверять нечего, и отметка об изменении служб снимается.
            if not self.project_containers(everything=True):
                self.clear_unsettled()
            raise
        settled = state["current"] == good and state["phase"] == "ok"
        bad: list[str] = []
        acted = False
        with self.data_disk_held(rel.compose):
            issues = self.service_issues(rel)
            if settled and not issues:
                self.clear_unsettled()
                return False
            if issues:
                kinds = {kind for _, kind, _ in issues}
                sick = sorted({name for name, kind, _ in issues if name and kind in ("unhealthy", "drift")})
                recreate = sick if sick and self._heal_due() else []
                if not wait and not recreate and kinds <= {"unhealthy", "drift", "starting"}:
                    # Все службы работают, запускать нечего: ждать их здоровья под блокировкой незачем.
                    trouble = [text for _, kind, text in issues if kind != "starting"]
                    if trouble:
                        raise GateError("службы работают, но не в порядке: " + "; ".join(trouble)
                                        + f". Пересоздание — не чаще одного раза за {self.cfg.heal_interval_seconds} с")
                    return False
                # Всё заново создаётся только при смене версии; повторные попытки с той же версией
                # работающих контейнеров не трогают.
                bad = self._up(rel, f"boot up {good}", recreate, fresh=bool(kinds & {"version", "extra"}), wait=wait)
                acted = True
        if bad:
            raise GateError("службы не запущены как положено: " + "; ".join(bad))
        if acted and not wait:
            self.say(f"версия {good}: службы запущены, состояние сверит следующая проверка")
            return True
        if not settled:
            # Оборванная выкладка (перезагрузка сервера, гибель процесса) тоже не удалась — в том
            # числе повторная выкладка рабочей версии: её новые настройки могли не примениться.
            self._set_state(current=good, phase="ok", last_failed=state["current"] or state["last_failed"])
            self._oplog("boot", f"после незавершённой выкладки {state['current']} возвращена рабочая версия {good}")
        self.clear_unsettled()
        self.say(f"версия {good} запущена")
        return True

    # ── блокировки и разбор команды ────────────────────────────────────────
    def _lock(self, name: str = "lock", busy: str = "уже выполняется другая изменяющая команда",
              wait_seconds: int = 0):
        gate = self

        class _Lock:
            def __enter__(self_inner):
                gate.paths.state.mkdir(parents=True, exist_ok=True)
                self_inner.fd = os.open(gate.paths.state / name, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
                deadline = time.monotonic() + wait_seconds
                while True:
                    try:
                        fcntl.flock(self_inner.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        return self_inner
                    except OSError:
                        if time.monotonic() >= deadline:
                            os.close(self_inner.fd)
                            raise GateBusy(busy) from None
                        time.sleep(1)

            def __exit__(self_inner, *_exc):
                os.close(self_inner.fd)

        return _Lock()

    def dispatch(self, command: str, stdin=None) -> None:
        command = command.strip()
        if not command or command == "help":
            self.say(HELP)
            return
        if not COMMAND_RE.match(command):
            raise GateError("команда не распознана; допустимы только команды из списка (help)")
        name, *args = command.split(" ")
        readonly: dict[str, tuple[Callable[..., None], int]] = {
            "status": (self.cmd_status, 0),
            "version": (self.cmd_version, 0),
        }
        mutating: dict[str, tuple[Callable[..., None], int]] = {
            "pull": (self.cmd_pull, 1),
            "deploy": (self.cmd_deploy, 1),
            "rollback": (self.cmd_rollback, 0),
            "restart": (self.cmd_restart, 1),
            "discard": (self.cmd_discard, 1),
        }
        if name == "load":
            if len(args) != 1:
                raise GateError("использование: load <версия>")
            self.load(args[0], stdin if stdin is not None else sys.stdin.buffer)
            return
        if name == "rollback" and len(args) == 1:
            if not OP_RE.match(args[0]):
                raise GateError("использование: rollback [<операция>], идентификатор печатает deploy")
            with self._lock(wait_seconds=self.cfg.command_lock_wait_seconds):
                self.cmd_rollback(args[0])
            return
        table = readonly if name in readonly else mutating
        if name not in table:
            raise GateError(f"неизвестная команда {name}; список — help")
        func, argc = table[name]
        if len(args) != argc:
            raise GateError(f"неверное число аргументов у {name}; список — help")
        if name in mutating:
            # Проход таймера занимает блокировку ненадолго: команда его пережидает, а не отклоняется.
            with self._lock(wait_seconds=self.cfg.command_lock_wait_seconds):
                func(*args)
        else:
            func(*args)


# ── журнал команд ──────────────────────────────────────────────────────────
def audit(paths: Paths, command: str, code: int, seconds: float) -> None:
    record = {
        "time": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "from": os.environ.get("SSH_CONNECTION", "").split(" ")[0][:64],
        "command": command[:200],
        "exit": code,
        "seconds": round(seconds, 1),
    }
    append_log(paths.log_dir / "gate.log", json.dumps(record, ensure_ascii=False) + "\n")


def _complain(text: str) -> None:
    try:
        print(text, file=sys.stderr, flush=True)
    except OSError:
        pass


def _run_guarded(action: Callable[[], Any]) -> tuple[int, str, Any]:
    """Выполняет действие и превращает отказы в код возврата и короткое описание исхода."""
    try:
        return 0, "ok", action()
    except GateBusy as exc:
        _complain(f"ОТКАЗ: {exc}")
        return EXIT_BUSY, "занято", None
    except GateError as exc:
        _complain(f"ОТКАЗ: {exc}")
        return 2, "отказ: " + str(exc).splitlines()[0][:120], None
    except subprocess.TimeoutExpired:
        _complain("ОТКАЗ: команда не уложилась в отведённое время")
        return 3, "тайм-аут", None
    except Exception as exc:  # noqa: BLE001 — наружу уходит только тип ошибки
        _complain(f"СБОЙ ограничителя: {type(exc).__name__}")
        return 4, "сбой: " + type(exc).__name__, None


def main_gate(paths: Paths | None = None) -> int:
    paths = paths or Paths()
    command = os.environ.get("SSH_ORIGINAL_COMMAND", "").strip()
    started = time.monotonic()
    with contextlib.suppress(ValueError):            # вне главного потока (в тестах) сигналы не настраиваются
        signal.signal(signal.SIGHUP, signal.SIG_IGN)    # обрыв соединения не прерывает команду на полпути
    # Сначала общая блокировка допуска, потом проверка, что допуск не закрыт; блокировка
    # держится до конца команды. Отзыв доступа создаёт файл закрытия и ждёт исключительную
    # блокировку: принятые команды к этому моменту завершены, а новые видят закрытие.
    try:
        paths.state.mkdir(parents=True, exist_ok=True)
        access = os.open(paths.access_lock, os.O_RDONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    except OSError:
        _complain("СБОЙ ограничителя: блокировка допуска недоступна")
        return 4
    try:
        fcntl.flock(access, fcntl.LOCK_SH)
        if os.path.lexists(paths.closed):
            _complain("ОТКАЗ: доступ агента закрыт владельцем сервера")
            audit(paths, command, 2, 0.0)
            return 2
        code, _, _ = _run_guarded(lambda: Gate(paths).dispatch(command))
        audit(paths, command, code, time.monotonic() - started)
        return 2 if code == EXIT_BUSY else code
    finally:
        os.close(access)


def main_boot(paths: Paths | None = None, euid: Callable[[], int] = os.geteuid,
              gate_factory: Callable[[Paths], Gate] = Gate) -> int:
    """Запускается systemd по таймеру, после загрузки сервера и при запуске Docker.

    Если рабочая версия в порядке, ничего не делает и ничего не пишет в журнал.
    Здоровья служб не ждёт: блокировка занята секунды, итог сверяет следующий запуск.
    Код 75 означает «идёт выкладка»: следующая попытка будет по таймеру.
    """
    paths = paths or Paths()
    if euid() != 0:
        print("erp-prod-boot запускается только от root")
        return 1
    started = time.monotonic()

    def action() -> bool:
        gate = gate_factory(paths)
        with gate._lock(wait_seconds=gate.cfg.boot_lock_wait_seconds):
            return gate.boot(wait=False)

    code, outcome, did = _run_guarded(action)
    if did:
        outcome = "запущено"
    # В журнал попадает только запуск служб и смена исхода, а не каждое срабатывание таймера.
    last_file = paths.state / "boot.last"
    try:
        last = read_nofollow(last_file, 4096).decode("utf-8", errors="replace")
    except OSError:
        last = ""
    if did or outcome != last:
        audit(paths, "(boot) " + outcome, code, time.monotonic() - started)
        try:
            paths.state.mkdir(parents=True, exist_ok=True)
            write_atomic(last_file, outcome.encode("utf-8"))
        except OSError:
            pass
    return code


# ── пауза служб владельцем сервера ─────────────────────────────────────────
def main_apply(argv: Sequence[str], paths: Paths | None = None, ask: Callable[[str], str] = input,
               euid: Callable[[], int] = os.geteuid, gate_factory: Callable[[Paths], Gate] = Gate) -> int:
    """sudo erp-prod-apply [--ignore-windows]

    Владелец сервера сам применяет настройки: повторная выкладка рабочей версии, которая заново
    читает файл окружения служб. Нужна, когда настройку надо сменить, не дожидаясь агента, —
    срочно выключить флаг. Версию команда не меняет и выбрать не даёт. Проверки те же, что у
    выкладки агента: одобрение, диск данных, пауза владельца, посторонний контейнер с именем службы.

    --ignore-windows — не ждать конца окна без пересоздания служб; команда спрашивает подтверждение.
    Коды: 0 — службы пересозданы и здоровы; 1 — не выполнено (не root, неверный вызов, отмена);
    2 — отказ; 3 — тайм-аут; 4 — сбой ограничителя.
    """
    paths = paths or Paths()
    usage = "Запустите через sudo: sudo erp-prod-apply [--ignore-windows]"
    if euid() != 0:
        print(usage)
        return 1
    args = list(argv)
    if args not in ([], ["--ignore-windows"]):
        print(usage)
        return 1
    ignore = bool(args)
    started = time.monotonic()
    if ignore:
        print("Службы будут пересозданы сейчас, даже если идёт окно без пересоздания служб.")
        if ask("Введите «да» или «yes»: ").strip().lower() not in ("да", "yes", "y"):
            print("Отменено.")
            return 1

    def action() -> None:
        gate = gate_factory(paths)
        gate.ignore_windows = ignore
        with gate._lock(wait_seconds=gate.cfg.command_lock_wait_seconds):
            gate.cmd_deploy(gate._working().version)

    code, _, _ = _run_guarded(action)
    audit(paths, "(владелец) apply" + (" --ignore-windows" if ignore else ""), code, time.monotonic() - started)
    if code == 2:
        print("Если службы не запустились с новыми настройками: верните прежний файл окружения, "
              "подготовьте настройки заново и повторите команду — до этого службы не работают.")
    return 2 if code == EXIT_BUSY else code


def main_hold(argv: Sequence[str], paths: Paths | None = None, euid: Callable[[], int] = os.geteuid,
              gate_factory: Callable[[Paths], Gate] = Gate) -> int:
    """sudo erp-prod-hold [on [<причина>] | off]

    Пауза — для работ, при которых службы продукта работать не должны (восстановление базы
    из резервной копии). Признак — файл: он переживает перезагрузку сервера и не зависит от
    одобрений. Коды: 0 — выполнено и подтверждено; 2 — службы остановить не удалось;
    3 — пауза записана, но остановка не подтверждена (идёт команда или не сверена прежняя
    операция Docker): её доведёт до конца идущая команда или ближайшая проверка таймера.
    """
    paths = paths or Paths()
    if euid() != 0:
        print("Запустите через sudo: sudo erp-prod-hold [on [<причина>] | off]")
        return 1
    args = list(argv)
    started = time.monotonic()

    def note() -> str:
        try:
            text = read_nofollow(paths.hold, 4096).decode("utf-8", errors="replace")
        except OSError:
            return ""
        text = text.split("\n", 1)[0]
        return "".join(ch for ch in text if ch.isprintable() or ch == " ").strip()[:300]

    try:
        gate = gate_factory(paths)
        if not args:
            if gate.on_hold():
                print(gate.hold_status_text() + (f" ({note()})" if note() else ""))
            else:
                print("паузы нет: рабочую версию поддерживает erp-prod-boot")
            print("\nВключить: sudo erp-prod-hold on [<причина>]   Снять: sudo erp-prod-hold off")
            return 0
        if args == ["off"]:
            if not gate.on_hold():
                print("паузы нет")
                return 0
            was = note()
            os.unlink(paths.hold)
            sync_dir(paths.hold.parent)
            audit(paths, "(hold) off", 0, time.monotonic() - started)
            print("пауза снята" + (f" (была: {was})" if was else "")
                  + f"; рабочую версию поднимет erp-prod-boot в пределах {gate.cfg.boot_pass_seconds} с "
                  "после ближайшего срабатывания таймера")
            return 0
        if args[:1] == ["on"]:
            reason = " ".join(args[1:])
            reason = "".join(ch for ch in reason if ch.isprintable())[:300]
            stamp = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")
            # Сначала признак, потом остановка: с этого момента ни одна команда и ни один проход
            # таймера службы не запустит, а идущий запуск остановит запущенное при своей сверке.
            paths.hold.parent.mkdir(parents=True, exist_ok=True)
            head = f"{stamp} {reason}".strip() + "\n"
            unsynced = False
            try:
                # Повторная команда тоже начинает с неподтверждённой паузы: подтверждение — только её итог.
                write_atomic(paths.hold, head.encode("utf-8"), 0o644)
            except UnsyncedError:
                unsynced = True
            code, text = 0, "пауза включена: работающих служб продукта нет"
            try:
                with gate._lock(wait_seconds=gate.cfg.command_lock_wait_seconds):
                    ids = gate.running_containers()
                    if ids:
                        gate._run_quiet("stop: пауза владельца", ["docker", "stop", *ids], 300)
                        if gate.running_containers():
                            code, text = 2, ("пауза включена, но ОСТАНОВИТЬ СЛУЖБЫ НЕ УДАЛОСЬ: "
                                             "sudo docker ps; остановку повторит erp-prod-boot")
                        else:
                            text = "пауза включена: службы продукта остановлены"
                    # Службы стоят — это и есть сверенное под паузой состояние: отметка о незавершённой
                    # операции Docker снимается. Не снялась (её срок не истёк) — остановка не подтверждена.
                    if code == 0 and not gate.clear_unsettled():
                        code, text = 3, (text + ". ВНИМАНИЕ: предыдущая операция Docker не подтверждена — "
                                         "контейнер может появиться позже; его остановит ближайшая проверка "
                                         "erp-prod-boot. Повторите команду позже; перед работами: sudo docker ps")
                    if code == 0 and not unsynced:
                        # Подтверждение пишется под той же блокировкой: между проверкой и записью
                        # ни одна команда ограничителя служб не тронет.
                        confirmed = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")
                        try:
                            write_atomic(paths.hold, (head + f"{HOLD_CONFIRMED_PREFIX}{confirmed}\n").encode("utf-8"),
                                         0o644)
                        except UnsyncedError:
                            # Подтверждение уже в файле, но может не пережить аварию, и команда успехом не
                            # закончится: возвращается файл без подтверждения (сама пауза на диске закреплена
                            # первой записью). Не удалось вернуть — файл убирает следующая команда on.
                            unsynced = True
                            with contextlib.suppress(OSError):
                                write_atomic(paths.hold, head.encode("utf-8"), 0o644)
                            if gate.hold_confirmed():
                                text += (". Подтверждение в файле паузы снять не удалось: до повторной "
                                         "команды с кодом 0 работы не начинайте")
            except GateBusy:
                code, text = 3, ("пауза включена, но сейчас идёт выкладка или другая команда; остановка служб "
                                 "не подтверждена. Повторите команду после её окончания — до кода 0")
            except (GateError, subprocess.TimeoutExpired) as exc:
                code, text = 2, ("пауза включена, но остановка служб не подтверждена ("
                                 + (str(exc) if isinstance(exc, GateError) else "Docker не ответил вовремя")
                                 + "): sudo docker ps; остановку повторит erp-prod-boot")
            if unsynced:
                # Запись не подтверждена на диске: после аварийной перезагрузки пауза может пропасть,
                # поэтому успехом команда не заканчивается, даже если службы остановлены.
                text += (". ВНИМАНИЕ: запись паузы не подтверждена на диске — после аварийной перезагрузки "
                         "она может пропасть; проверьте диск и повторите команду")
                if code == 0:
                    code = 4
            audit(paths, "(hold) on", code, time.monotonic() - started)
            print(text)
            return code
        print("Запуск: sudo erp-prod-hold [on [<причина>] | off]")
        return 1
    except GateError as exc:
        print(f"ОТКАЗ: {exc}")
        return 2
    except OSError as exc:
        print(f"СБОЙ: {exc.strerror or type(exc).__name__}; состояние паузы проверьте: sudo erp-prod-hold")
        return 4


# ── одобрение версии владельцем сервера ───────────────────────────────────
def _shown(value: Any) -> list[str]:
    """Однозначный вид JSON для показа владельцу: все не-ASCII и управляющие символы экранированы."""
    return json.dumps(value, ensure_ascii=True, indent=1, sort_keys=True).replace("\x7f", "\\u007f").splitlines()


def main_approve(argv: Sequence[str], paths: Paths | None = None,
                 ask: Callable[[str], str] = input, euid: Callable[[], int] = os.geteuid,
                 gate_factory: Callable[[Paths], Gate] = Gate) -> int:
    paths = paths or Paths()
    if euid() != 0:
        print("Запустите через sudo: sudo erp-prod-approve [<версия> | --revoke <версия>]")
        return 1
    args = list(argv)
    busy = "сейчас идёт выкладка или другая изменяющая команда; повторите позже"
    try:
        gate = gate_factory(paths)
        if not args:
            gate._version()
            print("\nОдобрить: sudo erp-prod-approve <версия>   Отозвать: sudo erp-prod-approve --revoke <версия>")
            return 0
        if args[0] == "--revoke" and len(args) == 2:
            version = args[1]
            gate.release_dir(version)
            # Та же блокировка, что у deploy: отзыв не может пройти посреди выкладки.
            with gate._lock(busy=busy, wait_seconds=gate.cfg.command_lock_wait_seconds):
                # Отзыв записывается в два независимых файла, каждый со сбросом на диск: отметка
                # в списке отозванных и новая редакция списка одобренных. Версия считается
                # одобренной, только если отзыва нет ни в одном. Затем удаляются контейнеры.
                marked = True
                try:
                    mark_revoked(paths.revoked, version)
                except (OSError, GateError):
                    marked = False
                listed = "ok"
                try:
                    _write_approved(paths, [line for line in _approved_lines(paths) if line.split()[:1] != [version]])
                except UnsyncedError:
                    listed = "unsynced"
                except OSError:
                    listed = "failed"
                if not marked and listed == "failed":
                    print(f"СБОЙ: отзыв версии {version} записать не удалось ни в один из двух файлов; "
                          "одобрение ДЕЙСТВУЕТ. Проверьте диск и повторите команду.")
                    return 4
                left = ""
                try:
                    gate.stop_version(version)
                    if gate._unsettled_hold() > time.time():
                        # Раньше клиент не дождался конца операции Docker: движок мог ещё не
                        # создать контейнер, который появится после этого ответа.
                        left = ("предыдущая операция Docker не подтверждена — контейнер версии может появиться "
                                "позже; его удалит ближайшая проверка erp-prod-boot")
                except (GateError, subprocess.TimeoutExpired) as exc:
                    left = str(exc) if isinstance(exc, GateError) else "Docker не ответил вовремя"
            # Отзыв устойчив, если хотя бы одна из двух записей подтверждена на диске.
            unsynced = not marked and listed != "ok"
            # Все сбои сообщаются вместе: ни один не скрывает другой.
            if left or unsynced or listed == "failed":
                print(f"одобрение версии {version} отозвано" + ("" if left else ", её контейнеров на сервере нет"))
                if left:
                    print(f"ВНИМАНИЕ: {left}. Проверьте: sudo docker ps -a --filter label={LABEL_VERSION}={version}")
                if unsynced:
                    print("СБОЙ: запись отзыва не подтверждена на диске. После аварийной перезагрузки отзыв может "
                          "пропасть: проверьте диск и повторите команду.")
                elif listed == "failed":
                    print("СБОЙ: список одобренных обновить не удалось. Отзыв записан отдельной отметкой и "
                          "действует; проверьте диск и повторите команду.")
                return 4 if (unsynced or listed == "failed") else 3
            print(f"одобрение версии {version} отозвано; её контейнеров на сервере нет")
            if gate.state()["good"] == version:
                print("Это была рабочая версия: службы продукта остановлены. Запустить можно другую "
                      "одобренную версию (deploy или rollback) либо снова одобрить эту.")
            return 0
        if len(args) != 1 or args[0].startswith("-"):
            print("Использование: sudo erp-prod-approve [<версия> | --revoke <версия>]")
            return 1
        version = args[0]
        # Всё, что видит владелец, строится из одного снимка байтов описания.
        rel = gate.snapshot(version)
        print(f"Версия:  {version}")
        print(f"SHA-256: {rel.sha}")
        print(f"Commit:  {rel.doc.get('commit') or '—'}   Собрана: {rel.doc.get('created') or '—'}")
        print("Образы (по неизменяемому хэшу, будут скачаны из реестра):")
        for ref in rel.images:
            print(f"  {ref}")
        outside = external_network_names(rel.compose)
        print("Внешние сети сервера, к которым подключаются службы: " + (", ".join(outside) if outside else "нет"))
        problems = gate.compose_problems(rel)
        print("Проверка описания служб: " + ("в порядке" if not problems
                                              else "ПРОБЛЕМЫ\n  - " + "\n  - ".join(problems)))
        base = gate.state()["good"]
        new_text = _shown(rel.compose)
        old_text: list[str] = []
        if base and base != version:
            old_text = _shown(gate.snapshot(base).compose)
        print(f"\nОписание служб, отличия от {'рабочей версии ' + base if old_text else 'пустого состояния'} "
              "(не-ASCII символы показаны как \\uXXXX):")
        for line in difflib.unified_diff(old_text, new_text, "рабочая", version, lineterm="", n=2):
            print("  " + line)
        if problems:
            print("\nВерсия не одобрена: описание служб не прошло проверку.")
            return 2
        answer = ask(f"\nОдобрить выкладку версии {version}? Введите «да» или «yes»: ").strip().lower()
        if answer not in ("да", "yes", "y"):
            print("не одобрено")
            return 1
        who = re.sub(r"[^A-Za-z0-9._-]", "_", os.environ.get("SUDO_USER", "root"))[:32]
        stamp = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")
        with gate._lock(busy=busy, wait_seconds=gate.cfg.command_lock_wait_seconds):
            # Под блокировкой файл читается заново: одобряется только то, что было показано.
            if gate.snapshot(version).sha != rel.sha:
                raise GateError("описание версии изменилось, пока вы его смотрели; ничего не одобрено")
            kept = [line for line in _approved_lines(paths) if line.split()[:1] != [version]]
            kept.append(f"{version} {rel.sha} {stamp} {who}")
            unsynced = False
            try:
                _write_approved(paths, kept)
            except UnsyncedError:
                # Новый список уже действует — как и хотел владелец. Не подтверждена только его
                # сохранность: после аварийной перезагрузки одобрение может пропасть, то есть
                # версия останется неодобренной. Откат здесь упёрся бы в ту же ошибку диска.
                unsynced = True
            # Если версию раньше отзывали, отметка об отзыве снимается после записи одобрения:
            # при сбое между двумя записями версия остаётся отозванной.
            # Список отозванных переписывается всегда: снятие отметки прошлой попыткой могло не
            # дойти до диска, и по одному виду файла успех не сообщается.
            was_revoked = True      # пока список не прочитан, версия считается отозванной
            try:
                revoked = read_revoked(paths.revoked)
                was_revoked = version in revoked
                write_revoked(paths.revoked, revoked - {version})
            except UnsyncedError:
                unsynced = True
            except (OSError, GateError):
                if was_revoked:
                    print(f"СБОЙ: одобрение записано, но снять отметку об отзыве версии {version} не удалось: "
                          "версия остаётся ОТОЗВАННОЙ. Проверьте диск и повторите команду.")
                    return 4
                unsynced = True     # отметки не было; не подтверждена только сохранность списка
            if unsynced:
                print(f"СБОЙ: версия {version} одобрена, но запись не подтверждена на диске: после аварийной "
                      "перезагрузки одобрение может пропасть. Проверьте диск и повторите команду.")
                return 4
        print(f"версия {version} одобрена")
        return 0
    except GateError as exc:
        print(f"ОТКАЗ: {exc}")
        return 2
    except OSError as exc:
        # Например, запись не удалось сбросить на диск: прежний список одобренных остался как был.
        print(f"СБОЙ: изменение не записано ({exc.strerror or type(exc).__name__}); список одобренных не изменён")
        return 4


def _approved_lines(paths: Paths) -> list[str]:
    """Строки списка одобренных. Нечитаемый список — ошибка: иначе запись стёрла бы остальные одобрения."""
    try:
        text = read_nofollow(paths.approved, RELEASE_LIMIT).decode("utf-8", errors="replace")
    except FileNotFoundError:
        return []
    return [line for line in text.splitlines() if line.strip()]


def _write_approved(paths: Paths, lines: list[str]) -> None:
    paths.approved.parent.mkdir(parents=True, exist_ok=True)
    write_atomic(paths.approved, ("\n".join(lines) + ("\n" if lines else "")).encode("utf-8"), 0o644)
