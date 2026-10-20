"""The Modal images install uv.lock's versions, so prod runs what was tested."""
import re
import tomllib
import unittest
from pathlib import Path

from learnsubs import mms, serve

LOCK = {}  # name: versions, without a local label (torch's "+cpu": the images pick their own build)
for package in tomllib.loads((Path(__file__).parents[1] / "uv.lock").read_text())["package"]:
    LOCK.setdefault(package["name"], set()).add(package["version"].split("+")[0])
NOT_LOCKED = {"fastapi"}  # only the web endpoint uses it


class ImagePinsTest(unittest.TestCase):
    def test_image_packages_are_pinned_to_the_lockfile(self):
        for requirement in (*serve.TORCH, *serve.PACKAGES, *mms.PACKAGES):
            with self.subTest(requirement):
                m = re.fullmatch(r"([A-Za-z0-9_.-]+)(\[[^\]]+\])?==(\S+)", requirement)
                self.assertIsNotNone(m, "not pinned")
                name = re.sub(r"[-_.]+", "-", m[1]).lower()
                if name not in NOT_LOCKED:
                    self.assertEqual({m[3]}, LOCK.get(name))


if __name__ == "__main__":
    unittest.main()
