#!/usr/bin/env python3
"""Настройки backend для ограничителя: один источник, два файла и сверка.

Источник — итоговая конфигурация действующего стека (`docker compose config
--format json`): окружение и метки Traefik службы backend. Из него:

  render         — пишет файл окружения ограничителя (prod.env) и заготовку
                   файла маршрута Traefik (не действует, пока не опубликована);
  publish-route  — делает заготовку действующим маршрутом Traefik, но только
                   когда работающий backend уже запущен с этими настройками;
  verify         — сравнивает источник, prod.env, работающий контейнер и, если
                   backend запускает ограничитель, действующий маршрут.

Маршрут публикуется отдельным шагом из-за секрета входа агента 1С: Traefik
подхватывает файл сразу, а backend узнаёт новый секрет только после
пересоздания. Порядок смены секрета: новый секрет вместе с прежним в
настройках → render → пересоздание backend → publish-route → убрать прежний.

Значения настроек не печатаются никогда: только имена ключей и отпечатки.
Только стандартная библиотека Python.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

DEFAULT_ENV_OUT = "/etc/erp-prod/prod.env"
DEFAULT_ROUTE_STAGED = "/etc/erp-prod/traefik-backend-gate.yml"
GATE_PROFILE = "legacy-backend"
KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]*$")
HOST_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9.-]*$")
# Ключи, которые задаёт само описание версии, а не настройки сервера.
VERSION_KEYS = frozenset({"BACKEND_BUILD_SHA"})
HEALTH_PATH = "/health/live"
HEALTH_INTERVAL = "5s"
HEALTH_TIMEOUT = "3s"

Docker = Callable[[Sequence[str]], str]


class SettingsError(Exception):
    """Источник или файл нельзя использовать; текст — без значений настроек."""


# --- источник -----------------------------------------------------------------

def unescape_dollars(value: str, where: str) -> str:
    """`docker compose config` удваивает знак `$`. Одиночный `$` — признак чужого формата."""
    out: List[str] = []
    i = 0
    while i < len(value):
        ch = value[i]
        if ch == "$":
            if value[i + 1:i + 2] != "$":
                raise SettingsError(
                    f"{where}: одиночный знак $ в выводе docker compose config — "
                    "источник получен не командой config или с --no-interpolate")
            out.append("$")
            i += 2
        else:
            out.append(ch)
            i += 1
    return "".join(out)


# Пути каталогов данных внутри контейнера: те же, что в compose.template.json.
DATA_DIR_KEYS = {
    "CNC_TELEGRAM_MEDIA_DIR": "/data/cnc-telegram-media",
    "WHATSAPP_DAILY_DIGEST_DIR": "/data/whatsapp-daily-digest",
    "ONEC_ETL_SPOOL_DIR": "/data/onec-etl-spool",
}


class Source:
    def __init__(self, env: Dict[str, str], labels: Dict[str, str], gate_owned: bool, project: str = "") -> None:
        self.env = env
        self.labels = labels
        # backend убран за профиль: его запускает только ограничитель, метки не действуют
        self.gate_owned = gate_owned
        # имя проекта compose стека: по нему контейнер backend прежнего стека отличают от контейнера
        # ограничителя и от одноимённых служб других проектов на сервере
        self.project = project


def load_source(text: str, service: str) -> Source:
    """Окружение и метки службы из JSON итоговой конфигурации compose."""
    try:
        doc = json.loads(text)
    except ValueError as exc:
        raise SettingsError(f"источник не является JSON: {exc.__class__.__name__}") from None
    services = doc.get("services") if isinstance(doc, dict) else None
    svc = services.get(service) if isinstance(services, dict) else None
    if not isinstance(svc, dict):
        raise SettingsError(f"в источнике нет службы {service}")
    raw_env = svc.get("environment") or {}
    raw_labels = svc.get("labels") or {}
    if not isinstance(raw_env, dict) or not isinstance(raw_labels, dict):
        raise SettingsError("environment и labels в источнике должны быть словарями (формат json)")
    env: Dict[str, str] = {}
    for key, value in raw_env.items():
        if not KEY_RE.match(key):
            raise SettingsError(f"недопустимое имя ключа окружения: {key!r}")
        if not isinstance(value, str):
            raise SettingsError(f"{key}: значение не задано (ключ без значения в compose)")
        if key in VERSION_KEYS:
            continue
        env[key] = unescape_dollars(value, key)
    labels: Dict[str, str] = {}
    for key, value in raw_labels.items():
        if not isinstance(value, str):
            raise SettingsError(f"метка {key}: значение не строка")
        labels[key] = unescape_dollars(value, f"метка {key}")
    if not env:
        raise SettingsError(f"у службы {service} в источнике пустое окружение")
    for key, target in DATA_DIR_KEYS.items():
        # Версия монтирует каталоги данных по постоянным путям (compose.template.json), а корень
        # контейнера только для чтения: другой путь в настройках означал бы запись мимо диска данных.
        if key in env and env[key].rstrip("/") != target:
            raise SettingsError(
                f"{key} в настройках стека не равен {target}: версия ограничителя монтирует каталог "
                "данных только по этому пути")
    profiles = svc.get("profiles") or []
    project = doc.get("name")
    return Source(env, labels, isinstance(profiles, list) and GATE_PROFILE in profiles,
                  project if isinstance(project, str) else "")


# --- отпечаток ------------------------------------------------------------------

def fingerprint(env: Mapping[str, str]) -> str:
    """SHA-256 отсортированного списка `ключ=sha256(значение)`."""
    lines = [f"{key}={hashlib.sha256(env[key].encode('utf-8')).hexdigest()}\n" for key in sorted(env)]
    return hashlib.sha256("".join(lines).encode("utf-8")).hexdigest()


def diff_keys(old: Mapping[str, str], new: Mapping[str, str]) -> Tuple[List[str], List[str], List[str]]:
    added = sorted(set(new) - set(old))
    removed = sorted(set(old) - set(new))
    changed = sorted(key for key in set(old) & set(new) if old[key] != new[key])
    return added, removed, changed


# --- файл окружения -------------------------------------------------------------

def render_env_file(env: Mapping[str, str]) -> str:
    """Значения — в одинарных кавычках: compose читает их буквально, без подстановок."""
    lines: List[str] = []
    for key in sorted(env):
        value = env[key]
        if "'" in value:
            raise SettingsError(f"{key}: значение содержит одинарную кавычку — в файл окружения не переносится")
        if "\n" in value or "\r" in value or "\x00" in value:
            raise SettingsError(f"{key}: значение содержит перевод строки — в файл окружения не переносится")
        if value.endswith("\\"):
            # compose читает `\'` как экранированную кавычку и захватывает следующую строку
            raise SettingsError(f"{key}: значение кончается обратным слешем — в файл окружения не переносится")
        lines.append(f"{key}='{value}'\n")
    return "".join(lines)


def parse_env_file(text: str) -> Dict[str, str]:
    """Читает только формат, который пишет render_env_file."""
    env: Dict[str, str] = {}
    for number, line in enumerate(text.splitlines(), 1):
        if not line:
            continue
        key, sep, rest = line.partition("=")
        if (not sep or not KEY_RE.match(key) or len(rest) < 2 or rest[0] != "'" or rest[-1] != "'"
                or "'" in rest[1:-1] or rest[1:-1].endswith("\\")):
            raise SettingsError(f"строка {number} файла окружения записана не этим скриптом")
        if key in env:
            raise SettingsError(f"строка {number} файла окружения: ключ {key} повторяется")
        env[key] = rest[1:-1]
    return env


# --- маршрут Traefik ------------------------------------------------------------

def _as_int(value: str, where: str) -> int:
    if not value.isdigit():
        raise SettingsError(f"метка {where}: ожидается целое число")
    return int(value)


def _as_bool(value: str, where: str) -> bool:
    if value not in ("true", "false"):
        raise SettingsError(f"метка {where}: ожидается true или false")
    return value == "true"


def _as_list(value: str, where: str) -> List[str]:
    items = [item.strip() for item in value.split(",")]
    if not all(items):
        raise SettingsError(f"метка {where}: пустой элемент списка")
    return items


def _local_ref(value: str, where: str) -> str:
    """Ссылка внутри файлового поставщика пишется без @file; другой поставщик недопустим."""
    name, sep, provider = value.partition("@")
    if sep and provider != "file":
        raise SettingsError(f"метка {where}: ссылка на поставщика {provider} — в файл маршрута не переносится")
    if not NAME_RE.match(name):
        raise SettingsError(f"метка {where}: недопустимое имя")
    return name


def build_route(labels: Mapping[str, str], upstream_host: str, health_port: int) -> Dict[str, Any]:
    """Переводит метки `traefik.http.*` в конфигурацию файлового поставщика.

    Переносятся только известные ключи; неизвестная метка — остановка, а не тихий пропуск:
    потерянная настройка маршрута хуже отказа.
    """
    if not HOST_RE.match(upstream_host):
        raise SettingsError("недопустимое имя узла backend")
    routers: Dict[str, Dict[str, Any]] = {}
    middlewares: Dict[str, Dict[str, Any]] = {}
    services: Dict[str, Dict[str, Any]] = {}
    for label in sorted(labels):
        value = labels[label]
        parts = label.split(".")
        if [p.lower() for p in parts[:2]] != ["traefik", "http"]:
            if label.lower() in ("traefik.enable", "traefik.docker.network"):
                continue  # нужны только поставщику docker
            if parts[0].lower() == "traefik":
                raise SettingsError(f"метка {label}: не поддерживается")
            continue  # не относится к Traefik
        if len(parts) < 5:
            raise SettingsError(f"метка {label}: не поддерживается")
        kind, name = parts[2].lower(), parts[3]
        if not NAME_RE.match(name):
            raise SettingsError(f"метка {label}: недопустимое имя")
        tail = [p.lower() for p in parts[4:]]
        if kind == "routers":
            node = routers.setdefault(name, {})
            if tail == ["rule"]:
                node["rule"] = value
            elif tail == ["entrypoints"]:
                node["entryPoints"] = _as_list(value, label)
            elif tail == ["service"]:
                node["service"] = _local_ref(value, label)
            elif tail == ["middlewares"]:
                node["middlewares"] = [_local_ref(item, label) for item in _as_list(value, label)]
            elif tail == ["priority"]:
                node["priority"] = _as_int(value, label)
            elif tail == ["tls"]:
                if not _as_bool(value, label):
                    raise SettingsError(f"метка {label}: маршрут без TLS не переносится")
                node.setdefault("tls", {})
            elif tail == ["tls", "certresolver"]:
                node.setdefault("tls", {})["certResolver"] = value
            elif tail == ["tls", "options"]:
                node.setdefault("tls", {})["options"] = _local_ref(value, label)
            else:
                raise SettingsError(f"метка {label}: не поддерживается")
        elif kind == "middlewares":
            node = middlewares.setdefault(name, {})
            if len(tail) == 3 and tail[:2] == ["headers", "customrequestheaders"]:
                header = parts[6]  # имя заголовка — как записано
                node.setdefault("headers", {}).setdefault("customRequestHeaders", {})[header] = value
            elif tail in (["ratelimit", "average"], ["ratelimit", "burst"]):
                node.setdefault("rateLimit", {})[tail[1]] = _as_int(value, label)
            elif tail == ["ratelimit", "period"]:
                node.setdefault("rateLimit", {})["period"] = value
            elif tail == ["passtlsclientcert", "pem"]:
                node.setdefault("passTLSClientCert", {})["pem"] = _as_bool(value, label)
            elif tail == ["compress"]:
                if not _as_bool(value, label):
                    raise SettingsError(f"метка {label}: ожидается true")
                node.setdefault("compress", {})
            elif tail == ["compress", "includedcontenttypes"]:
                node.setdefault("compress", {})["includedContentTypes"] = _as_list(value, label)
            elif tail == ["compress", "excludedcontenttypes"]:
                node.setdefault("compress", {})["excludedContentTypes"] = _as_list(value, label)
            elif tail == ["compress", "minresponsebodybytes"]:
                node.setdefault("compress", {})["minResponseBodyBytes"] = _as_int(value, label)
            else:
                raise SettingsError(f"метка {label}: не поддерживается")
        elif kind == "services":
            if tail != ["loadbalancer", "server", "port"]:
                raise SettingsError(f"метка {label}: не поддерживается")
            port = _as_int(value, label)
            if not 1 <= port <= 65535:
                raise SettingsError(f"метка {label}: недопустимый порт")
            services[name] = {"loadBalancer": {
                "servers": [{"url": f"http://{upstream_host}:{port}"}],
                # Traefik не шлёт запросы в контейнер, который ещё не отвечает. Готовность базы
                # здесь не проверяется: /health/ready отвечает 200 и при not_ready.
                "healthCheck": {"path": HEALTH_PATH, "port": health_port,
                                "interval": HEALTH_INTERVAL, "timeout": HEALTH_TIMEOUT},
            }}
        else:
            raise SettingsError(f"метка {label}: не поддерживается")

    if not routers:
        raise SettingsError("в источнике нет меток маршрута backend")
    for name, router in sorted(routers.items()):
        if not router.get("rule"):
            raise SettingsError(f"маршрут {name}: нет правила")
        if not router.get("entryPoints"):
            raise SettingsError(f"маршрут {name}: нет точки входа")
        if "tls" not in router:
            raise SettingsError(f"маршрут {name}: нет TLS")
        target = router.get("service")
        if target is None:
            raise SettingsError(f"маршрут {name}: служба не указана явно")
        if target not in services:
            raise SettingsError(f"маршрут {name}: служба {target} не описана метками")
        for mw in router.get("middlewares", []):
            if mw not in middlewares:
                raise SettingsError(f"маршрут {name}: обработчик {mw} не описан метками")
    for name, node in sorted(middlewares.items()):
        if len(node) != 1:
            raise SettingsError(f"обработчик {name}: должен быть ровно одного вида")
    http: Dict[str, Any] = {"routers": routers, "services": services}
    if middlewares:
        http["middlewares"] = middlewares
    return {"http": http}


def render_route_file(route: Mapping[str, Any]) -> str:
    # JSON — допустимый YAML; так не нужен модуль yaml и нет вопросов к кавычкам.
    return ("# Создано backend_settings.py render из настроек стека. Руками не править.\n"
            + json.dumps(route, ensure_ascii=False, indent=2, sort_keys=True) + "\n")


# --- запись ---------------------------------------------------------------------

def _temp_prefix(path: Path) -> str:
    return f".{path.name}.tmp-"


STALE_TEMP_SECONDS = 60


def drop_stale_temps(path: Path, now: Optional[float] = None) -> int:
    """Убирает временные копии, оставшиеся от прерванной записи (в них могут быть секреты).

    Запись длится доли секунды; файл моложе минуты может принадлежать идущему сейчас запуску —
    его не трогаем.
    """
    now = time.time() if now is None else now
    count = 0
    for stale in path.parent.glob(_temp_prefix(path) + "*"):
        try:
            if stale.is_symlink() or not stale.is_file() or now - stale.stat().st_mtime < STALE_TEMP_SECONDS:
                continue
            stale.unlink()
            count += 1
        except FileNotFoundError:
            continue
    return count


def write_private(path: Path, text: str, mode: int) -> None:
    """Запись через временный файл в том же каталоге: читатель видит старое или новое целиком.

    Временный файл создаётся с правами 0600 и живёт доли секунды; остаток от прерванной записи
    убирает drop_stale_temps при следующем запуске. Запись на месте хуже: ограничитель или Traefik
    могли бы прочитать половину файла.
    """
    fd, tmp = tempfile.mkstemp(prefix=_temp_prefix(path), dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass
        raise


def read_text(path: Path) -> Optional[str]:
    try:
        return path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None


# --- контейнер ------------------------------------------------------------------

def run_docker(args: Sequence[str]) -> str:
    proc = subprocess.run(["docker", *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          text=True, timeout=30, check=False)
    if proc.returncode != 0:
        # stderr Docker не содержит значений окружения; первая строка достаточна.
        first = (proc.stderr.strip().splitlines() or ["нет вывода"])[0]
        raise SettingsError(f"docker {args[0]}: {first}")
    return proc.stdout


def _env_list(text: str, what: str) -> Dict[str, str]:
    try:
        items = json.loads(text)
    except ValueError:
        raise SettingsError(f"{what}: Docker вернул не JSON") from None
    env: Dict[str, str] = {}
    for item in items or []:
        key, _, value = str(item).partition("=")
        env[key] = value
    return env


def find_container(docker: Docker, service: str, allow_none: bool = False,
                   src: Optional[Source] = None) -> Optional[str]:
    """Работающий контейнер backend, с которым сверяются настройки.

    Пока backend запускает стек — это контейнер проекта стека; одноимённые службы других проектов
    на сервере не мешают. Когда backend принадлежит ограничителю — это контейнер вне проекта стека,
    а работающий контейнер самого стека означает второй backend: оба отвечали бы по одному имени.
    Если имя проекта в источнике не названо, контейнер должен быть один, как раньше.
    """
    out = docker(["ps", "--no-trunc", "--filter", f"label=com.docker.compose.service={service}",
                  "--format", '{{.ID}}\t{{.Label "com.docker.compose.project"}}'])
    rows = [line.split("\t", 1) + [""] for line in out.splitlines() if line.strip()]
    project = src.project if src is not None else ""
    stack = [row[0] for row in rows if project and row[1] == project]
    other = [row[0] for row in rows if not (project and row[1] == project)]
    if src is not None and src.gate_owned and stack:
        raise SettingsError(
            f"работает контейнер службы {service} прежнего стека (проект {project}), хотя backend принадлежит "
            "ограничителю: два контейнера отвечали бы по одному имени. Остановите и удалите его")
    ids = stack if (project and src is not None and not src.gate_owned) else other
    if not ids and allow_none:
        return None
    if len(ids) != 1:
        raise SettingsError(
            f"работающих контейнеров службы {service}: {len(ids)}; укажите нужный через --container")
    return ids[0]


def container_env(docker: Docker, container: str, source_keys: Sequence[str]) -> Dict[str, str]:
    """Окружение контейнера без переменных образа и ключей описания версии."""
    env = _env_list(docker(["inspect", "--type", "container", "--format", "{{json .Config.Env}}", container]),
                    "контейнер")
    image = docker(["inspect", "--type", "container", "--format", "{{.Image}}", container]).strip()
    image_env = _env_list(docker(["image", "inspect", "--format", "{{json .Config.Env}}", image]), "образ")
    known = set(source_keys)
    result: Dict[str, str] = {}
    for key, value in env.items():
        if key in VERSION_KEYS:
            continue
        if key not in known and image_env.get(key) == value:
            continue  # пришло из образа (PATH, NODE_VERSION, …), а не из настроек
        result[key] = value
    return result


# --- команды --------------------------------------------------------------------

def _read_source(arg: str, service: str, stdin: Any) -> Source:
    if arg == "-":
        text = stdin.read()
    else:
        text = read_text(Path(arg))
        if text is None:
            raise SettingsError(f"нет файла источника: {arg}")
    return load_source(text, service)


def _print_names(out: Any, title: str, names: Sequence[str]) -> None:
    if names:
        out.write(f"{title} ({len(names)}): {', '.join(names)}\n")


def _report_diff(out: Any, where: str, want: Mapping[str, str], got: Mapping[str, str]) -> bool:
    """Печатает имена расходящихся ключей; True — расхождений нет."""
    added, removed, changed = diff_keys(want, got)
    _print_names(out, f"{where} лишние", added)
    _print_names(out, f"{where} нет", removed)
    _print_names(out, f"{where} другое значение", changed)
    return not (added or removed or changed)


def _route_text(src: Source, args: argparse.Namespace) -> str:
    return render_route_file(build_route(src.labels, args.upstream_host, args.health_port))


def _live_route_state(live: Optional[str], want: str) -> str:
    if live is None:
        return "отсутствует"
    return "совпадает" if live == want else "отличается"


def cmd_render(args: argparse.Namespace, stdin: Any, out: Any) -> int:
    src = _read_source(args.config, args.service, stdin)
    env = src.env
    # Сначала всё проверить и собрать, потом писать: при ошибке оба файла остаются прежними.
    env_text = render_env_file(env)
    if parse_env_file(env_text) != env:
        raise SettingsError("внутренняя ошибка: файл окружения читается не так, как записан")
    route_text = _route_text(src, args)
    env_path, staged_path = Path(args.env_out), Path(args.route_staged)
    for path in (env_path, staged_path):
        if not path.parent.is_dir():
            raise SettingsError(f"нет каталога {path.parent}")
    old_text = read_text(env_path)
    # Заготовка установки (bootstrap.sh) — одни комментарии: настроек в ней нет, сравнивать нечего,
    # она сохраняется как <файл>.prev. Файл с настройками в чужом формате по-прежнему останавливает.
    foreign = old_text is not None and bool(old_text.strip()) and all(
        not line.strip() or line.lstrip().startswith("#") for line in old_text.splitlines())
    old_env = parse_env_file(old_text) if old_text is not None and not foreign else None
    old_staged = read_text(staged_path)

    out.write(f"Ключей окружения backend: {len(env)}\n")
    if foreign:
        out.write(f"Прежний файл окружения — заготовка установки без настроек: сохраняется как "
                  f"{env_path.name}.prev\n")
    elif old_env is None:
        out.write("Прежнего файла окружения нет.\n")
    else:
        added, removed, changed = diff_keys(old_env, env)
        _print_names(out, "Добавлены", added)
        _print_names(out, "Удалены", removed)
        _print_names(out, "Изменены", changed)
        if not (added or removed or changed):
            out.write("Окружение не изменилось.\n")
    out.write("Заготовка маршрута Traefik: "
              + ("не изменилась" if old_staged == route_text else "изменилась" if old_staged is not None
                 else "новая") + "\n")
    if args.route_live:
        state = _live_route_state(read_text(Path(args.route_live)), route_text)
        out.write(f"Действующий маршрут Traefik: {state}\n")
        if state != "совпадает" and src.gate_owned:
            out.write("Действующий маршрут не тронут. Порядок: пересоздать backend, затем publish-route.\n")
    out.write(f"Отпечаток окружения: {fingerprint(env)}\n")
    if args.check:
        out.write("Проверка без записи: файлы не тронуты.\n")
        return 0
    prev_path = env_path.with_name(env_path.name + ".prev")
    stale = drop_stale_temps(env_path) + drop_stale_temps(prev_path) + drop_stale_temps(staged_path)
    if stale:
        out.write(f"Убрано временных копий от прерванной записи: {stale}\n")
    if old_text is not None and old_text != env_text:
        write_private(prev_path, old_text, 0o600)
    if old_text != env_text:
        write_private(env_path, env_text, 0o600)
    if old_staged != route_text:
        write_private(staged_path, route_text, 0o600)
    out.write(f"Записано: {env_path}, {staged_path}\n")
    return 0


def cmd_publish_route(args: argparse.Namespace, stdin: Any, out: Any, docker: Docker = run_docker) -> int:
    """Заготовка становится действующим маршрутом — только если backend уже знает эти настройки."""
    src = _read_source(args.config, args.service, stdin)
    route_text = _route_text(src, args)
    live_path = Path(args.route_live)
    if not live_path.parent.is_dir():
        raise SettingsError(f"нет каталога {live_path.parent}")
    if read_text(Path(args.route_staged)) != route_text:
        raise SettingsError("заготовка маршрута не соответствует настройкам стека — сначала render")
    file_text = read_text(Path(args.env_out))
    if file_text is None or parse_env_file(file_text) != src.env:
        raise SettingsError("файл окружения не соответствует настройкам стека — сначала render")
    # Прежний backend стека проверяется и при явном --container: пока он жив, у Traefik были бы два
    # маршрута с одним правилом, а имя backend вело бы на оба контейнера.
    found = find_container(docker, args.service, allow_none=True, src=src)
    container = args.container or found
    if container is None:
        out.write("Работающего backend нет: маршрут публикуется до его запуска.\n")
    else:
        live_env = container_env(docker, container, list(src.env))
        if not _report_diff(out, "В контейнере", src.env, live_env):
            out.write("ОТКАЗ: работающий backend запущен с другими настройками. Сначала пересоздать "
                      "backend, потом публиковать маршрут.\n")
            return 1
    drop_stale_temps(live_path)
    if read_text(live_path) == route_text:
        out.write("Действующий маршрут уже совпадает.\n")
        return 0
    write_private(live_path, route_text, args.route_mode)
    out.write(f"Маршрут опубликован: {live_path}\n")
    return 0


def cmd_verify(args: argparse.Namespace, stdin: Any, out: Any, docker: Docker = run_docker) -> int:
    src = _read_source(args.config, args.service, stdin)
    env = src.env
    out.write(f"Отпечаток источника:   {fingerprint(env)}\n")
    out.write("Backend запускает: " + ("ограничитель" if src.gate_owned else "прежний стек") + "\n")
    ok = True

    file_text = read_text(Path(args.env_out))
    if file_text is None:
        if src.gate_owned or args.require_file:
            out.write(f"Файла окружения {args.env_out} нет.\n")
            ok = False
        else:
            out.write(f"Файла окружения {args.env_out} нет (до перевода под ограничитель это нормально).\n")
    else:
        file_env = parse_env_file(file_text)
        out.write(f"Отпечаток файла:       {fingerprint(file_env)}\n")
        ok = _report_diff(out, "В файле", env, file_env) and ok

    if src.gate_owned:
        # Метки не действуют: единственный маршрут к backend — файл. Его потеря или старый секрет
        # заголовка агента 1С — такой же отказ, как расхождение окружения.
        if not args.route_live:
            raise SettingsError("backend запускает ограничитель: укажите --route-live")
        state = _live_route_state(read_text(Path(args.route_live)), _route_text(src, args))
        out.write(f"Действующий маршрут Traefik: {state}\n")
        if state != "совпадает":
            ok = False
            out.write("Если backend уже пересоздан с этими настройками — publish-route.\n")

    if not args.no_container:
        container = args.container or find_container(docker, args.service, src=src)
        live = container_env(docker, container, list(env))
        out.write(f"Отпечаток контейнера:  {fingerprint(live)}\n")
        ok = _report_diff(out, "В контейнере", env, live) and ok

    out.write("СОВПАДАЕТ\n" if ok else "РАСХОЖДЕНИЕ\n")
    return 0 if ok else 1


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="backend_settings.py", description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("render", "publish-route", "verify"):
        p = sub.add_parser(name)
        p.add_argument("--config", required=True,
                       help="JSON из `docker compose config --format json`; «-» — стандартный ввод")
        p.add_argument("--service", default="backend")
        p.add_argument("--env-out", default=DEFAULT_ENV_OUT)
        p.add_argument("--route-live", required=(name == "publish-route"),
                       help="действующий файл маршрута в каталоге файлового поставщика Traefik")
        p.add_argument("--upstream-host", default="backend", help="имя backend в сети Traefik")
        p.add_argument("--health-port", type=int, default=3000)
        if name != "verify":
            p.add_argument("--route-staged", default=DEFAULT_ROUTE_STAGED,
                           help="заготовка маршрута рядом с настройками ограничителя")
        if name == "render":
            p.add_argument("--check", action="store_true", help="всё проверить и показать, ничего не писать")
        if name == "publish-route":
            p.add_argument("--route-mode", type=lambda s: int(s, 8), default=0o600,
                           help="права файла маршрута (в нём секрет входа агента 1С), по умолчанию 600")
        if name != "render":
            p.add_argument("--container", help="имя или ID контейнера backend")
        if name == "verify":
            p.add_argument("--no-container", action="store_true", help="не сверять работающий контейнер")
            p.add_argument("--require-file", action="store_true", help="отсутствие файла окружения — расхождение")
    return parser


def main(argv: Optional[Sequence[str]] = None, stdin: Any = None, out: Any = None) -> int:
    stdin = stdin if stdin is not None else sys.stdin
    out = out if out is not None else sys.stdout
    args = build_parser().parse_args(argv)
    try:
        if args.command == "render":
            return cmd_render(args, stdin, out)
        if args.command == "publish-route":
            return cmd_publish_route(args, stdin, out)
        return cmd_verify(args, stdin, out)
    except SettingsError as exc:
        out.write(f"ОШИБКА: {exc}\n")
        return 2
    except (OSError, subprocess.TimeoutExpired) as exc:
        out.write(f"ОШИБКА: {exc.__class__.__name__}: {getattr(exc, 'strerror', None) or 'команда не ответила'}\n")
        return 2


if __name__ == "__main__":
    sys.exit(main())
