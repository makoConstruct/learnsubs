"""Which styles of an ASS track are film signs (ingest.sign_only_styles): web/src/lib/subs/signs.ts must decide the
same on the same subtitles (sign_style_cases.json)."""
import json
import unittest
from pathlib import Path

import pysubs2

from learnsubs import ingest

ROOT = Path(__file__).parent
FIXTURES = ROOT.parent / "web/src/lib/subs/fixtures"


def fixture(name):
    return pysubs2.SSAFile.from_string((FIXTURES / name).read_text(encoding="utf-8"))


class SignOnlyStylesTests(unittest.TestCase):
    def test_cases(self):
        for case in json.loads((ROOT / "sign_style_cases.json").read_text(encoding="utf-8")):
            with self.subTest(case["name"]):
                subs = pysubs2.SSAFile.from_string(case["subs"]) if "subs" in case else fixture(case["fixture"])
                other = sorted(e.start for e in fixture(case["other"]) if not e.is_comment) if "other" in case else []
                self.assertEqual(ingest.sign_only_styles(subs, other), set(case["styles"]))


if __name__ == "__main__":
    unittest.main()
