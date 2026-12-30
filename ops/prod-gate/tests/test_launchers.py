"""Файлы запуска ограничителя: bootstrap.sh ставит их на сервер и без них останавливается."""
from __future__ import annotations

import os
import re
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

GATE_DIR = Path(__file__).resolve().parent.parent
LIB = "/usr/local/lib/erp-prod"
STUB = """\
import sys
import os
def _env(): return "isolated=%d foreign=%s" % (sys.flags.isolated, os.environ["FOREIGN"] in sys.path)
def main_gate(): print("gate", _env()); return 11
def main_boot(): print("boot", _env()); return 12
def main_approve(argv): print("approve", *argv, _env()); return 13
def main_hold(argv): print("hold", *argv, _env()); return 14
"""


class Launchers(unittest.TestCase):
    def test_every_file_bootstrap_needs_is_in_the_package(self):
        text = (GATE_DIR / "bootstrap.sh").read_text(encoding="utf-8")
        found = re.search(r"^for f in ([^;]+); do\n\s+\[\[ -f \"\$SRC/\$f\" \]\]", text, re.M)
        self.assertIsNotNone(found, "в bootstrap.sh не найден список обязательных файлов")
        names = found.group(1).split()
        self.assertIn("gate", names)
        for name in names:
            if name == "deploy_key.pub":      # ключ агента кладёт владелец, в репозитории его нет
                self.assertFalse((GATE_DIR / name).exists())
                continue
            self.assertTrue((GATE_DIR / name).is_file(), f"нет файла {name}")

    def test_launchers_are_executable_and_isolated(self):
        for name in ("gate", "approve", "boot", "hold"):
            path = GATE_DIR / name
            self.assertTrue(path.stat().st_mode & stat.S_IXUSR, name)
            lines = path.read_text(encoding="utf-8").splitlines()
            self.assertEqual(lines[0], "#!/usr/bin/python3 -I", name)
            self.assertEqual([l for l in lines if "sys.path" in l], [f'sys.path.insert(0, "{LIB}")'], name)

    def test_each_launcher_calls_its_entry_point_and_returns_its_code(self):
        env_line = " isolated=1 foreign=False\n"
        expected = {"gate": (11, "gate" + env_line, []), "boot": (12, "boot" + env_line, []),
                    "approve": (13, "approve --revoke v1" + env_line, ["--revoke", "v1"]),
                    "hold": (14, "hold on работы" + env_line, ["on", "работы"])}
        if not os.access("/usr/bin/python3", os.X_OK):
            self.skipTest("нет /usr/bin/python3")
        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as foreign:
            (Path(tmp) / "erp_prod_gate.py").write_text(STUB, encoding="utf-8")
            for name, (code, out, args) in expected.items():
                source = (GATE_DIR / name).read_text(encoding="utf-8")
                self.assertEqual(source.count(LIB), 1, name)
                copy = Path(tmp) / f"run-{name}"
                copy.write_text(source.replace(LIB, tmp), encoding="utf-8")
                copy.chmod(0o755)
                # Запуск через собственный shebang файла, с существующим чужим каталогом в
                # PYTHONPATH: изолированный режим обязан его не заметить.
                done = subprocess.run([str(copy), *args], capture_output=True, text=True,
                                      env={"PATH": os.environ.get("PATH", ""), "PYTHONPATH": foreign,
                                           "FOREIGN": foreign})
                self.assertEqual((done.returncode, done.stdout), (code, out), f"{name}: {done.stderr}")

    def test_revoke_access_prints_the_unsettled_mark_as_separate_words(self):
        # Отметка состоит из двух строк; в предупреждении они не должны склеиваться в одно слово.
        lines = [l for l in (GATE_DIR / "revoke-access").read_text(encoding="utf-8").splitlines()
                 if 'WHAT="$(head -c 200' in l]
        self.assertEqual(len(lines), 1)
        with tempfile.TemporaryDirectory() as tmp:
            mark = Path(tmp) / "docker-unsettled"
            # Скрипт работает с LC_ALL=C: русское название операции при этом не должно пропадать.
            mark.write_text("2026-12-29T16:23:58+00:00 stop: пауза владельца\x07\nhold 1798562026\n", encoding="utf-8")
            done = subprocess.run(["bash", "-c", lines[0] + '\nprintf "%s" "$WHAT"'], capture_output=True,
                                  env={"PATH": os.environ.get("PATH", ""), "UNSETTLED": str(mark), "LC_ALL": "C"})
        self.assertIn("export LC_ALL=C", (GATE_DIR / "revoke-access").read_text(encoding="utf-8"))
        self.assertEqual((done.returncode, done.stdout.decode("utf-8")),
                         (0, "2026-12-29T16:23:58+00:00 stop: пауза владельца hold 1798562026"), done.stderr)


if __name__ == "__main__":
    unittest.main()
