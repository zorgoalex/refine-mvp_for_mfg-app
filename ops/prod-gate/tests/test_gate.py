"""Тесты ограничителя выкладки. Запуск: python3 -m unittest discover -s ops/prod-gate/tests

Docker не нужен: вызовы внешних программ подменены.
"""

from __future__ import annotations

import contextlib
import errno
import hashlib
import io
import json
import os
import subprocess
import sys
import fcntl
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import erp_prod_gate as g  # noqa: E402

IMG = {v: f"ghcr.io/zorgoalex/erp-prod@sha256:{c * 64}" for v, c in (("1.0", "a"), ("2.0", "b"), ("3.0", "c"))}
PREFIXES = ("ghcr.io/zorgoalex/", "docker.io/library/")


class FakeDocker:
    """Запоминает вызовы и ведёт себя как Docker: контейнеры создаются из описания, переданного в `up`."""

    def __init__(self) -> None:
        self.calls: list[list[str]] = []
        self.timeouts: list[int | None] = []        # предел времени каждого вызова, по порядку
        self.fail_on: str | None = None
        self.fail_up_for: set[str] = set()          # версии, запуск которых не удаётся
        self.timeout_on: str | None = None
        self.volumes: dict[str, str] = {}
        self.image_labels: dict[str, str] = {}      # образ → JSON меток
        self.networks: set[str] = set()             # внешние сети, существующие на сервере
        self.foreign: list[tuple[str, str, str, str]] = []   # (имя, проект, сеть, служба) контейнеров в общих сетях
        self.foreign_fails = False
        self.local_images: set[str] = set()         # образы, уже скачанные на сервер
        self.slow: dict[str, float] = {}            # слово команды → сколько секунд она занимает
        self.tick = None                            # вызывается с числом секунд, занятых командой
        self.extra_network: str | None = None       # сеть, к которой контейнер подключён сверх описания
        self.containers: dict[str, dict] = {}       # служба → контейнер
        self.state, self.health = "running", "healthy"
        self.inherit_mounts = False                 # имитация наследования монтирований прежнего контейнера
        self.on_pull = None
        self.on_start = None                        # вызывается при up и start
        self.on_ps = None                           # вызывается при запросе состояния служб
        self.stop_works = True
        self.created = 0

    def __call__(self, argv, **_kwargs):
        argv = list(argv)
        self.calls.append(argv)
        self.timeouts.append(_kwargs.get("timeout"))
        if self.timeout_on and self.timeout_on in argv:
            raise subprocess.TimeoutExpired(argv, 1)
        for word, seconds in self.slow.items():
            if word in argv and self.tick:
                limit = _kwargs.get("timeout")
                self.tick(min(seconds, limit) if limit else seconds)
                if limit and seconds > limit:
                    raise subprocess.TimeoutExpired(argv, limit)
        text, code = "", 0
        if self.fail_on and self.fail_on in argv:
            text, code = "boom: password=supersecret123", 1
        elif argv[:2] == ["docker", "pull"]:
            if self.on_pull:
                self.on_pull()
            self.local_images.add(argv[-1])
        elif argv[:2] == ["docker", "ps"] and any(a.startswith("network=") for a in argv):
            # поиск чужих контейнеров с именем службы в общей сети: «имя<TAB>проект»
            network = next(a.split("=", 1)[1] for a in argv if a.startswith("network="))
            service = next(a.rsplit("=", 1)[1] for a in argv if a.startswith("label=com.docker.compose.service="))
            if self.foreign_fails:
                code = 1
            text = "\n".join(f"{name}\t{project}" for name, project, net, svc in self.foreign
                             if net == network and svc == service)
        elif argv[:2] == ["docker", "ps"]:
            def labels(c):
                return dict(i.split("=", 1) for i in c["Labels"].split(",") if "=" in i)
            if "--format" in argv:
                text = "\n".join(f"{c['ID'] * 2} {labels(c).get(g.LABEL_VERSION, '')} {labels(c).get(g.LABEL_SHA, '')}"
                                 for c in self.containers.values())
            else:
                wanted = [a.split("=", 1)[1] for a in argv if a.startswith("label=")]
                text = "\n".join(c["ID"] * 2 for c in self.containers.values()
                                 if all(w in c["Labels"].split(",") for w in wanted if not w.startswith("com.docker"))
                                 and ("--all" in argv or c.get("state", self.state) == "running"))
        elif argv[:2] == ["docker", "rm"]:
            self.containers = {k: c for k, c in self.containers.items() if c["ID"] * 2 not in argv}
        elif argv[:3] == ["docker", "image", "inspect"]:
            fmt = argv[argv.index("--format") + 1]
            if argv[-1] not in self.local_images:
                code = 1
            elif fmt == "{{.Id}}":
                text = "sha256:" + "0" * 64
            else:
                text = (self.image_labels if "Labels" in fmt else self.volumes).get(argv[-1], "null")
        elif argv[:3] == ["docker", "network", "inspect"]:
            code = 0 if argv[-1] in self.networks else 1
            text = argv[-1] if code == 0 else ""
        elif argv[:2] == ["docker", "inspect"]:
            c = next((c for c in self.containers.values() if c["ID"] == argv[-1]), None)
            code = 0 if c else 1
            text = json.dumps({k: c[k] for k in ("mounts", "restart", "read_only", "networks")}) if c else ""
        elif "up" in argv and Path(argv[argv.index("-f") + 1]).parent.name in self.fail_up_for:
            text, code = "boom", 1
        elif "start" in argv:
            if self.on_start:
                self.on_start()
            for c in self.containers.values():
                c.pop("state", None)
        elif "stop" in argv:
            if self.stop_works:
                for c in self.containers.values():
                    c["state"] = "exited"
        elif "up" in argv:
            # Как Compose 5: контейнер с прежним описанием остаётся (остановленный — запускается);
            # --force-recreate и --renew-anon-volumes пересоздают; имена служб сужают действие.
            if self.on_start:
                self.on_start()
            tail = argv[argv.index("up") + 1:]
            names = [a for a in tail if not a.startswith("-") and a != "never"]
            force = "--force-recreate" in tail or "--renew-anon-volumes" in tail
            if "--force-recreate" in tail:
                self.health = "healthy"             # пересозданный контейнер начинает с чистого состояния
            doc = json.loads(Path(argv[argv.index("-f") + 1]).read_text(encoding="utf-8"))
            old = self.containers
            self.containers = {k: c for k, c in old.items() if names and k not in names}
            for name, svc in sorted(doc["services"].items()):
                if names and name not in names:
                    continue
                spec = json.dumps(svc, sort_keys=True)
                if name in old and old[name]["spec"] == spec and not force:
                    self.containers[name] = old[name]
                    old[name].pop("state", None)        # остановленный контейнер запускается снова
                    continue
                mounts = [{"Type": v["type"], "Source": v.get("source", ""), "Destination": v["target"],
                           "RW": not v.get("read_only", False)} for v in svc.get("volumes") or []]
                if self.inherit_mounts and name in old:
                    mounts = old[name]["mounts"]
                self.created += 1
                project = argv[argv.index("-p") + 1]
                nets = {}
                for key in svc.get("networks") or ["default"]:
                    ndef = (doc.get("networks") or {}).get(key) or {}
                    nets[ndef["name"] if ndef.get("external") else f"{project}_{key}"] = {}
                if self.extra_network:
                    nets[self.extra_network] = {}
                self.containers[name] = {
                    "networks": nets, "ID": f"{self.created:012x}", "Service": name, "Image": svc["image"], "spec": spec,
                    "Labels": ",".join(f"{k}={v}" for k, v in (svc.get("labels") or {}).items()),
                    "mounts": mounts, "restart": svc.get("restart", "no").split(":")[0],
                    "read_only": svc.get("read_only", False)}
        elif "down" in argv:
            self.containers = {}
        elif "ps" in argv:
            if self.on_ps:
                self.on_ps()
            text = "\n".join(json.dumps({"ID": c["ID"], "Service": c["Service"], "State": c.get("state", self.state),
                                         "Health": c.get("health", self.health), "Image": c["Image"],
                                         "Labels": c["Labels"]})
                             for c in self.containers.values())
        return subprocess.CompletedProcess(argv, code, text, "")

    def ran(self, *words: str) -> bool:
        return any(all(w in call for w in words) for call in self.calls)

    def count(self, word: str) -> int:
        return len([c for c in self.calls if word in c])

    def version_of(self, service: str = "core") -> str:
        labels = dict(i.split("=", 1) for i in self.containers[service]["Labels"].split(",") if "=" in i)
        return labels.get(g.LABEL_VERSION, "")


class GateCase(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.paths = g.Paths(root=self.root)
        self.disk = self.root / "disk"
        self.data = self.disk / "erp-prod"
        (self.data / "pg").mkdir(parents=True)
        for d in (self.paths.releases, self.paths.incoming, self.paths.approved.parent):
            d.mkdir(parents=True, exist_ok=True)
        self.docker = FakeDocker()
        self.out = io.StringIO()
        self.mounted = True
        self.mount_points = [str(self.disk)]
        self.cfg = g.Config(data_mount=str(self.disk), data_dir=str(self.data), image_prefixes=PREFIXES,
                            health_wait_seconds=0, load_idle_seconds=1, read_min_interval_seconds=0,
                            boot_lock_wait_seconds=1, command_lock_wait_seconds=0)
        self.now = 1764936000.0     # 2026-12-05 12:00:00 UTC
        self.mono = 1000.0
        self.docker.tick = self.advance
        self.gate = g.Gate(self.paths, self.cfg, self.docker, self.out, ismount=lambda _p: self.mounted,
                           mountpoints=lambda: list(self.mount_points), clock=lambda: self.now,
                           monotonic=lambda: self.mono)

    def advance(self, seconds: float) -> None:
        self.now += seconds
        self.mono += seconds

    def bind(self, sub: str = "pg", target: str = "/d", **extra) -> dict:
        return {"type": "bind", "source": str(self.data / sub), "target": target,
                "bind": {"create_host_path": False}, **extra}

    def compose(self, version: str = "1.0", **service) -> dict:
        return {"services": {"core": {"image": IMG.get(version, IMG["1.0"]), "read_only": True, **service}}}

    def release(self, version: str, compose: dict | None = None) -> bytes:
        return json.dumps({"version": version, "commit": "abc1234", "created": "2026-11-29T00:00:00Z",
                           "compose": compose if compose is not None else self.compose(version)}).encode()

    def load(self, version: str = "1.0", compose: dict | None = None) -> str:
        data = self.release(version, compose)
        self.gate.load(version, io.BytesIO(data))
        return hashlib.sha256(data).hexdigest()

    def approve(self, version: str, sha: str) -> None:
        with self.paths.approved.open("a", encoding="utf-8") as f:
            f.write(f"{version} {sha} 2026-11-29T00:00:00+00:00 owner\n")

    def deployed(self, version: str = "1.0", compose: dict | None = None) -> None:
        self.approve(version, self.load(version, compose))
        self.gate.dispatch(f"deploy {version}")

    def st(self) -> tuple[str, str, str, str]:
        s = self.gate.state()
        return s["current"], s["good"], s["prev_good"], s["phase"]


class CommandGrammar(GateCase):
    def test_дано_команда_с_метасимволами_тогда_отказ_и_ничего_не_запущено(self) -> None:
        for bad in ("status; id", "restart core && id", "deploy $(id)", "discard ../../etc", "status\nid",
                    "deploy 1.0 | sh", "STATUS", "deploy -f", "deploy 1.0 2.0"):
            with self.subTest(bad=bad), self.assertRaises(g.GateError):
                self.gate.dispatch(bad)
        self.assertEqual(self.docker.calls, [])

    def test_дано_неизвестная_или_убранная_команда_тогда_отказ(self) -> None:
        for bad in ("shell", "exec core", "approve 1.0", "logs core", "stats", "backup-now", "boot"):
            with self.subTest(bad=bad), self.assertRaises(g.GateError):
                self.gate.dispatch(bad)
        self.assertEqual(self.docker.calls, [])

    def test_дано_пустая_команда_тогда_справка(self) -> None:
        self.gate.dispatch("")
        self.assertIn("status", self.out.getvalue())


class Quarantine(GateCase):
    def test_дано_корректное_описание_тогда_оно_в_карантине_и_Docker_не_вызывался(self) -> None:
        sha = self.load("1.0")
        rel = self.gate.snapshot("1.0")
        self.assertEqual((rel.sha, rel.images), (sha, [IMG["1.0"]]))
        self.assertEqual(self.docker.calls, [], "до одобрения ничего не должно попадать в Docker")
        self.assertFalse((self.paths.run / "1.0").exists(), "описание для Docker создаётся только при запуске")

    def test_дано_описание_отклонено_тогда_Docker_не_вызывался_и_следов_нет(self) -> None:
        with self.assertRaises(g.GateError):
            self.load("1.0", self.compose(privileged=True))
        self.assertEqual(self.docker.calls, [])
        self.assertFalse((self.paths.releases / "1.0").exists())
        self.assertEqual([p.name for p in self.paths.incoming.iterdir()], [])

    def test_дано_версия_уже_загружена_тогда_повторная_загрузка_отклонена(self) -> None:
        sha = self.load("1.0")
        with self.assertRaises(g.GateError):
            self.load("1.0", self.compose(user="1000"))
        self.assertEqual(self.gate.snapshot("1.0").sha, sha)

    def test_дано_версия_удалена_тогда_её_имя_нельзя_занять_другим_описанием(self) -> None:
        self.load("1.0")
        self.gate.dispatch("discard 1.0")
        with self.assertRaises(g.GateError) as ctx:
            self.load("1.0", self.compose("2.0"))
        self.assertIn("уже использовалось", str(ctx.exception))
        self.assertFalse((self.paths.releases / "1.0").exists())

    def test_дано_список_использованных_имён_недоступен_тогда_приём_закрыт(self) -> None:
        self.load("1.0")
        used = self.paths.state / "used-versions"
        other = self.root / "other-list"
        other.write_text("", encoding="utf-8")
        used.unlink()
        used.symlink_to(other)
        with self.assertRaises(g.GateError) as ctx:
            self.load("2.0")
        self.assertIn("приём версий закрыт", str(ctx.exception))
        self.assertEqual(self.gate.loaded_versions(), ["1.0"])

    def test_дано_описание_не_JSON_или_пусто_или_велико_тогда_отказ(self) -> None:
        for data in (b"", b"not json", b"[1, 2]", b"\xff\xfe", b"{" + b" " * (g.RELEASE_LIMIT + 1) + b"}"):
            with self.subTest(size=len(data)), self.assertRaises(g.GateError):
                self.gate.load("2.0", io.BytesIO(data))
            self.assertFalse((self.paths.releases / "2.0").exists())

    def test_дано_повторяющийся_ключ_тогда_отказ(self) -> None:
        good = json.dumps(self.compose("2.0"))
        evil = json.dumps(self.compose("2.0", privileged=True))
        data = ('{"version": "2.0", "commit": "x", "created": "y", "compose": %s, "compose": %s}' % (evil, good)).encode()
        with self.assertRaises(g.GateError):
            self.gate.load("2.0", io.BytesIO(data))

    def test_дано_лишнее_поле_или_чужая_версия_или_плохой_commit_тогда_отказ(self) -> None:
        for override in ({"script": "rm -rf /"}, {"version": "9.9"}, {"commit": "abc; id"}, {"compose": []},
                         {"compose": {"services": {"core": {}}}}):
            doc = json.loads(self.release("2.0"))
            doc.update(override)
            with self.subTest(override=override), self.assertRaises(g.GateError):
                self.gate.load("2.0", io.BytesIO(json.dumps(doc).encode()))
            self.assertFalse((self.paths.releases / "2.0").exists())

    def test_дано_недопустимое_имя_версии_тогда_отказ(self) -> None:
        for bad in ("../1", "", ".hidden", "a/b", "x" * 80):
            with self.subTest(bad=bad), self.assertRaises(g.GateError):
                self.gate.load(bad, io.BytesIO(self.release("1.0")))

    def test_дано_предел_числа_версий_достигнут_тогда_загрузка_отклонена_до_discard(self) -> None:
        self.gate.cfg.max_loaded_versions = 2
        self.load("1.0")
        self.load("2.0")
        with self.assertRaises(g.GateError):
            self.load("3.0")
        self.gate.dispatch("discard 1.0")
        self.load("3.0")
        self.assertEqual(self.gate.loaded_versions(), ["2.0", "3.0"])

    def test_дано_передача_остановилась_тогда_отказ_по_простою(self) -> None:
        r, w = os.pipe()
        self.addCleanup(os.close, w)
        with os.fdopen(r, "rb", buffering=0) as stream, self.assertRaises(g.GateError):
            os.write(w, b'{"version"')
            self.gate.load("5.0", stream)
        self.assertFalse((self.paths.releases / "5.0").exists())

    def test_дано_идёт_приём_тогда_второй_приём_отклонён_а_эксплуатация_не_заблокирована(self) -> None:
        self.deployed("1.0")
        with self.gate._lock("load.lock"):
            with self.assertRaises(g.GateError) as ctx:
                self.load("2.0")
            self.assertIn("приём", str(ctx.exception))
            self.gate.dispatch("restart core")
        self.assertTrue(self.docker.ran("stop", "core") and self.docker.ran("start", "core"))
        self.assertEqual(self.gate.loaded_versions(), ["1.0"])

    def test_дано_на_месте_описания_ссылка_тогда_версия_не_читается(self) -> None:
        self.load("1.0")
        target = self.paths.releases / "1.0" / "release.json"
        other = self.root / "other.json"
        other.write_bytes(self.release("1.0", self.compose("2.0")))
        target.unlink()
        target.symlink_to(other)
        with self.assertRaises(g.GateError):
            self.gate.snapshot("1.0")


class ComposeValidation(GateCase):
    def check(self, doc: dict) -> list[str]:
        return g.validate_compose(doc, str(self.data), str(self.paths.env_file), PREFIXES)

    def problems(self, **service) -> list[str]:
        return self.check(self.compose(**service))

    def test_дано_срок_остановки_службы_тогда_он_ограничен_и_задан_в_секундах(self) -> None:
        for bad in ("10m", "301s", "0s", "1m30s", 30, "30"):
            with self.subTest(bad=bad):
                self.assertTrue(any("stop_grace_period" in p for p in self.problems(stop_grace_period=bad)))
        for ok in ("1s", "30s", "300s"):
            with self.subTest(ok=ok):
                self.assertEqual(self.problems(stop_grace_period=ok), [])

    def test_дано_обычное_описание_тогда_замечаний_нет(self) -> None:
        doc = {"services": {"core": {
            "image": IMG["1.0"], "command": ["run"], "restart": "no", "read_only": True,
            "environment": {"TZ": "Asia/Almaty"}, "env_file": [str(self.paths.env_file)],
            "ports": [{"target": 8080, "published": "443", "protocol": "tcp", "host_ip": "0.0.0.0"}],
            "security_opt": ["no-new-privileges:true"], "cap_drop": ["ALL"], "networks": ["inner"],
            "logging": {"driver": "json-file", "options": {"max-size": "10m", "max-file": "3"}},
            "volumes": [self.bind(target="/var/lib/postgresql/data"), self.bind(target="/ro", read_only=True),
                        {"type": "tmpfs", "target": "/tmp"}]}},
            "networks": {"inner": {"internal": True}}}
        self.assertEqual(self.check(doc), [])

    def test_дано_поле_вне_перечня_тогда_оно_названо(self) -> None:
        for field, value in (("privileged", True), ("network_mode", "host"), ("pid", "host"),
                             ("cap_add", ["SYS_ADMIN"]), ("devices", ["/dev/sda"]), ("build", {"context": "."}),
                             ("provider", {"type": "x"}), ("configs", ["c"]), ("secrets", ["s"]),
                             ("volumes_from", ["x"]), ("sysctls", {"a": 1}), ("extends", {"service": "x"}),
                             ("runtime", "sysbox"), ("userns_mode", "host"), ("ipc", "host"), ("tmpfs", ["/x"]),
                             ("labels", {g.LABEL_SHA: "x"})):
            with self.subTest(field=field):
                self.assertTrue(any(field in p for p in self.problems(**{field: value})))

    def test_дано_корневая_файловая_система_на_запись_тогда_отказ(self) -> None:
        for value in (False, "true", None):
            doc = self.compose()
            if value is None:
                del doc["services"]["core"]["read_only"]
            else:
                doc["services"]["core"]["read_only"] = value
            with self.subTest(value=value):
                self.assertTrue(any("read_only" in p for p in self.check(doc)))

    def test_дано_образ_по_метке_или_из_чужого_или_неявного_реестра_тогда_отказ(self) -> None:
        digest = "@sha256:" + "a" * 64
        for image in ("erp-prod", "erp-prod:1", "ghcr.io/zorgoalex/erp-prod:1", "sha256:" + "a" * 64,
                      "ghcr.io/zorgoalex/erp-prod:1" + digest, "evil.example/zorgoalex/erp-prod" + digest,
                      "ghcr.io/other/erp-prod" + digest, "ghcr.io/zorgoalex/../x" + digest,
                      "ghcr.io/zorgoalex/erp-prod@sha256:" + "a" * 63, "busybox" + digest,
                      "library/busybox" + digest, "localregistry/zorgoalex/x" + digest, ""):
            with self.subTest(image=image):
                self.assertTrue(self.check({"services": {"core": {"image": image, "read_only": True}}}))
        ok = {"services": {"core": {"image": "docker.io/library/postgres" + digest, "read_only": True}}}
        self.assertEqual(self.check(ok), [])
        # Реестр без точки Docker понял бы как раздел Docker Hub: такой префикс не действует.
        self.assertTrue(g.validate_compose({"services": {"core": {"image": "localregistry/x" + digest,
                                                                   "read_only": True}}},
                                           str(self.data), "/e", ("localregistry/",)))

    def test_дано_каталог_хоста_вне_каталога_данных_тогда_отказ(self) -> None:
        for src in ("/var/run/docker.sock", str(self.data) + "/../../etc", str(self.data) + "base",
                    "/etc/erp-prod/prod.env", "relative/path", "//etc", str(self.data) + "//pg",
                    str(self.data) + "/./pg"):
            with self.subTest(src=src):
                vol = {"type": "bind", "source": src, "target": "/x", "bind": {"create_host_path": False}}
                self.assertTrue(self.problems(volumes=[vol]))

    def test_дано_каталог_хоста_без_запрета_создания_или_повтор_цели_тогда_отказ(self) -> None:
        vol = {"type": "bind", "source": str(self.data / "pg"), "target": "/x"}
        self.assertTrue(any("create_host_path" in p for p in self.problems(volumes=[vol])))
        self.assertTrue(self.problems(volumes=[self.bind(target="/d"), {"type": "tmpfs", "target": "/d"}]))

    def test_дано_именованный_том_или_tmpfs_с_настройками_тогда_отказ(self) -> None:
        self.assertTrue(self.problems(volumes=[{"type": "volume", "source": "v", "target": "/x"}]))
        self.assertTrue(self.problems(volumes=[{"type": "tmpfs", "target": "/x", "source": "/etc"}]))

    def test_дано_раздел_верхнего_уровня_вне_перечня_тогда_отказ(self) -> None:
        for key in ("configs", "secrets", "include", "x-anything", "volumes", "name"):
            doc = self.compose()
            doc[key] = {"a": {"file": "/etc/shadow"}}
            with self.subTest(key=key):
                self.assertTrue(self.check(doc))

    def test_дано_подстановка_переменных_тогда_отказ(self) -> None:
        self.assertTrue(any("$" in p for p in self.problems(environment={"A": "${BOT_TOKEN}"})))
        self.assertTrue(self.problems(command=["sh", "-c", "echo $HOME"]))

    def test_дано_невидимый_или_не_ASCII_символ_в_описании_тогда_отказ(self) -> None:
        for value in ("a\u2028b", "a\u200bb", "a\x7fb", "a\nb", "a\tb", "pа" + "ss", "\ufeffx"):
            with self.subTest(value=value):
                self.assertTrue(any("ASCII" in p for p in self.problems(environment={"MODE": value})))
                self.assertTrue(any("ASCII" in p for p in self.problems(environment={value: "x"})))
        self.assertEqual(self.problems(environment={"MODE": "plain value ~!@#%^&*()"}), [])

    def test_дано_автозапуск_средствами_Docker_тогда_отказ(self) -> None:
        for policy in ("always", "unless-stopped", "on-failure", "on-failure:5", 5):
            with self.subTest(policy=policy):
                self.assertTrue(any("restart" in p for p in self.problems(restart=policy)))
        self.assertEqual(self.problems(restart="no"), [])

    def test_дано_чужой_env_file_тогда_отказ(self) -> None:
        self.assertTrue(self.problems(env_file=["/root/.ssh/id_ed25519"]))
        self.assertTrue(self.problems(env_file=[{"path": str(self.paths.env_file)}]))

    def test_дано_сеть_объектом_или_необъявленная_или_с_настройками_тогда_отказ(self) -> None:
        self.assertTrue(self.problems(networks={"default": {"aliases": ["x"]}}))
        self.assertTrue(self.problems(networks=["nope"]))
        doc = self.compose()
        doc["networks"] = {"n": {"driver": "macvlan"}}
        self.assertTrue(self.check(doc))

    def test_дано_небезопасный_security_opt_или_журнал_вне_перечня_тогда_отказ(self) -> None:
        self.assertTrue(self.problems(security_opt=["seccomp:unconfined"]))
        self.assertTrue(self.problems(logging={"driver": "syslog"}))
        self.assertTrue(self.problems(logging={"driver": "json-file", "options": {"path": "/etc"}}))
        for options in ({"max-size": "10g"}, {"max-size": "0m"}, {"max-file": "0"}, {"max-file": "100"}):
            with self.subTest(options=options):
                self.assertTrue(self.problems(logging={"driver": "json-file", "options": options}))

    def test_дано_не_заданы_каталог_данных_или_реестры_тогда_отказ(self) -> None:
        self.assertTrue(g.validate_compose(self.compose(), "", "/e", PREFIXES))
        self.assertTrue(g.validate_compose(self.compose(), str(self.data), "/e", ()))


class Deploy(GateCase):
    def test_дано_версия_не_одобрена_тогда_ничего_не_скачано_и_не_запущено(self) -> None:
        self.load("1.0")
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 1.0")
        self.assertEqual(self.docker.calls, [])
        self.assertEqual(self.st(), ("", "", "", ""))

    def test_дано_одобрено_другое_описание_той_же_версии_тогда_выкладки_нет(self) -> None:
        self.load("1.0")
        self.approve("1.0", "0" * 64)
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 1.0")
        self.assertEqual(self.docker.calls, [])

    def test_дано_описание_подменено_после_одобрения_тогда_выкладки_нет(self) -> None:
        self.approve("1.0", self.load("1.0"))
        g.write_atomic(self.paths.releases / "1.0" / "release.json", self.release("1.0", self.compose("2.0")))
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("deploy 1.0")
        self.assertIn("не совпадают", str(ctx.exception))
        self.assertEqual(self.docker.calls, [])

    def test_дано_одобренная_версия_тогда_образ_скачан_по_хэшу_и_контейнер_помечен_версией(self) -> None:
        sha = self.load("1.0")
        self.approve("1.0", sha)
        self.gate.dispatch("deploy 1.0")
        self.assertTrue(self.docker.ran("docker", "pull", IMG["1.0"]))
        up = next(c for c in self.docker.calls if "up" in c)
        self.assertTrue({"-d", "--no-build", "--pull", "never", "--renew-anon-volumes"} <= set(up))
        self.assertIn(str(self.paths.run / "1.0" / "compose.json"), up)
        self.assertIn(f"{g.LABEL_SHA}={sha}", self.docker.containers["core"]["Labels"])
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))

    def test_дано_любая_версия_тогда_Docker_её_сам_не_перезапускает_и_журнал_ограничен(self) -> None:
        self.deployed("1.0")
        prepared = json.loads((self.paths.run / "1.0" / "compose.json").read_text(encoding="utf-8"))
        core = prepared["services"]["core"]
        self.assertEqual(core["restart"], "no")
        self.assertEqual(core["logging"], {"driver": "json-file", "options": {"max-size": "10m", "max-file": "5"}})
        self.assertEqual(self.docker.containers["core"]["restart"], "no")
        self.deployed("2.0", self.compose("2.0", logging={"driver": "local", "options": {"max-size": "1m"}}))
        prepared = json.loads((self.paths.run / "2.0" / "compose.json").read_text(encoding="utf-8"))
        self.assertEqual(prepared["services"]["core"]["logging"],
                         {"driver": "local", "options": {"max-size": "1m", "max-file": "5"}})

    def test_дано_версия_просит_журнал_больше_бюджета_сервера_тогда_действует_бюджет_сервера(self) -> None:
        self.deployed("1.0", self.compose("1.0", logging={"options": {"max-size": "9999m", "max-file": "99"}}))
        prepared = json.loads((self.paths.run / "1.0" / "compose.json").read_text(encoding="utf-8"))
        self.assertEqual(prepared["services"]["core"]["logging"]["options"], {"max-size": "10m", "max-file": "5"})

    def test_дано_диск_пропал_во_время_запуска_тогда_службы_остановлены(self) -> None:
        self.deployed("1.0")
        self.approve("2.0", self.load("2.0"))
        self.docker.on_start = lambda: setattr(self, "mounted", False)
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("deploy 2.0")
        self.assertIn("диск данных пропал во время запуска", str(ctx.exception))
        self.assertIn("службы остановлены", str(ctx.exception))
        self.assertTrue(self.docker.ran("stop"))
        self.assertEqual(self.st(), ("2.0", "1.0", "", "failed"))
        # Диск вернулся: рабочую версию поднимает следующая проверка.
        self.mounted, self.docker.on_start = True, None
        self.assertTrue(self.gate.boot())
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))

    def test_дано_диск_пропал_пока_служба_не_проходит_проверку_здоровья_тогда_службы_остановлены(self) -> None:
        self.approve("1.0", self.load("1.0"))
        self.docker.health = "unhealthy"
        self.docker.on_ps = lambda: setattr(self, "mounted", False)    # диск пропал после первой сверки
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("deploy 1.0")
        self.assertIn("диск данных пропал во время запуска", str(ctx.exception))
        self.assertIn("службы остановлены", str(ctx.exception))
        self.assertEqual(self.docker.containers["core"]["state"], "exited")

    def test_дано_диск_пропал_а_состояние_служб_не_читается_тогда_службы_всё_равно_останавливаются(self) -> None:
        self.approve("1.0", self.load("1.0"))
        seen = []

        def lose_disk_and_fail():
            seen.append(1)
            self.mounted = False
            if len(seen) == 1:
                raise subprocess.TimeoutExpired(["docker", "compose", "ps"], 60)

        self.docker.on_ps = lose_disk_and_fail
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("deploy 1.0")
        self.assertIn("диск данных пропал во время запуска", str(ctx.exception))
        self.assertTrue(self.docker.ran("stop"))
        self.assertEqual(self.docker.containers["core"]["state"], "exited")

    def test_дано_остановить_службы_при_потере_диска_не_удалось_тогда_об_этом_сказано(self) -> None:
        self.approve("1.0", self.load("1.0"))
        self.docker.on_start = lambda: setattr(self, "mounted", False)
        self.docker.stop_works = False
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("deploy 1.0")
        self.assertIn("ОСТАНОВИТЬ СЛУЖБЫ НЕ УДАЛОСЬ", str(ctx.exception))
        self.assertEqual(self.docker.count("stop"), 3)

    def test_дано_диск_пропал_во_время_restart_тогда_службы_остановлены(self) -> None:
        self.deployed("1.0")
        self.docker.on_start = lambda: setattr(self, "mounted", False)
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("restart core")
        self.assertIn("диск данных пропал", str(ctx.exception))
        self.assertTrue(self.docker.ran("stop"))

    def test_дано_клиент_отключился_во_время_выкладки_тогда_она_доводится_до_конца(self) -> None:
        class Closed:
            def write(self, _text):
                raise BrokenPipeError

            def flush(self):
                raise BrokenPipeError

        self.approve("1.0", self.load("1.0"))
        self.gate.out = Closed()
        self.gate.dispatch("deploy 1.0")
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))

    def test_дано_образ_не_скачался_тогда_службы_не_трогаются_и_состояние_прежнее(self) -> None:
        self.deployed("1.0")
        self.approve("2.0", self.load("2.0"))
        self.docker.fail_on = "pull"
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 2.0")
        self.assertEqual(self.docker.count("up"), 1)
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))

    def test_дано_диск_пропал_пока_скачивался_образ_тогда_рабочая_версия_остаётся_рабочей(self) -> None:
        self.deployed("1.0")
        self.approve("2.0", self.load("2.0"))
        self.docker.on_pull = lambda: setattr(self, "mounted", False)
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 2.0")
        self.assertEqual(self.docker.count("up"), 1)
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"), "до изменений в Docker состояние не трогается")
        # Диск вернулся, контейнер упал: рабочая версия поднимается сама.
        self.mounted, self.docker.on_pull, self.docker.containers = True, None, {}
        self.assertTrue(self.gate.boot())
        self.assertEqual(self.docker.version_of(), "1.0")

    def test_дано_образ_хранит_данные_вне_подключённых_каталогов_тогда_запуска_нет(self) -> None:
        self.approve("1.0", self.load("1.0"))
        self.docker.volumes[IMG["1.0"]] = '{"/var/lib/postgresql/data": {}}'
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("deploy 1.0")
        self.assertIn("/var/lib/postgresql/data", str(ctx.exception))
        self.assertFalse(self.docker.ran("up"))
        self.docker.volumes[IMG["2.0"]] = '{"/var/lib/postgresql/data": {}}'
        self.deployed("2.0", self.compose("2.0", volumes=[self.bind(target="/var/lib/postgresql/data")]))
        self.assertEqual(self.st()[0], "2.0")

    def test_дано_новая_версия_унаследовала_прежний_каталог_вместо_tmpfs_тогда_выкладка_неудачна(self) -> None:
        self.deployed("1.0", self.compose("1.0", volumes=[self.bind(target="/d")]))
        self.approve("2.0", self.load("2.0", self.compose("2.0", volumes=[{"type": "tmpfs", "target": "/d"}])))
        self.docker.inherit_mounts = True
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("deploy 2.0")
        self.assertIn("монтирования", str(ctx.exception))
        self.assertIn("возвращена рабочая версия 1.0", str(ctx.exception))
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))

    def test_дано_выкладка_не_удалась_и_рабочая_возвращена_тогда_status_не_называет_её_успешной(self) -> None:
        self.deployed("1.0", self.compose("1.0", volumes=[self.bind(target="/d")]))
        self.approve("2.0", self.load("2.0", self.compose("2.0", volumes=[{"type": "tmpfs", "target": "/d"}])))
        self.docker.inherit_mounts = True
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 2.0")
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))
        self.out.seek(0); self.out.truncate()
        self.gate.dispatch("status")
        text = self.out.getvalue()
        self.assertIn("последняя выкладка: 2.0 не удалась, возвращена 1.0", text)
        self.assertNotIn("последняя выкладка: ok", text)
        # Следующая успешная выкладка снимает запись о неудаче.
        self.docker.inherit_mounts = False
        self.deployed("3.0", self.compose("3.0", volumes=[self.bind(target="/d")]))
        self.out.seek(0); self.out.truncate()
        self.gate.dispatch("status")
        self.assertIn("последняя выкладка: ok", self.out.getvalue())

    def test_дано_контейнер_с_корнем_на_запись_или_чужой_политикой_тогда_состояние_не_подтверждено(self) -> None:
        self.deployed("1.0")
        rel = self.gate.snapshot("1.0")
        self.docker.containers["core"]["read_only"] = False
        self.assertTrue(any("на запись" in b for b in self.gate.service_problems(rel)))
        self.docker.containers["core"].update(read_only=True, restart="always")
        self.assertTrue(any("перезапуск Docker" in b for b in self.gate.service_problems(rel)))
        with self.assertRaises(g.GateError):
            self.gate.dispatch("restart core")
        self.assertFalse(self.docker.ran("start"))

    def test_дано_диск_данных_не_настроен_или_не_смонтирован_тогда_запуска_и_перезапуска_нет(self) -> None:
        self.deployed("1.0")
        self.approve("2.0", self.load("2.0"))
        self.mounted = False
        for cmd in ("deploy 2.0", "restart core"):
            with self.subTest(cmd=cmd), self.assertRaises(g.GateError):
                self.gate.dispatch(cmd)
        self.mounted = True
        self.gate.cfg.data_mount = ""
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 2.0")
        self.assertEqual(self.docker.count("up"), 1)
        self.assertFalse(self.docker.ran("start"))

    def test_дано_каталог_данных_через_ссылку_лежит_вне_диска_тогда_запуска_нет(self) -> None:
        elsewhere = self.root / "system-disk"
        (elsewhere / "pg").mkdir(parents=True)
        self.gate.cfg.data_dir = str(self.disk / "linked")
        (self.disk / "linked").symlink_to(elsewhere)
        vol = {"type": "bind", "source": str(self.disk / "linked" / "pg"), "target": "/d",
               "bind": {"create_host_path": False}}
        self.approve("1.0", self.load("1.0", self.compose(volumes=[vol])))
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("deploy 1.0")
        self.assertIn("не на диске", str(ctx.exception))
        self.assertEqual(self.docker.calls, [])

    def test_дано_каталога_нет_или_он_ссылка_наружу_или_в_нём_чужое_монтирование_тогда_запуска_нет(self) -> None:
        self.approve("1.0", self.load("1.0", self.compose(volumes=[self.bind("absent")])))
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 1.0")
        (self.data / "link").symlink_to("/etc")
        self.approve("2.0", self.load("2.0", self.compose("2.0", volumes=[self.bind("link")])))
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 2.0")
        self.approve("3.0", self.load("3.0", self.compose("3.0", volumes=[self.bind("pg")])))
        self.mount_points.append(str(self.data / "pg" / "nested"))
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("deploy 3.0")
        self.assertIn("другая файловая система", str(ctx.exception))
        self.assertFalse(self.docker.ran("up"))

    def test_дано_выкладка_не_удалась_тогда_последняя_рабочая_версия_возвращается_сама(self) -> None:
        self.deployed("1.0")
        self.docker.fail_up_for = {"2.0", "3.0"}
        for v in ("2.0", "3.0"):
            self.approve(v, self.load(v))
            with self.assertRaises(g.GateError) as ctx:
                self.gate.dispatch(f"deploy {v}")
            self.assertIn(f"версия {v} не заработала", str(ctx.exception))
            self.assertIn("возвращена рабочая версия 1.0", str(ctx.exception))
            self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))
            self.assertEqual(self.docker.version_of(), "1.0")
        self.assertTrue(self.docker.ran("logs"), "журналы неудачного запуска сохраняются на сервере")
        self.gate.dispatch("restart core")
        with self.assertRaises(g.GateError):
            self.gate.dispatch("discard 1.0")

    def test_дано_вернуть_рабочую_версию_сразу_не_удалось_тогда_её_возвращают_boot_или_rollback(self) -> None:
        self.deployed("1.0")
        self.approve("2.0", self.load("2.0"))
        # Версия 2.0 запускается, но нездорова, а вернуть 1.0 Docker не даёт.
        self.docker.health, self.docker.fail_up_for = "unhealthy", {"1.0"}
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("deploy 2.0")
        self.assertIn("будет повторять", str(ctx.exception))
        self.assertEqual(self.st(), ("2.0", "1.0", "", "failed"))
        self.docker.health, self.docker.fail_up_for = "healthy", set()
        self.assertTrue(self.gate.boot())
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))
        self.docker.health, self.docker.fail_up_for = "unhealthy", {"1.0"}
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 2.0")
        self.docker.health, self.docker.fail_up_for = "healthy", set()
        self.gate.dispatch("rollback")
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))
        self.assertEqual(self.docker.version_of(), "1.0")

    def test_дано_откат_на_предыдущую_не_удался_тогда_остаётся_текущая_рабочая(self) -> None:
        self.deployed("1.0")
        self.deployed("2.0")
        self.docker.fail_up_for = {"1.0"}
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("rollback")
        self.assertIn("возвращена рабочая версия 2.0", str(ctx.exception))
        self.assertEqual(self.st(), ("2.0", "2.0", "1.0", "ok"))
        self.assertEqual(self.docker.version_of(), "2.0")

    def test_дано_выкладка_не_удалась_тогда_restart_отклонён_до_восстановления(self) -> None:
        self.deployed("1.0")
        self.approve("2.0", self.load("2.0"))
        # Версия 2.0 нездорова, а вернуть 1.0 Docker не дал: рабочая версия не подтверждена.
        self.docker.health, self.docker.fail_up_for = "unhealthy", {"1.0"}
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 2.0")
        self.docker.health, self.docker.fail_up_for = "healthy", set()
        self.docker.calls.clear()
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("restart core")
        self.assertIn("rollback", str(ctx.exception))
        self.assertFalse(self.docker.ran("start"))
        self.gate.dispatch("status")
        self.assertIn("не подтверждено", self.out.getvalue())

    def test_дано_restart_тогда_служба_остановлена_запущена_и_проверено_её_здоровье(self) -> None:
        self.deployed("1.0")
        self.docker.calls.clear()
        self.gate.dispatch("restart core")
        words = [next(w for w in ("stop", "start") if w in c) for c in self.docker.calls if "stop" in c or "start" in c]
        self.assertEqual(words, ["stop", "start"], "остановка и запуск — отдельные операции Docker, в этом порядке")
        self.assertFalse(self.docker.ran("restart"))
        self.assertIn("перезапущена и здорова", self.out.getvalue())

    def test_дано_после_restart_служба_нездорова_тогда_команда_сообщает_об_этом(self) -> None:
        self.deployed("1.0")
        self.docker.on_start = lambda: setattr(self.docker, "health", "unhealthy")
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("restart core")
        self.assertIn("перезапущена, но не здорова", str(ctx.exception))

    def test_дано_диск_пропал_а_состояние_после_restart_получить_не_удалось_тогда_диск_всё_равно_сверен(self) -> None:
        self.deployed("1.0")

        def lose_and_fail() -> None:              # диск пропадает уже во время проверки здоровья
            self.docker.on_ps = None
            self.mounted = False
            raise g.GateError("Docker не ответил")

        self.docker.on_start = lambda: setattr(self.docker, "on_ps", lose_and_fail)
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("restart core")
        self.assertIn("диск данных пропал", str(ctx.exception))
        self.assertEqual(self.docker.containers["core"]["state"], "exited")

    def test_дано_остановка_при_restart_не_удалась_тогда_запуск_не_вызывается(self) -> None:
        self.deployed("1.0")
        self.docker.calls.clear()
        self.docker.fail_on = "stop"
        with self.assertRaises(g.GateError):
            self.gate.dispatch("restart core")
        self.assertFalse(self.docker.ran("start"))

    def test_дано_служба_запускается_тогда_status_не_называет_это_проблемой(self) -> None:
        self.deployed("1.0")
        self.docker.health = "starting"
        self.gate.dispatch("status")
        self.assertIn("службы: запускаются", self.out.getvalue())
        self.assertNotIn("ПРОБЛЕМЫ", self.out.getvalue())
        self.docker.health = "unhealthy"
        self.gate.dispatch("status")
        self.assertIn("ПРОБЛЕМЫ", self.out.getvalue())

    def test_дано_блокировку_держит_проход_таймера_тогда_команда_агента_ждёт_а_не_отклоняется(self) -> None:
        self.deployed("1.0")
        self.gate.cfg.command_lock_wait_seconds = 5
        held = threading.Event()

        def tick() -> None:
            with self.gate._lock():
                held.set()
                time.sleep(1.2)

        thread = threading.Thread(target=tick)
        thread.start()
        self.assertTrue(held.wait(5))
        self.gate.dispatch("restart core")
        thread.join()
        self.assertIn("перезапущена и здорова", self.out.getvalue())
        self.gate.cfg.command_lock_wait_seconds = 0
        with self.gate._lock(), self.assertRaises(g.GateBusy):
            self.gate.dispatch("restart core")

    def test_дано_контейнер_из_того_же_образа_но_не_этой_версии_тогда_restart_отклонён(self) -> None:
        self.deployed("1.0")
        self.docker.containers["core"]["Labels"] = f"{g.LABEL_VERSION}=1.0,{g.LABEL_SHA}=" + "f" * 64
        rel = self.gate.snapshot("1.0")
        self.assertTrue(any("другой версии" in b for b in self.gate.service_problems(rel)))
        with self.assertRaises(g.GateError):
            self.gate.dispatch("restart core")
        self.assertFalse(self.docker.ran("start"))

    def test_дано_up_не_уложился_во_время_тогда_выкладка_неудачна_а_нетронутая_рабочая_версия_остаётся(self) -> None:
        self.deployed("1.0")
        self.approve("2.0", self.load("2.0"))
        self.docker.timeout_on = "up"
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("deploy 2.0")
        self.assertIn("версия 2.0 не заработала", str(ctx.exception))
        # Контейнеры версии 1.0 Docker не тронул: сверка это подтверждает без нового запуска.
        self.assertIn("возвращена рабочая версия 1.0", str(ctx.exception))
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))
        self.assertEqual(self.docker.version_of(), "1.0")

    def test_дано_выкладка_не_удалась_до_изменений_тогда_рабочая_версия_подтверждена_без_пересоздания(self) -> None:
        self.deployed("1.0")
        before = self.docker.containers["core"]["ID"]
        self.approve("2.0", self.load("2.0"))
        self.docker.fail_up_for = {"2.0"}
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("deploy 2.0")
        self.assertIn("возвращена рабочая версия 1.0", str(ctx.exception))
        self.assertEqual(self.docker.containers["core"]["ID"], before)
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))

    def test_дано_первая_выкладка_упала_тогда_rollback_останавливает_службы(self) -> None:
        self.approve("1.0", self.load("1.0"))
        self.docker.fail_on = "up"
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 1.0")
        self.docker.fail_on = None
        self.gate.dispatch("rollback")
        self.assertTrue(self.docker.ran("down"))
        self.assertEqual(self.st(), ("", "", "", ""))

    def test_дано_службы_не_здоровы_тогда_отказ_и_рабочей_версии_нет(self) -> None:
        self.approve("1.0", self.load("1.0"))
        self.docker.state, self.docker.health = "restarting", ""
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("deploy 1.0")
        self.assertIn("core", str(ctx.exception))
        self.assertEqual(self.st(), ("1.0", "", "", "failed"))

    def test_дано_вторая_рабочая_версия_тогда_rollback_возвращает_первую(self) -> None:
        self.deployed("1.0")
        self.deployed("2.0")
        self.assertEqual(self.st(), ("2.0", "2.0", "1.0", "ok"))
        self.gate.dispatch("rollback")
        self.assertEqual(self.st(), ("1.0", "1.0", "2.0", "ok"))
        self.assertEqual(self.docker.version_of(), "1.0")

    def op(self) -> str:
        return self.gate.state()["op"]

    def test_дано_deploy_тогда_печатается_идентификатор_операции(self) -> None:
        self.deployed("1.0")
        self.assertRegex(self.op(), r"^op-[0-9a-f]{12}$")
        self.assertIn(f"операция {self.op()}", self.out.getvalue())
        self.assertNotIn("повторная выкладка", self.out.getvalue())
        first = self.op()
        self.gate.dispatch("deploy 1.0")
        self.assertNotEqual(self.op(), first)
        self.assertIn("повторная выкладка рабочей версии", self.out.getvalue())

    def test_дано_rollback_своей_операции_тогда_возвращается_предыдущая(self) -> None:
        self.deployed("1.0")
        self.deployed("2.0")
        op = self.op()
        self.gate.dispatch(f"rollback {op}")
        self.assertEqual(self.st(), ("1.0", "1.0", "2.0", "ok"))
        self.assertEqual(self.docker.version_of(), "1.0")
        self.assertNotEqual(self.op(), op)        # возврат — тоже выкладка со своим идентификатором

    def test_дано_после_выкладки_была_чужая_другой_версии_тогда_rollback_отклонён(self) -> None:
        self.deployed("1.0")
        self.deployed("2.0")
        op = self.op()
        self.deployed("3.0")
        calls = len(self.docker.calls)
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch(f"rollback {op}")
        self.assertIn("3.0", str(ctx.exception))
        self.assertEqual(self.st(), ("3.0", "3.0", "2.0", "ok"))
        self.assertEqual(len(self.docker.calls), calls)

    def test_дано_после_выкладки_ту_же_версию_выложили_заново_тогда_запоздалый_rollback_отклонён(self) -> None:
        # сеанс A выложил 2.0; сеанс B выложил 2.0 заново с исправленными настройками;
        # запоздалый rollback сеанса A не должен вернуть 1.0 поверх результата B
        self.deployed("1.0")
        self.deployed("2.0")
        op = self.op()
        self.gate.dispatch("deploy 2.0")
        calls = len(self.docker.calls)
        with self.assertRaises(g.GateError):
            self.gate.dispatch(f"rollback {op}")
        self.assertEqual(self.st(), ("2.0", "2.0", "1.0", "ok"))
        self.assertEqual(self.docker.version_of(), "2.0")
        self.assertEqual(len(self.docker.calls), calls)

    def test_дано_повторная_выкладка_рабочей_версии_тогда_rollback_её_операции_отклонён(self) -> None:
        self.deployed("1.0")
        self.deployed("2.0")
        self.gate.dispatch("deploy 2.0")
        calls = len(self.docker.calls)
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch(f"rollback {self.op()}")
        self.assertIn("повторная выкладка", str(ctx.exception))
        self.assertEqual(self.st(), ("2.0", "2.0", "1.0", "ok"))
        self.assertEqual(len(self.docker.calls), calls)

    def test_дано_rollback_с_недопустимым_идентификатором_тогда_отказ(self) -> None:
        self.deployed("1.0")
        self.deployed("2.0")
        for command in ("rollback 2.0", "rollback ../x", f"rollback {self.op()} extra"):
            with self.assertRaises(g.GateError):
                self.gate.dispatch(command)
        self.assertEqual(self.st(), ("2.0", "2.0", "1.0", "ok"))

    def test_дано_рабочая_версия_одна_тогда_rollback_сообщает_что_возвращаться_некуда(self) -> None:
        self.deployed("1.0")
        with self.assertRaises(g.GateError):
            self.gate.dispatch("rollback")
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))
        self.assertFalse(self.docker.ran("down"))

    def test_дано_одобрение_отозвано_тогда_откат_и_перезапуск_отклонены(self) -> None:
        self.deployed("1.0")
        self.deployed("2.0")
        self.paths.approved.write_text("", encoding="utf-8")
        for cmd in ("rollback", "restart core"):
            with self.subTest(cmd=cmd), self.assertRaises(g.GateError):
                self.gate.dispatch(cmd)
        self.assertEqual(self.st()[0], "2.0")
        self.assertFalse(self.docker.ran("start"))

    def test_дано_версия_текущая_или_рабочая_тогда_discard_отклонён(self) -> None:
        self.deployed("1.0")
        self.deployed("2.0")
        for v in ("1.0", "2.0"):
            with self.subTest(v=v), self.assertRaises(g.GateError):
                self.gate.dispatch(f"discard {v}")
        self.assertEqual(self.gate.loaded_versions(), ["1.0", "2.0"])

    def test_дано_сбой_Docker_тогда_его_вывод_клиенту_не_уходит(self) -> None:
        self.approve("1.0", self.load("1.0"))
        for word in ("pull", "up"):
            self.docker.fail_on = word
            with self.subTest(word=word), self.assertRaises(g.GateError) as ctx:
                self.gate.dispatch("deploy 1.0")
            self.assertNotIn("supersecret123", str(ctx.exception) + self.out.getvalue())
        self.assertIn("supersecret123", (self.paths.log_dir / "operations.log").read_text(encoding="utf-8"))

    def test_дано_запросы_состояния_идут_подряд_или_одновременно_тогда_лишние_отклонены(self) -> None:
        self.deployed("1.0")
        with self.gate._lock("read.lock"):
            for cmd in ("status", "version"):
                with self.subTest(cmd=cmd), self.assertRaises(g.GateBusy):
                    self.gate.dispatch(cmd)
        self.gate.cfg.read_min_interval_seconds = 60
        self.gate.dispatch("status")
        calls = len(self.docker.calls)
        for cmd in ("status", "version"):
            with self.subTest(cmd=cmd), self.assertRaises(g.GateBusy):
                self.gate.dispatch(cmd)
        self.assertEqual(len(self.docker.calls), calls, "отклонённый запрос не обращается к Docker")

    def test_дано_ничего_не_выложено_тогда_status_работает_без_Docker(self) -> None:
        self.gate.dispatch("status")
        self.assertIn("текущая версия: —", self.out.getvalue())
        self.assertEqual(self.docker.calls, [])

    def test_дано_Docker_вызывается_с_фиксированным_окружением(self) -> None:
        runner = g.make_runner(self.paths.docker_config)
        res = runner([sys.executable, "-c", "import os, json; print(json.dumps(dict(os.environ)))"])
        env = json.loads(res.stdout)
        self.assertEqual(set(env) - {"LC_CTYPE"}, {"PATH", "HOME", "DOCKER_CONFIG", "LC_ALL"})
        self.assertEqual(env["DOCKER_CONFIG"], str(self.paths.docker_config))


class OwnerHold(GateCase):
    """Пауза владельца: службы остановлены и не запускаются ни одним путём, пока файл паузы на месте."""

    def hold(self, *args: str) -> tuple[int, str]:
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = g.main_hold(list(args), self.paths, euid=lambda: 0, gate_factory=lambda _p: self.gate)
        return code, buf.getvalue()

    def test_дано_рабочая_версия_тогда_пауза_останавливает_службы_и_записана_в_журнал(self) -> None:
        self.deployed("1.0")
        code, text = self.hold("on", "восстановление", "базы")
        self.assertEqual(code, 0, text)
        self.assertIn("службы продукта остановлены", text)
        self.assertEqual(self.docker.containers["core"]["state"], "exited")
        self.assertIn("восстановление базы", self.paths.hold.read_text(encoding="utf-8"))
        self.assertIn("(hold) on", (self.paths.log_dir / "gate.log").read_text(encoding="utf-8"))
        code, text = self.hold()
        self.assertEqual(code, 0)
        self.assertIn("пауза ВКЛЮЧЕНА", text)
        self.assertIn("восстановление базы", text)

    def test_дано_пауза_тогда_ни_deploy_ни_rollback_ни_restart_ни_таймер_службы_не_запускают(self) -> None:
        self.deployed("1.0")
        self.deployed("2.0")
        self.approve("3.0", self.load("3.0"))
        self.assertEqual(self.hold("on")[0], 0)
        before = self.st()
        self.docker.calls.clear()
        for command in ("deploy 3.0", "rollback", "restart core"):
            with self.subTest(command=command):
                with self.assertRaises(g.GateError) as ctx:
                    self.gate.dispatch(command)
                self.assertIn("приостановлены владельцем", str(ctx.exception))
        for wait in (False, True):
            with self.subTest(boot_wait=wait):
                with self.assertRaises(g.GateError) as ctx:
                    self.gate.boot(wait=wait)
                self.assertIn("приостановлены владельцем", str(ctx.exception))
        self.assertEqual(self.st(), before, "запись о состоянии под паузой не меняется")
        self.assertFalse(self.docker.ran("up") or self.docker.ran("start") or self.docker.ran("pull"))
        self.assertEqual(self.docker.containers["core"]["state"], "exited")

    def test_дано_служба_запущена_в_обход_тогда_проход_таймера_под_паузой_её_останавливает(self) -> None:
        self.deployed("1.0")
        self.paths.hold.parent.mkdir(parents=True, exist_ok=True)
        self.paths.hold.write_text("x\n", encoding="utf-8")   # пауза появилась, а остановки ещё не было
        self.assertEqual(self.docker.containers["core"].get("state", "running"), "running")
        with self.assertRaises(g.GateError) as ctx:
            self.gate.boot(wait=False)
        self.assertIn("приостановлены владельцем", str(ctx.exception))
        self.assertIn("остановлены", str(ctx.exception))
        self.assertEqual(self.docker.containers["core"]["state"], "exited")

    def test_дано_пауза_включена_посреди_выкладки_тогда_запущенное_остановлено_и_выкладка_неудачна(self) -> None:
        self.deployed("1.0")
        self.approve("2.0", self.load("2.0"))
        real = self.gate._wait_healthy

        def healthy_then_hold(*args, **kwargs):
            bad = real(*args, **kwargs)
            self.paths.hold.parent.mkdir(parents=True, exist_ok=True)
            self.paths.hold.write_text("x\n", encoding="utf-8")
            return bad

        with mock.patch.object(self.gate, "_wait_healthy", healthy_then_hold):
            with self.assertRaises(g.GateError) as ctx:
                self.gate.dispatch("deploy 2.0")
        self.assertIn("пауза включена во время запуска; службы остановлены", str(ctx.exception))
        self.assertEqual(self.docker.containers["core"]["state"], "exited")
        self.assertNotEqual(self.st()[1], "2.0", "версия, остановленная паузой, рабочей не стала")

    def test_дано_пауза_снята_тогда_таймер_поднимает_рабочую_версию(self) -> None:
        self.deployed("1.0")
        self.assertEqual(self.hold("on", "работы")[0], 0)
        code, text = self.hold("off")
        self.assertEqual(code, 0, text)
        self.assertIn("пауза снята (была:", text)
        self.assertFalse(os.path.lexists(self.paths.hold))
        self.assertTrue(self.gate.boot(wait=False))
        self.assertEqual(self.docker.containers["core"].get("state", "running"), "running")
        self.assertEqual(self.hold("off"), (0, "паузы нет\n"))

    def test_дано_идёт_выкладка_тогда_пауза_записана_а_остановка_не_подтверждена(self) -> None:
        self.deployed("1.0")
        with self.gate._lock():
            code, text = self.hold("on")
        self.assertEqual(code, 3, text)
        self.assertTrue(os.path.lexists(self.paths.hold), "признак пишется до ожидания блокировки")
        self.assertIn("Повторите команду", text)

    def test_дано_остановить_службы_не_удалось_тогда_пауза_сообщает_об_этом(self) -> None:
        self.deployed("1.0")
        self.docker.stop_works = False
        code, text = self.hold("on")
        self.assertEqual(code, 2, text)
        self.assertIn("ОСТАНОВИТЬ СЛУЖБЫ НЕ УДАЛОСЬ", text)
        self.assertTrue(os.path.lexists(self.paths.hold))

    def test_дано_предыдущая_операция_Docker_не_подтверждена_тогда_пауза_возвращает_3(self) -> None:
        self.deployed("1.0")
        self.gate._write_unsettled("up 1.0", int(time.time()) + 600, strict=False)
        code, text = self.hold("on")
        self.assertEqual(code, 3, text)
        self.assertIn("предыдущая операция Docker не подтверждена", text)
        self.assertEqual(self.docker.containers["core"]["state"], "exited")

    def test_дано_на_месте_файла_паузы_ссылка_тогда_пауза_всё_равно_действует(self) -> None:
        self.deployed("1.0")
        self.paths.hold.parent.mkdir(parents=True, exist_ok=True)
        os.symlink("/nonexistent", self.paths.hold)
        self.assertTrue(self.gate.on_hold())
        with self.assertRaises(g.GateError):
            self.gate.dispatch("restart core")

    def test_дано_пауза_тогда_status_её_показывает(self) -> None:
        self.deployed("1.0")
        self.assertEqual(self.hold("on")[0], 0)
        self.gate.dispatch("status")
        self.assertIn("пауза владельца: ВКЛЮЧЕНА", self.out.getvalue())

    def test_дано_остановка_подтверждена_тогда_файл_паузы_несёт_подтверждение(self) -> None:
        self.deployed("1.0")
        self.assertEqual(self.hold("on", "confirmed", "причина")[0], 0)
        lines = self.paths.hold.read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(lines), 2)
        self.assertTrue(lines[1].startswith("confirmed "))
        self.assertTrue(self.gate.hold_confirmed())
        code, text = self.hold()
        self.assertIn("службы продукта остановлены и не запускаются", text)
        self.assertIn("confirmed причина", text)
        self.assertNotIn("\n".join(lines[1:]), text, "строка подтверждения в причину не попадает")

    def test_дано_остановка_не_подтверждена_тогда_подтверждения_в_файле_нет_и_статусы_это_говорят(self) -> None:
        cases = {"занято": 3, "сбой остановки": 2, "операция Docker": 3}
        for name, expected in cases.items():
            with self.subTest(case=name):
                self.setUp()
                self.deployed("1.0")
                if name == "занято":
                    with self.gate._lock():
                        code, _ = self.hold("on", "confirmed")   # слово в причине подтверждением не считается
                elif name == "сбой остановки":
                    self.docker.stop_works = False
                    code, _ = self.hold("on")
                else:
                    self.gate._write_unsettled("up 1.0", int(time.time()) + 600, strict=False)
                    code, _ = self.hold("on")
                self.assertEqual(code, expected)
                self.assertTrue(self.gate.on_hold())
                self.assertFalse(self.gate.hold_confirmed())
                _, text = self.hold()
                self.assertNotIn("остановлены и не запускаются", text)
                self.assertIn("РАБОТАЮТ" if name != "операция Docker" else "НЕ подтверждена", text)
                self.gate.dispatch("status")
                shown = [line for line in self.out.getvalue().splitlines() if "пауза владельца" in line][-1]
                self.assertNotIn("остановлены и не запускаются", shown)
                self.tearDown()

    def test_дано_повторная_команда_при_занятой_блокировке_тогда_прежнее_подтверждение_снято(self) -> None:
        self.deployed("1.0")
        self.assertEqual(self.hold("on")[0], 0)
        self.assertTrue(self.gate.hold_confirmed())
        with self.gate._lock():
            self.assertEqual(self.hold("on")[0], 3)
        self.assertFalse(self.gate.hold_confirmed())
        self.assertEqual(self.hold("on")[0], 0)
        self.assertTrue(self.gate.hold_confirmed())

    def test_дано_запись_паузы_не_подтверждена_на_диске_тогда_успеха_нет_но_службы_остановлены(self) -> None:
        self.deployed("1.0")
        real = g.sync_dir

        def failing(path):
            if Path(path) == self.paths.hold.parent:
                raise OSError(errno.EIO, "Input/output error")
            return real(path)

        with mock.patch.object(g, "sync_dir", failing):
            code, text = self.hold("on")
        self.assertEqual(code, 4, text)
        self.assertIn("не подтверждена на диске", text)
        self.assertEqual(self.docker.containers["core"]["state"], "exited")
        self.assertTrue(self.gate.on_hold())
        self.assertFalse(self.gate.hold_confirmed(), "неподтверждённая на диске пауза восстановление не разрешает")
        self.assertEqual(self.hold("on")[0], 0)
        self.assertTrue(self.gate.hold_confirmed())

    def test_дано_не_подтверждена_на_диске_запись_подтверждения_тогда_подтверждения_в_файле_нет(self) -> None:
        self.deployed("1.0")
        real, calls = g.sync_dir, []

        def second_fails(path):
            if Path(path) == self.paths.hold.parent:
                calls.append(1)
                if len(calls) == 2:      # первая запись паузы прошла, сбой — на записи подтверждения
                    raise OSError(errno.EIO, "Input/output error")
            return real(path)

        with mock.patch.object(g, "sync_dir", second_fails):
            code, text = self.hold("on")
        self.assertEqual(code, 4, text)
        self.assertGreaterEqual(len(calls), 3, "после сбоя файл возвращён к виду без подтверждения")
        self.assertTrue(self.gate.on_hold())
        self.assertFalse(self.gate.hold_confirmed())
        self.assertEqual(len(self.paths.hold.read_text(encoding="utf-8").splitlines()), 1)
        self.assertIn("НЕ подтверждена", self.hold()[1])

    def test_дано_пауза_включена_во_время_остановки_при_restart_тогда_start_не_выдаётся(self) -> None:
        self.deployed("1.0")
        real = self.gate._run_quiet

        def hold_during_stop(title, argv, *args, **kwargs):
            result = real(title, argv, *args, **kwargs)
            if title == "stop core":
                self.paths.hold.parent.mkdir(parents=True, exist_ok=True)
                self.paths.hold.write_text("x\n", encoding="utf-8")
            return result

        self.docker.calls.clear()
        with mock.patch.object(self.gate, "_run_quiet", hold_during_stop):
            with self.assertRaises(g.GateError) as ctx:
                self.gate.dispatch("restart core")
        self.assertIn("пауза включена во время запуска", str(ctx.exception))
        self.assertFalse(self.docker.ran("start"))
        self.assertEqual(self.docker.containers["core"]["state"], "exited")

    def test_дано_пауза_включена_во_время_пересоздания_тогда_второй_запуск_не_выдаётся(self) -> None:
        self.deployed("1.0")
        rel = self.gate._working()
        real, titles = self.gate._run_quiet, []

        def hold_during_recreate(title, argv, *args, **kwargs):
            titles.append(title)
            result = real(title, argv, *args, **kwargs)
            if title.endswith("(пересоздание)"):
                self.paths.hold.parent.mkdir(parents=True, exist_ok=True)
                self.paths.hold.write_text("x\n", encoding="utf-8")
            return result

        with mock.patch.object(self.gate, "_run_quiet", hold_during_recreate):
            with self.assertRaises(g.GateError) as ctx:
                self.gate._up(rel, "up 1.0", recreate=["core"], wait=False)
        self.assertIn("приостановлены владельцем", str(ctx.exception))
        self.assertEqual([t for t in titles if t.startswith("up")], ["up 1.0 (пересоздание)"])
        self.assertEqual(self.docker.containers["core"]["state"], "exited", "пересозданное остановлено сверкой")

    def test_дано_Docker_не_отвечает_тогда_status_всё_равно_сообщает_о_паузе(self) -> None:
        self.deployed("1.0")
        self.assertEqual(self.hold("on")[0], 0)

        def no_answer(*args, **kwargs):
            raise subprocess.TimeoutExpired(["docker"], 60)

        shown = len(self.out.getvalue())
        with mock.patch.object(self.gate, "service_issues", no_answer), \
                mock.patch.object(self.gate, "running_containers", no_answer):
            with contextlib.suppress(subprocess.TimeoutExpired):
                self.gate.dispatch("status")
        text = self.out.getvalue()[shown:]
        self.assertIn("пауза владельца: ВКЛЮЧЕНА", text)
        self.assertIn("состояние служб Docker не сообщил", text)

    def test_дано_файл_паузы_проверить_не_удалось_тогда_пауза_считается_действующей(self) -> None:
        self.deployed("1.0")
        self.assertFalse(self.gate.on_hold())
        real = os.lstat

        def broken(path, *args, **kwargs):
            if str(path) == str(self.paths.hold):
                raise OSError(errno.EIO, "Input/output error")
            return real(path, *args, **kwargs)

        with mock.patch.object(g.os, "lstat", broken):
            self.assertTrue(self.gate.on_hold())
            with self.assertRaises(g.GateError) as ctx:
                self.gate.dispatch("restart core")
        self.assertIn("приостановлены владельцем", str(ctx.exception))

    def test_дано_первая_выкладка_остановлена_паузой_тогда_она_записана_неудачной(self) -> None:
        self.approve("1.0", self.load("1.0"))
        real = self.gate._up

        def hold_then_up(*args, **kwargs):
            self.paths.hold.parent.mkdir(parents=True, exist_ok=True)
            self.paths.hold.write_text("x\n", encoding="utf-8")
            return real(*args, **kwargs)

        with mock.patch.object(self.gate, "_up", hold_then_up):
            with self.assertRaises(g.GateError):
                self.gate.dispatch("deploy 1.0")
        self.assertEqual(self.st()[3], "failed")
        self.assertEqual(self.gate.state()["last_failed"], "1.0")
        self.assertFalse(self.docker.ran("up"))

    def test_дано_первая_выкладка_упала_на_записи_файлов_запуска_тогда_она_записана_неудачной(self) -> None:
        self.approve("1.0", self.load("1.0"))

        def broken(*args, **kwargs):
            raise OSError(errno.EROFS, "Read-only file system")

        with mock.patch.object(self.gate, "_write_run", broken):
            with self.assertRaises(OSError):
                self.gate.dispatch("deploy 1.0")
        self.assertEqual(self.st()[3], "failed")
        self.assertEqual(self.gate.state()["last_failed"], "1.0")

    def test_дано_пауза_тогда_status_не_называет_остановленные_службы_проблемой(self) -> None:
        self.deployed("1.0")
        self.assertEqual(self.hold("on")[0], 0)
        shown = len(self.out.getvalue())
        self.gate.dispatch("status")
        text = self.out.getvalue()[shown:]
        self.assertIn("пауза владельца: ВКЛЮЧЕНА", text)
        self.assertNotIn("ПРОБЛЕМЫ", text)

    def test_дано_пауза_включена_посреди_status_тогда_вывод_строится_по_одному_снимку(self) -> None:
        self.deployed("1.0")
        answers = iter([False, True, True])
        shown = len(self.out.getvalue())
        with mock.patch.object(self.gate, "on_hold", lambda: next(answers)):
            self.gate.dispatch("status")
        text = self.out.getvalue()[shown:]
        self.assertNotIn("пауза владельца", text)
        self.assertIn("службы: соответствуют одобренной версии и здоровы", text)

    def test_дано_пауза_прервала_выкладку_при_рабочей_версии_тогда_статус_не_обещает_возврат(self) -> None:
        self.deployed("1.0")
        self.gate._set_state(current="2.0", phase="failed", last_failed="2.0")
        self.paths.hold.parent.mkdir(parents=True, exist_ok=True)
        self.paths.hold.write_text("x\n", encoding="utf-8")
        shown = len(self.out.getvalue())
        self.gate.dispatch("status")
        text = self.out.getvalue()[shown:]
        self.assertIn("вернёт после снятия паузы", text)
        self.assertNotIn("возвращает рабочую версию", text)

    def test_дано_пауза_остановила_службы_тогда_отметка_об_операции_Docker_не_остаётся(self) -> None:
        self.deployed("1.0")
        self.assertEqual(self.hold("on")[0], 0)
        self.assertFalse(os.path.lexists(self.paths.unsettled), "успешный stop отметку за собой не оставляет")

    def test_дано_отметка_с_истёкшим_сроком_под_паузой_тогда_проход_таймера_её_снимает(self) -> None:
        self.deployed("1.0")
        self.assertEqual(self.hold("on")[0], 0)
        self.gate._write_unsettled("up 1.0", int(time.time()) - 1, strict=False)
        with self.assertRaises(g.GateError):
            self.gate.boot(wait=False)
        self.assertFalse(os.path.lexists(self.paths.unsettled))

    def test_дано_не_удалась_первая_выкладка_и_пауза_тогда_rollback_службы_не_трогает(self) -> None:
        self.approve("1.0", self.load("1.0"))
        self.docker.fail_up_for = {"1.0"}
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 1.0")
        # неудавшийся запуск оставил отметку о неподтверждённой операции Docker: пауза действует, код 3
        self.assertEqual(self.hold("on")[0], 3)
        self.assertTrue(self.gate.on_hold())
        before = self.st()
        self.docker.calls.clear()
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("rollback")
        self.assertIn("приостановлены владельцем", str(ctx.exception))
        self.assertFalse(self.docker.ran("down"))
        self.assertEqual(self.st(), before)

    def test_дано_не_root_или_неизвестный_аргумент_тогда_пауза_не_меняется(self) -> None:
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = g.main_hold(["on"], self.paths, euid=lambda: 1000, gate_factory=lambda _p: self.gate)
        self.assertEqual(code, 1)
        self.assertEqual(self.hold("of")[0], 1)
        self.assertFalse(os.path.lexists(self.paths.hold))


class Runner(unittest.TestCase):
    def test_дано_вывод_держит_посторонний_процесс_тогда_ожидание_после_тайм_аута_ограничено(self) -> None:
        with tempfile.TemporaryDirectory() as d, mock.patch.object(g, "KILL_WAIT_SECONDS", 1):
            runner = g.make_runner(Path(d))
            # Потомок уходит в свой сеанс и держит унаследованный вывод открытым: завершение
            # группы процессов его не затрагивает.
            code = ("import os, subprocess, time; "
                    "p = subprocess.Popen(['sleep', '8'], start_new_session=True); print(p.pid, flush=True); time.sleep(60)")
            started = time.monotonic()
            with self.assertRaises(subprocess.TimeoutExpired):
                runner([sys.executable, "-c", code], timeout=1)
            self.assertLess(time.monotonic() - started, 5, "ожидание вывода не должно длиться, пока жив посторонний процесс")

    def test_дано_команда_не_уложилась_во_время_тогда_завершены_и_её_дочерние_процессы(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            runner = g.make_runner(Path(d))
            code = ("import subprocess, sys, time; p = subprocess.Popen(['sleep', '60']); "
                    "print(p.pid, flush=True); time.sleep(60)")
            with self.assertRaises(subprocess.TimeoutExpired) as ctx:
                runner([sys.executable, "-c", code], timeout=1)
            child = int(ctx.exception.output.strip())
            deadline = time.monotonic() + 5
            alive = True
            while alive and time.monotonic() < deadline:
                try:
                    alive = Path(f"/proc/{child}/stat").read_text().split(")")[-1].split()[0] != "Z"
                except OSError:
                    alive = False
                time.sleep(0.1)
            self.assertFalse(alive, "дочерний процесс пережил тайм-аут")


class FilesAndLinks(GateCase):
    def test_дано_на_месте_журнала_ссылка_тогда_запись_по_ней_не_идёт(self) -> None:
        victim = self.root / "victim.txt"
        victim.write_text("важное\n", encoding="utf-8")
        self.paths.log_dir.mkdir(parents=True)
        for name in ("gate.log", "operations.log"):
            (self.paths.log_dir / name).symlink_to(victim)
        g.audit(self.paths, "status", 0, 0.1)
        self.gate._oplog("up", "вывод docker")
        self.assertEqual(victim.read_text(encoding="utf-8"), "важное\n")

    def test_дано_запись_идёт_частями_тогда_файл_записан_целиком(self) -> None:
        real = os.write
        target = self.root / "list"
        with mock.patch.object(g.os, "write", lambda fd, data: real(fd, bytes(data[:1]))):
            g.write_atomic(target, b"1.0 " + b"a" * 64 + b"\n")
        self.assertEqual(target.read_bytes(), b"1.0 " + b"a" * 64 + b"\n")

    def test_дано_запись_оборвалась_тогда_прежний_файл_цел_и_временных_не_осталось(self) -> None:
        real = os.write
        target = self.root / "list"
        target.write_bytes(b"old\n")
        calls = []

        def short_then_fail(fd, data):
            calls.append(1)
            if len(calls) > 1:
                raise OSError(errno.ENOSPC, "No space left on device")
            return real(fd, bytes(data[:1]))

        with mock.patch.object(g.os, "write", short_then_fail), self.assertRaises(OSError) as ctx:
            g.write_atomic(target, b"new content\n")
        self.assertNotIsInstance(ctx.exception, g.UnsyncedError)
        self.assertEqual(target.read_bytes(), b"old\n")
        self.assertEqual([p.name for p in self.root.iterdir() if p.name.startswith(".list")], [])

    def test_дано_журнал_перерос_предел_тогда_остаётся_одна_прежняя_копия(self) -> None:
        log = self.paths.log_dir / "gate.log"
        for n in range(50):
            g.append_log(log, f"запись {n} " + "x" * 100 + "\n", limit=1000)
        self.assertEqual(sorted(p.name for p in self.paths.log_dir.iterdir()), ["gate.log", "gate.log.1"])
        self.assertLess(log.stat().st_size + log.with_name("gate.log.1").stat().st_size, 3000)

    def test_дано_на_месте_состояния_и_блокировки_ссылки_тогда_чужой_файл_не_тронут(self) -> None:
        victim = self.root / "victim.txt"
        victim.write_text("важное\n", encoding="utf-8")
        self.paths.state.mkdir(parents=True, exist_ok=True)
        (self.paths.state / "state.json").symlink_to(victim)
        self.gate._set_state(current="1.0", phase="ok")
        self.assertEqual(victim.read_text(encoding="utf-8"), "важное\n")
        self.assertEqual(self.gate.state()["current"], "1.0")
        (self.paths.state / "lock").symlink_to(victim)
        with self.assertRaises(OSError):
            with self.gate._lock():
                pass
        self.assertEqual(victim.read_text(encoding="utf-8"), "важное\n")


class Boot(GateCase):
    def boot_main(self) -> int:
        with contextlib.redirect_stderr(io.StringIO()), contextlib.redirect_stdout(io.StringIO()):
            return g.main_boot(self.paths, euid=lambda: 0, gate_factory=lambda _p: self.gate)

    def boot_records(self) -> list[str]:
        log = self.paths.log_dir / "gate.log"
        if not log.exists():
            return []
        return [json.loads(line)["command"] for line in log.read_text(encoding="utf-8").splitlines()
                if "(boot)" in line]

    def test_дано_рабочая_версия_в_порядке_тогда_boot_ничего_не_трогает(self) -> None:
        self.deployed("1.0")
        self.docker.calls.clear()
        self.assertFalse(self.gate.boot())
        self.assertFalse(self.docker.ran("up"))
        self.assertFalse(self.docker.ran("pull"))

    def test_дано_служба_упала_или_сервер_перезагружен_тогда_рабочая_версия_поднята_без_скачивания(self) -> None:
        self.deployed("1.0")
        self.docker.calls.clear()
        self.docker.containers = {}
        self.assertTrue(self.gate.boot())
        self.assertEqual(self.docker.version_of(), "1.0")
        self.assertFalse(self.docker.ran("pull"))
        self.assertTrue(self.docker.ran("up"))

    def test_дано_упала_одна_служба_из_двух_тогда_вторая_не_пересоздаётся(self) -> None:
        doc = self.compose("1.0")
        doc["services"]["bot"] = dict(doc["services"]["core"])
        self.deployed("1.0", doc)
        core = self.docker.containers["core"]["ID"]
        del self.docker.containers["bot"]
        self.docker.calls.clear()
        self.assertTrue(self.gate.boot())
        self.assertEqual(self.docker.containers["core"]["ID"], core, "исправная служба не тронута")
        self.assertIn("bot", self.docker.containers)
        self.assertFalse(self.docker.ran("--renew-anon-volumes"))
        self.assertFalse(self.docker.ran("--force-recreate"))

    def test_дано_служба_работает_но_нездорова_тогда_она_пересоздаётся_не_чаще_заданного(self) -> None:
        self.deployed("1.0")
        self.docker.calls.clear()
        self.docker.health = "unhealthy"
        self.assertTrue(self.gate.boot())
        recreate = [c for c in self.docker.calls if "--force-recreate" in c]
        self.assertEqual(len(recreate), 1)
        self.assertEqual(recreate[0][-1], "core")
        self.assertIn("--no-deps", recreate[0])
        self.assertEqual(len([c for c in self.docker.calls if "--renew-anon-volumes" in c]), 1,
                         "остальные службы не пересоздаются")
        self.assertFalse(self.gate.boot(), "после пересоздания служба здорова")
        # Снова нездорова сразу после лечения: до истечения срока её не трогают.
        self.docker.health = "unhealthy"
        for _ in range(3):
            with self.assertRaises(g.GateError):
                self.gate.boot()
        self.assertEqual(self.docker.count("--force-recreate"), 1)
        self.gate.cfg.heal_interval_seconds = 0
        self.assertTrue(self.gate.boot())
        self.assertEqual(self.docker.count("--force-recreate"), 2)

    def test_дано_служба_ещё_запускается_тогда_её_не_пересоздают(self) -> None:
        self.deployed("1.0")
        self.docker.health = "starting"
        with self.assertRaises(g.GateError):
            self.gate.boot()
        self.assertEqual(self.docker.count("--force-recreate"), 0)

    def test_дано_диск_не_смонтирован_или_одобрение_отозвано_тогда_службы_не_поднимаются(self) -> None:
        self.deployed("1.0")
        self.docker.calls.clear()
        self.docker.containers = {}
        self.mounted = False
        with self.assertRaises(g.GateError):
            self.gate.boot()
        self.mounted = True
        self.paths.approved.write_text("", encoding="utf-8")
        with self.assertRaises(g.GateError):
            self.gate.boot()
        self.assertFalse(self.docker.ran("up"))

    def test_дано_отзыв_одобрения_прерван_до_удаления_контейнеров_тогда_их_удаляет_следующая_проверка(self) -> None:
        self.deployed("1.0")
        # Отзыв записан, а процесс погиб до удаления контейнеров.
        self.paths.approved.write_text("", encoding="utf-8")
        self.assertTrue(self.docker.containers)
        self.docker.calls.clear()
        with self.assertRaises(g.GateError):
            self.gate.boot()
        self.assertEqual(self.docker.containers, {})
        self.assertFalse(self.docker.ran("up"))
        self.assertIn("удалены контейнеры неодобренных версий: 1.0",
                      (self.paths.log_dir / "operations.log").read_text(encoding="utf-8"))

    def test_дано_список_одобренных_нечитаем_тогда_проверка_ничего_не_удаляет_и_не_запускает(self) -> None:
        self.deployed("1.0")
        real = self.root / "approved-copy"
        real.write_bytes(self.paths.approved.read_bytes())
        self.paths.approved.unlink()
        self.paths.approved.symlink_to(real)
        self.docker.calls.clear()
        with self.assertRaises(g.GateError):
            self.gate.boot()
        self.assertTrue(self.docker.containers)
        self.assertFalse(self.docker.ran("rm"))
        self.assertFalse(self.docker.ran("up"))

    def test_дано_возврат_рабочей_версии_повторяется_тогда_её_контейнеры_не_пересоздаются_каждый_раз(self) -> None:
        self.deployed("1.0")
        self.gate._set_state(current="2.0", phase="failed")
        self.docker.health = "unhealthy"
        self.gate._heal_due()                       # срок пересоздания нездоровой службы ещё не вышел
        self.docker.calls.clear()
        for _ in range(3):
            with self.assertRaises(g.GateError):
                self.gate.boot()
        self.assertEqual(self.docker.count("--renew-anon-volumes"), 0)
        self.assertEqual(self.docker.count("--force-recreate"), 0)
        self.docker.health = "healthy"
        self.assertTrue(self.gate.boot())
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))

    def test_дано_подготовленное_описание_подменено_тогда_запускается_описание_из_одобренного_снимка(self) -> None:
        self.deployed("1.0")
        prepared = self.paths.run / "1.0" / "compose.json"
        good = prepared.read_bytes()
        evil = self.compose("2.0", privileged=True)
        evil["services"]["core"]["labels"] = {g.LABEL_VERSION: "1.0", g.LABEL_SHA: self.gate.snapshot("1.0").sha}
        g.write_atomic(prepared, json.dumps(evil).encode())
        self.docker.containers = {}
        self.assertTrue(self.gate.boot())
        self.assertEqual(prepared.read_bytes(), good)
        self.assertEqual(self.docker.containers["core"]["Image"], IMG["1.0"])

    def test_дано_версий_нет_или_первая_выкладка_не_удалась_тогда_поддерживать_нечего(self) -> None:
        self.assertFalse(self.gate.boot())
        self.approve("1.0", self.load("1.0"))
        self.docker.fail_on = "up"
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 1.0")
        self.docker.fail_on = None
        self.docker.calls.clear()
        self.assertFalse(self.gate.boot())
        self.assertFalse(self.docker.ran("up"))

    def test_дано_выкладка_прервана_на_полпути_тогда_boot_возвращает_рабочую_версию(self) -> None:
        self.deployed("1.0")
        self.approve("2.0", self.load("2.0"))
        # Процесс выкладки погиб после записи о начале: часть служб уже от версии 2.0.
        self.gate._set_state(current="2.0", phase="deploying")
        self.docker(self.gate._compose(self.gate.snapshot("2.0")) + ["up", "-d"])
        self.assertEqual(self.docker.version_of(), "2.0")
        self.docker.calls.clear()
        self.assertTrue(self.gate.boot())
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))
        self.assertEqual(self.docker.version_of(), "1.0")
        self.assertTrue(self.docker.ran("up", "--renew-anon-volumes"), "при возврате версии контейнеры создаются заново")
        self.assertIn("возвращена рабочая версия 1.0",
                      (self.paths.log_dir / "operations.log").read_text(encoding="utf-8"))
        # Оборванная выкладка не удалась: status не должен показывать её как «ok».
        self.gate.dispatch("status")
        self.assertIn("последняя выкладка: 2.0 не удалась, возвращена 1.0", self.out.getvalue())

    def test_дано_повторная_выкладка_рабочей_версии_оборвана_тогда_status_сообщает_об_этом(self) -> None:
        self.deployed("1.0")
        for earlier in ("", "0.9"):   # прежняя запись о неудаче не должна ни прятать обрыв, ни оставаться
            with self.subTest(earlier=earlier):
                self.gate._set_state(current="1.0", phase="deploying", last_failed=earlier)
                self.gate.boot()
                self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))
                self.out.seek(0); self.out.truncate()
                self.gate.dispatch("status")
                self.assertIn("последняя выкладка: повторная выкладка 1.0 не завершилась", self.out.getvalue())
                self.assertNotIn("последняя выкладка: ok", self.out.getvalue())

    def test_дано_запись_о_неудаче_тогда_status_говорит_о_возврате_а_не_о_работе_служб(self) -> None:
        self.deployed("1.0")
        self.gate._set_state(last_failed="2.0")
        self.gate.dispatch("status")
        first = self.out.getvalue()
        self.assertIn("последняя выкладка: 2.0 не удалась, возвращена 1.0", first)
        self.assertNotIn("работает 1.0", first)

    def test_дано_идёт_выкладка_тогда_boot_сообщает_занято_а_следующий_запуск_проходит(self) -> None:
        self.deployed("1.0")
        with self.gate._lock():
            self.assertEqual(self.boot_main(), g.EXIT_BUSY)
        self.assertEqual(self.boot_main(), 0)

    def test_дано_таймер_срабатывает_постоянно_тогда_в_журнале_только_перемены(self) -> None:
        self.deployed("1.0")
        for _ in range(5):
            self.assertEqual(self.boot_main(), 0)
        self.assertEqual(self.boot_records(), ["(boot) ok"])
        self.docker.containers = {}
        self.assertEqual(self.boot_main(), 0)
        self.assertEqual(self.boot_records()[-1], "(boot) запущено")
        self.paths.approved.write_text("", encoding="utf-8")
        self.docker.containers = {}
        for _ in range(3):
            self.assertEqual(self.boot_main(), 2)
        self.assertEqual(len(self.boot_records()), 3, self.boot_records())
        self.assertFalse(self.docker.containers, "отозванную версию никто не поднимает")

    # ── режим таймера: одно быстрое действие, без ожидания здоровья под блокировкой ──
    def test_дано_служба_нездорова_и_лечить_рано_тогда_таймер_сразу_выходит_и_ничего_не_запускает(self) -> None:
        self.deployed("1.0")
        self.gate.cfg.health_wait_seconds = 3600          # ожидание здесь означало бы зависший тест
        self.docker.health = "unhealthy"
        self.assertTrue(self.gate.boot(wait=False), "первый раз службу пересоздают")
        self.docker.health = "unhealthy"
        self.docker.calls.clear()
        with self.assertRaises(g.GateError) as ctx:
            self.gate.boot(wait=False)
        self.assertIn("не в порядке", str(ctx.exception))
        self.assertFalse(self.docker.ran("up"), "без дела Docker не трогают")
        self.assertEqual(self.boot_main(), 2)
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))

    def test_дано_служба_ещё_запускается_тогда_таймер_ждёт_следующего_срабатывания(self) -> None:
        self.deployed("1.0")
        self.gate.cfg.health_wait_seconds = 3600
        self.docker.health = "starting"
        self.docker.calls.clear()
        self.assertFalse(self.gate.boot(wait=False))
        self.assertFalse(self.docker.ran("up"))
        self.assertEqual(self.boot_main(), 0)

    def test_дано_служба_упала_тогда_таймер_запускает_её_и_не_ждёт_здоровья(self) -> None:
        self.deployed("1.0")
        self.gate.cfg.health_wait_seconds = 3600
        self.docker.containers["core"]["state"] = "exited"
        self.docker.health = "starting"                   # здоровье после запуска ещё не известно
        self.docker.calls.clear()
        self.assertEqual(self.boot_main(), 0)
        self.assertTrue(self.docker.ran("up"))
        self.assertNotIn("state", self.docker.containers["core"], "остановленная служба запущена")
        self.assertEqual(self.boot_records()[-1], "(boot) запущено")

    def test_дано_выкладка_прервана_тогда_таймер_возвращает_версию_а_следующая_проверка_подтверждает(self) -> None:
        self.deployed("1.0")
        self.approve("2.0", self.load("2.0"))
        self.gate._set_state(current="2.0", phase="deploying")
        self.docker(self.gate._compose(self.gate.snapshot("2.0")) + ["up", "-d"])
        self.gate.cfg.health_wait_seconds = 3600
        self.assertEqual(self.boot_main(), 0)
        self.assertEqual(self.docker.version_of(), "1.0", "контейнеры рабочей версии возвращены сразу")
        self.assertEqual(self.st(), ("2.0", "1.0", "", "deploying"), "запись о состоянии ждёт сверки здоровья")
        self.docker.calls.clear()
        self.assertEqual(self.boot_main(), 0)
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))
        self.assertFalse(self.docker.ran("up"), "подтверждение ничего не запускает")

    # ── без диска данных службы не работают ──
    def test_дано_диск_пропал_при_работающих_службах_тогда_проверка_их_останавливает(self) -> None:
        self.deployed("1.0")
        self.docker.calls.clear()
        self.mounted = False
        with self.assertRaises(g.GateError) as ctx:
            self.gate.boot(wait=False)
        self.assertIn("остановлены", str(ctx.exception))
        self.assertTrue(self.docker.ran("docker", "stop"))
        self.assertEqual(self.docker.containers["core"]["state"], "exited")
        self.assertFalse(self.docker.ran("up"))
        # Остановленные службы без диска никто не поднимает и повторно не останавливает.
        self.docker.calls.clear()
        with self.assertRaises(g.GateError):
            self.gate.boot(wait=False)
        self.assertFalse(self.docker.ran("docker", "stop") or self.docker.ran("up"))

    def test_дано_диск_пропал_а_рабочей_версии_ещё_нет_тогда_запущенные_службы_всё_равно_останавливаются(self) -> None:
        self.approve("1.0", self.load("1.0"))
        self.docker.health = "unhealthy"                  # первая выкладка не удалась: рабочей версии нет
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 1.0")
        self.assertEqual(self.st(), ("1.0", "", "", "failed"))
        self.mounted = False
        with self.assertRaises(g.GateError) as ctx:
            self.gate.boot(wait=False)
        self.assertIn("остановлены", str(ctx.exception))
        self.assertEqual(self.docker.containers["core"]["state"], "exited")

    def test_дано_диск_пропал_а_список_одобренных_нечитаем_тогда_службы_всё_равно_останавливаются(self) -> None:
        self.deployed("1.0")
        self.mounted = False
        self.paths.approved.unlink()
        self.paths.approved.mkdir()                       # список есть, но прочитать его нельзя
        with self.assertRaises(g.GateError) as ctx:
            self.gate.boot(wait=False)
        self.assertIn("остановлены", str(ctx.exception))
        self.assertEqual(self.docker.containers["core"]["state"], "exited")

    def test_дано_диск_пропал_и_остановить_службы_не_удалось_тогда_об_этом_сказано(self) -> None:
        self.deployed("1.0")
        self.mounted = False
        self.docker.stop_works = False
        with self.assertRaises(g.GateError) as ctx:
            self.gate.boot(wait=False)
        self.assertIn("ОСТАНОВИТЬ СЛУЖБЫ НЕ УДАЛОСЬ", str(ctx.exception))

    def test_дано_проход_таймера_тогда_запуск_ограничен_по_времени_а_выкладка_нет(self) -> None:
        self.deployed("1.0")
        self.assertEqual({limit for call, limit in zip(self.docker.calls, self.docker.timeouts) if "up" in call}, {900})
        self.docker.containers["core"]["state"] = "exited"
        self.docker.calls.clear(); self.docker.timeouts.clear()
        self.gate.cfg.boot_pass_seconds = 7
        self.assertTrue(self.gate.boot(wait=False))
        self.assertEqual([limit for call, limit in zip(self.docker.calls, self.docker.timeouts) if "up" in call], [7])

    def test_дано_запуск_в_проходе_таймера_не_уложился_тогда_проход_кончается_и_операция_отмечена(self) -> None:
        self.deployed("1.0")
        self.docker.containers["core"]["state"] = "exited"
        self.docker.timeout_on = "up"                     # Compose ждёт здоровья службы-зависимости
        with self.assertRaises(g.GateError) as ctx:
            self.gate.boot(wait=False)
        self.assertIn("не уложился", str(ctx.exception))
        self.assertIn("следующая проверка", str(ctx.exception))
        self.assertTrue(self.paths.unsettled.exists(), "движок мог продолжить запуск: состояние не подтверждено")
        # Следующий проход застаёт службу запущенной и здоровой, но отметка остаётся: клиент
        # конца операции не дождался, и нынешний вид служб ничего не говорит о её итоге.
        self.docker.timeout_on = None
        self.docker.containers["core"].pop("state")
        self.assertFalse(self.gate.boot(wait=False))
        self.assertTrue(self.paths.unsettled.exists())
        # Обычная операция, которой клиент дождался, срок прежней не отменяет.
        self.gate.dispatch("restart core")
        self.assertTrue(self.paths.unsettled.exists())
        # После срока, за который движок заведомо закончил операцию, сверка отметку снимает.
        later = time.time() + self.gate.cfg.unsettled_hold_seconds + 5
        with mock.patch.object(g.time, "time", lambda: later):
            self.assertFalse(self.gate.boot(wait=False))
        self.assertFalse(self.paths.unsettled.exists())

    def test_дано_изменяющая_операция_тогда_отметка_стоит_до_обращения_к_Docker_и_снимается_сверкой(self) -> None:
        self.approve("1.0", self.load("1.0"))
        seen: list[bool] = []
        self.docker.on_start = lambda: seen.append(self.paths.unsettled.exists())
        self.gate.dispatch("deploy 1.0")
        self.assertEqual(seen, [True], "отметка записана раньше, чем Docker получил запуск")
        self.assertFalse(self.paths.unsettled.exists(), "успешная выкладка сверила все службы")
        # Таймер запустил упавшую службу, но здоровья не ждал: отметку снимет следующий проход.
        self.docker.containers["core"]["state"] = "exited"
        self.assertTrue(self.gate.boot(wait=False))
        self.assertTrue(self.paths.unsettled.exists())
        self.assertFalse(self.gate.boot(wait=False))
        self.assertFalse(self.paths.unsettled.exists())

    def test_дано_отметку_записать_нельзя_тогда_операция_Docker_не_начинается(self) -> None:
        self.approve("1.0", self.load("1.0"))
        real = g.write_atomic

        def write(path, data, mode=0o600):
            if path == self.paths.unsettled:
                raise OSError(errno.ENOSPC, "No space left on device")
            return real(path, data, mode)

        with mock.patch.object(g, "write_atomic", write), self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 1.0")
        self.assertFalse(self.docker.ran("up"))

    def test_дано_первая_выкладка_не_уложилась_а_контейнер_создан_но_не_запущен_тогда_отметка_остаётся(self) -> None:
        self.approve("1.0", self.load("1.0"))
        self.docker.timeout_on = "up"
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 1.0")
        self.assertTrue(self.paths.unsettled.exists())
        # Клиент ушёл, а движок успел создать контейнер и ещё выполняет его запуск.
        self.docker.timeout_on = None
        self.docker(self.gate._compose(self.gate.snapshot("1.0")) + ["up", "-d"])
        self.docker.containers["core"]["state"] = "created"
        self.assertFalse(self.gate.boot(wait=False), "рабочей версии нет: поддерживать нечего")
        self.assertTrue(self.paths.unsettled.exists(), "работающих контейнеров нет, но созданный есть")
        self.docker.containers["core"].pop("state")
        self.assertFalse(self.gate.boot(wait=False))
        self.assertTrue(self.paths.unsettled.exists(), "службы работают, но их никто не сверял")
        self.gate.dispatch("rollback")                    # останавливает службы неудачной первой выкладки
        self.assertEqual(self.docker.containers, {})
        self.assertTrue(self.paths.unsettled.exists(), "контейнеров нет, но срок после тайм-аута не истёк")
        later = time.time() + self.gate.cfg.unsettled_hold_seconds + 5
        with mock.patch.object(g.time, "time", lambda: later):
            self.assertFalse(self.gate.boot(wait=False))
        self.assertFalse(self.paths.unsettled.exists())

    def test_дано_одобрение_рабочей_версии_отозвано_и_контейнеров_нет_тогда_проход_снимает_отметку(self) -> None:
        self.deployed("1.0")
        with contextlib.redirect_stdout(io.StringIO()):
            code = g.main_approve(["--revoke", "1.0"], self.paths, euid=lambda: 0, gate_factory=lambda _p: self.gate)
        self.assertEqual(code, 0)
        self.assertTrue(self.paths.unsettled.exists(), "удаление контейнеров — изменение служб")
        with self.assertRaises(g.GateError):
            self.gate.boot(wait=False)
        self.assertFalse(self.paths.unsettled.exists(), "контейнеров проекта нет: сверять нечего")

    def test_дано_клиент_ждал_Docker_дольше_срока_отметки_тогда_срок_отсчитывается_от_тайм_аута(self) -> None:
        self.approve("1.0", self.load("1.0"))
        now = [time.time()]
        real = self.docker.__class__.__call__

        def slow(fake, argv, **kwargs):
            if "up" in argv:
                now[0] += 900                             # клиент ждал дольше срока отметки
                raise subprocess.TimeoutExpired(argv, 900)
            return real(fake, argv, **kwargs)

        with mock.patch.object(g.time, "time", lambda: now[0]), \
                mock.patch.object(self.docker.__class__, "__call__", slow), self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 1.0")
        with mock.patch.object(g.time, "time", lambda: now[0]):
            self.assertGreater(self.gate._unsettled_hold(), now[0] + 500)
            self.assertFalse(self.gate.boot(wait=False))
            self.assertTrue(self.paths.unsettled.exists(), "срок считается от тайм-аута, а не от начала операции")

    def test_дано_клиент_Docker_вернул_ошибку_тогда_срок_отметки_не_отменяется(self) -> None:
        self.approve("1.0", self.load("1.0"))
        self.docker.fail_on = "up"                        # например, обрыв связи с движком
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 1.0")
        self.assertGreater(self.gate._unsettled_hold(), time.time() + 500)
        self.docker.fail_on = None
        self.assertFalse(self.gate.boot(wait=False))
        self.assertTrue(self.paths.unsettled.exists())

    def test_дано_отметку_нельзя_прочитать_тогда_она_не_снимается(self) -> None:
        self.deployed("1.0")
        self.paths.unsettled.mkdir()                      # на месте отметки то, что не читается как файл
        self.assertGreater(self.gate._unsettled_hold(), time.time() + 10 ** 6)
        self.assertFalse(self.gate.clear_unsettled())
        self.assertTrue(self.paths.unsettled.exists())

    def test_дано_гейт_погиб_посреди_операции_Docker_тогда_срок_отметки_остаётся(self) -> None:
        self.approve("1.0", self.load("1.0"))

        def die() -> None:
            raise KeyboardInterrupt

        self.docker.on_start = die                        # процесс ограничителя убит, пока Docker работает
        with self.assertRaises(KeyboardInterrupt):
            self.gate.dispatch("deploy 1.0")
        self.assertGreater(self.gate._unsettled_hold(), time.time() + 60)
        self.assertFalse(self.gate.clear_unsettled())
        self.assertTrue(self.paths.unsettled.exists())

    def test_дано_диск_пропал_а_бюджет_прохода_исчерпан_тогда_остановка_идёт_в_свой_срок(self) -> None:
        self.deployed("1.0")
        self.docker.containers["core"]["state"] = "exited"
        self.gate.cfg.boot_pass_seconds, self.gate.cfg.stop_reserve_seconds = 10, 6
        self.docker.on_start = lambda: setattr(self, "mounted", False)    # диск пропал во время запуска
        self.docker.calls.clear()
        clock, docker = self.clocked(4)                   # сверка и запуск съедают весь бюджет прохода
        with clock, docker, self.assertRaises(g.GateError) as ctx:
            self.gate.boot(wait=False)
        self.assertTrue(self.docker.ran("stop"), "аварийная остановка отправлена Docker, хотя бюджет исчерпан")
        self.assertEqual(self.docker.containers["core"]["state"], "exited")
        self.assertIn("диск данных пропал", str(ctx.exception))
        self.assertIsNone(self.gate._reserve_until)

    def test_дано_restart_одной_службы_при_нездоровой_другой_тогда_отметка_не_снимается(self) -> None:
        two = {"services": {name: {"image": IMG["1.0"], "read_only": True} for name in ("core", "bot")}}
        self.deployed("1.0", two)
        self.docker.containers["bot"]["health"] = "unhealthy"
        self.gate.dispatch("restart core")
        self.assertIn("перезапущена и здорова", self.out.getvalue())
        self.assertTrue(self.paths.unsettled.exists(), "сверена одна служба, а не вся версия")
        self.docker.containers["bot"].pop("health")
        self.gate.dispatch("restart core")
        self.assertFalse(self.paths.unsettled.exists())

    # ── бюджет прохода таймера ──
    def clocked(self, step: float):
        """Подменные часы: каждый вызов Docker занимает step секунд."""
        now = [1000.0]
        real = self.docker.__class__.__call__

        def call(fake, argv, **kwargs):
            now[0] += min(step, kwargs.get("timeout") or step)
            return real(fake, argv, **kwargs)

        return mock.patch.object(g.time, "monotonic", lambda: now[0]), \
            mock.patch.object(self.docker.__class__, "__call__", call)

    def test_дано_проход_таймера_тогда_каждый_вызов_Docker_ограничен_остатком_бюджета(self) -> None:
        self.deployed("1.0")
        self.docker.containers["core"]["state"] = "exited"
        self.gate.cfg.boot_pass_seconds = 20
        self.docker.calls.clear(); self.docker.timeouts.clear()
        clock, docker = self.clocked(3)
        with clock, docker:
            self.assertTrue(self.gate.boot(wait=False))
        self.assertTrue(self.docker.timeouts and max(self.docker.timeouts) <= 20, self.docker.timeouts)
        self.assertEqual(self.docker.timeouts, sorted(self.docker.timeouts, reverse=True),
                         "каждому следующему вызову остаётся меньше времени")
        self.assertIsNone(self.gate._deadline, "вне прохода бюджета нет")

    def test_дано_проход_не_уложился_в_бюджет_тогда_он_прерывается_до_следующего_вызова_Docker(self) -> None:
        self.deployed("1.0")
        self.docker.health = "unhealthy"                  # проход: пересоздание, затем запуск остальных
        self.gate.cfg.boot_pass_seconds = 10
        self.docker.calls.clear()
        clock, docker = self.clocked(4)
        with clock, docker, self.assertRaises(g.GateError) as ctx:
            self.gate.boot(wait=False)
        self.assertIn("не уложился в 10 с", str(ctx.exception))
        self.assertLessEqual(len(self.docker.calls), 3, "после исчерпания бюджета Docker больше не вызывается")
        self.assertIsNone(self.gate._deadline)

    def test_дано_выкладка_тогда_бюджет_прохода_на_неё_не_действует(self) -> None:
        self.approve("1.0", self.load("1.0"))
        self.gate.cfg.boot_pass_seconds = 1
        clock, docker = self.clocked(50)
        with clock, docker:
            self.gate.dispatch("deploy 1.0")
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))

    # ── сверка диска при любой ошибке ──
    def test_дано_диск_пропал_а_restart_упал_с_неожиданной_ошибкой_тогда_службы_всё_равно_остановлены(self) -> None:
        self.deployed("1.0")

        def lose_and_break() -> None:
            self.docker.on_ps = None
            self.mounted = False
            raise RuntimeError("неожиданная ошибка разбора")

        self.docker.on_start = lambda: setattr(self.docker, "on_ps", lose_and_break)
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("restart core")
        self.assertIn("диск данных пропал", str(ctx.exception))
        self.assertEqual(self.docker.containers["core"]["state"], "exited")

    def test_дано_проверка_диска_падает_с_ошибкой_ввода_вывода_тогда_проход_останавливает_службы(self) -> None:
        self.deployed("1.0")
        with mock.patch.object(self.gate, "check_data_disk", side_effect=OSError(errno.EIO, "Input/output error")), \
                self.assertRaises(g.GateError) as ctx:
            self.gate.boot(wait=False)
        self.assertIn("недоступен", str(ctx.exception))
        self.assertIn("остановлены", str(ctx.exception))
        self.assertEqual(self.docker.containers["core"]["state"], "exited")

    def test_дано_Compose_вернул_неразборчивый_вывод_тогда_это_отказ_а_не_сбой(self) -> None:
        self.deployed("1.0")
        real = self.docker.__class__.__call__

        def garbage(fake, argv, **kwargs):
            res = real(fake, argv, **kwargs)
            return subprocess.CompletedProcess(argv, 0, "{не json\n{тоже", "") if "ps" in argv and "compose" in argv else res

        with mock.patch.object(self.docker.__class__, "__call__", garbage), self.assertRaises(g.GateError) as ctx:
            self.gate.service_issues(self.gate.snapshot("1.0"))
        self.assertIn("разобрать", str(ctx.exception))

    def test_дано_запуск_не_от_root_тогда_отказ(self) -> None:
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(g.main_boot(self.paths, euid=lambda: 1000), 1)


class Approval(GateCase):
    def run_approve(self, *args: str, answer="да", euid: int = 0) -> tuple[int, str]:
        buf = io.StringIO()
        ask = answer if callable(answer) else (lambda _q: answer)
        with contextlib.redirect_stdout(buf):
            code = g.main_approve(list(args), self.paths, ask=ask, euid=lambda: euid,
                                  gate_factory=lambda _p: self.gate)
        return code, buf.getvalue()

    def test_дано_владелец_одобрил_тогда_версия_в_списке_и_запускается(self) -> None:
        sha = self.load("1.0")
        code, text = self.run_approve("1.0")
        self.assertEqual(code, 0, text)
        self.assertIn(sha, text)
        self.assertIn(IMG["1.0"], text, "владелец видит полные ссылки на образы с хэшами")
        self.assertEqual(g.read_approved(self.paths.approved), {"1.0": sha})
        self.gate.dispatch("deploy 1.0")
        self.assertEqual(self.st()[0], "1.0")

    def test_дано_описание_подменено_пока_владелец_смотрел_тогда_ничего_не_одобрено(self) -> None:
        self.load("1.0")

        def swap(_question: str) -> str:
            g.write_atomic(self.paths.releases / "1.0" / "release.json", self.release("1.0", self.compose("2.0")))
            return "да"

        code, text = self.run_approve("1.0", answer=swap)
        self.assertEqual(code, 2, text)
        self.assertIn(IMG["1.0"], text)
        self.assertEqual(g.read_approved(self.paths.approved), {})

    def test_дано_владелец_не_подтвердил_тогда_версия_не_одобрена(self) -> None:
        self.load("1.0")
        self.assertEqual(self.run_approve("1.0", answer="нет")[0], 1)
        self.assertEqual(g.read_approved(self.paths.approved), {})

    def test_дано_ответ_yes_в_любом_регистре_тогда_версия_одобрена(self) -> None:
        self.load("1.0")
        seen: list[str] = []

        def answer(question: str) -> str:
            seen.append(question)
            return " YES "

        self.assertEqual(self.run_approve("1.0", answer=answer)[0], 0)
        self.assertIn("«yes»", seen[-1])

    def test_дано_одобрение_неработающей_версии_отозвано_тогда_запуск_отклонён(self) -> None:
        self.load("1.0")
        self.run_approve("1.0")
        self.assertEqual(self.run_approve("--revoke", "1.0")[0], 0)
        self.assertEqual(g.read_approved(self.paths.approved), {})
        self.assertFalse(self.docker.ran("update"))
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 1.0")

    def test_дано_отозвано_одобрение_работающей_версии_тогда_она_остановлена_и_её_никто_не_поднимает(self) -> None:
        self.deployed("1.0")
        code, text = self.run_approve("--revoke", "1.0")
        self.assertEqual(code, 0, text)
        self.assertIn("службы продукта остановлены", text)
        self.assertEqual(g.read_approved(self.paths.approved), {})
        self.assertEqual(self.docker.containers, {})
        self.docker.calls.clear()
        with self.assertRaises(g.GateError):
            self.gate.boot()
        self.assertFalse(self.docker.ran("up"))

    def test_дано_контейнер_отозванной_версии_остался_от_прежней_выкладки_тогда_он_найден_по_метке(self) -> None:
        self.deployed("1.0")
        self.approve("2.0", self.load("2.0"))
        # Запись о состоянии говорит о другой версии, а контейнер версии 2.0 есть на сервере.
        self.docker(self.gate._compose(self.gate.snapshot("2.0")) + ["up", "-d"])
        self.gate._set_state(current="3.0", phase="failed")
        self.assertEqual(self.docker.version_of(), "2.0")
        code, text = self.run_approve("--revoke", "2.0")
        self.assertEqual(code, 0, text)
        self.assertEqual(self.docker.containers, {})

    def test_дано_контейнеры_удалить_не_удалось_тогда_отзыв_записан_но_команда_сообщает_о_сбое(self) -> None:
        self.deployed("1.0")
        self.docker.fail_on = "rm"
        code, text = self.run_approve("--revoke", "1.0")
        self.assertEqual(code, 3)
        self.assertIn("ВНИМАНИЕ", text)
        self.assertEqual(g.read_approved(self.paths.approved), {})

    def test_дано_запись_не_удалось_сбросить_на_диск_тогда_отзыв_и_одобрение_сообщают_о_сбое(self) -> None:
        sha = self.load("1.0")
        self.approve("1.0", sha)
        self.load("2.0")
        with mock.patch.object(g.os, "fsync", side_effect=OSError(5, "Input/output error")):
            for args in (("--revoke", "1.0"), ("2.0",)):
                code, text = self.run_approve(*args)
                self.assertEqual(code, 4, text)
                self.assertIn("СБОЙ", text)
        self.assertEqual(g.read_approved(self.paths.approved), {"1.0": sha})
        self.assertEqual([p.name for p in self.paths.approved.parent.iterdir()], [self.paths.approved.name],
                         "временных файлов не осталось")

    def test_дано_отличие_в_переменной_окружения_тогда_владелец_видит_его_в_отличиях(self) -> None:
        self.deployed("1.0", self.compose("1.0", environment={"MODE": "safe"}))
        self.load("2.0", self.compose("1.0", environment={"MODE": "unsafe"}))
        code, text = self.run_approve("2.0", answer="нет")
        self.assertEqual(code, 1)
        lines = [line.strip() for line in text.splitlines()]
        self.assertTrue(any(line.startswith("-") and '"safe"' in line for line in lines), text)
        self.assertTrue(any(line.startswith("+") and '"unsafe"' in line for line in lines), text)

    def test_дано_невидимые_символы_тогда_показ_владельцу_их_различает(self) -> None:
        shown = [g._shown({"MODE": f"a{ch}b"}) for ch in ("\u2028", "\u2029", "\x7f", "\u200b", "\u0430", "")]
        self.assertEqual(len({tuple(lines) for lines in shown}), len(shown))
        for lines, escape in zip(shown, ("\\u2028", "\\u2029", "\\u007f", "\\u200b", "\\u0430")):
            self.assertEqual(len(lines), 3, "значение не должно разбиваться на строки")
            self.assertIn(escape, lines[1])
            self.assertTrue(all(" " <= ch <= "~" for ch in lines[1]))

    def test_дано_идёт_выкладка_тогда_одобрение_и_отзыв_ждут_её_окончания(self) -> None:
        sha = self.load("1.0")
        self.approve("1.0", sha)
        with self.gate._lock():
            self.assertEqual(self.run_approve("--revoke", "1.0")[0], 2)
            self.assertEqual(self.run_approve("1.0")[0], 2)
        self.assertEqual(g.read_approved(self.paths.approved), {"1.0": sha})

    def test_дано_запуск_не_от_root_или_версия_не_загружена_тогда_отказ(self) -> None:
        self.load("1.0")
        self.assertEqual(self.run_approve("1.0", euid=1000)[0], 1)
        self.assertEqual(self.run_approve("9.9")[0], 2)
        self.assertEqual(g.read_approved(self.paths.approved), {})

    def test_дано_список_без_аргументов_тогда_видно_какая_версия_не_одобрена(self) -> None:
        self.load("1.0")
        code, _ = self.run_approve()
        self.assertEqual(code, 0)
        self.assertIn("НЕ одобрена", self.out.getvalue())


class ApprovalWrites(GateCase):
    run_approve = Approval.run_approve

    def test_дано_замена_списка_не_подтверждена_на_диске_тогда_одобрение_действует_и_об_этом_сказано(self) -> None:
        sha = self.load("1.0")
        self.approve("1.0", sha)
        sha2 = self.load("2.0")
        with mock.patch.object(g, "sync_dir", side_effect=OSError(errno.EIO, "Input/output error")):
            code, text = self.run_approve("2.0")
        self.assertEqual(code, 4, text)
        self.assertIn("одобрена, но запись не подтверждена на диске", text)
        self.assertNotIn("версия 2.0 одобрена\n", text)
        # Список — тот, который хотел владелец; прежние одобрения целы.
        self.assertEqual(g.read_approved(self.paths.approved), {"1.0": sha, "2.0": sha2})

    def test_дано_отзыв_не_подтверждён_на_диске_и_контейнеры_не_удалены_тогда_сказано_об_обоих_сбоях(self) -> None:
        self.deployed("1.0")
        self.docker.fail_on = "rm"
        with mock.patch.object(g, "sync_dir", side_effect=OSError(errno.EIO, "Input/output error")):
            code, text = self.run_approve("--revoke", "1.0")
        self.assertEqual(code, 4, text)
        self.assertIn("удалить не удалось", text)
        self.assertIn("не подтверждена на диске", text)
        self.assertNotIn("контейнеров на сервере нет", text)

    def test_дано_после_отзыва_вернулся_прежний_список_одобренных_тогда_версия_всё_равно_не_запускается(self) -> None:
        self.deployed("1.0")
        before = self.paths.approved.read_bytes()
        code, text = self.run_approve("--revoke", "1.0")
        self.assertEqual(code, 0, text)
        self.assertIn("1.0", g.read_revoked(self.paths.revoked))
        # Авария: замена списка одобренных не пережила перезагрузку, на диске прежний список.
        self.paths.approved.write_bytes(before)
        self.assertEqual(g.read_approved(self.paths.approved).keys(), {"1.0"})
        self.assertEqual(g.effective_approved(self.paths), {})
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 1.0")
        self.docker(self.gate._compose(self.gate.snapshot("1.0")) + ["up", "-d"])
        with self.assertRaises(g.GateError):
            self.gate.boot(wait=False)
        self.assertEqual(self.docker.containers, {}, "контейнеры отозванной версии удаляет проверка")

    def test_дано_сброс_на_диск_не_удаётся_тогда_повтор_отзыва_не_сообщает_об_успехе_пока_он_не_удастся(self) -> None:
        self.deployed("1.0")
        self.paths.revoked.write_text("", encoding="utf-8")       # файл создаёт установка
        failing = mock.patch.object(g, "sync_dir", side_effect=OSError(errno.EIO, "Input/output error"))
        for attempt in (1, 2):
            with failing:
                code, text = self.run_approve("--revoke", "1.0")
            # Во второй попытке обе записи уже видны в файлах, но их сохранность не подтверждена.
            self.assertEqual(code, 4, f"попытка {attempt}: {text}")
            self.assertIn("не подтверждена на диске", text)
        code, text = self.run_approve("--revoke", "1.0")
        self.assertEqual(code, 0, text)

    def test_дано_сброс_файла_отозванных_не_удаётся_тогда_отметка_не_считается_сохранённой(self) -> None:
        self.deployed("1.0")
        self.paths.revoked.write_text("", encoding="utf-8")
        real_fsync = os.fsync

        def fsync(fd: int) -> None:
            if os.readlink(f"/proc/self/fd/{fd}") == str(self.paths.revoked):
                raise OSError(errno.EIO, "Input/output error")
            real_fsync(fd)

        with mock.patch.object(g.os, "fsync", fsync), \
                mock.patch.object(g, "sync_dir", side_effect=OSError(errno.EIO, "Input/output error")):
            first = self.run_approve("--revoke", "1.0")
            second = self.run_approve("--revoke", "1.0")
        self.assertEqual((first[0], second[0]), (4, 4), second[1])

    def test_дано_снятие_отметки_не_подтверждено_тогда_повторное_одобрение_не_сообщает_об_успехе(self) -> None:
        self.deployed("1.0")
        self.assertEqual(self.run_approve("--revoke", "1.0")[0], 0)
        failing = mock.patch.object(g, "sync_dir", side_effect=OSError(errno.EIO, "Input/output error"))
        for attempt in (1, 2):
            with failing:
                code, text = self.run_approve("1.0")
            self.assertEqual(code, 4, f"попытка {attempt}: {text}")
            self.assertIn("не подтверждена на диске", text)
        code, text = self.run_approve("1.0")
        self.assertEqual(code, 0, text)
        self.gate.dispatch("deploy 1.0")

    def test_дано_запись_отметки_об_отзыве_оборвалась_тогда_в_файле_нет_обрывка_и_повтор_чист(self) -> None:
        self.deployed("1.0")
        self.paths.revoked.write_text("0.9\n", encoding="utf-8")
        real = g.write_all
        state = {"left": 1}

        def torn(fd: int, data: bytes) -> None:
            if data == b"0.9\n1.0\n" and state["left"]:
                state["left"] -= 1
                os.write(fd, data[:5])                    # место кончилось посреди строки
                raise OSError(errno.ENOSPC, "No space left on device")
            real(fd, data)

        with mock.patch.object(g, "write_all", torn), \
                mock.patch.object(g, "sync_dir", side_effect=OSError(errno.EIO, "Input/output error")):
            code, text = self.run_approve("--revoke", "1.0")
        self.assertEqual(code, 4, text)
        self.assertEqual(self.paths.revoked.read_text(encoding="utf-8"), "0.9\n", "прежний файл цел, обрывка нет")
        code, text = self.run_approve("--revoke", "1.0")
        self.assertEqual(code, 0, text)
        self.assertEqual(g.read_revoked(self.paths.revoked), {"0.9", "1.0"})

    def test_дано_в_списке_отозванных_остался_обрывок_строки_тогда_отзыв_всё_равно_читается(self) -> None:
        self.deployed("1.0")
        self.paths.revoked.write_text("0.9\n1.", encoding="utf-8")     # хвост от прежней оборванной записи
        code, text = self.run_approve("--revoke", "1.0")
        self.assertEqual(code, 0, text)
        self.assertIn("1.0", g.read_revoked(self.paths.revoked))
        self.assertTrue(self.paths.revoked.read_text(encoding="utf-8").endswith("\n"))
        self.assertEqual(g.effective_approved(self.paths), {})

    def test_дано_отзыв_при_неподтверждённой_операции_Docker_тогда_очистка_не_объявляется_полной(self) -> None:
        self.deployed("1.0")
        self.gate._write_unsettled("up 1.0", int(time.time()) + 600, strict=True)   # клиент не дождался Docker
        code, text = self.run_approve("--revoke", "1.0")
        self.assertEqual(code, 3, text)
        self.assertIn("не подтверждена", text)
        self.assertNotIn("контейнеров на сервере нет", text)
        self.assertEqual(g.effective_approved(self.paths), {}, "сам отзыв записан")

    def test_дано_отозванную_версию_одобрили_снова_тогда_отметка_снята_и_версия_запускается(self) -> None:
        self.deployed("1.0")
        self.assertEqual(self.run_approve("--revoke", "1.0")[0], 0)
        self.approve("1.0", self.gate.snapshot("1.0").sha)        # строка в списке без снятия отметки
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 1.0")
        code, text = self.run_approve("1.0")
        self.assertEqual(code, 0, text)
        self.assertEqual(g.read_revoked(self.paths.revoked), set())
        self.gate.dispatch("deploy 1.0")

    def test_дано_список_отозванных_нечитаем_тогда_ничего_не_считается_одобренным(self) -> None:
        self.deployed("1.0")
        self.paths.revoked.mkdir()
        self.assertEqual(g.effective_approved(self.paths), {})
        with self.assertRaises(g.GateError):
            g.effective_approved(self.paths, strict=True)
        with self.assertRaises(g.GateError):
            self.gate.dispatch("restart core")
        before = dict(self.docker.containers)
        with self.assertRaises(g.GateError):
            self.gate.boot(wait=False)
        self.assertEqual(self.docker.containers, before, "при нечитаемом списке проверка ничего не удаляет")

    def test_дано_отзыв_не_записан_ни_в_один_файл_тогда_команда_говорит_что_одобрение_действует(self) -> None:
        self.deployed("1.0")
        self.paths.revoked.mkdir()
        real = self.root / "approved-copy"
        real.write_bytes(self.paths.approved.read_bytes())
        self.paths.approved.unlink()
        self.paths.approved.symlink_to(real)
        code, text = self.run_approve("--revoke", "1.0")
        self.assertEqual(code, 4, text)
        self.assertIn("ДЕЙСТВУЕТ", text)
        self.assertIn("core", self.docker.containers, "службы не тронуты: отзыв не состоялся")

    def test_дано_запись_отзыва_не_подтверждена_на_диске_тогда_версия_всё_равно_остановлена(self) -> None:
        self.deployed("1.0")
        with mock.patch.object(g, "sync_dir", side_effect=OSError(errno.EIO, "Input/output error")):
            code, text = self.run_approve("--revoke", "1.0")
        self.assertEqual(code, 4, text)
        self.assertIn("не подтверждена на диске", text)
        self.assertEqual(g.read_approved(self.paths.approved), {})
        self.assertEqual(self.docker.containers, {})

    def test_дано_список_одобренных_нечитаем_тогда_запись_не_стирает_остальные_одобрения(self) -> None:
        sha = self.load("1.0")
        self.approve("1.0", sha)
        self.load("2.0")
        real = self.root / "approved-copy"
        real.write_bytes(self.paths.approved.read_bytes())
        self.paths.approved.unlink()
        self.paths.approved.symlink_to(real)
        for args in (("2.0",), ("--revoke", "1.0")):
            code, text = self.run_approve(*args)
            self.assertEqual(code, 4, text)
        self.assertTrue(self.paths.approved.is_symlink())
        self.assertEqual(real.read_text(encoding="utf-8").split()[:2], ["1.0", sha])


class SessionLimit(GateCase):
    def tree(self, cgroup: str, limit: str | None = "256", used: str = "7") -> tuple[Path, Path]:
        proc = self.root / "cgroup"
        proc.write_text(cgroup, encoding="ascii")
        base = self.root / "sys" / "user.slice" / "user-999.slice"
        base.mkdir(parents=True, exist_ok=True)
        if limit is not None:
            (base / "pids.max").write_text(limit + "\n", encoding="ascii")
            (base / "pids.current").write_text(used + "\n", encoding="ascii")
            (base / "pids.events").write_text("max 3\n", encoding="ascii")
        return proc, self.root / "sys"

    def test_дано_сеанс_в_группе_учётной_записи_тогда_status_показывает_предел_и_занятое(self) -> None:
        proc, sys_root = self.tree("0::/user.slice/user-999.slice/session-12.scope\n")
        self.assertEqual(g.session_limit("999", proc, sys_root),
                         "соединения агента: занято 7 из 256 процессов и потоков, "
                         "отказов по пределу 3 (группа user-999.slice)")

    def test_дано_сеанс_вне_группы_или_предел_не_задан_тогда_об_этом_сказано(self) -> None:
        proc, sys_root = self.tree("0::/system.slice/ssh.service\n")
        self.assertIn("ПРЕДЕЛ НЕ ДЕЙСТВУЕТ", g.session_limit("999", proc, sys_root))
        proc, sys_root = self.tree("0::/user.slice/user-1000.slice/session-3.scope\n")
        self.assertIn("ПРЕДЕЛ НЕ ДЕЙСТВУЕТ", g.session_limit("999", proc, sys_root))
        proc, sys_root = self.tree("0::/user.slice/user-999.slice/session-12.scope\n", limit="max")
        self.assertIn("ПРЕДЕЛ НЕ ЗАДАН", g.session_limit("999", proc, sys_root))
        proc, sys_root = self.tree("0::/user.slice/user-999.slice/session-12.scope\n", limit=None)
        (sys_root / "user.slice" / "user-999.slice" / "pids.max").unlink(missing_ok=True)
        self.assertIn("определить не удалось", g.session_limit("999", proc, sys_root))
        self.assertIn("ПРЕДЕЛ НЕ ДЕЙСТВУЕТ", g.session_limit("abc", proc, sys_root))

    def test_дано_команда_не_через_sudo_тогда_status_о_пределе_молчит(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("SUDO_UID", None)
            self.gate.dispatch("status")
        self.assertNotIn("соединения агента", self.out.getvalue())
        with mock.patch.dict(os.environ, {"SUDO_UID": "999"}):
            self.gate.dispatch("status")
        self.assertIn("соединения агента", self.out.getvalue())


class AccessClosed(GateCase):
    def run_gate(self, command: str) -> tuple[int, str]:
        err = io.StringIO()
        with mock.patch.dict(os.environ, {"SSH_ORIGINAL_COMMAND": command}), \
                mock.patch.object(g, "Gate", lambda _p: self.gate), \
                contextlib.redirect_stderr(err):
            return g.main_gate(self.paths), err.getvalue()

    def test_дано_доступ_закрыт_владельцем_тогда_ограничитель_не_принимает_команд(self) -> None:
        self.deployed("1.0")
        self.assertEqual(self.run_gate("status")[0], 0)
        self.paths.closed.write_text("", encoding="utf-8")
        self.docker.calls.clear()
        for command in ("status", "help", "restart core", "deploy 1.0"):
            code, text = self.run_gate(command)
            self.assertEqual(code, 2)
            self.assertIn("доступ агента закрыт", text)
        self.assertEqual(self.docker.calls, [])
        records = (self.paths.log_dir / "gate.log").read_text(encoding="utf-8").splitlines()
        self.assertEqual(json.loads(records[-1])["command"], "deploy 1.0")

    def test_дано_команда_выполняется_тогда_отзыв_доступа_ждёт_её_окончания(self) -> None:
        seen = []

        class Probe:
            def dispatch(_self, _command):
                fd = os.open(self.paths.access_lock, os.O_RDONLY)
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    seen.append("исключительная блокировка получена")
                except OSError:
                    seen.append("занято")
                finally:
                    os.close(fd)

        with mock.patch.dict(os.environ, {"SSH_ORIGINAL_COMMAND": "status"}), \
                mock.patch.object(g, "Gate", lambda _p: Probe()):
            self.assertEqual(g.main_gate(self.paths), 0)
        self.assertEqual(seen, ["занято"], "пока команда идёт, отзыв доступа не может быть подтверждён")

    def test_дано_отзыв_доступа_начат_раньше_команды_тогда_команда_ждёт_и_получает_отказ(self) -> None:
        self.deployed("1.0")
        self.paths.state.mkdir(parents=True, exist_ok=True)
        fd = os.open(self.paths.access_lock, os.O_RDONLY | os.O_CREAT, 0o600)
        fcntl.flock(fd, fcntl.LOCK_EX)              # отзыв держит блокировку…
        self.docker.calls.clear()
        result = []
        thread = threading.Thread(target=lambda: result.append(self.run_gate("restart core")))
        thread.start()
        thread.join(0.5)
        self.assertTrue(thread.is_alive(), "команда не должна начаться, пока идёт отзыв")
        self.paths.closed.write_text("", encoding="utf-8")   # …и закрыл допуск до её освобождения
        os.close(fd)
        thread.join(5)
        self.assertEqual(result[0][0], 2)
        self.assertIn("доступ агента закрыт", result[0][1])
        self.assertEqual(self.docker.calls, [])


class ConfigAndApproved(unittest.TestCase):
    def test_дано_неизвестный_ключ_или_плохое_значение_тогда_настройки_отклонены(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            conf = Path(d) / "gate.conf"
            for text in ("SHELL=/bin/sh\n", "DATA_DIR=relative/path\n", "DATA_DIR=/etc\n", "DATA_DIR=/\n",
                         "DATA_DIR=//etc\n", "DATA_DIR=/srv/x/../../etc\n", "DATA_DIR=/srv//x\n",
                         "DATA_DIR=/srv/x/\n", "MAX_LOADED_VERSIONS=-5\n", "PROJECT=a b\n", "LOGS_SERVICES=core\n",
                         "DATA_MOUNT=none\n", "DATA_MOUNT=mnt\n", "просто текст\n", "IMAGE_PREFIXES=\n",
                         "LOG_MAX_SIZE=10g\n", "LOG_MAX_FILE=0\n", "LOG_MAX_FILE=100\n", "READ_MIN_INTERVAL_SECONDS=x\n",
                         "HEAL_INTERVAL_SECONDS=0\n", "BOOT_PASS_SECONDS=60\n", "COMMAND_LOCK_WAIT_SECONDS=30\n",
                         "BOOT_UP_SECONDS=30\n", "STOP_RESERVE_SECONDS=40\n", "UNSETTLED_HOLD_SECONDS=100\n",
                         "IMAGE_PREFIXES=ghcr.io/zorgoalex\n", "IMAGE_PREFIXES=../x/\n",
                         "IMAGE_PREFIXES=localregistry/\n", "IMAGE_PREFIXES=library/\n",
                         "DATA_DIR=/srv/erp-prod/data\nDATA_MOUNT=/mnt/data\n"):
                conf.write_text(text, encoding="utf-8")
                with self.subTest(text=text), self.assertRaises(g.GateError):
                    g.load_config(conf)

    def test_дано_корректные_настройки_тогда_они_прочитаны(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            conf = Path(d) / "gate.conf"
            conf.write_text("# c\nPROJECT=erp-prod\nDATA_MOUNT=/mnt/data\nDATA_DIR=/mnt/data/erp-prod\n"
                            "IMAGE_PREFIXES=ghcr.io/zorgoalex/ docker.io/library/ registry.example.com:5000/\n"
                            "MAX_LOADED_VERSIONS=4\n", encoding="utf-8")
            cfg = g.load_config(conf)
            self.assertEqual((cfg.data_dir, cfg.data_mount, cfg.max_loaded_versions),
                             ("/mnt/data/erp-prod", "/mnt/data", 4))
            self.assertEqual(cfg.image_prefixes,
                             ("ghcr.io/zorgoalex/", "docker.io/library/", "registry.example.com:5000/"))

    def test_дано_мусор_в_списке_одобренных_тогда_он_пропущен(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "approved"
            f.write_text("# комментарий\n1.0 " + "a" * 64 + " когда кто\n2.0 короткая\n../x " + "b" * 64 + "\n",
                         encoding="utf-8")
            self.assertEqual(g.read_approved(f), {"1.0": "a" * 64})


if __name__ == "__main__":
    unittest.main()


COMMIT = "0123456789abcdef0123456789abcdef01234567"


class ExternalNetworks(GateCase):
    """Сети вне проекта: только из списка владельца, существующие, и контейнер подключён ровно к ним."""

    def setUp(self) -> None:
        super().setUp()
        self.cfg.external_networks = ("erp_back", "erp_edge")
        self.docker.networks = {"erp_back", "erp_edge"}

    def net_compose(self, version: str = "1.0", networks: dict | None = None, attach=("back",)) -> dict:
        doc = self.compose(version, networks=list(attach))
        doc["networks"] = networks if networks is not None else {"back": {"external": True, "name": "erp_back"}}
        return doc

    def problems(self, doc: dict) -> list[str]:
        return g.validate_compose(doc, str(self.data), str(self.paths.env_file), PREFIXES, self.cfg.external_networks)

    def test_дано_сеть_из_списка_тогда_описание_принято_и_версия_работает(self) -> None:
        self.assertEqual(self.problems(self.net_compose()), [])
        self.deployed("1.0", self.net_compose())
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))
        self.assertEqual(set(self.docker.containers["core"]["networks"]), {"erp_back"})

    def test_дано_посторонний_контейнер_с_именем_службы_тогда_выкладка_отклонена_до_изменений(self) -> None:
        self.deployed("1.0", self.net_compose())
        self.approve("2.0", self.load("2.0", self.net_compose("2.0")))
        self.docker.foreign = [("erp_test-core-1", "erp_test", "erp_back", "core")]
        self.docker.calls.clear()
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("deploy 2.0")
        self.assertIn("erp_test-core-1 (служба core, сеть erp_back)", str(ctx.exception))
        self.assertFalse(self.docker.ran("up"))
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))
        # повторная выкладка рабочей версии отклоняется так же
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 1.0")
        self.assertFalse(self.docker.ran("up"))
        # контейнер убран — выкладка проходит
        self.docker.foreign = []
        self.gate.dispatch("deploy 2.0")
        self.assertEqual(self.st(), ("2.0", "2.0", "1.0", "ok"))

    def test_дано_контейнер_своего_проекта_или_другой_службы_или_сети_тогда_он_не_посторонний(self) -> None:
        self.docker.foreign = [("erp-prod-core-1", self.cfg.project, "erp_back", "core"),
                               ("erp_test-other-1", "erp_test", "erp_back", "other"),
                               ("erp_test-core-1", "erp_test", "erp_edge", "core")]
        self.deployed("1.0", self.net_compose())
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))

    def test_дано_посторонний_контейнер_тогда_status_предупреждает_а_возврат_и_таймер_работают(self) -> None:
        self.deployed("1.0", self.net_compose())
        self.deployed("2.0", self.net_compose("2.0"))
        self.docker.foreign = [("erp_test-core-1", "erp_test", "erp_back", "core"), ("плохое имя", "x", "erp_back", "core")]
        self.out.truncate(0)
        self.gate.dispatch("status")
        text = self.out.getvalue()
        self.assertIn("ВНИМАНИЕ: имя службы в общей сети занято посторонним контейнером", text)
        self.assertIn("erp_test-core-1 (служба core, сеть erp_back)", text)
        self.assertNotIn("плохое имя", text)
        self.gate.boot()                        # таймер продукт не останавливает
        self.gate.dispatch("rollback")          # и возврат прежней версии не запрещён
        self.assertEqual(self.st()[0], "1.0")

    def test_дано_опрос_сети_не_удался_тогда_выкладка_отклонена_а_status_говорит_что_не_проверено(self) -> None:
        self.deployed("1.0", self.net_compose())
        self.approve("2.0", self.load("2.0", self.net_compose("2.0")))
        self.docker.foreign_fails = True
        self.docker.calls.clear()
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 2.0")
        self.assertFalse(self.docker.ran("up"))
        self.out.truncate(0)
        self.gate.dispatch("status")
        self.assertIn("посторонние контейнеры: не проверено", self.out.getvalue())

    def test_дано_сеть_не_из_списка_тогда_описание_отклонено(self) -> None:
        doc = self.net_compose(networks={"back": {"external": True, "name": "bridge"}})
        self.assertTrue(any("EXTERNAL_NETWORKS" in p for p in self.problems(doc)))
        with self.assertRaises(g.GateError):
            self.load("1.0", doc)
        self.assertEqual(self.docker.calls, [])

    def test_дано_список_пуст_тогда_любая_внешняя_сеть_отклонена(self) -> None:
        self.assertTrue(g.validate_compose(self.net_compose(), str(self.data), str(self.paths.env_file), PREFIXES))

    def test_дано_внешняя_сеть_с_лишними_полями_тогда_отклонено(self) -> None:
        for ndef in ({"external": True, "name": "erp_back", "internal": True},
                     {"external": True}, {"external": False, "name": "erp_back"},
                     {"external": "true", "name": "erp_back"}, {"external": True, "name": ["erp_back"]},
                     {"external": True, "name": "erp_back", "driver": "host"}):
            with self.subTest(ndef=ndef):
                self.assertTrue(self.problems(self.net_compose(networks={"back": ndef})))

    def test_дано_одна_внешняя_сеть_под_двумя_именами_тогда_отклонено(self) -> None:
        doc = self.net_compose(networks={"a": {"external": True, "name": "erp_back"},
                                         "b": {"external": True, "name": "erp_back"}}, attach=("a", "b"))
        self.assertTrue(any("дважды" in p for p in self.problems(doc)))

    def test_дано_сети_нет_на_сервере_тогда_отказ_до_запуска_и_рабочая_версия_цела(self) -> None:
        self.deployed("1.0")
        self.docker.networks = {"erp_edge"}
        self.approve("2.0", self.load("2.0", self.net_compose("2.0")))
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("deploy 2.0")
        self.assertIn("erp_back", str(ctx.exception))
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))
        self.assertEqual(self.docker.version_of(), "1.0")

    def test_дано_контейнер_в_лишней_сети_тогда_сверка_видит_расхождение(self) -> None:
        self.deployed("1.0", self.net_compose())
        self.docker.containers["core"]["networks"]["bridge"] = {}
        self.assertTrue(any("сети контейнера" in p for p in self.gate.service_problems(self.gate.snapshot("1.0"))))

    def test_дано_служба_без_сетей_тогда_ожидается_сеть_проекта_по_умолчанию(self) -> None:
        self.deployed("1.0")
        self.assertEqual(set(self.docker.containers["core"]["networks"]), {"erp-prod_default"})
        self.assertEqual(self.gate.service_problems(self.gate.snapshot("1.0")), [])

    def test_дано_настройки_с_неверным_именем_сети_тогда_ошибка_настроек(self) -> None:
        conf = self.root / "gate.conf"
        for bad in ("EXTERNAL_NETWORKS=a b a", "EXTERNAL_NETWORKS=../x", "REQUIRE_IMAGE_REVISION=yes",
                    "NO_RECREATE_WINDOWS_UTC=25:00-26:00", "NO_RECREATE_WINDOWS_UTC=10:00-10:00",
                    "SWITCH_BUDGET_SECONDS=100"):
            conf.write_text(bad + "\n", encoding="utf-8")
            with self.subTest(bad=bad), self.assertRaises(g.GateError):
                g.load_config(conf)
        conf.write_text("EXTERNAL_NETWORKS=erp_back erp_edge\nREQUIRE_IMAGE_REVISION=1\n"
                        "NO_RECREATE_WINDOWS_UTC=00:00-00:06 23:35-00:20\nSWITCH_BUDGET_SECONDS=300\n", encoding="utf-8")
        cfg = g.load_config(conf)
        self.assertEqual((cfg.external_networks, cfg.require_image_revision, cfg.no_recreate_windows),
                         (("erp_back", "erp_edge"), True, ((0, 6), (1415, 20))))

    def test_дано_окно_каждого_часа_тогда_оно_разворачивается_на_сутки(self) -> None:
        conf = self.root / "gate.conf"
        for bad in ("NO_RECREATE_WINDOWS_UTC=*:10-*:10", "NO_RECREATE_WINDOWS_UTC=*:60-*:05",
                    "NO_RECREATE_WINDOWS_UTC=*:00-00:06", "NO_RECREATE_WINDOWS_UTC=*:0-*:6"):
            conf.write_text(bad + "\n", encoding="utf-8")
            with self.subTest(bad=bad), self.assertRaises(g.GateError):
                g.load_config(conf)
        conf.write_text("NO_RECREATE_WINDOWS_UTC=*:50-*:56 20:45-21:30 *:58-*:03\n", encoding="utf-8")
        windows = g.load_config(conf).no_recreate_windows
        self.assertEqual(len(windows), 49)
        self.assertEqual(windows[0], (50, 56))
        self.assertEqual(windows[23], (23 * 60 + 50, 23 * 60 + 56))
        self.assertEqual(windows[24], (1245, 1290))
        self.assertEqual(windows[25], (58, 63))                 # переход через границу часа
        self.assertEqual(windows[48], (23 * 60 + 58, 3))        # и через полночь


class ImageRevision(GateCase):
    def setUp(self) -> None:
        super().setUp()
        self.cfg.require_image_revision = True

    def release(self, version: str, compose: dict | None = None) -> bytes:
        return json.dumps({"version": version, "commit": getattr(self, "commit", COMMIT),
                           "created": "2026-11-29T00:00:00Z",
                           "compose": compose if compose is not None else self.compose(version)}).encode()

    def test_дано_метка_совпадает_с_commit_тогда_версия_запущена(self) -> None:
        self.docker.image_labels[IMG["1.0"]] = json.dumps({g.REVISION_LABEL: COMMIT})
        self.deployed("1.0")
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))

    def test_дано_метка_другая_или_её_нет_тогда_отказ_до_запуска(self) -> None:
        for labels in (json.dumps({g.REVISION_LABEL: "f" * 40}), "null", "{}", "not json"):
            with self.subTest(labels=labels):
                self.docker.image_labels[IMG["1.0"]] = labels
                version = f"1.{len(self.gate.used_versions())}"
                self.approve(version, self.load(version, self.compose("1.0")))
                with self.assertRaises(g.GateError):
                    self.gate.dispatch(f"deploy {version}")
                self.assertFalse(self.docker.ran("up"))
                self.assertEqual(self.st()[1], "")

    def test_дано_commit_короткий_тогда_отказ(self) -> None:
        self.commit = "abc1234"
        self.docker.image_labels[IMG["1.0"]] = json.dumps({g.REVISION_LABEL: "abc1234"})
        self.approve("1.0", self.load("1.0"))
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("deploy 1.0")
        self.assertIn("40", str(ctx.exception))
        self.assertFalse(self.docker.ran("up"))


class PullCommand(GateCase):
    def test_дано_одобренная_версия_тогда_образы_скачаны_а_службы_и_состояние_не_менялись(self) -> None:
        self.deployed("1.0")
        self.approve("2.0", self.load("2.0"))
        before = (self.st(), dict(self.docker.containers))
        self.gate.dispatch("pull 2.0")
        self.assertTrue(self.docker.ran("docker", "pull", IMG["2.0"]))
        self.assertEqual((self.st(), dict(self.docker.containers)), before)
        self.assertIn("службы не менялись", self.out.getvalue())

    def test_дано_версия_не_одобрена_тогда_ничего_не_скачивается(self) -> None:
        self.load("1.0")
        with self.assertRaises(g.GateError):
            self.gate.dispatch("pull 1.0")
        self.assertEqual(self.docker.calls, [])

    def test_дано_образы_скачаны_и_реестр_недоступен_тогда_выкладка_и_возврат_идут_без_реестра(self) -> None:
        self.deployed("1.0")
        self.approve("2.0", self.load("2.0"))
        self.gate.dispatch("pull 2.0")
        self.docker.fail_on = "pull"            # реестр недоступен: любое обращение к нему — сбой
        pulls = self.docker.count("pull")
        self.gate.dispatch("deploy 2.0")
        self.gate.dispatch("rollback")
        self.assertEqual(self.st(), ("1.0", "1.0", "2.0", "ok"))
        self.assertEqual(self.docker.count("pull"), pulls, "повторных обращений к реестру быть не должно")

    def test_дано_образа_нет_и_реестр_недоступен_тогда_отказ_до_запуска(self) -> None:
        self.deployed("1.0")
        self.approve("2.0", self.load("2.0"))
        self.docker.fail_on = "pull"
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 2.0")
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))


class RecreateWindows(GateCase):
    """Окна без пересоздания служб проверяет сервер, под блокировкой, после скачивания образов."""

    def setUp(self) -> None:
        super().setUp()
        self.cfg.no_recreate_windows = ((13 * 60, 13 * 60 + 6), (1415, 20))
        self.cfg.switch_budget_seconds = 300

    def at(self, hhmmss: str) -> None:
        h, m, sec = (int(x) for x in hhmmss.split(":"))
        self.now = 1764892800.0 + h * 3600 + m * 60 + sec      # 2026-12-05 00:00:00 UTC + время

    def test_дано_до_окна_больше_срока_тогда_выкладка_идёт_с_ограниченным_запуском(self) -> None:
        self.at("12:54:59")
        self.deployed("1.0")
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))
        ups = [t for c, t in zip(self.docker.calls, self.docker.timeouts) if "up" in c]
        self.assertEqual(ups, [298])        # срок переключения минус ожидание здоровья (в тестах 0) и запас

    def test_дано_до_окна_меньше_срока_или_идёт_окно_тогда_отказ_без_изменений(self) -> None:
        self.at("12:00:00")
        self.deployed("1.0")
        self.approve("2.0", self.load("2.0"))
        for moment in ("12:55:01", "13:00:00", "13:05:59", "23:31:00", "23:50:00", "00:10:00"):
            with self.subTest(moment=moment):
                self.at(moment)
                self.docker.calls.clear()
                for command in ("deploy 2.0", "rollback", "restart core"):
                    with self.assertRaises(g.GateError):
                        self.gate.dispatch(command)
                self.assertFalse(self.docker.ran("up") or self.docker.ran("stop") or self.docker.ran("down"))
                self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))
                self.assertEqual(self.docker.version_of(), "1.0")

    def test_дано_окна_каждого_часа_тогда_выкладка_идёт_только_между_ними(self) -> None:
        conf = self.root / "gate.conf"
        conf.write_text("NO_RECREATE_WINDOWS_UTC=*:00-*:06 *:50-*:56\n", encoding="utf-8")
        self.cfg.no_recreate_windows = g.load_config(conf).no_recreate_windows
        self.at("03:10:00")
        self.deployed("1.0")
        self.approve("2.0", self.load("2.0"))
        # в окне, перед окном ближе срока переключения и в четырёх минутах между двумя окнами
        for moment in ("03:45:01", "03:52:00", "03:57:00", "04:03:00", "23:58:00", "00:05:59"):
            with self.subTest(moment=moment):
                self.at(moment)
                self.docker.calls.clear()
                with self.assertRaises(g.GateError):
                    self.gate.dispatch("deploy 2.0")
                self.assertFalse(self.docker.ran("up"))
                self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))
        self.at("04:06:00")
        self.gate.dispatch("deploy 2.0")
        self.assertEqual(self.st(), ("2.0", "2.0", "1.0", "ok"))

    def test_дано_окно_закончилось_тогда_выкладка_идёт(self) -> None:
        self.at("12:00:00")
        self.deployed("1.0")
        self.at("13:06:00")
        self.deployed("2.0")
        self.assertEqual(self.st(), ("2.0", "2.0", "1.0", "ok"))

    def test_дано_скачивание_затянулось_до_окна_тогда_отказ_после_скачивания_и_рабочая_версия_цела(self) -> None:
        self.at("12:00:00")
        self.deployed("1.0")
        self.approve("2.0", self.load("2.0"))
        self.docker.on_pull = lambda: self.at("12:58:00")
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 2.0")
        self.assertTrue(self.docker.ran("docker", "pull", IMG["2.0"]))
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))
        self.assertEqual(self.docker.version_of(), "1.0")

    def test_дано_новая_версия_не_заработала_в_преддверии_окна_тогда_рабочая_всё_равно_возвращена(self) -> None:
        self.at("12:00:00")
        self.deployed("1.0")
        self.approve("2.0", self.load("2.0"))
        self.docker.fail_up_for = {"2.0"}
        self.docker.on_start = lambda: self.at("12:59:30")
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("deploy 2.0")
        self.assertIn("возвращена рабочая версия 1.0", str(ctx.exception))
        self.assertEqual(self.docker.version_of(), "1.0")

    def apply(self, *args: str, answer: str = "да") -> tuple[int, str]:
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
            code = g.main_apply(list(args), self.paths, ask=lambda _q: answer, euid=lambda: 0,
                                gate_factory=lambda _p: self.gate)
        return code, buf.getvalue()

    def test_дано_владелец_применяет_настройки_тогда_рабочая_версия_выложена_повторно(self) -> None:
        self.at("12:00:00")
        self.deployed("1.0")
        self.docker.calls.clear()
        code, text = self.apply()
        self.assertEqual(code, 0, text)
        self.assertTrue(self.docker.ran("up"))
        self.assertEqual(self.st(), ("1.0", "1.0", "", "ok"))
        self.assertEqual(self.gate.state()["op_kind"], "redeploy")
        self.assertIn("(владелец) apply", (self.paths.log_dir / "gate.log").read_text(encoding="utf-8"))

    def test_дано_окно_тогда_применение_ждёт_а_с_ключом_и_подтверждением_проходит(self) -> None:
        self.at("12:00:00")
        self.deployed("1.0")
        self.at("13:02:00")
        self.docker.calls.clear()
        code, text = self.apply()
        self.assertEqual(code, 2, text)
        self.assertIn("окно без пересоздания", text)
        self.assertFalse(self.docker.ran("up"))
        code, text = self.apply("--ignore-windows", answer="нет")
        self.assertEqual(code, 1, text)
        self.assertFalse(self.docker.ran("up"))
        code, text = self.apply("--ignore-windows", answer=" YES ")
        self.assertEqual(code, 0, text)
        self.assertTrue(self.docker.ran("up"))
        self.assertIn("--ignore-windows", (self.paths.log_dir / "gate.log").read_text(encoding="utf-8"))
        # обход окна — только у этой команды: выкладка агента в то же время отклоняется
        self.gate.ignore_windows = False
        with self.assertRaises(g.GateError):
            self.gate.dispatch("deploy 1.0")

    def test_дано_не_root_неверный_вызов_нет_рабочей_версии_или_пауза_тогда_ничего_не_меняется(self) -> None:
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            self.assertEqual(g.main_apply([], self.paths, euid=lambda: 1000, gate_factory=lambda _p: self.gate), 1)
        for bad in (["1.0"], ["--ignore-windows", "x"], ["--force"]):
            self.assertEqual(self.apply(*bad)[0], 1)
        self.at("12:00:00")
        code, text = self.apply()
        self.assertEqual(code, 2, text)                    # рабочей версии ещё нет
        self.deployed("1.0")
        self.paths.hold.write_text("работы\n", encoding="utf-8")
        self.docker.calls.clear()
        code, text = self.apply("--ignore-windows")
        self.assertEqual(code, 2, text)
        self.assertIn("приостановлены", text)
        self.assertFalse(self.docker.ran("up"))

    def test_дано_окна_не_заданы_тогда_поведение_прежнее(self) -> None:
        self.cfg.no_recreate_windows = ()
        self.at("13:01:00")
        self.deployed("1.0")
        ups = [t for c, t in zip(self.docker.calls, self.docker.timeouts) if "up" in c]
        self.assertEqual(ups, [g.UP_LIMIT_SECONDS])


class SwitchBudget(GateCase):
    """Все вызовы Docker одной команды агента укладываются в общий срок переключения."""

    def setUp(self) -> None:
        super().setUp()
        self.cfg.no_recreate_windows = ((13 * 60, 13 * 60 + 6),)
        self.cfg.switch_budget_seconds = 300

    def at(self, hhmmss: str) -> None:
        h, m, sec = (int(x) for x in hhmmss.split(":"))
        self.now = 1764892800.0 + h * 3600 + m * 60 + sec

    def changing_after(self, moment: float) -> list[list[str]]:
        return [c for c, started in zip(self.docker.calls, self.started)
                if started >= moment and any(w in c for w in ("up", "start", "stop"))]

    def track(self) -> None:
        self.started: list[float] = []
        inner = self.docker.__call__

        def call(argv, **kwargs):
            self.started.append(self.now)
            return inner(argv, **kwargs)
        self.gate._runner = call

    def test_дано_медленная_остановка_тогда_запуск_получает_остаток_срока_а_не_новый(self) -> None:
        self.at("12:00:00")
        self.deployed("1.0")
        self.at("12:54:59")
        self.docker.slow = {"stop": 290}
        self.docker.calls.clear(); self.docker.timeouts.clear()
        self.gate.dispatch("restart core")
        limits = {c[c.index("core") - 1]: t for c, t in zip(self.docker.calls, self.docker.timeouts)
                  if "core" in c and ("stop" in c or "start" in c)}
        self.assertEqual(limits, {"stop": 298, "start": 8})

    def test_дано_проверка_за_дробную_долю_секунды_до_срока_тогда_отказ(self) -> None:
        self.at("12:00:00")
        self.deployed("1.0")
        self.at("12:55:00")
        self.now += 0.9                     # до окна 299,1 с — меньше срока переключения
        self.docker.calls.clear()
        with self.assertRaises(g.GateError):
            self.gate.dispatch("restart core")
        self.assertFalse(self.docker.ran("stop") or self.docker.ran("start"))

    def test_дано_остановка_заняла_почти_весь_срок_тогда_запуск_в_окне_не_начинается(self) -> None:
        self.at("12:00:00")
        self.deployed("1.0")
        self.at("12:54:59")
        self.now += 0.9                     # до окна 300,1 с: команда разрешена
        self.track()
        self.docker.slow = {"stop": 299.2}
        with self.assertRaises(g.GateError):
            self.gate.dispatch("restart core")
        window = 1764892800.0 + 13 * 3600
        self.assertEqual(self.changing_after(window), [])
        self.assertTrue(all(started + (limit or 0) <= window for started, limit, call
                            in zip(self.started, self.docker.timeouts[-len(self.started):], self.docker.calls[-len(self.started):])
                            if any(w in call for w in ("up", "start", "stop"))))

    def test_дано_остановка_исчерпала_срок_тогда_ни_один_вызов_не_начат_в_окне(self) -> None:
        self.at("12:00:00")
        self.deployed("1.0")
        self.at("12:54:59")
        self.track()
        self.docker.slow = {"stop": 400}
        with self.assertRaises(g.GateError):
            self.gate.dispatch("restart core")
        window = 1764892800.0 + 13 * 3600
        self.assertEqual(self.changing_after(window), [])

    def test_дано_медленный_запуск_новой_версии_тогда_срок_общий_и_рабочая_возвращена(self) -> None:
        self.at("12:00:00")
        self.deployed("1.0")
        self.approve("2.0", self.load("2.0"))
        self.gate.dispatch("pull 2.0")
        self.at("12:54:00")
        self.docker.slow = {"up": 500}
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("deploy 2.0")
        self.docker.slow = {}
        self.assertIn("2.0 не заработала", str(ctx.exception))
        self.assertEqual(self.st()[1], "1.0")

    def test_дано_срок_исчерпан_при_выкладке_тогда_возврат_рабочей_версии_сроком_не_ограничен(self) -> None:
        self.at("12:00:00")
        self.deployed("1.0")
        self.approve("2.0", self.load("2.0"))
        self.at("12:54:00")
        self.docker.fail_up_for = {"2.0"}
        self.docker.on_start = lambda: self.advance(400)
        with self.assertRaises(g.GateError) as ctx:
            self.gate.dispatch("deploy 2.0")
        self.assertIn("возвращена рабочая версия 1.0", str(ctx.exception))
        self.assertEqual(self.docker.version_of(), "1.0")
        self.assertIsNone(self.gate._switch_until)
