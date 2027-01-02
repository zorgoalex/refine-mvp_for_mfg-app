"""Тесты backend_settings.py: источник, файл окружения, маршрут Traefik, сверка."""
import io
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

import backend_settings as bs  # noqa: E402

SECRET = "s3cr$et-значение"

LABELS = {
    "traefik.enable": "true",
    "traefik.docker.network": "erp_edge",
    "traefik.http.routers.backend.rule": "Host(`api.example.test`)",
    "traefik.http.routers.backend.entrypoints": "websecure",
    "traefik.http.routers.backend.tls.certresolver": "letsencrypt",
    "traefik.http.routers.backend.service": "backend",
    "traefik.http.routers.backend.middlewares": "backend-strip-onec-headers",
    "traefik.http.middlewares.backend-strip-onec-headers.headers.customrequestheaders.X-Onec-Ingress-Auth": "",
    "traefik.http.middlewares.backend-strip-onec-headers.headers.customrequestheaders.X-Forwarded-Tls-Client-Cert": "",
    "traefik.http.services.backend.loadbalancer.server.port": "3000",
    "traefik.http.routers.onec-agent.rule": "Host(`onec.example.test`)",
    "traefik.http.routers.onec-agent.entrypoints": "onecsecure",
    "traefik.http.routers.onec-agent.tls.certresolver": "letsencrypt",
    "traefik.http.routers.onec-agent.tls.options": "onec-mtls@file",
    "traefik.http.routers.onec-agent.middlewares": "onec-ratelimit,onec-client-cert,onec-ingress-auth",
    "traefik.http.routers.onec-agent.service": "onec-agent",
    "traefik.http.middlewares.onec-ratelimit.ratelimit.average": "20",
    "traefik.http.middlewares.onec-ratelimit.ratelimit.burst": "50",
    "traefik.http.middlewares.onec-client-cert.passtlsclientcert.pem": "true",
    "traefik.http.middlewares.onec-ingress-auth.headers.customrequestheaders.X-Onec-Ingress-Auth": SECRET,
    "traefik.http.services.onec-agent.loadbalancer.server.port": "3001",
}

ENV = {
    "PLAIN": "value",
    "DOLLAR": "pa$word",
    "TWO_DOLLARS": "a$$b",
    "BRACES": "${NAME}",
    "BACKSLASH": "a\\nb\\\\c",
    "SPACES_HASH": "  a b # c  ",
    "DQUOTE": 'say "hi"',
    "EMPTY": "",
    "ONEC_INGRESS_SECRET": SECRET,
}


def escape(value):
    """Как это делает docker compose config."""
    return value.replace("$", "$$")


def source(env=None, labels=None, extra_env=None, gate=False, name=None):
    env = dict(ENV if env is None else env)
    env.update(extra_env or {})
    labels = LABELS if labels is None else labels
    service = {
        "environment": {k: (escape(v) if isinstance(v, str) else v) for k, v in env.items()},
        "labels": {k: escape(v) for k, v in labels.items()},
    }
    if gate:
        service["profiles"] = ["legacy-backend"]
    doc = {"services": {"backend": service}}
    if name is not None:
        doc["name"] = name
    return json.dumps(doc)


class Case(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.dir = Path(self._tmp.name)
        self.env_out = self.dir / "prod.env"
        self.route_out = self.dir / "route.yml"       # заготовка
        self.live_dir = self.dir / "dynamic"
        self.live_dir.mkdir()
        self.route_live = self.live_dir / "erp-backend-gate.yml"

    def run_main(self, argv, text=""):
        out = io.StringIO()
        code = bs.main(argv, stdin=io.StringIO(text), out=out)
        return code, out.getvalue()

    def render(self, text, *more):
        return self.run_main(["render", "--config", "-", "--env-out", str(self.env_out),
                              "--route-staged", str(self.route_out), *more], text)

    def files(self):
        return sorted(p.name for p in self.dir.iterdir() if p.is_file())


class Source(Case):
    def test_dollars_are_unescaped(self):
        src = bs.load_source(source(), "backend")
        env, labels = src.env, src.labels
        self.assertEqual(env, ENV)
        self.assertFalse(src.gate_owned)
        self.assertTrue(bs.load_source(source(gate=True), "backend").gate_owned)
        self.assertEqual(
            labels["traefik.http.middlewares.onec-ingress-auth.headers.customrequestheaders.X-Onec-Ingress-Auth"],
            SECRET)

    def test_single_dollar_is_refused_without_value(self):
        doc = json.dumps({"services": {"backend": {"environment": {"K": "top$ecret"}}}})
        with self.assertRaises(bs.SettingsError) as ctx:
            bs.load_source(doc, "backend")
        self.assertIn("K", str(ctx.exception))
        self.assertNotIn("ecret", str(ctx.exception))

    def test_trailing_single_dollar_is_refused(self):
        doc = json.dumps({"services": {"backend": {"environment": {"K": "a$$$"}}}})
        with self.assertRaises(bs.SettingsError):
            bs.load_source(doc, "backend")

    def test_null_value_is_refused(self):
        with self.assertRaises(bs.SettingsError):
            bs.load_source(source(extra_env={"UNSET": None}), "backend")

    def test_build_sha_is_not_taken(self):
        env = bs.load_source(source(extra_env={"BACKEND_BUILD_SHA": "abc"}), "backend").env
        self.assertNotIn("BACKEND_BUILD_SHA", env)

    def test_missing_service_and_bad_json(self):
        for text in ("{}", "not json", json.dumps({"services": {"backend": {"environment": {}}}})):
            with self.assertRaises(bs.SettingsError):
                bs.load_source(text, "backend")

    def test_list_form_is_refused(self):
        doc = json.dumps({"services": {"backend": {"environment": ["A=b"]}}})
        with self.assertRaises(bs.SettingsError):
            bs.load_source(doc, "backend")


class EnvFile(Case):
    def test_round_trip(self):
        self.assertEqual(bs.parse_env_file(bs.render_env_file(ENV)), ENV)

    def test_values_are_single_quoted_and_sorted(self):
        text = bs.render_env_file({"B": "x y", "A": "$1"})
        self.assertEqual(text, "A='$1'\nB='x y'\n")

    def test_single_quote_and_newline_are_refused_by_key_name(self):
        for bad in ("it's", "a\nb", "a\rb", "tail\\", "tail\\\\"):
            with self.assertRaises(bs.SettingsError) as ctx:
                bs.render_env_file({"BAD_KEY": bad})
            self.assertIn("BAD_KEY", str(ctx.exception))
            self.assertNotIn(bad, str(ctx.exception))

    def test_foreign_file_is_refused(self):
        for text in ("A=plain\n", "A='x'y'\n", "# comment\n", "A='1'\nA='2'\n", "1A='x'\n", "A='x\\'\n"):
            with self.assertRaises(bs.SettingsError):
                bs.parse_env_file(text)

    def test_fingerprint_depends_on_keys_and_values(self):
        base = bs.fingerprint({"A": "1", "B": "2"})
        self.assertEqual(base, bs.fingerprint({"B": "2", "A": "1"}))
        self.assertNotEqual(base, bs.fingerprint({"A": "1", "B": "3"}))
        self.assertNotEqual(base, bs.fingerprint({"A": "1"}))
        # граница ключ/значение не размывается
        self.assertNotEqual(bs.fingerprint({"A": "1=2"}), bs.fingerprint({"A=1": "2"}))


class Route(Case):
    def route(self, labels=None):
        return bs.build_route(LABELS if labels is None else labels, "backend", 3000)

    def test_backend_route(self):
        http = self.route()["http"]
        self.assertEqual(http["routers"]["backend"], {
            "rule": "Host(`api.example.test`)", "entryPoints": ["websecure"],
            "tls": {"certResolver": "letsencrypt"}, "service": "backend",
            "middlewares": ["backend-strip-onec-headers"]})
        self.assertEqual(http["middlewares"]["backend-strip-onec-headers"], {"headers": {"customRequestHeaders": {
            "X-Onec-Ingress-Auth": "", "X-Forwarded-Tls-Client-Cert": ""}}})
        self.assertEqual(http["services"]["backend"]["loadBalancer"], {
            "servers": [{"url": "http://backend:3000"}],
            "healthCheck": {"path": "/health/live", "port": 3000, "interval": "5s", "timeout": "3s"}})

    def test_onec_route(self):
        http = self.route()["http"]
        self.assertEqual(http["routers"]["onec-agent"], {
            "rule": "Host(`onec.example.test`)", "entryPoints": ["onecsecure"],
            "tls": {"certResolver": "letsencrypt", "options": "onec-mtls"},
            "middlewares": ["onec-ratelimit", "onec-client-cert", "onec-ingress-auth"],
            "service": "onec-agent"})
        self.assertEqual(http["middlewares"]["onec-ratelimit"], {"rateLimit": {"average": 20, "burst": 50}})
        self.assertEqual(http["middlewares"]["onec-client-cert"], {"passTLSClientCert": {"pem": True}})
        self.assertEqual(http["middlewares"]["onec-ingress-auth"],
                         {"headers": {"customRequestHeaders": {"X-Onec-Ingress-Auth": SECRET}}})
        self.assertEqual(http["services"]["onec-agent"]["loadBalancer"]["servers"], [{"url": "http://backend:3001"}])
        self.assertEqual(http["services"]["onec-agent"]["loadBalancer"]["healthCheck"]["port"], 3000)

    def test_compress(self):
        labels = dict(LABELS)
        labels["traefik.http.routers.backend.middlewares"] = "backend-strip-onec-headers,backend-compress-json"
        labels["traefik.http.middlewares.backend-compress-json.compress.includedcontenttypes"] = "application/json"
        labels["traefik.http.middlewares.backend-compress-json.compress.minresponsebodybytes"] = "1024"
        http = self.route(labels)["http"]
        self.assertEqual(http["middlewares"]["backend-compress-json"],
                         {"compress": {"includedContentTypes": ["application/json"], "minResponseBodyBytes": 1024}})

    def test_unknown_label_stops(self):
        for key, value in (
            ("traefik.http.routers.backend.tls.domains[0].main", "x"),
            ("traefik.http.middlewares.m.basicauth.users", "u:p"),
            ("traefik.http.services.backend.loadbalancer.server.scheme", "https"),
            ("traefik.tcp.routers.x.rule", "HostSNI(`*`)"),
            ("traefik.http.routers", "x"),
        ):
            labels = dict(LABELS)
            labels[key] = value
            with self.assertRaises(bs.SettingsError, msg=key) as ctx:
                self.route(labels)
            self.assertNotIn("u:p", str(ctx.exception))

    def test_foreign_labels_are_ignored(self):
        labels = dict(LABELS)
        labels["com.example.note"] = "x"
        self.assertEqual(self.route(labels), self.route())

    def test_dangling_references_stop(self):
        for key, value in (
            ("traefik.http.routers.backend.middlewares", "missing"),
            ("traefik.http.routers.backend.service", "missing"),
            ("traefik.http.routers.backend.middlewares", "some@docker"),
        ):
            labels = dict(LABELS)
            labels[key] = value
            with self.assertRaises(bs.SettingsError, msg=value):
                self.route(labels)

    def test_router_must_be_complete(self):
        for key in ("traefik.http.routers.backend.rule", "traefik.http.routers.backend.entrypoints",
                    "traefik.http.routers.backend.tls.certresolver", "traefik.http.routers.backend.service"):
            labels = dict(LABELS)
            del labels[key]
            with self.assertRaises(bs.SettingsError, msg=key):
                self.route(labels)

    def test_no_route_labels(self):
        with self.assertRaises(bs.SettingsError):
            self.route({"traefik.enable": "true"})

    def test_bad_numbers(self):
        for key, value in (("traefik.http.services.backend.loadbalancer.server.port", "0"),
                           ("traefik.http.services.backend.loadbalancer.server.port", "http"),
                           ("traefik.http.middlewares.onec-ratelimit.ratelimit.average", "-1"),
                           ("traefik.http.middlewares.onec-client-cert.passtlsclientcert.pem", "yes")):
            labels = dict(LABELS)
            labels[key] = value
            with self.assertRaises(bs.SettingsError, msg=key):
                self.route(labels)

    def test_label_case_is_ignored_except_header_name(self):
        labels = {k.replace("customrequestheaders", "customRequestHeaders").replace("loadbalancer", "loadBalancer"): v
                  for k, v in LABELS.items()}
        self.assertEqual(self.route(labels), self.route())

    def test_file_is_json_readable_as_yaml(self):
        text = bs.render_route_file(self.route())
        first, _, body = text.partition("\n")
        self.assertTrue(first.startswith("#"))
        self.assertEqual(json.loads(body), self.route())


class Render(Case):
    def test_writes_both_files_privately_and_hides_values(self):
        code, out = self.render(source())
        self.assertEqual(code, 0, out)
        self.assertEqual(bs.parse_env_file(self.env_out.read_text()), ENV)
        self.assertEqual(stat.S_IMODE(os.stat(self.env_out).st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(os.stat(self.route_out).st_mode), 0o600)
        self.assertIn(SECRET, self.route_out.read_text())
        self.assertIn(f"Ключей окружения backend: {len(ENV)}", out)
        self.assertIn(bs.fingerprint(ENV), out)
        for value in (SECRET, "pa$word"):
            self.assertNotIn(value, out)
        self.assertEqual(self.files(), ["prod.env", "route.yml"])
        self.assertEqual(list(self.live_dir.iterdir()), [])

    def test_first_render_over_the_installer_placeholder_keeps_it_as_prev(self):
        placeholder = "# Секреты продукта.\n# Значения вносит владелец сервера.\n"
        self.env_out.write_text(placeholder)
        code, out = self.render(source())
        self.assertEqual(code, 0, out)
        self.assertIn("заготовка установки", out)
        self.assertEqual(bs.parse_env_file(self.env_out.read_text()), ENV)
        self.assertEqual((self.dir / "prod.env.prev").read_text(), placeholder)

    def test_live_route_is_reported_but_never_written(self):
        self.route_live.write_text("old route\n")
        code, out = self.render(source(gate=True), "--route-live", str(self.route_live))
        self.assertEqual(code, 0, out)
        self.assertIn("Действующий маршрут Traefik: отличается", out)
        self.assertIn("publish-route", out)
        self.assertEqual(self.route_live.read_text(), "old route\n")

    def test_stale_temp_copies_are_removed(self):
        stale = [self.dir / ".prod.env.tmp-abc", self.dir / ".prod.env.prev.tmp-def",
                 self.dir / ".route.yml.tmp-xyz"]
        for path in stale:
            path.write_text("secret leftovers")
            os.utime(path, (1, 1))
        fresh = self.dir / ".prod.env.tmp-running"      # идущая сейчас запись другого запуска
        fresh.write_text("in flight")
        code, out = self.render(source())
        self.assertEqual(code, 0, out)
        self.assertIn("Убрано временных копий от прерванной записи: 3", out)
        self.assertEqual(self.files(), [".prod.env.tmp-running", "prod.env", "route.yml"])

    def test_publish_removes_stale_copies_even_when_route_is_unchanged(self):
        self.render(source(gate=True))
        docker = FakeDocker(ENV)
        args = ["publish-route", "--config", "-", "--env-out", str(self.env_out), "--route-staged",
                str(self.route_out), "--route-live", str(self.route_live)]
        parsed = bs.build_parser().parse_args(args)
        self.assertEqual(bs.cmd_publish_route(parsed, io.StringIO(source(gate=True)), io.StringIO(), docker), 0)
        stale = self.live_dir / ".erp-backend-gate.yml.tmp-old"
        stale.write_text("secret leftovers")
        os.utime(stale, (1, 1))
        out = io.StringIO()
        self.assertEqual(bs.cmd_publish_route(parsed, io.StringIO(source(gate=True)), out, docker), 0)
        self.assertIn("уже совпадает", out.getvalue())
        self.assertFalse(stale.exists())

    def test_second_run_reports_changes_by_name_and_keeps_previous(self):
        self.render(source())
        before = self.env_out.read_text()
        changed = dict(ENV)
        changed["PLAIN"] = "other-value"
        del changed["EMPTY"]
        changed["NEW_KEY"] = "n"
        code, out = self.render(source(changed))
        self.assertEqual(code, 0, out)
        self.assertIn("Добавлены (1): NEW_KEY", out)
        self.assertIn("Удалены (1): EMPTY", out)
        self.assertIn("Изменены (1): PLAIN", out)
        self.assertNotIn("other-value", out)
        self.assertEqual((self.dir / "prod.env.prev").read_text(), before)
        self.assertEqual(bs.parse_env_file(self.env_out.read_text()), changed)

    def test_unchanged_run(self):
        self.render(source())
        code, out = self.render(source())
        self.assertEqual(code, 0)
        self.assertIn("Окружение не изменилось", out)
        self.assertIn("Заготовка маршрута Traefik: не изменилась", out)
        self.assertFalse((self.dir / "prod.env.prev").exists())

    def test_check_writes_nothing(self):
        code, out = self.render(source(), "--check")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.files(), [])

    def test_error_leaves_both_files_untouched(self):
        self.render(source())
        env_before, route_before = self.env_out.read_text(), self.route_out.read_text()
        bad_labels = dict(LABELS)
        bad_labels["traefik.http.middlewares.m.basicauth.users"] = "u:p"
        bad_env = dict(ENV)
        bad_env["PLAIN"] = "it's"
        for text in (source(labels=bad_labels), source(bad_env), "garbage"):
            code, out = self.render(text)
            self.assertEqual(code, 2, out)
            self.assertIn("ОШИБКА", out)
            self.assertEqual(self.env_out.read_text(), env_before)
            self.assertEqual(self.route_out.read_text(), route_before)
        self.assertEqual(self.files(), ["prod.env", "route.yml"])

    def test_foreign_previous_env_file_is_not_overwritten(self):
        self.env_out.write_text("A=written by hand\n")
        code, out = self.render(source())
        self.assertEqual(code, 2, out)
        self.assertEqual(self.env_out.read_text(), "A=written by hand\n")
        self.assertFalse(self.route_out.exists())

    def test_missing_directory(self):
        code, out = self.run_main(["render", "--config", "-", "--env-out", str(self.dir / "no" / "prod.env"),
                                   "--route-staged", str(self.route_out)], source())
        self.assertEqual(code, 2, out)
        self.assertFalse(self.route_out.exists())

    def test_config_from_file(self):
        src = self.dir / "src.json"
        src.write_text(source())
        code, out = self.run_main(["render", "--config", str(src), "--env-out", str(self.env_out),
                                   "--route-staged", str(self.route_out)])
        self.assertEqual(code, 0, out)
        self.assertTrue(self.route_out.exists())


class Wrappers(Case):
    """Обёртки владельца: диагностика Compose (в ней бывают значения настроек) наружу не выходит."""

    def tree(self, deploy_stack_body):
        root = self.dir / "repo"
        backend = root / "ops" / "prod-gate" / "backend"
        backend.mkdir(parents=True)
        src = Path(bs.__file__).resolve().parent
        for name in ("render-backend-env.sh", "verify-backend-env.sh", "backend_settings.py"):
            shutil.copy(src / name, backend / name)
        fake = root / "ops" / "deploy-stack.sh"
        fake.write_text("#!/usr/bin/env bash\n" + deploy_stack_body)
        fake.chmod(0o755)
        (self.dir / "stack").mkdir()
        return backend

    def run_wrapper(self, backend, name, *more):
        proc = subprocess.run(["bash", str(backend / name), "--project-dir", str(self.dir / "stack"),
                               "--env-out", str(self.env_out), *more],
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=60)
        return proc.returncode, proc.stdout + proc.stderr

    def test_compose_diagnostics_are_not_shown(self):
        backend = self.tree("echo 'unterminated value LeakedSecret42' >&2\necho 'partial LeakedSecret42'\nexit 1\n")
        for name, more in (("render-backend-env.sh", ("--route-staged", str(self.route_out))),
                           ("verify-backend-env.sh", ("--no-container",))):
            code, out = self.run_wrapper(backend, name, *more)
            self.assertEqual(code, 2, out)
            self.assertIn("ОШИБКА", out)
            self.assertNotIn("LeakedSecret42", out)
        self.assertEqual(self.files(), [])

    def test_wrappers_pass_the_source_through_a_pipe(self):
        src = self.dir / "src.json"
        src.write_text(source())
        backend = self.tree(f"echo 'log line' >&2\ncat '{src}'\n")
        code, out = self.run_wrapper(backend, "render-backend-env.sh", "--route-staged", str(self.route_out))
        self.assertEqual(code, 0, out)
        self.assertNotIn("log line", out)
        self.assertNotIn(SECRET, out)
        self.assertEqual(bs.parse_env_file(self.env_out.read_text()), ENV)
        code, out = self.run_wrapper(backend, "verify-backend-env.sh", "--no-container")
        self.assertEqual(code, 0, out)
        self.assertIn("СОВПАДАЕТ", out)


class FakeDocker:
    def __init__(self, env, image_env=None, ids=("c1",)):
        self.env = env
        self.image_env = image_env if image_env is not None else {"PATH": "/usr/bin", "NODE_VERSION": "22"}
        self.ids = list(ids)
        self.calls = []

    def __call__(self, args):
        self.calls.append(list(args))
        if args[0] == "ps":
            return "".join(f"{i}\n" for i in self.ids)
        if args[0] == "inspect" and args[-2] == "{{.Image}}":
            return "sha256:img\n"
        if args[0] == "inspect":
            merged = dict(self.image_env)
            merged.update(self.env)
            return json.dumps([f"{k}={v}" for k, v in merged.items()])
        if args[:2] == ["image", "inspect"]:
            return json.dumps([f"{k}={v}" for k, v in self.image_env.items()])
        raise AssertionError(args)


class DockerCase(Case):
    def call(self, command, docker, text=None, *more):
        out = io.StringIO()
        args = bs.build_parser().parse_args([command, "--config", "-", "--env-out", str(self.env_out), *more])
        func = bs.cmd_verify if command == "verify" else bs.cmd_publish_route
        try:
            code = func(args, io.StringIO(source() if text is None else text), out, docker)
        except bs.SettingsError as exc:
            return 2, str(exc)
        return code, out.getvalue()

    def verify(self, docker, text=None, *more):
        return self.call("verify", docker, text, *more)

    def publish(self, docker, text=None, *more):
        return self.call("publish-route", docker, text, "--route-staged", str(self.route_out),
                         "--route-live", str(self.route_live), *more)


class PublishRoute(DockerCase):
    def test_publishes_when_running_backend_has_these_settings(self):
        self.render(source(gate=True))
        code, out = self.publish(FakeDocker(ENV), source(gate=True))
        self.assertEqual(code, 0, out)
        self.assertEqual(self.route_live.read_text(), self.route_out.read_text())
        self.assertEqual(stat.S_IMODE(os.stat(self.route_live).st_mode), 0o600)
        self.assertNotIn(SECRET, out)
        code, out = self.publish(FakeDocker(ENV), source(gate=True))
        self.assertEqual(code, 0, out)
        self.assertIn("уже совпадает", out)

    def test_refuses_while_backend_runs_with_old_secret(self):
        # смена секрета агента 1С: настройки уже новые, backend ещё старый
        self.render(source(gate=True))
        self.publish(FakeDocker(ENV), source(gate=True))
        before = self.route_live.read_text()
        rotated = dict(ENV)
        rotated["ONEC_INGRESS_SECRET"] = "new-secret"
        rotated["ONEC_INGRESS_SECRET_PREVIOUS"] = SECRET
        labels = dict(LABELS)
        labels["traefik.http.middlewares.onec-ingress-auth.headers.customrequestheaders.X-Onec-Ingress-Auth"] = \
            "new-secret"
        new_source = source(rotated, labels, gate=True)
        self.render(new_source)
        code, out = self.publish(FakeDocker(ENV), new_source)
        self.assertEqual(code, 1, out)
        self.assertIn("ОТКАЗ", out)
        self.assertIn("ONEC_INGRESS_SECRET", out)
        self.assertNotIn("new-secret", out)
        self.assertEqual(self.route_live.read_text(), before)
        # backend пересоздан с новыми настройками — публикация проходит
        code, out = self.publish(FakeDocker(rotated), new_source)
        self.assertEqual(code, 0, out)
        self.assertIn("new-secret", self.route_live.read_text())

    def test_requires_render_first(self):
        code, out = self.publish(FakeDocker(ENV), source(gate=True))
        self.assertEqual(code, 2, out)
        self.render(source(gate=True))
        changed = dict(ENV)
        changed["PLAIN"] = "edited"
        code, out = self.publish(FakeDocker(changed), source(changed, gate=True))
        self.assertEqual(code, 2, out)
        self.assertFalse(self.route_live.exists())

    def test_first_cutover_without_running_backend(self):
        self.render(source(gate=True))
        code, out = self.publish(FakeDocker(ENV, ids=()), source(gate=True))
        self.assertEqual(code, 0, out)
        self.assertIn("Работающего backend нет", out)
        self.assertTrue(self.route_live.exists())

    def test_route_mode(self):
        self.render(source(gate=True))
        code, out = self.publish(FakeDocker(ENV), source(gate=True), "--route-mode", "640")
        self.assertEqual(code, 0, out)
        self.assertEqual(stat.S_IMODE(os.stat(self.route_live).st_mode), 0o640)


class DataDirectories(Case):
    def test_a_data_directory_outside_the_mounted_path_stops_everything(self):
        template = json.loads((Path(bs.__file__).parent / "compose.template.json").read_text(encoding="utf-8"))
        targets = {v["target"] for v in template["services"]["backend"]["volumes"] if v["type"] == "bind"}
        self.assertEqual(set(bs.DATA_DIR_KEYS.values()), targets)
        for key, target in bs.DATA_DIR_KEYS.items():
            with self.subTest(key=key):
                self.assertEqual(bs.load_source(source(extra_env={key: target + "/"}), "backend").env[key], target + "/")
                with self.assertRaises(bs.SettingsError) as ctx:
                    bs.load_source(source(extra_env={key: "/app/data"}), "backend")
                self.assertIn(key, str(ctx.exception))
                self.assertNotIn("/app/data", str(ctx.exception))


class ContainerOfTheRightProject(DockerCase):
    """По имени проекта из источника контейнер прежнего стека отличается от контейнера ограничителя."""

    def test_before_the_cutover_the_stack_container_is_checked_and_other_projects_are_ignored(self):
        text = source(name="erp_test")
        self.render(text)
        docker = FakeDocker(ENV, ids=("other\tui_redesign", "stack\terp_test"))
        code, out = self.verify(docker, text)
        self.assertEqual(code, 0, out)
        self.assertTrue(any(call[0] == "inspect" and call[-1] == "stack" for call in docker.calls))
        code, out = self.verify(FakeDocker(ENV, ids=("other\tui_redesign",)), text)
        self.assertEqual(code, 2, out)

    def test_under_the_gate_the_container_outside_the_stack_project_is_checked(self):
        text = source(gate=True, name="erp_test")
        self.render(text)
        docker = FakeDocker(ENV, ids=("gate\terp-prod",))
        code, out = self.publish(docker, text)
        self.assertEqual(code, 0, out)
        code, out = self.verify(docker, text, "--route-live", str(self.route_live))
        self.assertEqual(code, 0, out)
        self.assertTrue(any(call[0] == "inspect" and call[-1] == "gate" for call in docker.calls))

    def test_under_the_gate_a_running_stack_backend_stops_publish_and_verify(self):
        text = source(gate=True, name="erp_test")
        self.render(text)
        for ids in (("old\terp_test",), ("old\terp_test", "gate\terp-prod")):
            for extra in ((), ("--container", "gate")):
                with self.subTest(ids=ids, extra=extra):
                    code, out = self.publish(FakeDocker(ENV, ids=ids), text, *extra)
                    self.assertEqual(code, 2, out)
                    self.assertIn("прежнего стека", out)
                    self.assertFalse(self.route_live.exists())
        code, out = self.verify(FakeDocker(ENV, ids=("old\terp_test", "gate\terp-prod")), text,
                                "--route-live", str(self.route_live))
        self.assertEqual(code, 2, out)
        self.assertIn("прежнего стека", out)

    def test_without_a_project_name_in_the_source_a_single_container_is_required_as_before(self):
        self.render(source())
        code, out = self.verify(FakeDocker(ENV, ids=("a\tx", "b\ty")))
        self.assertEqual(code, 2, out)
        code, out = self.verify(FakeDocker(ENV, ids=("a\tx",)))
        self.assertEqual(code, 0, out)


class VerifyUnderGate(DockerCase):
    def gate_verify(self, docker, text=None, *more):
        return self.verify(docker, source(gate=True) if text is None else text,
                           "--route-live", str(self.route_live), *more)

    def test_all_match(self):
        self.render(source(gate=True))
        self.publish(FakeDocker(ENV), source(gate=True))
        code, out = self.gate_verify(FakeDocker(ENV))
        self.assertEqual(code, 0, out)
        self.assertIn("Backend запускает: ограничитель", out)
        self.assertIn("Действующий маршрут Traefik: совпадает", out)

    def test_missing_route_is_a_mismatch(self):
        self.render(source(gate=True))
        code, out = self.gate_verify(FakeDocker(ENV))
        self.assertEqual(code, 1, out)
        self.assertIn("Действующий маршрут Traefik: отсутствует", out)

    def test_stale_route_is_a_mismatch(self):
        self.render(source(gate=True))
        self.publish(FakeDocker(ENV), source(gate=True))
        self.route_live.write_text(self.route_live.read_text().replace(SECRET, "old-secret"))
        code, out = self.gate_verify(FakeDocker(ENV))
        self.assertEqual(code, 1, out)
        self.assertIn("Действующий маршрут Traefik: отличается", out)
        self.assertNotIn("old-secret", out)

    def test_missing_env_file_is_a_mismatch(self):
        code, out = self.gate_verify(FakeDocker(ENV))
        self.assertEqual(code, 1, out)
        self.assertIn("нет", out)

    def test_route_path_is_required(self):
        self.render(source(gate=True))
        code, out = self.verify(FakeDocker(ENV), source(gate=True))
        self.assertEqual(code, 2, out)


class Verify(DockerCase):

    def test_match_with_file_and_container(self):
        self.render(source())
        live = dict(ENV)
        live["BACKEND_BUILD_SHA"] = "abc"
        code, out = self.verify(FakeDocker(live))
        self.assertEqual(code, 0, out)
        self.assertIn("СОВПАДАЕТ", out)
        self.assertEqual(out.count(bs.fingerprint(ENV)), 3)

    def test_match_before_cutover_without_file(self):
        code, out = self.verify(FakeDocker(ENV))
        self.assertEqual(code, 0, out)
        code, out = self.verify(FakeDocker(ENV), None, "--require-file")
        self.assertEqual(code, 1, out)

    def test_container_drift_is_named_without_values(self):
        live = dict(ENV)
        live["PLAIN"] = "drifted-value"
        del live["EMPTY"]
        live["EXTRA"] = "x-value"
        code, out = self.verify(FakeDocker(live))
        self.assertEqual(code, 1, out)
        self.assertIn("В контейнере лишние (1): EXTRA", out)
        self.assertIn("В контейнере нет (1): EMPTY", out)
        self.assertIn("В контейнере другое значение (1): PLAIN", out)
        self.assertIn("РАСХОЖДЕНИЕ", out)
        for value in ("drifted-value", "x-value", SECRET):
            self.assertNotIn(value, out)

    def test_file_drift(self):
        self.render(source())
        changed = dict(ENV)
        changed["PLAIN"] = "edited-in-source"
        code, out = self.verify(FakeDocker(changed), source(changed))
        self.assertEqual(code, 1, out)
        self.assertIn("В файле другое значение (1): PLAIN", out)
        self.assertNotIn("В контейнере", out.replace("Отпечаток контейнера", ""))

    def test_image_variable_overridden_by_settings_counts(self):
        # ключ есть и в образе, и в источнике: сверяется значение контейнера
        env = dict(ENV)
        env["NODE_VERSION"] = "22"
        code, out = self.verify(FakeDocker(env), source(env))
        self.assertEqual(code, 0, out)
        # образ задаёт значение, которого источник не знает и контейнер изменил — это расхождение
        live = dict(ENV)
        live["NODE_VERSION"] = "23"
        code, out = self.verify(FakeDocker(live))
        self.assertEqual(code, 1, out)
        self.assertIn("NODE_VERSION", out)

    def test_container_selection(self):
        code, out = self.verify(FakeDocker(ENV, ids=()))
        self.assertEqual(code, 2, out)
        code, out = self.verify(FakeDocker(ENV, ids=("a", "b")))
        self.assertEqual(code, 2, out)
        docker = FakeDocker(ENV, ids=("a", "b"))
        code, out = self.verify(docker, None, "--container", "legacy-backend-1")
        self.assertEqual(code, 0, out)
        self.assertIn("legacy-backend-1", docker.calls[0])

    def test_no_container(self):
        self.render(source())
        docker = FakeDocker(ENV)
        code, out = self.verify(docker, None, "--no-container")
        self.assertEqual(code, 0, out)
        self.assertEqual(docker.calls, [])


if __name__ == "__main__":
    unittest.main()
