"""The Modal images install uv.lock's versions, so prod runs what was tested."""
import os
import re
import tomllib
import unittest
from pathlib import Path

from learnsubs import serve
from learnsubs.ctc import remote

LOCK = {}  # name: versions, without a local label (torch's "+cpu": the images pick their own build)
for package in tomllib.loads((Path(__file__).parents[1] / "uv.lock").read_text())["package"]:
    LOCK.setdefault(package["name"], set()).add(package["version"].split("+")[0])
NOT_LOCKED = {"fastapi"}  # only the web endpoint uses it


class ImagePinsTest(unittest.TestCase):
    def test_image_packages_are_pinned_to_the_lockfile(self):
        for requirement in (*serve.TORCH, *serve.PACKAGES, *remote.PACKAGES):
            with self.subTest(requirement):
                m = re.fullmatch(r"([A-Za-z0-9_.-]+)(\[[^\]]+\])?==(\S+)", requirement)
                self.assertIsNotNone(m, "not pinned")
                name = re.sub(r"[-_.]+", "-", m[1]).lower()
                if name not in NOT_LOCKED:
                    self.assertEqual({m[3]}, LOCK.get(name))


class OfflineTestsPinTest(unittest.TestCase):
    def test_the_offline_tests_run_the_endpoints_fastapi(self):
        """./deploy --test installs serve.py's fastapi (it isn't in the lock), so the relay's route tests run in CI: run
        through it (LEARNSUBS_TESTS_FASTAPI set), a missing fastapi fails here rather than skipping them."""
        try:
            import fastapi
        except ImportError:
            if os.environ.get("LEARNSUBS_TESTS_FASTAPI"):
                self.fail("./deploy --test asked for fastapi, which can't be imported: the relay's route tests skip")
            self.skipTest("no fastapi: ./deploy --test installs serve.py's")
        self.assertIn(f"fastapi[standard]=={fastapi.__version__}", serve.PACKAGES)


class ImageSourcesTest(unittest.TestCase):
    def test_the_pipeline_image_ships_the_language_registry(self):
        root = Path(__file__).parents[1] / "learnsubs"
        self.assertFalse(serve.skip_source(root / "langs" / "languages.json"))
        self.assertFalse(serve.skip_source(root / "serve.py"))
        self.assertTrue(serve.skip_source(root / "langs" / "__pycache__" / "x.cpython-312.pyc"))


if __name__ == "__main__":
    unittest.main()
