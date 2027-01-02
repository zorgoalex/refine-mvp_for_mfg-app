"""Происхождение образа при сборке описания версии: пакет определяет ветку, ветку подтверждает attestation."""
import os
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "backend" / "make-backend-release.sh"
DIGEST = "sha256:" + "a" * 64
COMMIT = "b" * 40


class Origin(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.calls = Path(self.tmp.name) / "calls"
        self.gh = Path(self.tmp.name) / "gh"
        # «gh attestation verify --help» проходит, сама проверка — нет: до сборки описания дело не доходит.
        self.gh.write_text('#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$CALLS"\ncase "$*" in *--help*) exit 0;; esac\nexit 1\n')
        self.gh.chmod(self.gh.stat().st_mode | stat.S_IXUSR)

    def run_script(self, image: str, branch: str | None = None):
        env = {"PATH": os.environ["PATH"], "CALLS": str(self.calls), "ERP_PROD_GH": str(self.gh),
               "ERP_PROD_BACK_NETWORK": "erp_back", "ERP_PROD_EDGE_NETWORK": "erp_edge",
               "ERP_PROD_DATA_DIR": "/mnt/data/erp-prod", "ERP_PROD_GITHUB_REPO": "owner/repo"}
        if branch is not None:
            env["ERP_PROD_SOURCE_BRANCH"] = branch
        if self.calls.exists():
            self.calls.unlink()
        res = subprocess.run(["bash", str(SCRIPT), image, COMMIT, "be-1"], env=env, capture_output=True, text=True)
        verify = [line for line in (self.calls.read_text().splitlines() if self.calls.exists() else []) if "--help" not in line]
        return res.returncode, res.stderr, verify

    def test_main_package_is_verified_against_main_only(self) -> None:
        code, err, verify = self.run_script(f"ghcr.io/owner/erp-prod/backend@{DIGEST}")
        self.assertEqual(code, 65, err)
        self.assertEqual(len(verify), 1)
        self.assertIn("--source-ref refs/heads/main", verify[0])
        self.assertIn(f"--source-digest {COMMIT}", verify[0])
        self.assertIn("--signer-workflow owner/repo/.github/workflows/backend-image.yml", verify[0])
        code, err, verify = self.run_script(f"ghcr.io/owner/erp-prod/backend@{DIGEST}", "integrate/x")
        self.assertEqual((code, verify), (64, []), err)

    def test_candidate_package_needs_a_named_integration_branch(self) -> None:
        image = f"ghcr.io/owner/erp-rc/backend@{DIGEST}"
        code, err, verify = self.run_script(image, "integrate/label-print-main")
        self.assertEqual(code, 65, err)
        self.assertIn("--source-ref refs/heads/integrate/label-print-main", verify[0])
        self.assertIn("integrate/label-print-main", err)
        for bad in (None, "", "main", "feat/x", "integrate/", "integrate/a b", "integrate/../main", "integrate/a..b",
                    "integrate/x --source-ref refs/heads/main", "refs/heads/integrate/x"):
            with self.subTest(branch=bad):
                code, err, verify = self.run_script(image, bad)
                self.assertEqual((code, verify), (64, []), err)

    def test_any_other_package_is_refused_before_verification(self) -> None:
        for image in (f"ghcr.io/owner/erp-proto/backend@{DIGEST}", f"ghcr.io/owner/backend@{DIGEST}",
                      f"docker.io/library/node@{DIGEST}", "ghcr.io/owner/erp-prod/backend:latest"):
            with self.subTest(image=image):
                code, err, verify = self.run_script(image)
                self.assertEqual((code, verify), (64, []), err)


if __name__ == "__main__":
    unittest.main()
