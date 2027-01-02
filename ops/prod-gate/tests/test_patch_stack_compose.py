"""Правка файла compose стека: каталоги данных вместо томов и backend без экземпляров."""
import importlib.util
import io
import os
import stat
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPT = HERE.parent / "backend" / "patch-stack-compose.py"
TEMPLATE = HERE.parents[1] / "templates" / "docker-compose.vps.yml"
spec = importlib.util.spec_from_file_location("patch_stack_compose", SCRIPT)
psc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(psc)

SAMPLE = """services:
  traefik:
    image: traefik:v3
  backend:
    image: ${BACKEND_BUILD_IMAGE:?BACKEND_BUILD_IMAGE is required}
    restart: unless-stopped
    environment:
      PORT: 3000
    volumes:
      - cnc-telegram-media:/data/cnc-telegram-media
      - onec-etl-spool:/data/onec-etl-spool
      - whatsapp-daily-digest:/data/whatsapp-daily-digest
    networks:
      - back
  cnc-telegram-worker:
    image: worker
    depends_on:
      backend:
        condition: service_healthy
      ocr-service:
        condition: service_healthy
    volumes:
      - cnc-telegram-worker-data:/data
      - cnc-telegram-media:/data/cnc-telegram-media
  ocr-service:
    image: ocr

volumes:
  cnc-telegram-media:
  onec-etl-spool:
  whatsapp-daily-digest:
  cnc-telegram-worker-data:
"""


class Case(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)

    def run_step(self, step: str, text: str):
        src, dst = self.dir / "in.yml", self.dir / "out.yml"
        src.write_text(text, encoding="utf-8")
        os.chmod(src, 0o640)
        if dst.exists():
            dst.unlink()
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = psc.main(["patch", step, str(src), str(dst)])
        return code, out.getvalue() + err.getvalue(), dst.read_text(encoding="utf-8") if dst.exists() else None

    def test_data_dirs_replace_exactly_the_four_volume_lines(self) -> None:
        code, out, result = self.run_step("data-dirs", SAMPLE)
        self.assertEqual(code, 0, out)
        self.assertEqual(result.count("type: bind"), 4)
        for name in psc.DATA_DIRS:
            self.assertIn(f"source: {psc.DATA_VAR}/{name}\n        target: /data/{name}\n", result)
        self.assertIn("      - cnc-telegram-worker-data:/data\n", result)          # том воркера не тронут
        self.assertNotIn("- cnc-telegram-media:/data/cnc-telegram-media", result)
        kept = [line for line in SAMPLE.splitlines() if ":/data/" not in line or "worker-data" in line]
        self.assertEqual([line for line in result.splitlines() if line in kept], kept)  # прочие строки целы, по порядку
        self.assertEqual(stat.S_IMODE(os.stat(self.dir / "out.yml").st_mode), 0o640)
        code, out, again = self.run_step("data-dirs", result)
        self.assertEqual((code, again), (0, result), out)
        self.assertIn("уже каталог", out)

    def test_gate_owner_gives_backend_zero_replicas_and_frees_the_worker(self) -> None:
        code, out, result = self.run_step("gate-owner", SAMPLE)
        self.assertEqual(code, 0, out)
        self.assertIn("  backend:\n" + psc.GATE_NOTE + "    image:", result)
        self.assertIn("    depends_on:\n      ocr-service:\n        condition: service_healthy\n", result)
        self.assertEqual(result.count("      backend:\n"), 0)
        self.assertEqual(len(result.splitlines()), len(SAMPLE.splitlines()) + 4 - 2)
        code, out, again = self.run_step("gate-owner", result)
        self.assertEqual((code, again), (0, result), out)
        self.assertIn("уже задано", out)
        self.assertIn("уже снята", out)

    def test_gate_owner_makes_the_old_version_substitutions_optional(self) -> None:
        text = SAMPLE.replace("      PORT: 3000\n",
                              "      BACKEND_BUILD_SHA: ${BACKEND_BUILD_SHA:?BACKEND_BUILD_SHA is required}\n      PORT: 3000\n")
        code, out, result = self.run_step("gate-owner", text)
        self.assertEqual(code, 0, out)
        self.assertIn("    image: ${BACKEND_BUILD_IMAGE:-erp-backend:run-by-the-production-gate}\n", result)
        self.assertIn("      BACKEND_BUILD_SHA: ${BACKEND_BUILD_SHA:-}\n", result)
        self.assertNotIn(":?", result)
        self.assertEqual(out.count("больше не обязательна"), 2)
        code, out, again = self.run_step("gate-owner", result)
        self.assertEqual((code, again), (0, result), out)
        # файл, где подстановки и так необязательны (шаблон репозитория), не меняется в этих строках
        plain = SAMPLE.replace("${BACKEND_BUILD_IMAGE:?BACKEND_BUILD_IMAGE is required}", "${BACKEND_BUILD_IMAGE:-erp-backend:local}")
        code, out, result = self.run_step("gate-owner", plain)
        self.assertEqual(code, 0, out)
        self.assertIn("    image: ${BACKEND_BUILD_IMAGE:-erp-backend:local}\n", result)
        self.assertNotIn("больше не обязательна", out)

    def test_backend_as_the_only_dependency_removes_the_whole_section(self) -> None:
        text = SAMPLE.replace("      ocr-service:\n        condition: service_healthy\n    volumes:\n      - cnc-telegram-worker",
                              "    volumes:\n      - cnc-telegram-worker")
        code, out, result = self.run_step("gate-owner", text)
        self.assertEqual(code, 0, out)
        self.assertNotIn("depends_on", result.split("  cnc-telegram-worker:")[1].split("  ocr-service:")[0])

    def test_anything_unexpected_stops_without_writing(self) -> None:
        cases = {
            "нет строки тома": ("data-dirs", SAMPLE.replace("      - onec-etl-spool:/data/onec-etl-spool\n", "")),
            "том назван дважды": ("data-dirs", SAMPLE.replace(
                "      - onec-etl-spool:/data/onec-etl-spool\n", "      - onec-etl-spool:/data/onec-etl-spool\n" * 2)),
            "том подключён в другое место": ("data-dirs", SAMPLE.replace(
                "onec-etl-spool:/data/onec-etl-spool", "onec-etl-spool:/srv/spool")),
            "нет службы": ("data-dirs", SAMPLE.replace("  cnc-telegram-worker:", "  worker:")),
            "служба названа дважды": ("gate-owner", SAMPLE.replace("  ocr-service:\n", "  backend:\n")),
            "свой deploy": ("gate-owner", SAMPLE.replace("    restart: unless-stopped\n",
                                                         "    restart: unless-stopped\n    deploy:\n      replicas: 2\n")),
            "зависимости списком": ("gate-owner", SAMPLE.replace(
                "      backend:\n        condition: service_healthy\n      ocr-service:\n        condition: service_healthy\n",
                "      - backend\n      - ocr-service\n")),
            "табуляция": ("gate-owner", SAMPLE.replace("    image: worker", "\timage: worker")),
            "нет services": ("gate-owner", SAMPLE.replace("services:", "service:")),
        }
        for name, (step, text) in cases.items():
            with self.subTest(name=name):
                code, out, result = self.run_step(step, text)
                self.assertEqual(code, 2, out)
                self.assertIsNone(result)
                self.assertIn("ОШИБКА", out)

    def test_a_service_with_the_same_lines_elsewhere_is_not_touched(self) -> None:
        text = SAMPLE.replace("  ocr-service:\n    image: ocr\n",
                              "  ocr-service:\n    image: ocr\n    volumes:\n      - cnc-telegram-media:/data/cnc-telegram-media\n")
        code, out, result = self.run_step("data-dirs", text)
        self.assertEqual(code, 0, out)
        self.assertIn("  ocr-service:\n    image: ocr\n    volumes:\n      - cnc-telegram-media:/data/cnc-telegram-media\n", result)

    def test_input_is_never_the_output_and_arguments_are_checked(self) -> None:
        src = self.dir / "in.yml"
        src.write_text(SAMPLE, encoding="utf-8")
        with redirect_stderr(io.StringIO()), redirect_stdout(io.StringIO()):
            self.assertEqual(psc.main(["patch", "gate-owner", str(src), str(src)]), 2)
            self.assertEqual(psc.main(["patch", "other", str(src), str(self.dir / "o.yml")]), 64)
            self.assertEqual(psc.main(["patch", "gate-owner", str(self.dir / "missing.yml"), str(self.dir / "o.yml")]), 2)
        self.assertEqual(src.read_text(encoding="utf-8"), SAMPLE)

    def test_both_steps_apply_to_the_repository_template(self) -> None:
        text = TEMPLATE.read_text(encoding="utf-8")
        code, out, first = self.run_step("data-dirs", text)
        self.assertEqual(code, 0, out)
        code, out, second = self.run_step("gate-owner", first)
        self.assertEqual(code, 0, out)
        self.assertEqual(second.count(psc.DATA_VAR), 4)
        self.assertIn("      replicas: 0\n", second)


if __name__ == "__main__":
    unittest.main()
